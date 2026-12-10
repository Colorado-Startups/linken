// SPDX-License-Identifier: Apache-2.0
// Sunlit Overworld of Light Canvas Renderer with clickable regions, pointer tilt, and standalone boot fallback.
import {
  badgeClass, byId, clearNode, el, getJson, parseCountInput, postJson, renderAlliesTable, renderCommentGuidance,
  renderCompassAndLog, renderHealthSummary, renderHeroHeader, renderInboxTable, renderScoreRow, riskBadgeLevel,
  setupViewTabs, showUiError,
} from './dom.js';
import { createAudioController } from './audio.js';

const DEFAULT_REGIONS = [
  { id: 'founders_forge', name: "Founder's Forge", x: 18, y: 30, light: 0, beacons: 0, tab: 'forge' },
  { id: 'public_square', name: 'Public Square', x: 50, y: 18, light: 0, beacons: 0, tab: 'forge' },
  { id: 'bridge_of_allies', name: 'Bridge of Allies', x: 78, y: 38, light: 0, beacons: 0, tab: 'allies' },
  { id: 'trolls_ravine', name: "Troll's Ravine", x: 30, y: 62, light: 0, beacons: 0, tab: 'arena' },
  { id: 'whispering_inbox', name: 'Whispering Inbox', x: 66, y: 58, light: 0, beacons: 0, tab: 'dungeon' },
  { id: 'guild_citadel', name: 'Guild Citadel', x: 84, y: 74, light: 0, beacons: 0, tab: 'overworld' },
  { id: 'top_voice_lighthouse', name: 'Top Voice Lighthouse', x: 44, y: 86, light: 0, beacons: 0, tab: 'codex' },
];

const REGION_TABS = new Map(DEFAULT_REGIONS.map((r) => [r.id, r.tab]));

export function createRealmMap(canvas, onRegionSelect) {
  const ctx = canvas.getContext('2d');
  let regions = DEFAULT_REGIONS;
  let goldenActive = false;
  let rotY = 0.25;
  let rotX = 0.2;
  let dragging = false;
  let moved = false;
  let lastX = 0;
  let lastY = 0;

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

  canvas.addEventListener('click', (e) => {
    if (moved) return;
    const rect = canvas.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const py = ((e.clientY - rect.top) / rect.height) * canvas.height;
    let best = null;
    let bestDist = 42;
    for (const r of regions) {
      const nx = (r.x / 100) * canvas.width;
      const ny = (r.y / 100) * canvas.height;
      const d = Math.hypot(px - nx, py - ny);
      if (d < bestDist) {
        best = r;
        bestDist = d;
      }
    }
    if (best && onRegionSelect) onRegionSelect(best, REGION_TABS.get(best.id) || 'forge');
  });

  const setState = (game) => {
    if (Array.isArray(game?.regions) && game.regions.length > 0) regions = game.regions;
    goldenActive = Boolean(game?.goldenHour?.active);
  };

  let tick = 0;
  const draw = () => {
    tick += 0.03;
    const w = canvas.width;
    const h = canvas.height;
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, goldenActive ? '#fef3c7' : '#e6f6ef');
    bg.addColorStop(1, '#faf7f0');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Warm sun & gentle tilted contour paths
    const sunX = w * 0.44 + Math.sin(rotY) * 14;
    const sunY = h * 0.22 + Math.sin(rotX) * 10;
    const glow = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, 150);
    glow.addColorStop(0, 'rgba(245, 158, 11, 0.38)');
    glow.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    // Connect region roads
    ctx.strokeStyle = 'rgba(15, 122, 86, 0.26)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    regions.forEach((r, idx) => {
      const rx = (r.x / 100) * w;
      const ry = (r.y / 100) * h;
      if (idx === 0) ctx.moveTo(rx, ry);
      else ctx.lineTo(rx, ry);
    });
    ctx.stroke();

    // Draw nodes
    for (const r of regions) {
      const rx = (r.x / 100) * w;
      const ry = (r.y / 100) * h;
      const lit = (r.light || 0) > 0;
      const pulse = lit ? Math.sin(tick * 2 + rx) * 3 : 0;

      ctx.beginPath();
      ctx.arc(rx, ry, (lit ? 16 : 12) + pulse, 0, Math.PI * 2);
      ctx.fillStyle = lit ? 'rgba(245, 158, 11, 0.22)' : 'rgba(148, 163, 184, 0.22)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(rx, ry, lit ? 9 : 7, 0, Math.PI * 2);
      ctx.fillStyle = lit ? '#0f7a56' : '#94a3b8';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#172330';
      ctx.font = '600 11px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(r.name, rx, ry + 22);
    }
    if (typeof window !== 'undefined' && !window.__LINKEN_BOOT_FULL__) {
      requestAnimationFrame(draw);
    }
  };
  requestAnimationFrame(draw);
  return { setState, draw };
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
