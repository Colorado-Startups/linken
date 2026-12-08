// SPDX-License-Identifier: Apache-2.0
// The CPU budget at 5,000 fictional connections: every tool a member calls again and again answers in under 5 ms,
// through a whole MCP request on a Durable Object's SQLite (the stand-in in fake-durable.ts), as the Worker runs it.
// Workers Free stops a request at 10 ms of CPU, and a Durable Object has the same limit per invocation
// (developers.cloudflare.com/workers/platform/limits and /durable-objects/platform/limits, read 2026-12-07); 5 ms is
// the goal. Each figure is this thread's CPU time (process.threadCpuUsage) averaged over many calls: the limit counts
// CPU, and CI runs test files side by side, so wall time there counts the wait for a core. An average also covers a
// clock that ticks every 15.6 ms, as Windows' does. archive_load is not here: a load runs in calls of its own. After a
// rules or mission change, the rebuild runs in calls of at most rowsPerCall rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { levelOf } from '../src/levels.ts';
import { scoreCandidate, missionTerms } from '../src/grow.ts';
import { loadRules } from '../src/rater.ts';
import { durableSql, sqlFiles } from '../src/state.ts';
import { allyCandidates, appendEvent, readConnections } from '../src/store.ts';
import { writeBigExport } from './big-export.ts';
import { fakeDurableStorage } from './fake-durable.ts';
import { fakeLinkedIn, liveConfig, tempDir } from './fake-linkedin.ts';
import { call } from './rpc.ts';

const BUDGET_MS = 5;
const ROWS_PER_CALL = 500;
const CALLS = 40;
const ROUNDS = 4;

const now = new Date();
const big = writeBigExport(join(tempDir(), 'export'), 5000, now);
const sql = durableSql(fakeDurableStorage());
const files = sqlFiles(sql);
files.write('mission.json', JSON.stringify({ keywords: ['engineer', 'robotics', 'designer'] }));
const config = { ...liveConfig(), dryRun: true, rowsPerCall: ROWS_PER_CALL, state: { sql, files } };
const env = { LINKEN_GAP: '0-0', LINKEN_DRY_RUN: '1' };
const linkedin = fakeLinkedIn();

async function tool(name: string, args: Record<string, unknown> = {}) {
  const r = await call(config, linkedin.transport, name, args, env);
  assert.notEqual(r.isError, true, `${name}: ${r.content[0].text}`);
  return JSON.parse(r.content[0].text);
}

/** This thread's CPU time so far, in ms. */
const cpu = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};

/** The mean CPU time of CALLS calls, after one call to warm up. */
async function mean(fn: () => Promise<unknown>): Promise<number> {
  await fn();
  const start = cpu();
  for (let i = 0; i < CALLS; i++) await fn();
  return (cpu() - start) / CALLS;
}

/** Calls a tool until it stops answering with a progress error, and returns what each call said and cost. */
async function untilDone(name: string, args: Record<string, unknown> = {}) {
  const said: string[] = [];
  const costs: number[] = [];
  for (let i = 0; i < 20; i++) {
    const start = cpu();
    const r = await call(config, linkedin.transport, name, args, env);
    costs.push(cpu() - start);
    if (!r.isError) return { said, costs };
    said.push(r.content[0].text);
  }
  assert.fail(`${name} still had work after 20 calls: ${said.at(-1)}`);
}

const loading = (async () => {
  await tool('archive_load', { path: big.dir });
  // 2,500 removals and skips over 60 days, the last two hours ago: half of a long clean-up, with no sitting open.
  const end = now.getTime() - 2 * 3_600_000;
  const gap = Math.floor((60 * 86_400_000) / 2500);
  for (let i = 0; i < 2500; i++) appendEvent(config, { time: new Date(end - (2499 - i) * gap).toISOString(), url: big.urls[i], action: i % 5 ? 'removed' : 'skipped' });
})();

test(`every repeated tool answers in under ${BUDGET_MS} ms at 5,000 connections, through a whole request on Worker state`, async (t) => {
  await loading;
  const page = { url: big.urls[4500], name: 'Ada4500 thread', degree: '1st', location: '', headline: 'Analyst at Acme Corp', company: 'Acme Corp', mutuals: 12 };
  const ids: string[] = (await tool('inbox_next', { limit: 20 })).threads.map((x: { id: string }) => x.id);
  assert.equal(ids.length, 20);
  let n = 2600;
  let k = 0;
  const calls: [string, () => Promise<unknown>][] = [
    ['linken_status', () => tool('linken_status')],
    ['connections_summary', () => tool('connections_summary')],
    ['connections_list (100 rows past 3,000)', () => tool('connections_list', { limit: 100, offset: 3000 })],
    ['connections_next', () => tool('connections_next')],
    ['connections_check', () => tool('connections_check', page)],
    ['connections_check_list (40 rows)', () => tool('connections_check_list', { rows: big.urls.slice(3000, 3040).map((url) => ({ url, name: 'Sample', headline: 'Sample' })) })],
    ['connections_mark', () => tool('connections_mark', { url: big.urls[n++], action: 'skipped' })],
    ['people_suggest (20)', () => tool('people_suggest', { limit: 20 })],
    ['people_mark', () => tool('people_mark', { url: big.urls[n++], action: 'ally' })],
    ['inbox_next (20)', () => tool('inbox_next', { limit: 20 })],
    ['inbox_mark', () => tool('inbox_mark', { thread: ids[k++ % ids.length], action: 'skip' })],
    ['reply_open (dry run)', () => tool('reply_open', { thread: ids[0], text: 'Thanks' })],
  ];
  const over: string[] = [];
  for (const [label, fn] of calls) {
    const ms = await mean(fn);
    t.diagnostic(`${label.padEnd(42)} ${ms.toFixed(2)} ms`);
    if (ms >= BUDGET_MS) over.push(`${label}: ${ms.toFixed(2)} ms`);
  }
  assert.deepEqual(over, [], `over the ${BUDGET_MS} ms budget`);
});

test(`a rules change rebuilds levels and matches ${ROWS_PER_CALL} rows a call, under ${BUDGET_MS} ms a call on average, and ends where a full rebuild would`, async (t) => {
  await loading;
  // Mission words for nearly every company, then a word for none: each change moves almost every row's level and
  // match count, the worst case for a step. ROUNDS changes, ending on the words, so the checks below have matches.
  const words = ['acme', 'northwind', 'globex', 'initech', 'umbrella', 'fiverr', 'hooli', 'stark'];
  const progress = (doing: string) => Array.from({ length: 9 }, (_, i) => `Linken is ${doing}: ${(i + 1) * ROWS_PER_CALL} of 5000 done. Call this tool again to go on.`);
  const costs: number[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    files.write('rater.json', JSON.stringify({ mission: round % 2 ? words : ['sample-no-match'] }));
    const rated = await untilDone('connections_summary');
    assert.deepEqual(rated.said, progress('re-rating your connections for changed rules'), `round ${round}`);
    const matched = await untilDone('people_suggest', { limit: 5 });
    assert.deepEqual(matched.said, progress('re-matching your connections to changed mission words'), `round ${round}`);
    costs.push(...rated.costs, ...matched.costs);
  }
  const average = costs.reduce((a, b) => a + b, 0) / costs.length;
  t.diagnostic(`rebuild calls: ${costs.length}, mean ${average.toFixed(2)} ms, max ${Math.max(...costs).toFixed(2)} ms of CPU`);
  assert.ok(average < BUDGET_MS, `the mean rebuild call takes ${average.toFixed(2)} ms of CPU, over the ${BUDGET_MS} ms goal`);
  const rules = loadRules(env, files);
  const levels = sql.all<{ data: string; level: string }>('SELECT data, level FROM connections ORDER BY id');
  const wrong = levels.filter((row) => row.level !== levelOf(JSON.parse(row.data), rules)[0]);
  assert.equal(wrong.length, 0, 'every stored level is the one levelOf gives under the new rules');
  // people_suggest re-matched the new mission words the same way, and ranks every row in SQL.
  const terms = missionTerms(files, rules);
  const marks = Object.keys(JSON.parse(sql.all<{ body: string }>("SELECT body FROM docs WHERE name = 'grow-state'")[0]?.body ?? '{}'));
  for (const dormantDays of [90, 365]) {
    const { total, rows } = allyCandidates(config, { terms, marked: marks, limit: 5000, dormantDays, now });
    assert.equal(rows.length, total);
    assert.ok(total > 2000, `the ranking covers thousands of candidates (${total})`);
    const scores = rows.map(({ c, score }) => [score, scoreCandidate(c, terms, dormantDays, now).score]);
    assert.deepEqual(scores.filter(([sqlScore, jsScore]) => sqlScore !== jsScore), [], 'the SQL score is scoreCandidate score for every row');
    assert.ok(scores.every(([score], i) => i === 0 || score <= scores[i - 1][0]), 'ranked by score, highest first');
  }
  assert.equal(readConnections(config).length, 5000);
});
