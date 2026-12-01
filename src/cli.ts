#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Host-agnostic Linken CLI entry (`npx linken` / `linken serve` / `--version` / `--help`).
import { readFileSync, realpathSync } from 'node:fs';
import { startServer } from './server.ts';

const HELP = `Linken: host-agnostic LinkedIn MCP server & tools (Node >= 26)

Usage:
  linken              Start the MCP server over stdio
  linken serve        Start the MCP server over stdio
  linken --version    Print the installed version
  linken --help       Show this help table`;

/** Reads the package version from package.json beside src/. */
export function readPackageVersion(): string {
  const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
  return (JSON.parse(raw) as { version: string }).version;
}

/** Executes one CLI invocation; returns exit code (or null when stdio server keeps running). */
export async function runCli(
  argv: string[],
  io: { out: (s: string) => void; err: (s: string) => void } = { out: console.log, err: console.error },
): Promise<number | null> {
  const cmd = argv[0];
  if (cmd === '--version' || cmd === '-v') {
    io.out(readPackageVersion());
    return 0;
  }
  if (cmd === '--help' || cmd === '-h') {
    io.out(HELP);
    return 0;
  }
  if (!cmd || cmd === 'serve') {
    await startServer(process.env);
    return null;
  }
  io.err(`Unknown command "${cmd}". Run "linken --help" for usage.`);
  return 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const code = await runCli(process.argv.slice(2));
  if (code !== null) process.exitCode = code;
}
