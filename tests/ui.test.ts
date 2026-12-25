// SPDX-License-Identifier: Apache-2.0
// Linken 3D Studio HUD HTTP server tests: loopback binding, real 3D diorama PNG art, zero HTML sinks, asset path safety, and live/dry API endpoints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { writeInbox } from '../src/inbox.ts';
import { repliesAdd } from '../src/replies.ts';
import { stateOf } from '../src/state.ts';
import { startUiServer } from '../src/ui.ts';
import { createAudioController } from '../ui/audio.js';
import { parseCountInput } from '../ui/dom.js';
import { assertMode, fakeLinkedIn, liveConfig, mediaFile, POST_URN, reply } from './fake-linkedin.ts';

test('UI HUD serves HTML under strict CSP, enforces asset traversal boundaries, and runs post/comment analyzers', async () => {
  const config = liveConfig();
  mkdirSync(config.home, { recursive: true });
  writeFileSync(join(config.home, 'mission.json'), JSON.stringify({ company: 'Northstar', products: ['ShopBot'] }));
  writeFileSync(join(config.home, 'voice.md'), 'Keep posts dry, grounded, and curious.');
  const storedAt = async () => new Date(Date.now() - 5 * 86_400_000);
  const srv = await startUiServer({ config, env: { PATH: process.env.PATH, HOME: process.env.HOME }, port: 0, storedAt });
  try {
    assert.match(srv.url, /^http:\/\/127\.0\.0\.1:\d+$/);

    const htmlRes = await fetch(`${srv.url}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(htmlRes.headers.get('referrer-policy'), 'no-referrer');
    assert.match(htmlRes.headers.get('content-security-policy') ?? '', /script-src 'self'; style-src 'self'/);
    const html = await htmlRes.text();
    assert.match(html, /<!doctype html>/i);
    const csrf = html.match(/<meta\s+name="linken-csrf"\s+content="([^"]+)"/i)?.[1] ?? '';
    assert.ok(csrf.length >= 32, 'CSRF meta token injected into HUD HTML');
    const postHeaders = { 'content-type': 'application/json', 'x-linken-csrf': csrf };

    for (const [staticPath, expectType] of [
      ['/game.css', 'text/css'],
      ['/api.js', 'application/javascript'],
      ['/dom.js', 'application/javascript'],
      ['/map.js', 'application/javascript'],
      ['/adventure1.js', 'application/javascript'],
      ['/adventures23.js', 'application/javascript'],
      ['/game.js', 'application/javascript'],
      ['/character-kit-audio.js', 'application/javascript'],
      ['/audio.js', 'application/javascript'],
    ]) {
      const sRes = await fetch(`${srv.url}${staticPath}`);
      assert.equal(sRes.status, 200, `${staticPath} serves 200`);
      assert.equal(sRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(sRes.headers.get('referrer-policy'), 'no-referrer');
      assert.ok((sRes.headers.get('content-type') ?? '').startsWith(expectType));
    }

    const artRes = await fetch(`${srv.url}/assets/art/hero-linken.webp`);
    assert.equal(artRes.status, 200);
    assert.equal(artRes.headers.get('content-type'), 'image/webp');

    const imgRes = await fetch(`${srv.url}/assets/meshy/island.webp`);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get('content-type'), 'image/webp');

    const vidRes = await fetch(`${srv.url}/assets/video/title.mp4`);
    assert.equal(vidRes.status, 200);
    assert.equal(vidRes.headers.get('content-type'), 'video/mp4');

    const badPath = await fetch(`${srv.url}/assets/..%2F..%2Fpackage.json`);
    assert.equal(badPath.status, 403);

    const stateRes = await fetch(`${srv.url}/api/state`);
    assert.equal(stateRes.status, 200);
    const state = (await stateRes.json()) as {
      summary: { loaded: boolean };
      health: { keychain: { status: string; token_days_left: number | null }; voice: { loaded: boolean; chars: number }; dryRun: boolean; apiVersion: string };
      assets: { png: string[]; video: string[] };
    };
    assert.equal(state.summary.loaded, false);
    assert.equal(state.health.keychain.status, 'configured');
    assert.ok((state.health.keychain.token_days_left ?? 0) >= 50);
    assert.equal(state.health.voice.loaded, true);
    assert.ok(state.health.voice.chars > 10);
    assert.equal(state.health.dryRun, false);
    assert.ok(state.health.apiVersion.length >= 4);
    assert.ok(state.assets.png.includes('/assets/meshy/island.webp'));
    assert.ok(state.assets.video.includes('/assets/video/title.mp4'));

    const postRehearsal = await fetch(`${srv.url}/api/practice-dispatch`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ action: 'post_publish', text: 'Rehearsal post with zero network side effects.' }),
    });
    assert.equal(postRehearsal.status, 200);
    const postDry = (await postRehearsal.json()) as { dry_run: boolean; requests: Array<{ method: string; url: string }> };
    assert.equal(postDry.dry_run, true);
    assert.ok(postDry.requests.some((r) => r.method === 'POST' && r.url.includes('/rest/posts')));

    const commentRehearsal = await fetch(`${srv.url}/api/practice-dispatch`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ action: 'comment_create', target: 'urn:li:activity:999', text: 'Appreciative reply.' }),
    });
    assert.equal(commentRehearsal.status, 200);
    const commentDry = (await commentRehearsal.json()) as { dry_run: boolean; requests: Array<{ method: string; url: string }> };
    assert.equal(commentDry.dry_run, true);
    assert.ok(commentDry.requests.some((r) => r.method === 'POST' && r.url.includes('/v2/socialActions/')));

    const emptyRehearsal = await fetch(`${srv.url}/api/practice-dispatch`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ action: 'post_publish', text: '   ' }),
    });
    assert.equal(emptyRehearsal.status, 400);

    const postRes = await fetch(`${srv.url}/api/analyze-post`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ text: 'ShopBot ran 3 local tests today.\nTurns out fast checks matter.\nWhat failed first for you?', goal: 'ShopBot' }),
    });
    assert.equal(postRes.status, 200);
    const post = (await postRes.json()) as { verdict: string; score: number };
    assert.equal(post.verdict, 'ready');

    const commentRes = await fetch(`${srv.url}/api/analyze-comment`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ comment: 'ShopBot always fails in 90% of factories.' }),
    });
    assert.equal(commentRes.status, 200);
    const comment = (await commentRes.json()) as {
      factCheck: { assessment: string };
      trollCombat: { bossHp: number; moves: Array<{ id: string; hpDelta: number; heartDelta: number; trap: boolean }> };
    };
    assert.equal(comment.factCheck.assessment, 'unverified_claim');
    assert.equal(comment.trollCombat.bossHp, 100);
    assert.ok(comment.trollCombat.moves.some((m) => m.hpDelta === -65 && !m.trap));
    assert.ok(comment.trollCombat.moves.some((m) => m.heartDelta === -1 && m.trap));

    const hookRes = await fetch(`${srv.url}/api/hookshot`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ text: 'Read more https://example.com/guide today' }),
    });
    assert.equal(hookRes.status, 200);
    const hook = (await hookRes.json()) as { cleanedText: string; firstComment: string; urls: string[] };
    assert.equal(hook.cleanedText, 'Read more today');
    assert.deepEqual(hook.urls, ['https://example.com/guide']);
    assert.match(hook.firstComment, /https:\/\/example\.com\/guide/);

    const logSave = await fetch(`${srv.url}/api/post-log`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ title: 'Sanctuary Trial', pillar: 'ShopBot', impressions: 650, comments: 4, reactions: 19 }),
    });
    assert.equal(logSave.status, 200);
    const saved = (await logSave.json()) as { summary: { posts: number; rareDrops: number } };
    assert.equal(saved.summary.posts, 1);
    assert.equal(saved.summary.rareDrops, 1);
    assertMode(join(config.home, 'linken.db'), 0o600);
    const logGet = await (await fetch(`${srv.url}/api/post-log`)).json() as { entries: Array<{ title: string }> };
    assert.equal(logGet.entries[0]?.title, 'Sanctuary Trial');

    const hookEmpty = await (await fetch(`${srv.url}/api/hookshot`, {
      method: 'POST', headers: postHeaders,
      body: JSON.stringify({ text: 'Pure note with zero links' }),
    })).json() as { urls: string[]; firstComment: string };
    assert.deepEqual(hookEmpty.urls, []);
    assert.equal(hookEmpty.firstComment, '');

    for (const [sample, expectId] of [
      ['DM me on whatsapp for crypto signal!', 'spam_bot'],
      ['Total garbage scam and clueless post.', 'bad_faith_bait'],
      ['Great point, curious how that ran offline?', 'allied_signal'],
    ] as const) {
      const tcRes = await (await fetch(`${srv.url}/api/analyze-comment`, {
        method: 'POST', headers: postHeaders,
        body: JSON.stringify({ comment: sample }),
      })).json() as { trollCombat: { archetypeId: string } };
      assert.equal(tcRes.trollCombat.archetypeId, expectId);
    }

    const gStateRes = await fetch(`${srv.url}/api/game/state`);
    assert.equal(gStateRes.status, 200);
    const gState = (await gStateRes.json()) as { hero: { xp: number }; heroClasses: unknown[]; regions: unknown[] };
    assert.equal(gState.heroClasses.length, 5);
    assert.equal(gState.regions.length, 7);

    const gQuestsRes = await fetch(`${srv.url}/api/game/quests`);
    assert.equal(gQuestsRes.status, 200);
    assert.equal(((await gQuestsRes.json()) as { quests: unknown[] }).quests.length, 3);

    const gGuidesRes = await fetch(`${srv.url}/api/game/guides`);
    assert.equal(gGuidesRes.status, 200);
    const gGuides = (await gGuidesRes.json()) as { guides: unknown[]; hosts: unknown[] };
    assert.equal(gGuides.guides.length, 6);
    assert.equal(gGuides.hosts.length, 17);

    const gRadarRes = await fetch(`${srv.url}/api/game/radar`);
    assert.equal(gRadarRes.status, 200);
    assert.equal(((await gRadarRes.json()) as { pillars: unknown[] }).pillars.length, 6);

    const actClassRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: postHeaders,
      body: JSON.stringify({ action: 'set_class', heroClass: 'diplomat' }),
    });
    assert.equal(actClassRes.status, 200);
    assert.equal(((await actClassRes.json()) as { hero: { class: string } }).hero.class, 'diplomat');

    const guideRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: postHeaders,
      body: JSON.stringify({ action: 'complete_guide', guideId: 'lightbringers_code' }),
    });
    assert.equal(guideRes.status, 200);
    assert.equal(((await guideRes.json()) as { xpGained: number }).xpGained, 25);

    const outcomeActRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: postHeaders,
      body: JSON.stringify({ action: 'log_outcome', title: 'Forge trial', impressions: 700, comments: 5, reactions: 20 }),
    });
    assert.equal(outcomeActRes.status, 200);
    assert.equal(((await outcomeActRes.json()) as { outcome: { rareDrop: boolean } }).outcome.rareDrop, true);

    const sparRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: postHeaders,
      body: JSON.stringify({ action: 'spar_win', detail: 'golem' }),
    });
    assert.equal(sparRes.status, 200);
    const trapRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: postHeaders,
      body: JSON.stringify({ action: 'bait_trap', detail: 'trap' }),
    });
    assert.equal(trapRes.status, 200);
    assert.equal(((await trapRes.json()) as { hearts: number }).hearts, 4);

    const auditRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: postHeaders,
      body: JSON.stringify({ action: 'profile_audit', headline: 'Northstar ShopBot', summary: 'Open local' }),
    });
    assert.equal(auditRes.status, 200);
    assert.equal(((await auditRes.json()) as { xpGained: number }).xpGained, 30);

    const badActionRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: postHeaders,
      body: JSON.stringify({ action: 'unknown_action' }),
    });
    assert.equal(badActionRes.status, 400);

    for (const hdrs of [{ 'content-type': 'application/json' }, { 'content-type': 'application/json', 'x-linken-csrf': 'bad' }, { ...postHeaders, origin: 'https://evil.example' }, { ...postHeaders, 'sec-fetch-site': 'cross-site' }]) {
      assert.equal((await fetch(`${srv.url}/api/game/act`, { method: 'POST', headers: hdrs, body: JSON.stringify({ action: 'spar_win' }) })).status, 403);
    }
    const badHost = await new Promise<number>((ok) => httpRequest(`${srv.url}/api/state`, { headers: { host: 'evil.example:4173' } }, (r) => ok(r.statusCode ?? 0)).end());
    assert.equal(badHost, 403);

    const wrongTypeRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: { 'content-type': 'text/plain', 'x-linken-csrf': csrf },
      body: JSON.stringify({ action: 'spar_win' }),
    });
    assert.equal(wrongTypeRes.status, 415);

    stateOf(config).sql.run("UPDATE docs SET body = '{bad json' WHERE name = 'post-log'");
    const badLog = await fetch(`${srv.url}/api/post-log`);
    assert.equal(badLog.status, 400);
  } finally {
    await srv.close();
  }
});

test('all ui/*.{html,css,js} files enforce zero HTML sinks and strict CSP', () => {
  const uiDir = new URL('../ui/', import.meta.url);
  const files = readdirSync(uiDir).filter((f) => /\.(html|css|js)$/.test(f));
  assert.ok(files.includes('index.html'));
  assert.ok(files.includes('game.css'));
  assert.ok(files.includes('api.js'));
  assert.ok(files.includes('dom.js'));
  assert.ok(files.includes('map.js'));
  assert.ok(files.includes('adventure1.js'));
  assert.ok(files.includes('adventures23.js'));
  assert.ok(files.includes('game.js'));
  assert.ok(files.includes('character-kit-audio.js'));
  assert.ok(files.includes('audio.js'));
  for (const name of files) {
    const src = readFileSync(new URL(name, uiDir), 'utf8');
    assert.equal(/urn:li:/i.test(src), false, `${name} must avoid urn:li:`);
    if (name.endsWith('.html') || name.endsWith('.js')) {
      assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser/i.test(src), false, `${name} must use zero HTML sinks`);
    }
    if (name.endsWith('.html')) {
      assert.equal(/<style\b/i.test(src), false, `${name} must avoid inline <style> tags under strict CSP`);
      assert.equal(/<script(?![^>]*\ssrc=)/i.test(src), false, `${name} must avoid inline <script> tags under strict CSP`);
    }
  }
  const uiSrcDir = new URL('../ui/src/', import.meta.url);
  for (const name of readdirSync(uiSrcDir).filter((f) => f.endsWith('.ts'))) {
    const src = readFileSync(new URL(name, uiSrcDir), 'utf8');
    assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|urn:li:/i.test(src), false, `ui/src/${name} clean`);
  }
  const checkOut = execFileSync(process.execPath, ['tools/build-ui.ts', '--check'], { encoding: 'utf8' });
  assert.equal(JSON.parse(checkOut).drifted.length, 0);
  const html = readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
  assert.equal(/<section[^>]*cols-2[^>]*data-tab-panel/i.test(html), false, 'wrapper grids must not filter children by data-tab-panel');
  const textareaMatch = html.match(/<textarea id="postText"[^>]*>([\s\S]*?)<\/textarea>/);
  assert.ok(textareaMatch && !textareaMatch[1].includes('\\n'), 'default #postText must use real newlines');
  const mapSrc = readFileSync(new URL('../ui/map.js', import.meta.url), 'utf8');
  assert.match(mapSrc, /rotX\s*=\s*Math\.max/);
  assert.match(mapSrc, /\/assets\/art\/realm-banner\.webp/);
  assert.match(mapSrc, /\/assets\/meshy\/island\.webp/);
  assert.match(mapSrc, /\/assets\/meshy\/orb\.webp/);
  const cssSrc = readFileSync(new URL('../ui/game.css', import.meta.url), 'utf8');
  assert.match(cssSrc, /minmax\(0,\s*1fr\)/);
  assert.match(cssSrc, /overflow-x:\s*clip/);
  const domSrc = readFileSync(new URL('../ui/dom.js', import.meta.url), 'utf8');
  assert.match(domSrc, /summary\.halted/);
  assert.match(domSrc, /t\.triage\?\.cat/);
  assert.match(domSrc, /t\.triage\?\.move/);
  assert.equal(parseCountInput('1,200', 'Views'), 1200);
  assert.equal(parseCountInput('1,00,000', 'Views'), 100000);
  assert.equal(parseCountInput('12 000', 'Views'), 12000);
  assert.equal(parseCountInput('', 'Views'), 0);
  assert.equal(parseCountInput('   ', 'Views'), 0);
  assert.throws(() => parseCountInput('1,5', 'Likes'), /whole number/);
  assert.throws(() => parseCountInput(',', 'Likes'), /whole number/);
  assert.throws(() => parseCountInput('12abc', 'Views'), /whole number/);
  assert.match(mapSrc, /if \(settled\) return/);
  assert.match(mapSrc, /m\.trap \? 1 : 0/);
  assert.match(mapSrc, /disabled = disabled/);
  const gameSrc = readFileSync(new URL('../ui/game.js', import.meta.url), 'utf8');
  const adv1Src = readFileSync(new URL('../ui/adventure1.js', import.meta.url), 'utf8');
  assert.match(gameSrc, /if \(settled\) return/);
  assert.match(gameSrc, /m\.trap \? 1 : 0/);
  assert.match(gameSrc, /Promise\.allSettled/);
  assert.match(adv1Src, /data-tab-panel="dungeon"/);
  assert.match(gameSrc, /h\.stdioConfig \|\| h\.remoteConfig/);
  assert.match(gameSrc, /LINKEN_HELPER_CMD/);
  assert.match(gameSrc, /getJson\('\/api\/post-log'\)/);
  assert.match(gameSrc, /I disagree\./);
  assert.match(gameSrc, /saved\?\.outcome\?\.rareDrop/);
  assert.doesNotMatch(gameSrc, /saved\?\.rareDrop/);
  assert.match(mapSrc, /hitTargets\.push/);
  assert.match(html, /id="healthKeychain"/);
  assert.match(html, /id="rehearsalBtn"/);
  assert.match(html, /id="hookshotBtn"/);
  assert.match(html, /id="trollMoves"/);
  assert.match(html, /id="postLogRows"/);
});

test('UI HUD reports missing Keychain and expiring <= 7 day token warning cleanly', async () => {
  const config = liveConfig();
  mkdirSync(config.home, { recursive: true });
  const srvMissing = await startUiServer({ config, env: { PATH: process.env.PATH, HOME: process.env.HOME }, port: 0, storedAt: async () => null });
  try {
    const state = (await (await fetch(`${srvMissing.url}/api/state`)).json()) as {
      health: { keychain: { status: string }; voice: { loaded: boolean; chars: number } };
    };
    assert.equal(state.health.keychain.status, 'missing');
    assert.equal(state.health.voice.loaded, false);
    assert.equal(state.health.voice.chars, 0);
  } finally {
    await srvMissing.close();
  }

  const expiringAt = async () => new Date(Date.now() - 56 * 86_400_000);
  const srvWarn = await startUiServer({ config, env: { PATH: process.env.PATH, HOME: process.env.HOME }, port: 0, storedAt: expiringAt });
  try {
    const state = (await (await fetch(`${srvWarn.url}/api/state`)).json()) as {
      health: { keychain: { status: string; token_days_left: number; warning?: string } };
    };
    assert.equal(state.health.keychain.status, 'configured');
    assert.ok(state.health.keychain.token_days_left <= 7);
    assert.match(state.health.keychain.warning ?? '', /linken-token/);
  } finally {
    await srvWarn.close();
  }
});

test('UI HUD helper-gated GET/POST routes and publish gate enforce transport and CSRF', async () => {
  const config = liveConfig();
  mkdirSync(config.home, { recursive: true });
  writeFileSync(join(config.home, 'company.json'), JSON.stringify({ orgScopesActive: true, pages: [{ slug: 'northstar', name: 'Northstar', urn: 'urn:li:organization:99001', pillars: ['local-first'] }] }));
  writeFileSync(join(config.home, 'groups.json'), JSON.stringify([{ slug: 'builders', name: 'Builders', places: ['Colorado'], mission: ['robotics'] }]));
  repliesAdd({ items: [{ link: `https://www.linkedin.com/feed/update/${POST_URN}/?commentUrn=urn%3Ali%3Acomment%3A%28share%3A7000000000000000001%2C111%29`, text: 'Nice writeup!' }] }, config);
  writeInbox(config, [{ id: 'thr-1', title: 'Sync', with: ['Alex'], last: '2026-12-10T10:00:00Z', unread: false, messages: [{ from: 'Alex', to: 'Me', at: '2026-12-10T10:00:00Z', text: 'Ping?', mine: false }] }]);

  const csrfHdr = async (url: string) => ({ 'content-type': 'application/json', 'x-linken-csrf': (await (await fetch(`${url}/`)).text()).match(/<meta\s+name="linken-csrf"\s+content="([^"]+)"/i)?.[1] ?? '' });
  const unconf = await startUiServer({ config, env: { PATH: process.env.PATH, HOME: process.env.HOME }, port: 0, storedAt: async () => null });
  try {
    const hdr = await csrfHdr(unconf.url);
    assert.equal((await fetch(`${unconf.url}/api/publish`, { method: 'POST', headers: hdr, body: JSON.stringify({ text: 'Blocked' }) })).status, 400);
    assert.equal((await fetch(`${unconf.url}/api/company/publish`, { method: 'POST', headers: hdr, body: JSON.stringify({ company: 'northstar', mode: 'api', text: 'Blocked' }) })).status, 400);
    const guided = await (await fetch(`${unconf.url}/api/company/publish`, { method: 'POST', headers: hdr, body: JSON.stringify({ company: 'northstar', mode: 'guided', text: 'Guided local-first note.' }) })).json() as { mode: string; published: boolean };
    assert.deepEqual([guided.mode, guided.published], ['guided', false]);
  } finally { await unconf.close(); }

  const fake = fakeLinkedIn({
    'GET /rest/memberCreatorPostAnalytics': () => reply(200, { elements: [{ count: 120 }] }),
    'GET /rest/memberFollowersCount': () => reply(200, { elements: [{ memberFollowersCount: 42 }] }),
    'GET /rest/connections': () => reply(200, { firstDegreeSize: 88 }),
  });
  const srv = await startUiServer({ config, env: { PATH: process.env.PATH, HOME: process.env.HOME }, port: 0, storedAt: async () => null, transport: fake.transport });
  try {
    const hdr = await csrfHdr(srv.url);
    const getOk = async (p: string) => { const r = await fetch(`${srv.url}${p}`); assert.equal(r.status, 200, p); return r.json() as Promise<Record<string, unknown>>; };
    const postOk = async (p: string, b: unknown) => { const r = await fetch(`${srv.url}${p}`, { method: 'POST', headers: hdr, body: JSON.stringify(b) }); assert.equal(r.status, 200, p); return r.json() as Promise<Record<string, unknown>>; };
    const replies = await getOk('/api/replies') as { waiting: number; items: Array<{ id: string }> };
    assert.deepEqual([replies.waiting, (await getOk('/api/inbox')).waiting, (await getOk('/api/connections')).loaded, (await getOk('/api/company')).configured], [1, 1, false, true]);
    assert.ok(Array.isArray((await getOk('/api/groups')).groups) && 'outcomes' in (await getOk('/api/analytics')));
    assert.deepEqual([(await postOk('/api/replies/mark', { id: replies.items[0].id, action: 'done' })).marked, (await postOk('/api/inbox/mark', { thread: 'thr-1', action: 'done' })).marked, (await postOk('/api/groups/check', { group: 'builders', mode: 'request', headline: 'Robotics lead', location: 'Colorado' })).verdict, (await postOk('/api/groups/mark', { group: 'builders', mode: 'request', action: 'approved' })).marked], ['done', 'done', 'APPROVE', 'approved']);
    assert.deepEqual([(await postOk('/api/company/analyze', { company: 'northstar', text: 'Local-first check on 3 cells.' })).org_scopes_active, (await postOk('/api/company/comments', { company: 'northstar', mode: 'guided', add: [{ id: 'c1', text: 'Good data' }] })).remaining, (await postOk('/api/analytics/sync', { includeFollowers: true })).scope, (await postOk('/api/analytics/sync', { mode: 'guided' })).mode], [true, 1, 'member', 'guided']);
    for (const snap of [{ followers: '1,200' }, { period: 'x'.repeat(81) }]) assert.equal((await fetch(`${srv.url}/api/analytics/sync`, { method: 'POST', headers: hdr, body: JSON.stringify({ snapshot: snap }) })).status, 400);
    assert.equal(((await postOk('/api/analytics/sync', { company: 'northstar', snapshot: { followers: 50, note: 'n'.repeat(250) } })).snapshot as { note: string }).note.length, 250);
    assert.equal((await postOk('/api/publish', { text: 'Live post through transport gate.' })).urn, POST_URN);
    assert.equal((await postOk('/api/company/publish', { company: 'northstar', mode: 'api', text: 'Company post with attachment.', media: mediaFile('launch.png') })).published, true);
    assert.ok(fake.calls.some((c) => c.method === 'PUT' && c.url.includes('/dms-uploads/')) && fake.calls.some((c) => c.method === 'POST' && c.url.includes('/rest/posts')));
    assert.equal((await postOk('/api/connections/rate', { action: 'warning', note: 'Slow down' })).halted, true);
    assert.equal((await fetch(`${srv.url}/api/publish`, { method: 'POST', headers: hdr, body: JSON.stringify({ text: 'Halted' }) })).status, 400);
  } finally { await srv.close(); }
});

test('createAudioController delegates chimes to character-kit procedural SFX and honors mute state', () => {
  const prevAudio = (globalThis as { AudioContext?: unknown }).AudioContext;
  let started = 0;
  let stopped = 0;
  class MockAudioContext {
    currentTime = 0;
    state = 'running';
    destination = {};
    createOscillator() {
      return {
        type: 'sine',
        frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
        start() { started += 1; },
        stop() { stopped += 1; },
      };
    }
    createGain() {
      return {
        gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
      };
    }
  }
  (globalThis as { AudioContext?: unknown }).AudioContext = MockAudioContext;
  try {
    const audio = createAudioController();
    assert.equal(audio.isMuted(), false);
    audio.playChime('chime');
    audio.playChime('chest');
    audio.playChime('hit');
    audio.playChime('warn');
    assert.equal(started, 8);
    assert.equal(stopped, 8);
    assert.equal(audio.toggleMute(), true);
    assert.equal(audio.isMuted(), true);
    audio.playChime('chime');
    assert.equal(started, 8);
    assert.equal(audio.toggleMute(), false);
  } finally {
    if (prevAudio === undefined) delete (globalThis as { AudioContext?: unknown }).AudioContext;
    else (globalThis as { AudioContext?: unknown }).AudioContext = prevAudio;
  }
});
