// SPDX-License-Identifier: Apache-2.0
import { LinkError } from './errors.ts';
import { normUrl } from './export.ts';
import { RECORD_FIX, stateOf, StateCorruptError, storeWhere, type Sql, type StateConfig } from './state.ts';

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
  status: 'open' | 'ready';
}

export const SNAPSHOT_CHUNK_MAX = 250;
export const SNAPSHOT_ROWS_MAX = 100_000;
const URL_MAX = 256;
const NAME_MAX = 200;
const RAW_NAME_MAX = 800;
const LOAD_MAX = 64;
const PAGE_MAX = 100;
const MAX_BOUND = 100;
const PROFILE = /^https?:\/\/(?:www\.)?linkedin\.com\/in\/([^\s/?#]+)$/;
const PROFILE_ORIGIN = 'https://www.linkedin.com';
const SOURCES: Record<SnapshotKind, SnapshotSource[]> = { connections: ['connections-export', 'manual-paste'], followers: ['manual-paste'] };

const COLUMNS = 'seq, id, kind, captured_at, source, complete, expected, received, observed, status';

interface Row {
  seq: number;
  id: string;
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
const short = (text: unknown) => String(text).slice(0, 80);
const idOf = (kind: SnapshotKind, capturedAt: string) => `${kind}@${capturedAt}`;

const corrupt = (config: StateConfig, id: unknown) => new StateCorruptError(`The snapshot "${short(id)}" record in ${storeWhere(config)}`, RECORD_FIX, 'does not hold what Linken wrote');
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

function observationOf(row: unknown, pos: number): Observation {
  const where = `Row ${pos}`;
  if (!isObject(row) || Object.keys(row).some((key) => key !== 'url' && key !== 'name')) throw new LinkError(`${where} holds only a url and an optional name.`);
  if (typeof row.url !== 'string' || row.url.length > URL_MAX) throw new LinkError(`${where} needs a profile URL of at most ${URL_MAX} characters.`);
  const match = PROFILE.exec(normUrl(row.url));
  if (match === null) throw new LinkError(`${where} is not a LinkedIn profile URL.`);
  if (row.name !== undefined && typeof row.name !== 'string') throw new LinkError(`${where} has a name that is not text.`);
  if ((row.name ?? '').length > RAW_NAME_MAX) throw new LinkError(`${where} has a name over ${RAW_NAME_MAX} characters before spaces are collapsed.`);
  const name = (row.name ?? '').trim().replace(/\s+/g, ' ');
  if (name.length > NAME_MAX) throw new LinkError(`${where} has a name over ${NAME_MAX} characters.`);
  return { url: `${PROFILE_ORIGIN}/in/${match[1]}`, name: name === '' ? null : name };
}

const conflict = (pos: number) => new LinkError(`Row ${pos} conflicts with an earlier row for the same profile: two different names. Linken stored nothing from this chunk.`);

function summaryOf(config: StateConfig, row: Row): SnapshotSummary {
  const ok = isKind(row.kind) && SOURCES[row.kind].includes(row.source as SnapshotSource) && (row.complete === 0 || row.complete === 1)
    && (row.status === 'open' || row.status === 'ready') && isCount(row.expected) && row.expected <= SNAPSHOT_ROWS_MAX
    && isCount(row.received) && row.received <= row.expected && isCount(row.observed) && row.observed <= row.received
    && (row.status === 'open' || row.received === row.expected) && isCanonicalTime(row.captured_at) && row.id === idOf(row.kind, row.captured_at);
  if (!ok) throw corrupt(config, row.id);
  return {
    load: row.id, kind: row.kind as SnapshotKind, capturedAt: row.captured_at,
    provenance: { source: row.source as SnapshotSource, complete: row.complete === 1 },
    expectedRows: row.expected, received: row.received, observed: row.observed, status: row.status as SnapshotSummary['status'],
  };
}

function captureOf(config: StateConfig, sql: Sql, id: string): { seq: number; summary: SnapshotSummary } | undefined {
  const row = sql.all<Row>(`SELECT ${COLUMNS} FROM snapshot_captures WHERE id = ?`, id)[0];
  return row && { seq: row.seq, summary: summaryOf(config, row) };
}

function captureFor(config: StateConfig, sql: Sql, load: unknown): { seq: number; summary: SnapshotSummary } {
  const found = typeof load === 'string' && load.length <= LOAD_MAX ? captureOf(config, sql, load) : undefined;
  if (found === undefined) throw new LinkError(`Snapshot ${short(load)} is not recorded here. Begin it first.`);
  return found;
}

export function snapshotBegin(
  config: StateConfig,
  input: { kind: SnapshotKind; capturedAt: string; provenance: SnapshotProvenance; expectedRows: number },
): SnapshotSummary & { rowsPerCall: number } {
  const { kind, capturedAt, provenance, expectedRows } = isObject(input) ? input : ({} as Record<string, unknown>);
  if (!isKind(kind)) throw new LinkError('A snapshot kind is connections or followers.');
  if (!isObject(provenance) || !SOURCES[kind].includes(provenance.source as SnapshotSource)) throw new LinkError(`A ${kind} snapshot comes from ${SOURCES[kind].join(' or ')}.`);
  if (typeof provenance.complete !== 'boolean') throw new LinkError('A snapshot provenance says whether it is complete: complete true or false.');
  const at = timeOf(capturedAt);
  if (!isCount(expectedRows)) throw new LinkError('A snapshot declares expectedRows: how many rows it will send, 0 or more.');
  if (expectedRows > SNAPSHOT_ROWS_MAX) throw new LinkError(`A snapshot holds at most 100,000 rows; this one declares ${expectedRows}. Linken stored nothing.`);
  const source = provenance.source as SnapshotSource;
  const sql = stateOf(config).sql;
  const id = idOf(kind, at);
  const summary = sql.transaction(() => {
    const was = captureOf(config, sql, id)?.summary;
    if (was === undefined) {
      sql.run(`INSERT INTO snapshot_captures (${COLUMNS}) VALUES (NULL, ?, ?, ?, ?, ?, ?, 0, 0, 'open')`, id, kind, at, source, provenance.complete ? 1 : 0, expectedRows);
      return captureFor(config, sql, id).summary;
    }
    if (was.provenance.source !== source || was.provenance.complete !== provenance.complete || was.expectedRows !== expectedRows) {
      throw new LinkError(`Linken already has a different ${kind} snapshot captured at ${at}. Use the capture's real time.`);
    }
    return was;
  });
  return { ...summary, rowsPerCall: SNAPSHOT_CHUNK_MAX };
}

export function snapshotRows(config: StateConfig, input: { load: string; at: number; observations: unknown[] }) {
  const { load, at, observations } = isObject(input) ? input : ({} as Record<string, unknown>);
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
  const sql = stateOf(config).sql;
  return sql.transaction(() => {
    const { seq, summary } = captureFor(config, sql, load);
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
    sql.run('UPDATE snapshot_captures SET received = received + ?, observed = observed + ? WHERE seq = ?', rows.length, fresh, seq);
    return result(rows.length, summary.received + rows.length);
  });
}

export function snapshotFinish(config: StateConfig, input: { load: string }): SnapshotSummary {
  const sql = stateOf(config).sql;
  return sql.transaction(() => {
    const { seq, summary } = captureFor(config, sql, isObject(input) ? input.load : undefined);
    if (summary.status === 'ready') return summary;
    if (summary.received !== summary.expectedRows) {
      throw new LinkError(`Snapshot ${summary.load} has ${summary.received} of ${summary.expectedRows} rows. Send the missing chunks, then finish again. Nothing changed.`);
    }
    const last = sql.all<{ n: number | null }>('SELECT MAX(pos) AS n FROM snapshot_rows WHERE capture = ?', seq)[0].n;
    if (last !== (summary.expectedRows === 0 ? null : summary.expectedRows - 1)) throw corrupt(config, summary.load);
    sql.run("UPDATE snapshot_captures SET status = 'ready' WHERE seq = ?", seq);
    return { ...summary, status: 'ready' as const };
  });
}

export function snapshotStatus(config: StateConfig, input: { load: string }): SnapshotSummary {
  return captureFor(config, stateOf(config).sql, isObject(input) ? input.load : undefined).summary;
}

export function listSnapshots(config: StateConfig, input: { kind: SnapshotKind; limit?: number; cursor?: string }): { captures: SnapshotSummary[]; nextCursor: string | null } {
  const { kind, limit = 50, cursor } = isObject(input) ? input : ({} as Record<string, unknown>);
  if (!isKind(kind)) throw new LinkError('A snapshot kind is connections or followers.');
  if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > PAGE_MAX) throw new LinkError(`A snapshot page limit is an integer from 1 to ${PAGE_MAX}.`);
  const after = typeof cursor === 'string' && cursor.length <= LOAD_MAX && cursor.startsWith(`${kind}@`) ? cursor.slice(kind.length + 1) : undefined;
  if (cursor !== undefined && !isCanonicalTime(after)) throw new LinkError('A snapshot history cursor is the nextCursor of an earlier page of the same kind.');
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
