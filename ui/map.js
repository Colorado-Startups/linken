// SPDX-License-Identifier: Apache-2.0
// Sunlit Overworld of Light Canvas Renderer with clickable regions, pointer tilt, and standalone boot fallback.
import { byId, getJson, postJson, renderHealthSummary, renderHeroHeader, setupViewTabs } from './dom.js';
import { createAudioController } from './audio.js';

const DEFAULT_REGIONS = [
  { id: 'founders_forge', name: "Founder's Forge", x: 18, y: 30, light: 0, beacons: 0, tab: 'forge' },
  { id: 'public_square', name: 'Public Square', x: 50, y: 18, light: 0, beacons: 0, tab: 'forge' },
  { id: 'bridge_of_allies', name: 'Bridge of Allies', x: 78, y: 38, light: 0, beacons: 0, tab: 'allies' },
  { id: 'trolls_ravine', name: "Troll's Ravine", x: 30, y: 62, light: 0, beacons: 0, tab: 'arena' },
  { id: 'whispering_inbox', name: 'Whispering Inbox', x: 66, y: 58, light: 0, beacons: 0, tab: 'dungeon' },
  { id: 'guild_citadel', name: 'Guild Citadel', x: 84, y: 74, light: 0, beacons: 0, tab: 'dungeon' },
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
  try {
    const [hudState, gameState] = await Promise.all([getJson('/api/state'), getJson('/api/game/state')]);
    renderHealthSummary(hudState);
    renderHeroHeader(gameState);
    if (mapCtrl) mapCtrl.setState(gameState);
  } catch { /* offline tests or cold load */ }

  const classSelect = byId('heroClassSelect');
  if (classSelect) {
    classSelect.addEventListener('change', async () => {
      const updated = await postJson('/api/game/act', { action: 'set_class', heroClass: classSelect.value });
      renderHeroHeader(updated);
      audio.playChime();
    });
  }
});
