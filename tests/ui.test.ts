// SPDX-License-Identifier: Apache-2.0
// Linken 3D Studio HUD HTTP server tests: loopback binding, zero SVG rule, asset path safety, and live/dry API endpoints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stateOf } from '../src/state.ts';
import { startUiServer } from '../src/ui.ts';
import { parseCountInput } from '../ui/dom.js';
import { assertMode, liveConfig } from './fake-linkedin.ts';

test('UI HUD serves HTML without SVG, enforces asset traversal boundaries, and runs post/comment analyzers', async () => {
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
    assert.equal(/<svg/i.test(html), false, 'UI must contain zero <svg elements');
    assert.equal(/\.svg\b/i.test(html), false, 'UI must contain zero .svg references');

    for (const [staticPath, expectType] of [
      ['/game.css', 'text/css'],
      ['/dom.js', 'application/javascript'],
      ['/map.js', 'application/javascript'],
      ['/game.js', 'application/javascript'],
      ['/audio.js', 'application/javascript'],
    ]) {
      const sRes = await fetch(`${srv.url}${staticPath}`);
      assert.equal(sRes.status, 200, `${staticPath} serves 200`);
      assert.equal(sRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(sRes.headers.get('referrer-policy'), 'no-referrer');
      assert.ok((sRes.headers.get('content-type') ?? '').startsWith(expectType));
    }

    const artRes = await fetch(`${srv.url}/assets/art/hero-linken.png`);
    assert.equal(artRes.status, 200);
    assert.equal(artRes.headers.get('content-type'), 'image/png');

    const imgRes = await fetch(`${srv.url}/assets/meshy/island.png`);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get('content-type'), 'image/png');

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
    assert.ok(state.assets.png.includes('/assets/meshy/island.png'));
    assert.ok(state.assets.video.includes('/assets/video/title.mp4'));

    const postRehearsal = await fetch(`${srv.url}/api/practice-dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'post_publish', text: 'Rehearsal post with zero network side effects.' }),
    });
    assert.equal(postRehearsal.status, 200);
    const postDry = (await postRehearsal.json()) as { dry_run: boolean; requests: Array<{ method: string; url: string }> };
    assert.equal(postDry.dry_run, true);
    assert.ok(postDry.requests.some((r) => r.method === 'POST' && r.url.includes('/rest/posts')));

    const commentRehearsal = await fetch(`${srv.url}/api/practice-dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'comment_create', target: 'urn:li:activity:999', text: 'Appreciative reply.' }),
    });
    assert.equal(commentRehearsal.status, 200);
    const commentDry = (await commentRehearsal.json()) as { dry_run: boolean; requests: Array<{ method: string; url: string }> };
    assert.equal(commentDry.dry_run, true);
    assert.ok(commentDry.requests.some((r) => r.method === 'POST' && r.url.includes('/v2/socialActions/')));

    const emptyRehearsal = await fetch(`${srv.url}/api/practice-dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'post_publish', text: '   ' }),
    });
    assert.equal(emptyRehearsal.status, 400);

    const postRes = await fetch(`${srv.url}/api/analyze-post`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'ShopBot ran 3 local tests today.\nTurns out fast checks matter.\nWhat failed first for you?', goal: 'ShopBot' }),
    });
    assert.equal(postRes.status, 200);
    const post = (await postRes.json()) as { verdict: string; score: number };
    assert.equal(post.verdict, 'ready');

    const commentRes = await fetch(`${srv.url}/api/analyze-comment`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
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
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Read more https://example.com/guide today' }),
    });
    assert.equal(hookRes.status, 200);
    const hook = (await hookRes.json()) as { cleanedText: string; firstComment: string; urls: string[] };
    assert.equal(hook.cleanedText, 'Read more today');
    assert.deepEqual(hook.urls, ['https://example.com/guide']);
    assert.match(hook.firstComment, /https:\/\/example\.com\/guide/);

    const logSave = await fetch(`${srv.url}/api/post-log`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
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
      method: 'POST', headers: { 'content-type': 'application/json' },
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
        method: 'POST', headers: { 'content-type': 'application/json' },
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
    assert.equal(gGuides.hosts.length, 8);

    const gRadarRes = await fetch(`${srv.url}/api/game/radar`);
    assert.equal(gRadarRes.status, 200);
    assert.equal(((await gRadarRes.json()) as { pillars: unknown[] }).pillars.length, 6);

    const actClassRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'set_class', heroClass: 'diplomat' }),
    });
    assert.equal(actClassRes.status, 200);
    assert.equal(((await actClassRes.json()) as { hero: { class: string } }).hero.class, 'diplomat');

    const guideRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'complete_guide', guideId: 'lightbringers_code' }),
    });
    assert.equal(guideRes.status, 200);
    assert.equal(((await guideRes.json()) as { xpGained: number }).xpGained, 25);

    const outcomeActRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'log_outcome', title: 'Forge trial', impressions: 700, comments: 5, reactions: 20 }),
    });
    assert.equal(outcomeActRes.status, 200);
    assert.equal(((await outcomeActRes.json()) as { outcome: { rareDrop: boolean } }).outcome.rareDrop, true);

    const sparRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'spar_win', detail: 'golem' }),
    });
    assert.equal(sparRes.status, 200);
    const trapRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'bait_trap', detail: 'trap' }),
    });
    assert.equal(trapRes.status, 200);
    assert.equal(((await trapRes.json()) as { hearts: number }).hearts, 4);

    const auditRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'profile_audit', headline: 'Northstar ShopBot', summary: 'Open local' }),
    });
    assert.equal(auditRes.status, 200);
    assert.equal(((await auditRes.json()) as { xpGained: number }).xpGained, 30);

    const badActionRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'unknown_action' }),
    });
    assert.equal(badActionRes.status, 400);

    const csrfOriginRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ action: 'spar_win' }),
    });
    assert.equal(csrfOriginRes.status, 403);

    const wrongTypeRes = await fetch(`${srv.url}/api/game/act`, {
      method: 'POST', headers: { 'content-type': 'text/plain' },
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

test('all ui/*.{html,css,js} files enforce zero SVG, zero HTML sinks, zero em dashes, and zero Nintendo marks', () => {
  const uiDir = new URL('../ui/', import.meta.url);
  const files = readdirSync(uiDir).filter((f) => /\.(html|css|js)$/.test(f));
  assert.ok(files.includes('index.html'));
  assert.ok(files.includes('game.css'));
  assert.ok(files.includes('dom.js'));
  assert.ok(files.includes('map.js'));
  assert.ok(files.includes('game.js'));
  assert.ok(files.includes('audio.js'));
  for (const name of files) {
    const src = readFileSync(new URL(name, uiDir), 'utf8');
    assert.equal(/\u2014| \u2013 /.test(src), false, `${name} must avoid em dashes`);
    assert.equal(/<svg|\.svg\b/i.test(src), false, `${name} must have zero <svg or .svg`);
    assert.equal(/\bzelda\b|ocarina of time|\bhyrule\b/i.test(src), false, `${name} must avoid Nintendo marks`);
    if (name.endsWith('.html') || name.endsWith('.js')) {
      assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser/i.test(src), false, `${name} must use zero HTML sinks`);
    }
    if (name.endsWith('.html')) {
      assert.equal(/<style\b/i.test(src), false, `${name} must avoid inline <style> tags under strict CSP`);
      assert.equal(/<script(?![^>]*\ssrc=)/i.test(src), false, `${name} must avoid inline <script> tags under strict CSP`);
    }
  }
  const html = readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
  assert.equal(/<section[^>]*cols-2[^>]*data-tab-panel/i.test(html), false, 'wrapper grids must not filter children by data-tab-panel');
  const textareaMatch = html.match(/<textarea id="postText"[^>]*>([\s\S]*?)<\/textarea>/);
  assert.ok(textareaMatch && !textareaMatch[1].includes('\\n'), 'default #postText must use real newlines');
  const mapSrc = readFileSync(new URL('../ui/map.js', import.meta.url), 'utf8');
  assert.match(mapSrc, /rotX\s*=\s*Math\.max/);
  assert.match(mapSrc, /\/assets\/art\/realm-banner\.png/);
  assert.match(mapSrc, /\/assets\/meshy\/island\.png/);
  assert.match(mapSrc, /\/assets\/meshy\/orb\.png/);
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
  assert.match(gameSrc, /if \(settled\) return/);
  assert.match(gameSrc, /m\.trap \? 1 : 0/);
  assert.match(gameSrc, /Promise\.allSettled/);
  assert.match(gameSrc, /data-tab-panel="dungeon"/);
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
