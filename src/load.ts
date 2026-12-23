// SPDX-License-Identifier: Apache-2.0
// An export load in calls that each fit a Worker's CPU limit per request. The device parses the export (src/export.ts)
// and sends its rows in chunks. The server rates each chunk as it arrives and keeps the rows apart until all are in.
// Then finish copies them over the stored rows in steps, while every tool that reads those rows waits
// (refuseWhileSaving in src/state.ts). archive_load makes the same calls in one process (loadParsed).
//
// | Call | Does | Work per call |
// | --- | --- | --- |
// | loadBegin | Opens a load: keeps the rules, the mission words and the time it rates with, and empties the staging tables | A few queries |
// | loadRows | Rates one chunk of people against those and the earlier marks, or keeps one chunk of threads; a repeat replaces it | Half of rowsPerCall rows |
// | loadFinish | Checks every row arrived, then copies the staged rows over the stored ones; call it until it says done | rowsPerCall rows |
// | loadStatus | Which load is open and how far it got, so an app that restarts can go on | A few queries |
import { LinkError, type Config } from './core.ts';
import { hasWord, normUrl, type ConnectionsSchema, type Parsed, type Person, type Thread } from './export.ts';
import { missionTerms } from './grow.ts';
import { inboxSql, markInboxLoaded } from './inbox.ts';
import { loadKeep, loadRules, rate, type Keep, type Row, type Rules } from './rater.ts';
import { columns, COLUMNS, connectionsByUrl, connectionsSql, markConnectionsLoaded, type Connection, type Derive } from './store.ts';
import { BATCH, filesOf, metaOf, SAVING, setMeta, StateCorruptError, storeWhere, type Sql } from './state.ts';
import {
  SNAPSHOT_CHUNK_MAX, SNAPSHOT_ROWS_MAX, snapshotBeginIn, snapshotCaptureOf, snapshotDropIn, snapshotFinishIn, snapshotFree, snapshotObservation, snapshotRowsIn, type SnapshotSummary,
} from './snapshots.ts';

type Env = Record<string, string | undefined>;
type Has = { company: boolean; position: boolean };
type OwnerProfile = { headline?: string; summary?: string; industry?: string };
type Capture = { capturedAt: string; complete: boolean };
type Skipped = { skipped: 'profile-url' | 'name' | 'name-conflict'; row: number };

/** An open load, as the meta key OPEN keeps it: what it expects and what it rates with. */
interface Open {
  load: string;
  people: number;
  threads: number;
  has: Has;
  /** The stored rows held a company or a position for someone, so a blank one of them saved was a real blank. */
  priorHasJobs: boolean;
  now: string;
  rules: Rules;
  terms: string[];
  /** The newest event when the load opened: a mark after it changed a row the load already rated. */
  events: number;
  ownerProfile?: OwnerProfile;
  shareDates?: string[];
  snapshot?: Capture;
}

/**
 * Where a save got to, as the meta key SAVING keeps it. The phases, in order: copy the staged connections over the
 * stored ones by id, delete stored connections past the new count, delete the stored threads, copy the staged threads.
 * `phases` holds each one's size; `at` is how many of the current phase's rows are done.
 */
interface Saving {
  load: string;
  phases: number[];
  phase: number;
  at: number;
  done: number;
  total: number;
  snapshot?: { load: string } | Skipped;
}

export type Saved = { done: false; load: string; saved: number; of: number };
export type Finished = {
  done: true; load: string; connections: number; by_tier: Record<string, number>; by_reason: Record<string, number>; inbox_waiting: number; snapshot?: SnapshotSummary | Skipped;
};

export { listSnapshots, snapshotDiff, snapshotStatus } from './snapshots.ts';

export const LOAD_CAPABILITIES: Readonly<{ snapshotCapture: true; snapshotHistory: true }> = Object.freeze({ snapshotCapture: true, snapshotHistory: true });

const OPEN = 'load_open';
// The staging tables: the connections and inbox columns (src/state.ts), with no index but the key, so a chunk is cheap to add.
const STAGE_PEOPLE = `CREATE TABLE load_connections (
  id INTEGER PRIMARY KEY, url TEXT NOT NULL, tier TEXT NOT NULL, reason TEXT NOT NULL, state TEXT, position TEXT NOT NULL,
  company TEXT NOT NULL, level TEXT NOT NULL, matched INTEGER NOT NULL, base INTEGER NOT NULL, msgs INTEGER NOT NULL,
  connected TEXT NOT NULL, sort TEXT NOT NULL, data TEXT NOT NULL)`;
const STAGE_THREADS = 'CREATE TABLE load_inbox (seq INTEGER PRIMARY KEY, id TEXT NOT NULL, last TEXT NOT NULL, data TEXT NOT NULL)';
const STAGE_SNAPSHOT = ['CREATE TABLE load_snapshot (pos INTEGER PRIMARY KEY, url TEXT, name TEXT, bad TEXT)', 'CREATE INDEX load_snapshot_url ON load_snapshot (url, name)'];
const SNAPSHOT_SKIP = `SELECT pos, COALESCE(bad, 'name-conflict') AS bad FROM load_snapshot AS a WHERE pos >= ? AND pos < ? AND (bad IS NOT NULL
  OR EXISTS (SELECT 1 FROM load_snapshot AS b WHERE b.url = a.url AND b.name > a.name)
  OR EXISTS (SELECT 1 FROM load_snapshot AS b WHERE b.url = a.url AND b.name < a.name)) ORDER BY pos LIMIT 1`;
/**
 * Rows go in as bound values, several a statement. A Durable Object binds at most 100 values a statement
 * (developers.cloudflare.com/durable-objects/platform/limits, read 2026-12-07). Pulling 14 columns out of each row's
 * JSON in SQL re-reads the row 14 times: 3.84 ms for 250 rows, against 1.02 ms bound (measured on a Mac, 2026-12-07).
 */
const MAX_BOUND = 100;
const PEOPLE = COLUMNS.split(', ');

/**
 * Rating and staging a person costs about twice what reworking a stored row costs. Per 250: 2.04 ms against 1.17 ms on
 * a Mac, and 5.5 to 5.9 ms against 3.0 to 3.3 ms on Linux CI (tests/solo/cpu-budget.test.ts, #221, 2026-12-07). So a
 * chunk takes half of rowsPerCall rows. Threads cost less, and one size keeps the app simple.
 */
const PERSON_COST = 2;
const chunkRows = (config: Config) => (config.rowsPerCall === undefined ? undefined : Math.max(1, Math.floor(config.rowsPerCall / PERSON_COST)));

/** One step of each save phase: `at` rows of the phase are done, and it does `n` more. */
const STEPS: ((sql: Sql, open: Open, at: number, n: number) => void)[] = [
  (sql, _open, at, n) => sql.run(`INSERT OR REPLACE INTO connections (${COLUMNS}) SELECT ${COLUMNS} FROM load_connections WHERE id > ? ORDER BY id LIMIT ?`, at, n),
  (sql, open, _at, n) => sql.run('DELETE FROM connections WHERE id IN (SELECT id FROM connections WHERE id > ? ORDER BY id LIMIT ?)', open.people, n),
  (sql, _open, _at, n) => sql.run('DELETE FROM inbox WHERE seq IN (SELECT seq FROM inbox ORDER BY seq LIMIT ?)', n),
  // The first thread of an id wins, as a load always kept it: lower seqs go in first.
  (sql, _open, at, n) => sql.run('INSERT OR IGNORE INTO inbox (seq, id, last, data) SELECT seq, id, last, data FROM load_inbox WHERE seq > ? ORDER BY seq LIMIT ?', at, n),
];

/** What String.prototype.trim removes, for SQL's trim, so a blank job means the same in both. */
const WHITESPACE = ' \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

const isText = (v: unknown): v is string => typeof v === 'string';
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const short = (text: unknown) => String(text).slice(0, 80);
const count = (sql: Sql, query: string, ...params: number[]) => sql.all<{ n: number }>(query, ...params)[0].n;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDay(v: unknown): v is string {
  if (!isText(v) || !ISO_DAY.test(v)) return false;
  const ms = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === v;
}

function ownerProfileOf(v: unknown): OwnerProfile | undefined {
  if (v === undefined) return undefined;
  if (!isObject(v)) throw new LinkError('ownerProfile must be an object with string headline, summary or industry fields.');
  const out: OwnerProfile = {};
  for (const key of ['headline', 'summary', 'industry'] as const) {
    const value = v[key];
    if (value === undefined) continue;
    if (!isText(value)) throw new LinkError(`ownerProfile.${key} must be a string.`);
    out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function shareDatesOf(v: unknown): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every(isIsoDay)) {
    throw new LinkError('shareDates must be an array of YYYY-MM-DD strings.');
  }
  return [...v];
}

function connectionsSchemaOf(v: unknown): ConnectionsSchema | undefined {
  if (v === undefined) return undefined;
  if (v === 'recognized') return 'recognized';
  throw new LinkError('Connections.csv does not have a recognized, well-formed First Name, Last Name, and URL schema. Nothing changed.');
}

/** A person as parseExport writes one, with only its own fields; undefined when it is not one. */
function personOf(v: unknown): Person | undefined {
  if (!isObject(v)) return undefined;
  const { first, last, url, email, company, position, connected, sent, received, started, opened, endorsed, invited } = v;
  if (![first, last, url, email, company, position, connected].every(isText) || !isCount(sent) || !isCount(received)) return undefined;
  // Marks are found by URL, so a URL the parser would have changed would lose this person's marks.
  if (normUrl(url as string) !== url) return undefined;
  if (![started, endorsed, invited].every((b) => typeof b === 'boolean') || !Array.isArray(opened) || !opened.every(isText)) return undefined;
  return { first, last, url, email, company, position, connected, sent, received, started, opened, endorsed, invited } as Person;
}

/** A thread as parseExport writes one, with only its own fields; undefined when it is not one. */
function threadOf(v: unknown): Thread | undefined {
  if (!isObject(v) || ![v.id, v.title, v.last].every(isText) || !Array.isArray(v.with) || !v.with.every(isText) || !Array.isArray(v.messages)) return undefined;
  const messages = v.messages.map((m: unknown) => (isObject(m) && [m.from, m.date, m.text].every(isText) ? { from: m.from, date: m.date, text: m.text } : undefined));
  if (messages.includes(undefined)) return undefined;
  return { id: v.id, title: v.title, with: v.with, last: v.last, messages } as Thread;
}

const UNREADABLE = 'is not what Linken wrote';
const RESTORE = 'Restore linken.db from a backup, or delete it and load the export again.';

/** The object a meta value holds, or undefined when it holds none. */
function recordOf(raw: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The open load, or undefined. An unreadable one can be replaced by a new load, unless its save has started. */
function openOf(config: Config, sql: Sql): Open | undefined {
  const raw = metaOf(sql, OPEN);
  if (raw === undefined) return undefined;
  const open = recordOf(raw);
  if (open === undefined) {
    const fix = metaOf(sql, SAVING) === undefined ? 'Start a new load: it replaces this one.' : RESTORE;
    throw new StateCorruptError(`The open export load in ${storeWhere(config)}`, fix, UNREADABLE);
  }
  return open as unknown as Open;
}

/** The open load if it is `load`; otherwise a LinkError that says so. */
function openFor(config: Config, sql: Sql, load: unknown): Open {
  const open = openOf(config, sql);
  if (open === undefined || open.load !== load) throw new LinkError(`Export load ${short(load)} is not open: a newer load replaced it, or it finished. Start a new load.`);
  return open;
}

const SKIPS: unknown[] = ['profile-url', 'name', 'name-conflict'];
const isCaptureState = (v: unknown) => v === undefined || (isObject(v) && (Object.keys(v).join() === 'load'
  ? isText(v.load) && v.load.isWellFormed()
  : Object.keys(v).sort().join() === 'row,skipped' && SKIPS.includes(v.skipped) && isCount(v.row)));

/** Where the save of the open load got to, or undefined before finish starts it. */
function savingOf(config: Config, sql: Sql): Saving | undefined {
  const raw = metaOf(sql, SAVING);
  if (raw === undefined) return undefined;
  const saving = recordOf(raw);
  if (saving === undefined || !isCaptureState(saving.snapshot)) throw new StateCorruptError(`The export load being saved in ${storeWhere(config)}`, RESTORE, UNREADABLE);
  return saving as unknown as Saving;
}

/** Everything the rating of one chunk reads besides its own rows. */
interface Context {
  rules: Rules;
  keep: Keep;
  prior: Map<string, Connection>;
  now: Date;
  has: Has;
  priorHasJobs: boolean;
}

const contextOf = (config: Config, open: Open, urls: string[]): Context => ({
  rules: open.rules, keep: loadKeep(open.rules, filesOf(config)), prior: connectionsByUrl(config, urls), now: new Date(open.now), has: open.has, priorHasJobs: open.priorHasJobs,
});

const deriveOf = (open: Open): Derive => ({ rules: open.rules, terms: open.terms });

/** The job fields for a person: a field the export does not carry keeps what an earlier load saved; a blank nobody ever saw is not "empty". */
function jobOf(p: Person, was: Connection | undefined, x: Context) {
  const saved = x.priorHasJobs && was !== undefined && !was.jobUnknown ? was : undefined;
  const job = (key: 'company' | 'position') => (x.has[key] ? p[key] : (saved?.[key] ?? ''));
  return { company: job('company'), position: job('position'), jobKnown: (x.has.company && x.has.position) || saved !== undefined };
}

/** A row with the owner's `mark`, its fields in the order a load writes them, rated, with the state and note of `was`. */
function rated(r: Omit<Row, 'mark'>, was: Connection | undefined, x: Context): Connection {
  const row: Row = {
    first: r.first, last: r.last, url: r.url, email: r.email, company: r.company, position: r.position, connected: r.connected,
    sent: r.sent, received: r.received, started: r.started, pitchFirst: r.pitchFirst, endorsed: r.endorsed, invited: r.invited,
    keep: r.keep, mark: was?.mark, ...(r.jobUnknown ? { jobUnknown: true } : {}),
  };
  return { ...row, state: was?.state, note: was?.note, ...rate(row, x.rules, x.now) };
}

/** One person as a stored connection: the export's fields, the owner's earlier mark, state and note by URL, and its rating. */
function connectionOf(p: Person, x: Context): Connection {
  const was = x.prior.get(p.url);
  const { company, position, jobKnown } = jobOf(p, was, x);
  const full = `${p.first} ${p.last}`.trim().toLowerCase();
  return rated({
    first: p.first, last: p.last, url: p.url, email: p.email, company, position, connected: p.connected,
    sent: p.sent, received: p.received, started: p.started, pitchFirst: p.opened.some((text) => hasWord(text, x.rules.pitch)),
    endorsed: p.endorsed, invited: p.invited,
    keep: x.keep.urls.has(p.url) || (p.email !== '' && x.keep.emails.has(p.email)) || x.keep.names.has(full),
    jobUnknown: !jobKnown,
  }, was, x);
}

/** Inserts `rows` into `table`, replacing rows with the same key: each row is its values in `names` order. */
function putRows(sql: Sql, table: string, names: string[], rows: (string | number | null)[][]): void {
  const per = Math.floor(MAX_BOUND / names.length);
  const marks = `(${names.map(() => '?').join(', ')})`;
  for (let i = 0; i < rows.length; i += per) {
    const part = rows.slice(i, i + per);
    sql.run(`INSERT OR REPLACE INTO ${table} (${names.join(', ')}) VALUES ${part.map(() => marks).join(', ')}`, ...part.flat());
  }
}

/** Stages connections under `ids`, replacing what those ids held, with their level and match columns from `derive`. */
function stageConnections(sql: Sql, ids: number[], rows: Connection[], derive: Derive): void {
  putRows(sql, 'load_connections', PEOPLE, rows.map((c, i) => {
    const k: Record<string, unknown> = { ...columns(c, derive), id: ids[i] };
    return PEOPLE.map((name) => (name === 'data' ? JSON.stringify(k.data) : ((k[name] ?? null) as string | number | null)));
  }));
}

/**
 * Opens a load of an export with `people` connections and `threads` waiting threads, `has` saying which job fields it
 * carries (parseExport gives all three). An open load that is not saving yet is dropped. Returns the load's id and
 * the most rows one chunk takes, or null for no limit.
 */
export function loadBegin(
  config: Config,
  env: Env,
  input: { people: number; threads: number; has: Has; ownerProfile?: OwnerProfile; shareDates?: string[]; snapshot?: Capture; connectionsSchema?: ConnectionsSchema },
): { load: string; rows_per_call: number | null } {
  const { people, threads, has } = input ?? {};
  if (!isCount(people) || !isCount(threads) || !isObject(has) || typeof has.company !== 'boolean' || typeof has.position !== 'boolean') {
    throw new LinkError('A load starts with how many people and threads the export holds, and which job fields it carries.');
  }
  const ownerProfile = ownerProfileOf(input.ownerProfile);
  const shareDates = shareDatesOf(input.shareDates);
  const snapshot = snapshotCaptureOf(input.snapshot);
  connectionsSchemaOf(input.connectionsSchema);
  if (snapshot && people > SNAPSHOT_ROWS_MAX) throw new LinkError(`A snapshot holds at most 100,000 rows; this export has ${people} people. Load it without a snapshot.`);
  const sql = connectionsSql(config);
  inboxSql(config);
  const saving = savingOf(config, sql);
  if (saving) throw new LinkError(`Linken is still saving export load ${saving.load}: ${saving.done} of ${saving.total} rows. Finish that load first.`);
  if (snapshot) snapshotFree(config, sql, 'connections', snapshot.capturedAt);
  const rules = loadRules(env, filesOf(config));
  const open: Open = {
    load: crypto.randomUUID(), people, threads, has: { company: has.company, position: has.position },
    priorHasJobs: sql.all("SELECT 1 FROM connections WHERE url != '' AND trim(company || position, ?) != '' LIMIT 1", WHITESPACE).length > 0,
    now: new Date().toISOString(), rules, terms: [...missionTerms(filesOf(config), rules)],
    events: count(sql, 'SELECT COALESCE(MAX(seq), 0) AS n FROM events'),
    ...(ownerProfile !== undefined ? { ownerProfile } : {}),
    ...(shareDates !== undefined ? { shareDates } : {}),
    ...(snapshot !== undefined ? { snapshot } : {}),
  };
  sql.transaction(() => {
    const stage = [STAGE_PEOPLE, STAGE_THREADS, ...(snapshot ? STAGE_SNAPSHOT : [])];
    for (const statement of ['DROP TABLE IF EXISTS load_connections', 'DROP TABLE IF EXISTS load_inbox', 'DROP TABLE IF EXISTS load_snapshot', ...stage]) sql.run(statement);
    setMeta(sql, OPEN, JSON.stringify(open));
  });
  return { load: open.load, rows_per_call: chunkRows(config) ?? null };
}

/**
 * Takes rows `at` onward of the export's people or threads, as parseExport gives them. People are rated now, against
 * the load's rules and the stored marks. Sending a chunk again replaces it, so a retry is safe, and chunks may come in
 * any order. Returns what it stored.
 */
export function loadRows(config: Config, input: { load: string; kind: 'people' | 'threads'; at: number; rows: unknown[] }) {
  const { load, kind, at, rows } = input ?? {};
  const sql = connectionsSql(config);
  const open = openFor(config, sql, load);
  if (savingOf(config, sql)) throw new LinkError(`Export load ${open.load} is being saved: all its rows are in.`);
  const size = kind === 'people' ? open.people : kind === 'threads' ? open.threads : undefined;
  if (size === undefined) throw new LinkError('A chunk holds people or threads.');
  if (!isCount(at) || !Array.isArray(rows) || at + rows.length > size) throw new LinkError(`A chunk of ${kind} starts at row 0 or later and ends by row ${size}.`);
  const most = chunkRows(config);
  if (most !== undefined && rows.length > most) throw new LinkError(`A chunk holds at most ${most} rows here.`);
  if (kind === 'people') {
    const people = rows.map(personOf);
    const bad = people.indexOf(undefined);
    if (bad >= 0) throw new LinkError(`Row ${at + bad} is not a person as Linken's export parser writes one.`);
    const x = contextOf(config, open, people.map((p) => p!.url));
    const staged = (people as Person[]).map((p) => connectionOf(p, x));
    const seen = open.snapshot && (people as Person[]).map((p, i) => {
      const o = snapshotObservation(p.url, `${p.first} ${p.last}`);
      return typeof o === 'string' ? [at + i, null, null, o] : [at + i, o.url, o.name, null];
    });
    sql.transaction(() => {
      stageConnections(sql, staged.map((_, i) => at + i + 1), staged, deriveOf(open));
      if (seen) putRows(sql, 'load_snapshot', ['pos', 'url', 'name', 'bad'], seen);
    });
  } else {
    const threads = rows.map(threadOf);
    const bad = threads.indexOf(undefined);
    if (bad >= 0) throw new LinkError(`Row ${at + bad} is not a thread as Linken's export parser writes one.`);
    const put = (threads as Thread[]).map((t, i) => [at + i + 1, t.id, t.last, JSON.stringify(t)]);
    sql.transaction(() => putRows(sql, 'load_inbox', ['seq', 'id', 'last', 'data'], put));
  }
  return { load: open.load, kind, at, stored: rows.length };
}

/** The first row of `table` that has not arrived, counting from 0. */
const firstMissing = (sql: Sql, table: string, key: string) =>
  count(sql, `SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM ${table} WHERE ${key} = 1) THEN 0
    ELSE (SELECT MIN(a.${key}) FROM ${table} AS a WHERE NOT EXISTS (SELECT 1 FROM ${table} AS b WHERE b.${key} = a.${key} + 1)) END AS n`);

/**
 * Re-rates the staged connections whose stored row a mark changed after the load opened, so the save keeps that mark.
 * A mark changes only the mark, state, note and rating, so the staged row gives the rest. Runs once every row is in,
 * as the save starts; from then on no tool can mark.
 */
function keepNewMarks(config: Config, sql: Sql, open: Open): void {
  const urls = sql.all<{ url: string }>("SELECT DISTINCT url FROM events WHERE seq > ? AND url != '' AND action != 'warning'", open.events).map((r) => r.url);
  if (urls.length === 0) return;
  const staged = sql.all<{ id: number; data: string }>('SELECT id, data FROM load_connections WHERE url IN (SELECT value FROM json_each(?)) ORDER BY id', JSON.stringify(urls));
  const rows = staged.map((r) => JSON.parse(r.data) as Connection);
  const x = contextOf(config, open, rows.map((c) => c.url));
  stageConnections(sql, staged.map((r) => r.id), rows.map((c) => rated(c, x.prior.get(c.url), x)), deriveOf(open));
}

/** Checks that every row arrived, keeps marks made since the load opened, and starts the save: from here tools wait. */
function startSaving(config: Config, sql: Sql, open: Open): Saving {
  const [people, threads] = [count(sql, 'SELECT COUNT(*) AS n FROM load_connections'), count(sql, 'SELECT COUNT(*) AS n FROM load_inbox')];
  if (people !== open.people || threads !== open.threads) {
    const missing = [
      ...(people !== open.people ? [`people from row ${firstMissing(sql, 'load_connections', 'id')}`] : []),
      ...(threads !== open.threads ? [`threads from row ${firstMissing(sql, 'load_inbox', 'seq')}`] : []),
    ];
    throw new LinkError(`Export load ${open.load} has ${people} of ${open.people} people and ${threads} of ${open.threads} threads. Send the ${missing.join(' and the ')}, then finish again. Nothing changed.`);
  }
  const phases = [open.people, count(sql, 'SELECT COUNT(*) AS n FROM connections WHERE id > ?', open.people), count(sql, 'SELECT COUNT(*) AS n FROM inbox'), open.threads];
  if (open.snapshot) phases.push(open.people, open.people);
  return sql.transaction(() => {
    const capture = open.snapshot && snapshotBeginIn(config, sql, {
      importId: open.load, kind: 'connections', capturedAt: open.snapshot.capturedAt,
      provenance: { source: 'connections-export', complete: open.snapshot.complete }, expectedRows: open.people,
    });
    const saving: Saving = { load: open.load, phases, phase: 0, at: 0, done: 0, total: phases.reduce((a, b) => a + b, 0), ...(capture ? { snapshot: { load: capture.load } } : {}) };
    keepNewMarks(config, sql, open);
    setMeta(sql, SAVING, JSON.stringify(saving));
    return saving;
  });
}

/** How many stored connections share each value of `column`, in order of each value's first row. */
const countsBy = (sql: Sql, column: 'tier' | 'reason') =>
  Object.fromEntries(sql.all<{ k: string; n: number }>(`SELECT ${column} AS k, COUNT(*) AS n FROM connections GROUP BY ${column} ORDER BY MIN(id)`).map((r) => [r.k, r.n]));

function snapshotStep(config: Config, sql: Sql, open: Open, was: Saving, n: number): Saving {
  const next = { ...was, at: was.at + n, done: was.done + n };
  const capture = was.snapshot;
  if (capture === undefined || !('load' in capture)) throw new StateCorruptError(`The export load being saved in ${storeWhere(config)}`, RESTORE, UNREADABLE);
  if (was.phase === STEPS.length) {
    const bad = sql.all<{ pos: number; bad: Skipped['skipped'] }>(SNAPSHOT_SKIP, was.at, was.at + n)[0];
    if (bad === undefined) return next;
    snapshotDropIn(config, sql, { importId: open.load, load: capture.load });
    const [check, copy] = was.phases.slice(STEPS.length);
    return { ...was, phases: [...was.phases.slice(0, -1), 0], at: check, done: was.done + check - was.at, total: was.total - copy, snapshot: { skipped: bad.bad, row: bad.pos } };
  }
  const rows = sql.all<{ url: string | null; name: string | null }>('SELECT url, name FROM load_snapshot WHERE pos >= ? AND pos < ? ORDER BY pos', was.at, was.at + n);
  if (rows.length !== n || rows.some((r) => r.url === null)) throw new StateCorruptError(`The export load being saved in ${storeWhere(config)}`, RESTORE, UNREADABLE);
  const observations = rows.map((r) => (r.name === null ? { url: r.url as string } : { url: r.url as string, name: r.name }));
  snapshotRowsIn(config, sql, { importId: open.load, load: capture.load, at: was.at, observations });
  return next;
}

/**
 * Saves the open load `load` once all its rows are in: at most rowsPerCall rows of work a call, each step its own
 * transaction. Until it says done, call it again; meanwhile the tools that read connections or the inbox wait. The
 * call that finishes records what the derived columns came from, drops the staging tables and returns the counts.
 */
export function loadFinish(config: Config, input: { load: string }): Saved | Finished {
  const sql = connectionsSql(config);
  inboxSql(config);
  const open = openFor(config, sql, input?.load);
  let saving = savingOf(config, sql) ?? startSaving(config, sql, open);
  let budget = config.rowsPerCall ?? Infinity;
  for (;;) {
    while (saving.phase < saving.phases.length && saving.at >= saving.phases[saving.phase]) saving = { ...saving, phase: saving.phase + 1, at: 0 };
    if (saving.phase >= saving.phases.length || budget <= 0) break;
    const n = Math.min(saving.phases[saving.phase] - saving.at, budget, saving.phase < STEPS.length ? BATCH : SNAPSHOT_CHUNK_MAX);
    const was = saving;
    saving = sql.transaction(() => {
      const next = was.phase < STEPS.length ? (STEPS[was.phase](sql, open, was.at, n), { ...was, at: was.at + n, done: was.done + n }) : snapshotStep(config, sql, open, was, n);
      setMeta(sql, SAVING, JSON.stringify(next));
      return next;
    });
    budget -= n;
  }
  if (saving.phase < saving.phases.length) return { done: false, load: open.load, saved: saving.done, of: saving.total };
  const capture = saving.snapshot;
  const snapshot = sql.transaction(() => {
    const ready = capture && 'load' in capture ? snapshotFinishIn(config, sql, { importId: open.load, load: capture.load }) : capture;
    markConnectionsLoaded(sql, deriveOf(open));
    markInboxLoaded(sql);
    if (open.ownerProfile !== undefined) {
      sql.run('INSERT INTO docs (name, body) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET body = excluded.body', 'export-profile', JSON.stringify(open.ownerProfile));
    }
    if (open.shareDates !== undefined) {
      sql.run('INSERT INTO docs (name, body) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET body = excluded.body', 'export-baseline', JSON.stringify({ shareDates: open.shareDates }));
    }
    sql.run('DROP TABLE load_connections');
    sql.run('DROP TABLE load_inbox');
    sql.run('DROP TABLE IF EXISTS load_snapshot');
    setMeta(sql, OPEN, undefined);
    setMeta(sql, SAVING, undefined);
    return ready;
  });
  // Twin thread ids keep only the first, so the inbox may hold fewer threads than came.
  const waiting = count(sql, 'SELECT COUNT(*) AS n FROM inbox');
  return {
    done: true, load: open.load, connections: open.people, by_tier: countsBy(sql, 'tier'), by_reason: countsBy(sql, 'reason'), inbox_waiting: waiting,
    ...(snapshot ? { snapshot } : {}),
  };
}

/** Which load is open, how many of its rows are in, and how far its save got. */
export function loadStatus(config: Config) {
  const sql = connectionsSql(config);
  const open = openOf(config, sql);
  if (open === undefined) return { open: false as const };
  const saving = savingOf(config, sql);
  return {
    open: true as const, load: open.load, people: open.people, threads: open.threads,
    staged: { people: count(sql, 'SELECT COUNT(*) AS n FROM load_connections'), threads: count(sql, 'SELECT COUNT(*) AS n FROM load_inbox') },
    saving: saving ? { saved: saving.done, of: saving.total } : null,
    ...(open.snapshot ? { snapshot: open.snapshot } : {}),
  };
}

/**
 * Loads a parsed export through the calls the app makes, all in this process: archive_load under Node. A load that
 * an earlier run left saving finishes first, since its rows are all in. One that never started saving is replaced,
 * even when it is unreadable.
 */
export function loadParsed(config: Config, env: Env, parsed: Parsed, options?: { snapshot?: Capture }): Finished {
  connectionsSchemaOf(parsed.connectionsSchema);
  const snapshot = snapshotCaptureOf(options?.snapshot);
  const sql = connectionsSql(config);
  const left = savingOf(config, sql) && openOf(config, sql);
  if (left) while (!loadFinish(config, { load: left.load }).done);
  const { load } = loadBegin(config, env, {
    people: parsed.people.length,
    threads: parsed.threads.length,
    has: parsed.has,
    ownerProfile: parsed.ownerProfile,
    shareDates: parsed.shareDates,
    ...(parsed.connectionsSchema !== undefined ? { connectionsSchema: parsed.connectionsSchema } : {}),
    ...(snapshot ? { snapshot } : {}),
  });
  const size = chunkRows(config) ?? BATCH;
  for (let at = 0; at < parsed.people.length; at += size) loadRows(config, { load, kind: 'people', at, rows: parsed.people.slice(at, at + size) });
  for (let at = 0; at < parsed.threads.length; at += size) loadRows(config, { load, kind: 'threads', at, rows: parsed.threads.slice(at, at + size) });
  for (;;) {
    const saved = loadFinish(config, { load });
    if (saved.done) return saved;
  }
}
