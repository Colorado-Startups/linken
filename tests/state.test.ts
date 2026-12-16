// SPDX-License-Identifier: Apache-2.0
// The state seam (src/state.ts): one contract run against both stores, node:sqlite under Node and a Durable Object's
// SQLite (the stand-in in fake-durable.ts), then what only Node does: the 600 database, the one-time move of Linken
// 1.2's files, and reopening. Last, the tools themselves on Worker state, with a home folder that must never appear.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  closeState,
  durableSql,
  ledgerLines,
  migrate,
  nodeFiles,
  nodeState,
  RECORD_FIX,
  readDoc,
  sqlFiles,
  StateCorruptError,
  stateOf,
  writeDoc,
  appendLedgerLine,
  type SqlValue,
  type StateConfig,
} from '../src/state.ts';
import { haltPath } from '../src/connections.ts';
import { loadRules } from '../src/rater.ts';
import { snapshotBegin, snapshotStatus } from '../src/snapshots.ts';
import { appendEvent, readConnections, removalEvents, writeConnections } from '../src/store.ts';
import { writeInbox } from '../src/inbox.ts';
import { assertMode, fakeLinkedIn, liveConfig, tempDir } from './fake-linkedin.ts';
import { fail, fakeDurableStorage } from './fake-durable.ts';
import { call } from './rpc.ts';

/** A config for each store. The Worker one names a home that does not exist, and nothing may create it. */
const STORES: [string, () => StateConfig][] = [
  ['node:sqlite', () => ({ home: join(tempDir(), 'home') })],
  [
    'Durable Object SQLite',
    () => {
      const sql = durableSql(fakeDurableStorage());
      return { home: join(tempDir(), 'never'), state: { sql, files: sqlFiles(sql) } };
    },
  ],
];

for (const [store, make] of STORES) {
  test(`${store}: a document reads back, a missing one gives its default, and a write replaces it`, () => {
    const config = make();
    assert.deepEqual(readDoc(config, 'marks', () => ({ none: true })), { none: true });
    writeDoc(config, 'marks', { a: 1, list: ['x', 'y'], text: 'line one\nline two' });
    assert.deepEqual(readDoc(config, 'marks', () => null), { a: 1, list: ['x', 'y'], text: 'line one\nline two' });
    writeDoc(config, 'marks', []);
    assert.deepEqual(readDoc(config, 'marks', () => null), []);
    assert.equal(readDoc(config, 'other', () => 'default'), 'default');
  });

  test(`${store}: the ledger keeps every line in order, and the last n come back oldest first`, () => {
    const config = make();
    assert.deepEqual(ledgerLines(config), []);
    for (const n of [1, 2, 3, 4]) appendLedgerLine(config, JSON.stringify({ n }));
    assert.deepEqual(ledgerLines(config).map((line) => JSON.parse(line).n), [1, 2, 3, 4]);
    assert.deepEqual(ledgerLines(config, 2).map((line) => JSON.parse(line).n), [3, 4]);
    assert.deepEqual(ledgerLines(config, 0), []);
    assert.equal(ledgerLines(config, 10).length, 4);
  });

  test(`${store}: a transaction that throws leaves nothing, and a failed inner one undoes only its own writes`, () => {
    const config = make();
    const { sql } = stateOf(config);
    assert.throws(() => sql.transaction(() => (writeDoc(config, 'gone', 1), appendLedgerLine(config, 'gone'), assert.fail('stop'))), /stop/);
    assert.equal(readDoc(config, 'gone', () => 'absent'), 'absent');
    assert.deepEqual(ledgerLines(config), []);
    sql.transaction(() => {
      writeDoc(config, 'outer', 1);
      assert.throws(() => sql.transaction(() => (writeDoc(config, 'inner', 2), assert.fail('inner stop'))), /inner stop/);
      writeDoc(config, 'after', 3);
    });
    assert.deepEqual(['outer', 'inner', 'after'].map((name) => readDoc(config, name, () => null)), [1, null, 3]);
    assert.equal(sql.transaction(() => 'value'), 'value');
  });

  test(`${store}: the tables are made once, and a second migrate changes nothing`, () => {
    const config = make();
    const { sql } = stateOf(config);
    writeDoc(config, 'kept', 'yes');
    migrate(sql);
    migrate(sql);
    assert.equal(readDoc(config, 'kept', () => null), 'yes');
    assert.deepEqual(sql.all("SELECT key, value FROM meta WHERE key = 'schema'").map((row) => ({ ...row })), [{ key: 'schema', value: '4' }]);
    const tables = sql.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
    assert.deepEqual(tables.map((t) => t.name), ['connections', 'docs', 'events', 'files', 'game_beacons', 'game_events', 'game_profile', 'game_quests', 'inbox', 'inbox_marks', 'ledger', 'meta', 'snapshot_captures', 'snapshot_rows']);
  });

  test(`${store}: a record that is not JSON throws StateCorruptError naming it, and is left as it was`, () => {
    const config = make();
    const { sql } = stateOf(config);
    writeDoc(config, 'board', { ok: true });
    sql.run("UPDATE docs SET body = '{broken' WHERE name = 'board'");
    const where = config.state ? 'the Linken app' : join(config.home, 'linken.db');
    assert.throws(() => readDoc(config, 'board', () => null), (error: Error) => error instanceof StateCorruptError && error.message === `The "board" record in ${where} is not readable JSON. ${RECORD_FIX}`);
    assert.deepEqual(sql.all<{ body: string }>("SELECT body FROM docs WHERE name = 'board'").map((row) => row.body), ['{broken']);
  });
}

for (const store of ['node:sqlite', 'Durable Object SQLite']) {
  test(`${store}: a version 3 database with marked connections, events and documents opens as version 4 with nothing lost`, () => {
    const home = join(tempDir(), 'home');
    const storage = fakeDurableStorage();
    const open = () => {
      if (store === 'node:sqlite') return { ...liveConfig(), home };
      const sql = durableSql(fakeDurableStorage(storage.db));
      return { ...liveConfig(), home: join(tempDir(), 'never'), state: { sql, files: sqlFiles(sql) } };
    };
    const config = open();
    writeConnections(config, [{
      first: 'Ann', last: 'Example', url: 'https://www.linkedin.com/in/example-ann', email: '', company: 'Example Co', position: 'Engineer',
      connected: '2020-01-01', sent: 0, received: 0, started: false, endorsed: false, invited: false, pitchFirst: false, keep: false,
      mark: 'keep', tier: 'KEEP', reason: 'override', state: 'skipped', note: 'Fictional note',
    }]);
    appendEvent(config, { time: '2026-01-01T00:00:00.000Z', url: 'https://www.linkedin.com/in/example-ann', action: 'skipped' });
    writeDoc(config, 'export-profile', { headline: 'Fictional headline' });
    const old = stateOf(config).sql;
    for (const statement of ['DROP TABLE snapshot_rows', 'DROP TABLE snapshot_captures', "UPDATE meta SET value = '3' WHERE key = 'schema'"]) old.run(statement);
    const held = (sql: typeof old) => ['connections', 'events', 'docs', 'inbox', 'ledger'].map((table) => sql.all(`SELECT * FROM ${table}`).map((row) => ({ ...row })));
    const before = held(old);
    assert.deepEqual(old.all("SELECT name FROM sqlite_master WHERE name LIKE 'snapshot%'"), []);
    if (store === 'node:sqlite') closeState(home);

    const reopened = open();
    const { sql } = stateOf(reopened);
    assert.notEqual(sql, old);
    assert.deepEqual(sql.all("SELECT value FROM meta WHERE key = 'schema'").map((row) => row.value), ['4']);
    assert.deepEqual(sql.all("SELECT name FROM sqlite_master WHERE name LIKE 'snapshot%' ORDER BY name").map((row) => row.name), ['snapshot_captures', 'snapshot_captures_history', 'snapshot_rows', 'snapshot_rows_url']);
    assert.deepEqual(held(sql), before);
    assert.deepEqual(readConnections(reopened).map((c) => [c.mark, c.state, c.note]), [['keep', 'skipped', 'Fictional note']]);
    const { load } = snapshotBegin(reopened, { importId: crypto.randomUUID(), kind: 'connections', capturedAt: '2026-01-02', provenance: { source: 'connections-export', complete: true }, expectedRows: 0 });
    assert.equal(snapshotStatus(reopened, { load }).status, 'open');
    assert.deepEqual(held(sql), before);
  });
}

test('sqlFiles: a file is a row; read, write, remove and where work without a disk', () => {
  const sql = durableSql(fakeDurableStorage());
  const files = sqlFiles(sql);
  assert.equal(files.read('voice.md'), null);
  files.write('voice.md', 'Short sentences.\n');
  files.write('voice.md', 'Shorter.\n');
  assert.equal(files.read('voice.md'), 'Shorter.\n');
  assert.equal(files.where('halt'), 'halt in the Linken app');
  assert.equal(sqlFiles(sql, 'the desk').where('halt'), 'halt in the desk');
  files.remove('voice.md');
  files.remove('voice.md');
  assert.equal(files.read('voice.md'), null);
});

test('nodeFiles: a name is under home, an absolute path is kept, and each write is 600 in a 700 folder', () => {
  const home = join(tempDir(), 'home');
  const files = nodeFiles(home);
  assert.equal(files.read('voice.md'), null);
  assert.equal(existsSync(home), false, 'a read creates nothing');
  files.write('voice.md', 'Plain words.');
  assert.equal(readFileSync(join(home, 'voice.md'), 'utf8'), 'Plain words.');
  assertMode(home, 0o700);
  assertMode(join(home, 'voice.md'), 0o600);
  const outside = join(tempDir(), 'halt.txt');
  files.write(outside, 'stop');
  assert.equal(files.where(outside), outside);
  assert.equal(files.read(outside), 'stop');
  files.remove(outside);
  assert.equal(existsSync(outside), false);
  mkdirSync(join(home, 'folder'));
  assert.throws(() => files.read('folder'), 'a failure other than a missing file is not hidden');
});

test('nodeState: linken.db is 600 in a 700 folder, and its WAL files follow', () => {
  const config = { home: join(tempDir(), 'home') };
  writeDoc(config, 'x', 1);
  appendLedgerLine(config, 'line');
  assertMode(config.home, 0o700);
  for (const name of readdirSync(config.home).filter((f) => f.startsWith('linken.db'))) assertMode(join(config.home, name), 0o600);
});

/** A Linken 1.2 home folder: tool-owned JSON files, a ledger with a blank line, and a member file that must stay put. */
function legacyHome(): string {
  const home = join(tempDir(), 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'connections.json'), JSON.stringify([{ first: 'Ann', url: 'https://www.linkedin.com/in/example-ann' }]));
  writeFileSync(join(home, 'removals.json'), JSON.stringify([{ time: '2026-11-01T00:00:00.000Z', url: 'u', action: 'removed' }]));
  writeFileSync(join(home, 'post-log.json'), JSON.stringify([{ title: 'Old post' }]));
  writeFileSync(join(home, 'ledger.jsonl'), `${JSON.stringify({ kind: 'text', n: 1 })}\n\n${JSON.stringify({ kind: 'comment', n: 2 })}\n`);
  writeFileSync(join(home, 'voice.md'), 'Member voice.');
  return home;
}

test('the first open moves 1.2 files into linken.db once, keeps each as .imported, and leaves member files alone', () => {
  const home = legacyHome();
  const config = { home };
  assert.deepEqual(readDoc(config, 'connections', () => []), [{ first: 'Ann', url: 'https://www.linkedin.com/in/example-ann' }]);
  assert.deepEqual(readDoc(config, 'removals', () => []), [{ time: '2026-11-01T00:00:00.000Z', url: 'u', action: 'removed' }]);
  assert.deepEqual(readDoc(config, 'post-log', () => []), [{ title: 'Old post' }]);
  assert.deepEqual(ledgerLines(config).map((line) => JSON.parse(line).n), [1, 2]);
  assert.deepEqual(readdirSync(home).filter((f) => !f.startsWith('linken.db')).sort(), [
    'connections.json.imported',
    'ledger.jsonl.imported',
    'post-log.json.imported',
    'removals.json.imported',
    'voice.md',
  ]);
  assert.equal(nodeFiles(home).read('voice.md'), 'Member voice.');
  assert.match(String(stateOf(config).sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'imported'")[0]?.value), /^\d{4}-\d\d-\d\dT/);

  // A second server opening the same folder by another path moves nothing twice, and a stray 1.2 file stays a file.
  writeFileSync(join(home, 'removals.json'), JSON.stringify([{ url: 'late' }]));
  const alias = join(tempDir(), 'alias');
  symlinkSync(home, alias, 'junction');
  const again = { home: alias };
  assert.deepEqual(ledgerLines(again).map((line) => JSON.parse(line).n), [1, 2]);
  assert.equal(readDoc<unknown[]>(again, 'removals', () => []).length, 1);
  assert.ok(existsSync(join(home, 'removals.json')));

  // The connections tools move the two records into their own tables, once, by either path.
  assert.deepEqual(readConnections(config).map((c) => [c.first, c.url]), [['Ann', 'https://www.linkedin.com/in/example-ann']]);
  assert.deepEqual(removalEvents(again).map((e) => e.url), ['u']);
  assert.deepEqual(removalEvents(config).map((e) => e.url), ['u']);
  assert.deepEqual([readDoc(config, 'connections', () => 'moved'), readDoc(config, 'removals', () => 'moved')], ['moved', 'moved']);
});

test('a corrupt 1.2 file stops the open, names the file, and moves nothing; once fixed, the next open moves it all', () => {
  const home = legacyHome();
  const bad = join(home, 'removals.json');
  writeFileSync(bad, '[{"time":');
  assert.throws(() => nodeState(home), (error: Error) => error instanceof StateCorruptError && error.message === `${bad} is not readable JSON. Fix or delete it.`);
  assert.equal(readFileSync(bad, 'utf8'), '[{"time":');
  assert.ok(existsSync(join(home, 'connections.json')) && existsSync(join(home, 'ledger.jsonl')), 'nothing renamed');
  rmSync(bad);
  const config = { home };
  assert.equal(readDoc<unknown[]>(config, 'connections', () => []).length, 1);
  assert.deepEqual(ledgerLines(config).map((line) => JSON.parse(line).n), [1, 2]);
  assert.equal(readDoc(config, 'removals', () => 'none'), 'none');
});

test('a deleted linken.db is noticed: the next call opens a fresh one instead of writing to the old handle', { skip: process.platform === 'win32' && 'Windows keeps an open database from being deleted' }, () => {
  const config = { home: join(tempDir(), 'home') };
  writeDoc(config, 'x', 'before');
  for (const name of readdirSync(config.home).filter((f) => f.startsWith('linken.db'))) rmSync(join(config.home, name));
  assert.equal(readDoc(config, 'x', () => 'fresh'), 'fresh');
  writeDoc(config, 'x', 'after');
  assert.ok(existsSync(join(config.home, 'linken.db')));
});

test('the tools run on Worker state: every write lands in the Durable Object and the home folder never appears', async () => {
  const storage = fakeDurableStorage();
  const sql = durableSql(storage);
  const files = sqlFiles(sql);
  const config = { ...liveConfig(), state: { sql, files } };
  // A Worker has no HOME or LINKEN_HOME, so nothing can fall back to a disk path.
  const env = { LINKEN_GAP: '0-0' };
  files.write('voice.md', 'Fictional voice: short and warm.');
  files.write('groups.json', JSON.stringify([{ slug: 'sample-group', name: 'Sample Group', community: ['sample'] }]));
  const ann = 'https://www.linkedin.com/in/example-ann';
  const bo = 'https://www.linkedin.com/in/example-bo';
  writeDoc(config, 'connections', [
    { first: 'Ann', last: 'Example', url: ann, email: '', company: 'Sample Sales Co', position: 'Sales Rep', connected: '2020-01-01', sent: 0, received: 0, started: false, endorsed: false, invited: false, pitchFirst: true, keep: false, tier: 'REMOVE', reason: 'pitch' },
    { first: 'Bo', last: 'Example', url: bo, email: '', company: 'Fusion Lab', position: 'Engineer', connected: '2024-01-01', sent: 3, received: 2, started: true, endorsed: false, invited: false, pitchFirst: false, keep: false, tier: 'PROTECTED', reason: 'thread' },
  ]);
  const linkedin = fakeLinkedIn();
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await call(config, linkedin.transport, name, args, env);
    assert.notEqual(r.isError, true, `${name}: ${r.content[0].text}`);
    return JSON.parse(r.content[0].text);
  };

  assert.equal((await tool('connections_summary')).capacity.active, 2);
  assert.equal((await tool('connections_mark', { url: ann, action: 'removed' })).marked, 'removed');
  assert.equal((await tool('connections_summary')).by_state.removed, 1);
  assert.deepEqual(removalEvents(config).map((e) => [e.url, e.action]), [[ann, 'removed']]);
  assert.ok((await tool('people_suggest', { limit: 5 })).suggestions.some((s: { name: string }) => s.name === 'Bo Example'));
  await tool('people_mark', { url: bo, action: 'contacted' });
  assert.equal(readDoc<Record<string, { action: string }>>(config, 'grow-state', () => ({}))[bo]?.action, 'contacted');
  assert.equal((await tool('groups_list')).groups[0].slug, 'sample-group');
  const comment = { link: 'https://www.linkedin.com/feed/update/urn:li:activity:7100000000000000001/?commentUrn=urn%3Ali%3Acomment%3A%28activity%3A7100000000000000001%2C7100000000000000002%29', text: 'A fictional comment.', author_name: 'Sample Commenter', created_at: '2026-11-20T09:00:00.000Z' };
  assert.equal((await tool('replies_add', { items: [comment] })).waiting, 1);
  assert.equal((await tool('replies_next')).items.length, 1);
  // A version 1 inbox record moves into rows on first use; a mark is a row too.
  const note = { from: 'Cy Example', date: '2026-11-20T09:00:00.000Z', text: 'A fictional note.' };
  writeDoc(config, 'inbox', [{ id: 'c1', title: '', with: ['Cy Example'], last: note.date, messages: [note] }]);
  assert.equal((await tool('inbox_next')).waiting, 1);
  assert.equal((await tool('inbox_mark', { thread: 'c1', action: 'done' })).waiting, 0);
  assert.equal((await tool('post_publish', { text: 'A fictional post (Worker test)' })).ledger, 'written');
  const status = await tool('linken_status');
  assert.equal(status.voice, 'Fictional voice: short and warm.');
  assert.equal(status.ledger.at(-1).kind, 'text');
  assert.equal(ledgerLines(config).length, 1);

  // A warning halts every tool that touches LinkedIn, and the message names where the halt lives.
  await tool('connections_mark', { url: bo, action: 'warning', note: 'Fictional warning' });
  assert.match(String(files.read('halt')), /Fictional warning/);
  const halted = await call(config, linkedin.transport, 'connections_next', {}, env);
  assert.equal(halted.isError, true);
  assert.match(halted.content[0].text, /halt in the Linken app/);

  assert.equal(existsSync(config.home), false);
  const count = (table: string) => Number(storage.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
  assert.deepEqual([count('connections'), count('events'), count('inbox'), count('inbox_marks')], [2, 2, 1, 1]);
  assert.ok(count('docs') >= 2);
});

test('connections_mark is one transaction: when its event cannot be stored, the row keeps its old state', async () => {
  const sql = durableSql(fakeDurableStorage());
  const refusing = { ...sql, run: (query: string, ...params: SqlValue[]) => (query.startsWith('INSERT INTO events') ? fail() : sql.run(query, ...params)) };
  const config = { ...liveConfig(), state: { sql: refusing, files: sqlFiles(sql) } };
  const url = 'https://www.linkedin.com/in/example-cy';
  writeDoc(config, 'connections', [{ first: 'Cy', last: 'Example', url, tier: 'REMOVE', reason: 'sales' }]);
  const result = await call(config, undefined, 'connections_mark', { url, action: 'removed' }, { LINKEN_GAP: '0-0' });
  assert.equal(result.isError, true);
  assert.equal(readConnections(config)[0].state, undefined);
  assert.deepEqual(removalEvents(config), []);
});

test('a version 1 connections or removals record that is JSON but not what Linken 1.2 wrote is refused by name, and stays', () => {
  const url = 'https://www.linkedin.com/in/example-ann';
  const cases: [string, unknown][] = [
    ['connections', [{ first: 'Ann', last: 'Example', url }, null]],
    ['connections', { first: 'Ann' }],
    ['removals', [{ time: 'not a time', url, action: 'removed' }]],
    ['removals', [{ time: '2026-11-20T09:00:00.000Z', url }]],
    ['removals', [{ time: '2026-11-20T09:00:00.000Z', url, action: 'removed', note: { text: 'not text' } }]],
  ];
  for (const [name, body] of cases) {
    const sql = durableSql(fakeDurableStorage());
    const config = { ...liveConfig(), state: { sql, files: sqlFiles(sql) } };
    writeDoc(config, name, body);
    const said = `The "${name}" record in the Linken app does not hold what Linken 1.2 wrote. ${RECORD_FIX}`;
    assert.throws(() => removalEvents(config), (error: Error) => error instanceof StateCorruptError && error.message === said, JSON.stringify(body));
    assert.deepEqual(readDoc(config, name, () => null), body);
    assert.deepEqual(sql.all('SELECT * FROM events'), []);
  }
});

test('a load of more rows than one insert takes keeps every row, in order, with no gap in the ids', () => {
  const sql = durableSql(fakeDurableStorage());
  const config = { ...liveConfig(), state: { sql, files: sqlFiles(sql) } };
  const rows = Array.from({ length: 1201 }, (_, i) => ({ first: `Ada${i}`, last: 'Example', url: `https://www.linkedin.com/in/example-${i}` }));
  writeConnections(config, rows);
  const span = (table: string, id: string) => ({ ...sql.all(`SELECT MIN(${id}) AS lo, MAX(${id}) AS hi, COUNT(*) AS n FROM ${table}`)[0] });
  assert.deepEqual(span('connections', 'id'), { lo: 1, hi: 1201, n: 1201 });
  assert.deepEqual(readConnections(config).map((c) => c.url), rows.map((c) => c.url));
  // The inbox too, where the first thread of an id wins even when its twin comes in a later insert.
  const thread = (id: string, text: string) => ({ id, title: '', with: ['Cy Example'], last: '2026-11-20T09:00:00.000Z', messages: [{ from: 'Cy Example', date: '2026-11-20T09:00:00.000Z', text }] });
  const threads = Array.from({ length: 1201 }, (_, i) => thread(`t${i}`, 'first'));
  threads[1100] = thread('t3', 'twin');
  writeInbox(config, threads);
  assert.deepEqual(span('inbox', 'seq'), { lo: 1, hi: 1201, n: 1200 });
  assert.equal(JSON.parse(sql.all<{ data: string }>("SELECT data FROM inbox WHERE id = 't3'")[0].data).messages[0].text, 'first');
});

test('a COMMIT that fails is rolled back, and the next transaction starts clean', () => {
  const config = { home: join(tempDir(), 'home') };
  const { sql } = stateOf(config);
  sql.run('PRAGMA foreign_keys = ON');
  sql.run('CREATE TABLE parent (id INTEGER PRIMARY KEY)');
  sql.run('CREATE TABLE child (parent INTEGER REFERENCES parent (id) DEFERRABLE INITIALLY DEFERRED)');
  // The deferred check runs at COMMIT, so the insert succeeds and the COMMIT is what fails.
  assert.throws(() => sql.transaction(() => sql.run('INSERT INTO child VALUES (99)')), /FOREIGN KEY/);
  assert.deepEqual(sql.all('SELECT * FROM child'), []);
  sql.transaction(() => writeDoc(config, 'next', 'clean'));
  sql.transaction(() => sql.transaction(() => writeDoc(config, 'nested', 'clean')));
  assert.deepEqual([readDoc(config, 'next', () => null), readDoc(config, 'nested', () => null)], ['clean', 'clean']);
});

test('under Node, a relative LINKEN_RATER or LINKEN_HALT_FILE is from the working directory, as in Linken 1.2', () => {
  const dir = realpathSync(tempDir());
  const config = { home: join(tempDir(), 'home') };
  writeFileSync(join(dir, 'rules.json'), JSON.stringify({ mission: ['sample-mission-word'] }));
  const before = process.cwd();
  process.chdir(dir);
  try {
    const env = { LINKEN_RATER: 'rules.json', LINKEN_HALT_FILE: 'halt.txt' };
    assert.ok(loadRules(env, nodeFiles(config.home)).mission.includes('sample-mission-word'));
    assert.equal(haltPath(env, { ...config, helper: undefined }), join(dir, 'halt.txt'));
    assert.throws(() => loadRules({ LINKEN_RATER: 'missing.json' }, nodeFiles(config.home)), new RegExp(`names ${join(dir, 'missing.json').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')},`));
  } finally {
    process.chdir(before);
  }
  const files = sqlFiles(durableSql(fakeDurableStorage()));
  assert.equal(files.named('rules.json'), 'rules.json', 'in a Worker a variable names a row');
});
