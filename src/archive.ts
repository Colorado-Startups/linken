// SPDX-License-Identifier: Apache-2.0
// archive_load: reads a LinkedIn data export (the .zip or the unpacked folder) once, parses it (src/export.ts) and loads
// it (src/load.ts): every connection rated, its level and ally matches with it, and the threads waiting on the member,
// as rows of LINKEN_HOME/linken.db (600). It reads local files only. A re-load keeps the owner's marks and states by URL.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { LinkError, type Config } from './core.ts';
import { parseExport, readsFile } from './export.ts';
import { loadParsed } from './load.ts';
import { snapshotCaptureOf } from './snapshots.ts';
import { readZip, safeParts, unpackZip, type Zip } from './zip.ts';

type Env = Record<string, string | undefined>;

const MISSING_CONNECTIONS = 'The export has no Connections.csv. Request the full archive at linkedin.com/mypreferences/d/download-my-data.';
const ambiguousConnections = (paths: string[]) =>
  new LinkError(`The export holds more than one Connections.csv (${[...paths].sort().join(', ')}). Keep only one Connections.csv or request a fresh export from LinkedIn. Nothing changed.`);

/** Every non-directory zip entry whose basename matches connections.csv (case-insensitive), as normalized relative paths. */
function zipConnectionEntries(zip: Zip): string[] {
  const found: string[] = [];
  for (const entry of zip.entries) {
    if (entry.directory) continue;
    const parts = safeParts(entry.name);
    if (parts.length > 0 && parts.at(-1)!.toLowerCase() === 'connections.csv') found.push(parts.join('/'));
  }
  return found;
}

/** Every file under `dir`, keyed by lower-cased base name (first found wins), plus every Connections.csv path found. */
function walk(dir: string, root = dir, found: Map<string, string> = new Map(), connections: string[] = []): { files: Map<string, string>; connections: string[] } {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walk(path, root, found, connections);
    else {
      const lower = entry.name.toLowerCase();
      if (lower === 'connections.csv') connections.push(relative(root, path).replaceAll('\\', '/'));
      if (!found.has(lower)) found.set(lower, path);
    }
  }
  return { files: found, connections };
}

/** The folder that holds the export: `path` itself, or LINKEN_HOME/archive with the zip unpacked into it (src/zip.ts). */
function exportDir(path: string, config: Config): string {
  if (!existsSync(path)) throw new LinkError(`Nothing at ${path}. Give the path to the export .zip or its unpacked folder.`);
  if (!statSync(path).isFile()) return path;
  const dir = join(config.home, 'archive');
  mkdirSync(config.home, { recursive: true, mode: 0o700 });
  const zip = readZip(path);
  if (zip.entries.some((entry) => entry.link)) throw new LinkError('The zip holds a symbolic link. Linken will not unpack it. Request a fresh export from LinkedIn.');
  const connectionEntries = zipConnectionEntries(zip);
  if (connectionEntries.length > 1) throw ambiguousConnections(connectionEntries);
  if (connectionEntries.length === 0) throw new LinkError(MISSING_CONNECTIONS);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { mode: 0o700 });
  unpackZip(zip, dir);
  return dir;
}

/**
 * Reads the export at `input.path` once: rates every connection, stores the connections and the waiting message
 * threads, and returns the counts by tier and reason and the export's date range.
 */
export async function archiveLoad(input: { path: string; snapshot?: { capturedAt: string; complete: boolean } }, config: Config, env: Env): Promise<Record<string, unknown>> {
  const snapshot = snapshotCaptureOf(input.snapshot);
  const walked = walk(exportDir(input.path, config));
  if (walked.connections.length > 1) throw ambiguousConnections(walked.connections);
  const files = [...walked.files].filter(([name]) => readsFile(name));
  const parsed = parseExport(new Map(files.map(([name, path]) => [name, readFileSync(path, 'utf8')])), env.LINKEN_OWNER_URL);
  const saved = loadParsed(config, env, parsed, snapshot ? { snapshot } : undefined);
  return {
    connections: saved.connections, by_tier: saved.by_tier, by_reason: saved.by_reason, from: parsed.from, to: parsed.to,
    owner_found: parsed.owner_found, inbox_waiting: saved.inbox_waiting, ...(parsed.note ? { note: parsed.note } : {}), ...(saved.snapshot ? { snapshot: saved.snapshot } : {}),
  };
}
