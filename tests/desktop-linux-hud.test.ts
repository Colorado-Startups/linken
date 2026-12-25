// SPDX-License-Identifier: Apache-2.0
// Tests Linux desktop HUD staging, desktop-api.js 3-Adventure state bridge, Flatpak manifest/metainfo, and doc alignment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageLinuxHud } from '../tools/stage-linux-hud.ts';
import { createDesktopHudApi, MAX_NOTIFICATIONS, MAX_STATE_BYTES } from '../desktop-linux/dist/desktop-api.js';
import { ARM_MS, initApprove, sha256Hex } from '../desktop-linux/dist/approve.js';
import { safeLinkedInUrl } from '../ui/adventure1.js';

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
    const approveHtml = readFileSync(join(tmp, 'approve.html'), 'utf8');
    assert.match(approveHtml, /<script type="module" src="\.\/approve\.js"><\/script>/);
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
  const conf = JSON.parse(readRel('desktop-linux/src-tauri/tauri.conf.json')) as { identifier: string; version: string; shortDescription?: string; bundle: { shortDescription: string; linux?: { appimage?: { bundleMediaFramework?: boolean } } }; app: { security: { csp: string } } };
  const stageConf = JSON.parse(readRel('desktop-linux/src-tauri/tauri.stage.conf.json')) as { build: { frontendDist: string } };
  const manifest = readRel('desktop-linux/flatpak/org.coloradostartups.linken.yml');
  const metainfo = readRel('desktop-linux/flatpak/org.coloradostartups.linken.metainfo.xml');
  const wiki = readRel('docs/wiki/Realm-Regions-and-HUD.md');
  const linuxReadme = readRel('desktop-linux/README.md');
  const setupDoc = readRel('docs/setup.md');

  assert.equal(stageConf.build.frontendDist, '../dist-stage');
  assert.match(conf.app.security.csp, /connect-src 'self' ipc: http:\/\/ipc\.localhost/);
  assert.match(conf.bundle.shortDescription, /3-Adventure/);
  assert.equal(conf.bundle.linux?.appimage?.bundleMediaFramework, true);
  assert.ok(manifest.includes(`id: ${conf.identifier}`));
  assert.match(manifest, /runtime: org\.gnome\.Platform/);
  assert.match(manifest, /runtime-version: '51'/);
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

function createFakeApproveDom() {
  const focusLog: string[] = [];
  const docListeners = new Map<string, Array<(event: unknown) => void>>();
  const makeEl = (id: string) => {
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    return {
      id,
      disabled: id === 'approveBtn',
      textContent: '',
      focus() { focusLog.push(id); },
      addEventListener(type: string, fn: (event: unknown) => void) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      click() {
        for (const fn of listeners.get('click') ?? []) fn({ type: 'click' });
      },
    };
  };
  const elements = new Map([
    ['approveBtn', makeEl('approveBtn')],
    ['denyBtn', makeEl('denyBtn')],
    ['digestPill', makeEl('digestPill')],
    ['payloadBox', makeEl('payloadBox')],
    ['approveError', makeEl('approveError')],
  ]);
  const doc = {
    getElementById(id: string) { return elements.get(id) ?? null; },
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    dispatchKey(key: string) {
      let prevented = false;
      const event = { key, preventDefault() { prevented = true; } };
      for (const fn of docListeners.get('keydown') ?? []) fn(event);
      return prevented;
    },
  };
  return { doc, elements, focusLog };
}

test('approve.js verifies SHA-256, delays arming by 400ms, keeps Cancel focused, and binds Escape', async () => {
  assert.equal(ARM_MS, 400);
  const payload = JSON.stringify({ action: 'cf_deploy', script: 'linken-edge-health' });
  const digest = createHash('sha256').update(payload, 'utf8').digest('hex');
  assert.equal(await sha256Hex(payload), digest);

  // 1. Valid payload: disabled at 0ms, Cancel focused, enabled only after 400ms timer fires.
  const dom1 = createFakeApproveDom();
  const calls1: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const timers1: Array<{ id: number; fn: () => void; ms: number; cleared: boolean }> = [];
  const ctrl1 = initApprove({
    doc: dom1.doc,
    invoke: async (cmd: string, args?: Record<string, unknown>) => {
      calls1.push({ cmd, args });
      if (cmd === 'approve_ready') return { payload, digest };
      return true;
    },
    setTimer: (fn: () => void, ms: number) => {
      const entry = { id: timers1.length + 1, fn, ms, cleared: false };
      timers1.push(entry);
      return entry.id;
    },
    clearTimer: (id: number) => {
      const hit = timers1.find((t) => t.id === id);
      if (hit) hit.cleared = true;
    },
  });
  await ctrl1.ready;
  assert.equal(dom1.elements.get('approveBtn')!.disabled, true);
  assert.equal(dom1.focusLog.at(-1), 'denyBtn');
  assert.equal(timers1.length, 1);
  assert.equal(timers1[0].ms, 400);

  // Clicking Approve before 400ms must not call approve_answer.
  dom1.elements.get('approveBtn')!.click();
  await ctrl1.answer(true);
  assert.equal(calls1.filter((c) => c.cmd === 'approve_answer').length, 0);

  // Fire 400ms timer: Approve enables, Cancel stays focused.
  timers1[0].fn();
  assert.equal(dom1.elements.get('approveBtn')!.disabled, false);
  assert.equal(dom1.focusLog.at(-1), 'denyBtn');
  dom1.elements.get('approveBtn')!.click();
  await Promise.resolve();
  assert.deepEqual(calls1.at(-1), { cmd: 'approve_answer', args: { approved: true, digest } });

  // 2. Escape before arm delay cancels immediately and clears pending timer.
  const dom2 = createFakeApproveDom();
  const calls2: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const timers2: Array<{ id: number; fn: () => void; ms: number; cleared: boolean }> = [];
  const ctrl2 = initApprove({
    doc: dom2.doc,
    invoke: async (cmd: string, args?: Record<string, unknown>) => {
      calls2.push({ cmd, args });
      if (cmd === 'approve_ready') return { payload, digest };
      return true;
    },
    setTimer: (fn: () => void, ms: number) => {
      const entry = { id: timers2.length + 1, fn, ms, cleared: false };
      timers2.push(entry);
      return entry.id;
    },
    clearTimer: (id: number) => {
      const hit = timers2.find((t) => t.id === id);
      if (hit) hit.cleared = true;
    },
  });
  await ctrl2.ready;
  assert.equal(dom2.doc.dispatchKey('Escape'), true);
  await Promise.resolve();
  assert.equal(timers2[0].cleared, true);
  assert.deepEqual(calls2.at(-1), { cmd: 'approve_answer', args: { approved: false, digest } });
  timers2[0].fn();
  assert.equal(dom2.elements.get('approveBtn')!.disabled, true);

  // 3. Digest mismatch / tampered payload fails closed and still permits Cancel.
  const dom3 = createFakeApproveDom();
  const calls3: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  let timerCount3 = 0;
  const ctrl3 = initApprove({
    doc: dom3.doc,
    invoke: async (cmd: string, args?: Record<string, unknown>) => {
      calls3.push({ cmd, args });
      if (cmd === 'approve_ready') return { payload: `${payload} `, digest };
      return true;
    },
    setTimer: () => { timerCount3 += 1; return timerCount3; },
    clearTimer: () => {},
  });
  await ctrl3.ready;
  assert.equal(timerCount3, 0);
  assert.equal(dom3.elements.get('approveBtn')!.disabled, true);
  assert.equal(dom3.elements.get('denyBtn')!.disabled, false);
  assert.equal(dom3.elements.get('digestPill')!.textContent, 'Digest mismatch');
  assert.match(dom3.elements.get('approveError')!.textContent, /verification failed/i);
  assert.equal(dom3.focusLog.at(-1), 'denyBtn');
  await ctrl3.answer(true);
  assert.equal(calls3.filter((c) => c.cmd === 'approve_answer').length, 0);
  dom3.elements.get('denyBtn')!.click();
  await Promise.resolve();
  assert.deepEqual(calls3.at(-1), { cmd: 'approve_answer', args: { approved: false, digest: '' } });

  // 4. Early Escape before approve_ready resolves (even if cancel rejects) never schedules arming or enables Approve.
  const dom4 = createFakeApproveDom();
  let resolveReady!: (v: { payload: string; digest: string }) => void;
  let timerCount4 = 0;
  const ctrl4 = initApprove({
    doc: dom4.doc,
    invoke: async (cmd: string) => {
      if (cmd === 'approve_ready') {
        return await new Promise<{ payload: string; digest: string }>((resolve) => { resolveReady = resolve; });
      }
      throw new Error('IPC transient error');
    },
    setTimer: () => { timerCount4 += 1; return timerCount4; },
    clearTimer: () => {},
  });
  assert.equal(dom4.doc.dispatchKey('Escape'), true);
  await Promise.resolve();
  await Promise.resolve();
  resolveReady({ payload, digest });
  await ctrl4.ready;
  assert.equal(timerCount4, 0);
  assert.equal(dom4.elements.get('approveBtn')!.disabled, true);
  assert.equal(dom4.elements.get('denyBtn')!.disabled, false);
  await ctrl4.answer(true);
  assert.equal(dom4.elements.get('approveBtn')!.disabled, true);
  assert.equal(dom4.focusLog.at(-1), 'denyBtn');
});

test('desktop-api.js caps notifications, enforces 128 KiB UTF-8 limit, and rolls back on save failure', async () => {
  let stored: string | null = null;
  let saveCalls = 0;
  let failNextSave = false;
  const api = createDesktopHudApi({
    loadState: async () => stored,
    saveState: async (json: string) => {
      saveCalls += 1;
      assert.ok(Buffer.byteLength(json, 'utf8') <= MAX_STATE_BYTES, 'saveState must never receive > 128 KiB UTF-8');
      if (failNextSave) {
        failNextSave = false;
        throw new Error(`State exceeds ${MAX_STATE_BYTES} bytes limit`);
      }
      stored = json;
    },
    secretHas: async () => true,
  });

  const post = (p: string, b: unknown) => api.handle(p, { method: 'POST', body: JSON.stringify(b) });

  // 1. Empty and over-25 batches rejected cleanly without saving.
  const emptyBatch = await post('/api/notifications/add', { items: [] });
  assert.equal(emptyBatch.status, 400);
  const tooMany = await post('/api/notifications/add', {
    items: Array.from({ length: 26 }, (_, i) => ({ text: `Extra ${i}` })),
  });
  assert.equal(tooMany.status, 400);
  assert.equal(saveCalls, 0);

  // 2. Notification queue stays capped at MAX_NOTIFICATIONS and drops oldest done entries before pending.
  assert.equal(MAX_STATE_BYTES, 128 * 1024);
  assert.equal((await post('/api/notifications/mark', { id: 'n-1', action: 'done' })).status, 200);
  for (let batch = 0; batch < 10; batch += 1) {
    const items = Array.from({ length: 25 }, (_, i) => ({
      text: `Batch ${batch} item ${i}`,
      kind: 'comment',
    }));
    const res = await post('/api/notifications/add', { items });
    assert.equal(res.status, 200);
  }
  const snapAfterCap = await api.getSnapshot();
  assert.equal(snapAfterCap.notifications.length, MAX_NOTIFICATIONS);
  assert.equal(snapAfterCap.notifications.some((n: { id: string }) => n.id === 'n-1'), false);
  assert.equal(snapAfterCap.notifications.filter((n: { status: string }) => n.status === 'pending').length, MAX_NOTIFICATIONS);
  assert.ok(stored && Buffer.byteLength(stored, 'utf8') < MAX_STATE_BYTES);

  // 3. Multi-byte UTF-8 payload exceeding 128 KiB is rejected (413), never sent to saveState, and rolled back.
  const savesBeforeLimit = saveCalls;
  const xpBeforeLimit = snapAfterCap.game.xp;
  const hugeUtf8Text = '\u00e9'.repeat(70_000); // 140,000 UTF-8 bytes (> 128 KiB), 70,000 UTF-16 code units.
  const bigNotif = await post('/api/notifications/add', { items: [{ text: hugeUtf8Text }] });
  assert.equal(bigNotif.status, 413);
  assert.equal(saveCalls, savesBeforeLimit);
  const snapAfterLimit = await api.getSnapshot();
  assert.equal(snapAfterLimit.notifications.length, MAX_NOTIFICATIONS);
  assert.equal(snapAfterLimit.notifications.some((n: { text: string }) => n.text === hugeUtf8Text), false);
  await assert.rejects(() => api.saveWorkspace(hugeUtf8Text), /131072 bytes limit/);
  assert.equal((await api.getSnapshot()).workspace, '');

  // Progress remains saveable after the rejected oversized import.
  const guideAfterLimit = await post('/api/game/act', { action: 'complete_guide', guideId: 'lightbringers_code' });
  assert.equal(guideAfterLimit.status, 200);
  assert.equal((await api.getSnapshot()).game.xp, xpBeforeLimit + 25);

  // 4. saveState rejection rolls back in-memory state cleanly and subsequent mutations succeed.
  const xpBeforeFail = (await api.getSnapshot()).game.xp;
  failNextSave = true;
  const failedGuide = await post('/api/game/act', { action: 'complete_guide', guideId: 'hooks_and_saves' });
  assert.equal(failedGuide.status, 500);
  const snapAfterFail = await api.getSnapshot();
  assert.equal(snapAfterFail.game.xp, xpBeforeFail);
  assert.equal(snapAfterFail.game.guidesDone.includes('hooks_and_saves'), false);

  failNextSave = true;
  const failedNotif = await post('/api/notifications/add', { items: [{ text: 'Rollback me' }] });
  assert.equal(failedNotif.status, 500);
  assert.equal((await api.getSnapshot()).notifications.some((n: { text: string }) => n.text === 'Rollback me'), false);

  const recovered = await post('/api/game/act', { action: 'complete_guide', guideId: 'hooks_and_saves' });
  assert.equal(recovered.status, 200);
  assert.equal((await api.getSnapshot()).game.guidesDone.includes('hooks_and_saves'), true);
  assert.equal(JSON.parse(stored!).game.guidesDone.includes('hooks_and_saves'), true);

  // 5. Company comments (200) and group events (500) stay capped.
  const commentRes = await post('/api/company/comments', {
    company: 'colorado-builders',
    add: Array.from({ length: 210 }, (_, i) => ({ text: `Comment ${i}` })),
  });
  assert.equal(commentRes.status, 200);
  assert.equal((await api.getSnapshot()).company.comments['colorado-builders'].length, 200);

  const preloadGroups = JSON.stringify({
    groups: { events: Array.from({ length: 505 }, (_, i) => ({ time: '2026-12-01T00:00:00.000Z', group: 'front-range-builders', action: 'skipped', note: `e-${i}` })) },
  });
  const capApi = createDesktopHudApi({ loadState: async () => preloadGroups, saveState: async () => {}, secretHas: async () => true });
  assert.equal((await capApi.getSnapshot()).groups.events.length, 500);
  assert.equal((await capApi.getSnapshot()).groups.events.at(-1).note, 'e-504');

  // 6. Pending-save read isolation: concurrent reads see committed state until saveState resolves.
  let releaseSave!: () => void;
  const isoApi = createDesktopHudApi({
    loadState: async () => null,
    saveState: async () => new Promise<void>((resolve) => { releaseSave = resolve; }),
    secretHas: async () => true,
  });
  const pendingHalt = isoApi.handle('/api/connections/rate', { method: 'POST', body: JSON.stringify({ action: 'warning' }) });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal((await isoApi.getSnapshot()).halted, false);
  releaseSave();
  assert.equal((await pendingHalt).status, 200);
  assert.equal((await isoApi.getSnapshot()).halted, true);

  // 7. Reset during slow initial load drops stale disk state.
  let releaseLoad!: (v: string) => void;
  const raceApi = createDesktopHudApi({
    loadState: async () => new Promise<string>((resolve) => { releaseLoad = resolve; }),
    saveState: async () => {},
    secretHas: async () => true,
  });
  const loadP = raceApi.getSnapshot();
  await raceApi.reset();
  releaseLoad(JSON.stringify({ workspace: 'stale-disk-note', game: { xp: 999 } }));
  await loadP;
  assert.equal((await raceApi.getSnapshot()).workspace, '');
  assert.equal((await raceApi.getSnapshot()).game.xp, 0);
});

test('Watch safeLinkedInUrl normalizes regional and mobile hosts to match explicit opener allowlist', () => {
  const cap = JSON.parse(readRel('desktop-linux/src-tauri/capabilities/default.json')) as {
    permissions: Array<string | { identifier: string; allow?: Array<{ url: string }> }>;
  };
  const opener = cap.permissions.find(
    (p): p is { identifier: string; allow: Array<{ url: string }> } =>
      typeof p === 'object' && p !== null && p.identifier === 'opener:allow-open-url',
  );
  assert.ok(opener, 'opener:allow-open-url must be configured');
  const allowedHosts = new Set(
    opener.allow.map((entry) => {
      assert.match(entry.url, /^https:\/\/[^/*]+\/\*$/);
      return new URL(entry.url.replace(/\*$/, '')).hostname.toLowerCase();
    }),
  );

  for (const input of [
    'https://www.linkedin.com/feed/update/1/',
    'https://linkedin.com/notifications/',
    'https://uk.linkedin.com/in/example-member',
    'https://de.linkedin.com/in/example-member?trk=test#top',
    'https://fr.linkedin.com/posts/example',
    'https://jp.linkedin.com/in/example-member',
    'https://ca.linkedin.com/in/example-member',
    'https://in.linkedin.com/in/example-member',
    'https://br.linkedin.com/in/example-member',
    'https://au.linkedin.com/in/example-member',
    'https://m.linkedin.com/in/example-member',
    'https://mobile.linkedin.com/in/example-member',
    'https://touch.linkedin.com/in/example-member',
    'http://uk.linkedin.com/in/example-member',
    'https://uk.linkedin.com:8443/in/example-member',
    'https://user@uk.linkedin.com/in/example-member',
    'https://sub.uk.linkedin.com/in/example-member',
    'https://unknown.linkedin.com/in/example-member',
    'https://evil.example/phish',
    'https://linkedin.com.evil.example/phish',
    'not-a-url',
  ]) {
    const out = safeLinkedInUrl(input);
    const parsed = new URL(out);
    assert.equal(parsed.protocol, 'https:', `must be https for ${input}`);
    assert.equal(parsed.port, '', `must have no explicit port for ${input}`);
    assert.equal(parsed.username, '', `must have no username for ${input}`);
    assert.ok(allowedHosts.has(parsed.hostname.toLowerCase()), `${out} (from ${input}) not allowed by opener allowlist`);
  }
  assert.equal(safeLinkedInUrl('https://uk.linkedin.com/in/example-member'), 'https://www.linkedin.com/in/example-member');
});
