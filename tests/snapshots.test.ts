// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { listSnapshots, snapshotBegin, snapshotFinish, snapshotRows, snapshotStatus } from '../src/snapshots.ts';
import { closeState, durableSql, sqlFiles, StateCorruptError, stateOf, type Sql, type StateConfig } from '../src/state.ts';
import { appendEvent, writeConnections } from '../src/store.ts';
import { fakeDurableStorage } from './fake-durable.ts';
import { liveConfig, tempDir } from './fake-linkedin.ts';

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

const durable = () => STORES[1][1]();
const url = (slug: string | number) => `https://www.linkedin.com/in/example-${slug}`;
const people = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ url: url(from + i), name: `Person ${from + i}` }));
const COMPLETE = { source: 'connections-export' as const, complete: true };
const begin = (config: StateConfig, capturedAt: string, expectedRows: number, extra: Record<string, unknown> = {}) =>
  snapshotBegin(config, { kind: 'connections', capturedAt, provenance: COMPLETE, expectedRows, ...extra } as never);
const tables = (config: StateConfig) => {
  const { sql } = stateOf(config);
  return { captures: sql.all('SELECT * FROM snapshot_captures ORDER BY seq'), rows: sql.all('SELECT * FROM snapshot_rows ORDER BY capture, pos') };
};

for (const [store, make] of STORES) {
  test(`${store}: a complete capture takes chunks in any order, then finishes ready and listed`, () => {
    const config = make();
    const opened = begin(config, '2026-01-01T00:00:00Z', 4);
    assert.deepEqual(opened, {
      load: 'connections@2026-01-01T00:00:00.000Z', kind: 'connections', capturedAt: '2026-01-01T00:00:00.000Z', provenance: COMPLETE,
      expectedRows: 4, received: 0, observed: 0, status: 'open', rowsPerCall: 250,
    });
    const { load } = opened;
    assert.deepEqual(snapshotRows(config, { load, at: 2, observations: [{ url: url('cy') }, { url: url('dee'), name: 'Dee Example' }] }), { load, at: 2, stored: 2, repeated: false, received: 2 });
    snapshotRows(config, { load, at: 0, observations: [
      { url: ' HTTPS://LINKEDIN.COM/IN/Example-Ann/?trk=pasted#top ', name: '  Ann \n Example ' },
      { url: url('bo') },
    ] });
    const { rowsPerCall, ...meta } = opened;
    assert.equal(rowsPerCall, 250);
    assert.deepEqual(snapshotStatus(config, { load }), { ...meta, received: 4, observed: 4 });
    assert.deepEqual(listSnapshots(config, { kind: 'connections' }).captures, [], 'an open capture is not history yet');

    const ready = snapshotFinish(config, { load });
    assert.equal(ready.status, 'ready');
    assert.deepEqual(listSnapshots(config, { kind: 'connections' }), { captures: [ready], nextCursor: null });
    assert.deepEqual(stateOf(config).sql.all('SELECT pos, url, name FROM snapshot_rows ORDER BY pos').map((r) => ({ ...r })), [
      { pos: 0, url: url('ann'), name: 'Ann Example' },
      { pos: 1, url: url('bo'), name: null },
      { pos: 2, url: url('cy'), name: null },
      { pos: 3, url: url('dee'), name: 'Dee Example' },
    ]);
    if (!config.state) {
      closeState(config.home);
      assert.deepEqual(snapshotStatus(config, { load }), ready, 'the capture survives a reopen');
    }
  });
}

test('a repeated chunk or begin is idempotent, and a ready capture accepts only its exact content again', () => {
  const config = durable();
  const { load } = begin(config, '2026-01-01', 3);
  const chunk = [{ url: url('ann'), name: 'Ann Example' }, { url: url('bo') }];
  snapshotRows(config, { load, at: 0, observations: chunk });
  const again = snapshotRows(config, { load, at: 0, observations: [{ url: `${url('Ann')}/`, name: ' Ann  Example' }, { url: url('bo') }] });
  assert.deepEqual(again, { load, at: 0, stored: 0, repeated: true, received: 2 });
  const before = tables(config);
  assert.throws(() => snapshotRows(config, { load, at: 0, observations: [{ url: url('ann'), name: 'Ann Renamed' }, { url: url('bo') }] }), /overlap rows Linken already holds/);
  assert.deepEqual(snapshotRows(config, { load, at: 0, observations: [chunk[0]] }), { load, at: 0, stored: 0, repeated: true, received: 2 });
  assert.throws(() => snapshotRows(config, { load, at: 1, observations: [{ url: url('bo') }, { url: url('cy') }] }), /overlap rows Linken already holds/);
  assert.deepEqual(tables(config), before);

  snapshotRows(config, { load, at: 2, observations: [{ url: url('cy') }] });
  const ready = snapshotFinish(config, { load });
  assert.deepEqual(snapshotFinish(config, { load }), ready);
  assert.deepEqual(begin(config, '2026-01-01T00:00:00.000Z', 3), { ...ready, rowsPerCall: 250 });
  assert.equal(snapshotRows(config, { load, at: 2, observations: [{ url: url('cy') }] }).repeated, true);
  const done = tables(config);
  assert.throws(() => snapshotRows(config, { load, at: 2, observations: [{ url: url('dee') }] }), /overlap rows Linken already holds/);
  assert.throws(() => begin(config, '2026-01-01', 4), /already has a different connections snapshot captured at 2026-01-01T00:00:00.000Z/);
  assert.throws(() => begin(config, '2026-01-01', 3, { provenance: { source: 'manual-paste', complete: true } }), /already has a different/);
  assert.deepEqual(tables(config), done);
});

test('omitted or overlapping chunks never count as complete, so a partial import cannot finish', () => {
  const config = durable();
  const { load } = begin(config, '2026-01-01', 5);
  snapshotRows(config, { load, at: 0, observations: people(0, 2) });
  snapshotRows(config, { load, at: 3, observations: people(3, 2) });
  const before = tables(config);
  assert.throws(() => snapshotFinish(config, { load }), /has 4 of 5 rows\. Send the missing chunks, then finish again\. Nothing changed\./);
  assert.throws(() => snapshotRows(config, { load, at: 1, observations: people(1, 2) }), /overlap rows Linken already holds/);
  assert.throws(() => snapshotRows(config, { load, at: 4, observations: people(4, 2) }), /declared 5 rows, so a chunk ends by row 5/);
  assert.deepEqual(tables(config), before);
  assert.equal(snapshotStatus(config, { load }).status, 'open');
  snapshotRows(config, { load, at: 2, observations: people(2, 1) });
  assert.equal(snapshotFinish(config, { load }).received, 5);
  assert.throws(() => snapshotFinish(config, { load: 'connections@2026-01-02T00:00:00.000Z' }), /is not recorded here/);
});

test('invalid begin and chunk input is refused with nothing written', () => {
  const config = durable();
  const good = { kind: 'connections', capturedAt: '2026-01-01T00:00:00Z', provenance: COMPLETE, expectedRows: 1 };
  const badBegins: [Record<string, unknown>, RegExp][] = [
    [{ ...good, kind: 'members' }, /kind is connections or followers/],
    [{ ...good, kind: 'followers' }, /followers snapshot comes from manual-paste/],
    [{ ...good, provenance: { source: 'scraper', complete: true } }, /comes from connections-export or manual-paste/],
    [{ ...good, provenance: { source: 'manual-paste' } }, /whether it is complete/],
    [{ ...good, capturedAt: '2026-02-30' }, /capturedAt is YYYY-MM-DD or a UTC timestamp/],
    [{ ...good, capturedAt: '2026-01-01T00:00:00+02:00' }, /UTC timestamp/],
    [{ ...good, capturedAt: '2026-01-01T24:00:00Z' }, /UTC timestamp/],
    [{ ...good, capturedAt: 1767225600000 }, /UTC timestamp/],
    [{ ...good, expectedRows: -1 }, /declares expectedRows/],
    [{ ...good, expectedRows: 1.5 }, /declares expectedRows/],
    [{ ...good, expectedRows: 100_001 }, /holds at most 100,000 rows; this one declares 100001\. Linken stored nothing\./],
  ];
  for (const [input, message] of badBegins) assert.throws(() => snapshotBegin(config, input as never), message);
  assert.deepEqual(tables(config), { captures: [], rows: [] });

  const { load } = begin(config, '2026-01-01', 300);
  const badChunks: [unknown, unknown, RegExp][] = [
    [-1, people(0, 1), /starts at row 0 or later and holds 1 to 250 rows/],
    [0, [], /holds 1 to 250 rows/],
    [0, people(0, 251), /holds 1 to 250 rows/],
    [0, [{ url: `${url('ann')}?${'x'.repeat(256)}` }], /Row 0 needs a profile URL of at most 256 characters/],
    [0, [{ url: url('ann'), name: 'N'.repeat(201) }], /Row 0 has a name over 200 characters/],
    [0, [{ url: url('ann'), name: 7 }], /Row 0 has a name that is not text/],
    [0, [{ url: 'https://example.com/in/example-ann' }], /Row 0 is not a LinkedIn profile URL/],
    [0, [{ url: `${url('ann')}/details` }], /Row 0 is not a LinkedIn profile URL/],
    [0, [{ url: url('ann'), email: 'x' }], /Row 0 holds only a url and an optional name/],
    [0, [...people(0, 3), { url: url(1), name: 'Someone Else' }], /Row 3 conflicts with an earlier row for the same profile/],
  ];
  for (const [at, observations, message] of badChunks) assert.throws(() => snapshotRows(config, { load, at, observations } as never), message);
  const opened = tables(config);
  assert.deepEqual(opened.rows, []);

  snapshotRows(config, { load, at: 0, observations: [{ url: url('ann') }, { url: url('bo'), name: 'Bo Example' }] });
  assert.equal(snapshotRows(config, { load, at: 2, observations: [{ url: url('ann'), name: 'Ann Example' }, { url: url('bo') }] }).received, 4);
  assert.equal(snapshotStatus(config, { load }).observed, 2, 'non-conflicting duplicates merge into one observation');
  const merged = tables(config);
  assert.throws(() => snapshotRows(config, { load, at: 4, observations: [{ url: url('cy') }, { url: url('ann'), name: 'Ann Renamed' }] }), /Row 5 conflicts/);
  assert.deepEqual(tables(config), merged, 'the whole conflicting chunk rolls back, its valid rows too');
});

test('a write that fails mid-chunk lands none of the chunk', () => {
  const inner = durableSql(fakeDurableStorage());
  const failing: Sql = { ...inner, run: (query, ...params) => (query.startsWith('UPDATE snapshot_captures') ? (() => { throw new Error('stopped by the test'); })() : inner.run(query, ...params)) };
  const config = { home: join(tempDir(), 'never'), state: { sql: failing, files: sqlFiles(inner) } };
  const { load } = begin(config, '2026-01-01', 2);
  assert.throws(() => snapshotRows(config, { load, at: 0, observations: people(0, 2) }), /stopped by the test/);
  assert.deepEqual(inner.all('SELECT * FROM snapshot_rows'), []);
});

test('connections and followers keep independent histories, even at the same time', () => {
  const config = durable();
  const at = '2026-03-01T09:30:00.250Z';
  const c = begin(config, at, 0);
  const f = snapshotBegin(config, { kind: 'followers', capturedAt: at, provenance: { source: 'manual-paste', complete: true }, expectedRows: 1 });
  assert.notEqual(c.load, f.load);
  snapshotRows(config, { load: f.load, at: 0, observations: [{ url: url('ann') }] });
  assert.throws(() => snapshotRows(config, { load: c.load, at: 0, observations: [{ url: url('ann') }] }), /declared 0 rows/);
  snapshotFinish(config, { load: c.load });
  snapshotFinish(config, { load: f.load });
  assert.deepEqual(listSnapshots(config, { kind: 'connections' }).captures.map((s) => [s.load, s.observed]), [[c.load, 0]]);
  assert.deepEqual(listSnapshots(config, { kind: 'followers' }).captures.map((s) => [s.load, s.observed]), [[f.load, 1]]);
});

test('history pages newest first by time and id, holds metadata only, and an older capture added later duplicates nothing', () => {
  const config = durable();
  const ready = (day: string) => {
    const { load } = begin(config, day, 1);
    snapshotRows(config, { load, at: 0, observations: [{ url: url(day), name: 'Pat Example' }] });
    return snapshotFinish(config, { load }).load;
  };
  for (const day of ['2026-01-02', '2026-01-04', '2026-01-06', '2026-01-08']) ready(day);
  begin(config, '2026-01-09', 1);
  const first = listSnapshots(config, { kind: 'connections', limit: 2 });
  assert.deepEqual(first.captures, ['08', '06'].map((day) => ({
    load: `connections@2026-01-${day}T00:00:00.000Z`, kind: 'connections', capturedAt: `2026-01-${day}T00:00:00.000Z`,
    provenance: COMPLETE, expectedRows: 1, received: 1, observed: 1, status: 'ready',
  })));
  ready('2026-01-05');
  ready('2026-01-10');
  const seen = [...first.captures.map((s) => s.capturedAt.slice(0, 10))];
  for (let cursor = first.nextCursor; cursor !== null;) {
    const page = listSnapshots(config, { kind: 'connections', limit: 2, cursor });
    seen.push(...page.captures.map((s) => s.capturedAt.slice(0, 10)));
    cursor = page.nextCursor;
  }
  assert.deepEqual(seen, ['2026-01-08', '2026-01-06', '2026-01-05', '2026-01-04', '2026-01-02']);
  for (const limit of [0, 101, 1.5]) assert.throws(() => listSnapshots(config, { kind: 'connections', limit }), /limit is an integer from 1 to 100/);
  for (const cursor of ['nope', 'followers@2026-01-08T00:00:00.000Z', 'connections@2026-01-08', 7]) {
    assert.throws(() => listSnapshots(config, { kind: 'connections', cursor } as never), /cursor is the nextCursor of an earlier page of the same kind/);
  }
  assert.throws(() => listSnapshots(config, { kind: 'members' } as never), /kind is connections or followers/);
});

test('explicit incomplete provenance stays incomplete, and an empty capture finishes without touching connections or marks', () => {
  const config = { ...liveConfig(), ...durable() };
  writeConnections(config, [{
    first: 'Ann', last: 'Example', url: url('ann'), email: '', company: 'Example Co', position: 'Engineer', connected: '2020-01-01',
    sent: 0, received: 0, started: false, endorsed: false, invited: false, pitchFirst: false, keep: false,
    mark: 'keep', tier: 'KEEP', reason: 'override', state: 'skipped', note: 'Fictional note',
  }]);
  appendEvent(config, { time: '2026-01-01T00:00:00.000Z', url: url('ann'), action: 'skipped' });
  const { sql } = stateOf(config);
  const owned = () => ({ connections: sql.all('SELECT * FROM connections'), events: sql.all('SELECT * FROM events'), docs: sql.all('SELECT * FROM docs'), meta: sql.all("SELECT * FROM meta WHERE key != 'schema'") });
  const before = owned();

  const partial = snapshotBegin(config, { kind: 'followers', capturedAt: '2026-01-02', provenance: { source: 'manual-paste', complete: false }, expectedRows: 1 });
  snapshotRows(config, { load: partial.load, at: 0, observations: [{ url: url('bo') }] });
  assert.deepEqual(snapshotFinish(config, { load: partial.load }).provenance, { source: 'manual-paste', complete: false });

  const { rowsPerCall: _, ...empty } = begin(config, '2026-01-03', 0);
  assert.deepEqual(snapshotFinish(config, { load: empty.load }), { ...empty, status: 'ready' });
  assert.deepEqual(listSnapshots(config, { kind: 'connections' }).captures.map((s) => [s.received, s.observed, s.provenance.complete]), [[0, 0, true]]);
  assert.deepEqual(owned(), before);
});

test('a corrupt capture record is named and nothing reads or changes past it', () => {
  const config = durable();
  const { sql } = stateOf(config);
  const { load } = begin(config, '2026-01-01', 1);
  snapshotRows(config, { load, at: 0, observations: [{ url: url('ann') }] });
  const named = (error: Error) => error instanceof StateCorruptError && error.message.includes(`The snapshot "${load}" record in the Linken app does not hold what Linken wrote`);
  const restore = "UPDATE snapshot_captures SET status = 'open', complete = 1, received = 1, captured_at = '2026-01-01T00:00:00.000Z', source = 'connections-export', kind = 'connections' WHERE id = ?";
  for (const corrupt of ["status = 'weird'", 'complete = 7', 'received = 2', "captured_at = '2026-01-01'", "source = 'manual-paste', kind = 'followers'"]) {
    sql.run(`UPDATE snapshot_captures SET ${corrupt} WHERE id = ?`, load);
    const broken = tables(config);
    assert.throws(() => snapshotStatus(config, { load }), named, corrupt);
    assert.throws(() => snapshotFinish(config, { load }), named, corrupt);
    assert.throws(() => snapshotRows(config, { load, at: 0, observations: [{ url: url('ann') }] }), named, corrupt);
    assert.deepEqual(tables(config), broken);
    sql.run(restore, load);
  }
  sql.run("UPDATE snapshot_captures SET status = 'ready', received = 0 WHERE id = ?", load);
  assert.throws(() => listSnapshots(config, { kind: 'connections' }), named);
  sql.run(restore, load);
  sql.run('DELETE FROM snapshot_rows');
  assert.throws(() => snapshotFinish(config, { load }), named);
  assert.equal(snapshotStatus(config, { load }).status, 'open');
});

const counting = () => {
  const inner = durableSql(fakeDurableStorage());
  const seen = { statements: 0, plans: [] as string[] };
  const watch = (query: string, params: (string | number | null)[]) => {
    seen.statements += 1;
    if (/^\s*(SELECT|UPDATE)/i.test(query) && query.includes('snapshot_')) seen.plans.push(...inner.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, ...params).map((r) => r.detail));
  };
  const sql: Sql = {
    all: (query, ...params) => (watch(query, params), inner.all(query, ...params)),
    run: (query, ...params) => (watch(query, params), inner.run(query, ...params)),
    transaction: (fn) => inner.transaction(fn),
  };
  return { seen, inner, config: { home: join(tempDir(), 'never'), state: { sql, files: sqlFiles(inner) } } };
};

test('huge raw names and overlong load ids are refused before any normalization or lookup, with nothing written', () => {
  const { seen, inner, config } = counting();
  const { load } = begin(config, '2026-01-01', 2);
  const before = seen.statements;
  for (const name of [' '.repeat(100_000), `${'\t'.repeat(790)}Ann Example`, 'N'.repeat(801)]) {
    assert.throws(() => snapshotRows(config, { load, at: 0, observations: [{ url: url('ann'), name }] }), /Row 0 has a name over 800 characters before spaces are collapsed/);
  }
  const huge = `connections@${'9'.repeat(100_000)}`;
  assert.throws(() => snapshotStatus(config, { load: huge }), /is not recorded here/);
  assert.throws(() => snapshotFinish(config, { load: huge }), /is not recorded here/);
  assert.throws(() => snapshotRows(config, { load: huge, at: 0, observations: [{ url: url('ann') }] }), /is not recorded here/);
  assert.throws(() => listSnapshots(config, { kind: 'connections', cursor: huge }), /cursor is the nextCursor/);
  assert.equal(seen.statements - before, 0, 'no refused input reached SQL');
  assert.deepEqual(inner.all('SELECT * FROM snapshot_rows'), []);
  assert.equal(snapshotStatus(config, { load }).received, 0);
  assert.equal(snapshotRows(config, { load, at: 0, observations: [{ url: url('ann'), name: `${' '.repeat(780)}Ann  Example ` }] }).stored, 1);
});

test('at 5,000 rows every chunk, retry, finish and list runs the same few indexed statements however many rows came before', () => {
  const { seen, config } = counting();
  for (let minute = 0; minute < 60; minute += 1) snapshotFinish(config, { load: begin(config, `2025-01-01T00:${String(minute).padStart(2, '0')}:00Z`, 0).load });
  const rows = people(0, 5000);
  const { load } = begin(config, '2026-01-01', rows.length);
  const statementsOf = (fn: () => unknown) => {
    const n = seen.statements;
    fn();
    return seen.statements - n;
  };
  const chunks = Array.from({ length: 20 }, (_, c) => statementsOf(() => snapshotRows(config, { load, at: c * 250, observations: rows.slice(c * 250, (c + 1) * 250) })));
  const retry = statementsOf(() => snapshotRows(config, { load, at: 4750, observations: rows.slice(4750) }));
  const finish = statementsOf(() => snapshotFinish(config, { load }));
  const list = statementsOf(() => listSnapshots(config, { kind: 'connections', limit: 100 }));
  assert.deepEqual(new Set(chunks), new Set([chunks[0]]), 'each chunk runs the same statements');
  assert.ok(chunks[0] <= 14, `a chunk runs ${chunks[0]} statements`);
  assert.ok(retry <= 3 && finish <= 4 && list <= 2, `retry ${retry}, finish ${finish}, list ${list}`);
  assert.deepEqual(seen.plans.filter((p) => /^SCAN snapshot_|TEMP B-TREE/.test(p)), [], 'no snapshot query scans a table or sorts');
  assert.equal(listSnapshots(config, { kind: 'connections', limit: 1 }).captures[0].observed, 5000);
});

test('the snapshot core has no static Node-only import', () => {
  const source = readFileSync(new URL('../src/snapshots.ts', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/^import\s.*?from\s+'([^']+)'/gms)].map((match) => match[1]);
  assert.ok(imports.length > 0);
  assert.deepEqual(imports.filter((name) => name.startsWith('node:')), []);
});
