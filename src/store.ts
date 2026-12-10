// SPDX-License-Identifier: Apache-2.0
// The stored connections and the clean-up's events, as rows of the database (src/state.ts). A tool reads the few rows
// it needs, so its cost stays flat as the export grows. An export load writes the connections (src/load.ts); the connections and grow
// tools read them and connections_mark appends events. Two columns depend on the member's files as well as the row:
// `level` (src/levels.ts, from the rules) and `matched` (how many ally terms the job holds). Each is stored with the
// rules or terms it came from; archive_load fills both, and after those change the next read rebuilds the column in
// steps (refresh). A leaf under rater.ts and levels.ts, so connections and grow need not import each other.
import { LinkError, type Config } from './core.ts';
import { levelOf } from './levels.ts';
import { allyBase, matchedTerms, type Row, type Rules } from './rater.ts';
import { insertBatches, metaOf, moveDocs, RECORD_FIX, refuseWhileSaving, setMeta, StateCorruptError, storeWhere, type Sql, type SqlValue } from './state.ts';

export { StateCorruptError } from './state.ts';

/** One stored connection: the export's fields, its signals, the owner's mark and state, and its tier and reason. */
export interface Connection extends Row {
  state?: 'removed' | 'skipped';
  note?: string;
  tier: string;
  reason: string;
}

/** One clean-up event: a removal, a skip, a mark or a LinkedIn warning. */
export interface Event {
  time: string;
  url: string;
  action: string;
  note?: string;
}

/** What the derived columns come from. A part left out leaves its column to be rebuilt on its next read. */
export interface Derive {
  rules?: Rules;
  terms?: readonly string[];
}

const LOADED = 'connections_loaded';
const LEVELS = 'levels_from';
const MATCHED = 'matched_from';
const NOT_LOADED = 'No connections loaded yet. Run archive_load with the path to your LinkedIn data export first.';

const from = (value: unknown) => (value === undefined ? undefined : JSON.stringify(value));
const corrupt = (config: Config, name: string) => new StateCorruptError(`The "${name}" record in ${storeWhere(config)}`, RECORD_FIX);

/** The name as people_suggest orders it: accents dropped, lower case. The same under Node and in a Worker, which a locale is not. */
const sortKey = (c: Connection) => `${c.first ?? ''} ${c.last ?? ''}`.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * The columns of one connection's row. `data` holds the whole connection; the rest are what queries filter and rank on.
 * A field an older record left out is stored empty, as the export leaves it.
 */
export function columns(c: Connection, derive: Derive) {
  const [url, position, company] = [c.url ?? '', c.position ?? '', c.company ?? ''];
  return {
    url, tier: c.tier ?? '', reason: c.reason ?? '', state: c.state ?? null, position, company,
    level: derive.rules ? levelOf({ ...c, url, position, company } as Parameters<typeof levelOf>[0], derive.rules)[0] : '',
    matched: derive.terms ? matchedTerms({ position, company }, derive.terms).length : 0,
    base: allyBase(c), msgs: (c.sent ?? 0) + (c.received ?? 0), connected: c.connected ?? '', sort: sortKey(c), data: c,
  };
}

/** The columns of the connections table, in its order. */
export const COLUMNS = 'id, url, tier, reason, state, position, company, level, matched, base, msgs, connected, sort, data';

const INSERT = `INSERT INTO connections (${COLUMNS})
  SELECT ?2 + key + 1, value->>'url', value->>'tier', value->>'reason', value->>'state', value->>'position', value->>'company', value->>'level',
    value->>'matched', value->>'base', value->>'msgs', value->>'connected', value->>'sort', value->'data' FROM json_each(?1)`;

/** Records that the connections are loaded, and what their derived columns came from. */
export function markConnectionsLoaded(sql: Sql, derive: Derive): void {
  setMeta(sql, LOADED, new Date().toISOString());
  for (const [key, source] of [[LEVELS, derive.rules], [MATCHED, derive.terms]] as const) {
    setMeta(sql, key, from(source));
    setMeta(sql, `${key}_at`, undefined);
  }
}

/** Replaces every row with `rows`, in export order, and records what the derived columns came from. */
function replaceRows(sql: Sql, rows: Connection[], derive: Derive): void {
  sql.run('DELETE FROM connections');
  insertBatches(sql, INSERT, rows.map((c) => columns(c, derive)));
  markConnectionsLoaded(sql, derive);
}

/** The LOCAL calendar date (YYYY-MM-DD) of a time, so a day ends at the owner's midnight, not at UTC midnight. */
export const localDay = (time: string | Date): string => {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Stores one event with its local date, so the pace can count days in SQL. */
function insertEvent(sql: Sql, e: Event): void {
  sql.run('INSERT INTO events (time, day, url, action, note) VALUES (?, ?, ?, ?, ?)', e.time, localDay(e.time), e.url, e.action, e.note ?? null);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string';
/** An event as Linken 1.2 wrote it: a readable time, a URL and an action, and a note only as text. */
const isEvent = (e: unknown): e is Event =>
  isRecord(e) && text(e.time) && !Number.isNaN(Date.parse(e.time)) && text(e.url) && text(e.action) && (e.note == null || text(e.note));

/**
 * The database, after moving a version 1 database's connections and removals documents into rows, once. A document
 * whose items are not what Linken 1.2 wrote is refused, so the error names it and nothing moves.
 */
export const connectionsSql = (config: Config): Sql =>
  moveDocs(config, {
    connections: (sql, value) => Array.isArray(value) && value.every(isRecord) && (replaceRows(sql, value as Connection[], {}), true),
    removals: (sql, value) => Array.isArray(value) && value.every(isEvent) && (value.forEach((e) => insertEvent(sql, e)), true),
  });

const sqlOf = connectionsSql;

/** The database, once connections are loaded and no export load is saving. Otherwise a LinkError names the fix. */
function loaded(config: Config): Sql {
  const sql = sqlOf(config);
  refuseWhileSaving(sql);
  if (metaOf(sql, LOADED) === undefined) throw new LinkError(NOT_LOADED);
  return sql;
}

function parse(config: Config, data: string): Connection {
  try {
    return JSON.parse(data) as Connection;
  } catch {
    throw corrupt(config, 'connections');
  }
}

/** Throws the LinkError that names the fix when no connections are loaded yet. */
export function requireConnections(config: Config): void {
  loaded(config);
}

/** Whether any connections are loaded. */
export function hasConnections(config: Config): boolean {
  return metaOf(sqlOf(config), LOADED) !== undefined;
}

/** Every stored connection, in export order. For the load and the tests: a tool reads only the rows it needs. */
export function readConnections(config: Config): Connection[] {
  return loaded(config)
    .all<{ data: string }>('SELECT data FROM connections ORDER BY id')
    .map((row) => parse(config, row.data));
}

/**
 * The stored connections with these profile URLs, by URL; the first row's identity wins (matching connectionAt's
 * ORDER BY id LIMIT 1), while any duplicate row's mark, state or note is carried over so no mark is lost on reload.
 */
export function connectionsByUrl(config: Config, urls: string[]): Map<string, Connection> {
  const wanted = JSON.stringify([...new Set(urls.filter(Boolean))]);
  const rows = sqlOf(config).all<{ url: string; data: string }>('SELECT url, data FROM connections WHERE url IN (SELECT value FROM json_each(?)) ORDER BY id', wanted);
  const byUrl = new Map<string, Connection>();
  for (const row of rows) {
    const parsed = parse(config, row.data);
    const existing = byUrl.get(row.url);
    if (existing === undefined) {
      byUrl.set(row.url, parsed);
    } else {
      if (existing.mark === undefined && existing.state === undefined) {
        if (parsed.mark !== undefined) existing.mark = parsed.mark;
        if (parsed.state !== undefined) existing.state = parsed.state;
      }
      if (existing.note === undefined && parsed.note !== undefined) existing.note = parsed.note;
    }
  }
  return byUrl;
}

/** Replaces the stored connections. `derive` fills the level and match columns now; what it leaves out is rebuilt on its next read. */
export function writeConnections(config: Config, rows: Connection[], derive: Derive = {}): void {
  const sql = sqlOf(config);
  sql.transaction(() => replaceRows(sql, rows, derive));
}

/** The first connection with this profile URL, and its row id. */
export function connectionAt(config: Config, url: string): { id: number; c: Connection } | undefined {
  const row = loaded(config).all<{ id: number; data: string }>('SELECT id, data FROM connections WHERE url = ? ORDER BY id LIMIT 1', url)[0];
  return row && { id: row.id, c: parse(config, row.data) };
}

/** All stored connections with this profile URL, and their row ids, in export order. */
export function connectionsAt(config: Config, url: string): { id: number; c: Connection }[] {
  return loaded(config)
    .all<{ id: number; data: string }>('SELECT id, data FROM connections WHERE url = ? ORDER BY id', url)
    .map((row) => ({ id: row.id, c: parse(config, row.data) }));
}

/** Saves one connection after a mark, with its level under `rules`. Its job, and so its ally matches, do not change. */
export function saveConnection(config: Config, id: number, c: Connection, rules: Rules): void {
  const k = columns(c, { rules });
  loaded(config).run('UPDATE connections SET tier = ?, reason = ?, state = ?, level = ?, base = ?, data = ? WHERE id = ?', k.tier, k.reason, k.state, k.level, k.base, JSON.stringify(c), id);
}

type Job = { id: number; url: string; tier: string; reason: string; position: string; company: string; old: SqlValue };
const STEP = 500;

/**
 * Rebuilds one derived column when what it came from changed, STEP rows at a time (fewer if rowsPerCall is lower) in export order, each step its own
 * transaction that writes only the rows whose value changed. `${key}_at` keeps where the rebuild got to, so a call
 * that stops keeps its steps. With config.rowsPerCall set, a call reworks at most that many rows and then throws a
 * LinkError that says how far it got; the next call goes on. A Worker's CPU limit per request needs that bound.
 */
function refresh(config: Config, sql: Sql, key: string, source: unknown, column: 'level' | 'matched', of: (job: Job) => SqlValue): void {
  const want = from(source);
  if (metaOf(sql, key) === want) return;
  let at = 0;
  try {
    // Where an earlier call stopped, if it was rebuilding for the same source. Anything else starts over from row 1,
    // which is always right: a rebuild only writes values computed from the source.
    const [was, id] = JSON.parse(metaOf(sql, `${key}_at`) ?? '[]') as unknown[];
    if (was === want && Number.isInteger(id)) at = id as number;
  } catch {
    at = 0;
  }
  const step = Math.min(STEP, config.rowsPerCall ?? STEP);
  for (let done = 0; ; done += step) {
    const jobs = sql.all<Job>(`SELECT id, url, tier, reason, position, company, ${column} AS old FROM connections WHERE id > ? ORDER BY id LIMIT ?`, at, step);
    if (jobs.length === 0) break;
    if (done >= (config.rowsPerCall ?? Infinity)) {
      const total = sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM connections')[0].n;
      const left = sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM connections WHERE id > ?', at)[0].n;
      const doing = column === 'level' ? 're-rating your connections for changed rules' : 're-matching your connections to changed mission words';
      throw new LinkError(`Linken is ${doing}: ${total - left} of ${total} done. Call this tool again to go on.`);
    }
    sql.transaction(() => {
      const memo = new Map<string, SqlValue>();
      const values = jobs.flatMap((job) => {
        const same = [job.url === '', job.tier, job.reason, job.position, job.company].join('\u0000');
        if (!memo.has(same)) memo.set(same, of(job));
        const value = memo.get(same) as SqlValue;
        return value === job.old ? [] : [[job.id, value]];
      });
      if (values.length > 0) sql.run(`UPDATE connections SET ${column} = n.v FROM (SELECT value->>0 AS id, value->>1 AS v FROM json_each(?)) AS n WHERE connections.id = n.id`, JSON.stringify(values));
      at = jobs[jobs.length - 1].id;
      setMeta(sql, `${key}_at`, JSON.stringify([want, at]));
    });
  }
  sql.transaction(() => {
    setMeta(sql, key, want);
    setMeta(sql, `${key}_at`, undefined);
  });
}

/** The database with every level under `rules`. */
function leveled(config: Config, rules: Rules): Sql {
  const sql = loaded(config);
  refresh(config, sql, LEVELS, rules, 'level', (job) => levelOf(job as unknown as Parameters<typeof levelOf>[0], rules)[0]);
  return sql;
}

/** One page of the connections with no state, in export order, optionally one tier or one reason, and how many there are. */
export function listConnections(config: Config, input: { tier?: string; reason?: string; limit: number; offset: number }) {
  const sql = loaded(config);
  const where = "state IS NULL AND (?1 = '' OR tier = ?1) AND (?2 = '' OR reason = ?2)";
  const [tier, reason] = [input.tier ?? '', input.reason ?? ''];
  // The page's ids come from the narrow connections_list index, so an offset steps over index entries, not whole rows.
  const page = `SELECT id FROM connections WHERE ${where} ORDER BY id LIMIT ?3 OFFSET ?4`;
  const rows = sql.all<{ data: string }>(`SELECT data FROM connections WHERE id IN (${page}) ORDER BY id`, tier, reason, input.limit, input.offset);
  return { total: sql.all<{ n: number }>(`SELECT COUNT(*) AS n FROM connections WHERE ${where}`, tier, reason)[0].n, rows: rows.map((row) => parse(config, row.data)) };
}

/** The first connection with no state and a profile link at `level` under `rules`, in export order. */
export function firstAtLevel(config: Config, level: string, rules: Rules): Connection | undefined {
  const row = leveled(config, rules).all<{ data: string }>("SELECT data FROM connections WHERE level = ? AND state IS NULL AND url != '' ORDER BY id LIMIT 1", level)[0];
  return row && parse(config, row.data);
}

export interface Group {
  tier: string;
  reason: string;
  state: string | null;
  level: string;
  n: number;
}

/** How many connections share each tier, reason, state and level, in order of each group's first row. */
export function connectionGroups(config: Config, rules: Rules): Group[] {
  return leveled(config, rules).all<Group>(
    'SELECT tier, reason, state, level, COUNT(*) AS n, MIN(id) AS first FROM connections GROUP BY tier, reason, state, level ORDER BY first',
  );
}

/** How many connections with no state and a profile link are at one of `levels` under `rules`. */
export function countAtLevels(config: Config, levels: string[], rules: Rules): number {
  const marks = levels.map(() => '?').join(', ');
  return leveled(config, rules).all<{ n: number }>(`SELECT COUNT(*) AS n FROM connections WHERE level IN (${marks}) AND state IS NULL AND url != ''`, ...levels)[0].n;
}

/**
 * The best ally candidates, in grow.ts's scoreCandidate order, and how many are eligible: a profile link, no state, not
 * rated REMOVE and not marked in people_mark. The score below is scoreCandidate's in SQL; tests/grow.test.ts holds them equal.
 */
export function allyCandidates(config: Config, input: { terms: readonly string[]; marked: string[]; limit: number; dormantDays: number; now: Date }) {
  const sql = loaded(config);
  refresh(config, sql, MATCHED, input.terms, 'matched', (job) => matchedTerms(job, input.terms).length);
  const where = "url != '' AND state IS NULL AND tier != 'REMOVE' AND url NOT IN (SELECT value FROM json_each(?1))";
  const score = `MIN(100, MAX(0, MIN(100, base + MIN(35, matched * 18))) + MIN(12, msgs * 3)
    + CASE WHEN connected != '' AND julianday(?2) - julianday(connected) >= ?3 THEN 8 ELSE 0 END)`;
  const marked = JSON.stringify(input.marked);
  // Ranked on the connections_ally index alone; only the kept rows' data is read.
  const ranked = `SELECT id, sort, ${score} AS score FROM connections WHERE ${where} ORDER BY score DESC, sort, id LIMIT ?4`;
  const rows = sql.all<{ data: string; score: number }>(
    `SELECT c.data, r.score FROM (${ranked}) AS r JOIN connections AS c ON c.id = r.id ORDER BY r.score DESC, r.sort, r.id`,
    marked, input.now.toISOString().slice(0, 10), input.dormantDays, input.limit,
  );
  const total = sql.all<{ n: number }>(`SELECT COUNT(*) AS n FROM connections WHERE ${where}`, marked)[0].n;
  return { total, rows: rows.map((row) => ({ c: parse(config, row.data), score: row.score })) };
}

/** Appends one clean-up event. */
export function appendEvent(config: Config, e: Event): void {
  insertEvent(sqlOf(config), e);
}

const eventOf = (row: { time: string; url: string; action: string; note: string | null }): Event => ({
  time: row.time, url: row.url, action: row.action, ...(row.note === null ? {} : { note: row.note }),
});

/** Every clean-up event, oldest first. */
export function removalEvents(config: Config): Event[] {
  return sqlOf(config).all<{ time: string; url: string; action: string; note: string | null }>('SELECT time, url, action, note FROM events ORDER BY seq').map(eventOf);
}

type EventRow = { seq: number; time: string; url: string; action: string; note: string | null };
/** A sitting ends after 30 minutes with no removal. */
export const IDLE_MS = 30 * 60_000;

/**
 * The events connections_next's pace reads, cut to the ones that decide it, so its cost does not grow with every
 * removal. All are since the last LinkedIn warning: every removal today; the run of removals, each within 30 minutes of
 * the next, that ends at `now` (the sitting); the newest removal on each of the 7 latest other days (the daily cap
 * stops ramping on day 8); and the newest removal or skip (the gap). pace() answers the same on this list as on every
 * event; tests/connections.test.ts holds the two equal.
 */
export function paceEvents(config: Config, now: Date): Event[] {
  const sql = sqlOf(config);
  const since = "seq > (SELECT COALESCE(MAX(seq), 0) FROM events WHERE action = 'warning')";
  const cols = 'seq, time, url, action, note';
  const today = localDay(now);
  const kept = new Map<number, EventRow>();
  const keep = (rows: EventRow[]) => rows.forEach((row) => kept.set(row.seq, row));
  keep(sql.all<EventRow>(`SELECT ${cols} FROM events WHERE action = 'removed' AND day = ? AND ${since}`, today));
  keep(sql.all<EventRow>(
    `SELECT ${cols} FROM events WHERE seq IN (SELECT MAX(seq) FROM events WHERE action = 'removed' AND day != ? AND ${since} GROUP BY day ORDER BY day DESC LIMIT 7)`,
    today,
  ));
  keep(sql.all<EventRow>(`SELECT ${cols} FROM events WHERE action IN ('removed', 'skipped') AND ${since} ORDER BY seq DESC LIMIT 1`));
  // The sitting: removals newest first, a page at a time, until a gap longer than 30 minutes ends it.
  let at = now.getTime();
  let before = Number.MAX_SAFE_INTEGER;
  pages: for (;;) {
    const page = sql.all<EventRow>(`SELECT ${cols} FROM events WHERE action = 'removed' AND seq < ? AND ${since} ORDER BY seq DESC LIMIT 50`, before);
    for (const row of page) {
      if (at - Date.parse(row.time) > IDLE_MS) break pages;
      kept.set(row.seq, row);
      at = Date.parse(row.time);
    }
    if (page.length < 50) break;
    before = page[page.length - 1].seq;
  }
  return [...kept.values()].sort((a, b) => a.seq - b.seq).map(eventOf);
}

/** The time of the newest event with this action. */
export function lastEventTime(config: Config, action: string): string | undefined {
  return sqlOf(config).all<{ time: string }>('SELECT time FROM events WHERE action = ? ORDER BY seq DESC LIMIT 1', action)[0]?.time;
}
