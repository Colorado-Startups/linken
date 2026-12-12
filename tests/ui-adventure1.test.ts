// SPDX-License-Identifier: Apache-2.0
// Adventure 1 Personal Profile HUD tests: draft meter, 90m Golden Hour, Elf/Troll classification,
// R/S/X/D keyboard guard, Worker 202 vs Human Gate publish output, and UI hygiene checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeInbox } from '../src/inbox.ts';
import { repliesAdd } from '../src/replies.ts';
import { startUiServer } from '../src/ui.ts';
import {
  classifyEntity, computeDraftMeter, formatGoldenHour, formatPublishOutcome, isTypingTarget, resolveInboxShortcut, shouldHandleInboxKey,
} from '../ui/adventure1.js';
import { fakeLinkedIn, liveConfig, POST_URN, reply } from './fake-linkedin.ts';

test('Adventure 1 pure helpers score drafts, format Golden Hour, guard R/S/X/D typing, and classify Elves vs Trolls', () => {
  const empty = computeDraftMeter('', '');
  assert.equal(empty.score, 0);
  const strong = computeDraftMeter('We cut 4 fragile steps in our local build.\nTurns out TypeScript catches drift early.\nWhat did you delete?', 'local build');
  assert.ok(strong.score >= 90);
  assert.equal(strong.hookFitsFold, true);
  assert.equal(strong.pillarMatch, true);
  assert.equal(strong.band, 'quick_hit');
  assert.equal(computeDraftMeter('x'.repeat(900), '').band, 'sweet_spot');

  assert.equal(formatGoldenHour({ active: false }).active, false);
  const now = Date.parse('2026-12-12T10:00:00Z');
  const activeG = formatGoldenHour({ active: true, until: '2026-12-12T10:45:05Z' }, now);
  assert.equal(activeG.active, true);
  assert.equal(activeG.pct, 50);
  assert.match(activeG.label, /45m 05s left/);
  assert.equal(formatGoldenHour({ active: true, until: '2026-12-12T09:59:00Z' }, now).active, false);

  assert.equal(classifyEntity('DM me on WhatsApp for crypto signal!').kind, 'troll');
  assert.equal(classifyEntity('Fake claim', 'misinformation').kind, 'troll');
  assert.equal(classifyEntity('Curious how that ran offline?', 'opinion', 'mission_lead').kind, 'elf');

  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) assert.equal(isTypingTarget({ tagName }), true);
  assert.equal(isTypingTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTypingTarget({ tagName: 'BODY', isContentEditable: false }), false);
  assert.equal(isTypingTarget(null), false);
  assert.equal(shouldHandleInboxKey({ repeat: true, target: { tagName: 'BODY' } }), false);
  assert.equal(shouldHandleInboxKey({ repeat: false, target: { tagName: 'BODY' } }), true);

  assert.deepEqual(resolveInboxShortcut('R'), { action: 'reply' });
  assert.deepEqual(resolveInboxShortcut('s'), { action: 'skip', apiAction: 'skip' });
  assert.deepEqual(resolveInboxShortcut('X'), { action: 'spam', apiAction: 'spam' });
  assert.deepEqual(resolveInboxShortcut('d'), { action: 'done', apiAction: 'done' });
  assert.equal(resolveInboxShortcut('a'), null);

  const q202 = formatPublishOutcome({ queued: true, id: 'job-9', message: 'Awaiting human click' });
  assert.equal(q202.tone, 'warn');
  assert.match(q202.text, /Queued \(202\): Awaiting human click \[job-9\]/);
  const live = formatPublishOutcome({ urn: 'urn:local:1', url: 'https://www.linkedin.com/feed/update/test/' });
  assert.equal(live.tone, 'ok');
  assert.match(live.text, /Human Gate/);
});

test('Adventure 1 UI hygiene, build-ui --check, and HTML wiring pass without innerHTML or node:* imports', () => {
  const buildCheck = JSON.parse(execFileSync(process.execPath, ['tools/build-ui.ts', '--check'], { encoding: 'utf8' })) as { built: string[]; drifted: string[] };
  assert.ok(buildCheck.built.includes('adventure1.js'));
  assert.equal(buildCheck.drifted.length, 0);

  for (const f of readdirSync(new URL('../ui/src/', import.meta.url)).filter((n) => n.endsWith('.ts'))) {
    const src = readFileSync(new URL(`../ui/src/${f}`, import.meta.url), 'utf8');
    assert.equal(/from\s+['"]node:|import\s*\(\s*['"]node:/.test(src), false, `ui/src/${f} must not import node:*`);
  }

  const html = readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
  for (const id of ['forgeLiveMeter', 'forgePreviewCard', 'publishGateCheck', 'publishPostBtn', 'goldenHourBar', 'repliesQueueList', 'inboxFocusCard', 'inboxReplyInput', 'connGuardBadge', 'connRateList', 'radarGaugeBox', 'analyticsSyncBtn', 'auditChecklist', 'runAuditBtn']) {
    assert.ok(html.includes(`id="${id}"`), `index.html contains #${id}`);
  }
});

test('Adventure 1 HUD endpoints serve /adventure1.js and execute Elf/Troll triage & Publish Gate', async () => {
  const config = liveConfig();
  mkdirSync(config.home, { recursive: true });
  writeFileSync(join(config.home, 'mission.json'), JSON.stringify({ company: 'Northstar', products: ['ShopBot'] }));
  repliesAdd({ items: [{ link: `https://www.linkedin.com/feed/update/${POST_URN}/?commentUrn=urn%3Ali%3Acomment%3A%28share%3A7000000000000000001%2C222%29`, text: 'Curious how ShopBot works offline?' }] }, config);
  writeInbox(config, [{ id: 'thr-adv1', title: 'ShopBot', with: ['Sam'], last: '2026-12-10T10:00:00Z', unread: false, messages: [{ from: 'Sam', to: 'Me', at: '2026-12-10T10:00:00Z', text: 'DM me on WhatsApp', mine: false }] }]);

  const fake = fakeLinkedIn({
    'GET /rest/memberFollowersCount': () => reply(200, { elements: [{ memberFollowersCount: 77 }] }),
    'GET /rest/connections': () => reply(200, { firstDegreeSize: 120 }),
  });
  const srv = await startUiServer({ config, env: { PATH: process.env.PATH, HOME: process.env.HOME }, port: 0, storedAt: async () => null, transport: fake.transport });
  try {
    assert.equal((await fetch(`${srv.url}/adventure1.js`)).status, 200);
    const csrf = (await (await fetch(`${srv.url}/`)).text()).match(/<meta\s+name="linken-csrf"\s+content="([^"]+)"/i)?.[1] ?? '';
    const hdr = { 'content-type': 'application/json', 'x-linken-csrf': csrf };
    const rList = (await (await fetch(`${srv.url}/api/replies`)).json()) as { items: Array<{ id: string }> };
    assert.equal(((await (await fetch(`${srv.url}/api/replies/mark`, { method: 'POST', headers: hdr, body: JSON.stringify({ id: rList.items[0].id, action: 'done' }) })).json()) as { marked: string }).marked, 'done');
    assert.equal(((await (await fetch(`${srv.url}/api/inbox/mark`, { method: 'POST', headers: hdr, body: JSON.stringify({ thread: 'thr-adv1', action: 'spam' }) })).json()) as { marked: string }).marked, 'spam');
    assert.equal(((await (await fetch(`${srv.url}/api/publish`, { method: 'POST', headers: hdr, body: JSON.stringify({ text: 'Shipped Adventure 1 HUD.' }) })).json()) as { urn: string }).urn, POST_URN);
    assert.equal(((await (await fetch(`${srv.url}/api/connections`)).json()) as { halted: boolean }).halted, false);
    assert.equal(((await (await fetch(`${srv.url}/api/connections/rate`, { method: 'POST', headers: hdr, body: JSON.stringify({ action: 'warning', note: 'Halt before import' }) })).json()) as { halted: boolean }).halted, true);
    assert.equal(((await (await fetch(`${srv.url}/api/connections`)).json()) as { halted: boolean }).halted, true);
    assert.equal(((await (await fetch(`${srv.url}/api/state`)).json()) as { summary: { halted: boolean } }).summary.halted, true);
  } finally { await srv.close(); }
});
