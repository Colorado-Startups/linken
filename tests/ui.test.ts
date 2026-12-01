// SPDX-License-Identifier: Apache-2.0
// Zelda 3D Visual HUD HTTP server tests: loopback binding, zero SVG rule, asset path safety, and live/dry API endpoints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startUiServer } from '../src/ui.ts';
import { liveConfig } from './fake-linkedin.ts';

test('UI HUD serves HTML without SVG, enforces asset traversal boundaries, and runs post/comment analyzers', async () => {
  const config = liveConfig();
  mkdirSync(config.home, { recursive: true });
  writeFileSync(join(config.home, 'mission.json'), JSON.stringify({ company: 'Northstar', products: ['ShopBot'] }));
  const srv = await startUiServer({ config, env: { PATH: process.env.PATH, HOME: process.env.HOME }, port: 0 });
  try {
    assert.match(srv.url, /^http:\/\/127\.0\.0\.1:\d+$/);

    const htmlRes = await fetch(`${srv.url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.equal(/<svg/i.test(html), false, 'UI must contain zero <svg elements');
    assert.equal(/\.svg\b/i.test(html), false, 'UI must contain zero .svg references');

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
    const state = (await stateRes.json()) as { summary: { loaded: boolean }; assets: { png: string[]; video: string[] } };
    assert.equal(state.summary.loaded, false);
    assert.ok(state.assets.png.includes('/assets/meshy/island.png'));
    assert.ok(state.assets.video.includes('/assets/video/title.mp4'));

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
    const comment = (await commentRes.json()) as { factCheck: { assessment: string } };
    assert.equal(comment.factCheck.assessment, 'unverified_claim');
  } finally {
    await srv.close();
  }
});

test('bundled ui/index.html contains zero em dashes, zero SVG tags, real textarea newlines, vertical drag, and dynamic risk styling', () => {
  const html = readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
  assert.equal(/\u2014| \u2013 /.test(html), false);
  assert.equal(/<svg/i.test(html), false);
  const textareaMatch = html.match(/<textarea id="postText"[^>]*>([\s\S]*?)<\/textarea>/);
  assert.ok(textareaMatch && !textareaMatch[1].includes('\\n'), 'default #postText must use real newlines');
  assert.match(html, /rotX\s*=\s*Math\.max/);
  assert.match(html, /badge danger/);
});
