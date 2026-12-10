// SPDX-License-Identifier: Apache-2.0
// The host transport: a desktop app (Linken Pro) that holds the token and shows the Publish window, reached over the
// local socket named in LINKEN_HOST (a Unix socket path, or a Windows named pipe such as \\.\pipe\linken-host). The
// host runs the trusted helper's own code (trusted/linken-linkedin.mjs `run`), so its answer and exit code mean what
// the helper's do. Like the helper command, the host is the only side that holds the token: none crosses this socket.
//
// One request and one answer per connection, each one line of JSON:
//
// | Request                                    | Answer                                   | The host                       |
// | {"v":1,"op":"send","spec":{...}}           | {"exit":0,"result":{status,headers,body}} | sends it; a write waits for Publish |
// | {"v":1,"op":"preview","spec":{...}}        | {"exit":0} or {"exit":3,...}              | dry run: shows a write in the Publish window, sends nothing |
// | {"v":1,"op":"stored"}                      | {"stored_at":"2026-12-07T10:00:00Z"} or null | says when the member stored the token |
//
// A failure answer is {"exit":2..5,"result":{"error":"..."}}, as the helper's exit codes and stdout.
import { connect } from 'node:net';
import { LinkError, type HelperResult, type Spec, type Transport } from './core.ts';
import { helperExit, refuseToken, type StoredAt } from './linkedin.ts';

/** Version of the one-line protocol above. */
export const HOST_PROTOCOL = 1;
/** How long to wait for an answer: the Publish window's 120 seconds, LinkedIn's 30, and room for an upload. */
const ANSWER_MS = 180_000;
/** The longest answer read, in characters. A post's result is a few KB. */
const ANSWER_LIMIT = 8 * 1024 * 1024;

const HOST_CLOSED = 'The Linken app is not open, so nothing was sent. Open Linken, then ask again.';
/** After the request went out, the app may have sent it: never say nothing was sent. */
const HOST_LOST = 'The Linken app closed before it answered. If this was a post, check the profile before trying again.';
const HOST_NO_TOKEN = "The Linken app has no LinkedIn token stored. Open Linken and store one from LinkedIn's Token Generator (about 1 minute).";

type Env = Record<string, string | undefined>;
type Answer = { exit?: unknown; result?: unknown; stored_at?: unknown };

/** Sends one request line to the host at `address` and resolves its one answer line, parsed. */
export function hostRequest(address: string, request: Record<string, unknown>, waitMs = ANSWER_MS): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const socket = connect({ path: address });
    let text = '';
    let settled = false;
    let connected = false;
    const settle = (work: () => void) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      work();
    };
    const parse = (line: string) => {
      try {
        const answer = JSON.parse(line) as unknown;
        if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) throw new Error('not an object');
        resolve(answer as Answer);
      } catch {
        reject(new LinkError('The Linken app gave an answer Linken could not read. Update Linken and the app to the same release.'));
      }
    };
    socket.setEncoding('utf8');
    socket.setTimeout(waitMs, () =>
      settle(() => reject(new LinkError('The Linken app did not answer in time. If this was a post, check the profile before trying again.'))),
    );
    socket.on('connect', () => {
      connected = true;
      socket.write(`${JSON.stringify({ v: HOST_PROTOCOL, ...request })}\n`);
    });
    socket.on('data', (chunk: string) => {
      text += chunk;
      const end = text.indexOf('\n');
      if (end >= 0) settle(() => parse(text.slice(0, end)));
      else if (text.length > ANSWER_LIMIT) settle(() => reject(new LinkError('The Linken app sent an answer too large to read.')));
    });
    socket.on('end', () =>
      settle(() => {
        if (text === '') return reject(new LinkError(HOST_LOST));
        let answer: unknown;
        try {
          answer = JSON.parse(text);
        } catch {
          return reject(new LinkError(HOST_LOST));
        }
        if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) {
          return reject(new LinkError('The Linken app gave an answer Linken could not read. Update Linken and the app to the same release.'));
        }
        resolve(answer as Answer);
      }),
    );
    socket.on('error', (error: NodeJS.ErrnoException) => {
      // Only a failure to connect proves nothing was sent; any failure after that may follow a send.
      const message = connected
        ? HOST_LOST
        : ['ENOENT', 'ECONNREFUSED'].includes(error.code ?? '')
          ? HOST_CLOSED
          : `Could not reach the Linken app (${error.code ?? 'error'}), so nothing was sent. Open Linken, then ask again.`;
      settle(() => reject(new LinkError(message)));
    });
  });
}

/** The answer's exit code mapped as the helper's, with the host's own words for a missing token. */
function hostExit(answer: Answer, spec: Spec): HelperResult {
  const code = typeof answer.exit === 'number' ? answer.exit : null;
  if (code === 4) throw new LinkError(HOST_NO_TOKEN, undefined, 'TOKEN_MISSING');
  const result = answer.result !== null && typeof answer.result === 'object' ? (answer.result as Record<string, unknown>) : {};
  if (code === null || ![0, 2, 3, 5].includes(code)) {
    const what = code === null ? 'with no exit code' : `with exit code ${code}`;
    throw new LinkError(`The Linken app gave an answer ${what}. Update Linken and the app to the same release.`);
  }
  return helperExit(code, result, spec);
}

/**
 * The transport for a host app at `address`. A live call sends each spec and waits for the host's answer. In a dry
 * run, `preview` shows each write (any method but GET) in the host's Publish window and sends nothing; a Cancel there
 * stops the tool as it would live. Like helperTransport, it refuses while `env`, the server's own environment, holds
 * the token.
 */
export function hostTransport(address: string, env: Env = process.env): Transport {
  const transport: Transport = async (spec) => {
    refuseToken(env);
    return hostExit(await hostRequest(address, { op: 'send', spec }), spec);
  };
  transport.preview = async (spec) => {
    refuseToken(env);
    if (spec.method === 'GET') return;
    const answer = await hostRequest(address, { op: 'preview', spec });
    if (answer.exit !== 0) hostExit(answer, spec);
  };
  return transport;
}

/** When the member stored the token, as the host says; null when it cannot say or is closed. */
export function hostStoredAt(address: string): StoredAt {
  return async () => {
    try {
      const { stored_at: at } = await hostRequest(address, { op: 'stored' }, 5_000);
      const date = typeof at === 'string' ? new Date(at) : null;
      return date && !Number.isNaN(date.getTime()) ? date : null;
    } catch {
      return null;
    }
  };
}
