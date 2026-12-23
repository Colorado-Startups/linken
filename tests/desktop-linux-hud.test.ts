// SPDX-License-Identifier: Apache-2.0
// Tests Linux desktop HUD staging, desktop-api.js 3-Adventure state bridge, Flatpak manifest/metainfo, and doc alignment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageLinuxHud } from '../tools/stage-linux-hud.ts';
import { createDesktopHudApi } from '../desktop-linux/dist/desktop-api.js';

const ROOT = new URL('..', import.meta.url);
const readRel = (p: string) => readFileSync(new URL(p, ROOT), 'utf8');

test('stageLinuxHud emits the playable 3-Adventure HUD, Vault drawer, and safe approval modal', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'linken-stage-'));
  try {
    const res = stageLinuxHud(tmp);
    assert.ok(res.files.includes('index.html'));
    for (const rel of [
      'index.html',
      'game.css',
      'game.js',
      'api.js',
      'dom.js',
      'map.js',
      'audio.js',
      'adventure1.js',
      'adventures23.js',
      'desktop-api.js',
      'app.js',
      'styles.css',
      'approve.html',
      'approve.js',
      'assets/art/hero-linken.webp',
      'assets/meshy/island.webp',
      'assets/video/title.mp4',
    ]) {
      assert.ok(existsSync(join(tmp, rel)), `missing staged file: ${rel}`);
    }
    const html = readFileSync(join(tmp, 'index.html'), 'utf8');
    assert.match(html, /Sitting: 0\/25/);
    assert.doesNotMatch(html, /Sitting: 0\/10/);
    assert.doesNotMatch(html, /href=["']\/styles\.css["']/);
    assert.match(html, /src="\/desktop-api\.js"/);
    assert.match(html, /src="\/game\.js"/);
    assert.match(html, /src="\/app\.js"/);
    for (const id of [
      'advTab1', 'advTab2', 'advTab3', 'vaultToggleBtn', 'desktopVaultPanel',
      'statusLine', 'keyringSummary', 'secretKey', 'secretSaveBtn', 'cfDeployBtn',
      'ghCreateRepoBtn', 'exportStateBtn', 'saveStateBtn', 'loadStateBtn', 'desktopResetStateBtn',
    ]) {
      assert.ok(html.includes(`id="${id}"`), `missing staged element id: ${id}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('createDesktopHudApi drives all 3 Adventures, persists state, and recovers from corrupt JSON', async () => {
  let stored: string | null = null;
  const api = createDesktopHudApi({
    loadState: async () => stored,
    saveState: async (json: string) => { stored = json; },
    secretHas: async () => true,
  });

  const post = (p: string, b: unknown) => api.handle(p, { method: 'POST', body: JSON.stringify(b) });
  const get = (p: string) => api.handle(p, { method: 'GET' });

  const s0 = await get('/api/state');
  assert.equal(s0.status, 200);
  assert.equal((s0.data as { health: { keychain: { status: string } } }).health.keychain.status, 'configured');

  const forge = await post('/api/analyze-post', { text: 'Shipped 3 local checks today.\nFast feedback wins.\nWhat failed first?', goal: 'checks' });
  assert.equal((forge.data as { verdict: string }).verdict, 'ready');

  const boss = await post('/api/analyze-comment', { comment: '100% of independent benchmarks prove spreadsheets always win.' });
  assert.equal((boss.data as { trollCombat: { archetypeName: string; bossHp: number } }).trollCombat.archetypeName, 'Fake-Stat Phantom');
  assert.equal((boss.data as { trollCombat: { bossHp: number } }).trollCombat.bossHp, 100);

  await post('/api/game/act', { action: 'complete_guide', guideId: 'lightbringers_code' });
  await post('/api/game/act', { action: 'claim_quest', questId: 'daily_beacon' });
  await post('/api/notifications/mark', { id: 'n-1', action: 'done' });
  const gs = (await get('/api/game/state')).data as { hero: { xp: number }; guidesDone: string[] };
  assert.equal(gs.hero.xp, 15 + 25 + 40 + 10);
  assert.ok(gs.guidesDone.includes('lightbringers_code'));

  const coPub = (await post('/api/company/publish', { text: 'Guided post text.' })).data as { mode: string; published: boolean };
  assert.deepEqual([coPub.mode, coPub.published], ['guided', false]);
  const coSnap = (await post('/api/analytics/sync', { company: 'colorado-builders', snapshot: { followers: 120, impressions: 640 } })).data as { stored: boolean };
  assert.equal(coSnap.stored, true);

  const grpBefore = (await get('/api/groups')).data as { pace: { today: { cap: number }; sitting: { cap: number } } };
  assert.deepEqual([grpBefore.pace.today.cap, grpBefore.pace.sitting.cap], [25, 25]);
  const chk = (await post('/api/groups/check', { group: 'front-range-builders', mode: 'request', headline: 'Robotics Engineer', location: 'Boulder, Colorado' })).data as { verdict: string };
  assert.equal(chk.verdict, 'APPROVE');

  assert.ok(stored && stored.includes('lightbringers_code'));
  const reloaded = createDesktopHudApi({ loadState: async () => stored, saveState: async () => {}, secretHas: async () => false });
  const rs = (await reloaded.handle('/api/game/state')).data as { hero: { xp: number } };
  assert.equal(rs.hero.xp, 90);

  await post('/api/groups/mark', { group: 'front-range-builders', mode: 'member', action: 'warning', note: 'Halt test' });
  assert.equal((await post('/api/publish', { text: 'Should block' })).status, 400);

  const corrupt = createDesktopHudApi({ loadState: async () => '{not valid json', saveState: async (j: string) => { stored = j; } });
  const cs = (await corrupt.handle('/api/state')).data as { health: { keychain: { warning: string } } };
  assert.match(cs.health.keychain.warning, /recovery mode/i);
  await corrupt.reset();
  assert.equal(corrupt.getCorruptWarning(), '');
});

test('Flatpak manifest, AppStream metainfo, tauri.conf.json, and docs align cleanly', () => {
  const conf = JSON.parse(readRel('desktop-linux/src-tauri/tauri.conf.json')) as { identifier: string; version: string; shortDescription?: string; bundle: { shortDescription: string }; app: { security: { csp: string } } };
  const stageConf = JSON.parse(readRel('desktop-linux/src-tauri/tauri.stage.conf.json')) as { build: { frontendDist: string } };
  const manifest = readRel('desktop-linux/flatpak/org.coloradostartups.linken.yml');
  const metainfo = readRel('desktop-linux/flatpak/org.coloradostartups.linken.metainfo.xml');
  const wiki = readRel('docs/wiki/Realm-Regions-and-HUD.md');
  const linuxReadme = readRel('desktop-linux/README.md');
  const setupDoc = readRel('docs/setup.md');

  assert.equal(stageConf.build.frontendDist, '../dist-stage');
  assert.match(conf.app.security.csp, /connect-src 'self' ipc: http:\/\/ipc\.localhost/);
  assert.match(conf.bundle.shortDescription, /3-Adventure/);
  assert.ok(manifest.includes(`id: ${conf.identifier}`));
  assert.match(manifest, /runtime: org\.gnome\.Platform/);
  assert.match(manifest, /runtime-version: '48'/);
  assert.ok(metainfo.includes(`<id>${conf.identifier}</id>`));
  assert.ok(metainfo.includes(`<release version="${conf.version}"`));
  assert.ok(metainfo.includes('<project_license>Apache-2.0</project_license>'));
  assert.match(wiki, /Sitting: 0\/25/);
  assert.match(wiki, /25\/25 Pace/);
  assert.doesNotMatch(wiki, /Sitting: 0\/10|25\/10 Pace/);
  assert.match(linuxReadme, /APPIMAGE_EXTRACT_AND_RUN=1/);
  assert.match(linuxReadme, /flatpak uninstall --user/);
  assert.match(linuxReadme, /v1\.5\.2/);
  assert.match(setupDoc, /linken-token --read/);
  for (const [name, text] of Object.entries({ manifest, metainfo, wiki, linuxReadme, setupDoc })) {
    assert.equal(text.includes('\u2014'), false, `${name} must not contain em dashes`);
    assert.doesNotMatch(text, /\b(Zelda|Ocarina of Time|Hyrule)\b/i, `${name} must exclude third-party trademarks`);
  }
});
