// SPDX-License-Identifier: Apache-2.0
// archive_load: reads a LinkedIn data export (the .zip or the unpacked folder) once, parses it (src/export.ts) and loads
// it (src/load.ts): every connection rated, its level and ally matches with it, and the threads waiting on the member,
// as rows of LINKEN_HOME/linken.db (600). It reads local files only. A re-load keeps the owner's marks and states by URL.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { LinkError, type Config } from './core.ts';
import { parseExport, readsFile } from './export.ts';
import { loadParsed } from './load.ts';
import { snapshotCaptureOf } from './snapshots.ts';
import { readZip, unpackZip } from './zip.ts';

type Env = Record<string, string | undefined>;

/** Every file under `dir`, keyed by lower-cased base name; the first found wins. */
function walk(dir: string, found: Map<string, string> = new Map()): Map<string, string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walk(path, found);
    else if (!found.has(entry.name.toLowerCase())) found.set(entry.name.toLowerCase(), path);
  }
  return found;
}

/** The folder that holds the export: `path` itself, or LINKEN_HOME/archive with the zip unpacked into it (src/zip.ts). */
function exportDir(path: string, config: Config): string {
  if (!existsSync(path)) throw new LinkError(`Nothing at ${path}. Give the path to the export .zip or its unpacked folder.`);
  if (!statSync(path).isFile()) return path;
  const dir = join(config.home, 'archive');
  mkdirSync(config.home, { recursive: true, mode: 0o700 });
  const zip = readZip(path);
  if (zip.entries.some((entry) => entry.link)) throw new LinkError('The zip holds a symbolic link. Linken will not unpack it. Request a fresh export from LinkedIn.');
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
  const files = [...walk(exportDir(input.path, config))].filter(([name]) => readsFile(name));
  const parsed = parseExport(new Map(files.map(([name, path]) => [name, readFileSync(path, 'utf8')])), env.LINKEN_OWNER_URL);
  const saved = loadParsed(config, env, parsed, snapshot ? { snapshot } : undefined);
  return {
    connections: saved.connections, by_tier: saved.by_tier, by_reason: saved.by_reason, from: parsed.from, to: parsed.to,
    owner_found: parsed.owner_found, inbox_waiting: saved.inbox_waiting, ...(parsed.note ? { note: parsed.note } : {}), ...(saved.snapshot ? { snapshot: saved.snapshot } : {}),
  };
}
