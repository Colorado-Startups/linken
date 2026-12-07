// SPDX-License-Identifier: Apache-2.0
// The stored connections: the `connections` document (src/state.ts), which archive_load writes and the connections and
// inbox tools read. A leaf under rater.ts, so archive, inbox and connections need not import each other.
import { LinkError, type Config } from './core.ts';
import type { Row } from './rater.ts';
import { readDoc, writeDoc } from './state.ts';

export { StateCorruptError } from './state.ts';

/** One stored connection: the export's fields, its signals, the owner's mark and state, and its tier and reason. */
export interface Connection extends Row {
  state?: 'removed' | 'skipped';
  note?: string;
  tier: string;
  reason: string;
}

/** The stored connections. None loaded yet throws a LinkError that names the fix. */
export function readConnections(config: Config): Connection[] {
  return readDoc<Connection[]>(config, 'connections', () => {
    throw new LinkError('No connections loaded yet. Run archive_load with the path to your LinkedIn data export first.');
  });
}

/** Whether any connections are loaded. */
export function hasConnections(config: Config): boolean {
  return readDoc<Connection[] | null>(config, 'connections', () => null) !== null;
}

/** Replaces the stored connections. */
export function writeConnections(config: Config, rows: Connection[]): void {
  writeDoc(config, 'connections', rows);
}
