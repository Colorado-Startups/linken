// SPDX-License-Identifier: Apache-2.0
// The export load in calls (src/load.ts) on Worker state, the way the Linken app drives it: chunks in any order and
// repeated, a missing chunk, the wait while a save runs, a mark made mid-load, a newer load, bad chunks, twin threads,
// and a save an earlier run left. Last, the parser (src/export.ts) imports nothing that ties it to Node. Every person
// is fictional (tests/big-export.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { archiveLoad } from '../src/archive.ts';
import type { Config } from '../src/core.ts';
import { parseExport, readsFile, type Parsed, type Thread } from '../src/export.ts';
import { loadBegin, loadFinish, loadParsed, loadRows, loadStatus, type Finished, type Saved } from '../src/load.ts';
import { loadKeep, loadRules } from '../src/rater.ts';
import { durableSql, filesOf, metaOf, readDoc, setMeta, sqlFiles, stateOf, StateCorruptError, writeDoc } from '../src/state.ts';
import { readConnections, removalEvents } from '../src/store.ts';
import { writeBigExport } from './big-export.ts';
import { fakeDurableStorage } from './fake-durable.ts';
import { fakeLinkedIn, liveConfig, tempDir } from './fake-linkedin.ts';
import { call } from './rpc.ts';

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
