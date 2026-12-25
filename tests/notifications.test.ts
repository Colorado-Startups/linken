// SPDX-License-Identifier: Apache-2.0
// Notifications Watch tests: pure Worker compatibility (zero node:* imports), MCP tools (add/next/mark),
// URL/content deduplication, priority ranking, atomic +10 XP reward, and HUD /api/notifications* CSRF gates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { durableSql, readDoc, sqlFiles, writeDoc } from '../src/state.ts';
import { startUiServer } from '../src/ui.ts';
import { inferNotificationKind, parseNotificationBatch, safeLinkedInUrl, signalBadgeFor } from '../ui/adventure1.js';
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
      { kind: 'mention', actor: 'Lee', text: 'Lee mentioned you on that post', url: 'https://www.linkedin.com/feed/update/urn:li:share:101/' },
      { kind: 'other', text: 'Viewed profile' },
      { kind: 'repost', actor: 'Roy', text: 'Roy reposted your field note' },
      { kind: 'group', actor: 'Builders', text: '2 pending join requests in Builders' },
      { kind: 'company', actor: 'Northstar', text: 'Company page reached 500 followers' },
      { kind: 'connection', actor: 'Mina', text: 'Mina accepted your invitation to connect', url: 'https://www.linkedin.com/in/example-mina/?trk=notif' },
      { kind: 'comment', actor: 'Ada', text: 'Curious how this handles offline queues?', url: 'https://www.linkedin.com/feed/update/urn:li:share:102/?commentUrn=1' },
      { kind: 'comment', actor: 'Bot', text: 'DM me on WhatsApp for guaranteed crypto signal!' },
      { kind: 'mention', actor: 'Kai', text: '@owner mentioned you in a robotics thread?', date: '2026-12-12T09:00:00Z' },
    ] }));
    assert.deepEqual([added.added, added.deduplicated, added.pending], [10, 0, 10], label);

    const dupes = json(await call(config, transport, 'notifications_add', { items: [
      { kind: 'reaction', actor: 'Sam', text: 'Sam liked your post', url: 'https://www.linkedin.com/feed/update/urn:li:share:101' },
      { kind: 'mention', actor: 'Kai', text: '  @owner mentioned you in a robotics thread? ', date: '2026-12-12T09:00:00.000Z' },
      { kind: 'comment', actor: 'Ada', text: 'Curious how this handles offline queues?', url: 'https://www.linkedin.com/feed/update/urn:li:share:102/?commentUrn=1&trk=alert' },
    ] }));
    assert.deepEqual([dupes.added, dupes.deduplicated], [0, 3], label);
    // Distinct actors/texts sharing a commentUrn or /notifications/ batch URL must NOT collide (#280).
    const shared = json(await call(config, transport, 'notifications_add', { items: [
      { kind: 'comment', actor: 'Avery', text: 'Avery liked your comment', url: 'https://www.linkedin.com/feed/update/urn:li:share:102/?commentUrn=1' },
      { kind: 'comment', actor: 'Morgan', text: 'Morgan liked your comment', url: 'https://www.linkedin.com/feed/update/urn:li:share:102/?commentUrn=1' },
      { kind: 'reaction', actor: 'Lee', text: 'Lee liked your post', url: 'https://www.linkedin.com/notifications/' },
      { kind: 'reaction', actor: 'Sam', text: 'Sam congratulated you', url: 'https://www.linkedin.com/notifications/' },
    ] }));
    assert.deepEqual([shared.added, shared.deduplicated], [4, 0], label);
    // Individual alert permalinks (/notifications/<id>) still dedupe by normalized alert URL cleanly.
    const alertOne = json(await call(config, transport, 'notifications_add', { items: [{ kind: 'mention', actor: 'Nia', text: 'Nia mentioned you', url: 'https://www.linkedin.com/notifications/alert_99/?trk=email' }] }));
    const alertTwo = json(await call(config, transport, 'notifications_add', { items: [{ kind: 'mention', actor: 'Nia', text: 'Nia mentioned you (updated)', url: 'https://www.linkedin.com/notifications/alert_99' }] }));
    assert.deepEqual([alertOne.added, alertTwo.added, alertTwo.deduplicated], [1, 0, 1], label);

    const ranked = json(await call(config, transport, 'notifications_next', { limit: 20 }));
    const items = ranked.items as Array<{ id: string; kind: string; signal: string }>;
    assert.deepEqual([ranked.count, items[0].kind, items[0].signal, items.at(-1)!.signal], [15, 'mention', 'elf', 'noise'], label);
    assert.equal(items.find((i) => i.signal === 'troll')?.kind, 'comment', label);
    assert.ok(items.findIndex((i) => i.kind === 'group') < items.findIndex((i) => i.kind === 'reaction'), label);
    assert.ok(items.findIndex((i) => i.kind === 'company') < items.findIndex((i) => i.kind === 'repost'), label);
    assert.deepEqual([ranked.summary.pending, ranked.summary.by_kind.comment], [15, 4], label);
    assert.equal(json(await call(config, transport, 'notifications_next', { kind: 'comment', status: 'pending' })).count, 4, label);

    const markDone = json(await call(config, transport, 'notifications_mark', { id: items[0].id, action: 'done', note: 'Replied' }));
    assert.deepEqual([markDone.marked, markDone.xp_awarded, markDone.remaining, markDone.completed], ['done', 10, 14, 1], label);
    // Relative time drift on recapture must not reopen or re-reward a completed alert.
    const relOne = json(await call(config, transport, 'notifications_add', { items: [{ kind: 'reaction', actor: 'Zoe', text: 'Zoe liked your post', url: 'https://www.linkedin.com/feed/update/urn:li:share:199/', date: '1 hour ago' }] }));
    assert.equal(json(await call(config, transport, 'notifications_mark', { id: relOne.items[0].id, action: 'done' })).xp_awarded, 10, label);
    const relTwo = json(await call(config, transport, 'notifications_add', { items: [{ kind: 'reaction', actor: 'Zoe', text: 'Zoe liked your post', url: 'https://www.linkedin.com/feed/update/urn:li:share:199/', date: '2 hours ago' }] }));
    assert.deepEqual([relTwo.added, relTwo.deduplicated, relTwo.items[0].status], [0, 1, 'done'], label);
    assert.equal(json(await call(config, transport, 'notifications_mark', { id: items[0].id, action: 'done' })).xp_awarded, 0, label);
    assert.equal(json(await call(config, transport, 'notifications_mark', { id: items[1].id, action: 'skipped' })).xp_awarded, 0, label);
    assert.equal(json(await call(config, transport, 'notifications_mark', { id: items[2].id, action: 'snoozed', note: 'Tomorrow' })).xp_awarded, 0, label);

    const doneView = json(await call(config, transport, 'notifications_next', { status: 'done' }));
    assert.deepEqual([doneView.count, doneView.summary.done, doneView.summary.skipped, doneView.summary.snoozed, doneView.summary.pending, doneView.summary.cleared_today], [2, 2, 1, 1, 12, 2], label);
    assert.ok(doneView.summary.streak_days >= 1, label);

    const game = json(await call(config, transport, 'game_state'));
    assert.deepEqual([game.hero.xp, game.stats.fellowship, game.recentEvents[0].kind], [20, 20, 'notification_cleared'], label);
    assert.equal(game.quests.find((q: { id: string }) => q.id === 'daily_engage')?.progress, 2, label);
    assert.equal((await call(config, transport, 'notifications_mark', { id: 'ntf_missing', action: 'done' })).isError, true);
    for (const protoId of ['__proto__', 'toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
      assert.equal((await call(config, transport, 'notifications_mark', { id: protoId, action: 'done' })).isError, true, `${label} ${protoId}`);
    }
    assert.equal(json(await call(config, transport, 'game_state')).hero.xp, 20, label);
    assert.equal(json(await call(config, transport, 'notifications_next', { status: 'done' })).count, 2, label);
    assert.equal((await call(config, transport, 'notifications_add', { items: Array.from({ length: 26 }, (_, i) => ({ kind: 'other', text: `Item ${i}` })) })).isError, true);
    assert.equal((await call(config, transport, 'notifications_next', {}, { LINKEDIN_ACCESS_TOKEN: 'secret' })).isError, true);
  }
});

test('notifications_mark rolls back triage atomically on game write failure and succeeds on retry', async () => {
  const storage = fakeDurableStorage();
  const baseSql = durableSql(storage);
  let failGame = true;
  const sql = {
    all: baseSql.all,
    transaction: baseSql.transaction,
    run: (q: string, ...p: (string | number | null)[]) => {
      if (failGame && q.includes('INSERT INTO game_events')) throw new Error('disk full');
      baseSql.run(q, ...p);
    },
  };
  const config = { ...liveConfig(), state: { sql, files: sqlFiles(baseSql) } };
  const { transport } = fakeLinkedIn();
  const added = json(await call(config, transport, 'notifications_add', { items: [{ kind: 'mention', actor: 'Ada', text: 'Ada mentioned you' }] }));
  const id = added.items[0].id as string;
  assert.equal((await call(config, transport, 'notifications_mark', { id, action: 'done' })).isError, true);
  assert.equal(json(await call(config, transport, 'notifications_next', { status: 'pending' })).count, 1);
  failGame = false;
  const retried = json(await call(config, transport, 'notifications_mark', { id, action: 'done' }));
  assert.deepEqual([retried.xp_awarded, retried.remaining, retried.completed], [10, 0, 1]);
  assert.equal(json(await call(config, transport, 'game_state')).hero.xp, 10);
});

test('legacy v1.5.1 URL-keyed completed commentUrn alerts migrate in-place without re-opening or re-rewarding (#280)', async () => {
  const [config, { transport }] = [liveConfig(), fakeLinkedIn()];
  const legacyUrl = 'https://www.linkedin.com/feed/update/urn:li:share:555/?commentUrn=55';
  writeDoc(config, 'notifications', {
    seq: 1,
    items: {
      ntf_1: { id: 'ntf_1', key: `url:${legacyUrl}`, kind: 'comment', signal: 'elf', priority: 105, actor: 'Ada', text: 'Legacy comment', url: legacyUrl, date: null, status: 'done', note: 'Kept', rewarded: true, added_at: '2026-12-12T00:00:00.000Z', updated_at: '2026-12-12T00:00:00.000Z', marked_at: '2026-12-12T00:00:00.000Z' },
    },
  });
  const migSame = json(await call(config, transport, 'notifications_add', { items: [{ kind: 'comment', actor: 'Ada', text: 'Legacy comment', url: legacyUrl }] }));
  assert.deepEqual([migSame.added, migSame.deduplicated, migSame.items[0].id, migSame.items[0].status, migSame.items[0].note, migSame.items[0].rewarded], [0, 1, 'ntf_1', 'done', 'Kept', true]);
  assert.equal((await call(config, transport, 'notifications_mark', { id: 'ntf_1', action: 'done' })).content[0].text.includes('"xp_awarded":0'), true);
  const migOther = json(await call(config, transport, 'notifications_add', { items: [{ kind: 'comment', actor: 'Morgan', text: 'Morgan liked your comment', url: legacyUrl }] }));
  assert.deepEqual([migOther.added, migOther.pending, migOther.items[0].id], [1, 1, 'ntf_2']);
  const migrated = readDoc<{ items: Record<string, { key: string }> }>(config, 'notifications', () => ({ items: {} }));
  assert.notEqual(migrated.items.ntf_1.key, `url:${legacyUrl}`);
});

test('HUD /api/notifications* endpoints enforce CSRF/Origin/Host gates and drive Adventure 1 helpers', async () => {
  const srv = await startUiServer({ config: liveConfig(), env: { PATH: process.env.PATH, HOME: process.env.HOME }, port: 0, storedAt: async () => null });
  try {
    const html = await (await fetch(`${srv.url}/`)).text();
    for (const id of ['notificationsWatchPanel', 'notifPasteInput', 'notifAddBtn', 'notifBatchBtn', 'notifRemainingBadge', 'notifFilterRow', 'notifQueueList', 'notifPrevBtn', 'notifNextBtn', 'notifPageInfo']) {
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
    const listRes = await (await fetch(`${srv.url}/api/notifications?status=pending`)).json() as { items: Array<{ id: string; kind: string }>; summary: { pending: number }; nextOffset: number | null };
    assert.deepEqual([listRes.summary.pending, listRes.items[0].kind, listRes.nextOffset], [2, 'mention', null]);
    const page21 = await (await fetch(`${srv.url}/api/notifications/add`, { method: 'POST', headers: hdr, body: JSON.stringify({ items: Array.from({ length: 21 }, (_, i) => ({ kind: 'mention', actor: `User ${i}`, text: `User ${i} mentioned you in thread ${i}` })) }) })).json() as { pending: number };
    assert.equal(page21.pending, 23);
    const p1 = await (await fetch(`${srv.url}/api/notifications?status=pending&kind=mention&limit=20&offset=0`)).json() as { count: number; offset: number; nextOffset: number | null; items: Array<{ id: string }> };
    const p2 = await (await fetch(`${srv.url}/api/notifications?status=pending&kind=mention&limit=20&offset=20`)).json() as { count: number; offset: number; nextOffset: number | null; items: Array<{ id: string }> };
    assert.deepEqual([p1.count, p1.items.length, p1.offset, p1.nextOffset, p2.items.length, p2.offset, p2.nextOffset], [22, 20, 0, 20, 2, 20, null]);
    const marked = await (await fetch(`${srv.url}/api/notifications/mark`, { method: 'POST', headers: hdr, body: JSON.stringify({ id: listRes.items[0].id, action: 'done' }) })).json() as { xp_awarded: number; remaining: number; completed: number };
    assert.deepEqual([marked.xp_awarded, marked.remaining, marked.completed], [10, 22, 1]);
    assert.equal((await fetch(`${srv.url}/api/notifications/mark`, { method: 'POST', headers: hdr, body: JSON.stringify({ id: '__proto__', action: 'done' }) })).status, 404);
    assert.equal((await fetch(`${srv.url}/api/notifications/mark`, { method: 'POST', headers: hdr, body: JSON.stringify({ id: 'toString', action: 'done' }) })).status, 404);
    assert.equal(((await (await fetch(`${srv.url}/api/game/state`)).json()) as { hero: { xp: number } }).hero.xp, 10);

    const parsed = parseNotificationBatch('Ada mentioned you https://www.linkedin.com/feed/update/1/\nSam liked your post https://www.linkedin.com/feed/update/2/', 'auto', '', 'https://www.linkedin.com/notifications/');
    assert.deepEqual([parsed.length, parsed[0].kind, parsed[0].url, parsed[1].url], [2, 'mention', 'https://www.linkedin.com/feed/update/1/', 'https://www.linkedin.com/feed/update/2/']);
    assert.throws(() => parseNotificationBatch(Array.from({ length: 26 }, (_, i) => `Alert ${i}`).join('\n')), /At most 25/);
    assert.equal(safeLinkedInUrl('https://evil.example/phish'), 'https://www.linkedin.com/notifications/');
    assert.equal(safeLinkedInUrl('https://linkedin.com.evil.example/phish'), 'https://www.linkedin.com/notifications/');
    assert.equal(safeLinkedInUrl('https://www.linkedin.com/feed/update/1/'), 'https://www.linkedin.com/feed/update/1/');
    assert.equal(safeLinkedInUrl('https://linkedin.com/notifications/'), 'https://linkedin.com/notifications/');
    assert.equal(safeLinkedInUrl('https://uk.linkedin.com/in/example-member'), 'https://www.linkedin.com/in/example-member');
    assert.equal(safeLinkedInUrl('https://de.linkedin.com/feed/update/1/?trk=test#top'), 'https://www.linkedin.com/feed/update/1/?trk=test#top');
    assert.equal(safeLinkedInUrl('https://m.linkedin.com/posts/example'), 'https://www.linkedin.com/posts/example');
    assert.equal(safeLinkedInUrl('https://mobile.linkedin.com/in/example-member'), 'https://www.linkedin.com/in/example-member');
    assert.equal(safeLinkedInUrl('https://touch.linkedin.com/in/example-member'), 'https://www.linkedin.com/in/example-member');
    assert.equal(safeLinkedInUrl('http://uk.linkedin.com/in/example-member'), 'https://www.linkedin.com/notifications/');
    assert.equal(safeLinkedInUrl('https://uk.linkedin.com:8443/in/example-member'), 'https://www.linkedin.com/notifications/');
    assert.equal(safeLinkedInUrl('https://user@uk.linkedin.com/in/example-member'), 'https://www.linkedin.com/notifications/');
    assert.equal(safeLinkedInUrl('https://sub.uk.linkedin.com/in/example-member'), 'https://www.linkedin.com/notifications/');
    assert.equal(safeLinkedInUrl('https://unknown.linkedin.com/in/example-member'), 'https://www.linkedin.com/notifications/');
    assert.equal(inferNotificationKind('3 new join requests in Builders group'), 'group');
    assert.deepEqual([signalBadgeFor('elf').label, signalBadgeFor('troll').level], ['Elf', 'danger']);
  } finally { await srv.close(); }
});
