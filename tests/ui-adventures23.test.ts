// SPDX-License-Identifier: Apache-2.0
// Adventures 2 & 3 HUD tests: Adventure Hub switching, Company Page analyze & gated publish, Group Citadel triage, Weekly Threads, and UI hygiene.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startUiServer } from '../src/ui.ts';
import { WEEKLY_THREADS, badgeForGroupVerdict, buildWeeklyThread, canPublishCompany, canRunGroupAction, computeAdventureSwitch, computeCompanyDraftStats, createThreadDraftStore, formatCompanyPublishOutcome, nextAdventureByKey } from '../ui/adventures23.js';
import { renderHeroHeader } from '../ui/dom.js';
import { POST_URN, fakeLinkedIn, liveConfig } from './fake-linkedin.ts';

test('Adventure Hub switching, Company draft/gate helpers, Group triage, and Weekly Threads work cleanly', () => {
  assert.deepEqual([nextAdventureByKey('adv1', 'ArrowRight'), nextAdventureByKey('adv1', 'ArrowLeft'), nextAdventureByKey('adv3', 'Home'), nextAdventureByKey('adv1', 'End'), nextAdventureByKey('adv2', 'Enter')], ['adv2', 'adv3', 'adv1', 'adv3', null]);
  const away = computeAdventureSwitch('adv1', 'adv2', 'dungeon', null);
  assert.deepEqual([away, computeAdventureSwitch('adv2', 'adv1', null, away.savedAdv1Tab)], [{ active: 'adv2', savedAdv1Tab: 'dungeon', subTabToActivate: null }, { active: 'adv1', savedAdv1Tab: 'dungeon', subTabToActivate: 'dungeon' }]);
  const st = computeCompanyDraftStats('Local autonomy saves 14 ms on shopfloor cells.\nhttps://example.com #Robotics', ['local autonomy', 'open hardware']);
  assert.deepEqual([st.withinLimit, st.hookFitsFold, st.links, st.hashtags, st.zeroEmDash, st.matchedPillars], [true, true, 1, 1, true, ['local autonomy']]);
  assert.equal(computeCompanyDraftStats('Bad \u2014 dash').zeroEmDash, false);
  for (const bad of [{ gateChecked: false, text: 'Hi', publishing: false, halted: false }, { gateChecked: true, text: ' ', publishing: false, halted: false }, { gateChecked: true, text: 'Hi', publishing: true, halted: false }, { gateChecked: true, text: 'Hi', publishing: false, halted: true }]) assert.equal(canPublishCompany(bad), false);
  assert.equal(canPublishCompany({ gateChecked: true, text: 'Hi', publishing: false, halted: false }), true);
  assert.match(formatCompanyPublishOutcome({ queued: true, id: 'c-202', message: 'Pending review' }).text, /Queued \(202\): Pending review \[c-202\]/);
  const guided = formatCompanyPublishOutcome({ mode: 'guided', published: false, checklist: ['Check hook'], handoff: { admin_url: 'javascript:alert(1)', copy_text: 'Draft' } });
  assert.deepEqual([guided.tone, guided.url, guided.copyText, guided.checklist.length], ['warn', undefined, 'Draft', 1]);
  assert.equal(formatCompanyPublishOutcome({ published: true, urn: 'urn:local:2', url: 'https://www.linkedin.com/feed/update/test/' }).tone, 'ok');
  assert.deepEqual([badgeForGroupVerdict('APPROVE').level, badgeForGroupVerdict('REVIEW').level, badgeForGroupVerdict('REMOVE').level], ['ok', 'warn', 'danger']);
  const fullPace = { today: { done: 25, cap: 25 }, sitting: { done: 2, cap: 10 }, gap_seconds: [15, 45] as [number, number], halted: false };
  assert.deepEqual([canRunGroupAction('declined', fullPace, false), canRunGroupAction('approved', fullPace, false), canRunGroupAction('approved', { ...fullPace, halted: true }, false), canRunGroupAction('skipped', fullPace, true)], [false, true, false, false]);
  for (const day of ['mon', 'wed', 'fri'] as const) {
    assert.ok(WEEKLY_THREADS[day].tabLabel.length > 0);
    const built = buildWeeklyThread(day, { groupName: 'Colorado Builders', pillars: ['Robotics', 'Robotics', 'Open Proof'], focus: 'Demo Night' });
    assert.match(built.text, /Colorado Builders/); assert.match(built.text, /Spotlight: Demo Night/);
    assert.deepEqual([built.tags, /\u2014| \u2013 /.test(built.text), built.checklist.length >= 3], [['Robotics', 'Open Proof'], false, true]);
  }
  const ds = createThreadDraftStore(), m1 = ds.get('b', 'mon'), w1 = ds.get('b', 'wed');
  m1.focus = 'Demo Night'; m1.pillars.add('Open Proof'); m1.text = 'Custom Mon opener\nSpotlight: Demo Night\nTopics: Local Builders | Warm Intros | Open Proof';
  w1.focus = 'Pilot asks'; w1.pillars.delete('Hiring & Roles');
  assert.match(ds.render('b', 'Builders', 'wed').text, /Spotlight: Pilot asks/); assert.match(ds.render('f', 'Founders', 'mon').text, /Monday Welcome & Introductions \| Founders/);
  const back = ds.render('b', 'Builders', 'mon');
  assert.deepEqual([back.draft.focus, back.text.includes('Custom Mon opener'), back.text.includes('Demo Night'), back.text.includes('Open Proof')], ['Demo Night', true, true, true]);
  ds.reset('b', 'mon'); assert.equal(ds.render('b', 'Builders', 'mon').draft.focus, '');
});

test('Adventures 2 & 3 UI hygiene, build-ui --check, and DOM a11y bindings pass cleanly', () => {
  const buildCheck = JSON.parse(execFileSync(process.execPath, ['tools/build-ui.ts', '--check'], { encoding: 'utf8' })) as { built: string[]; drifted: string[] };
  assert.ok(buildCheck.built.includes('adventures23.js') && buildCheck.drifted.length === 0);
  for (const f of readdirSync(new URL('../ui/src/', import.meta.url)).filter((n) => n.endsWith('.ts'))) assert.equal(/from\s+['"]node:|import\s*\(\s*['"]node:/.test(readFileSync(new URL(`../ui/src/${f}`, import.meta.url), 'utf8')), false);
  const html = readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
  assert.match(html, /<meta name="description" content="[^"]+">/); assert.match(html, /<link rel="icon" href="\/assets\/art\/lighthouse-crest\.webp"/);
  assert.match(html, /class="xp-meter" role="progressbar" aria-label="XP Progress"/); assert.match(html, /role="tablist"[^>]*aria-label="Adventure Hub"/);
  assert.match(html, /id="advTab1"[^>]*aria-selected="true"[^>]*aria-controls="advPanel1"/); assert.match(html, /id="advTab2"[^>]*aria-selected="false"[^>]*aria-controls="advPanel2"/);
  for (const id of ['adventureHub', 'advPanel1', 'advPanel2', 'advPanel3', 'coPageSelect', 'coAnalyzeBtn', 'coPublishGateCheck', 'coPublishBtn', 'coCommentsList', 'coAnalyticsKpis', 'coSnapSaveBtn', 'grpSelect', 'grpCheckBtn', 'grpActionsRow', 'grpThreadTabs', 'grpThreadPreview', 'grpCopyThreadBtn']) assert.ok(html.includes(`id="${id}"`), id);
  const [origDoc, attrs] = [globalThis.document, new Map<string, string>()]; const bar = { style: { width: '' }, parentElement: { setAttribute: (k: string, v: string) => attrs.set(k, v) } };
  (globalThis as unknown as { document: unknown }).document = { getElementById: (id: string) => (id === 'heroXpBar' ? bar : null) };
  try { renderHeroHeader({ hero: { levelProgressPct: 42 } }); assert.deepEqual([bar.style.width, attrs.get('aria-valuenow')], ['42%', '42']); renderHeroHeader({ hero: { levelProgressPct: 0 } }); assert.deepEqual([bar.style.width, attrs.get('aria-valuenow')], ['4%', '0']); } finally { (globalThis as unknown as { document: unknown }).document = origDoc; }
});

test('Adventures 2 & 3 HUD endpoints serve /adventures23.js and drive Company + Group routes', async () => {
  const config = liveConfig(); mkdirSync(config.home, { recursive: true });
  writeFileSync(join(config.home, 'company.json'), JSON.stringify({ orgScopesActive: true, pages: [{ slug: 'northstar', name: 'Northstar', urn: 'urn:li:organization:99001', pillars: ['local autonomy'] }, { slug: 'beta', name: 'Beta', urn: 'urn:li:organization:99002' }] }));
  writeFileSync(join(config.home, 'groups.json'), JSON.stringify([{ slug: 'builders', name: 'Builders', places: ['Colorado'], mission: ['robotics'] }]));
  const srv = await startUiServer({ config, env: { PATH: process.env.PATH, HOME: process.env.HOME }, port: 0, storedAt: async () => null, transport: fakeLinkedIn().transport });
  try {
    assert.equal((await fetch(`${srv.url}/adventures23.js`)).status, 200);
    const csrf = (await (await fetch(`${srv.url}/`)).text()).match(/<meta\s+name="linken-csrf"\s+content="([^"]+)"/i)?.[1] ?? '';
    const hdr = { 'content-type': 'application/json', 'x-linken-csrf': csrf };
    const post = (p: string, b: unknown) => fetch(`${srv.url}${p}`, { method: 'POST', headers: hdr, body: JSON.stringify(b) }).then((r) => r.json() as Promise<Record<string, unknown>>);
    assert.equal(((await (await fetch(`${srv.url}/api/company`)).json()) as { configured: boolean }).configured, true);
    assert.equal((await post('/api/company/analyze', { company: 'northstar', text: 'Shipped local autonomy v2 across 4 cells. How does your team test?' })).verdict, 'ready');
    assert.equal((await post('/api/company/comments', { company: 'northstar', mode: 'guided', add: [{ id: 'c1', text: 'Latency?' }] })).remaining, 1);
    assert.equal((await fetch(`${srv.url}/api/company/comments`, { method: 'POST', headers: hdr, body: JSON.stringify({ company: 'beta', mode: 'guided', mark_id: 'c1', mark_action: 'done' }) })).status, 400);
    assert.equal((await post('/api/company/comments', { company: 'northstar', mode: 'guided', mark_id: 'c1', mark_action: 'done' })).remaining, 0);
    assert.deepEqual([(await post('/api/company/publish', { company: 'northstar', mode: 'guided', text: 'Guided company note.' })).published, (await post('/api/company/publish', { company: 'northstar', mode: 'api', text: 'Live company note.' })).urn], [false, POST_URN]);
    assert.equal((await post('/api/analytics/sync', { company: 'northstar', snapshot: { followers: 320, impressions: 1400 } })).stored, true); assert.ok('northstar' in (((await (await fetch(`${srv.url}/api/analytics`)).json()) as { companyAnalytics: Record<string, unknown> }).companyAnalytics));
    assert.deepEqual([(await post('/api/groups/check', { group: 'builders', mode: 'request', headline: 'Robotics Engineer', location: 'Boulder, Colorado' })).verdict, (await post('/api/groups/mark', { group: 'builders', mode: 'request', action: 'approved' })).marked, (await post('/api/groups/mark', { group: 'builders', mode: 'member', action: 'warning', note: 'Halt' })).halted], ['APPROVE', 'approved', true]);
  } finally { await srv.close(); }
});
