// SPDX-License-Identifier: Apache-2.0
// The CPU budget at 5,000 fictional connections: every tool a member calls again and again answers in under 5 ms,
// through a whole MCP request on a Durable Object's SQLite (the stand-in in fake-durable.ts), as the Worker runs it.
// Workers Free stops a request at 10 ms of CPU, and a Durable Object has the same limit per invocation
// (developers.cloudflare.com/workers/platform/limits and /durable-objects/platform/limits, read 2026-12-07); 5 ms is
// the goal. Times are wall time, which is at least the CPU time of a call that never waits. archive_load is not here:
// a load runs in calls of its own. After a rules change, the re-rate runs in calls of at most rowsPerCall rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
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
const LIMIT_MS = 10;
const RUNS = 9;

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

/** The median time of RUNS calls, after one call to warm up. */
async function median(fn: () => Promise<unknown>): Promise<number> {
  await fn();
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const start = performance.now();
    await fn();
    times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b)[RUNS >> 1];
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
    const ms = await median(fn);
    t.diagnostic(`${label.padEnd(42)} ${ms.toFixed(2)} ms`);
    if (ms >= BUDGET_MS) over.push(`${label}: ${ms.toFixed(2)} ms`);
  }
  assert.deepEqual(over, [], `over the ${BUDGET_MS} ms budget`);
});

test(`a rules change re-rates ${ROWS_PER_CALL} rows a call, under ${BUDGET_MS} ms a call, and ends where a full re-rate would`, async (t) => {
  await loading;
  // Mission words for nearly every company: almost every row changes level, the worst case for a step.
  files.write('rater.json', JSON.stringify({ mission: ['acme', 'northwind', 'globex', 'initech', 'umbrella', 'fiverr', 'hooli', 'stark'] }));
  // One call is one sample, so a garbage collection can land in it: the median meets the goal, every call the limit.
  const said: string[] = [];
  const times: number[] = [];
  for (let i = 0; i < 20; i++) {
    const start = performance.now();
    const r = await call(config, linkedin.transport, 'connections_summary', {}, env);
    times.push(performance.now() - start);
    if (!r.isError) break;
    said.push(r.content[0].text);
  }
  t.diagnostic(`re-rate calls: ${times.map((ms) => ms.toFixed(2)).join(', ')} ms`);
  assert.deepEqual(said, Array.from({ length: 9 }, (_, i) => `Linken is re-rating your connections for changed rules: ${(i + 1) * ROWS_PER_CALL} of 5000 done. Call this tool again to go on.`));
  assert.ok([...times].sort((a, b) => a - b)[times.length >> 1] < BUDGET_MS, 'the median re-rate call is under the goal');
  assert.deepEqual(times.filter((ms) => ms >= LIMIT_MS), [], `no re-rate call reaches the ${LIMIT_MS} ms limit`);
  const rules = loadRules(env, files);
  const levels = sql.all<{ data: string; level: string }>('SELECT data, level FROM connections ORDER BY id');
  const wrong = levels.filter((row) => row.level !== levelOf(JSON.parse(row.data), rules)[0]);
  assert.equal(wrong.length, 0, 'every stored level is the one levelOf gives under the new rules');
  // people_suggest re-matches the new mission words the same way, then ranks every row in SQL.
  for (let i = 0; i < 12; i++) if (!(await call(config, linkedin.transport, 'people_suggest', { limit: 5 }, env)).isError) break;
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
