// SPDX-License-Identifier: Apache-2.0
// The state seam: every byte of state a tool reads or writes goes through here, so the same tools run under Node and
// in a Cloudflare Worker. Two parts:
//   Sql    one SQLite database. Under Node: node:sqlite at LINKEN_HOME/linken.db (600). In a Worker: the Durable Object's
//          own SQLite, through durableSql(ctx.storage).
//   Files  the files a member reads, edits or deletes by hand: voice.md, mission.json, rater.json, groups.json, the halt
//          file and the two refusal flags. Under Node: real files in LINKEN_HOME. In a Worker: rows in the same database.
// Tool-owned state (connections, events, marks, boards, the ledger) lives only in Sql. No static import, so a Worker bundle that
// imports this file does not pull in node:sqlite or node:fs.
import { LinkError } from './core.ts';

/** A value SQLite stores and returns. */
export type SqlValue = string | number | null;

/** One SQLite database. Each call runs one statement. */
export interface Sql {
  /** Runs one statement and returns its rows. */
  all<T = Record<string, SqlValue>>(query: string, ...params: SqlValue[]): T[];
  /** Runs one statement and returns nothing. */
  run(query: string, ...params: SqlValue[]): void;
  /** Runs `fn` in one transaction: every write in it lands, or none does when it throws. */
  transaction<T>(fn: () => T): T;
}

/** The files a member handles by hand. A name is relative to LINKEN_HOME, or an absolute path under Node. */
export interface Files {
  /** The file's text, or null when there is none. Any other failure throws. */
  read(name: string): string | null;
  /** Writes the file for its owner only. */
  write(name: string, text: string): void;
  /** Deletes the file. Nothing happens when there is none. */
  remove(name: string): void;
  /** Where the member finds it, for a message: a path under Node, or a place in the app. */
  where(name: string): string;
  /** The name for a file a variable such as LINKEN_RATER gives: under Node, a relative path is from the working directory. */
  named(value: string): string;
}

/** Everything a tool may read or write. */
export interface State {
  sql: Sql;
  files: Files;
}

/** What a tool's state needs from its Config. A Worker sets `state`; under Node it opens from `home`. */
export interface StateConfig {
  home: string;
  state?: State;
}

/** Thrown when stored state is not readable JSON, or not what Linken wrote. Linken stops instead of overwriting it, so nothing is lost silently. */
export class StateCorruptError extends LinkError {
  path: string;
  constructor(path: string, fix = 'Fix or delete it.', problem = 'is not readable JSON') {
    super(`${path} ${problem}. ${fix}`);
    this.path = path;
  }
}

// Schema version 4. Each statement runs on its own: a Durable Object's exec takes one at a time. Version 2 adds the
// connections and events tables (src/store.ts) and the inbox tables (src/inbox.ts). Version 3 adds the game tables
// (src/game.ts). Each owner moves a version 1 database's documents into its tables on first use (moveDocs).
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS docs (name TEXT PRIMARY KEY, body TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS ledger (seq INTEGER PRIMARY KEY AUTOINCREMENT, line TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS files (name TEXT PRIMARY KEY, text TEXT NOT NULL)',
  `CREATE TABLE IF NOT EXISTS connections (
    id INTEGER PRIMARY KEY, url TEXT NOT NULL, tier TEXT NOT NULL, reason TEXT NOT NULL, state TEXT,
    position TEXT NOT NULL, company TEXT NOT NULL, level TEXT NOT NULL, matched INTEGER NOT NULL,
    base INTEGER NOT NULL, msgs INTEGER NOT NULL, connected TEXT NOT NULL, sort TEXT NOT NULL, data TEXT NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS connections_url ON connections (url)',
  'CREATE INDEX IF NOT EXISTS connections_list ON connections (state, id, tier, reason)',
  'CREATE INDEX IF NOT EXISTS connections_level ON connections (level, state, id)',
  // Covering indexes: the summary's counts and people_suggest's ranking read these instead of the rows.
  'CREATE INDEX IF NOT EXISTS connections_counts ON connections (tier, reason, state, level)',
  'CREATE INDEX IF NOT EXISTS connections_ally ON connections (state, tier, url, base, matched, msgs, connected, sort)',
  'CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT NOT NULL, day TEXT NOT NULL, url TEXT NOT NULL, action TEXT NOT NULL, note TEXT)',
  'CREATE INDEX IF NOT EXISTS events_action ON events (action, seq)',
  'CREATE INDEX IF NOT EXISTS events_day ON events (action, day, seq)',
  'CREATE TABLE IF NOT EXISTS inbox (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, last TEXT NOT NULL, data TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS inbox_order ON inbox (last DESC, seq, id)',
  'CREATE TABLE IF NOT EXISTS inbox_marks (id TEXT PRIMARY KEY, action TEXT NOT NULL, last TEXT NOT NULL, time TEXT NOT NULL)',
  `CREATE TABLE IF NOT EXISTS game_profile (
    id INTEGER PRIMARY KEY CHECK (id = 1), hero_class TEXT NOT NULL DEFAULT 'beacon_builder',
    xp INTEGER NOT NULL DEFAULT 0, influence INTEGER NOT NULL DEFAULT 0, renown INTEGER NOT NULL DEFAULT 0,
    fellowship INTEGER NOT NULL DEFAULT 0, wit INTEGER NOT NULL DEFAULT 0, hearts INTEGER NOT NULL DEFAULT 5,
    golden_hour_until TEXT, guides_done TEXT NOT NULL DEFAULT '[]', profile_audited_at TEXT, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS game_beacons (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT NOT NULL, day TEXT NOT NULL, week TEXT NOT NULL,
    region TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, score INTEGER NOT NULL DEFAULT 0, urn TEXT)`,
  'CREATE INDEX IF NOT EXISTS game_beacons_week ON game_beacons (week, seq)',
  'CREATE INDEX IF NOT EXISTS game_beacons_region ON game_beacons (region, seq)',
  `CREATE TABLE IF NOT EXISTS game_quests (
    day TEXT NOT NULL, quest_id TEXT NOT NULL, progress INTEGER NOT NULL DEFAULT 0, target INTEGER NOT NULL,
    claimed INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY (day, quest_id))`,
  `CREATE TABLE IF NOT EXISTS game_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL,
    region TEXT NOT NULL, xp INTEGER NOT NULL, stat TEXT NOT NULL, hearts_delta INTEGER NOT NULL DEFAULT 0, detail TEXT)`,
  'CREATE INDEX IF NOT EXISTS game_events_day ON game_events (day, kind, seq)',
  'CREATE INDEX IF NOT EXISTS game_events_region ON game_events (region, seq)',
  `CREATE TABLE IF NOT EXISTS snapshot_captures (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, import_id TEXT NOT NULL, kind TEXT NOT NULL, captured_at TEXT NOT NULL, source TEXT NOT NULL,
    complete INTEGER NOT NULL, expected INTEGER NOT NULL, received INTEGER NOT NULL, observed INTEGER NOT NULL, status TEXT NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS snapshot_captures_history ON snapshot_captures (kind, status, captured_at, id)',
  'CREATE TABLE IF NOT EXISTS snapshot_rows (capture INTEGER NOT NULL, pos INTEGER NOT NULL, url TEXT NOT NULL, name TEXT, PRIMARY KEY (capture, pos))',
  'CREATE INDEX IF NOT EXISTS snapshot_rows_url ON snapshot_rows (capture, url, name)',
];

/** Creates the tables when they are missing. Safe to run on every open. */
export function migrate(sql: Sql): void {
  sql.transaction(() => {
    for (const statement of SCHEMA) sql.run(statement);
    sql.run("INSERT INTO meta (key, value) VALUES ('schema', '4') ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  });
}

/** The parts of a Durable Object's storage that durableSql uses (developers.cloudflare.com, SQLite storage API). */
export interface DurableStorage {
  sql: { exec: (query: string, ...bindings: SqlValue[]) => { toArray(): Record<string, SqlValue>[] } };
  transactionSync<T>(fn: () => T): T;
}

/**
 * A Durable Object's SQLite as Sql. Its exec refuses BEGIN and COMMIT, so a transaction is transactionSync. Call it
 * once per object, in the constructor: it creates the tables.
 */
export function durableSql(storage: DurableStorage): Sql {
  const sql: Sql = {
    all: <T>(query: string, ...params: SqlValue[]) => storage.sql.exec(query, ...params).toArray() as T[],
    run: (query, ...params) => {
      storage.sql.exec(query, ...params).toArray();
    },
    transaction: (fn) => storage.transactionSync(fn),
  };
  migrate(sql);
  return sql;
}

/** Files kept as rows of the database: a Worker has no disk. `place` names where the member sees them. */
export function sqlFiles(sql: Sql, place = 'the Linken app'): Files {
  return {
    read: (name) => sql.all<{ text: string }>('SELECT text FROM files WHERE name = ?', name)[0]?.text ?? null,
    write: (name, text) => sql.run('INSERT INTO files (name, text) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET text = excluded.text', name, text),
    remove: (name) => sql.run('DELETE FROM files WHERE name = ?', name),
    where: (name) => `${name} in ${place}`,
    named: (value) => value,
  };
}

/** A Node built-in module, loaded where it is used. Undefined outside Node. */
function builtin<T>(name: string): T {
  const module = (globalThis as { process?: { getBuiltinModule?: (name: string) => unknown } }).process?.getBuiltinModule?.(name);
  if (module === undefined) throw new LinkError(`${name} is not available here. Under a Worker, set config.state.`);
  return module as T;
}

type Fs = typeof import('node:fs');
type Path = typeof import('node:path');
type NodeSqlite = typeof import('node:sqlite');

/** The member's files in `home`, on disk. Written for the owner only: the folder 700, each file 600. */
export function nodeFiles(home: string): Files {
  const fs = builtin<Fs>('node:fs');
  const path = builtin<Path>('node:path');
  const at = (name: string) => (path.isAbsolute(name) ? name : path.join(home, name));
  return {
    read: (name) => {
      try {
        return fs.readFileSync(at(name), 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    write: (name, text) => {
      const file = at(name);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, text, { mode: 0o600 });
      fs.chmodSync(file, 0o600);
    },
    remove: (name) => fs.rmSync(at(name), { force: true }),
    where: at,
    named: (value) => path.resolve(value),
  };
}

/** node:sqlite's database as Sql. Nested transactions become savepoints. */
function nodeSql(db: InstanceType<NodeSqlite['DatabaseSync']>): Sql {
  let depth = 0;
  return {
    all: <T>(query: string, ...params: SqlValue[]) => db.prepare(query).all(...params) as T[],
    run: (query, ...params) => {
      db.prepare(query).run(...params);
    },
    transaction: (fn) => {
      const outer = depth === 0;
      const mark = `s${depth}`;
      db.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${mark}`);
      depth += 1;
      let result;
      try {
        result = fn();
      } catch (error) {
        depth -= 1;
        db.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${mark}; RELEASE ${mark}`);
        throw error;
      }
      depth -= 1;
      try {
        db.exec(outer ? 'COMMIT' : `RELEASE ${mark}`);
      } catch (error) {
        // A COMMIT that fails (a deferred constraint, say) leaves the transaction open: close it, so the next one starts clean.
        if (outer && db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
      return result;
    },
  };
}

/** The tool-owned JSON files of Linken 1.2 and earlier, and the database document each one becomes. */
const IMPORTED_DOCS: Record<string, string> = {
  'connections.json': 'connections',
  'removals.json': 'removals',
  'group-events.json': 'group-events',
  'grow-state.json': 'grow-state',
  'replies.json': 'replies',
  'inbox.json': 'inbox',
  'inbox-marks.json': 'inbox-marks',
  'post-log.json': 'post-log',
};

/**
 * Moves Linken 1.2's tool-owned files into the database, once: each JSON file becomes a document, and each ledger line
 * a ledger row. A file that is not JSON stops the move, names the file and changes nothing. Each moved file is renamed
 * to `<name>.imported`, so its content stays on disk and nothing reads it again.
 */
function importFiles(sql: Sql, home: string): void {
  const fs = builtin<Fs>('node:fs');
  const path = builtin<Path>('node:path');
  const moved: string[] = [];
  sql.transaction(() => {
    // Checked inside the write lock, so two servers opening the same folder at once move each file once.
    if (sql.all("SELECT 1 FROM meta WHERE key = 'imported'").length > 0) return;
    for (const [file, doc] of Object.entries(IMPORTED_DOCS)) {
      const at = path.join(home, file);
      if (!fs.existsSync(at)) continue;
      let body: string;
      try {
        body = JSON.stringify(JSON.parse(fs.readFileSync(at, 'utf8')));
      } catch {
        throw new StateCorruptError(at);
      }
      sql.run('INSERT INTO docs (name, body) VALUES (?, ?) ON CONFLICT (name) DO NOTHING', doc, body);
      moved.push(at);
    }
    const ledger = path.join(home, 'ledger.jsonl');
    if (fs.existsSync(ledger)) {
      for (const line of fs.readFileSync(ledger, 'utf8').split('\n')) if (line !== '') sql.run('INSERT INTO ledger (line) VALUES (?)', line);
      moved.push(ledger);
    }
    sql.run("INSERT INTO meta (key, value) VALUES ('imported', ?)", new Date().toISOString());
  });
  for (const at of moved) fs.renameSync(at, `${at}.imported`);
}

const opened = new Map<string, { state: State; ino: number; close: () => void }>();

/**
 * The state for a home folder under Node: LINKEN_HOME/linken.db and the files beside it. One open database per
 * folder, reopened when its file was replaced or deleted. An open that fails closes what it opened and caches nothing,
 * so the next call tries again: a member who fixes a corrupt 1.2 file needs no restart.
 */
export function nodeState(home: string): State {
  const fs = builtin<Fs>('node:fs');
  const path = builtin<Path>('node:path');
  const file = path.join(home, 'linken.db');
  const known = opened.get(home);
  const ino = fs.existsSync(file) ? fs.statSync(file).ino : -1;
  if (known && known.ino === ino) return known.state;
  known?.close();
  opened.delete(home);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const { DatabaseSync } = builtin<NodeSqlite>('node:sqlite');
  const db = new DatabaseSync(file);
  try {
    fs.chmodSync(file, 0o600);
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA journal_mode = WAL');
    const sql = nodeSql(db);
    migrate(sql);
    importFiles(sql, home);
    const state = { sql, files: nodeFiles(home) };
    opened.set(home, { state, ino: fs.statSync(file).ino, close: () => db.close() });
    return state;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** The state a tool uses: the Worker's when the Config carries one, otherwise the home folder's under Node. */
export function stateOf(config: StateConfig): State {
  return config.state ?? nodeState(config.home);
}

/** Closes the database open for `home`, if any. Windows will not delete a folder while a file in it is open. */
export function closeState(home: string): void {
  opened.get(home)?.close();
  opened.delete(home);
}

/** Where the database is, for a message: its path under Node, or the app when a Worker carries the state. */
export function storeWhere(config: StateConfig): string {
  return config.state ? 'the Linken app' : builtin<Path>('node:path').join(config.home, 'linken.db');
}

/** The member's files alone. Under Node this opens no database, so reading voice.md or the halt file writes nothing. */
export function filesOf(config: StateConfig): Files {
  return config.state?.files ?? nodeFiles(config.home);
}

/** What a member can do about a bad record: they cannot edit a database row by hand. */
export const RECORD_FIX = 'Linken changed nothing. Delete that record to start it over, or restore linken.db from a backup.';

/** A stored document, parsed; `missing()` when there is none. A body that is not JSON throws, naming the document. */
export function readDoc<T>(config: StateConfig, name: string, missing: () => T): T {
  const row = stateOf(config).sql.all<{ body: string }>('SELECT body FROM docs WHERE name = ?', name)[0];
  if (row === undefined) return missing();
  try {
    return JSON.parse(row.body) as T;
  } catch {
    throw new StateCorruptError(`The "${name}" record in ${storeWhere(config)}`, RECORD_FIX);
  }
}

/** A meta value, or undefined when the key is not set. */
export const metaOf = (sql: Sql, key: string) => sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0]?.value;

/** Sets a meta value; undefined deletes the key. */
export function setMeta(sql: Sql, key: string, value: string | undefined): void {
  if (value === undefined) sql.run('DELETE FROM meta WHERE key = ?', key);
  else sql.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);
}

/** The meta key that is set while an export load replaces the stored connections and inbox rows (src/load.ts). */
export const SAVING = 'load_saving';

/** Throws a LinkError while an export load replaces the stored rows, so no tool reads or marks a half-replaced table. */
export function refuseWhileSaving(sql: Sql): void {
  const saving = metaOf(sql, SAVING);
  if (saving === undefined) return;
  let where = '';
  try {
    const { done, total } = JSON.parse(saving) as { done: number; total: number };
    where = `: ${done} of ${total} rows`;
  } catch {
    where = '';
  }
  throw new LinkError(`Linken is saving a newly loaded export${where}. Call this tool again in a moment. If this stays, open the Linken app, or run archive_load again, to finish the load.`);
}

/** Rows per insert statement. */
export const BATCH = 500;

/**
 * Runs an insert once for each BATCH rows: ?1 is the batch as one JSON string, ?2 how many rows came before it. A
 * Durable Object refuses a string over 8 MB (developers.cloudflare.com/durable-objects/platform/limits, read
 * 2026-12-07), so one string for a whole export would cap its size. A batch of the 5,000-row test export
 * (tests/big-export.ts) is under 300 KB. An inbox thread keeps 3 messages of at most 1,500 characters (src/inbox.ts).
 */
export function insertBatches(sql: Sql, insert: string, rows: unknown[]): void {
  for (let at = 0; at < rows.length; at += BATCH) sql.run(insert, JSON.stringify(rows.slice(at, at + BATCH)), at);
}

/**
 * The database, after moving version 1 documents into the tables that replaced them, once: each document present is
 * parsed, handed to its mover inside one transaction, then deleted. A document that is not readable JSON, or that its
 * mover refuses by returning false, throws StateCorruptError naming the record and which it was, and nothing moves.
 */
export function moveDocs(config: StateConfig, movers: Record<string, (sql: Sql, value: unknown) => boolean>): Sql {
  const { sql } = stateOf(config);
  const names = Object.keys(movers);
  const present = `SELECT name, body FROM docs WHERE name IN (${names.map(() => '?').join(', ')}) ORDER BY name`;
  if (sql.all(present, ...names).length === 0) return sql;
  sql.transaction(() => {
    for (const { name, body } of sql.all<{ name: string; body: string }>(present, ...names)) {
      const record = `The "${name}" record in ${storeWhere(config)}`;
      let value: unknown;
      try {
        value = JSON.parse(body);
      } catch {
        throw new StateCorruptError(record, RECORD_FIX);
      }
      if (value === null || !movers[name](sql, value)) throw new StateCorruptError(record, RECORD_FIX, 'does not hold what Linken 1.2 wrote');
      sql.run('DELETE FROM docs WHERE name = ?', name);
    }
  });
  return sql;
}

/** Stores a document, replacing the one of that name. */
export function writeDoc(config: StateConfig, name: string, value: unknown): void {
  stateOf(config)
    .sql.run('INSERT INTO docs (name, body) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET body = excluded.body', name, JSON.stringify(value));
}

/** Appends one ledger line. The ledger is never rewritten. */
export function appendLedgerLine(config: StateConfig, line: string): void {
  stateOf(config).sql.run('INSERT INTO ledger (line) VALUES (?)', line);
}

/** The last `count` ledger lines, oldest first; every line when `count` is omitted. */
export function ledgerLines(config: StateConfig, count?: number): string[] {
  const { sql } = stateOf(config);
  const rows =
    count === undefined
      ? sql.all<{ line: string }>('SELECT line FROM ledger ORDER BY seq')
      : sql.all<{ line: string }>('SELECT line FROM (SELECT seq, line FROM ledger ORDER BY seq DESC LIMIT ?) ORDER BY seq', count);
  return rows.map((row) => row.line);
}
