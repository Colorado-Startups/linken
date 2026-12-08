// SPDX-License-Identifier: Apache-2.0
// What every other module shares and nothing here imports from src/: the LinkError type, the Config the server reads
// from its environment, childEnv (the minimal environment of every process the server starts) and the shapes of a
// request to the helper and its result. A leaf: it imports only a type from src/, so no module cycles back through it.
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { State } from './state.ts';

/** The only variables a process the server starts gets from it. Never the token, NODE_OPTIONS, BASH_ENV or ENV. */
const CHILD_ENV = ['HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR'];

export type LinkErrorCode = 'TOKEN_MISSING' | 'TOKEN_INVALID' | 'TOKEN_IN_ENV' | 'HELPER_ERROR' | 'API_ERROR' | 'HALTED';

/** A failure whose message is safe to show and names the fix. `status` is LinkedIn's HTTP status, when there was one. */
export class LinkError extends Error {
  status: number | undefined;
  code: LinkErrorCode | undefined;

  constructor(message: string, status?: number, code?: LinkErrorCode) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** What the server reads from its environment. None of it is a secret. */
export interface Config {
  /** LINKEN_HELPER_CMD: the command that runs the trusted helper, as a JSON array of strings. */
  helper: string | undefined;
  /** LINKEN_HOST: the local socket of a host app that holds the token and shows Publish (src/host.ts). Wins over helper. */
  host?: string;
  /** LINKEN_DRY_RUN=1: no helper call and no ledger line. */
  dryRun: boolean;
  /** LINKEN_HOME, default ~/.linken: the folder that holds the database and the member's own files. */
  home: string;
  /** LINKEN_GATES: the pre-publish gate commands, as a JSON array of argument arrays (src/gates.ts). */
  gates: string | undefined;
  /** LINKEN_GATE_TOOL_PREFIX, default mcp__linken__: what a gate sees before the tool's name. */
  gatePrefix: string;
  /** Where the tools keep their state. A Worker sets it; under Node it opens from `home` (src/state.ts). */
  state?: State;
  /**
   * The most connection rows one call may rework after the rules change, for a host with a CPU limit per request (a
   * Worker). The call that reaches it says how far it got, and the next call goes on. Unset under Node: no limit.
   */
  rowsPerCall?: number;
}

/** The Config an environment describes: each LINK_ variable, with the defaults for the ones that are unset. */
export function configFrom(env: Record<string, string | undefined>): Config {
  return {
    helper: env.LINKEN_HELPER_CMD || undefined,
    host: env.LINKEN_HOST || undefined,
    dryRun: env.LINKEN_DRY_RUN === '1',
    home: env.LINKEN_HOME || join(homedir(), '.linken'),
    gates: env.LINKEN_GATES || undefined,
    gatePrefix: env.LINKEN_GATE_TOOL_PREFIX ?? 'mcp__linken__',
  };
}

/** One request for the helper: where it goes, the headers a caller may set, and a JSON body or a file to upload. */
export interface Spec {
  method: 'GET' | 'POST' | 'PUT';
  url: string;
  headers: Record<string, string>;
  json?: unknown;
  /** Absolute path of the file a PUT uploads. The helper reads it. */
  file?: string;
}

/** What the helper returns for a request it sent, whatever the HTTP status. */
export interface HelperResult {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

/**
 * Sends one spec and returns LinkedIn's answer, or throws a LinkError when nothing came back. A transport with
 * `preview` (a host app's) shows a dry run's writes to the member before the dry run reports them, and sends nothing.
 */
export type Transport = ((spec: Spec) => Promise<HelperResult>) & { preview?: (spec: Spec) => Promise<void> };

/**
 * The environment of every process the server starts, the helper command and each gate: the CHILD_ENV variables that
 * `env` (the server's own environment) has, and nothing else. tests/child-env.test.ts checks every call site in src/.
 */
export function childEnv(env: Record<string, string | undefined>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const name of CHILD_ENV) {
    const value = env[name];
    if (value !== undefined) kept[name] = value;
  }
  return kept;
}

