// SPDX-License-Identifier: Apache-2.0
// @ts-nocheck -- migrated to ui/src/map.ts in Step 2.4b.
// Sunlit Overworld of Light Canvas Renderer with clickable regions, pointer tilt, and standalone boot fallback.
import {
  badgeClass, byId, clearNode, el, getJson, parseCountInput, postJson, renderAlliesTable, renderCommentGuidance,
  renderCompassAndLog, renderHealthSummary, renderHeroHeader, renderInboxTable, renderScoreRow, riskBadgeLevel,
  setupViewTabs, showUiError,
} from './dom.js';
import { createAudioController } from './audio.js';

const DEFAULT_REGIONS = [
  { id: 'founders_forge', name: 'Forge', x: 16, y: 42, light: 0, beacons: 0, tab: 'forge' },
  { id: 'public_square', name: 'Square', x: 50, y: 26, light: 0, beacons: 0, tab: 'forge' },
  { id: 'bridge_of_allies', name: 'Allies', x: 72, y: 34, light: 0, beacons: 0, tab: 'allies' },
  { id: 'trolls_ravine', name: 'Ravine', x: 24, y: 74, light: 0, beacons: 0, tab: 'arena' },
  { id: 'whispering_inbox', name: 'Inbox', x: 74, y: 74, light: 0, beacons: 0, tab: 'dungeon' },
  { id: 'guild_citadel', name: 'Citadel', x: 88, y: 54, light: 0, beacons: 0, tab: 'overworld' },
  { id: 'top_voice_lighthouse', name: 'Beacon', x: 50, y: 78, light: 0, beacons: 0, tab: 'codex' },
];

const SHORT_NAMES = new Map(DEFAULT_REGIONS.map((r) => [r.id, r.name]));
const COORDS = new Map(DEFAULT_REGIONS.map((r) => [r.id, { x: r.x, y: r.y }]));
const REGION_TABS = new Map(DEFAULT_REGIONS.map((r) => [r.id, r.tab]));

function loadSprite(src) {
  if (typeof Image === 'undefined') return null;
  const img = new Image();
  img.src = src;
  return img;
}

const spriteReady = (img) => Boolean(img && img.complete && img.naturalWidth > 0);

function drawPillLabel(ctx, text, x, y, lit) {
  ctx.font = '700 11px "Inter", "Segoe UI", sans-serif';
  const tw = ctx.measureText(text).width;
  const pw = tw + 14;
  const ph = 18;
  const px = x - pw / 2;
  const py = y;
  ctx.save();
  ctx.fillStyle = lit ? 'rgba(15, 122, 86, 0.92)' : 'rgba(23, 35, 48, 0.84)';
  ctx.strokeStyle = lit ? '#fbbf24' : 'rgba(255, 253, 248, 0.45)';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.roundRect(px, py, pw, ph, 9);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#fffdf8';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, py + ph / 2 + 0.5);
  ctx.restore();
  return { px, py, pw, ph };
}

export function createRealmMap(canvas, onRegionSelect) {
  const ctx = canvas.getContext('2d');
  const sprites = {
    banner: loadSprite('/assets/art/realm-banner.webp'),
    island: loadSprite('/assets/meshy/island.webp'),
    golem: loadSprite('/assets/meshy/golem.webp'),
    chest: loadSprite('/assets/meshy/chest.webp'),
    orb: loadSprite('/assets/meshy/orb.webp'),
    hero: loadSprite('/assets/art/hero-linken.webp'),
  };
  let regions = DEFAULT_REGIONS;
  let goldenActive = false;
  let focusId = 'public_square';
  let heroX = 50;
  let heroY = 26;
  let rotY = 0.2;
  let rotX = 0.15;
  let dragging = false;
  let moved = false;
  let lastX = 0;
  let lastY = 0;
  let hitTargets = [];

  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    moved = false;
    lastX = e.clientX;
    lastY = e.clientY;
  });
  window.addEventListener('pointerup', () => { dragging = false; });
  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
    rotY += dx * 0.008;
    rotX = Math.max(-0.5, Math.min(0.5, rotX + dy * 0.006));
    lastX = e.clientX;
    lastY = e.clientY;
  });

  const posOf = (r) => COORDS.get(r.id) || { x: r.x, y: r.y };

  canvas.addEventListener('click', (e) => {
    if (moved) return;
    const rect = canvas.getBoundingClientRect();
    const clickX = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const clickY = ((e.clientY - rect.top) / rect.height) * canvas.height;
    let best = null;
    for (let i = hitTargets.length - 1; i >= 0; i--) {
      const t = hitTargets[i];
      if (t.box && clickX >= t.box.px && clickX <= t.box.px + t.box.pw && clickY >= t.box.py && clickY <= t.box.py + t.box.ph) {
        best = t.region;
        break;
      }
    }
    if (!best) {
      let bestDist = 48;
      for (const t of hitTargets) {
        const d = Math.hypot(clickX - t.rx, clickY - t.ry);
        if (d < bestDist) {
          best = t.region;
          bestDist = d;
        }
      }
      if (!best) {
        for (const r of regions) {
          const c = posOf(r);
          const d = Math.hypot(clickX - (c.x / 100) * canvas.width, clickY - (c.y / 100) * canvas.height);
          if (d < bestDist) {
            best = r;
            bestDist = d;
          }
        }
      }
    }
    if (best) {
      focusId = best.id;
      if (onRegionSelect) onRegionSelect(best, REGION_TABS.get(best.id) || 'forge');
    }
  });

  const setState = (game) => {
    if (Array.isArray(game?.regions) && game.regions.length > 0) regions = game.regions;
    goldenActive = Boolean(game?.goldenHour?.active);
  };

  const setFocus = (target) => {
    const byIdMatch = regions.find((r) => r.id === target);
    const byTabMatch = DEFAULT_REGIONS.find((r) => r.tab === target);
    if (byIdMatch) focusId = byIdMatch.id;
    else if (byTabMatch) focusId = byTabMatch.id;
  };

  let tick = 0;
  const draw = () => {
    tick += 0.035;
    const w = canvas.width;
    const h = canvas.height;
    const panX = Math.sin(rotY) * 14;
    const panY = Math.sin(rotX) * 10;

    // Tactile 3D diorama background horizon
    if (spriteReady(sprites.banner)) {
      ctx.save();
      ctx.globalAlpha = 0.88;
      ctx.drawImage(sprites.banner, panX - 18, panY - 12, w + 36, h + 24);
      ctx.restore();
      const tint = ctx.createLinearGradient(0, 0, 0, h);
      tint.addColorStop(0, goldenActive ? 'rgba(254, 243, 199, 0.25)' : 'rgba(255, 253, 248, 0.16)');
      tint.addColorStop(1, 'rgba(15, 122, 86, 0.12)');
      ctx.fillStyle = tint;
      ctx.fillRect(0, 0, w, h);
    } else {
      const bg = ctx.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, goldenActive ? '#fef3c7' : '#d9f2ec');
      bg.addColorStop(1, '#faf6eb');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
    }

    // Glowing amber adventure bridges connecting islands
    ctx.save();
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.85)';
    ctx.lineWidth = 3;
    ctx.setLineDash([7, 6]);
    ctx.lineDashOffset = -tick * 8;
    ctx.beginPath();
    regions.forEach((r, idx) => {
      const c = posOf(r);
      const rx = (c.x / 100) * w + panX * 0.45;
      const ry = (c.y / 100) * h + panY * 0.45;
      if (idx === 0) ctx.moveTo(rx, ry);
      else ctx.lineTo(rx, ry);
    });
    ctx.stroke();
    ctx.restore();

    // Floating 3D diorama islands & beacons
    hitTargets = [];
    for (const r of regions) {
      const c = posOf(r);
      const rx = (c.x / 100) * w + panX * 0.55;
      const ry = (c.y / 100) * h + Math.sin(tick * 1.4 + c.x) * 2.5 + panY * 0.55;
      const lit = (r.light || 0) > 0;
      const active = r.id === focusId;

      if (lit || active) {
        const ring = ctx.createRadialGradient(rx, ry, 4, rx, ry, active ? 36 : 28);
        ring.addColorStop(0, active ? 'rgba(245, 158, 11, 0.52)' : 'rgba(16, 185, 129, 0.42)');
        ring.addColorStop(1, 'rgba(245, 158, 11, 0)');
        ctx.fillStyle = ring;
        ctx.beginPath();
        ctx.arc(rx, ry, active ? 36 : 28, 0, Math.PI * 2);
        ctx.fill();
      }

      if (spriteReady(sprites.island)) {
        const size = active ? 54 : 46;
        ctx.drawImage(sprites.island, rx - size / 2, ry - size / 2 - 4, size, size);
      } else {
        ctx.beginPath();
        ctx.arc(rx, ry, 10, 0, Math.PI * 2);
        ctx.fillStyle = lit ? '#0f7a56' : '#64748b';
        ctx.fill();
      }

      if (r.id === 'trolls_ravine' && spriteReady(sprites.golem)) {
        ctx.drawImage(sprites.golem, rx + 8, ry - 26, 26, 26);
      } else if (r.id === 'top_voice_lighthouse' && spriteReady(sprites.chest)) {
        ctx.drawImage(sprites.chest, rx + 8, ry - 24, 24, 24);
      }

      const box = drawPillLabel(ctx, SHORT_NAMES.get(r.id) || r.name, rx, ry + 18, lit || active);
      hitTargets.push({ region: r, rx, ry, box });
    }

    // Smoothly glide Linken hero medallion + orbiting fairy orb to focused island
    const targetRegion = regions.find((r) => r.id === focusId) || regions[0];
    const tc = posOf(targetRegion);
    heroX += (tc.x - heroX) * 0.14;
    heroY += (tc.y - heroY) * 0.14;
    const hx = (heroX / 100) * w + panX * 0.55;
    const hy = (heroY / 100) * h - 22 + Math.sin(tick * 2) * 3 + panY * 0.55;

    ctx.save();
    ctx.beginPath();
    ctx.arc(hx, hy, 18, 0, Math.PI * 2);
    ctx.fillStyle = '#fef3c7';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#b78428';
    ctx.stroke();
    if (spriteReady(sprites.hero)) {
      ctx.clip();
      ctx.drawImage(sprites.hero, hx - 17, hy - 17, 34, 34);
    }
    ctx.restore();

    const orbX = hx + Math.cos(tick * 2.4) * 24;
    const orbY = hy - 8 + Math.sin(tick * 3.1) * 9;
    if (spriteReady(sprites.orb)) {
      ctx.drawImage(sprites.orb, orbX - 11, orbY - 11, 22, 22);
    } else {
      ctx.beginPath();
      ctx.arc(orbX, orbY, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#38bdf8';
      ctx.fill();
    }

    if (typeof window !== 'undefined' && !window.__LINKEN_BOOT_FULL__) {
      requestAnimationFrame(draw);
    }
  };
  requestAnimationFrame(draw);
  return { setState, setFocus, draw };
}

function fillBasicTables(hud) {
  renderAlliesTable(hud.allies?.suggestions || []);
  renderInboxTable(hud.inbox?.threads || []);
  renderCompassAndLog(hud);
}

function wireBasicControls(audio, refresh) {
  byId('runPostBtn')?.addEventListener('click', async () => {
    try {
      const res = await postJson('/api/analyze-post', { text: byId('postText').value, goal: byId('postGoal').value });
      const badge = byId('postVerdict');
      badge.textContent = `${res.verdict} (${res.score})`;
      badge.className = badgeClass(res.verdict === 'ready' ? 'ok' : res.verdict === 'tighten' ? 'warn' : 'danger');
      const bars = byId('postBars');
      clearNode(bars);
      bars.appendChild(renderScoreRow('Human Voice', res.breakdown.humanVoice));
      bars.appendChild(renderScoreRow('Dry Wit', res.breakdown.witAndDryness));
      bars.appendChild(renderScoreRow('Discussion', res.breakdown.resonanceAndDiscussion));
      if (res.breakdown.missionAlignment !== null) bars.appendChild(renderScoreRow('Mission Fit', res.breakdown.missionAlignment));
      byId('postTips').textContent = (res.suggestions || []).join(' | ') || 'Clean voice: ready.';
      if (res.verdict === 'ready') {
        audio.playChime();
        refresh().catch(() => {});
      }
    } catch (err) {
      const badge = byId('postVerdict');
      if (badge) { badge.textContent = 'Error'; badge.className = badgeClass('danger'); }
      clearNode(byId('postBars'));
      showUiError('postTips', err);
    }
  });
  byId('hookshotBtn')?.addEventListener('click', async () => {
    try {
      const out = await postJson('/api/hookshot', { text: byId('postText').value });
      if (out.urls.length > 0) byId('postText').value = out.cleanedText;
      const pre = byId('hookshotOut');
      pre.textContent = out.firstComment || 'No external URLs found.';
      pre.classList.remove('hidden');
    } catch (err) {
      showUiError('hookshotOut', err);
    }
  });
  byId('rehearsalBtn')?.addEventListener('click', async () => {
    try {
      const out = await postJson('/api/practice-dispatch', { action: 'post_publish', text: byId('postText').value });
      const pre = byId('rehearsalOut');
      pre.textContent = JSON.stringify(out, null, 2);
      pre.classList.remove('hidden');
    } catch (err) {
      showUiError('rehearsalOut', err);
    }
  });
  byId('runCommentBtn')?.addEventListener('click', async () => {
    try {
      const facts = byId('knownFacts').value.split(',').map((s) => s.trim()).filter(Boolean);
      const res = await postJson('/api/analyze-comment', { comment: byId('commentText').value, knownFacts: facts });
      const tc = res.trollCombat;
      if (tc.bossPortrait && byId('bossPortraitImg')) byId('bossPortraitImg').src = `/assets/art/${tc.bossPortrait}`;
      byId('trollArchetype').textContent = tc.archetypeName;
      const riskEl = byId('commentRisk');
      riskEl.textContent = res.factCheck.assessment;
      riskEl.className = badgeClass(riskBadgeLevel(res.factCheck.assessment));
      let hp = tc.bossHp;
      byId('bossHpVal').textContent = String(hp);
      byId('bossHpBar').style.width = `${hp}%`;
      renderCommentGuidance(res);
      let settled = hp <= 0;
      const box = byId('trollMoves');
      clearNode(box);
      const setMovesDisabled = (disabled) => {
        for (const b of box.querySelectorAll('button')) b.disabled = disabled;
      };
      for (const m of tc.moves) {
        box.appendChild(el('button', {
          className: m.trap ? 'btn-danger' : 'btn-secondary',
          type: 'button',
          disabled: settled,
          textContent: m.label,
          onClick: async () => {
            if (settled) return;
            try {
              hp = Math.max(m.trap ? 1 : 0, hp + m.hpDelta);
              byId('bossHpVal').textContent = String(hp);
              byId('bossHpBar').style.width = `${hp}%`;
              byId('trollReply').value = m.reply;
              byId('commentOut').textContent = m.note;
              if (!m.trap && hp === 0) {
                settled = true;
                setMovesDisabled(true);
              }
              if (m.trap || hp === 0) {
                await postJson('/api/game/act', { action: m.trap ? 'bait_trap' : 'spar_win', detail: m.id });
                audio.playChime(m.trap ? 'warn' : 'chime');
                refresh().catch(() => {});
              }
            } catch (err) {
              showUiError('commentOut', err);
            }
          },
        }));
      }
    } catch (err) {
      showUiError('commentOut', err);
    }
  });
  byId('copyReplyBtn')?.addEventListener('click', () => {
    try { navigator.clipboard?.writeText(byId('trollReply').value); } catch (err) { showUiError('commentOut', err); }
  });
  byId('dryReplyBtn')?.addEventListener('click', async () => {
    try {
      const out = await postJson('/api/practice-dispatch', { action: 'comment_create', text: byId('trollReply').value });
      byId('commentOut').textContent = JSON.stringify(out);
    } catch (err) {
      showUiError('commentOut', err);
    }
  });
  byId('logSaveBtn')?.addEventListener('click', async () => {
    try {
      const saved = await postJson('/api/game/act', {
        action: 'log_outcome',
        title: byId('logTitle').value || 'Field Note',
        pillar: byId('logPillar').value || 'Build Proof',
        impressions: parseCountInput(byId('logImpr').value, 'Views'),
        comments: parseCountInput(byId('logComm').value, 'Comments'),
        reactions: parseCountInput(byId('logReact').value, 'Likes'),
      });
      if (saved?.summary && byId('postLogSummary')) {
        byId('postLogSummary').textContent = `${saved.summary.posts} Posts | ${saved.summary.rareDrops} Rare Drops`;
      }
      audio.playChime();
      refresh().catch(() => { getJson('/api/post-log').then((p) => renderCompassAndLog({ postLog: p })).catch(() => {}); });
    } catch (err) {
      showUiError('postLogSummary', err);
    }
  });
}

// Standalone L6a shell bootstrap when L6b game.js is not yet attached.
window.addEventListener('DOMContentLoaded', async () => {
  if (window.__LINKEN_GAME_READY__) return;
  const tabs = setupViewTabs();
  const audio = createAudioController();
  const muteBtn = byId('muteAudioBtn');
  if (muteBtn) {
    muteBtn.textContent = audio.isMuted() ? 'Unmute Chime' : 'Mute Chime';
    muteBtn.addEventListener('click', () => {
      const muted = audio.toggleMute();
      muteBtn.textContent = muted ? 'Unmute Chime' : 'Mute Chime';
      if (!muted) audio.playChime();
    });
  }
  const canvas = byId('realmMap');
  const mapCtrl = canvas ? createRealmMap(canvas, (_r, tab) => { audio.playChime(); tabs.activate(tab); }) : null;
  const refresh = async () => {
    const [hudState, gameState] = await Promise.all([getJson('/api/state'), getJson('/api/game/state')]);
    renderHealthSummary(hudState);
    renderHeroHeader(gameState);
    fillBasicTables(hudState);
    if (mapCtrl) mapCtrl.setState(gameState);
  };
  await refresh().catch(() => { /* offline tests or cold load */ });
  wireBasicControls(audio, refresh);

  const classSelect = byId('heroClassSelect');
  if (classSelect) {
    classSelect.addEventListener('change', async () => {
      try {
        const updated = await postJson('/api/game/act', { action: 'set_class', heroClass: classSelect.value });
        renderHeroHeader(updated);
        audio.playChime();
      } catch { /* revert silently if server offline */ }
    });
  }
});
