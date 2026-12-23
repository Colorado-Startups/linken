// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { abandonManualSnapshot, inspectSnapshotRecovery, listSnapshots, SNAPSHOT_ABANDON_ROWS_MAX, snapshotBegin, snapshotDiff, snapshotFinish, snapshotPaste, snapshotPasteBegin, snapshotPasteFinish, snapshotRows, snapshotStatus, type SnapshotChange } from '../src/snapshots.ts';
import { closeState, durableSql, RECORD_FIX, sqlFiles, StateCorruptError, stateOf, type Sql, type StateConfig } from '../src/state.ts';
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
const ID = '7d3f0c2a-5b1e-4c8d-9a6f-0e2b4c6d8f10';
const begin = (config: StateConfig, capturedAt: string, expectedRows: number, extra: Record<string, unknown> = {}) =>
  snapshotBegin(config, { kind: 'connections', capturedAt, provenance: COMPLETE, expectedRows, importId: ID, ...extra } as never);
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
    assert.deepEqual(snapshotRows(config, { importId: ID, load, at: 2, observations: [{ url: url('cy') }, { url: url('dee'), name: 'Dee Example' }] }), { load, at: 2, stored: 2, repeated: false, received: 2 });
    snapshotRows(config, { importId: ID, load, at: 0, observations: [
      { url: ' HTTPS://LINKEDIN.COM/IN/Example-Ann/?trk=pasted#top ', name: '  Ann \n Example ' },
      { url: url('bo') },
    ] });
    const { rowsPerCall, ...meta } = opened;
    assert.equal(rowsPerCall, 250);
    assert.deepEqual(snapshotStatus(config, { load }), { ...meta, received: 4, observed: 4 });
    assert.deepEqual(listSnapshots(config, { kind: 'connections' }).captures, [], 'an open capture is not history yet');

    const ready = snapshotFinish(config, { importId: ID, load });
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
  snapshotRows(config, { importId: ID, load, at: 0, observations: chunk });
  const again = snapshotRows(config, { importId: ID, load, at: 0, observations: [{ url: `${url('Ann')}/`, name: ' Ann  Example' }, { url: url('bo') }] });
  assert.deepEqual(again, { load, at: 0, stored: 0, repeated: true, received: 2 });
  const before = tables(config);
  assert.throws(() => snapshotRows(config, { importId: ID, load, at: 0, observations: [{ url: url('ann'), name: 'Ann Renamed' }, { url: url('bo') }] }), /overlap rows Linken already holds/);
  assert.deepEqual(snapshotRows(config, { importId: ID, load, at: 0, observations: [chunk[0]] }), { load, at: 0, stored: 0, repeated: true, received: 2 });
  assert.throws(() => snapshotRows(config, { importId: ID, load, at: 1, observations: [{ url: url('bo') }, { url: url('cy') }] }), /overlap rows Linken already holds/);
  assert.deepEqual(tables(config), before);

  snapshotRows(config, { importId: ID, load, at: 2, observations: [{ url: url('cy') }] });
  const ready = snapshotFinish(config, { importId: ID, load });
  assert.deepEqual(snapshotFinish(config, { importId: ID, load }), ready);
  assert.deepEqual(begin(config, '2026-01-01T00:00:00.000Z', 3), { ...ready, rowsPerCall: 250 });
  assert.equal(snapshotRows(config, { importId: ID, load, at: 2, observations: [{ url: url('cy') }] }).repeated, true);
  const done = tables(config);
  assert.throws(() => snapshotRows(config, { importId: ID, load, at: 2, observations: [{ url: url('dee') }] }), /overlap rows Linken already holds/);
  assert.throws(() => begin(config, '2026-01-01', 4), /already has a different connections snapshot captured at 2026-01-01T00:00:00.000Z/);
  assert.throws(() => begin(config, '2026-01-01', 3, { provenance: { source: 'manual-paste', complete: true } }), /already has a different/);
  assert.deepEqual(tables(config), done);
});

test('omitted or overlapping chunks never count as complete, so a partial import cannot finish', () => {
  const config = durable();
  const { load } = begin(config, '2026-01-01', 5);
  snapshotRows(config, { importId: ID, load, at: 0, observations: people(0, 2) });
  snapshotRows(config, { importId: ID, load, at: 3, observations: people(3, 2) });
  const before = tables(config);
  assert.throws(() => snapshotFinish(config, { importId: ID, load }), /has 4 of 5 rows\. Send the missing chunks, then finish again\. Nothing changed\./);
  assert.throws(() => snapshotRows(config, { importId: ID, load, at: 1, observations: people(1, 2) }), /overlap rows Linken already holds/);
  assert.throws(() => snapshotRows(config, { importId: ID, load, at: 4, observations: people(4, 2) }), /declared 5 rows, so a chunk ends by row 5/);
  assert.deepEqual(tables(config), before);
  assert.equal(snapshotStatus(config, { load }).status, 'open');
  snapshotRows(config, { importId: ID, load, at: 2, observations: people(2, 1) });
  assert.equal(snapshotFinish(config, { importId: ID, load }).received, 5);
  assert.throws(() => snapshotFinish(config, { importId: ID, load: 'connections@2026-01-02T00:00:00.000Z' }), /is not recorded here/);
});

test('invalid begin and chunk input is refused with nothing written', () => {
  const config = durable();
  const good = { importId: ID, kind: 'connections', capturedAt: '2026-01-01T00:00:00Z', provenance: COMPLETE, expectedRows: 1 };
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
  for (const [at, observations, message] of badChunks) assert.throws(() => snapshotRows(config, { importId: ID, load, at, observations } as never), message);
  const opened = tables(config);
  assert.deepEqual(opened.rows, []);

  snapshotRows(config, { importId: ID, load, at: 0, observations: [{ url: url('ann') }, { url: url('bo'), name: 'Bo Example' }] });
  assert.equal(snapshotRows(config, { importId: ID, load, at: 2, observations: [{ url: url('ann'), name: 'Ann Example' }, { url: url('bo') }] }).received, 4);
  assert.equal(snapshotStatus(config, { load }).observed, 2, 'non-conflicting duplicates merge into one observation');
  const merged = tables(config);
  assert.throws(() => snapshotRows(config, { importId: ID, load, at: 4, observations: [{ url: url('cy') }, { url: url('ann'), name: 'Ann Renamed' }] }), /Row 5 conflicts/);
  assert.deepEqual(tables(config), merged, 'the whole conflicting chunk rolls back, its valid rows too');
});

test('independent same-time imports never blend: every write needs the begin importId, and a wrong or missing one changes nothing', () => {
  const config = durable();
  const [a, b] = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'];
  const { load } = begin(config, '2026-01-01', 2, { importId: a });
  const unnamed = (error: Error) => !error.message.includes(b) && !error.message.includes(a);
  assert.throws(() => begin(config, '2026-01-01', 2, { importId: b }), (e: Error) => /already has a different connections snapshot/.test(e.message) && unnamed(e));
  snapshotRows(config, { importId: a, load, at: 0, observations: [{ url: url('ann') }] });
  const before = tables(config);
  for (const importId of [b, undefined, 'not-a-uuid', a.toUpperCase(), '7d3f0c2a-5b1e-1c8d-9a6f-0e2b4c6d8f10', 7]) {
    assert.throws(() => snapshotRows(config, { importId, load, at: 1, observations: [{ url: url('bo') }] } as never), (e: Error) => /import/.test(e.message) && unnamed(e));
    assert.throws(() => snapshotRows(config, { importId, load, at: 0, observations: [{ url: url('ann') }] } as never), /import/);
    assert.throws(() => snapshotFinish(config, { importId, load } as never), /import/);
  }
  assert.throws(() => begin(config, '2026-01-02', 0, { importId: undefined }), /importId is a lowercase UUID v4/);
  assert.throws(() => begin(config, '2026-01-02', 0, { importId: `${a}\n` }), /importId is a lowercase UUID v4/);
  assert.deepEqual(tables(config), before);
  assert.equal(snapshotRows(config, { importId: a, load, at: 0, observations: [{ url: url('ann') }] }).repeated, true);
  snapshotRows(config, { importId: a, load, at: 1, observations: [{ url: url('bo') }] });
  assert.equal(snapshotFinish(config, { importId: a, load }).status, 'ready');
  assert.equal(begin(config, '2026-01-01', 2, { importId: a }).status, 'ready');
  const ready = tables(config);
  assert.throws(() => begin(config, '2026-01-01', 2, { importId: b }), /already has a different/);
  assert.throws(() => snapshotRows(config, { importId: b, load, at: 0, observations: [{ url: url('ann') }] }), /different import/);
  assert.throws(() => snapshotFinish(config, { importId: b, load }), /different import/);
  assert.deepEqual(tables(config), ready);
  assert.equal(listSnapshots(config, { kind: 'connections' }).captures.length, 1);
});

test('only an exact LinkedIn profile path is a profile: lookalike hosts, dot or encoded dot segments, bad escapes and backslashes are refused', () => {
  const config = durable();
  const { load } = begin(config, '2026-01-01', 7);
  const on = (path: string) => `https://www.linkedin.com/${path}`;
  const refused = [
    on('in/..'), on('in/.'), on('in/%2e%2e'), on('in/%2E'), on('in/.%2e'), on('in/example-ann/..'), on('in/example-ann/%2e%2e'), on('in/x/../example-ann'),
    'https://www.linkedin.com/in\\example-ann', 'https://www.linkedin.com\\in\\example-ann', `${url('ann')}\\`, `${url('ann')}%zz`, `${url('ann')}%2fx`, `${url('ann')}%5cx`, `${url('ann')}%2`,
    'https://linkedin.com.example.org/in/example-ann', 'https://evil-linkedin.com/in/example-ann', 'https://www.linkedin.com@example.org/in/example-ann',
    'https://user@www.linkedin.com/in/example-ann', 'https://www.linkedin.com:8443/in/example-ann', 'https://linkedin.com./in/example-ann',
    'https://de.linkedin.com/in/example-ann', 'ftp://www.linkedin.com/in/example-ann', 'https://www.linkedin.com/in//example-ann', 'https://www.linkedin.com/company/example-ann',
    on('in/%20'), ...['%20', '%09', '%00', '%7f', '%C2%85', '%c2%a0', '%e2%80%a8', 'a%0ab'].map((bad) => url(`ann${bad}`)),
  ];
  for (const raw of refused) assert.throws(() => snapshotRows(config, { importId: ID, load, at: 0, observations: [{ url: raw }] }), /Row 0 is not a LinkedIn profile URL/, raw);
  assert.deepEqual(tables(config).rows, []);
  assert.equal(snapshotStatus(config, { load }).received, 0);
  snapshotRows(config, { importId: ID, load, at: 0, observations: [
    { url: 'http://LinkedIn.com/IN/Example-Ann//?trk=x#top', name: 'Ann Example' }, { url: ` ${url('ann')}/ ` }, { url: url('%61nn') }, { url: url('%C3%A9') }, { url: url('\u00e9') },
  ] });
  assert.deepEqual(stateOf(config).sql.all('SELECT url FROM snapshot_rows ORDER BY pos').map((r) => r.url), [url('ann'), url('ann'), url('ann'), url('%c3%a9'), url('%c3%a9')]);
  assert.equal(snapshotStatus(config, { load }).observed, 2);
  const held = tables(config);
  assert.throws(() => snapshotRows(config, { importId: ID, load, at: 5, observations: [{ url: url('bo') }, { url: on('in/%65xample-%41NN'), name: 'Ann Renamed' }] }), /Row 6 conflicts/);
  assert.throws(() => snapshotRows(config, { importId: ID, load, at: 5, observations: [{ url: url('%C3%89'), name: 'E One' }, { url: url('\u00c9'), name: 'E Two' }] }), /Row 6 conflicts/);
  assert.deepEqual(tables(config), held);
  snapshotRows(config, { importId: ID, load, at: 5, observations: [{ url: url('%41nn'), name: 'Ann Example' }, { url: url('bo') }] });
  assert.equal(snapshotStatus(config, { load }).observed, 3);
  const greek = begin(config, '2026-01-02', 2).load;
  snapshotRows(config, { importId: ID, load: greek, at: 0, observations: [{ url: on('in/AΣA') }] });
  assert.equal(snapshotRows(config, { importId: ID, load: greek, at: 0, observations: [{ url: on('in/AΣ%41') }] }).repeated, true);
  snapshotRows(config, { importId: ID, load: greek, at: 1, observations: [{ url: on('in/AΣ%41') }] });
  assert.equal(snapshotFinish(config, { importId: ID, load: greek }).observed, 1);
});

test('a lone surrogate in a raw URL or name is refused before any write, the same way on an identical retry', () => {
  const config = durable();
  const { load } = begin(config, '2026-01-01', 2);
  for (const row of [{ url: url('ann\ud800') }, { url: url('ann'), name: 'Ann \udc00Example' }, { url: url('ann'), name: '\ud83d' }]) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.throws(() => snapshotRows(config, { importId: ID, load, at: 0, observations: [row, { url: url('bo') }] }), /Row 0 has text that is not well-formed Unicode/);
    }
  }
  assert.deepEqual(tables(config).rows, []);
  const emoji = [{ url: url('ann'), name: 'Ann \ud83d\ude00' }, { url: url('bo') }];
  snapshotRows(config, { importId: ID, load, at: 0, observations: emoji });
  assert.equal(snapshotRows(config, { importId: ID, load, at: 0, observations: emoji }).repeated, true);
});

test('a raw URL within 256 characters whose canonical form is longer is refused before any row is stored', () => {
  const config = durable();
  const { load } = begin(config, '2026-01-01', 2);
  for (const raw of [`http://linkedin.com/in/example-${'a'.repeat(224)}`, `https://www.linkedin.com/in/example-${'é'.repeat(40)}`]) {
    assert.ok(raw.length <= 256, 'the raw URL fits');
    assert.throws(() => snapshotRows(config, { importId: ID, load, at: 0, observations: [{ url: url('bo') }, { url: raw }] }), { message: 'Row 1 is not a LinkedIn profile URL.' });
  }
  assert.deepEqual(tables(config).rows, []);
  assert.equal(snapshotStatus(config, { load }).received, 0);
});

test('a write that fails mid-chunk lands none of the chunk', () => {
  const inner = durableSql(fakeDurableStorage());
  const failing: Sql = { ...inner, run: (query, ...params) => (query.startsWith('UPDATE snapshot_captures') ? (() => { throw new Error('stopped by the test'); })() : inner.run(query, ...params)) };
  const config = { home: join(tempDir(), 'never'), state: { sql: failing, files: sqlFiles(inner) } };
  const { load } = begin(config, '2026-01-01', 2);
  assert.throws(() => snapshotRows(config, { importId: ID, load, at: 0, observations: people(0, 2) }), /stopped by the test/);
  assert.deepEqual(inner.all('SELECT * FROM snapshot_rows'), []);
});

test('connections and followers keep independent histories, even at the same time', () => {
  const config = durable();
  const at = '2026-03-01T09:30:00.250Z';
  const c = begin(config, at, 0);
  const f = snapshotBegin(config, { importId: ID, kind: 'followers', capturedAt: at, provenance: { source: 'manual-paste', complete: true }, expectedRows: 1 });
  assert.notEqual(c.load, f.load);
  snapshotRows(config, { importId: ID, load: f.load, at: 0, observations: [{ url: url('ann') }] });
  assert.throws(() => snapshotRows(config, { importId: ID, load: c.load, at: 0, observations: [{ url: url('ann') }] }), /declared 0 rows/);
  snapshotFinish(config, { importId: ID, load: c.load });
  snapshotFinish(config, { importId: ID, load: f.load });
  assert.deepEqual(listSnapshots(config, { kind: 'connections' }).captures.map((s) => [s.load, s.observed]), [[c.load, 0]]);
  assert.deepEqual(listSnapshots(config, { kind: 'followers' }).captures.map((s) => [s.load, s.observed]), [[f.load, 1]]);
});

test('history pages newest first by time and id, holds metadata only, and an older capture added later duplicates nothing', () => {
  const config = durable();
  const ready = (day: string) => {
    const { load } = begin(config, day, 1);
    snapshotRows(config, { importId: ID, load, at: 0, observations: [{ url: url(day), name: 'Pat Example' }] });
    return snapshotFinish(config, { importId: ID, load }).load;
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
  const owned = () => ({ connections: sql.all('SELECT * FROM connections'), events: sql.all('SELECT * FROM events'), docs: sql.all('SELECT * FROM docs'), meta: sql.all("SELECT * FROM meta WHERE key != 'schema' AND key NOT LIKE 'snapshot_recovery_%'") });
  const before = owned();

  const partial = snapshotBegin(config, { importId: ID, kind: 'followers', capturedAt: '2026-01-02', provenance: { source: 'manual-paste', complete: false }, expectedRows: 1 });
  snapshotRows(config, { importId: ID, load: partial.load, at: 0, observations: [{ url: url('bo') }] });
  assert.deepEqual(snapshotFinish(config, { importId: ID, load: partial.load }).provenance, { source: 'manual-paste', complete: false });

  const { rowsPerCall: _, ...empty } = begin(config, '2026-01-03', 0);
  assert.deepEqual(snapshotFinish(config, { importId: ID, load: empty.load }), { ...empty, status: 'ready' });
  assert.deepEqual(listSnapshots(config, { kind: 'connections' }).captures.map((s) => [s.received, s.observed, s.provenance.complete]), [[0, 0, true]]);
  assert.deepEqual(owned(), before);
});

test('a corrupt capture record is named and nothing reads or changes past it', () => {
  const config = durable();
  const { sql } = stateOf(config);
  const { load } = begin(config, '2026-01-01', 1);
  snapshotRows(config, { importId: ID, load, at: 0, observations: [{ url: url('ann') }] });
  const named = (error: Error) => error instanceof StateCorruptError && error.message.includes(`The snapshot "${load}" record in the Linken app does not hold what Linken wrote`);
  const restore = "UPDATE snapshot_captures SET import_id = '7d3f0c2a-5b1e-4c8d-9a6f-0e2b4c6d8f10', status = 'open', complete = 1, received = 1, captured_at = '2026-01-01T00:00:00.000Z', source = 'connections-export', kind = 'connections' WHERE id = ?";
  for (const corrupt of ["import_id = 'not-a-uuid'", "status = 'weird'", 'complete = 7', 'received = 2', "captured_at = '2026-01-01'", "source = 'manual-paste', kind = 'followers'"]) {
    sql.run(`UPDATE snapshot_captures SET ${corrupt} WHERE id = ?`, load);
    const broken = tables(config);
    assert.throws(() => snapshotStatus(config, { load }), named, corrupt);
    assert.throws(() => snapshotFinish(config, { importId: ID, load }), named, corrupt);
    assert.throws(() => snapshotRows(config, { importId: ID, load, at: 0, observations: [{ url: url('ann') }] }), named, corrupt);
    assert.deepEqual(tables(config), broken);
    sql.run(restore, load);
  }
  sql.run("UPDATE snapshot_captures SET status = 'ready', received = 0 WHERE id = ?", load);
  assert.throws(() => listSnapshots(config, { kind: 'connections' }), named);
  sql.run(restore, load);
  sql.run('DELETE FROM snapshot_rows');
  assert.throws(() => snapshotFinish(config, { importId: ID, load }), named);
  assert.equal(snapshotStatus(config, { load }).status, 'open');
});

test('a malformed or unknown load id and a corrupt stored id are answered with fixed words that echo neither', () => {
  const config = durable();
  const marker = 'PRIVATE-MARKER Pat Example https://www.linkedin.com/in/example-private';
  const fixed = (text: string) => (error: Error) => error.message === text && !error.message.includes('PRIVATE-MARKER');
  for (const load of [marker, `connections@${marker}`, 'connections@2026-01-01', 'members@2026-01-01T00:00:00.000Z', 42]) {
    for (const call of [() => snapshotStatus(config, { load } as never), () => snapshotFinish(config, { importId: ID, load } as never), () => snapshotRows(config, { importId: ID, load, at: 0, observations: [{ url: url('ann') }] } as never)]) {
      assert.throws(call, fixed('That snapshot load id is not one Linken gives. Use the load from snapshotBegin.'));
    }
  }
  assert.throws(() => snapshotStatus(config, { load: 'followers@2026-01-02T00:00:00.000Z' }), fixed('That snapshot is not recorded here. Begin it first.'));
  const { load } = begin(config, '2026-01-01', 0);
  snapshotFinish(config, { importId: ID, load });
  stateOf(config).sql.run('UPDATE snapshot_captures SET id = ? WHERE id = ?', marker, load);
  assert.throws(() => listSnapshots(config, { kind: 'connections' }), (e: Error) => e instanceof StateCorruptError && fixed(`A snapshot record in the Linken app does not hold what Linken wrote. ${RECORD_FIX}`)(e));
});

test('a CRLF paste takes a profile URL of exactly 256 characters, and the same rows with LF are an exact retry', () => {
  const config = durable();
  const long = url('a').padEnd(256, 'a');
  const { load } = snapshotPasteBegin(config, { importId: ID, kind: 'followers', capturedAt: '2026-01-01', complete: true, expectedRows: 2 });
  assert.equal(snapshotPaste(config, { importId: ID, load, at: 0, text: `${long}\r\nBo Example\t${url('bo')}\r\n` }).stored, 2);
  assert.equal(snapshotPaste(config, { importId: ID, load, at: 0, text: `${long}\nBo Example\t${url('bo')}\n` }).repeated, true);
  assert.deepEqual(tables(config).rows.map((r) => (r as { url: string }).url), [long, url('bo')]);
  assert.equal(snapshotPasteFinish(config, { importId: ID, load }).status, 'ready');
});

test('pasted input is checked before any database opens: size, rows, tabs, profiles, load id and begin values', () => {
  const cold = { home: join(tempDir(), 'home') };
  const load = 'followers@2026-01-01T00:00:00.000Z';
  for (const [text, message] of [
    ['x'.repeat(131_073), /at most 131072 characters/],
    [Array.from({ length: 251 }, (_, i) => url(i)).join('\n'), /at most 250 rows/],
    [`PRIVATE-MARKER\ta\t${url('ann')}`, /^Row 3 holds more than one tab/],
    [`${url('ann')}\nPRIVATE-MARKER`, /^Row 4 is not a LinkedIn profile URL/],
    [' \n\t\n', /holds 1 to 250 rows/],
  ] as const) assert.throws(() => snapshotPaste(cold, { importId: ID, load, at: 3, text }), (e: Error) => message.test(e.message) && !e.message.includes('PRIVATE-MARKER'));
  assert.throws(() => snapshotPaste(cold, { importId: ID, load: 'PRIVATE-MARKER', at: 0, text: url('ann') }), /load id is not one Linken gives/);
  assert.throws(() => snapshotPasteFinish(cold, { importId: ID, load: 'PRIVATE-MARKER' }), /load id is not one Linken gives/);
  assert.throws(() => snapshotPasteBegin(cold, { importId: ID, kind: 'followers', capturedAt: '2026-01-01', complete: 'yes', expectedRows: 1 } as never), /complete true or false/);
  assert.equal(existsSync(cold.home), false);
});

test('a malformed load id is refused before any database opens, so a cold or a Linken 1.2 home is left exactly as it was', () => {
  const [cold, legacy] = [join(tempDir(), 'home'), join(tempDir(), 'home')];
  mkdirSync(legacy);
  writeFileSync(join(legacy, 'connections.json'), JSON.stringify([{ first: 'Ann', url: url('ann') }]));
  for (const config of [{ home: cold }, { home: legacy }]) {
    for (const load of ['connections@2026-01-01', 'PRIVATE-MARKER', undefined]) {
      for (const call of [() => snapshotStatus(config, { load } as never), () => snapshotFinish(config, { importId: ID, load } as never), () => snapshotRows(config, { importId: ID, load, at: 0, observations: [{ url: url('ann') }] } as never)]) {
        assert.throws(call, (e: Error) => e.message === 'That snapshot load id is not one Linken gives. Use the load from snapshotBegin.');
      }
    }
  }
  assert.equal(existsSync(cold), false);
  assert.deepEqual(readdirSync(legacy), ['connections.json']);
});

const capture = (config: StateConfig, day: string, rows: { url: string; name?: string }[], { kind = 'connections', complete = true } = {}) => {
  const provenance = { source: kind === 'followers' ? 'manual-paste' : 'connections-export', complete };
  const { load } = snapshotBegin(config, { importId: ID, kind, capturedAt: day, provenance, expectedRows: rows.length } as never);
  for (let at = 0; at < rows.length; at += 250) snapshotRows(config, { importId: ID, load, at, observations: rows.slice(at, at + 250) });
  return snapshotFinish(config, { importId: ID, load }).load;
};
const named = (name: string | null) => ({ name });
const held = (config: StateConfig) => ({ ...tables(config), ...Object.fromEntries(['connections', 'events', 'docs'].map((t) => [t, stateOf(config).sql.all(`SELECT * FROM ${t}`)])) });

for (const [store, make] of STORES) {
  test(`${store}: the first ready capture is a baseline, then neutral changes by profile, with marks and captures untouched`, () => {
    const config = { ...liveConfig(), ...make() };
    writeConnections(config, [{
      first: 'Ann', last: 'Example', url: url('ann'), email: '', company: 'Example Co', position: 'Engineer', connected: '2020-01-01',
      sent: 0, received: 0, started: false, endorsed: false, invited: false, pitchFirst: false, keep: false,
      mark: 'keep', tier: 'KEEP', reason: 'override', state: 'skipped', note: 'Fictional note',
    }]);
    const first = capture(config, '2026-01-01', [{ url: url('ann'), name: 'Ann' }, { url: url('bo') }, { url: url('cy'), name: 'Cy' }, { url: url('dee'), name: 'Dee' }]);
    const second = capture(config, '2026-01-02', [{ url: url('ann'), name: 'Ann' }, { url: url('bo'), name: 'Bo' }, { url: url('cy') }, { url: url('ee'), name: 'Ee' }]);
    const before = held(config);
    assert.deepEqual(snapshotDiff(config, { load: first }), {
      current: snapshotStatus(config, { load: first }), previous: null, baseline: true, absencesReported: false, changes: [], scanned: 0, nextCursor: null,
    });
    assert.deepEqual(snapshotDiff(config, { load: second }), {
      current: snapshotStatus(config, { load: second }), previous: snapshotStatus(config, { load: first }), baseline: false, absencesReported: true, scanned: 5, nextCursor: null,
      changes: [
        { type: 'observation-changed', url: url('bo'), before: named(null), after: named('Bo') },
        { type: 'observation-changed', url: url('cy'), before: named('Cy'), after: named(null) },
        { type: 'not-observed', url: url('dee'), before: named('Dee'), after: null },
        { type: 'appeared', url: url('ee'), before: null, after: named('Ee') },
      ],
    });
    assert.deepEqual(held(config), before);
  });
}

test('incomplete or open captures never invent losses, kinds stay independent, and aliases merge with the known name winning', () => {
  const config = durable();
  const base = capture(config, '2026-01-01', [{ url: url('ann'), name: 'Ann' }, { url: url('bo'), name: 'Bo' }]);
  capture(config, '2026-01-02', [{ url: url('zed'), name: 'Zed' }], { kind: 'followers' });
  begin(config, '2026-01-03', 1);
  const partial = capture(config, '2026-01-04', [{ url: url('%61nn') }, { url: url('ann'), name: 'Ann' }, { url: url('ann') }, { url: url('cy') }], { complete: false });
  const full = capture(config, '2026-01-05', [{ url: url('cy') }]);
  const later = snapshotDiff(config, { load: partial });
  assert.deepEqual([later.previous?.load, later.absencesReported, later.scanned], [base, false, 3]);
  assert.deepEqual(later.changes, [{ type: 'appeared', url: url('cy'), before: null, after: named(null) }]);
  assert.deepEqual(snapshotDiff(config, { load: full }).changes, [], 'an incomplete earlier capture cannot prove ann left');
  assert.equal(snapshotDiff(config, { load: full }).absencesReported, false);
  const zed = snapshotDiff(config, { load: 'followers@2026-01-02T00:00:00.000Z' });
  assert.deepEqual([zed.baseline, zed.previous], [true, null]);
  assert.throws(() => snapshotDiff(config, { load: 'connections@2026-01-03T00:00:00.000Z' }), /still open\. Finish it before comparing/);
});

const BAD_CURSOR = 'That snapshot comparison cursor is not one Linken gave for this comparison. Start again without a cursor.';

test('tiny pages and empty continuations walk every key once, replay exactly, and stay bound to their pair', () => {
  const config = durable();
  const rows = people(0, 600);
  const a = capture(config, '2026-01-01', rows);
  const b = capture(config, '2026-01-03', [...rows.map((r, i) => (i === 10 ? { ...r, name: 'Renamed' } : r)).filter((_, i) => i !== 300), { url: url('zz') }]);
  const pages: ReturnType<typeof snapshotDiff>[] = [];
  for (let cursor: string | undefined; ;) {
    const page = snapshotDiff(config, { load: b, limit: 1, cursor });
    assert.deepEqual(snapshotDiff(config, { load: b, limit: 1, cursor }), page, 'a retry replays exactly');
    pages.push(page);
    if (page.nextCursor === null) break;
    cursor = page.nextCursor;
  }
  assert.deepEqual(pages.flatMap((p) => p.changes), [
    { type: 'observation-changed', url: url(10), before: named('Person 10'), after: named('Renamed') },
    { type: 'not-observed', url: url(300), before: named('Person 300'), after: null },
    { type: 'appeared', url: url('zz'), before: null, after: named(null) },
  ] satisfies SnapshotChange[]);
  assert.equal(pages.reduce((n, p) => n + p.scanned, 0), 601);
  assert.ok(pages.every((p) => p.changes.length <= 1 && p.scanned <= 250 && p.previous?.load === a));
  assert.ok(pages.some((p) => p.changes.length === 0 && p.nextCursor !== null), 'an unchanged run still moves on');

  const resume = pages[1].nextCursor!;
  capture(config, '2026-01-04', [{ url: url('new') }]);
  capture(config, '2025-12-31', [{ url: url('old') }]);
  capture(config, '2026-01-02', [{ url: url('zed') }], { kind: 'followers' });
  assert.deepEqual(snapshotDiff(config, { load: b, limit: 1, cursor: resume }), pages[2], 'a newer capture, an older one outside the pair, or another kind leaves the pair alone');
  assert.throws(() => snapshotDiff(config, { load: 'connections@2026-01-04T00:00:00.000Z', cursor: resume }), (e: Error) => e.message === BAD_CURSOR);
  capture(config, '2026-01-02', [{ url: url('late') }]);
  assert.throws(() => snapshotDiff(config, { load: b, limit: 1, cursor: resume }), (e: Error) => e.message === 'The capture before this one changed since the first page. Start the comparison again without a cursor.');
  assert.equal(snapshotDiff(config, { load: b }).previous?.load, 'connections@2026-01-02T00:00:00.000Z');
});

test('a malformed, cross-kind or foreign comparison cursor is refused in fixed words before any database opens', () => {
  const cold = join(tempDir(), 'home');
  const load = 'connections@2026-01-03T00:00:00.000Z';
  const cursor = (fields: Record<string, unknown>) => JSON.stringify({ v: 1, load, previous: 'connections@2026-01-01T00:00:00.000Z', after: url('ann'), ...fields });
  const bad = [
    'PRIVATE-MARKER', '{', '7', 'null', '[]', cursor({ v: 2 }), cursor({ extra: 1 }), cursor({ load: 'connections@2026-01-04T00:00:00.000Z' }),
    cursor({ previous: 'followers@2026-01-01T00:00:00.000Z' }), cursor({ previous: load }), cursor({ previous: 'connections@2026-01-05T00:00:00.000Z' }),
    cursor({ after: 'PRIVATE-MARKER' }), cursor({ after: url('Ann') }), cursor({ after: url('\uD800') }), cursor({ after: url('\uDC00') }), cursor({ after: 7 }), cursor({ after: url(`a${'b'.repeat(5000)}`) }), 7,
  ];
  for (const c of bad) {
    assert.throws(() => snapshotDiff({ home: cold }, { load, cursor: c } as never), (e: Error) => e.message === BAD_CURSOR && !e.message.includes('PRIVATE'), String(c).slice(0, 60));
  }
  for (const limit of [0, 101, 1.5, '5']) assert.throws(() => snapshotDiff({ home: cold }, { load, limit } as never), /comparison limit is an integer from 1 to 100/);
  assert.throws(() => snapshotDiff({ home: cold }, { load: 'PRIVATE-MARKER' }), (e: Error) => !e.message.includes('PRIVATE') && /not one Linken gives/.test(e.message));
  assert.equal(existsSync(cold), false);
});

test('a corrupt profile, name or record in either compared capture fails closed in fixed words and changes nothing', () => {
  const config = durable();
  const { sql } = stateOf(config);
  const a = capture(config, '2026-01-01', [{ url: url('ann'), name: 'Ann' }]);
  const b = capture(config, '2026-01-02', [{ url: url('ann'), name: 'Ann' }]);
  const fixed = (load: string) => (e: Error) => e instanceof StateCorruptError && e.message === `The snapshot "${load}" record in the Linken app does not hold what Linken wrote. ${RECORD_FIX}`;
  const rows = 'UPDATE snapshot_rows SET url = ?, name = ? WHERE capture = (SELECT seq FROM snapshot_captures WHERE id = ?)';
  for (const [bad, name] of [['', 'Ann'], ['PRIVATE-MARKER', 'Ann'], [url('Ann'), 'Ann'], [url('%61nn'), 'Ann'], [url('ann'), ' PRIVATE-MARKER '], [url('ann'), ''], [url('ann'), 'A  B'], [url('ann'), 'P'.repeat(201)]]) {
    for (const load of [a, b]) {
      sql.run(rows, bad, name, load);
      const broken = held(config);
      assert.throws(() => snapshotDiff(config, { load: b }), fixed(load), `${bad} ${name}`);
      assert.deepEqual(held(config), broken);
      sql.run(rows, url('ann'), 'Ann', load);
    }
  }
  sql.run('UPDATE snapshot_captures SET complete = 7 WHERE id = ?', a);
  assert.throws(() => snapshotDiff(config, { load: b }), fixed(a));
});

const counting = () => {
  const inner = durableSql(fakeDurableStorage());
  const seen = { statements: 0, plans: [] as string[], queries: [] as string[] };
  const watch = (query: string, params: (string | number | null)[]) => {
    seen.statements += 1;
    seen.queries.push(query);
    if (/^\s*(SELECT|UPDATE|DELETE|WITH)/i.test(query) && (query.includes('snapshot_') || query.includes('FROM meta'))) seen.plans.push(...inner.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, ...params).map((r) => r.detail));
  };
  const sql: Sql = {
    all: (query, ...params) => (watch(query, params), inner.all(query, ...params)),
    run: (query, ...params) => (watch(query, params), inner.run(query, ...params)),
    transaction: (fn) => inner.transaction(fn),
  };
  return { seen, inner, config: { home: join(tempDir(), 'never'), state: { sql, files: sqlFiles(inner) } } };
};

const paste = (config: StateConfig, kind: 'connections' | 'followers', capturedAt: string, expectedRows = 0) =>
  snapshotPasteBegin(config, { importId: ID, kind, capturedAt, complete: true, expectedRows });
const recoveryKey = (load: string) => `snapshot_recovery_${load}`;

test('recovery inspection: a historical manual capture is fresh from its first host commit', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-02-01T00:00:00Z') });
  const config = durable();
  const opened = paste(config, 'followers', '2020-01-01', 2);
  assert.deepEqual(inspectSnapshotRecovery(config, { kind: 'followers' }), {
    kind: 'followers',
    captures: [{
      load: opened.load, source: 'manual-paste', phase: 'open',
      counts: { expectedRows: 2, received: 0, observed: 0 }, age: 'fresh',
      recovery: { generation: 1, revision: 0, lastActualProgressHostTime: '2026-02-01T00:00:00.000Z', receivedAtRevision: 0 },
    }],
    nextCursor: null,
    exportMarkers: { loadOpen: false, loadSaving: false },
  });
});

test('recovery inspection stays fresh one millisecond before a day and is stale at exactly a day', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-02-01T00:00:00Z') });
  const config = durable();
  paste(config, 'followers', '2026-01-01');
  const age = () => inspectSnapshotRecovery(config, { kind: 'followers' }).captures[0].age;
  t.mock.timers.tick(24 * 60 * 60 * 1000 - 1);
  assert.equal(age(), 'fresh');
  t.mock.timers.tick(1);
  assert.equal(age(), 'stale');
});

test('recovery inspection fails closed for missing, corrupt or future metadata and never backfills it', (t) => {
  const start = Date.parse('2026-02-01T00:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const config = durable();
  const { sql } = stateOf(config);
  const legacy = paste(config, 'followers', '2026-01-01', 1).load;
  const corrupt = paste(config, 'followers', '2026-01-02', 1).load;
  const mismatched = paste(config, 'followers', '2026-01-04', 1).load;
  const huge = paste(config, 'followers', '2026-01-05').load;
  sql.run('DELETE FROM meta WHERE key = ?', recoveryKey(legacy));
  sql.run('UPDATE meta SET value = ? WHERE key = ?', 'null', recoveryKey(corrupt));
  sql.run('UPDATE meta SET value = ? WHERE key = ?', 'x'.repeat(129), recoveryKey(huge));
  const valid = sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', recoveryKey(mismatched))[0].value;
  sql.run('UPDATE meta SET value = ? WHERE key = ?', valid.replace('"n":0', '"n":1'), recoveryKey(mismatched));
  t.mock.timers.setTime(Date.parse('2027-02-01T00:00:00Z'));
  const future = paste(config, 'followers', '2026-01-03').load;
  t.mock.timers.setTime(start);
  snapshotPaste(config, { importId: ID, load: legacy, at: 0, text: url('legacy') });
  snapshotPaste(config, { importId: ID, load: corrupt, at: 0, text: url('corrupt') });
  const by = new Map(inspectSnapshotRecovery(config, { kind: 'followers', limit: 10 }).captures.map((capture) => [capture.load, capture]));
  assert.equal(by.get(legacy)?.age, 'unknown');
  assert.equal(by.get(legacy)?.recovery, null);
  assert.equal(by.get(corrupt)?.age, 'unknown');
  assert.equal(by.get(corrupt)?.recovery, null);
  assert.equal(by.get(mismatched)?.age, 'unknown');
  assert.equal(by.get(mismatched)?.recovery, null);
  assert.equal(by.get(huge)?.age, 'unknown');
  assert.equal(by.get(huge)?.recovery, null);
  assert.equal(by.get(future)?.age, 'unknown');
  assert.deepEqual(sql.all('SELECT value FROM meta WHERE key = ?', recoveryKey(legacy)), []);
  assert.deepEqual(sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', recoveryKey(corrupt)).map((row) => row.value), ['null']);
});

test('manual recovery begin metadata rolls back with the capture on a fault', () => {
  const inner = durableSql(fakeDurableStorage());
  const sql: Sql = {
    ...inner,
    run: (query, ...params) => {
      if (query.startsWith('INSERT INTO meta') && typeof params[0] === 'string' && params[0].startsWith('snapshot_recovery_') && params[0] !== 'snapshot_recovery_generation') throw new Error('meta fault');
      inner.run(query, ...params);
    },
  };
  const config = { home: join(tempDir(), 'never'), state: { sql, files: sqlFiles(inner) } };
  assert.throws(() => paste(config, 'followers', '2026-01-01'), /meta fault/);
  assert.deepEqual(inner.all('SELECT * FROM snapshot_captures'), []);
  assert.deepEqual(inner.all("SELECT key, value FROM meta WHERE key LIKE 'snapshot_recovery_%'"), []);
});

test('manual recovery metadata advances only for novel rows and rolls back with the chunk', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-02-01T00:00:00Z') });
  const inner = durableSql(fakeDurableStorage());
  let failMeta = false;
  let failCapture = false;
  const sql: Sql = {
    ...inner,
    run: (query, ...params) => {
      if (failMeta && query.startsWith('INSERT INTO meta') && typeof params[0] === 'string' && params[0].startsWith('snapshot_recovery_')) throw new Error('meta fault');
      if (failCapture && query.startsWith('UPDATE snapshot_captures')) throw new Error('capture fault');
      inner.run(query, ...params);
    },
  };
  const config = { home: join(tempDir(), 'never'), state: { sql, files: sqlFiles(inner) } };
  const input = { importId: ID, kind: 'followers' as const, capturedAt: '2026-01-01', complete: true, expectedRows: 4 };
  const { load } = snapshotPasteBegin(config, input);
  const meta = () => inner.all('SELECT key, value FROM meta WHERE key = ?', recoveryKey(load)).map((row) => ({ ...row }));
  const rows = () => inner.all('SELECT pos, url, name FROM snapshot_rows ORDER BY pos').map((row) => ({ ...row }));
  const recovery = () => inspectSnapshotRecovery(config, { kind: 'followers' }).captures[0]?.recovery ?? null;
  const begun = { generation: 1, revision: 0, lastActualProgressHostTime: '2026-02-01T00:00:00.000Z', receivedAtRevision: 0 };
  assert.deepEqual(recovery(), begun);
  t.mock.timers.tick(1000);
  snapshotPasteBegin(config, input);
  assert.deepEqual(recovery(), begun, 'an exact begin retry does not refresh the clock, revision or generation');

  t.mock.timers.tick(1000);
  const firstAt = new Date().toISOString();
  const text = `${url('ann')}\nBo Example\t${url('bo')}\n`;
  snapshotPaste(config, { importId: ID, load, at: 0, text });
  const first = { generation: 1, revision: 1, lastActualProgressHostTime: firstAt, receivedAtRevision: 2 };
  assert.deepEqual(recovery(), first);
  t.mock.timers.tick(1000);
  assert.equal(snapshotPaste(config, { importId: ID, load, at: 0, text }).repeated, true);
  assert.deepEqual(recovery(), first, 'an exact row replay does not refresh the clock, revision or generation');

  const beforeMeta = meta();
  const beforeRows = rows();
  const chunk = `${url('cy')}\n${url('dee')}\n`;
  for (const [flag, message] of [['meta', 'meta fault'], ['capture', 'capture fault']] as const) {
    if (flag === 'meta') failMeta = true;
    else failCapture = true;
    assert.throws(() => snapshotPaste(config, { importId: ID, load, at: 2, text: chunk }), new Error(message));
    assert.deepEqual(meta(), beforeMeta, `${flag} fault leaves metadata unchanged`);
    assert.deepEqual(rows(), beforeRows, `${flag} fault leaves rows unchanged`);
    assert.equal(snapshotStatus(config, { load }).received, 2);
    failMeta = false;
    failCapture = false;
  }

  t.mock.timers.tick(1000);
  const secondAt = new Date().toISOString();
  snapshotPaste(config, { importId: ID, load, at: 2, text: chunk });
  assert.deepEqual(recovery(), { generation: 1, revision: 2, lastActualProgressHostTime: secondAt, receivedAtRevision: 4 });
  const doneMeta = meta();
  snapshotPasteFinish(config, { importId: ID, load });
  assert.deepEqual(meta(), doneMeta, 'finishing a ready capture does not rewrite recovery metadata');
  assert.deepEqual(inspectSnapshotRecovery(config, { kind: 'followers' }).captures, [], 'a ready capture is not an open recovery candidate');
});

test('recovery inspection pages only open captures of their kind, stably and with indexed bounded statements', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-02-01T00:00:00Z') });
  const { seen, config } = counting();
  const made = ['2026-01-02', '2026-01-01', '2026-01-03'].map((day) => paste(config, 'followers', day).load);
  snapshotPasteFinish(config, { importId: ID, load: paste(config, 'followers', '2026-01-04').load });
  paste(config, 'connections', '2026-01-01');
  const start = seen.statements;
  seen.plans.length = 0;
  const page = (cursor?: string) => inspectSnapshotRecovery(config, { kind: 'followers', limit: 1, ...(cursor === undefined ? {} : { cursor }) });
  const first = page();
  assert.deepEqual(page(), first, 'a read-only retry replays exactly');
  const second = page(first.nextCursor!);
  const third = page(second.nextCursor!);
  assert.deepEqual([first, second, third].map((p) => p.captures.map((capture) => capture.load)), [[made[1]], [made[0]], [made[2]]]);
  assert.equal(new Set([first, second, third].flatMap((p) => p.captures.map((capture) => capture.recovery?.generation))).size, 3, 'each open capture keeps its own generation');
  assert.equal(third.nextCursor, null);
  assert.ok(seen.statements - start <= 16, `${seen.statements - start} statements for four pages of one`);
  assert.deepEqual(seen.plans.filter((plan) => /^SCAN (snapshot_|meta)|TEMP B-TREE/.test(plan)), [], 'no inspection query scans or sorts');
});

test('recovery inspection defaults to twenty, accepts one hundred and refuses bad input', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-02-01T00:00:00Z') });
  const config = durable();
  for (let second = 0; second < 21; second += 1) paste(config, 'followers', `2026-01-01T00:00:${String(second).padStart(2, '0')}Z`);
  const first = inspectSnapshotRecovery(config, { kind: 'followers' });
  assert.equal(first.captures.length, 20);
  assert.equal(first.nextCursor, first.captures.at(-1)?.load);
  const rest = inspectSnapshotRecovery(config, { kind: 'followers', cursor: first.nextCursor! });
  assert.equal(rest.captures.length, 1);
  assert.equal(rest.nextCursor, null);
  assert.equal(inspectSnapshotRecovery(config, { kind: 'followers', limit: 100 }).captures.length, 21);
  for (const limit of [0, 101, 1.5]) assert.throws(() => inspectSnapshotRecovery(config, { kind: 'followers', limit }), /inspection limit is an integer from 1 to 100/);
  assert.throws(() => inspectSnapshotRecovery(config, { kind: 'members' } as never), /kind is connections or followers/);
  assert.throws(() => inspectSnapshotRecovery(config, { kind: 'followers', cursor: first.captures[0].load.replace('followers', 'connections') }), /inspection cursor is the nextCursor of an earlier page of the same kind/);
  const cold = { home: join(tempDir(), 'home') };
  for (const input of [{ kind: 'members' }, { kind: 'followers', limit: 0 }, { kind: 'followers', cursor: 'PRIVATE-MARKER' }]) assert.throws(() => inspectSnapshotRecovery(cold, input as never));
  assert.equal(existsSync(cold.home), false, 'bad inspection input is refused before a database opens');
});

test('recovery inspection keeps export captures inspect-only and markers raw without owner or member data', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-02-01T00:00:00Z') });
  const { seen, config } = counting();
  const manualLoad = paste(config, 'followers', '2026-01-01', 1).load;
  snapshotPaste(config, { importId: ID, load: manualLoad, at: 0, text: `Pat Example\t${url('ann')}` });
  const exportLoad = snapshotBegin(config, { importId: ID, kind: 'connections', capturedAt: '2026-01-02', provenance: COMPLETE, expectedRows: 1 }).load;
  const { sql } = stateOf(config);
  const put = (key: string, value: string) => sql.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);
  put('load_open', 'PRIVATE-MARKER {not json');
  put('load_saving', 'null');
  const beforeQueries = seen.queries.length;
  const page = inspectSnapshotRecovery(config, { kind: 'connections' });
  const followerPage = inspectSnapshotRecovery(config, { kind: 'followers' });
  assert.deepEqual(page.captures, [{
    load: exportLoad, source: 'connections-export', phase: 'open',
    counts: { expectedRows: 1, received: 0, observed: 0 }, age: 'unknown', recovery: null,
  }]);
  assert.deepEqual(page.exportMarkers, { loadOpen: true, loadSaving: true });
  const used = seen.queries.slice(beforeQueries);
  assert.deepEqual(sql.all('SELECT key FROM meta WHERE key = ?', recoveryKey(exportLoad)), [], 'an export capture writes no manual recovery metadata');
  assert.deepEqual(used.filter((query) => !/^\s*SELECT/i.test(query)), [], 'inspection is read-only');
  assert.deepEqual(used.filter((query) => /COUNT|load_connections|load_inbox|load_snapshot|snapshot_rows/i.test(query)), [], 'inspection never counts staging or observation rows');
  const exposed = JSON.stringify([page, followerPage]);
  for (const secret of [ID, 'Pat Example', 'example-ann', 'PRIVATE-MARKER']) assert.equal(exposed.includes(secret), false, `${secret} escaped`);

  sql.run('DELETE FROM meta WHERE key = ?', 'load_open');
  for (const value of ['null', '{corrupt', JSON.stringify({ done: 0, total: 0 })]) {
    put('load_saving', value);
    assert.deepEqual(inspectSnapshotRecovery(config, { kind: 'connections' }).exportMarkers, { loadOpen: false, loadSaving: true });
  }
  sql.run('DELETE FROM meta WHERE key = ?', 'load_saving');
  assert.deepEqual(inspectSnapshotRecovery(config, { kind: 'connections' }).exportMarkers, { loadOpen: false, loadSaving: false });
});

test('huge raw names and overlong load ids are refused before any normalization or lookup, with nothing written', () => {
  const { seen, inner, config } = counting();
  const { load } = begin(config, '2026-01-01', 2);
  const before = seen.statements;
  for (const name of [' '.repeat(100_000), `${'\t'.repeat(790)}Ann Example`, 'N'.repeat(801)]) {
    assert.throws(() => snapshotRows(config, { importId: ID, load, at: 0, observations: [{ url: url('ann'), name }] }), /Row 0 has a name over 800 characters before spaces are collapsed/);
  }
  const huge = `connections@${'9'.repeat(100_000)}`;
  assert.throws(() => snapshotStatus(config, { load: huge }), /not one Linken gives/);
  assert.throws(() => snapshotFinish(config, { importId: ID, load: huge }), /not one Linken gives/);
  assert.throws(() => snapshotRows(config, { importId: ID, load: huge, at: 0, observations: [{ url: url('ann') }] }), /not one Linken gives/);
  assert.throws(() => listSnapshots(config, { kind: 'connections', cursor: huge }), /cursor is the nextCursor/);
  assert.equal(seen.statements - before, 0, 'no refused input reached SQL');
  assert.deepEqual(inner.all('SELECT * FROM snapshot_rows'), []);
  assert.equal(snapshotStatus(config, { load }).received, 0);
  assert.equal(snapshotRows(config, { importId: ID, load, at: 0, observations: [{ url: url('ann'), name: `${' '.repeat(780)}Ann  Example ` }] }).stored, 1);
});

test('at 5,000 rows every chunk, retry, finish and list runs the same few indexed statements however many rows came before', () => {
  const { seen, config } = counting();
  for (let minute = 0; minute < 60; minute += 1) snapshotFinish(config, { importId: ID, load: begin(config, `2025-01-01T00:${String(minute).padStart(2, '0')}:00Z`, 0).load });
  const rows = people(0, 5000);
  const { load } = begin(config, '2026-01-01', rows.length);
  const statementsOf = (fn: () => unknown) => {
    const n = seen.statements;
    fn();
    return seen.statements - n;
  };
  const chunks = Array.from({ length: 20 }, (_, c) => statementsOf(() => snapshotRows(config, { importId: ID, load, at: c * 250, observations: rows.slice(c * 250, (c + 1) * 250) })));
  const retry = statementsOf(() => snapshotRows(config, { importId: ID, load, at: 4750, observations: rows.slice(4750) }));
  const finish = statementsOf(() => snapshotFinish(config, { importId: ID, load }));
  const list = statementsOf(() => listSnapshots(config, { kind: 'connections', limit: 100 }));
  assert.deepEqual(new Set(chunks), new Set([chunks[0]]), 'each chunk runs the same statements');
  assert.ok(chunks[0] <= 14, `a chunk runs ${chunks[0]} statements`);
  assert.ok(retry <= 3 && finish <= 4 && list <= 2, `retry ${retry}, finish ${finish}, list ${list}`);
  assert.deepEqual(seen.plans.filter((p) => /^SCAN snapshot_|TEMP B-TREE/.test(p)), [], 'no snapshot query scans a table or sorts');
  assert.equal(listSnapshots(config, { kind: 'connections', limit: 1 }).captures[0].observed, 5000);
});

test('every comparison page runs four indexed statements and never walks duplicate rows, however many there are', () => {
  const { seen, config } = counting();
  const dups = Array.from({ length: 3000 }, (_, i) => ({ url: url(i % 2 ? 'ann' : 'bo') }));
  capture(config, '2026-01-01', people(0, 600));
  const b = capture(config, '2026-01-02', dups);
  const c = capture(config, '2026-01-03', dups);
  seen.plans.length = 0;
  const [start, pages] = [seen.statements, [] as ReturnType<typeof snapshotDiff>[]];
  for (let cursor: string | undefined; ;) {
    pages.push(snapshotDiff(config, { load: b, limit: 100, cursor }));
    if (pages.at(-1)!.nextCursor === null) break;
    cursor = pages.at(-1)!.nextCursor!;
  }
  assert.equal(pages.flatMap((p) => p.changes).filter((x) => x.type === 'not-observed').length, 600);
  assert.ok(seen.statements - start <= 4 * pages.length, `${seen.statements - start} statements for ${pages.length} pages`);
  assert.deepEqual(seen.plans.filter((p) => /^SCAN snapshot_|TEMP B-TREE/.test(p)), [], 'no comparison query scans snapshot rows or sorts');
  assert.ok(seen.plans.some((p) => /SEARCH snapshot_rows USING COVERING INDEX snapshot_rows_url/.test(p)));
  const same = snapshotDiff(config, { load: c });
  assert.deepEqual([same.changes, same.scanned, same.nextCursor], [[], 2, null]);
});

test('the snapshot core has no static Node-only import', () => {
  const source = readFileSync(new URL('../src/snapshots.ts', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/^import\s.*?from\s+'([^']+)'/gms)].map((match) => match[1]);
  assert.ok(imports.length > 0);
  assert.deepEqual(imports.filter((name) => name.startsWith('node:')), []);
});

const DAY_MS = 24 * 60 * 60 * 1000;
const OTHER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const fullState = (config: StateConfig) => {
  const { sql } = stateOf(config);
  return {
    captures: sql.all('SELECT * FROM snapshot_captures ORDER BY seq').map((r) => ({ ...r })),
    rows: sql.all('SELECT * FROM snapshot_rows ORDER BY capture, pos').map((r) => ({ ...r })),
    meta: sql.all('SELECT key, value FROM meta ORDER BY key').map((r) => ({ ...r })),
  };
};
const abandonArgsFor = (config: StateConfig, kind: 'connections' | 'followers', load: string, importId = ID, limit?: number) => {
  const found = inspectSnapshotRecovery(config, { kind, limit: 100 }).captures.find((c) => c.load === load);
  assert.ok(found && found.recovery, `expected recovery metadata for ${load}`);
  return {
    importId,
    load,
    generation: found.recovery.generation,
    revision: found.recovery.revision,
    received: found.counts.received,
    ...(limit === undefined ? {} : { limit }),
  };
};
const putMeta = (config: StateConfig, key: string, value: string) =>
  stateOf(config).sql.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);

for (const [store, make] of STORES) {
  test(`${store}: eligible manual abandonment removes only the target import and leaves other state intact`, (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-02-01T00:00:00Z') });
    const config = { ...liveConfig(), ...make() };
    writeConnections(config, [{
      first: 'Ann', last: 'Example', url: url('ann'), email: '', company: 'Example Co', position: 'Engineer', connected: '2020-01-01',
      sent: 0, received: 0, started: false, endorsed: false, invited: false, pitchFirst: false, keep: false,
      mark: 'keep', tier: 'KEEP', reason: 'override', state: 'skipped', note: 'Fictional note',
    }]);
    appendEvent(config, { time: '2026-01-01T00:00:00.000Z', url: url('ann'), action: 'skipped' });
    const { sql } = stateOf(config);
    sql.run("INSERT INTO docs (name, body) VALUES ('keep-doc', '{\"ok\":true}')");
    sql.run('CREATE TABLE IF NOT EXISTS load_connections (id INTEGER PRIMARY KEY, url TEXT NOT NULL)');
    sql.run("INSERT INTO load_connections (id, url) VALUES (1, 'https://www.linkedin.com/in/example-staged')");
    sql.run('CREATE TABLE IF NOT EXISTS load_inbox (seq INTEGER PRIMARY KEY, id TEXT NOT NULL)');
    sql.run("INSERT INTO load_inbox (seq, id) VALUES (1, 'thread-1')");
    putMeta(config, 'load_open', '{"load":"open-export"}');

    const targetFollowers = paste(config, 'followers', '2026-01-01', 2);
    snapshotPaste(config, { importId: ID, load: targetFollowers.load, at: 0, text: `Pat Example\t${url('pat')}` });
    const targetConnections = paste(config, 'connections', '2026-01-02', 1);
    const siblingStale = paste(config, 'followers', '2026-01-03', 1);
    snapshotPaste(config, { importId: ID, load: siblingStale.load, at: 0, text: url('sib') });
    const readyCapture = capture(config, '2026-01-04', [{ url: url('ready'), name: 'Ready Example' }], { kind: 'followers' });
    const exportOpen = begin(config, '2026-01-05', 1).load;

    const reqFollowers = abandonArgsFor(config, 'followers', targetFollowers.load);
    const reqConnections = abandonArgsFor(config, 'connections', targetConnections.load);
    const genBefore = sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'snapshot_recovery_generation'")[0].value;
    const owned = () => ({
      connections: sql.all('SELECT * FROM connections').map((r) => ({ ...r })),
      events: sql.all('SELECT * FROM events').map((r) => ({ ...r })),
      docs: sql.all('SELECT * FROM docs').map((r) => ({ ...r })),
      stagedPeople: sql.all('SELECT * FROM load_connections').map((r) => ({ ...r })),
      stagedInbox: sql.all('SELECT * FROM load_inbox').map((r) => ({ ...r })),
      loadOpen: sql.all("SELECT value FROM meta WHERE key = 'load_open'").map((r) => r.value),
    });
    const ownedBefore = owned();

    t.mock.timers.tick(DAY_MS);
    const resFollowers = abandonManualSnapshot(config, reqFollowers);
    assert.deepEqual(resFollowers, { load: targetFollowers.load, kind: 'followers', status: 'abandoned', done: true, deletedRows: 1, hasMoreRows: false });
    const exposed = JSON.stringify(resFollowers);
    for (const secret of [ID, 'Pat Example', 'example-pat']) assert.equal(exposed.includes(secret), false, `${secret} leaked`);

    const resConnections = abandonManualSnapshot(config, reqConnections);
    assert.deepEqual(resConnections, { load: targetConnections.load, kind: 'connections', status: 'abandoned', done: true, deletedRows: 0, hasMoreRows: false });

    assert.equal(sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'snapshot_recovery_generation'")[0].value, genBefore, 'monotonic generation is kept');
    assert.deepEqual(sql.all('SELECT key FROM meta WHERE key = ?', recoveryKey(targetFollowers.load)), []);
    assert.deepEqual(sql.all('SELECT key FROM meta WHERE key = ?', recoveryKey(targetConnections.load)), []);
    assert.deepEqual(owned(), ownedBefore);
    assert.deepEqual(inspectSnapshotRecovery(config, { kind: 'followers' }).captures.map((c) => c.load), [siblingStale.load]);
    assert.deepEqual(inspectSnapshotRecovery(config, { kind: 'connections' }).captures.map((c) => c.load), [exportOpen]);
    assert.deepEqual(listSnapshots(config, { kind: 'followers' }).captures.map((c) => c.load), [readyCapture]);
    assert.equal(snapshotDiff(config, { load: readyCapture }).baseline, true);
    assert.throws(() => snapshotStatus(config, { load: targetFollowers.load }), /not recorded here/);

    if (!config.state) {
      closeState(config.home);
      assert.throws(() => snapshotStatus(config, { load: targetFollowers.load }), /not recorded here/);
      assert.deepEqual(inspectSnapshotRecovery(config, { kind: 'followers' }).captures.map((c) => c.load), [siblingStale.load]);
    }

    const oldGen = Number(genBefore);
    const reopened = paste(config, 'followers', '2026-01-01', 0);
    const reopenedInfo = abandonArgsFor(config, 'followers', reopened.load);
    assert.equal(reopenedInfo.generation, oldGen + 1);
    assert.equal(snapshotPasteFinish(config, { importId: ID, load: reopened.load }).status, 'ready');
  });

  test(`${store}: ineligible abandon requests are refused with zero state change`, (t) => {
    const start = Date.parse('2026-02-01T00:00:00Z');
    t.mock.timers.enable({ apis: ['Date'], now: start });
    const config = make();
    const { sql } = stateOf(config);

    const eligible = paste(config, 'followers', '2026-01-01', 2);
    snapshotPaste(config, { importId: ID, load: eligible.load, at: 0, text: url('one') });
    const eligibleArgs = abandonArgsFor(config, 'followers', eligible.load);

    const legacy = paste(config, 'followers', '2026-01-02', 1).load;
    sql.run('DELETE FROM meta WHERE key = ?', recoveryKey(legacy));
    const corruptNull = paste(config, 'followers', '2026-01-03', 1).load;
    putMeta(config, recoveryKey(corruptNull), 'null');
    const corruptJson = paste(config, 'followers', '2026-01-04', 1).load;
    putMeta(config, recoveryKey(corruptJson), '{bad');
    const hugeMeta = paste(config, 'followers', '2026-01-05', 1).load;
    putMeta(config, recoveryKey(hugeMeta), 'x'.repeat(129));
    const mismatchMeta = paste(config, 'followers', '2026-01-06', 1).load;
    const validRaw = sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', recoveryKey(mismatchMeta))[0].value;
    putMeta(config, recoveryKey(mismatchMeta), validRaw.replace('"n":0', '"n":1'));
    const readyManual = paste(config, 'followers', '2026-01-07', 0);
    const readyArgs = abandonArgsFor(config, 'followers', readyManual.load);
    snapshotPasteFinish(config, { importId: ID, load: readyManual.load });
    const exportOpen = begin(config, '2026-01-08', 1).load;
    putMeta(config, recoveryKey(exportOpen), JSON.stringify({ v: 1, g: 99, r: 0, t: '2026-02-01T00:00:00.000Z', n: 0 }));
    t.mock.timers.setTime(start + 365 * DAY_MS);
    const futureCapture = paste(config, 'followers', '2026-01-09', 0);
    const futureArgs = abandonArgsFor(config, 'followers', futureCapture.load);
    t.mock.timers.setTime(start);

    const assertNoOp = (fn: () => unknown, pattern: RegExp, label: string) => {
      const before = fullState(config);
      assert.throws(fn, pattern, label);
      assert.deepEqual(fullState(config), before, `${label}: state unchanged`);
    };

    t.mock.timers.tick(DAY_MS - 1);
    assertNoOp(() => abandonManualSnapshot(config, eligibleArgs), /not eligible/, 'fresh 24h - 1ms');
    t.mock.timers.tick(1);

    assertNoOp(
      () => abandonManualSnapshot(config, { ...eligibleArgs, importId: OTHER_ID }),
      (e: Error) => /different import/.test(e.message) && !e.message.includes(ID) && !e.message.includes(OTHER_ID),
      'wrong importId',
    );
    assertNoOp(() => abandonManualSnapshot(config, { importId: ID, load: exportOpen, generation: 99, revision: 0, received: 0 }), /manual paste/, 'export source with forged meta');
    assertNoOp(() => abandonManualSnapshot(config, readyArgs), /already ready/, 'ready manual capture');
    assertNoOp(() => abandonManualSnapshot(config, futureArgs), /not eligible/, 'future host clock');
    for (const [load, label] of [[legacy, 'missing meta'], [corruptNull, 'null meta'], [corruptJson, 'bad json meta'], [hugeMeta, 'oversized meta'], [mismatchMeta, 'count-mismatched meta']] as const) {
      assertNoOp(() => abandonManualSnapshot(config, { importId: ID, load, generation: 1, revision: 0, received: 0 }), /reliable recovery evidence/, label);
    }
    assertNoOp(() => abandonManualSnapshot(config, { ...eligibleArgs, generation: eligibleArgs.generation + 1 }), /changed since recovery inspection/, 'wrong generation');
    assertNoOp(() => abandonManualSnapshot(config, { ...eligibleArgs, revision: eligibleArgs.revision + 1 }), /changed since recovery inspection/, 'wrong revision');
    assertNoOp(() => abandonManualSnapshot(config, { ...eligibleArgs, received: eligibleArgs.received + 1 }), /changed since recovery inspection/, 'wrong received');

    for (const marker of [JSON.stringify({ done: 1, total: 2 }), 'null', '{corrupt']) {
      putMeta(config, 'load_saving', marker);
      assertNoOp(() => abandonManualSnapshot(config, eligibleArgs), /export save is in progress/, `load_saving=${marker}`);
    }
    sql.run("DELETE FROM meta WHERE key = 'load_saving'");

    sql.run('UPDATE snapshot_captures SET complete = 7 WHERE id = ?', eligible.load);
    assertNoOp(() => abandonManualSnapshot(config, eligibleArgs), (e: Error) => e instanceof StateCorruptError, 'corrupt complete column');
    sql.run('UPDATE snapshot_captures SET complete = 1 WHERE id = ?', eligible.load);

    sql.run("UPDATE snapshot_captures SET status = 'abandoning' WHERE id = ?", exportOpen);
    assertNoOp(() => abandonManualSnapshot(config, { importId: ID, load: exportOpen, generation: 99, revision: 0, received: 0 }), (e: Error) => e instanceof StateCorruptError, 'export capture marked abandoning');
    sql.run("UPDATE snapshot_captures SET status = 'open' WHERE id = ?", exportOpen);

    assert.equal(abandonManualSnapshot(config, eligibleArgs).status, 'abandoned');
  });

  test(`${store}: resume, finish, abandon-mid-cleanup races and repeated requests stay consistent`, (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-02-01T00:00:00Z') });
    const config = make();

    // Resume-before-abandon race
    const resumed = paste(config, 'followers', '2026-01-01', 2);
    const staleResumeArgs = abandonArgsFor(config, 'followers', resumed.load);
    t.mock.timers.tick(DAY_MS);
    snapshotPaste(config, { importId: ID, load: resumed.load, at: 0, text: url('r0') });
    const afterResume = fullState(config);
    assert.throws(() => abandonManualSnapshot(config, staleResumeArgs), /not eligible|changed since recovery inspection/);
    assert.deepEqual(fullState(config), afterResume);
    t.mock.timers.tick(DAY_MS);
    assert.throws(() => abandonManualSnapshot(config, staleResumeArgs), /changed since recovery inspection/);
    assert.deepEqual(fullState(config), afterResume);
    snapshotPaste(config, { importId: ID, load: resumed.load, at: 1, text: url('r1') });
    assert.equal(snapshotPasteFinish(config, { importId: ID, load: resumed.load }).status, 'ready');

    // Finish-before-abandon race
    const racedFinish = paste(config, 'followers', '2026-01-02', 1);
    snapshotPaste(config, { importId: ID, load: racedFinish.load, at: 0, text: url('f0') });
    const staleFinishArgs = abandonArgsFor(config, 'followers', racedFinish.load);
    t.mock.timers.tick(DAY_MS);
    snapshotPasteFinish(config, { importId: ID, load: racedFinish.load });
    const afterFinish = fullState(config);
    assert.throws(() => abandonManualSnapshot(config, staleFinishArgs), /already ready/);
    assert.deepEqual(fullState(config), afterFinish);
    assert.equal(snapshotDiff(config, { load: racedFinish.load }).previous?.load, resumed.load);

    // Abandon-before-resume/finish/re-begin race (mid-bounded-cleanup)
    const multi = paste(config, 'followers', '2026-01-03', 5);
    snapshotPaste(config, { importId: ID, load: multi.load, at: 0, text: [0, 1, 2, 3, 4].map((i) => url(`m${i}`)).join('\n') });
    const multiArgs = abandonArgsFor(config, 'followers', multi.load, ID, 2);
    t.mock.timers.tick(DAY_MS);
    assert.deepEqual(abandonManualSnapshot(config, multiArgs), { load: multi.load, kind: 'followers', status: 'abandoning', done: false, deletedRows: 2, hasMoreRows: true });
    assert.equal(snapshotStatus(config, { load: multi.load }).status, 'abandoning');
    assert.equal(listSnapshots(config, { kind: 'followers' }).captures.some((c) => c.load === multi.load), false);
    assert.equal(inspectSnapshotRecovery(config, { kind: 'followers' }).captures.some((c) => c.load === multi.load), false);

    const midState = fullState(config);
    assert.throws(() => snapshotPaste(config, { importId: ID, load: multi.load, at: 0, text: url('m0') }), /being abandoned/);
    assert.throws(() => snapshotPaste(config, { importId: ID, load: multi.load, at: 2, text: url('m2') }), /being abandoned/);
    assert.throws(() => snapshotPasteFinish(config, { importId: ID, load: multi.load }), /being abandoned/);
    assert.throws(() => snapshotPasteBegin(config, { importId: ID, kind: 'followers', capturedAt: '2026-01-03', complete: true, expectedRows: 5 }), /being abandoned/);
    assert.throws(() => snapshotPasteBegin(config, { importId: OTHER_ID, kind: 'followers', capturedAt: '2026-01-03', complete: true, expectedRows: 5 }), /already has a different/);
    assert.throws(() => snapshotDiff(config, { load: multi.load }), /being abandoned/);
    assert.throws(() => abandonManualSnapshot(config, { ...multiArgs, importId: OTHER_ID }), /different import/);
    assert.throws(() => abandonManualSnapshot(config, { ...multiArgs, generation: multiArgs.generation + 1 }), /changed since recovery inspection/);
    assert.throws(() => abandonManualSnapshot(config, { ...multiArgs, revision: multiArgs.revision + 1 }), /changed since recovery inspection/);
    assert.throws(() => abandonManualSnapshot(config, { ...multiArgs, received: multiArgs.received + 1 }), /changed since recovery inspection/);
    putMeta(config, 'load_saving', 'null');
    assert.throws(() => abandonManualSnapshot(config, multiArgs), /export save is in progress/);
    stateOf(config).sql.run("DELETE FROM meta WHERE key = 'load_saving'");
    assert.deepEqual(fullState(config), midState);

    assert.deepEqual(abandonManualSnapshot(config, multiArgs), { load: multi.load, kind: 'followers', status: 'abandoning', done: false, deletedRows: 2, hasMoreRows: true });
    assert.deepEqual(abandonManualSnapshot(config, multiArgs), { load: multi.load, kind: 'followers', status: 'abandoned', done: true, deletedRows: 1, hasMoreRows: false });

    // Repeated request after done
    const emptyState = fullState(config);
    assert.throws(() => abandonManualSnapshot(config, multiArgs), /not recorded here/);
    assert.deepEqual(fullState(config), emptyState);

    // Re-begin same slot with same importId gets higher generation, blocking replay of old abandon request
    const replacement = paste(config, 'followers', '2026-01-03', 0);
    const replacementArgs = abandonArgsFor(config, 'followers', replacement.load);
    assert.ok(replacementArgs.generation > multiArgs.generation);
    t.mock.timers.tick(DAY_MS);
    const replacedState = fullState(config);
    assert.throws(() => abandonManualSnapshot(config, { ...multiArgs, revision: 0, received: 0 }), /changed since recovery inspection/);
    assert.deepEqual(fullState(config), replacedState);
  });
}

test('abandonment input is checked before any database opens and never echoes untrusted text', () => {
  const cold = { home: join(tempDir(), 'home') };
  const load = 'followers@2026-01-01T00:00:00.000Z';
  const valid = { importId: ID, load, generation: 1, revision: 0, received: 0 };
  const cases: Record<string, unknown>[] = [
    { ...valid, importId: 'PRIVATE-MARKER' },
    { ...valid, load: 'PRIVATE-MARKER' },
    { ...valid, generation: 0 },
    { ...valid, generation: 1.5 },
    { ...valid, generation: 'PRIVATE-MARKER' },
    { ...valid, revision: -1 },
    { ...valid, revision: 100_001 },
    { ...valid, received: -1 },
    { ...valid, received: 100_001 },
    { ...valid, limit: 0 },
    { ...valid, limit: SNAPSHOT_ABANDON_ROWS_MAX + 1 },
    { ...valid, limit: 'PRIVATE-MARKER' },
  ];
  for (const input of cases) {
    assert.throws(
      () => abandonManualSnapshot(cold, input as never),
      (e: Error) => !e.message.includes('PRIVATE-MARKER'),
    );
  }
  assert.equal(existsSync(cold.home), false);
});

test('bounded 600-row abandonment uses indexed deletes, leaves sibling intact, and rolls back on faults', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-02-01T00:00:00Z') });
  const { seen, config } = counting();
  const target = paste(config, 'followers', '2026-01-01', 600);
  const sibling = paste(config, 'followers', '2026-01-02', 600);
  for (let at = 0; at < 600; at += 250) {
    const text = people(at, Math.min(250, 600 - at)).map((r) => `${r.name}\t${r.url}`).join('\n');
    snapshotPaste(config, { importId: ID, load: target.load, at, text });
    snapshotPaste(config, { importId: ID, load: sibling.load, at, text });
  }
  const req = abandonArgsFor(config, 'followers', target.load);
  t.mock.timers.tick(5 * DAY_MS);

  // Inspecting stale captures never sweeps or mutates them
  const beforeInspect = fullState(config);
  assert.equal(inspectSnapshotRecovery(config, { kind: 'followers' }).captures.every((c) => c.age === 'stale'), true);
  assert.deepEqual(fullState(config), beforeInspect);

  seen.plans.length = 0;
  const runStep = () => {
    const start = seen.statements;
    const out = abandonManualSnapshot(config, req);
    return { out, statements: seen.statements - start };
  };
  const s1 = runStep();
  const s2 = runStep();
  const s3 = runStep();
  assert.deepEqual([s1.out.deletedRows, s1.out.hasMoreRows, s1.out.status], [250, true, 'abandoning']);
  assert.deepEqual([s2.out.deletedRows, s2.out.hasMoreRows, s2.out.status], [250, true, 'abandoning']);
  assert.deepEqual([s3.out.deletedRows, s3.out.hasMoreRows, s3.out.status], [100, false, 'abandoned']);
  assert.ok([s1, s2, s3].every((s) => s.statements <= 7), `step statements: ${[s1, s2, s3].map((s) => s.statements).join(',')}`);
  assert.deepEqual(seen.plans.filter((p) => /^SCAN (snapshot_|meta)|TEMP B-TREE/.test(p)), [], 'no abandon query scans or sorts');
  assert.equal(snapshotStatus(config, { load: sibling.load }).received, 600);
  assert.equal(stateOf(config).sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM snapshot_rows')[0].n, 600);

  // Fault injection: rollback on UPDATE snapshot_captures, DELETE FROM snapshot_captures, DELETE FROM meta
  const inner = durableSql(fakeDurableStorage());
  let failPattern: RegExp | null = null;
  const faultySql: Sql = {
    ...inner,
    run: (query, ...params) => {
      if (failPattern && failPattern.test(query)) throw new Error('injected fault');
      inner.run(query, ...params);
    },
  };
  const faultyConfig = { home: join(tempDir(), 'never'), state: { sql: faultySql, files: sqlFiles(inner) } };
  const faultTarget = paste(faultyConfig, 'followers', '2026-01-03', 3);
  snapshotPaste(faultyConfig, { importId: ID, load: faultTarget.load, at: 0, text: [0, 1, 2].map((i) => url(`fault${i}`)).join('\n') });
  const faultReq = abandonArgsFor(faultyConfig, 'followers', faultTarget.load, ID, 2);
  t.mock.timers.tick(DAY_MS);

  const beforeFirst = fullState(faultyConfig);
  failPattern = /^UPDATE snapshot_captures/;
  assert.throws(() => abandonManualSnapshot(faultyConfig, faultReq), /injected fault/);
  assert.deepEqual(fullState(faultyConfig), beforeFirst, 'rollback on UPDATE snapshot_captures');

  failPattern = null;
  assert.equal(abandonManualSnapshot(faultyConfig, faultReq).status, 'abandoning');

  const beforeFinal = fullState(faultyConfig);
  for (const pattern of [/^DELETE FROM snapshot_captures/, /^DELETE FROM meta/]) {
    failPattern = pattern;
    assert.throws(() => abandonManualSnapshot(faultyConfig, faultReq), /injected fault/);
    assert.deepEqual(fullState(faultyConfig), beforeFinal, `rollback on ${pattern}`);
  }
  failPattern = null;
  assert.equal(abandonManualSnapshot(faultyConfig, faultReq).status, 'abandoned');
});
