// SPDX-License-Identifier: Apache-2.0
// The host transport (src/host.ts): a fake host app on a local socket stands in for Linken Pro. One request line and
// one answer line per connection; the exit codes mean what the helper's do; a dry run previews writes and sends
// nothing; the token never crosses the socket, and with the token in the server's environment nothing connects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { LinkError, type Spec } from '../src/core.ts';
import { hostRequest, hostStoredAt, hostTransport } from '../src/host.ts';
import { liveConfig, tempDir } from './fake-linkedin.ts';
import { call } from './rpc.ts';

const SPEC: Spec = { method: 'POST', url: 'https://api.linkedin.com/rest/posts', headers: {}, json: { commentary: 'Hello' } };
const WHERE = 'POST api.linkedin.com/rest/posts';

type Request = Record<string, unknown>;
type Reply = (request: Request) => unknown;

/** A socket address for this OS: a named pipe on Windows, a path in a fresh folder elsewhere. */
function address(): string {
  return process.platform === 'win32' ? `\\\\.\\pipe\\linken-test-${randomUUID()}` : join(tempDir(), 'host.sock');
}

/** A fake host at a fresh address: it records each request and answers with `reply`'s value as one line. */
async function fakeHost(reply: Reply): Promise<{ path: string; seen: Request[]; close: () => Promise<void> }> {
  const path = address();
  const seen: Request[] = [];
  const server: Server = createServer((socket) => {
    let text = '';
    socket.setEncoding('utf8');
    socket.on('error', () => {}); // The client may hang up first, as with an answer too large to read.
    socket.on('data', (chunk: string) => {
      text += chunk;
      const end = text.indexOf('\n');
      if (end < 0) return;
      const request = JSON.parse(text.slice(0, end)) as Request;
      seen.push(request);
      const answer = reply(request);
      socket.end(typeof answer === 'string' ? answer : `${JSON.stringify(answer)}\n`);
    });
  });
  await new Promise<void>((done) => server.listen(path, done));
  return { path, seen, close: () => new Promise<void>((done) => server.close(() => done())) };
}

/** The message of the LinkError that `promise` rejects with. */
async function failure(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(() => null, (thrown: unknown) => thrown);
  assert.ok(error instanceof LinkError, `expected a LinkError, got ${String(error)}`);
  return error.message;
}

test('send: one versioned request line out, and the result of exit 0 comes back', async () => {
  const host = await fakeHost(() => ({ exit: 0, result: { status: 201, headers: { 'x-restli-id': 'urn:li:share:1' }, body: null } }));
  try {
    assert.deepEqual(await hostTransport(host.path, {})(SPEC), { status: 201, headers: { 'x-restli-id': 'urn:li:share:1' }, body: null });
    assert.deepEqual(host.seen, [{ v: 1, op: 'send', spec: SPEC }]);
  } finally {
    await host.close();
  }
});

test('each exit code becomes the helper\'s error, with the host\'s words for a missing token', async () => {
  const cases: [unknown, string][] = [
    [{ exit: 2, result: { error: 'host not allowed' } }, `The LinkedIn helper refused ${WHERE}: host not allowed.`],
    [{ exit: 3, result: { error: 'not approved' } }, 'You cancelled in the approval dialog. Nothing was sent.'],
    [{ exit: 4, result: { error: 'no token' } }, "The Linken app has no LinkedIn token stored. Open Linken and store one from LinkedIn's Token Generator (about 1 minute)."],
    [{ exit: 5, result: { error: 'network error' } }, `Could not reach LinkedIn (${WHERE}). Check the network. If this was the post itself, check the profile before trying again.`],
    [{ result: {} }, 'The Linken app gave an answer with no exit code. Update Linken and the app to the same release.'],
    [{ exit: 7, result: {} }, 'The Linken app gave an answer with exit code 7. Update Linken and the app to the same release.'],
    ['not json\n', 'The Linken app gave an answer Linken could not read. Update Linken and the app to the same release.'],
  ];
  for (const [answer, message] of cases) {
    const host = await fakeHost(() => answer);
    try {
      assert.equal(await failure(hostTransport(host.path, {})(SPEC)), message);
    } finally {
      await host.close();
    }
  }
});

test('a closed app is an error that says to open it; nothing was sent', async () => {
  assert.equal(await failure(hostTransport(address(), {})(SPEC)), 'The Linken app is not open, so nothing was sent. Open Linken, then ask again.');
});

test('an app that drops the line after the request never says nothing was sent', async () => {
  const path = address();
  const server = createServer((socket) => socket.once('data', () => socket.destroy()));
  await new Promise<void>((done) => server.listen(path, done));
  try {
    assert.equal(await failure(hostTransport(path, {})(SPEC)), 'The Linken app closed before it answered. If this was a post, check the profile before trying again.');
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('an answer split across chunks is read whole; one past the limit is refused', async () => {
  const result = { status: 201, headers: {}, body: { text: 'x'.repeat(200_000) } };
  const path = address();
  const server = createServer((socket) =>
    socket.once('data', () => {
      const line = `${JSON.stringify({ exit: 0, result })}\n`;
      socket.write(line.slice(0, 10));
      setTimeout(() => socket.end(line.slice(10)), 20);
    }),
  );
  await new Promise<void>((done) => server.listen(path, done));
  try {
    assert.deepEqual(await hostTransport(path, {})(SPEC), result);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
  const big = await fakeHost(() => `{"exit":0,"result":"${'x'.repeat(9 * 1024 * 1024)}`);
  try {
    assert.equal(await failure(hostTransport(big.path, {})(SPEC)), 'The Linken app sent an answer too large to read.');
  } finally {
    await big.close();
  }
});

test('a host that never answers times out with an error', async () => {
  const path = address();
  const server = createServer((socket) => socket.resume());
  await new Promise<void>((done) => server.listen(path, done));
  try {
    assert.match(await failure(hostRequest(path, { op: 'send', spec: SPEC }, 50)), /did not answer in time/);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('with the token in the server environment, the transport refuses before it connects', async () => {
  const host = await fakeHost(() => ({ exit: 0, result: { status: 200, headers: {}, body: null } }));
  try {
    const env = { LINKEDIN_ACCESS_TOKEN: 'fake-token-for-tests' };
    assert.match(await failure(hostTransport(host.path, env)(SPEC)), /must not hold the token/);
    assert.match(await failure(hostTransport(host.path, env).preview!(SPEC)), /must not hold the token/);
    assert.deepEqual(host.seen, []);
  } finally {
    await host.close();
  }
});

test('LINKEN_HOST: a dry-run post shows in the Publish window and sends nothing; a read is never previewed', async () => {
  const host = await fakeHost((request) => (request.op === 'preview' ? { exit: 0 } : { exit: 5, result: { error: 'sent' } }));
  try {
    const config = { ...liveConfig(), dryRun: true, host: host.path };
    const result = await call(config, undefined, 'post_publish', { text: 'Hello from a dry run' }, { PATH: process.env.PATH });
    assert.notEqual(result.isError, true, result.content[0].text);
    assert.deepEqual(host.seen.map((request) => request.op), ['preview'], 'one preview, no send, and the userinfo read stayed local');
    const spec = host.seen[0].spec as Spec;
    assert.equal(spec.method, 'POST');
    assert.equal(new URL(spec.url).pathname, '/rest/posts');
    assert.equal((spec.json as { commentary: string }).commentary, 'Hello from a dry run');
    assert.ok(JSON.parse(result.content[0].text).requests.length >= 2);
  } finally {
    await host.close();
  }
});

test('LINKEN_HOST: Cancel in a dry run stops the tool as it would live', async () => {
  const host = await fakeHost(() => ({ exit: 3, result: { error: 'not approved' } }));
  try {
    const config = { ...liveConfig(), dryRun: true, host: host.path };
    const result = await call(config, undefined, 'post_publish', { text: 'Hello' }, { PATH: process.env.PATH });
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, 'You cancelled in the approval dialog. Nothing was sent.');
  } finally {
    await host.close();
  }
});

test('LINKEN_HOST: linken_status goes through the host and dates the token from it', async () => {
  const stored = new Date(Date.now() - 10 * 86_400_000);
  const host = await fakeHost((request) =>
    request.op === 'stored'
      ? { stored_at: stored.toISOString() }
      : { exit: 0, result: { status: 200, headers: {}, body: { sub: 'abc', name: 'Ada Example' } } },
  );
  try {
    const config = { ...liveConfig(), host: host.path };
    const result = await call(config, undefined, 'linken_status', {}, { PATH: process.env.PATH });
    const out = JSON.parse(result.content[0].text);
    assert.equal(out.token_works, true);
    assert.equal(out.author, 'urn:li:person:abc');
    assert.equal(out.token_days_left, 49);
    assert.deepEqual(host.seen.map((request) => request.op), ['send', 'stored']);
  } finally {
    await host.close();
  }
});

test('an empty EOF or partial answer line after connect warns to check the profile; before-connect error says nothing was sent (#211)', async () => {
  for (const chunk of ['', '{"exit":0']) {
    const path = address();
    const server = createServer((socket) => socket.once('data', () => socket.end(chunk)));
    await new Promise<void>((done) => server.listen(path, done));
    try {
      const msg = await failure(hostTransport(path, {})(SPEC));
      assert.match(msg, /closed before it answered/);
      assert.match(msg, /check the profile before trying again/);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  }
  if (process.platform !== 'win32') {
    const blocker = join(tempDir(), 'not-a-dir');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(blocker, 'x');
    assert.match(await failure(hostTransport(join(blocker, 'host.sock'), {})(SPEC)), /so nothing was sent/);
  }
});

test('the stored date is null when the host is closed or says nothing usable', async () => {
  assert.equal(await hostStoredAt(address())(), null);
  const host = await fakeHost(() => ({ stored_at: 'not a date' }));
  try {
    assert.equal(await hostStoredAt(host.path)(), null);
  } finally {
    await host.close();
  }
});
