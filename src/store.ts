// SPDX-License-Identifier: Apache-2.0
// The stored connections: LINKEN_HOME/connections.json, which archive_load writes and the connections and inbox tools
// read, and writeJson, which writes every owner-only JSON file. A leaf under rater.ts, so archive, inbox and
// connections need not import each other.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LinkError, type Config } from './core.ts';
import type { Row } from './rater.ts';

/** One stored connection: the export's fields, its signals, the owner's mark and state, and its tier and reason. */
export interface Connection extends Row {
  state?: 'removed' | 'skipped';
  note?: string;
  tier: string;
  reason: string;
}

/** The path of the stored connections, LINKEN_HOME/connections.json. */
export const connectionsFile = (config: Config) => join(config.home, 'connections.json');

/** Thrown when an existing Linken state JSON file cannot be read or parsed as JSON, preventing silent state loss. */
export class StateCorruptError extends LinkError {
  path: string;
  constructor(path: string) {
    super(`${path} is not readable JSON. Fix or delete it.`);
    this.path = path;
  }
}

/** The stored connections: ENOENT throws a setup LinkError; corrupt JSON throws StateCorruptError. */
export function readConnections(config: Config): Connection[] {
  const path = connectionsFile(config);
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new LinkError('No connections loaded yet. Run archive_load with the path to your LinkedIn data export first.');
    }
    throw new StateCorruptError(path);
  }
  try {
    return JSON.parse(raw) as Connection[];
  } catch {
    throw new StateCorruptError(path);
  }
}

/** Writes JSON for the owner only (600), through a temp file and a rename, so a crash never leaves half a file. */
export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}

/** Reads JSON. Only a missing file gives `missing()`: a corrupt one throws StateCorruptError naming the file. */
export function readJson<T>(path: string, missing: () => T): T {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return missing();
    throw new StateCorruptError(path);
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new StateCorruptError(path);
  }
}
