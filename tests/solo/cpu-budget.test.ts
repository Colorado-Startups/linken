// SPDX-License-Identifier: Apache-2.0
// The CPU budget at 5,000 fictional connections: every tool a member calls again and again answers within it,
// through a whole MCP request on a Durable Object's SQLite (the stand-in in fake-durable.ts), as the Worker runs it.
// Workers Free stops a request at 10 ms of CPU, and a Durable Object has the same limit per invocation
// (developers.cloudflare.com/workers/platform/limits and /durable-objects/platform/limits, read 2026-12-07).
//
// | Check | Rule |
// | Goal | the mean of many calls is under 5 ms |
// | Limit | 95% of calls are under 10 ms. One call can carry a garbage collection: on Ubuntu CI, one linken_status |
// |       | call took 12.90 ms against a mean of 1.67 ms. Cloudflare stops a Worker that hits the limit consistently, |
// |       | not one that infrequently runs over (/workers/platform/limits, read 2026-12-07) |
// | Clock | this thread's CPU time (process.threadCpuUsage), as the limit counts CPU |
// | Alone | tests/solo runs after the rest (npm test): other test files on the same cores made every call here 3 to |
// |       | 5 times slower on CI |
// | Linux | Linux runners judge. Workers do not run on macOS or Windows. The macOS runner swung: its rebuild mean was |
// |       | 6.51 ms beside other tests and 7.24 ms alone. Windows counts thread CPU in ticks of about 15.6 ms. Both |
// |       | still run every other check here and print their numbers |
//
// A new export loads as the Linken app sends it: chunks of at most half of rowsPerCall rows, then finish calls of at
// most rowsPerCall rows (src/load.ts), each judged here. archive_load makes the same calls in one process under Node, so it is not judged. After a rules or mission
// change, the rebuild runs in calls of at most rowsPerCall rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseExport, readsFile } from '../../src/export.ts';
import { levelOf } from '../../src/levels.ts';
import { loadBegin, loadFinish, loadRows } from '../../src/load.ts';
import { scoreCandidate, missionTerms } from '../../src/grow.ts';
import { loadRules } from '../../src/rater.ts';
import { listSnapshots, snapshotBegin, snapshotDiff, snapshotFinish, snapshotRows, snapshotStatus } from '../../src/snapshots.ts';
import { durableSql, sqlFiles } from '../../src/state.ts';
import { allyCandidates, appendEvent, readConnections } from '../../src/store.ts';
import { writeBigExport } from '../big-export.ts';
import { fakeDurableStorage } from '../fake-durable.ts';
import { fakeLinkedIn, liveConfig, tempDir } from '../fake-linkedin.ts';
import { call } from '../rpc.ts';

const BUDGET_MS = 5;
const ROWS_PER_CALL = 250;
const LIMIT_MS = 10;
const CALLS = 40;
const ROUNDS = 4;
/** Whether this runner judges the budget: see the table above. */
const JUDGED = process.platform === 'linux';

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

/** The CPU time of each of CALLS calls, after one call to warm up. */
async function costsOf(fn: () => Promise<unknown>): Promise<number[]> {
  await fn();
  const costs: number[] = [];
  for (let i = 0; i < CALLS; i++) {
    const start = cpu();
    await fn();
    costs.push(cpu() - start);
  }
  return costs;
}

const meanOf = (costs: number[]) => costs.reduce((a, b) => a + b, 0) / costs.length;

/** The call that 95% of calls take no longer than. */
const p95Of = (costs: number[]) => [...costs].sort((a, b) => a - b)[Math.ceil(costs.length * 0.95) - 1];

const summary = (costs: number[]) => `mean ${meanOf(costs).toFixed(2)} ms, 95% within ${p95Of(costs).toFixed(2)} ms, max ${Math.max(...costs).toFixed(2)} ms`;

/** What is wrong with these costs: a mean at the goal, or 95% of calls not within the limit. */
function overBudget(label: string, costs: number[]): string[] {
  const [mean, p95] = [meanOf(costs), p95Of(costs)];
  return [
    ...(mean >= BUDGET_MS ? [`${label}: mean ${mean.toFixed(2)} ms, goal ${BUDGET_MS} ms`] : []),
    ...(p95 >= LIMIT_MS ? [`${label}: 95% within ${p95.toFixed(2)} ms, limit ${LIMIT_MS} ms`] : []),
  ];
}

/** Fails on a Linux runner; elsewhere prints what a Linux runner would fail on. */
function judge(t: { diagnostic: (message: string) => void }, over: string[]): void {
  if (JUDGED) assert.deepEqual(over, [], 'over the CPU budget');
  else for (const line of over) t.diagnostic(`not judged on ${process.platform}: ${line}`);
}

/** Calls a tool until it stops answering with a progress error, and returns what each call said and cost. */
async function untilDone(name: string, args: Record<string, unknown> = {}) {
  const said: string[] = [];
  const costs: number[] = [];
  for (let i = 0; i < 5000 / ROWS_PER_CALL + 5; i++) {
    const start = cpu();
    const r = await call(config, linkedin.transport, name, args, env);
    costs.push(cpu() - start);
    if (!r.isError) return { said, costs };
    said.push(r.content[0].text);
  }
  assert.fail(`${name} still had work after ${5000 / ROWS_PER_CALL + 5} calls: ${said.at(-1)}`);
}

const loading = (async () => {
  await tool('archive_load', { path: big.dir });
  // 2,500 removals and skips over 60 days, the last two hours ago: half of a long clean-up, with no sitting open.
  const end = now.getTime() - 2 * 3_600_000;
  const gap = Math.floor((60 * 86_400_000) / 2500);
  for (let i = 0; i < 2500; i++) appendEvent(config, { time: new Date(end - (2499 - i) * gap).toISOString(), url: big.urls[i], action: i % 5 ? 'removed' : 'skipped' });
})();

test(`every repeated tool answers within the CPU budget at 5,000 connections, through a whole request on Worker state`, async (t) => {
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
    ['game_state', () => tool('game_state')],
    ['game_quests', () => tool('game_quests')],
    ['game_topvoice', () => tool('game_topvoice')],
    ['game_guide', () => tool('game_guide', { id: 'lightbringers_code' })],
  ];
  const over: string[] = [];
  for (const [label, fn] of calls) {
    const costs = await costsOf(fn);
    t.diagnostic(`${label.padEnd(42)} ${summary(costs)}`);
    over.push(...overBudget(label, costs));
  }
  judge(t, over);
});

test(`a rules change rebuilds levels and matches ${ROWS_PER_CALL} rows a call, within the CPU budget, and ends where a full rebuild would`, async (t) => {
  await loading;
  // Mission words for nearly every company, then a word for none: each change moves almost every row's level and
  // match count, the worst case for a step. ROUNDS changes, ending on the words, so the checks below have matches.
  // Each change takes 5000 / ROWS_PER_CALL calls for levels and as many for matches.
  const words = ['acme', 'northwind', 'globex', 'initech', 'umbrella', 'fiverr', 'hooli', 'stark'];
  const progress = (doing: string) => Array.from({ length: 5000 / ROWS_PER_CALL - 1 }, (_, i) => `Linken is ${doing}: ${(i + 1) * ROWS_PER_CALL} of 5000 done. Call this tool again to go on.`);
  const costs: number[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    files.write('rater.json', JSON.stringify({ mission: round % 2 ? words : ['sample-no-match'] }));
    const rated = await untilDone('connections_summary');
    assert.deepEqual(rated.said, progress('re-rating your connections for changed rules'), `round ${round}`);
    const matched = await untilDone('people_suggest', { limit: 5 });
    assert.deepEqual(matched.said, progress('re-matching your connections to changed mission words'), `round ${round}`);
    costs.push(...rated.costs, ...matched.costs);
  }
  t.diagnostic(`rebuild, ${costs.length} calls: ${summary(costs)}`);
  judge(t, overBudget('rebuild', costs));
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

for (const capture of [false, true]) test(`a new export loads in chunks of ${ROWS_PER_CALL / 2} rows ${capture ? 'with' : 'without'} snapshot capture, each within the CPU budget`, async (t) => {
  await loading;
  // The app parses the export on the device. Each call here starts from its JSON request body, as the Worker's does.
  const parsed = parseExport(new Map(readdirSync(big.dir).filter((n) => readsFile(n.toLowerCase())).map((n) => [n.toLowerCase(), readFileSync(join(big.dir, n), 'utf8')])));
  const costs: Record<string, number[]> = { begin: [], 'people chunk': [], 'threads chunk': [], finish: [] };
  const timed = <T>(label: string, body: unknown, fn: (input: never) => T): T => {
    const json = JSON.stringify(body);
    const start = cpu();
    const out = fn(JSON.parse(json) as never);
    JSON.stringify(out);
    costs[label].push(cpu() - start);
    return out;
  };
  const { load, rows_per_call: size } = timed('begin', {
    people: parsed.people.length, threads: parsed.threads.length, has: parsed.has,
    ...(capture ? { snapshot: { capturedAt: now.toISOString(), complete: true } } : {}),
  }, (input) => loadBegin(config, env, input));
  assert.equal(size, ROWS_PER_CALL / 2);
  for (const [kind, rows] of [['people', parsed.people], ['threads', parsed.threads]] as const) {
    for (let at = 0; at < rows.length; at += size!) timed(`${kind} chunk`, { load, kind, at, rows: rows.slice(at, at + size!) }, (input) => loadRows(config, input));
  }
  // Marks made while the load is open: the first finish call re-rates those rows.
  for (const url of big.urls.slice(10, 13)) await tool('connections_mark', { url, action: 'keep' });
  let saved = timed('finish', { load }, (input) => loadFinish(config, input));
  while (!saved.done) saved = timed('finish', { load }, (input) => loadFinish(config, input));
  const over: string[] = [];
  for (const [label, list] of Object.entries(costs)) {
    t.diagnostic(`${label.padEnd(14)} ${list.length} calls: ${summary(list)}`);
    over.push(...overBudget(label, list));
  }
  judge(t, over);
  assert.equal(saved.connections, 5000);
  if (capture) {
    assert.ok(saved.snapshot && 'status' in saved.snapshot);
    assert.equal(saved.snapshot.status, 'ready');
    assert.equal(saved.snapshot.observed, 5000);
  }
  const kept = readConnections(config).filter((c) => big.urls.slice(10, 13).includes(c.url));
  assert.deepEqual(kept.map((c) => [c.mark, c.tier]), [['keep', 'KEEP'], ['keep', 'KEEP'], ['keep', 'KEEP']]);
  assert.equal((await tool('connections_summary')).capacity.active > 0, true);
});

test('a 5,000-row snapshot capture takes chunks of 250 rows beside 5,000 stored connections, each call within the CPU budget', async (t) => {
  await loading;
  const costs: Record<string, number[]> = { begin: [], chunk: [], 'chunk retry': [], finish: [] };
  const timed = <T>(label: string, body: unknown, fn: (input: never) => T): T => {
    const json = JSON.stringify(body);
    const start = cpu();
    const out = fn(JSON.parse(json) as never);
    JSON.stringify(out);
    costs[label].push(cpu() - start);
    return out;
  };
  for (let minute = 0; minute < 60; minute += 1) {
    const importId = crypto.randomUUID();
    snapshotFinish(config, { importId, load: snapshotBegin(config, { importId, kind: 'connections', capturedAt: `2025-01-01T00:${String(minute).padStart(2, '0')}:00Z`, provenance: { source: 'connections-export', complete: true }, expectedRows: 0 }).load });
  }
  const rows = big.urls.map((url, i) => ({ url, name: `Sample ${i}` }));
  const importId = crypto.randomUUID();
  const { load, rowsPerCall } = timed('begin', { importId, kind: 'connections', capturedAt: '2026-01-01', provenance: { source: 'connections-export', complete: true }, expectedRows: rows.length }, (input) => snapshotBegin(config, input));
  for (let at = 0; at < rows.length; at += rowsPerCall) timed('chunk', { importId, load, at, observations: rows.slice(at, at + rowsPerCall) }, (input) => snapshotRows(config, input));
  for (let at = 0; at < rows.length; at += rowsPerCall * 4) timed('chunk retry', { importId, load, at, observations: rows.slice(at, at + rowsPerCall) }, (input) => snapshotRows(config, input));
  const ready = timed('finish', { importId, load }, (input) => snapshotFinish(config, input));
  const repeated: [string, number[]][] = [
    ['status', await costsOf(async () => snapshotStatus(config, { load }))],
    ['list (60 past the first)', await costsOf(async () => listSnapshots(config, { kind: 'connections', limit: 100, cursor: load }))],
  ];
  const chunks = costs.chunk;
  const over: string[] = [];
  for (const [label, list] of [...Object.entries(costs), ...repeated]) {
    t.diagnostic(`${label.padEnd(24)} ${list.length} calls: ${summary(list)}`);
    over.push(...overBudget(label, list));
  }
  t.diagnostic(`chunk first five mean ${meanOf(chunks.slice(0, 5)).toFixed(2)} ms, last five mean ${meanOf(chunks.slice(-5)).toFixed(2)} ms`);
  judge(t, over);
  assert.deepEqual([ready.status, ready.received, ready.observed, chunks.length], ['ready', 5000, 5000, 20]);
});

test('snapshot comparison pages of a 5,000-row pair and of 100,000 duplicate rows each stay within the CPU budget', async (t) => {
  await loading;
  const importId = '5c0e1a2b-3d4f-4a6b-8c9d-0e1f2a3b4c5d';
  const followers = (day: string, rows: { url: string; name?: string }[]) => {
    const { load } = snapshotBegin(config, { importId, kind: 'followers', capturedAt: day, provenance: { source: 'manual-paste', complete: true }, expectedRows: rows.length });
    for (let at = 0; at < rows.length; at += 250) snapshotRows(config, { importId, load, at, observations: rows.slice(at, at + 250) });
    return snapshotFinish(config, { importId, load }).load;
  };
  const people = big.urls.map((url, i) => ({ url, name: `Sample ${i}` }));
  const dups = Array.from({ length: 100_000 }, (_, i) => people[i % 2]);
  followers('2026-02-01', people);
  const changed = followers('2026-02-02', people.map((p, i) => (i % 10 === 0 ? { url: p.url } : p)).filter((_, i) => i % 25 !== 1));
  const heavy = followers('2026-02-03', dups);
  const same = followers('2026-02-04', dups);
  const pagesOf = (load: string) => {
    const costs: number[] = [];
    for (let cursor: string | undefined; ;) {
      const start = cpu();
      const page = snapshotDiff(config, { load, limit: 100, cursor });
      costs.push(cpu() - start);
      if (page.nextCursor === null) return costs;
      cursor = page.nextCursor;
    }
  };
  const runs: [string, number[]][] = [
    ['5,000-row pair, pages of 100', pagesOf(changed)],
    ['100,000 duplicates after 5,000', pagesOf(heavy)],
    ['100,000 duplicates twice', await costsOf(async () => snapshotDiff(config, { load: same }))],
  ];
  const over: string[] = [];
  for (const [label, costs] of runs) {
    t.diagnostic(`${label.padEnd(32)} ${costs.length} calls: ${summary(costs)}`);
    over.push(...overBudget(label, costs));
  }
  judge(t, over);
  assert.deepEqual(snapshotDiff(config, { load: same }).scanned, 2);
});

test('manual snapshot paste stores 5,000 followers in bounded MCP requests within the CPU budget', async (t) => {
  await loading;
  const importId = crypto.randomUUID();
  const costs: Record<string, number[]> = { begin: [], paste: [], retry: [], finish: [] };
  const timed = async (label: string, name: string, args: Record<string, unknown>) => {
    const json = JSON.stringify(args);
    const start = cpu();
    const out = await tool(name, JSON.parse(json));
    JSON.stringify(out);
    costs[label].push(cpu() - start);
    return out;
  };
  const { load, rowsPerCall } = await timed('begin', 'snapshot_begin', {
    importId, kind: 'followers', capturedAt: '2026-03-01', complete: true, expectedRows: big.urls.length,
  });
  for (let at = 0; at < big.urls.length; at += rowsPerCall) {
    const text = big.urls.slice(at, at + rowsPerCall).map((url, i) => `Sample ${at + i}\t${url}`).join('\n');
    const args = { importId, load, at, text };
    const saved = await timed('paste', 'snapshot_paste', args);
    assert.equal(saved.stored, rowsPerCall);
    assert.equal((await timed('retry', 'snapshot_paste', args)).repeated, true);
  }
  const ready = await timed('finish', 'snapshot_finish', { importId, load });
  const over: string[] = [];
  for (const [label, list] of Object.entries(costs)) {
    t.diagnostic(`${label.padEnd(14)} ${list.length} calls: ${summary(list)}`);
    over.push(...overBudget(label, list));
  }
  judge(t, over);
  assert.deepEqual([ready.status, ready.received, ready.observed], ['ready', 5000, 5000]);
});
