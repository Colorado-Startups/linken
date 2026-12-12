// SPDX-License-Identifier: Apache-2.0
// Notifications Watch tests: pure Worker compatibility (zero node:* imports), MCP tools (add/next/mark),
// URL/content deduplication, priority ranking, +10 XP reward, and HUD /api/notifications* CSRF gates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { durableSql, sqlFiles } from '../src/state.ts';
import { startUiServer } from '../src/ui.ts';
import { inferNotificationKind, parseNotificationBatch, signalBadgeFor } from '../ui/adventure1.js';
import { fakeDurableStorage } from './fake-durable.ts';
import { fakeLinkedIn, liveConfig } from './fake-linkedin.ts';
import { call } from './rpc.ts';

const json = (out: { content: { text: string }[] }) => JSON.parse(out.content[0].text);

test('src/notifications.ts has strictly zero node:* imports so Cloudflare Workers stay pure', () => {
  const src = readFileSync(new URL('../src/notifications.ts', import.meta.url), 'utf8');
  assert.equal(/from\s+['"]node:|import\s*\(\s*['"]node:|require\s*\(\s*['"]node:/.test(src), false);
});

test('notifications MCP tools classify, deduplicate, rank priority, and award +10 XP across Node and durableSql', async () => {
  const stores = [
    ['node:sqlite', () => liveConfig()],
    ['durableSql', () => { const sql = durableSql(fakeDurableStorage()); return { ...liveConfig(), state: { sql, files: sqlFiles(sql) } }; }],
  ] as const;
  for (const [label, make] of stores) {
    const [config, { transport }] = [make(), fakeLinkedIn()];
    const added = json(await call(config, transport, 'notifications_add', { items: [
      { kind: 'reaction', actor: 'Sam', text: 'Sam liked your post', url: 'https://www.linkedin.com/feed/update/urn:li:share:101/?utm_source=notif' },
      { kind: 'other', text: 'Viewed profile' },
      { kind: 'repost', actor: 'Lee', text: 'Lee reposted your field note' },
      { kind: 'group', actor: 'Builders', text: '2 pending join requests in Builders' },
      { kind: 'company', actor: 'Northstar', text: 'Company page reached 500 followers' },
      { kind: 'connection', actor: 'Mina', text: 'Mina accepted your invitation to connect', url: 'https://www.linkedin.com/in/example-mina/?trk=notif' },
      { kind: 'comment', actor: 'Ada', text: 'Curious how this handles offline queues?', url: 'https://www.linkedin.com/feed/update/urn:li:share:102/?commentUrn=1' },
      { kind: 'comment', actor: 'Bot', text: 'DM me on WhatsApp for guaranteed crypto signal!' },
      { kind: 'mention', actor: 'Kai', text: '@owner mentioned you in a robotics thread?', date: '2026-12-12T09:00:00Z' },
    ] }));
    assert.deepEqual([added.added, added.deduplicated, added.pending], [9, 0, 9], label);

    const dupes = json(await call(config, transport, 'notifications_add', { items: [
      { kind: 'reaction', actor: 'Sam', text: 'Sam liked your post', url: 'https://www.linkedin.com/feed/update/urn:li:share:101' },
      { kind: 'mention', actor: 'Kai', text: '  @owner mentioned you in a robotics thread? ', date: '2026-12-12T09:00:00.000Z' },
      { kind: 'connection', actor: 'Mina', text: 'Mina accepted', url: 'https://www.linkedin.com/in/example-mina' },
    ] }));
    assert.deepEqual([dupes.added, dupes.deduplicated], [0, 3], label);

    const ranked = json(await call(config, transport, 'notifications_next', { limit: 20 }));
    const items = ranked.items as Array<{ id: string; kind: string; signal: string }>;
    assert.deepEqual([ranked.count, items[0].kind, items[0].signal, items.at(-1)!.signal], [9, 'mention', 'elf', 'noise'], label);
    assert.equal(items.find((i) => i.signal === 'troll')?.kind, 'comment', label);
    assert.ok(items.findIndex((i) => i.kind === 'group') < items.findIndex((i) => i.kind === 'reaction'), label);
    assert.ok(items.findIndex((i) => i.kind === 'company') < items.findIndex((i) => i.kind === 'repost'), label);
    assert.deepEqual([ranked.summary.pending, ranked.summary.by_kind.comment], [9, 2], label);
    assert.equal(json(await call(config, transport, 'notifications_next', { kind: 'comment', status: 'pending' })).count, 2, label);

    const markDone = json(await call(config, transport, 'notifications_mark', { id: items[0].id, action: 'done', note: 'Replied' }));
    assert.deepEqual([markDone.marked, markDone.xp_awarded, markDone.remaining, markDone.completed], ['done', 10, 8, 1], label);
    assert.equal(json(await call(config, transport, 'notifications_mark', { id: items[0].id, action: 'done' })).xp_awarded, 0, label);
    assert.equal(json(await call(config, transport, 'notifications_mark', { id: items[1].id, action: 'skipped' })).xp_awarded, 0, label);
    assert.equal(json(await call(config, transport, 'notifications_mark', { id: items[2].id, action: 'snoozed', note: 'Tomorrow' })).xp_awarded, 0, label);

    const doneView = json(await call(config, transport, 'notifications_next', { status: 'done' }));
    assert.deepEqual([doneView.count, doneView.summary.done, doneView.summary.skipped, doneView.summary.snoozed, doneView.summary.pending, doneView.summary.cleared_today], [1, 1, 1, 1, 6, 1], label);
    assert.ok(doneView.summary.streak_days >= 1, label);

    const game = json(await call(config, transport, 'game_state'));
    assert.deepEqual([game.hero.xp, game.stats.fellowship, game.recentEvents[0].kind], [10, 10, 'notification_cleared'], label);
    assert.equal(game.quests.find((q: { id: string }) => q.id === 'daily_engage')?.progress, 1, label);
    assert.equal((await call(config, transport, 'notifications_mark', { id: 'ntf_missing', action: 'done' })).isError, true);
    assert.equal((await call(config, transport, 'notifications_add', { items: Array.from({ length: 26 }, (_, i) => ({ kind: 'other', text: `Item ${i}` })) })).isError, true);
    assert.equal((await call(config, transport, 'notifications_next', {}, { LINKEDIN_ACCESS_TOKEN: 'secret' })).isError, true);
  }
});

test('HUD /api/notifications* endpoints enforce CSRF/Origin/Host gates and drive Adventure 1 helpers', async () => {
  const srv = await startUiServer({ config: liveConfig(), env: { PATH: process.env.PATH, HOME: process.env.HOME }, port: 0, storedAt: async () => null });
  try {
    const html = await (await fetch(`${srv.url}/`)).text();
    for (const id of ['notificationsWatchPanel', 'notifPasteInput', 'notifAddBtn', 'notifBatchBtn', 'notifRemainingBadge', 'notifFilterRow', 'notifQueueList']) {
      assert.ok(html.includes(`id="${id}"`), `index.html missing #${id}`);
    }
    const csrf = html.match(/<meta\s+name="linken-csrf"\s+content="([^"]+)"/i)?.[1] ?? '';
    const hdr = { 'content-type': 'application/json', 'x-linken-csrf': csrf };
    for (const badHdrs of [{ 'content-type': 'application/json' }, { 'content-type': 'application/json', 'x-linken-csrf': 'wrong' }, { ...hdr, origin: 'https://evil.example' }, { ...hdr, 'sec-fetch-site': 'cross-site' }]) {
      assert.equal((await fetch(`${srv.url}/api/notifications/add`, { method: 'POST', headers: badHdrs, body: JSON.stringify({ text: 'Blocked' }) })).status, 403);
      assert.equal((await fetch(`${srv.url}/api/notifications/mark`, { method: 'POST', headers: badHdrs, body: JSON.stringify({ id: 'ntf_1', action: 'done' }) })).status, 403);
    }
    const added = await (await fetch(`${srv.url}/api/notifications/add`, {
      method: 'POST', headers: hdr,
      body: JSON.stringify({ items: [{ kind: 'mention', actor: 'Devon', text: 'Devon mentioned you in a local test thread', url: 'https://www.linkedin.com/feed/update/test-1/?utm_medium=copy' }, { kind: 'reaction', actor: 'Pat', text: 'Pat liked your post' }] }),
    })).json() as { added: number; pending: number };
    assert.deepEqual([added.added, added.pending], [2, 2]);
    const listRes = await (await fetch(`${srv.url}/api/notifications?status=pending`)).json() as { items: Array<{ id: string; kind: string }>; summary: { pending: number } };
    assert.deepEqual([listRes.summary.pending, listRes.items[0].kind], [2, 'mention']);
    const marked = await (await fetch(`${srv.url}/api/notifications/mark`, { method: 'POST', headers: hdr, body: JSON.stringify({ id: listRes.items[0].id, action: 'done' }) })).json() as { xp_awarded: number; remaining: number; completed: number };
    assert.deepEqual([marked.xp_awarded, marked.remaining, marked.completed], [10, 1, 1]);
    assert.equal(((await (await fetch(`${srv.url}/api/game/state`)).json()) as { hero: { xp: number } }).hero.xp, 10);

    const parsed = parseNotificationBatch('Ada mentioned you https://www.linkedin.com/feed/update/1/\nSam liked your post');
    assert.deepEqual([parsed.length, parsed[0].kind, parsed[0].url], [2, 'mention', 'https://www.linkedin.com/feed/update/1/']);
    assert.equal(inferNotificationKind('3 new join requests in Builders group'), 'group');
    assert.deepEqual([signalBadgeFor('elf').label, signalBadgeFor('troll').level], ['Elf', 'danger']);
  } finally { await srv.close(); }
});
