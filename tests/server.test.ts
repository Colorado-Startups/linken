// SPDX-License-Identifier: Apache-2.0
// The MCP contract: tools with titles and annotations, tight described inputs, and every failure a tool error
// (never an exception through the MCP transport). Drives the real server in process, with a fake LinkedIn transport
// or a fake helper process behind it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeBigExport } from './big-export.ts';
import { sqlFiles } from '../src/state.ts';
import { snapshotBegin, snapshotFinish, snapshotRows } from '../src/snapshots.ts';
import { buildLinkenServerCard, LATEST_PROTOCOL, PROTOCOL_VERSIONS } from '../src/server.ts';
import { POST_URN, fakeLinkedIn, liveConfig, reply, tempDir } from './fake-linkedin.ts';
import { call, rpc } from './rpc.ts';

test('lists all tools cleanly, each with a title, a description and its annotations', async () => {
  const out = await rpc(liveConfig(), fakeLinkedIn().transport, 'tools/list');
  const tools = out.result.tools as { name: string; title: string; description: string; annotations: Record<string, unknown> }[];
  assert.deepEqual(tools.map((tool) => tool.name), ['linken_status', 'post_publish', 'comment_create', 'archive_load', 'connections_list', 'snapshots_list', 'snapshot_status', 'snapshot_diff', 'snapshot_begin', 'snapshot_paste', 'snapshot_finish', 'connections_mark', 'connections_next', 'connections_check', 'connections_summary', 'connections_check_list', 'inbox_next', 'inbox_mark', 'reply_open', 'replies_sync', 'replies_add', 'replies_next', 'replies_mark', 'post_analyze', 'comment_analyze', 'people_suggest', 'people_mark', 'groups_list', 'groups_check', 'groups_mark', 'game_state', 'game_quests', 'game_topvoice', 'game_guide', 'game_act', 'analytics_sync', 'company_list', 'company_draft_analyze', 'company_post_publish', 'company_comments_next', 'company_analytics_sync', 'notifications_add', 'notifications_next', 'notifications_mark']);
  for (const tool of tools) {
    assert.ok(tool.title, `${tool.name} has a title`);
    assert.ok(tool.description.length > 40, `${tool.name} has a description`);
  }
  const guide = tools.find((tool) => tool.name === 'game_guide');
  assert.ok(guide);
  assert.match(guide.description, /documented 13\+ host MCP pairing recipes/);
  assert.doesNotMatch(guide.description, /verified.*host/i);
  const [status, publish] = tools;
  const online = new Set(['linken_status', 'post_publish', 'comment_create', 'reply_open', 'replies_sync', 'analytics_sync', 'company_post_publish', 'company_comments_next', 'company_analytics_sync']);
  for (const tool of tools.filter((t) => !online.has(t.name))) assert.equal(tool.annotations.openWorldHint, false, `${tool.name} does not touch LinkedIn`);
  assert.deepEqual(status.annotations, { readOnlyHint: true, openWorldHint: true });
  assert.deepEqual(publish.annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: true });
});

test('snapshot tools expose bounded local history, status and comparisons without contacting LinkedIn', async () => {
  const config = liveConfig();
  const linkedin = fakeLinkedIn();
  const names = ['snapshots_list', 'snapshot_status', 'snapshot_diff'];
  const tools = (await rpc(config, linkedin.transport, 'tools/list')).result.tools;
  assert.deepEqual(tools.filter((tool: { name: string }) => names.includes(tool.name)).map((tool: { name: string }) => tool.name), names);
  for (const tool of tools.filter((tool: { name: string }) => names.includes(tool.name))) {
    assert.deepEqual(tool.annotations, { readOnlyHint: true, openWorldHint: false, destructiveHint: false });
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
  assert.deepEqual(JSON.parse((await call(config, linkedin.transport, 'snapshots_list', { kind: 'connections' })).content[0].text), { captures: [], nextCursor: null });
  const captures = ['2026-11-01', '2026-11-02'].map((capturedAt, i) => {
    const importId = crypto.randomUUID();
    const capture = snapshotBegin(config, { importId, kind: 'connections', capturedAt, provenance: { source: 'connections-export', complete: true }, expectedRows: i });
    if (i) snapshotRows(config, { importId, load: capture.load, at: 0, observations: [{ url: 'https://www.linkedin.com/in/example-snapshot-one', name: 'Fictional One' }] });
    return snapshotFinish(config, { importId, load: capture.load });
  });
  const history = JSON.parse((await call(config, linkedin.transport, 'snapshots_list', { kind: 'connections', limit: 1 })).content[0].text);
  assert.deepEqual(history, { captures: [captures[1]], nextCursor: captures[1].load });
  const next = JSON.parse((await call(config, linkedin.transport, 'snapshots_list', { kind: 'connections', cursor: history.nextCursor })).content[0].text);
  assert.deepEqual(next, { captures: [captures[0]], nextCursor: null });
  assert.deepEqual(JSON.parse((await call(config, linkedin.transport, 'snapshot_status', { load: captures[1].load })).content[0].text), captures[1]);
  const diff = JSON.parse((await call(config, linkedin.transport, 'snapshot_diff', { load: captures[1].load })).content[0].text);
  assert.equal(diff.baseline, false);
  assert.deepEqual(diff.changes, [{ type: 'appeared', url: 'https://www.linkedin.com/in/example-snapshot-one', before: null, after: { name: 'Fictional One' } }]);
  for (const [name, args] of [
    ['snapshots_list', { kind: 'connections', limit: 101 }],
    ['snapshots_list', { kind: 'connections', cursor: 'invalid' }],
    ['snapshot_status', { load: 'invalid' }],
    ['snapshot_diff', { load: captures[1].load, limit: 0 }],
    ['snapshot_diff', { load: captures[1].load, cursor: 'invalid' }],
    ['snapshot_diff', { load: captures[1].load, unsupported: true }],
  ] as const) assert.equal((await call(config, linkedin.transport, name, args)).isError, true);
  assert.equal(linkedin.calls.length, 0);
});

test('archive_load records discoverable snapshots through MCP only with explicit capture metadata', async () => {
  const config = liveConfig();
  const linkedin = fakeLinkedIn();
  const { dir } = writeBigExport(join(tempDir(), 'export'), 2, new Date('2026-11-20T12:00:00Z'));
  const legacy = await call(config, linkedin.transport, 'archive_load', { path: dir });
  assert.notEqual(legacy.isError, true);
  assert.equal(JSON.parse(legacy.content[0].text).snapshot, undefined);
  assert.deepEqual(JSON.parse((await call(config, linkedin.transport, 'snapshots_list', { kind: 'connections' })).content[0].text).captures, []);
  const saved = await call(config, linkedin.transport, 'archive_load', { path: dir, snapshot: { capturedAt: '2026-11-21', complete: true } });
  assert.notEqual(saved.isError, true, saved.content[0].text);
  const capture = JSON.parse(saved.content[0].text).snapshot;
  assert.equal(capture.load, 'connections@2026-11-21T00:00:00.000Z');
  assert.equal(capture.status, 'ready');
  assert.equal(capture.observed, 2);
  assert.deepEqual(capture.provenance, { source: 'connections-export', complete: true });
  const history = JSON.parse((await call(config, linkedin.transport, 'snapshots_list', { kind: 'connections' })).content[0].text);
  assert.deepEqual(history.captures, [capture]);
  const diff = JSON.parse((await call(config, linkedin.transport, 'snapshot_diff', { load: capture.load })).content[0].text);
  assert.equal(diff.baseline, true);
  const invalid = await call(config, linkedin.transport, 'archive_load', { path: '/nonexistent-fictional-export', snapshot: { capturedAt: '2026-02-30', complete: true } });
  assert.equal(invalid.isError, true);
  assert.ok(!invalid.content[0].text.includes('/nonexistent-fictional-export'));
  assert.equal(linkedin.calls.length, 0);
});

const profile = (slug: string) => `https://www.linkedin.com/in/example-${slug}`;
const answer = async (config: ReturnType<typeof liveConfig>, linkedin: ReturnType<typeof fakeLinkedIn>, name: string, args: Record<string, unknown>) => {
  const out = await call(config, linkedin.transport, name, args);
  assert.notEqual(out.isError, true, out.content[0].text);
  return JSON.parse(out.content[0].text);
};

test('manual paste tools take a follower capture to ready history and a comparison through the snapshot lifecycle', async () => {
  const config = liveConfig();
  const linkedin = fakeLinkedIn();
  const names = ['snapshot_begin', 'snapshot_paste', 'snapshot_finish'];
  const tools = (await rpc(config, linkedin.transport, 'tools/list')).result.tools.filter((tool: { name: string }) => names.includes(tool.name));
  assert.deepEqual(tools.map((tool: { name: string }) => tool.name), names);
  for (const tool of tools) {
    assert.deepEqual(tool.annotations, { readOnlyHint: false, openWorldHint: false, destructiveHint: false });
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
  const capture = async (importId: string, capturedAt: string, complete: boolean, chunks: string[], rows: number) => {
    const begun = await answer(config, linkedin, 'snapshot_begin', { importId, kind: 'followers', capturedAt, complete, expectedRows: rows });
    assert.deepEqual([begun.provenance, begun.status, begun.rowsPerCall], [{ source: 'manual-paste', complete }, 'open', 250]);
    let at = 0;
    for (const text of chunks) {
      const pasted = await answer(config, linkedin, 'snapshot_paste', { importId, load: begun.load, at, text });
      assert.deepEqual(await answer(config, linkedin, 'snapshot_paste', { importId, load: begun.load, at, text }), { ...pasted, stored: 0, repeated: true }, 'an exact retry is a no-op');
      at += pasted.stored;
    }
    return answer(config, linkedin, 'snapshot_finish', { importId, load: begun.load });
  };
  const first = await capture(crypto.randomUUID(), '2026-11-01', true, [`Ada Example\t${profile('ada')}\n\n${profile('bo')}\r\n`, `  Cy Example \t ${profile('cy')}  `], 3);
  assert.deepEqual([first.load, first.status, first.observed], ['followers@2026-11-01T00:00:00.000Z', 'ready', 3]);
  assert.equal((await answer(config, linkedin, 'snapshot_diff', { load: first.load })).baseline, true);
  const second = await capture(crypto.randomUUID(), '2026-11-08', true, [`Ada Renamed\t${profile('ada')}\nCy Example\t${profile('CY')}`], 2);
  const diff = await answer(config, linkedin, 'snapshot_diff', { load: second.load });
  assert.deepEqual(diff.changes.map((c: { type: string; url: string }) => [c.type, c.url]), [['observation-changed', profile('ada')], ['not-observed', profile('bo')]]);
  const partial = await capture(crypto.randomUUID(), '2026-11-09', false, [profile('dee')], 1);
  const loose = await answer(config, linkedin, 'snapshot_diff', { load: partial.load });
  assert.deepEqual([loose.absencesReported, loose.changes.map((c: { type: string }) => c.type)], [false, ['appeared']]);
  assert.deepEqual((await answer(config, linkedin, 'snapshots_list', { kind: 'followers' })).captures.map((c: { load: string }) => c.load), [partial.load, second.load, first.load]);
  assert.deepEqual((await answer(config, linkedin, 'snapshots_list', { kind: 'connections' })).captures, []);
  assert.equal(linkedin.calls.length, 0);
});

test('manual paste tools refuse bad, partial, foreign or export-sourced input whole, never echo it, and change nothing', async () => {
  const config = liveConfig();
  const linkedin = fakeLinkedIn();
  const importId = crypto.randomUUID();
  const refused = async (name: string, args: Record<string, unknown>) => {
    const out = await call(config, linkedin.transport, name, args);
    assert.equal(out.isError, true, name);
    assert.ok(!/example-|Fictional/.test(out.content[0].text), `${name} echoes no input`);
    return out.content[0].text;
  };
  const begin = { importId, kind: 'followers', capturedAt: '2026-11-01', complete: true };
  await refused('snapshot_begin', begin);
  await refused('snapshot_begin', { ...begin, expectedRows: 100_001 });
  const { load } = await answer(config, linkedin, 'snapshot_begin', { ...begin, expectedRows: 2 });
  for (const text of [
    `${profile('ada')}\nFictional Name Only`,
    `Fictional One\t${profile('ada')}\nFictional Two\t${profile('ada')}`,
    `Fictional\tExtra\t${profile('ada')}`,
    `${profile('ada')}\nhttps://example.com/in/example-bo`,
    Array.from({ length: 251 }, (_, i) => profile(String(i))).join('\n'),
    '\n \n',
  ]) await refused('snapshot_paste', { importId, load, at: 0, text });
  await refused('snapshot_paste', { importId, load, at: 0, text: 'x'.repeat(131_073) });
  await refused('snapshot_paste', { importId: crypto.randomUUID(), load, at: 0, text: profile('ada') });
  assert.equal((await answer(config, linkedin, 'snapshot_status', { load })).received, 0, 'every refused chunk stored nothing');
  await answer(config, linkedin, 'snapshot_paste', { importId, load, at: 0, text: profile('ada') });
  await refused('snapshot_finish', { importId, load });
  await refused('snapshot_finish', { importId: crypto.randomUUID(), load });

  const exportId = crypto.randomUUID();
  const exported = snapshotBegin(config, { importId: exportId, kind: 'connections', capturedAt: '2026-11-02', provenance: { source: 'connections-export', complete: true }, expectedRows: 0 });
  assert.match(await refused('snapshot_paste', { importId: exportId, load: exported.load, at: 0, text: profile('ada') }), /snapshot_begin/);
  assert.match(await refused('snapshot_finish', { importId: exportId, load: exported.load }), /snapshot_begin/);
  await refused('snapshot_begin', { importId: exportId, kind: 'connections', capturedAt: '2026-11-02', complete: true, expectedRows: 0 });
  const { rowsPerCall: _, ...open } = exported;
  assert.deepEqual(await answer(config, linkedin, 'snapshot_status', { load: exported.load }), open, 'the export capture is untouched');
  assert.equal(linkedin.calls.length, 0);
});

test('post_publish takes text, media, title and visibility only, each described, with text required', async () => {
  const out = await rpc(liveConfig(), fakeLinkedIn().transport, 'tools/list');
  const { inputSchema } = out.result.tools[1];
  assert.deepEqual(Object.keys(inputSchema.properties), ['text', 'media', 'title', 'visibility']);
  for (const [name, property] of Object.entries(inputSchema.properties as Record<string, { description?: string }>)) {
    assert.ok(property.description, `${name} has a description`);
  }
  assert.deepEqual(inputSchema.required, ['text']);
  assert.equal(inputSchema.additionalProperties, false);
  assert.deepEqual(inputSchema.properties.visibility.enum, ['PUBLIC', 'CONNECTIONS']);
});

test('post_publish returns the URN and the URL as JSON text, with visibility PUBLIC by default', async () => {
  const linkedin = fakeLinkedIn();
  const result = await call(liveConfig(), linkedin.transport, 'post_publish', { text: 'Hello' });
  assert.notEqual(result.isError, true);
  assert.deepEqual(JSON.parse(result.content[0].text), {
    urn: POST_URN,
    url: `https://www.linkedin.com/feed/update/${POST_URN}/`,
    kind: 'text',
    chars: 5,
    ledger: 'written',
  });
  assert.equal((linkedin.calls[1].json as { visibility: string }).visibility, 'PUBLIC');
});

test('linken_status returns its status as JSON text', async () => {
  const result = await call(liveConfig(), fakeLinkedIn().transport, 'linken_status');
  assert.notEqual(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).token_works, true);
});

test('a 401 from LinkedIn is a tool error that names the fix', async () => {
  const linkedin = fakeLinkedIn({ 'GET /v2/userinfo': () => reply(401, { message: 'Invalid access token' }) });
  const result = await call(liveConfig(), linkedin.transport, 'post_publish', { text: 'Hello' });
  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "Token expired or invalid. Generate a new one in LinkedIn's Token Generator and store it (about 1 minute).",
  );
});

test('input the schema refuses is a tool error, and nothing is sent', async () => {
  const linkedin = fakeLinkedIn();
  const refused: Record<string, unknown>[] = [
    {},
    { text: '' },
    { text: 'x', visibility: 'PRIVATE' },
    { text: 'x', schedule: 'tomorrow' },
    { text: 'x', media: 42 },
  ];
  for (const args of refused) {
    const result = await call(liveConfig(), linkedin.transport, 'post_publish', args);
    assert.equal(result.isError, true, JSON.stringify(args));
  }
  assert.equal(linkedin.calls.length, 0);
});

test('with LINKEN_HELPER_CMD unset, both tools return a tool error that names the fix', async () => {
  const fix =
    'LINKEN_HELPER_CMD is not set. Set it to the command that starts the helper with the token, as a JSON array of strings, for example ["/bin/sh","-c","LINKEDIN_ACCESS_TOKEN=\\"$(/usr/bin/security find-generic-password -s linken-linkedin -w)\\" exec /usr/local/bin/linken-linkedin"].';
  for (const [name, args] of [['linken_status', {}], ['post_publish', { text: 'Hello' }]] as const) {
    const result = await call(liveConfig(), undefined, name, args);
    assert.equal(result.isError, true, name);
    assert.equal(result.content[0].text, fix);
  }
});

test('a cancelled approval dialog (helper exit 3) is a tool error, and no ledger line is written', async () => {
  // A stand-in helper: it answers the userinfo read, and exits 3 for the post, as the helper does on Cancel.
  const script =
    "let s='';process.stdin.on('data',(d)=>(s+=d)).on('end',()=>{if(JSON.parse(s).method==='GET'){process.stdout.write(JSON.stringify({status:200,headers:{},body:{sub:'fakeMember123'}}))}else{process.stdout.write('{\"error\":\"not approved\"}');process.exitCode=3}})";
  const config = { ...liveConfig(), helper: JSON.stringify([process.execPath, '-e', script]) };
  const result = await call(config, undefined, 'post_publish', { text: 'Hello' });
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, 'You cancelled in the approval dialog. Nothing was sent.');
  const status = JSON.parse((await call(config, undefined, 'linken_status')).content[0].text);
  assert.deepEqual(status.ledger, []);
  assert.equal(status.author, 'urn:li:person:fakeMember123');
});

test("no tool result carries a token-shaped string from the helper's stderr", async () => {
  const tokenShaped = 'AQXfakeTokenShapedString0123456789';
  for (const exit of [0, 1, 2, 3, 4, 5]) {
    const script = `process.stderr.write('Authorization: Bearer ${tokenShaped}');process.exit(${exit})`;
    const config = { ...liveConfig(), helper: JSON.stringify([process.execPath, '-e', script]) };
    for (const [name, args] of [['linken_status', {}], ['post_publish', { text: 'Hello' }]] as const) {
      const result = await call(config, undefined, name, args);
      assert.ok(!JSON.stringify(result).includes(tokenShaped), `${name}, exit ${exit}`);
      assert.ok(!JSON.stringify(result).includes('Bearer'), `${name}, exit ${exit}`);
    }
  }
});

test('an unexpected failure is a plain tool error with none of its own message', async () => {
  // The database refuses every read with an error Linken does not expect, and a detail that must not reach the agent.
  const broken = () => {
    throw new Error('disk detail /private/secret-path');
  };
  const state = { sql: { all: broken, run: broken, transaction: broken }, files: sqlFiles({ all: () => [], run: broken, transaction: broken }) };
  const config = { ...liveConfig(), state };
  const result = await call(config, fakeLinkedIn().transport, 'linken_status');
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, 'Linken hit an unexpected error. Try again. If it repeats, the server log names the error.');
});

test('with dry-run on, both tools answer without a helper and without one transport call', async () => {
  const config = { ...liveConfig(), dryRun: true };
  const linkedin = fakeLinkedIn();
  for (const transport of [linkedin.transport, undefined]) {
    const status = JSON.parse((await call(config, transport, 'linken_status')).content[0].text);
    const publish = JSON.parse((await call(config, transport, 'post_publish', { text: 'Dry' })).content[0].text);
    assert.equal(status.dry_run, true);
    assert.equal(publish.dry_run, true);
    assert.equal(publish.requests.length, 2);
  }
  assert.equal(linkedin.calls.length, 0);
});

test('server exposes dual-spec PROTOCOL_VERSIONS and validates SEP-2127 server card URLs', () => {
  assert.equal(LATEST_PROTOCOL, '2026-07-28');
  assert.deepEqual(PROTOCOL_VERSIONS, ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
  const card = buildLinkenServerCard('https://linken.example.com/mcp');
  assert.equal(card.name, 'io.github.Colorado-Startups/linken');
  assert.equal(card.remotes[0]?.url, 'https://linken.example.com/mcp');
  assert.throws(() => buildLinkenServerCard('http://linken.example.com/mcp'));
});
