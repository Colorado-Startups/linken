#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Host-agnostic Linken CLI entry. A source checkout runs `node src/cli.ts`; an installed package exposes `linken`, `linken serve`, `linken ui`, `--version`, and `--help`.
import { readFileSync, realpathSync } from 'node:fs';
import { configFrom } from './core.ts';
import { startServer } from './server.ts';
import { startUiServer } from './ui.ts';

const HELP = `Linken: host-agnostic LinkedIn MCP server & tools (Node >= 26)

Usage:
  linken              Start the MCP server over stdio
  linken serve        Start the MCP server over stdio
  linken ui [--port]  Start the local Linken 3D Studio HUD (default port 4173)
  linken --version    Print the installed version
  linken --help       Show this help table`;

/** Parses optional `--port <number>` from CLI args. */
function parsePort(args: string[]): number {
  const idx = args.indexOf('--port');
  if (idx < 0 || !args[idx + 1]) return 4173;
  const parsed = Number(args[idx + 1]);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : 4173;
}

/** Reads the package version from package.json beside src/. */
export function readPackageVersion(): string {
  const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
  return (JSON.parse(raw) as { version: string }).version;
}

/** Executes one CLI invocation; returns exit code (or null when server/HUD keeps running). */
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
  if (cmd === 'ui') {
    const hud = await startUiServer({ config: configFrom(process.env), env: process.env, port: parsePort(argv.slice(1)) });
    io.out(`Linken 3D Studio HUD listening at ${hud.url}`);
    return null;
  }
  io.err(`Unknown command "${cmd}". Run "linken --help" for usage.`);
  return 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const code = await runCli(process.argv.slice(2));
  if (code !== null) process.exitCode = code;
}
