// SPDX-License-Identifier: Apache-2.0
import { LinkError } from './errors.ts';
import { metaOf, RECORD_FIX, SAVING, setMeta, stateOf, StateCorruptError, storeWhere, type Sql, type StateConfig } from './state.ts';

export type SnapshotKind = 'connections' | 'followers';
export type SnapshotSource = 'connections-export' | 'manual-paste';

export interface SnapshotProvenance {
  source: SnapshotSource;
  complete: boolean;
}

export interface SnapshotSummary {
  load: string;
  kind: SnapshotKind;
  capturedAt: string;
  provenance: SnapshotProvenance;
  expectedRows: number;
  received: number;
  observed: number;
  status: 'open' | 'ready' | 'abandoning';
}

export interface SnapshotChange {
  type: 'appeared' | 'not-observed' | 'observation-changed';
  url: string;
  before: { name: string | null } | null;
  after: { name: string | null } | null;
}

export interface SnapshotDiff {
  current: SnapshotSummary;
  previous: SnapshotSummary | null;
  baseline: boolean;
  absencesReported: boolean;
  changes: SnapshotChange[];
  scanned: number;
  nextCursor: string | null;
}

export type SnapshotRecoveryAge = 'fresh' | 'stale' | 'unknown';

export interface SnapshotRecoveryMetadata {
  generation: number;
  revision: number;
  lastActualProgressHostTime: string;
  receivedAtRevision: number;
}

export interface SnapshotRecoveryInput {
  kind: SnapshotKind;
  limit?: number;
  cursor?: string;
}

export interface SnapshotRecoveryCapture {
  load: string;
  source: SnapshotSource;
  phase: 'open';
  counts: { expectedRows: number; received: number; observed: number };
  age: SnapshotRecoveryAge;
  recovery: SnapshotRecoveryMetadata | null;
}

export interface SnapshotRecoveryInspection {
  kind: SnapshotKind;
  captures: SnapshotRecoveryCapture[];
  nextCursor: string | null;
  exportMarkers: { loadOpen: boolean; loadSaving: boolean };
}

export interface AbandonManualSnapshotInput {
  importId: string;
  load: string;
  generation: number;
  revision: number;
  received: number;
  limit?: number;
}

export interface AbandonManualSnapshotResult {
  load: string;
  kind: SnapshotKind;
  status: 'abandoning' | 'abandoned';
  done: boolean;
  deletedRows: number;
  hasMoreRows: boolean;
}

export const SNAPSHOT_CHUNK_MAX = 250;
export const SNAPSHOT_ABANDON_ROWS_MAX = 250;
export const SNAPSHOT_ROWS_MAX = 100_000;
const URL_MAX = 256;
const NAME_MAX = 200;
const RAW_NAME_MAX = 800;
const LOAD_MAX = 64;
const PAGE_MAX = 100;
const MAX_BOUND = 100;
const DIFF_KEYS = 250;
const CURSOR_MAX = 4096;
const PASTE_MAX = 131_072;
const RECOVERY_STALE_MS = 24 * 60 * 60 * 1000;
const LOAD_OPEN = 'load_open';
const RECOVERY_KEY = 'snapshot_recovery_';
const RECOVERY_GENERATION = 'snapshot_recovery_generation';
const RECOVERY_VALUE_MAX = 128;
const BAD_CURSOR = 'That snapshot comparison cursor is not one Linken gave for this comparison. Start again without a cursor.';
const keysQuery = (after: boolean) => `WITH RECURSIVE keys(url) AS (
  SELECT (SELECT url FROM snapshot_rows WHERE capture = ?${after ? ' AND url > ?' : ''} ORDER BY url LIMIT 1)
  UNION ALL SELECT (SELECT url FROM snapshot_rows WHERE capture = ? AND url > keys.url ORDER BY url LIMIT 1) FROM keys WHERE url IS NOT NULL LIMIT ?)
SELECT url, (SELECT name FROM snapshot_rows WHERE capture = ? AND url = keys.url ORDER BY name DESC LIMIT 1) AS name FROM keys WHERE url IS NOT NULL`;
const PROFILE_PATH = /^\/in\/([^/\s]+)$/i;
const PROFILE_HOSTS = ['linkedin.com', 'www.linkedin.com'];
const PROFILE_ORIGIN = 'https://www.linkedin.com';
const SOURCES: Record<SnapshotKind, SnapshotSource[]> = { connections: ['connections-export', 'manual-paste'], followers: ['manual-paste'] };

const COLUMNS = 'seq, id, import_id, kind, captured_at, source, complete, expected, received, observed, status';

interface Row {
  seq: number;
  id: string;
  import_id: string;
  kind: string;
  captured_at: string;
  source: string;
  complete: number;
  expected: number;
  received: number;
  observed: number;
  status: string;
}

type Observation = { url: string; name: string | null };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isKind = (v: unknown): v is SnapshotKind => v === 'connections' || v === 'followers';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isImportId = (v: unknown): v is string => typeof v === 'string' && UUID_V4.test(v);
function importIdOf(v: unknown): string {
  if (!isImportId(v)) throw new LinkError('A snapshot importId is a lowercase UUID v4 that the caller keeps for this import and its retries.');
  return v;
}
const idOf = (kind: SnapshotKind, capturedAt: string) => `${kind}@${capturedAt}`;

const corrupt = (config: StateConfig, id: unknown) =>
  new StateCorruptError(`${isLoadId(id) ? `The snapshot "${id}"` : 'A snapshot'} record in ${storeWhere(config)}`, RECORD_FIX, 'does not hold what Linken wrote');
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?Z$/;

function timeOf(value: unknown): string {
  const bad = new LinkError('A snapshot capturedAt is YYYY-MM-DD or a UTC timestamp such as 2026-01-01T00:00:00Z.');
  if (typeof value !== 'string') throw bad;
  const day = ISO_DAY.test(value);
  const match = day ? null : ISO_TIME.exec(value);
  if (!day && (match === null || Number(match[1]) > 23 || Number(match[2]) > 59 || Number(match[3]) > 59)) throw bad;
  const ms = Date.parse(day ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value.slice(0, 10)) throw bad;
  return new Date(ms).toISOString();
}

const isCanonicalTime = (value: unknown) => {
  try {
    return timeOf(value) === value;
  } catch {
    return false;
  }
};

const recoveryKey = (load: string) => `${RECOVERY_KEY}${load}`;
const recoveryValueOf = (sql: Sql, key: string) =>
  sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ? AND length(value) <= ?', key, RECOVERY_VALUE_MAX)[0]?.value;
const packRecovery = ({ generation, revision, lastActualProgressHostTime, receivedAtRevision }: SnapshotRecoveryMetadata) =>
  JSON.stringify({ v: 1, g: generation, r: revision, t: lastActualProgressHostTime, n: receivedAtRevision });

function storedRecoveryOf(raw: string | undefined): SnapshotRecoveryMetadata | null {
  if (raw === undefined) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isObject(value) || Object.keys(value).sort().join() !== 'g,n,r,t,v') return null;
    const { g, r, t, n } = value;
    if (value.v !== 1 || typeof g !== 'number' || !Number.isSafeInteger(g) || g < 1 || !isCount(r) || r > SNAPSHOT_ROWS_MAX || typeof t !== 'string' || !isCanonicalTime(t) || !isCount(n) || n > SNAPSHOT_ROWS_MAX) return null;
    return { generation: g, revision: r, lastActualProgressHostTime: t, receivedAtRevision: n };
  } catch {
    return null;
  }
}

function beginRecovery(config: StateConfig, sql: Sql, load: string): void {
  const bad = () => new StateCorruptError(`The snapshot recovery generation record in ${storeWhere(config)}`, RECORD_FIX, 'does not hold what Linken wrote');
  const raw = metaOf(sql, RECOVERY_GENERATION);
  const before = raw === undefined ? 0 : Number(raw);
  if (!Number.isSafeInteger(before) || before < 0 || (raw !== undefined && String(before) !== raw)) throw bad();
  const generation = before + 1;
  if (!Number.isSafeInteger(generation)) throw bad();
  setMeta(sql, RECOVERY_GENERATION, String(generation));
  setMeta(sql, recoveryKey(load), packRecovery({ generation, revision: 0, lastActualProgressHostTime: new Date().toISOString(), receivedAtRevision: 0 }));
}

function advanceRecovery(sql: Sql, summary: SnapshotSummary, received: number): void {
  if (summary.provenance.source !== 'manual-paste') return;
  const key = recoveryKey(summary.load);
  const before = storedRecoveryOf(recoveryValueOf(sql, key));
  if (before === null || before.receivedAtRevision !== summary.received) return;
  const now = new Date().toISOString();
  setMeta(sql, key, packRecovery({
    generation: before.generation,
    revision: before.revision + 1,
    lastActualProgressHostTime: now,
    receivedAtRevision: received,
  }));
}

function isLoadId(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > LOAD_MAX) return false;
  const at = v.indexOf('@');
  return isKind(v.slice(0, at)) && isCanonicalTime(v.slice(at + 1));
}

function profileOf(raw: string): string | undefined {
  if (!raw.isWellFormed() || raw.includes('\\')) return undefined;
  const text = raw.trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return undefined;
  }
  const prefix = `${parsed.protocol}//${parsed.host}`;
  const parts = /^([^/]+\/\/[^/]+)(\/.*)$/.exec(text);
  if (!parts || !['http:', 'https:'].includes(parsed.protocol) || !PROFILE_HOSTS.includes(parsed.host) || parts[1].toLowerCase() !== prefix) return undefined;
  const slug = PROFILE_PATH.exec(parts[2])?.[1];
  let decoded: string;
  try {
    decoded = decodeURIComponent(slug ?? '');
  } catch {
    return undefined;
  }
  if (slug === undefined || decoded === '.' || decoded === '..' || /[/\\\s\p{Cc}]/u.test(decoded) || !PROFILE_PATH.test(parsed.pathname)) return undefined;
  const profile = `${PROFILE_ORIGIN}/in/${encodeURIComponent(decoded.toLowerCase()).toLowerCase()}`;
  return profile.length > URL_MAX ? undefined : profile;
}

function observationOf(row: unknown, pos: number): Observation {
  const where = `Row ${pos}`;
  if (!isObject(row) || Object.keys(row).some((key) => key !== 'url' && key !== 'name')) throw new LinkError(`${where} holds only a url and an optional name.`);
  if (typeof row.url !== 'string' || row.url.length > URL_MAX) throw new LinkError(`${where} needs a profile URL of at most ${URL_MAX} characters.`);
  if (row.name !== undefined && typeof row.name !== 'string') throw new LinkError(`${where} has a name that is not text.`);
  if ((row.name ?? '').length > RAW_NAME_MAX) throw new LinkError(`${where} has a name over ${RAW_NAME_MAX} characters before spaces are collapsed.`);
  if (!row.url.isWellFormed() || !(row.name ?? '').isWellFormed()) throw new LinkError(`${where} has text that is not well-formed Unicode.`);
  const profile = profileOf(row.url);
  if (profile === undefined) throw new LinkError(`${where} is not a LinkedIn profile URL.`);
  const name = (row.name ?? '').trim().replace(/\s+/g, ' ');
  if (name.length > NAME_MAX) throw new LinkError(`${where} has a name over ${NAME_MAX} characters.`);
  return { url: profile, name: name === '' ? null : name };
}

const conflict = (pos: number) => new LinkError(`Row ${pos} conflicts with an earlier row for the same profile: two different names. Linken stored nothing from this chunk.`);

function summaryOf(config: StateConfig, row: Row): SnapshotSummary {
  const statusOk = row.status === 'open' || row.status === 'ready' || (row.status === 'abandoning' && row.source === 'manual-paste');
  const ok = isKind(row.kind) && SOURCES[row.kind].includes(row.source as SnapshotSource) && (row.complete === 0 || row.complete === 1)
    && statusOk && isCount(row.expected) && row.expected <= SNAPSHOT_ROWS_MAX
    && isCount(row.received) && row.received <= row.expected && isCount(row.observed) && row.observed <= row.received
    && (row.status !== 'ready' || row.received === row.expected) && isCanonicalTime(row.captured_at) && row.id === idOf(row.kind, row.captured_at) && isImportId(row.import_id);
  if (!ok) throw corrupt(config, row.id);
  return {
    load: row.id, kind: row.kind as SnapshotKind, capturedAt: row.captured_at,
    provenance: { source: row.source as SnapshotSource, complete: row.complete === 1 },
    expectedRows: row.expected, received: row.received, observed: row.observed, status: row.status as SnapshotSummary['status'],
  };
}

type Found = { seq: number; importId: string; summary: SnapshotSummary };

function captureOf(config: StateConfig, sql: Sql, id: string): Found | undefined {
  const row = sql.all<Row>(`SELECT ${COLUMNS} FROM snapshot_captures WHERE id = ?`, id)[0];
  return row && { seq: row.seq, importId: row.import_id, summary: summaryOf(config, row) };
}

function ownedBy(found: Found, importId: string): Found {
  if (found.importId !== importId) throw new LinkError('This snapshot was begun by a different import. Nothing changed.');
  return found;
}

function loadOf(v: unknown): string {
  if (!isLoadId(v)) throw new LinkError('That snapshot load id is not one Linken gives. Use the load from snapshotBegin.');
  return v;
}

function captureFor(config: StateConfig, sql: Sql, load: string): Found {
  const found = captureOf(config, sql, loadOf(load));
  if (found === undefined) throw new LinkError('That snapshot is not recorded here. Begin it first.');
  return found;
}

type BeginInput = { importId: string; kind: SnapshotKind; capturedAt: string; provenance: SnapshotProvenance; expectedRows: number };
const taken = (kind: SnapshotKind, at: string) => new LinkError(`Linken already has a different ${kind} snapshot captured at ${at}. Use the capture's real time.`);

export function snapshotCaptureOf(v: unknown): { capturedAt: string; complete: boolean } | undefined {
  if (v === undefined) return undefined;
  if (!isObject(v) || Object.keys(v).sort().join() !== 'capturedAt,complete' || typeof v.complete !== 'boolean') {
    throw new LinkError('A snapshot capture holds only capturedAt, the time the export was taken, and complete, true or false.');
  }
  return { capturedAt: timeOf(v.capturedAt), complete: v.complete };
}

export function snapshotObservation(url: string, name: string): Observation | 'profile-url' | 'name' {
  if (url.length > URL_MAX || !url.isWellFormed() || profileOf(url) === undefined) return 'profile-url';
  try {
    return observationOf({ url, name }, 0);
  } catch {
    return 'name';
  }
}

export function snapshotFree(config: StateConfig, sql: Sql, kind: SnapshotKind, capturedAt: string): void {
  const at = timeOf(capturedAt);
  if (captureOf(config, sql, idOf(kind, at)) !== undefined) throw taken(kind, at);
}

function beginOf(input: BeginInput) {
  const { kind, capturedAt, provenance, expectedRows } = isObject(input) ? input : ({} as Record<string, unknown>);
  const importId = importIdOf(isObject(input) ? input.importId : undefined);
  if (!isKind(kind)) throw new LinkError('A snapshot kind is connections or followers.');
  if (!isObject(provenance) || !SOURCES[kind].includes(provenance.source as SnapshotSource)) throw new LinkError(`A ${kind} snapshot comes from ${SOURCES[kind].join(' or ')}.`);
  if (typeof provenance.complete !== 'boolean') throw new LinkError('A snapshot provenance says whether it is complete: complete true or false.');
  const at = timeOf(capturedAt);
  if (!isCount(expectedRows)) throw new LinkError('A snapshot declares expectedRows: how many rows it will send, 0 or more.');
  if (expectedRows > SNAPSHOT_ROWS_MAX) throw new LinkError(`A snapshot holds at most 100,000 rows; this one declares ${expectedRows}. Linken stored nothing.`);
  return { importId, kind, at, source: provenance.source as SnapshotSource, complete: provenance.complete, expectedRows };
}

function beginIn(config: StateConfig, sql: Sql, { importId, kind, at, source, complete, expectedRows }: ReturnType<typeof beginOf>): SnapshotSummary {
  const id = idOf(kind, at);
  const found = captureOf(config, sql, id);
  if (found === undefined) {
    sql.run(`INSERT INTO snapshot_captures (${COLUMNS}) VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'open')`, id, importId, kind, at, source, complete ? 1 : 0, expectedRows);
    if (source === 'manual-paste') beginRecovery(config, sql, id);
    return captureFor(config, sql, id).summary;
  }
  const was = found.summary;
  if (found.importId !== importId || was.provenance.source !== source || was.provenance.complete !== complete || was.expectedRows !== expectedRows) throw taken(kind, at);
  if (was.status === 'abandoning') throw new LinkError(`Snapshot ${was.load} is being abandoned. Finish abandoning it before starting a new snapshot at that time.`);
  return was;
}

export function snapshotBegin(config: StateConfig, input: BeginInput): SnapshotSummary & { rowsPerCall: number } {
  const begin = beginOf(input);
  const sql = stateOf(config).sql;
  return { ...sql.transaction(() => beginIn(config, sql, begin)), rowsPerCall: SNAPSHOT_CHUNK_MAX };
}

export const snapshotBeginIn = (config: StateConfig, sql: Sql, input: BeginInput) => beginIn(config, sql, beginOf(input));

type RowsInput = { importId: string; load: string; at: number; observations: unknown[] };

function rowsOf(input: RowsInput) {
  const { at, observations } = isObject(input) ? input : ({} as Record<string, unknown>);
  const importId = importIdOf(isObject(input) ? input.importId : undefined);
  const load = loadOf(isObject(input) ? input.load : undefined);
  if (!isCount(at) || !Array.isArray(observations) || observations.length === 0 || observations.length > SNAPSHOT_CHUNK_MAX) {
    throw new LinkError(`A snapshot chunk starts at row 0 or later and holds 1 to ${SNAPSHOT_CHUNK_MAX} rows.`);
  }
  const rows = observations.map((row, i) => observationOf(row, at + i));
  const names = new Map<string, string | null>();
  for (const [i, row] of rows.entries()) {
    const was = names.get(row.url);
    if (was && row.name && was !== row.name) throw conflict(at + i);
    names.set(row.url, was || row.name);
  }
  return { importId, load, at: at as number, rows, names };
}

function rowsIn(config: StateConfig, sql: Sql, { importId, load, at, rows, names }: ReturnType<typeof rowsOf>) {
  const { seq, summary } = ownedBy(captureFor(config, sql, load), importId);
  if (summary.status === 'abandoning') throw new LinkError(`Snapshot ${summary.load} is being abandoned and can no longer take rows. Nothing changed.`);
  if (at + rows.length > summary.expectedRows) throw new LinkError(`Snapshot ${summary.load} declared ${summary.expectedRows} rows, so a chunk ends by row ${summary.expectedRows}.`);
  const result = (stored: number, received: number) => ({ load: summary.load, at, stored, repeated: stored === 0, received });
  const held = sql.all<Observation>('SELECT url, name FROM snapshot_rows WHERE capture = ? AND pos >= ? AND pos < ? ORDER BY pos', seq, at, at + rows.length);
  if (held.length === rows.length && held.every((r, i) => r.url === rows[i].url && r.name === rows[i].name)) return result(0, summary.received);
  if (held.length > 0 || summary.status === 'ready') {
    throw new LinkError(`Rows ${at} to ${at + rows.length - 1} of snapshot ${summary.load} overlap rows Linken already holds with other content. Send the same chunk again, or begin a new snapshot.`);
  }
  const known = new Map(sql.all<{ url: string; name: string | null }>(
    `SELECT j.value AS url, (SELECT COALESCE(r.name, '') FROM snapshot_rows AS r WHERE r.capture = ? AND r.url = j.value ORDER BY r.name DESC LIMIT 1) AS name
     FROM json_each(?) AS j`, seq, JSON.stringify([...names.keys()]),
  ).filter((r) => r.name !== null).map((r) => [r.url, r.name]));
  for (const [i, row] of rows.entries()) {
    const was = known.get(row.url);
    if (was && row.name && was !== row.name) throw conflict(at + i);
  }
  const per = Math.floor(MAX_BOUND / 4);
  for (let i = 0; i < rows.length; i += per) {
    const part = rows.slice(i, i + per);
    sql.run(`INSERT INTO snapshot_rows (capture, pos, url, name) VALUES ${part.map(() => '(?, ?, ?, ?)').join(', ')}`, ...part.flatMap((r, j) => [seq, at + i + j, r.url, r.name]));
  }
  const fresh = [...names.keys()].filter((url) => !known.has(url)).length;
  const received = summary.received + rows.length;
  advanceRecovery(sql, summary, received);
  sql.run('UPDATE snapshot_captures SET received = received + ?, observed = observed + ? WHERE seq = ?', rows.length, fresh, seq);
  return result(rows.length, received);
}

export function snapshotRows(config: StateConfig, input: RowsInput) {
  const chunk = rowsOf(input);
  const sql = stateOf(config).sql;
  return sql.transaction(() => rowsIn(config, sql, chunk));
}

export const snapshotRowsIn = (config: StateConfig, sql: Sql, input: RowsInput) => rowsIn(config, sql, rowsOf(input));

type FinishInput = { importId: string; load: string };

const finishOf = (input: FinishInput) => ({ importId: importIdOf(isObject(input) ? input.importId : undefined), load: loadOf(isObject(input) ? input.load : undefined) });

function finishIn(config: StateConfig, sql: Sql, { importId, load }: ReturnType<typeof finishOf>): SnapshotSummary {
  const { seq, summary } = ownedBy(captureFor(config, sql, load), importId);
  if (summary.status === 'abandoning') throw new LinkError(`Snapshot ${summary.load} is being abandoned and cannot be finished. Nothing changed.`);
  if (summary.status === 'ready') return summary;
  if (summary.received !== summary.expectedRows) {
    throw new LinkError(`Snapshot ${summary.load} has ${summary.received} of ${summary.expectedRows} rows. Send the missing chunks, then finish again. Nothing changed.`);
  }
  const last = sql.all<{ n: number | null }>('SELECT MAX(pos) AS n FROM snapshot_rows WHERE capture = ?', seq)[0].n;
  if (last !== (summary.expectedRows === 0 ? null : summary.expectedRows - 1)) throw corrupt(config, summary.load);
  sql.run("UPDATE snapshot_captures SET status = 'ready' WHERE seq = ?", seq);
  return { ...summary, status: 'ready' as const };
}

export function snapshotFinish(config: StateConfig, input: FinishInput): SnapshotSummary {
  const finish = finishOf(input);
  const sql = stateOf(config).sql;
  return sql.transaction(() => finishIn(config, sql, finish));
}

export const snapshotFinishIn = (config: StateConfig, sql: Sql, input: FinishInput) => finishIn(config, sql, finishOf(input));

export function snapshotDropIn(config: StateConfig, sql: Sql, input: FinishInput): void {
  const { importId, load } = finishOf(input);
  const { seq, summary } = ownedBy(captureFor(config, sql, load), importId);
  if (summary.status !== 'open' || summary.received !== 0) throw corrupt(config, load);
  sql.run('DELETE FROM snapshot_captures WHERE seq = ?', seq);
}

function manualIn(config: StateConfig, sql: Sql, load: string): void {
  const { summary } = captureFor(config, sql, load);
  if (summary.provenance.source !== 'manual-paste') throw new LinkError(`Snapshot ${summary.load} was not begun with snapshot_begin, so it takes no pasted rows and is finished by its own import. Nothing changed.`);
}

export function snapshotPasteBegin(config: StateConfig, input: { importId: string; kind: SnapshotKind; capturedAt: string; complete: boolean; expectedRows: number }) {
  const { importId, kind, capturedAt, complete, expectedRows } = isObject(input) ? input : ({} as Record<string, unknown>);
  return snapshotBegin(config, { importId, kind, capturedAt, provenance: { source: 'manual-paste', complete }, expectedRows } as BeginInput);
}

export function snapshotPaste(config: StateConfig, input: { importId: string; load: string; at: number; text: string }) {
  const { importId, load, at, text } = isObject(input) ? input : ({} as Record<string, unknown>);
  if (typeof text !== 'string' || text.length > PASTE_MAX) throw new LinkError(`Pasted text is at most ${PASTE_MAX} characters. Paste fewer rows at a time.`);
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length > SNAPSHOT_CHUNK_MAX) throw new LinkError(`A paste holds at most ${SNAPSHOT_CHUNK_MAX} rows. Linken stored nothing.`);
  const start = isCount(at) ? at : 0;
  const observations = lines.map((line, i) => {
    const parts = line.split('\t');
    if (parts.length > 2) throw new LinkError(`Row ${start + i} holds more than one tab. Paste a name, a tab and the profile URL, or the URL alone. Linken stored nothing.`);
    return parts.length === 2 ? { name: parts[0], url: parts[1] } : { url: parts[0] };
  });
  const chunk = rowsOf({ importId, load, at, observations } as RowsInput);
  const sql = stateOf(config).sql;
  return sql.transaction(() => {
    manualIn(config, sql, chunk.load);
    return rowsIn(config, sql, chunk);
  });
}

export function snapshotPasteFinish(config: StateConfig, input: FinishInput): SnapshotSummary {
  const finish = finishOf(input);
  const sql = stateOf(config).sql;
  return sql.transaction(() => {
    manualIn(config, sql, finish.load);
    return finishIn(config, sql, finish);
  });
}

export function snapshotStatus(config: StateConfig, input: { load: string }): SnapshotSummary {
  const load = loadOf(isObject(input) ? input.load : undefined);
  return captureFor(config, stateOf(config).sql, load).summary;
}

export function listSnapshots(config: StateConfig, input: { kind: SnapshotKind; limit?: number; cursor?: string }): { captures: SnapshotSummary[]; nextCursor: string | null } {
  const { kind, limit = 50, cursor } = isObject(input) ? input : ({} as Record<string, unknown>);
  if (!isKind(kind)) throw new LinkError('A snapshot kind is connections or followers.');
  if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > PAGE_MAX) throw new LinkError(`A snapshot page limit is an integer from 1 to ${PAGE_MAX}.`);
  const after = isLoadId(cursor) && cursor.startsWith(`${kind}@`) ? cursor.slice(kind.length + 1) : undefined;
  if (cursor !== undefined && after === undefined) throw new LinkError('A snapshot history cursor is the nextCursor of an earlier page of the same kind.');
  const sql = stateOf(config).sql;
  const page = after === undefined
    ? sql.all<Row>(`SELECT ${COLUMNS} FROM snapshot_captures WHERE kind = ? AND status = 'ready' ORDER BY captured_at DESC, id DESC LIMIT ?`, kind, (limit as number) + 1)
    : sql.all<Row>(
      `SELECT ${COLUMNS} FROM snapshot_captures WHERE kind = ? AND status = 'ready' AND (captured_at, id) < (?, ?) ORDER BY captured_at DESC, id DESC LIMIT ?`,
      kind, after, cursor as string, (limit as number) + 1,
    );
  const captures = page.slice(0, limit as number).map((row) => summaryOf(config, row));
  return { captures, nextCursor: page.length > (limit as number) ? captures.at(-1)!.load : null };
}

const recoveryAge = (recovery: SnapshotRecoveryMetadata, now: number): SnapshotRecoveryAge => {
  const elapsed = now - Date.parse(recovery.lastActualProgressHostTime);
  if (elapsed < 0) return 'unknown';
  return elapsed >= RECOVERY_STALE_MS ? 'stale' : 'fresh';
};

function recoveryCaptureOf(config: StateConfig, sql: Sql, row: Row, now: number): SnapshotRecoveryCapture {
  const summary = summaryOf(config, row);
  let recovery: SnapshotRecoveryMetadata | null = null;
  if (summary.provenance.source === 'manual-paste') {
    const stored = storedRecoveryOf(recoveryValueOf(sql, recoveryKey(row.id)));
    if (stored !== null && stored.receivedAtRevision === summary.received) recovery = stored;
  }
  return {
    load: summary.load,
    source: summary.provenance.source,
    phase: 'open',
    counts: { expectedRows: summary.expectedRows, received: summary.received, observed: summary.observed },
    age: recovery === null ? 'unknown' : recoveryAge(recovery, now),
    recovery,
  };
}

export function inspectSnapshotRecovery(config: StateConfig, input: SnapshotRecoveryInput): SnapshotRecoveryInspection {
  const { kind, limit = 20, cursor } = isObject(input) ? input : ({} as Record<string, unknown>);
  if (!isKind(kind)) throw new LinkError('A snapshot kind is connections or followers.');
  if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > PAGE_MAX) throw new LinkError(`A snapshot recovery inspection limit is an integer from 1 to ${PAGE_MAX}.`);
  const after = isLoadId(cursor) && cursor.startsWith(`${kind}@`) ? cursor.slice(kind.length + 1) : undefined;
  if (cursor !== undefined && after === undefined) throw new LinkError('A snapshot recovery inspection cursor is the nextCursor of an earlier page of the same kind.');
  const sql = stateOf(config).sql;
  const present = (key: string) => sql.all('SELECT 1 FROM meta WHERE key = ?', key).length > 0;
  const exportMarkers = { loadOpen: present(LOAD_OPEN), loadSaving: present(SAVING) };
  const page = after === undefined
    ? sql.all<Row>(`SELECT ${COLUMNS} FROM snapshot_captures WHERE kind = ? AND status = 'open' ORDER BY captured_at, id LIMIT ?`, kind, (limit as number) + 1)
    : sql.all<Row>(
      `SELECT ${COLUMNS} FROM snapshot_captures WHERE kind = ? AND status = 'open' AND (captured_at, id) > (?, ?) ORDER BY captured_at, id LIMIT ?`,
      kind, after, cursor as string, (limit as number) + 1,
    );
  const now = new Date().getTime();
  const captures = page.slice(0, limit as number).map((row) => recoveryCaptureOf(config, sql, row, now));
  return { kind, captures, nextCursor: page.length > (limit as number) ? captures.at(-1)!.load : null, exportMarkers };
}

function abandonOf(input: AbandonManualSnapshotInput) {
  const raw = isObject(input) ? input : ({} as Record<string, unknown>);
  const importId = importIdOf(raw.importId);
  const load = loadOf(raw.load);
  const { generation, revision, received, limit = SNAPSHOT_ABANDON_ROWS_MAX } = raw;
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) {
    throw new LinkError('Abandoning a manual snapshot requires a positive integer recovery generation from inspectSnapshotRecovery.');
  }
  if (!isCount(revision) || revision > SNAPSHOT_ROWS_MAX) {
    throw new LinkError('Abandoning a manual snapshot requires an integer recovery revision from inspectSnapshotRecovery.');
  }
  if (!isCount(received) || received > SNAPSHOT_ROWS_MAX) {
    throw new LinkError('Abandoning a manual snapshot requires the received row count from inspectSnapshotRecovery.');
  }
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > SNAPSHOT_ABANDON_ROWS_MAX) {
    throw new LinkError(`A snapshot abandonment batch limit is an integer from 1 to ${SNAPSHOT_ABANDON_ROWS_MAX}.`);
  }
  return { importId, load, generation, revision, received, limit };
}

function abandonIn(config: StateConfig, sql: Sql, { importId, load, generation, revision, received, limit }: ReturnType<typeof abandonOf>): AbandonManualSnapshotResult {
  if (sql.all('SELECT 1 FROM meta WHERE key = ?', SAVING).length > 0) {
    throw new LinkError('An export save is in progress, so manual snapshot abandonment is refused. Nothing changed.');
  }
  const found = captureOf(config, sql, load);
  if (found === undefined) throw new LinkError('That snapshot is not recorded here. Nothing changed.');
  const { seq, summary } = ownedBy(found, importId);
  if (summary.provenance.source !== 'manual-paste') {
    throw new LinkError(`Snapshot ${summary.load} was not begun as a manual paste import and cannot be abandoned here. Nothing changed.`);
  }
  if (summary.status !== 'open' && summary.status !== 'abandoning') {
    throw new LinkError(`Snapshot ${summary.load} is already ready and cannot be abandoned. Nothing changed.`);
  }
  const key = recoveryKey(summary.load);
  const stored = storedRecoveryOf(recoveryValueOf(sql, key));
  if (stored === null || stored.receivedAtRevision !== summary.received) {
    throw new LinkError(`Snapshot ${summary.load} does not have reliable recovery evidence. Nothing changed.`);
  }
  if (stored.generation !== generation || stored.revision !== revision || summary.received !== received) {
    throw new LinkError(`Snapshot ${summary.load} changed since recovery inspection. Inspect it again before abandoning. Nothing changed.`);
  }
  if (recoveryAge(stored, new Date().getTime()) !== 'stale') {
    throw new LinkError(`Snapshot ${summary.load} is not eligible for abandonment yet. Nothing changed.`);
  }
  const batch = sql.all<{ pos: number }>('SELECT pos FROM snapshot_rows WHERE capture = ? ORDER BY pos LIMIT ?', seq, limit + 1);
  const hasMoreRows = batch.length > limit;
  const deletedRows = hasMoreRows ? limit : batch.length;
  if (deletedRows > 0) sql.run('DELETE FROM snapshot_rows WHERE capture = ? AND pos <= ?', seq, batch[deletedRows - 1].pos);
  if (hasMoreRows) {
    if (summary.status === 'open') sql.run("UPDATE snapshot_captures SET status = 'abandoning' WHERE seq = ?", seq);
    return { load: summary.load, kind: summary.kind, status: 'abandoning', done: false, deletedRows, hasMoreRows: true };
  }
  sql.run('DELETE FROM snapshot_captures WHERE seq = ?', seq);
  sql.run('DELETE FROM meta WHERE key = ?', key);
  return { load: summary.load, kind: summary.kind, status: 'abandoned', done: true, deletedRows, hasMoreRows: false };
}

export function abandonManualSnapshot(config: StateConfig, input: AbandonManualSnapshotInput): AbandonManualSnapshotResult {
  const req = abandonOf(input);
  const sql = stateOf(config).sql;
  return sql.transaction(() => abandonIn(config, sql, req));
}

const isStoredName = (v: unknown) => v === null || (typeof v === 'string' && v !== '' && v.length <= NAME_MAX && v.isWellFormed() && v.trim().replace(/\s+/g, ' ') === v);

function keysOf(config: StateConfig, sql: Sql, side: { seq: number; id: string }, after?: string): { keys: Map<string, string | null>; full: boolean; last: string | undefined } {
  const rows = sql.all<Observation>(keysQuery(after !== undefined), side.seq, ...(after === undefined ? [] : [after]), side.seq, DIFF_KEYS, side.seq);
  if (rows.some((r) => typeof r.url !== 'string' || profileOf(r.url) !== r.url || !isStoredName(r.name))) throw corrupt(config, side.id);
  return { keys: new Map(rows.map((r) => [r.url, r.name])), full: rows.length === DIFF_KEYS, last: rows.at(-1)?.url };
}

function cursorOf(load: string, raw: unknown): { previous: string; after: string } | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.length > CURSOR_MAX) throw new LinkError(BAD_CURSOR);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new LinkError(BAD_CURSOR);
  }
  if (!isObject(value) || Object.keys(value).sort().join() !== 'after,load,previous,v' || value.v !== 1 || value.load !== load) throw new LinkError(BAD_CURSOR);
  const { previous, after } = value;
  const kind = load.slice(0, load.indexOf('@') + 1);
  if (!isLoadId(previous) || !previous.startsWith(kind) || previous.slice(kind.length) >= load.slice(kind.length) || typeof after !== 'string' || profileOf(after) !== after) {
    throw new LinkError(BAD_CURSOR);
  }
  return { previous, after };
}

export function snapshotDiff(config: StateConfig, input: { load: string; limit?: number; cursor?: string }): SnapshotDiff {
  const load = loadOf(isObject(input) ? input.load : undefined);
  const limit = isObject(input) && input.limit !== undefined ? input.limit : 50;
  if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > PAGE_MAX) throw new LinkError(`A snapshot comparison limit is an integer from 1 to ${PAGE_MAX}.`);
  const from = cursorOf(load, isObject(input) ? input.cursor : undefined);
  const sql = stateOf(config).sql;
  return sql.transaction(() => {
    const { seq, summary: current } = captureFor(config, sql, load);
    if (current.status === 'abandoning') throw new LinkError(`Snapshot ${current.load} is being abandoned and cannot be compared.`);
    if (current.status !== 'ready') throw new LinkError(`Snapshot ${current.load} is still open. Finish it before comparing.`);
    const prior = sql.all<Row>(
      `SELECT ${COLUMNS} FROM snapshot_captures WHERE kind = ? AND status = 'ready' AND (captured_at, id) < (?, ?) ORDER BY captured_at DESC, id DESC LIMIT 1`,
      current.kind, current.capturedAt, current.load,
    )[0];
    if (from !== undefined && from.previous !== prior?.id) throw new LinkError('The capture before this one changed since the first page. Start the comparison again without a cursor.');
    if (prior === undefined) return { current, previous: null, baseline: true, absencesReported: false, changes: [], scanned: 0, nextCursor: null };
    const previous = summaryOf(config, prior);
    const absencesReported = current.provenance.complete && previous.provenance.complete;
    const now = keysOf(config, sql, { seq, id: current.load }, from?.after);
    const was = keysOf(config, sql, { seq: prior.seq, id: previous.load }, from?.after);
    const bound = [now, was].filter((side) => side.full).map((side) => side.last!).sort()[0];
    const ordered = [...new Set([...now.keys.keys(), ...was.keys.keys()])].filter((key) => bound === undefined || key <= bound).sort();
    const union = ordered.slice(0, DIFF_KEYS);
    const changes: SnapshotChange[] = [];
    let scanned = 0;
    for (const url of union) {
      if (changes.length >= (limit as number)) break;
      scanned += 1;
      const after = now.keys.has(url) ? { name: now.keys.get(url)! } : null;
      const before = was.keys.has(url) ? { name: was.keys.get(url)! } : null;
      if (before === null) changes.push({ type: 'appeared', url, before, after });
      else if (after === null) {
        if (absencesReported) changes.push({ type: 'not-observed', url, before, after });
      } else if (before.name !== after.name) changes.push({ type: 'observation-changed', url, before, after });
    }
    const more = scanned < ordered.length || bound !== undefined;
    const nextCursor = more ? JSON.stringify({ v: 1, load, previous: previous.load, after: union[scanned - 1] }) : null;
    return { current, previous, baseline: false, absencesReported, changes, scanned, nextCursor };
  });
}
