// SPDX-License-Identifier: Apache-2.0
// The export load in calls (src/load.ts) on Worker state, the way the Linken app drives it: chunks in any order and
// repeated, a missing chunk, the wait while a save runs, a mark made mid-load, a newer load, bad chunks, twin threads,
// and a save an earlier run left. Last, the parser (src/export.ts) imports nothing that ties it to Node. Every person
// is fictional (tests/big-export.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { archiveLoad } from '../src/archive.ts';
import { LinkError, type Config } from '../src/core.ts';
import { parseExport, readsFile, type Parsed, type Thread } from '../src/export.ts';
import { loadBegin, loadFinish, loadParsed, loadRows, loadStatus, type Finished, type Saved } from '../src/load.ts';
import * as loadModule from '../src/load.ts';
import { loadKeep, loadRules } from '../src/rater.ts';
import { listSnapshots, snapshotBegin, snapshotDiff, snapshotStatus, type SnapshotSummary } from '../src/snapshots.ts';
import { durableSql, filesOf, metaOf, readDoc, setMeta, sqlFiles, stateOf, StateCorruptError, writeDoc } from '../src/state.ts';
import { readConnections, removalEvents } from '../src/store.ts';
import { writeBigExport } from './big-export.ts';
import { fakeDurableStorage } from './fake-durable.ts';
import { fakeLinkedIn, liveConfig, tempDir } from './fake-linkedin.ts';
import { call } from './rpc.ts';
import { makeZip, type Item } from './zip-writer.ts';

const ENV = { LINKEN_DRY_RUN: '1' };
const NOW = new Date('2026-11-20T12:00:00Z');
const linkedin = fakeLinkedIn();
const SAVING = (done: number, total: number) =>
  `Linken is saving a newly loaded export: ${done} of ${total} rows. Call this tool again in a moment. If this stays, open the Linken app, or run archive_load again, to finish the load.`;

/** A config on fresh Durable Object state, with a row limit per call when given. */
function workerConfig(rowsPerCall?: number): Config {
  const sql = durableSql(fakeDurableStorage());
  return { ...liveConfig(), dryRun: true, ...(rowsPerCall ? { rowsPerCall } : {}), state: { sql, files: sqlFiles(sql) } };
}

/** A fictional export of `count` people, parsed as the app parses it. */
function exportOf(count: number): { dir: string; urls: string[]; parsed: Parsed } {
  const big = writeBigExport(join(tempDir(), 'export'), count, NOW);
  const files = new Map(readdirSync(big.dir).filter((n) => readsFile(n.toLowerCase())).map((n) => [n.toLowerCase(), readFileSync(join(big.dir, n), 'utf8')]));
  return { dir: big.dir, urls: big.urls, parsed: parseExport(files) };
}

type Chunk = { kind: 'people' | 'threads'; at: number; rows: unknown[] };
const chunksOf = (kind: Chunk['kind'], rows: unknown[], size: number): Chunk[] =>
  Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => ({ kind, at: i * size, rows: rows.slice(i * size, (i + 1) * size) }));
const allChunks = (parsed: Parsed, size: number) => [...chunksOf('people', parsed.people, size), ...chunksOf('threads', parsed.threads, size)];
const begin = (config: Config, parsed: Parsed) => loadBegin(config, ENV, { people: parsed.people.length, threads: parsed.threads.length, has: parsed.has }).load;

/** Calls finish until it says done; returns every answer. */
function finishAll(config: Config, load: string): (Saved | Finished)[] {
  const answers: (Saved | Finished)[] = [loadFinish(config, { load })];
  while (!answers.at(-1)!.done) answers.push(loadFinish(config, { load }));
  return answers;
}

/** What a load leaves: the connections, the inbox rows and what the derived columns came from. */
function stored(config: Config) {
  const sql = stateOf(config).sql;
  return {
    connections: readConnections(config),
    inbox: sql.all('SELECT seq, id, last, data FROM inbox ORDER BY seq'),
    derived: ['levels_from', 'matched_from', 'levels_from_at', 'matched_from_at'].map((key) => metaOf(sql, key)),
    tables: sql.all("SELECT name FROM sqlite_master WHERE name LIKE 'load_%'"),
  };
}

async function tool(config: Config, name: string, args: Record<string, unknown> = {}) {
  return call(config, linkedin.transport, name, args, ENV);
}

test('a load in calls of 100 rows, chunks out of order and one sent twice, stores what one load in a single call stores', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW.getTime() });
  const { parsed } = exportOf(1201);
  const one = workerConfig();
  const { load: _whole, ...whole } = loadParsed(one, ENV, parsed);

  const split = workerConfig(200);
  const opened = loadBegin(split, ENV, { people: parsed.people.length, threads: parsed.threads.length, has: parsed.has });
  assert.equal(opened.rows_per_call, 100, 'a chunk takes half of rowsPerCall rows');
  const sends = allChunks(parsed, 100).reverse();
  sends.splice(3, 0, sends[0]);
  for (const c of sends) assert.deepEqual(loadRows(split, { load: opened.load, ...c }), { load: opened.load, kind: c.kind, at: c.at, stored: c.rows.length });
  const answers = finishAll(split, opened.load);
  const total = parsed.people.length + parsed.threads.length;
  assert.equal(answers.length, Math.ceil(total / 200), 'each call saves rowsPerCall rows, and the last one finishes');
  answers.slice(0, -1).forEach((a, i) => assert.deepEqual(a, { done: false, load: opened.load, saved: (i + 1) * 200, of: total }));
  assert.deepEqual(answers.at(-1), { ...whole, load: opened.load });
  assert.deepEqual(stored(split), stored(one));
  assert.deepEqual(stored(split).tables, [], 'the staging tables are gone');
  assert.deepEqual(loadStatus(split), { open: false });
});

test('finish names the rows that never came and changes nothing; once they come, it saves', async () => {
  const config = workerConfig(200);
  const { parsed } = exportOf(450);
  loadParsed(config, ENV, parsed);
  const before = stored(config);
  const load = begin(config, parsed);
  const people = chunksOf('people', parsed.people, 100);
  for (const c of people.filter((c) => c.at !== 200)) loadRows(config, { load, ...c });
  assert.throws(() => loadFinish(config, { load }), {
    message: `Export load ${load} has 350 of 450 people and 0 of ${parsed.threads.length} threads. Send the people from row 200 and the threads from row 0, then finish again. Nothing changed.`,
  });
  assert.deepEqual(stored(config).connections, before.connections);
  assert.notEqual((await tool(config, 'connections_list')).isError, true, 'the tools still read the stored rows');
  loadRows(config, { load, ...people.find((c) => c.at === 200)! });
  for (const c of chunksOf('threads', parsed.threads, 100)) loadRows(config, { load, ...c });
  assert.equal(finishAll(config, load).at(-1)!.done, true);
  assert.equal(readConnections(config).length, 450);
});

test('while a save runs, the tools that read connections or the inbox wait and nothing can mark; then all goes on', async () => {
  const config = workerConfig(200);
  const { parsed, urls } = exportOf(300);
  loadParsed(config, ENV, parsed);
  const load = begin(config, parsed);
  for (const c of allChunks(parsed, 100)) loadRows(config, { load, ...c });
  const total = 300 + 0 + parsed.threads.length * 2;
  assert.deepEqual(loadFinish(config, { load }), { done: false, load, saved: 200, of: total });

  for (const [name, args] of [['connections_list', {}], ['inbox_next', {}], ['connections_summary', {}], ['connections_mark', { url: urls[3], action: 'keep' }]] as const) {
    const r = await tool(config, name, args);
    assert.equal(r.isError, true, name);
    assert.equal(r.content[0].text, SAVING(200, total), name);
  }
  assert.equal(removalEvents(config).length, 0, 'the refused mark left no event');
  assert.throws(() => loadBegin(config, ENV, { people: 1, threads: 0, has: parsed.has }), { message: `Linken is still saving export load ${load}: 200 of ${total} rows. Finish that load first.` });
  assert.throws(() => loadRows(config, { load, kind: 'people', at: 0, rows: parsed.people.slice(0, 1) }), { message: `Export load ${load} is being saved: all its rows are in.` });
  assert.deepEqual(loadStatus(config), { open: true, load, people: 300, threads: parsed.threads.length, staged: { people: 300, threads: parsed.threads.length }, saving: { saved: 200, of: total } });

  assert.equal(finishAll(config, load).at(-1)!.done, true);
  assert.notEqual((await tool(config, 'connections_list')).isError, true);
  assert.notEqual((await tool(config, 'inbox_next')).isError, true);
  assert.deepEqual(loadStatus(config), { open: false });
});

test('a mark made while a load is open is kept when it saves, as a load after the mark would keep it', async () => {
  const config = workerConfig(200);
  const { parsed, urls } = exportOf(300);
  loadParsed(config, ENV, parsed);
  const load = begin(config, parsed);
  for (const c of allChunks(parsed, 100)) loadRows(config, { load, ...c });
  for (const [url, action] of [[urls[4], 'keep'], [urls[5], 'skipped'], [urls[13], 'remove']]) {
    assert.notEqual((await tool(config, 'connections_mark', { url, action })).isError, true);
  }
  finishAll(config, load);
  const byUrl = new Map(readConnections(config).map((c) => [c.url, c]));
  assert.deepEqual([byUrl.get(urls[4])!.mark, byUrl.get(urls[4])!.tier, byUrl.get(urls[4])!.reason], ['keep', 'KEEP', 'override']);
  assert.equal(byUrl.get(urls[5])!.state, 'skipped');
  assert.deepEqual([byUrl.get(urls[13])!.mark, byUrl.get(urls[13])!.tier], ['remove', 'REMOVE']);
  const kept = readConnections(config);
  loadParsed(config, ENV, parsed);
  assert.deepEqual(readConnections(config), kept);
});

test('a newer load replaces an open one, and the old one takes no more rows', () => {
  const config = workerConfig(200);
  const { parsed } = exportOf(150);
  const old = begin(config, parsed);
  loadRows(config, { load: old, ...allChunks(parsed, 100)[0] });
  const load = begin(config, parsed);
  const gone = `Export load ${old} is not open: a newer load replaced it, or it finished. Start a new load.`;
  assert.throws(() => loadRows(config, { load: old, ...allChunks(parsed, 100)[1] }), { message: gone });
  assert.throws(() => loadFinish(config, { load: old }), { message: gone });
  assert.deepEqual(loadStatus(config).open && loadStatus(config), { open: true, load, people: 150, threads: parsed.threads.length, staged: { people: 0, threads: 0 }, saving: null });
  for (const c of allChunks(parsed, 100)) loadRows(config, { load, ...c });
  assert.equal(finishAll(config, load).at(-1)!.done, true);
  assert.throws(() => loadFinish(config, { load }), { message: `Export load ${load} is not open: a newer load replaced it, or it finished. Start a new load.` });
});

test('a chunk that is too big, out of range or not what the parser writes is refused by row, and nothing is stored', () => {
  const config = workerConfig(200);
  const { parsed } = exportOf(150);
  const load = begin(config, parsed);
  const person = parsed.people[0];
  const refused: [Record<string, unknown>, string][] = [
    [{ kind: 'people', at: 0, rows: parsed.people.slice(0, 101) }, 'A chunk holds at most 100 rows here.'],
    [{ kind: 'people', at: 100, rows: parsed.people.slice(0, 51) }, 'A chunk of people starts at row 0 or later and ends by row 150.'],
    [{ kind: 'people', at: -1, rows: [] }, 'A chunk of people starts at row 0 or later and ends by row 150.'],
    [{ kind: 'groups', at: 0, rows: [] }, 'A chunk holds people or threads.'],
    [{ kind: 'people', at: 10, rows: [person, person, person, { ...person, sent: '2' }] }, "Row 13 is not a person as Linken's export parser writes one."],
    [{ kind: 'people', at: 10, rows: [{ ...person, opened: [null] }] }, "Row 10 is not a person as Linken's export parser writes one."],
    [{ kind: 'people', at: 10, rows: [person, { ...person, url: 'HTTPS://www.linkedin.com/in/Example-Sam/' }] }, "Row 11 is not a person as Linken's export parser writes one."],
    [{ kind: 'threads', at: 1, rows: [{ ...parsed.threads[0], messages: [{ from: 'x' }] }] }, "Row 1 is not a thread as Linken's export parser writes one."],
  ];
  for (const [chunk, message] of refused) assert.throws(() => loadRows(config, { load, ...chunk } as never), { message }, message);
  assert.deepEqual(loadStatus(config).open && (loadStatus(config) as { staged: unknown }).staged, { people: 0, threads: 0 });
  assert.throws(() => loadBegin(config, ENV, { people: 1.5, threads: 0, has: parsed.has }), { message: 'A load starts with how many people and threads the export holds, and which job fields it carries.' });
});

test('twin thread ids in chunks sent out of order keep the first, as a load in one call does', async () => {
  const config = workerConfig(1);
  const thread = (id: string, last: string): Thread => ({ id, title: '', with: ['Sam Sample'], last, messages: [{ from: 'Sam Sample', date: last, text: `about ${id}` }] });
  const threads = [thread('2-a', '2026-11-01T10:00:00.000Z'), thread('2-b', '2026-11-02T10:00:00.000Z'), thread('2-a', '2026-11-03T10:00:00.000Z')];
  const load = loadBegin(config, ENV, { people: 0, threads: 3, has: { company: true, position: true } }).load;
  for (const at of [2, 0, 1]) loadRows(config, { load, kind: 'threads', at, rows: threads.slice(at, at + 1) });
  assert.deepEqual(finishAll(config, load).at(-1), { done: true, load, connections: 0, by_tier: {}, by_reason: {}, inbox_waiting: 2 }, 'it counts the threads it kept');
  assert.deepEqual(stateOf(config).sql.all('SELECT seq, id, last FROM inbox ORDER BY seq').map((row) => ({ ...row })), [
    { seq: 1, id: '2-a', last: '2026-11-01T10:00:00.000Z' },
    { seq: 2, id: '2-b', last: '2026-11-02T10:00:00.000Z' },
  ]);
  const next = JSON.parse((await tool(config, 'inbox_next')).content[0].text);
  assert.equal(next.waiting, 2);
});

test('archive_load finishes a save an earlier run left, then loads the new export', async () => {
  const config = workerConfig(200);
  const first = exportOf(300);
  const load = begin(config, first.parsed);
  for (const c of allChunks(first.parsed, 100)) loadRows(config, { load, ...c });
  assert.equal(loadFinish(config, { load }).done, false);
  assert.equal((await tool(config, 'connections_list')).isError, true);

  const second = exportOf(200);
  const result = await archiveLoad({ path: second.dir }, config, ENV);
  assert.equal(result.connections, 200);
  assert.deepEqual(readConnections(config).map((c) => c.url), second.urls);
  assert.deepEqual(loadStatus(config), { open: false });
  assert.notEqual((await tool(config, 'connections_list')).isError, true);
});

test('an unreadable open load is named; archive_load replaces it, and one whose save started says to restore', async () => {
  const config = workerConfig(100);
  const { dir, parsed } = exportOf(150);
  const sql = stateOf(config).sql;
  begin(config, parsed);
  for (const raw of ['{not json', 'null']) {
    setMeta(sql, 'load_open', raw);
    assert.throws(() => loadStatus(config), (e: Error) => e instanceof StateCorruptError && e.message.endsWith('is not what Linken wrote. Start a new load: it replaces this one.'), raw);
    assert.equal((await archiveLoad({ path: dir }, config, ENV)).connections, 150, raw);
    assert.deepEqual(loadStatus(config), { open: false });
  }
  setMeta(sql, 'load_open', '{not json');
  setMeta(sql, 'load_saving', JSON.stringify({ load: 'x', phases: [0, 0, 0, 0], phase: 0, at: 0, done: 0, total: 0 }));
  assert.throws(() => loadStatus(config), { message: /is not what Linken wrote\. Restore linken\.db from a backup/ });
  setMeta(sql, 'load_saving', '[]');
  assert.throws(() => loadBegin(config, ENV, { people: 1, threads: 0, has: parsed.has }), { message: /being saved .* is not what Linken wrote\. Restore linken\.db/ });
});

test('the parser imports nothing that ties it to Node, so the Linken app can run it', () => {
  const importsOf = (file: string) => [...readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').matchAll(/^import\s.*?from\s+'([^']+)'/gms)].map((m) => m[1]);
  assert.deepEqual(importsOf('export.ts'), ['./csv.ts', './errors.ts']);
  assert.deepEqual(importsOf('csv.ts'), []);
  assert.deepEqual(importsOf('errors.ts'), []);
});

test('chunked load and loadParsed commit export-profile and export-baseline on completion only', () => {
  const config = workerConfig(1);
  const priorProfile = { headline: 'Prior headline' };
  const priorBaseline = { shareDates: ['2026-01-01'] };
  writeDoc(config, 'export-profile', priorProfile);
  writeDoc(config, 'export-baseline', priorBaseline);

  assert.throws(() => loadBegin(config, ENV, { people: 0, threads: 0, has: { company: true, position: true }, ownerProfile: { headline: 123 as never } }), /ownerProfile\.headline/);
  assert.throws(() => loadBegin(config, ENV, { people: 0, threads: 0, has: { company: true, position: true }, shareDates: ['2026-02-30'] }), /YYYY-MM-DD/);

  const connections = 'First Name,Last Name,URL,Email Address,Company,Position,Connected On\nAnn,Example,https://www.linkedin.com/in/example-ann,,Acme,Founder,1 Jan 2020\nBen,Example,https://www.linkedin.com/in/example-ben,,Acme,Engineer,2 Jan 2020\n';
  const profile = 'First Name,Last Name,Headline,Summary,Industry\nOlive,Owner,Founder building open local autonomy,Small factory robots,Robotics\n';
  const shares = 'Date,ShareLink,ShareCommentary\n2026-02-10 09:00:00 UTC,https://example.com/1,note\n2026-02-15 09:00:00 UTC,https://example.com/2,note\n';
  const parsed = parseExport(new Map([['connections.csv', connections], ['profile.csv', profile], ['shares.csv', shares]]));

  // An aborted load never touches prior docs.
  const aborted = loadBegin(config, ENV, {
    people: parsed.people.length,
    threads: parsed.threads.length,
    has: parsed.has,
    ownerProfile: parsed.ownerProfile,
    shareDates: parsed.shareDates,
  }).load;
  loadRows(config, { load: aborted, kind: 'people', at: 0, rows: parsed.people.slice(0, 1) });
  assert.throws(() => loadFinish(config, { load: aborted }), /Nothing changed/);
  assert.deepEqual(readDoc(config, 'export-profile', () => ({})), priorProfile);
  assert.deepEqual(readDoc(config, 'export-baseline', () => ({})), priorBaseline);

  // Replacing with a real chunked load still keeps prior docs intact until the final phase finishes.
  const load = loadBegin(config, ENV, {
    people: parsed.people.length,
    threads: parsed.threads.length,
    has: parsed.has,
    ownerProfile: parsed.ownerProfile,
    shareDates: parsed.shareDates,
  }).load;
  assert.deepEqual(readDoc(config, 'export-profile', () => ({})), priorProfile);
  assert.deepEqual(readDoc(config, 'export-baseline', () => ({})), priorBaseline);

  loadRows(config, { load, kind: 'people', at: 0, rows: parsed.people.slice(0, 1) });
  loadRows(config, { load, kind: 'people', at: 1, rows: parsed.people.slice(1, 2) });
  const firstStep = loadFinish(config, { load });
  assert.equal(firstStep.done, false);
  assert.deepEqual(readDoc(config, 'export-profile', () => ({})), priorProfile);
  assert.deepEqual(readDoc(config, 'export-baseline', () => ({})), priorBaseline);

  assert.equal(finishAll(config, load).at(-1)!.done, true);
  assert.deepEqual(readDoc(config, 'export-profile', () => ({})), parsed.ownerProfile);
  assert.deepEqual(readDoc(config, 'export-baseline', () => ({})), { shareDates: parsed.shareDates });

  // loadParsed commits the latest export-profile and export-baseline as well.
  const updated = parseExport(new Map([
    ['connections.csv', connections],
    ['profile.csv', 'First Name,Last Name,Headline,Summary,Industry\nOlive,Owner,Updated headline,Updated summary,Automation\n'],
    ['shares.csv', 'Date,ShareLink\n2026-03-01 09:00:00 UTC,https://example.com/3\n'],
  ]));
  assert.equal(loadParsed(config, ENV, updated).done, true);
  assert.deepEqual(readDoc(config, 'export-profile', () => ({})), updated.ownerProfile);
  assert.deepEqual(readDoc(config, 'export-baseline', () => ({})), { shareDates: ['2026-03-01'] });
});

test('loadKeep reads keep_files through sqlFiles inside durableSql and rates loaded connections as keeplist (#223)', () => {
  const config = workerConfig();
  const files = config.state!.files;
  files.write('rater.json', JSON.stringify({ keep_files: ['keep.csv'] }));
  const rules = loadRules(ENV, files);
  assert.throws(() => loadKeep(rules, files), { message: 'Keep file keep.csv in the Linken app does not exist.' });

  files.write('keep.csv', 'URL,Email,First Name,Last Name\nhttps://www.linkedin.com/in/example-kept,,Kay,Keep\n');
  const keep = loadKeep(rules, files);
  assert.equal(keep.urls.has('https://www.linkedin.com/in/example-kept'), true);
  assert.equal(keep.names.has('kay keep'), true);

  const parsed = parseExport(new Map([[
    'connections.csv',
    'First Name,Last Name,URL,Email Address,Company,Position,Connected On\n' +
    'Kay,Keep,https://www.linkedin.com/in/example-kept,,Other Co,Analyst,1 Jan 2020\n' +
    'Dan,Other,https://www.linkedin.com/in/example-other,,Other Co,Analyst,1 Jan 2020\n',
  ]]));
  loadParsed(config, ENV, parsed);
  const byUrl = new Map(readConnections(config).map((c) => [c.url, c]));
  assert.equal(byUrl.get('https://www.linkedin.com/in/example-kept')?.tier, 'PROTECTED');
  assert.equal(byUrl.get('https://www.linkedin.com/in/example-kept')?.reason, 'keeplist');
  assert.equal(byUrl.get('https://www.linkedin.com/in/example-other')?.tier, 'REMOVE');

  const nodeConfig = liveConfig();
  const nodeFiles = filesOf(nodeConfig);
  assert.throws(
    () => loadKeep({ ...rules, keep_files: ['missing-relative-keep.csv'] }, nodeFiles),
    (err: unknown) => err instanceof Error && err.message.includes(join(process.cwd(), 'missing-relative-keep.csv')) && !err.message.includes(nodeConfig.home),
  );
});

test('a mark on a duplicated profile URL survives export reload (#220)', async () => {
  const config = workerConfig();
  const csv =
    'First Name,Last Name,URL,Email Address,Company,Position,Connected On\n' +
    'Ada,One,https://www.linkedin.com/in/example-ada,,Alpha,Engineer,1 Jan 2022\n' +
    'Ada,Two,https://www.linkedin.com/in/example-ada,,Beta,Advisor,2 Jan 2023\n';
  const parsed = parseExport(new Map([['connections.csv', csv]]));
  loadParsed(config, ENV, parsed);
  assert.notEqual((await tool(config, 'connections_mark', { url: 'https://www.linkedin.com/in/example-ada', action: 'keep' })).isError, true);
  loadParsed(config, ENV, parsed);
  const reloaded = readConnections(config);
  assert.equal(reloaded[0]?.mark, 'keep');
  assert.equal(reloaded[1]?.mark, 'keep');
});

test('skip then reload then remove on a duplicated profile URL clears skip across reloads (#220)', async () => {
  const config = workerConfig();
  const csv =
    'First Name,Last Name,URL,Email Address,Company,Position,Connected On\n' +
    'Grace,One,https://www.linkedin.com/in/example-grace,,Alpha,Engineer,1 Jan 2022\n' +
    'Grace,Two,https://www.linkedin.com/in/example-grace,,Beta,Advisor,2 Jan 2023\n';
  const parsed = parseExport(new Map([['connections.csv', csv]]));
  loadParsed(config, ENV, parsed);
  assert.notEqual((await tool(config, 'connections_mark', { url: 'https://www.linkedin.com/in/example-grace', action: 'skipped' })).isError, true);
  loadParsed(config, ENV, parsed);
  assert.notEqual((await tool(config, 'connections_mark', { url: 'https://www.linkedin.com/in/example-grace', action: 'remove' })).isError, true);
  loadParsed(config, ENV, parsed);
  const reloaded = readConnections(config);
  assert.equal(reloaded[0]?.mark, 'remove');
  assert.equal(reloaded[0]?.state, undefined);
  assert.equal(reloaded[1]?.mark, 'remove');
  assert.equal(reloaded[1]?.state, undefined);
});

const CAPTURE = { capturedAt: '2026-11-01', complete: true };
const history = (config: Config) => listSnapshots(config, { kind: 'connections' }).captures;
const beginCapture = (config: Config, parsed: Parsed, snapshot: unknown) =>
  loadBegin(config, ENV, { people: parsed.people.length, threads: parsed.threads.length, has: parsed.has, snapshot } as Parameters<typeof loadBegin>[2]).load;

test('capability: the load namespace exposes the existing snapshot history reads and advertises them apart from capture', () => {
  const capabilities = Reflect.get(loadModule, 'LOAD_CAPABILITIES');
  const reads = { listSnapshots, snapshotStatus, snapshotDiff };
  for (const [name, fn] of Object.entries(reads)) assert.equal(Reflect.get(loadModule, name), fn, `${name} is the snapshots.ts function itself`);
  assert.deepEqual(capabilities, { snapshotCapture: true, snapshotHistory: true });
  assert.equal(capabilities.snapshotHistory, Object.keys(reads).every((name) => typeof Reflect.get(loadModule, name) === 'function'));
  assert.ok(Object.isFrozen(capabilities));
  const unopened = { ...workerConfig(), get state(): never { throw new Error('storage opened'); } } as Config;
  for (const [name, input, message] of [
    ['listSnapshots', { kind: 'people' }, /connections or followers/],
    ['listSnapshots', { kind: 'followers', limit: 101 }, /page limit/],
    ['listSnapshots', { kind: 'connections', cursor: 'followers@2026-01-01T00:00:00.000Z' }, /history cursor/],
    ['snapshotStatus', { load: 'nope' }, /load id/],
    ['snapshotDiff', { load: 'connections@2026-01-01T00:00:00.000Z', limit: 0 }, /comparison limit/],
    ['snapshotDiff', { load: 'connections@2026-01-01T00:00:00.000Z', cursor: '{}' }, /comparison cursor/],
  ] as const) assert.throws(() => Reflect.get(loadModule, name)(unopened, input), message, `${name} rejects before storage opens`);
});

test('snapshot: a chunked load with explicit capture metadata turns ready only when its save ends, and the next load compares to it', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW.getTime() });
  const config = workerConfig(200);
  const { parsed } = exportOf(300);
  const capabilities = Reflect.get(loadModule, 'LOAD_CAPABILITIES');
  assert.equal(capabilities?.snapshotCapture, true, 'a namespace import discovers capture support before using it');
  assert.ok(Object.isFrozen(capabilities), 'no caller can change what this core advertises');
  const load = beginCapture(config, parsed, CAPTURE);
  for (const c of allChunks(parsed, 100)) loadRows(config, { load, ...c });
  let answer: Saved | Finished;
  while (!(answer = loadFinish(config, { load })).done) assert.deepEqual(history(config), [], 'no history before the whole save ends');
  const { snapshot, ...finished } = answer as Finished & { snapshot: SnapshotSummary };
  assert.deepEqual(snapshot, {
    load: 'connections@2026-11-01T00:00:00.000Z', kind: 'connections', capturedAt: '2026-11-01T00:00:00.000Z',
    provenance: { source: 'connections-export', complete: true }, expectedRows: 300, received: 300, observed: 300, status: 'ready',
  });
  const legacy = workerConfig();
  const { load: _legacy, ...plain } = loadParsed(legacy, ENV, parsed);
  assert.deepEqual({ ...finished, load: undefined }, { ...plain, load: undefined }, 'the load answers what a load without metadata answers');
  assert.deepEqual(stored(config), stored(legacy), 'and stores the same rows');
  assert.deepEqual(history(config), [snapshot]);
  assert.equal(snapshotDiff(config, { load: snapshot.load }).baseline, true);

  const people = parsed.people.slice(2).map((p, i) => (i === 0 ? { ...p, first: 'Renamed' } : p));
  const next = loadParsed(config, ENV, { ...parsed, people }, { snapshot: { capturedAt: '2026-11-08T09:30:00Z', complete: true } }) as Finished & { snapshot: SnapshotSummary };
  assert.equal(next.snapshot.load, 'connections@2026-11-08T09:30:00.000Z');
  const diff = snapshotDiff(config, { load: next.snapshot.load, limit: 100 });
  assert.equal(diff.previous?.load, snapshot.load);
  assert.deepEqual(diff.changes.map((c) => [c.type, c.url]).sort(), [
    ['not-observed', parsed.people[0].url], ['not-observed', parsed.people[1].url], ['observation-changed', parsed.people[2].url],
  ].sort());
});

test('snapshot: an unfinished, short or replaced load never records a capture, and a load without metadata records none', () => {
  const config = workerConfig(200);
  const { parsed } = exportOf(300);
  const captures = () => stateOf(config).sql.all('SELECT id FROM snapshot_captures');
  const first = beginCapture(config, parsed, CAPTURE);
  for (const c of chunksOf('people', parsed.people, 100).slice(1)) loadRows(config, { load: first, ...c });
  assert.throws(() => loadFinish(config, { load: first }), /has 200 of 300 people/);
  assert.deepEqual(captures(), [], 'a short load reserves nothing');
  const second = beginCapture(config, parsed, CAPTURE);
  assert.throws(() => loadRows(config, { load: first, kind: 'people', at: 0, rows: parsed.people.slice(0, 1) }), /is not open/);
  for (const c of allChunks(parsed, 100)) loadRows(config, { load: second, ...c });
  assert.equal(loadFinish(config, { load: second }).done, false);
  assert.deepEqual(history(config), [], 'a save in progress is not history');
  assert.equal(finishAll(config, second).at(-1)!.done, true);
  assert.equal(history(config).length, 1);

  const legacy = workerConfig();
  const answer = loadParsed(legacy, ENV, parsed);
  assert.equal('snapshot' in answer, false);
  assert.deepEqual(stateOf(legacy).sql.all('SELECT id FROM snapshot_captures'), []);
  assert.deepEqual(loadStatus(config), { open: false });
});

test('snapshot: a save that fails mid-capture or in its last step resumes to one capture, ready only with the load', () => {
  const storage = fakeDurableStorage();
  const sql = durableSql(storage);
  let failOn: RegExp | undefined;
  const flaky = { ...sql, run: (query: string, ...params: Parameters<typeof sql.run>[1][]) => {
    if (failOn?.test(query)) {
      failOn = undefined;
      throw new Error('refused by the test');
    }
    sql.run(query, ...params);
  } };
  const config: Config = { ...liveConfig(), dryRun: true, rowsPerCall: 200, state: { sql: flaky, files: sqlFiles(sql) } };
  const { parsed } = exportOf(300);
  const load = beginCapture(config, parsed, CAPTURE);
  for (const c of allChunks(parsed, 100)) loadRows(config, { load, ...c });
  failOn = /INSERT INTO snapshot_rows/;
  assert.throws(() => finishAll(config, load), /refused by the test/);
  failOn = /DROP TABLE load_inbox/;
  assert.throws(() => finishAll(config, load), /refused by the test/);
  assert.deepEqual(history(config), [], 'the failed last step left the capture open');
  assert.equal(loadStatus(config).open, true);
  const done = finishAll(config, load).at(-1) as Finished & { snapshot: SnapshotSummary };
  assert.deepEqual([done.snapshot.received, done.snapshot.observed, done.snapshot.status], [300, 300, 'ready']);
  assert.deepEqual(history(config), [done.snapshot]);
  assert.equal(sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM snapshot_rows')[0].n, 300);

  const left = beginCapture(config, parsed, { capturedAt: '2026-11-02', complete: false });
  for (const c of allChunks(parsed, 100)) loadRows(config, { load: left, ...c });
  assert.equal(loadFinish(config, { load: left }).done, false);
  loadParsed(config, ENV, parsed);
  assert.deepEqual(history(config).map((c) => [c.capturedAt, c.provenance.complete]), [['2026-11-02T00:00:00.000Z', false], ['2026-11-01T00:00:00.000Z', true]], 'archive_load finishes the left save and its capture');
});

test('snapshot: capture metadata is explicit and checked before anything changes', async () => {
  const config = workerConfig();
  const { parsed, dir } = exportOf(3);
  const open = begin(config, parsed);
  for (const bad of [{ capturedAt: '2026-11-01' }, { complete: true }, { capturedAt: parsed.from, complete: 'yes' }, { ...CAPTURE, from: parsed.from }, { capturedAt: '2026-02-30', complete: true }, { capturedAt: '\ud800', complete: true }, null]) {
    assert.throws(() => beginCapture(config, parsed, bad), /A snapshot/);
    assert.throws(() => loadParsed(config, ENV, parsed, { snapshot: bad as never }), /A snapshot/);
    await assert.rejects(archiveLoad({ path: join(dir, 'missing'), snapshot: bad as never }, config, ENV), /A snapshot/);
  }
  assert.equal(loadStatus(config).open && loadStatus(config).load, open, 'the open load was left as it was');
  assert.deepEqual(history(config), []);
  const out = await archiveLoad({ path: dir, snapshot: CAPTURE }, config, ENV);
  assert.deepEqual(out.snapshot, history(config)[0]);
  assert.equal((out.snapshot as SnapshotSummary).expectedRows, 3);
});

test('snapshot: a missing profile URL, a bad name or two names for one profile skip the capture with a reason, and the load still saves', async () => {
  const csv = (rows: string[]) => parseExport(new Map([['connections.csv', `First Name,Last Name,URL,Email Address,Company,Position,Connected On\n${rows.join('\n')}\n`]]));
  const row = (first: string, last: string, url: string) => `${first},${last},${url},,Alpha,Engineer,1 Jan 2022`;
  const cases: [Parsed, string, number][] = [
    [csv([row('Ada', 'One', 'https://www.linkedin.com/in/example-ada'), row('Bo', 'Two', '')]), 'profile-url', 1],
    [csv([row('Cy', 'Three', 'https://www.linkedin.com/in/example-cy'), row('D'.repeat(250), 'Four', 'https://www.linkedin.com/in/example-d')]), 'name', 1],
    [csv([row('Grace', 'One', 'https://www.linkedin.com/in/example-grace'), row('Grace', 'Two', 'https://www.linkedin.com/in/example-grace')]), 'name-conflict', 0],
    [csv([row('Eve', 'Five', 'https://www.linkedin.com/in/example-eve'), row('Fay', 'Six', `http://linkedin.com/in/example-${'a'.repeat(224)}`)]), 'profile-url', 1],
    [csv([row('Gil', 'Seven', `https://www.linkedin.com/in/example-${'é'.repeat(40)}`)]), 'profile-url', 0],
  ];
  for (const [parsed, skipped, at] of cases) {
    const config = workerConfig();
    const plain = workerConfig();
    const answer = loadParsed(config, ENV, parsed, { snapshot: CAPTURE });
    const { load: _plain, ...legacy } = loadParsed(plain, ENV, parsed);
    assert.deepEqual(answer, { ...legacy, load: answer.load, snapshot: { skipped, row: at } }, skipped);
    assert.deepEqual(stored(config), stored(plain), skipped);
    assert.deepEqual(stateOf(config).sql.all('SELECT seq FROM snapshot_captures'), [], `${skipped}: the reserved capture is gone`);
    assert.equal((loadParsed(config, ENV, csv([]), { snapshot: CAPTURE }).snapshot as SnapshotSummary).status, 'ready', `${skipped}: the date is free again`);
  }
  const empty = loadParsed(workerConfig(), ENV, csv([]), { snapshot: CAPTURE }) as Finished & { snapshot: SnapshotSummary };
  assert.deepEqual([empty.snapshot.expectedRows, empty.snapshot.status], [0, 'ready'], 'a genuinely empty complete export is a capture');
});

test('snapshot: a capture keeps marks, and a capture date already taken is refused before the load changes anything', async () => {
  const config = workerConfig(200);
  const { parsed, urls } = exportOf(300);
  loadParsed(config, ENV, parsed);
  assert.notEqual((await tool(config, 'connections_mark', { url: urls[3], action: 'keep' })).isError, true);
  const marks = () => readConnections(config).filter((c) => c.mark !== undefined).map((c) => [c.url, c.mark]);
  const events = removalEvents(config);
  loadParsed(config, ENV, parsed, { snapshot: CAPTURE });
  assert.deepEqual(marks(), [[urls[3], 'keep']]);
  assert.deepEqual(removalEvents(config), events);

  const open = begin(config, parsed);
  assert.throws(() => beginCapture(config, parsed, CAPTURE), { message: "Linken already has a different connections snapshot captured at 2026-11-01T00:00:00.000Z. Use the capture's real time." });
  assert.equal(loadStatus(config).open && loadStatus(config).load, open, 'the open load was left as it was');

  const before = stored(config);
  const late = { capturedAt: '2026-11-05', complete: true };
  const load = beginCapture(config, parsed, late);
  for (const c of allChunks(parsed, 100)) loadRows(config, { load, ...c });
  snapshotBegin(config, { importId: crypto.randomUUID(), kind: 'connections', capturedAt: late.capturedAt, provenance: { source: 'manual-paste', complete: true }, expectedRows: 1 });
  assert.throws(() => loadFinish(config, { load }), /already has a different connections snapshot/);
  assert.deepEqual(loadStatus(config).open && loadStatus(config).saving, null, 'the save never started');
  assert.deepEqual(stored(config).connections, before.connections);
});

test('snapshot: a malformed capture in the save record is named with the restore fix, and status and finish change nothing', () => {
  const config = workerConfig(200);
  const sql = stateOf(config).sql;
  const { parsed } = exportOf(300);
  const load = beginCapture(config, parsed, CAPTURE);
  for (const c of allChunks(parsed, 100)) loadRows(config, { load, ...c });
  assert.equal(loadFinish(config, { load }).done, false);
  const saving = JSON.parse(metaOf(sql, 'load_saving')!);
  const corrupt = (e: Error) => e instanceof StateCorruptError && /being saved .* is not what Linken wrote\. Restore linken\.db from a backup/.test(e.message);
  for (const snapshot of ['x', 7, null, [], { load: 5 }, { load: 'x', extra: 1 }, { skipped: 'other', row: 0 }, { skipped: 'name', row: -1 }]) {
    const raw = JSON.stringify({ ...saving, snapshot });
    setMeta(sql, 'load_saving', raw);
    const tables = () => ['connections', 'inbox', 'snapshot_captures', 'snapshot_rows', 'load_snapshot'].map((t) => sql.all(`SELECT * FROM ${t}`));
    const before = tables();
    assert.throws(() => loadStatus(config), corrupt, JSON.stringify(snapshot));
    assert.throws(() => loadFinish(config, { load }), corrupt, JSON.stringify(snapshot));
    assert.equal(metaOf(sql, 'load_saving'), raw);
    assert.deepEqual(tables(), before);
  }
  assert.deepEqual(history(config), []);
});

const RECOGNIZED_ROW = 'First Name,Last Name,URL,Email Address,Company,Position,Connected On\nAda,Example,https://www.linkedin.com/in/example-ada,,Acme,Founder,1 Jan 2022\n';
const UNKNOWN_ROW = 'Given Name,Family Name,Profile\nAda,Example,https://www.linkedin.com/in/example-ada\n';

function writeFolder(entries: Record<string, string>): string {
  const dir = tempDir();
  for (const [rel, data] of Object.entries(entries)) {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, data);
  }
  return dir;
}

function writeArchiveZip(items: Item[]): string {
  const path = join(tempDir(), 'export.zip');
  writeFileSync(path, makeZip(items));
  return path;
}

test('#293: recognized header-only archives remain valid empty observations with explicit completeness', async () => {
  const headers = [
    ['minimal', 'First Name,Last Name,URL\n'],
    ['blank-lines', 'First Name,Last Name,URL\n\n\r\n'],
    ['notes-preamble', 'Notes:\n"When exporting, some emails may be missing, ""as noted"""\n\nFirst Name,Last Name,URL,Email Address,Company,Position,Connected On\n'],
  ] as const;
  for (const [store, makeConfig] of [['node', liveConfig], ['worker', () => workerConfig()]] as const) {
    for (const [label, csv] of headers) {
      for (const [kind, path] of [
        ['folder', writeFolder({ 'Connections.csv': csv })],
        ['zip', writeArchiveZip([{ name: 'Connections.csv', data: csv }])],
      ] as const) {
        const config = makeConfig();
        const out = await archiveLoad({ path, snapshot: CAPTURE }, config, ENV);
        assert.equal(out.connections, 0, `${store}/${label}/${kind}`);
        assert.deepEqual(readConnections(config), [], `${store}/${label}/${kind}`);
        assert.deepEqual(out.snapshot, {
          load: 'connections@2026-11-01T00:00:00.000Z',
          kind: 'connections',
          capturedAt: '2026-11-01T00:00:00.000Z',
          provenance: { source: 'connections-export', complete: true },
          expectedRows: 0,
          received: 0,
          observed: 0,
          status: 'ready',
        }, `${store}/${label}/${kind}`);
        assert.deepEqual(history(config), [out.snapshot], `${store}/${label}/${kind}`);
      }
    }
  }
});

test('#293: unrecognized nonempty, duplicate-header, malformed, and ambiguous inputs are rejected before load', () => {
  const badCsv = [
    ['unknown-heading', UNKNOWN_ROW],
    ['empty-file', ''],
    ['missing-url', 'First Name,Last Name,Company\nAda,Example,Acme\n'],
    ['missing-last-name', 'First Name,URL,Company\nAda,https://www.linkedin.com/in/example-ada,Acme\n'],
    ['dup-first-name', 'First Name,First Name,Last Name,URL\nAda,Ann,Example,https://www.linkedin.com/in/example-ada\n'],
    ['dup-url', 'First Name,Last Name,URL,URL\nAda,Example,https://www.linkedin.com/in/example-ada,https://www.linkedin.com/in/example-other\n'],
    ['dangling-quote', 'First Name,Last Name,URL\n"'],
    ['unclosed-row', 'First Name,Last Name,URL\n"Ada,Example,https://www.linkedin.com/in/example-ada\n'],
    ['trailing-after-quote', 'First Name,Last Name,URL\nAda,"Ex"ample,https://www.linkedin.com/in/example-ada\n'],
    ['mid-cell-quote', 'First Name,Last Name,URL\nAda,Ex"ample,https://www.linkedin.com/in/example-ada\n'],
    ['empty-quoted-eof', 'First Name,Last Name,URL\n""'],
    ['empty-quoted-lf', 'First Name,Last Name,URL\n""\n'],
    ['empty-quoted-crlf', 'First Name,Last Name,URL\r\n""\r\n\r\n'],
  ] as const;
  for (const [label, csv] of badCsv) {
    assert.throws(
      () => parseExport(new Map([['connections.csv', csv]])),
      (err: unknown) => err instanceof LinkError && /recognized, well-formed/.test(err.message),
      label,
    );
  }
  const quoted = parseExport(new Map([['connections.csv', 'Notes:\n"When exporting, some emails may be missing, ""as noted"""\n\nFirst Name,Last Name,URL,Company\nAda,Example,https://www.linkedin.com/in/example-ada,"Acme, Inc."\n']]));
  assert.equal(quoted.connectionsSchema, 'recognized');
  assert.equal(quoted.people[0].company, 'Acme, Inc.');

  for (const keys of [['a/Connections.csv', 'z/CONNECTIONS.CSV'], ['connections.csv', 'CONNECTIONS.CSV']]) {
    assert.throws(
      () => parseExport(new Map([[keys[0], RECOGNIZED_ROW], [keys[1], UNKNOWN_ROW]])),
      (err: unknown) => err instanceof LinkError && /more than one Connections\.csv/.test(err.message),
      keys.join(' + '),
    );
  }

  const unopened = { ...workerConfig(), get state(): never { throw new Error('storage opened'); } } as Config;
  for (const schema of ['unrecognized', 'other', null, 1] as const) {
    assert.throws(
      () => loadBegin(unopened, ENV, { people: 0, threads: 0, has: { company: false, position: false }, connectionsSchema: schema as never }),
      (err: unknown) => err instanceof LinkError && /recognized, well-formed/.test(err.message),
      `loadBegin:${String(schema)}`,
    );
    assert.throws(
      () => loadParsed(unopened, ENV, { ...quoted, connectionsSchema: schema as never }),
      (err: unknown) => err instanceof LinkError && /recognized, well-formed/.test(err.message),
      `loadParsed:${String(schema)}`,
    );
  }
});

test('#293: unsafe reloads preserve existing connections, marks, notes, ledger, and snapshot history', async () => {
  const controlParsed = parseExport(new Map([['connections.csv', RECOGNIZED_ROW]]));
  const badCases: [string, RegExp, () => string][] = [
    ['unrecognized-folder', /recognized, well-formed/, () => writeFolder({ 'Connections.csv': UNKNOWN_ROW })],
    ['unrecognized-zip', /recognized, well-formed/, () => writeArchiveZip([{ name: 'Connections.csv', data: UNKNOWN_ROW }])],
    ['ambiguous-folder-recognized-first', /more than one Connections\.csv/, () => writeFolder({ 'a/Connections.csv': RECOGNIZED_ROW, 'z/CONNECTIONS.CSV': UNKNOWN_ROW })],
    ['ambiguous-folder-unknown-first', /more than one Connections\.csv/, () => writeFolder({ 'a/CONNECTIONS.CSV': UNKNOWN_ROW, 'z/Connections.csv': RECOGNIZED_ROW })],
    ['ambiguous-folder-both-recognized', /more than one Connections\.csv/, () => writeFolder({ 'a/Connections.csv': RECOGNIZED_ROW, 'b/Connections.csv': RECOGNIZED_ROW })],
    ['ambiguous-zip-subdirs', /more than one Connections\.csv/, () => writeArchiveZip([{ name: 'a/Connections.csv', data: RECOGNIZED_ROW }, { name: 'z/CONNECTIONS.CSV', data: UNKNOWN_ROW }])],
    ['ambiguous-zip-case-recognized-first', /more than one Connections\.csv/, () => writeArchiveZip([{ name: 'Connections.csv', data: RECOGNIZED_ROW }, { name: 'CONNECTIONS.CSV', data: UNKNOWN_ROW }])],
    ['ambiguous-zip-case-unknown-first', /more than one Connections\.csv/, () => writeArchiveZip([{ name: 'CONNECTIONS.CSV', data: UNKNOWN_ROW }, { name: 'Connections.csv', data: RECOGNIZED_ROW }])],
    ['ambiguous-zip-identical-path', /more than one Connections\.csv/, () => writeArchiveZip([{ name: 'Connections.csv', data: RECOGNIZED_ROW }, { name: 'Connections.csv', data: UNKNOWN_ROW }])],
    ['missing-folder', /no Connections\.csv/, () => writeFolder({ 'Profile.csv': 'First Name,Last Name\nOlive,Owner\n' })],
    ['missing-zip', /no Connections\.csv/, () => writeArchiveZip([{ name: 'Profile.csv', data: 'First Name,Last Name\nOlive,Owner\n' }])],
  ];
  for (const [store, makeConfig] of [['node', liveConfig], ['worker', () => workerConfig()]] as const) {
    for (const withSnapshot of [false, true]) {
      const config = makeConfig();
      const controlZip = writeArchiveZip([{ name: 'Connections.csv', data: RECOGNIZED_ROW }]);
      const baseSnap = withSnapshot ? { capturedAt: '2026-11-01', complete: true } : undefined;
      await archiveLoad({ path: controlZip, ...(baseSnap ? { snapshot: baseSnap } : {}) }, config, ENV);
      assert.notEqual((await tool(config, 'connections_mark', { url: 'https://www.linkedin.com/in/example-ada', action: 'keep', note: 'Fictional founder ally' })).isError, true);

      const beforeConnections = readConnections(config);
      const beforeEvents = removalEvents(config);
      const beforeHistory = history(config);
      const nextSnap = withSnapshot ? { capturedAt: '2026-11-02', complete: true } : undefined;
      assert.equal(beforeConnections[0]?.mark, 'keep');
      assert.equal(beforeConnections[0]?.note, 'Fictional founder ally');

      for (const [label, pattern, makePath] of badCases) {
        await assert.rejects(
          () => archiveLoad({ path: makePath(), ...(nextSnap ? { snapshot: nextSnap } : {}) }, config, ENV),
          (err: unknown) => err instanceof LinkError && pattern.test(err.message),
          `${store}/snap=${withSnapshot}/${label}`,
        );
        assert.deepEqual(readConnections(config), beforeConnections, `${store}/snap=${withSnapshot}/${label}: connections`);
        assert.deepEqual(removalEvents(config), beforeEvents, `${store}/snap=${withSnapshot}/${label}: events`);
        assert.deepEqual(history(config), beforeHistory, `${store}/snap=${withSnapshot}/${label}: history`);
        assert.deepEqual(loadStatus(config), { open: false }, `${store}/snap=${withSnapshot}/${label}: loadStatus`);
      }

      assert.throws(
        () => loadParsed(config, ENV, { ...controlParsed, connectionsSchema: 'unrecognized' }, nextSnap ? { snapshot: nextSnap } : undefined),
        (err: unknown) => err instanceof LinkError && /recognized, well-formed/.test(err.message),
      );
      assert.deepEqual(readConnections(config), beforeConnections);
      assert.deepEqual(removalEvents(config), beforeEvents);
      assert.deepEqual(history(config), beforeHistory);

      // A valid reload still succeeds and preserves the mark and note.
      await archiveLoad({ path: controlZip, ...(nextSnap ? { snapshot: nextSnap } : {}) }, config, ENV);
      assert.equal(readConnections(config)[0]?.mark, 'keep');
      assert.equal(readConnections(config)[0]?.note, 'Fictional founder ally');

      // After rejections, a genuinely recognized header-only archive still works on the next capture date.
      const emptySnap = withSnapshot ? { capturedAt: '2026-11-03', complete: true } : undefined;
      const emptyOut = await archiveLoad({ path: writeFolder({ 'Connections.csv': 'First Name,Last Name,URL\n' }), ...(emptySnap ? { snapshot: emptySnap } : {}) }, config, ENV);
      assert.equal(emptyOut.connections, 0);
      if (withSnapshot) assert.equal((emptyOut.snapshot as SnapshotSummary).status, 'ready');
    }
  }
});
