// SPDX-License-Identifier: Apache-2.0
// Pure DOM helpers + L6a shell state bootstrap (zero HTML sinks, zero inline style strings).

export const byId = (id) => document.getElementById(id);

export function clearNode(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    if (k === 'className') node.className = String(v);
    else if (k === 'textContent') node.textContent = String(v);
    else if (k === 'disabled') node.disabled = Boolean(v);
    else if (k === 'value') node.value = String(v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue;
    node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

export async function getJson(url) {
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export function badgeClass(level) {
  if (level === 'danger') return 'badge danger';
  if (level === 'warn') return 'badge warn';
  return 'badge';
}

export function renderScoreRow(label, value, tone = 'emerald') {
  const pct = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
  const fill = el('div', { className: `bar-fill ${tone}` });
  fill.style.width = `${pct}%`;
  return el(
    'div',
    { className: 'score-row' },
    el('span', { textContent: label }),
    el('div', { className: 'bar-wrap' }, fill),
    el('span', { className: 'mono', textContent: `${pct}` }),
  );
}

export function setupViewTabs() {
  const buttons = [...document.querySelectorAll('[data-tab-target]')];
  const sections = [...document.querySelectorAll('[data-tab-panel]')];
  const grids = [...document.querySelectorAll('section.cols-2')];
  const activate = (target) => {
    for (const btn of buttons) {
      btn.classList.toggle('active', btn.getAttribute('data-tab-target') === target);
    }
    for (const sec of sections) {
      const match = sec.getAttribute('data-tab-panel') === target || target === 'all';
      sec.classList.toggle('hidden', !match);
    }
    for (const grid of grids) {
      const panelKids = [...grid.children].filter((child) => child.hasAttribute('data-tab-panel'));
      if (panelKids.length === 0) continue;
      const visibleCount = panelKids.filter((child) => !child.classList.contains('hidden')).length;
      grid.classList.toggle('hidden', visibleCount === 0);
      grid.classList.toggle('single-col', visibleCount === 1);
    }
  };
  for (const btn of buttons) {
    btn.addEventListener('click', () => activate(btn.getAttribute('data-tab-target')));
  }
  return { activate };
}

export function renderHeroHeader(game) {
  const hero = game.hero || {};
  const hearts = game.hearts || { current: 5, max: 5 };
  const golden = game.goldenHour || { active: false, minutesLeft: 0 };
  const cadence = game.cadence || { beacons: 0, targetMin: 2, targetMax: 4, weeklyStreak: 0 };

  const curH = Math.max(0, Math.min(Number(hearts.max ?? 5), Number(hearts.current ?? 5)));
  const maxH = Math.max(1, Number(hearts.max ?? 5));
  const heartIcons = `${'\u2665'.repeat(curH)}${'\u2661'.repeat(maxH - curH)}`;

  const titleEl = byId('heroTitleBadge');
  if (titleEl) titleEl.textContent = `Lv ${hero.level ?? 1} ${hero.title || 'Spark'}`;
  const xpPill = byId('heroXpPill');
  if (xpPill) xpPill.textContent = `${hero.xp ?? 0} / ${hero.nextLevelXp ?? 100} XP`;
  const xpBar = byId('heroXpBar');
  if (xpBar) xpBar.style.width = `${Math.max(4, Math.min(100, Number(hero.levelProgressPct ?? 0)))}%`;
  const heartsPill = byId('rpgHeartsPill');
  if (heartsPill) heartsPill.textContent = `${heartIcons} · Flame ${cadence.beacons ?? 0}/${cadence.targetMax ?? 4}`;
  const goldenPill = byId('goldenHourPill');
  if (goldenPill) {
    goldenPill.textContent = golden.active ? `Golden ${golden.minutesLeft}m` : 'Golden Idle';
    goldenPill.className = badgeClass(golden.active ? 'ok' : 'warn');
  }
  const select = byId('heroClassSelect');
  if (select && Array.isArray(game.heroClasses)) {
    if (select.options.length === 0) {
      for (const cls of game.heroClasses) {
        select.appendChild(el('option', { value: cls.id, textContent: `${cls.name} (${cls.focusStat})` }));
      }
    }
    if (hero.class) select.value = hero.class;
  }
}

export function renderHealthSummary(hudState) {
  const summary = hudState.summary || {};
  const cap = summary.capacity || {};
  const limit = Number(cap.limit ?? 30000);
  const active = Number(cap.active ?? 0);
  const headroom = cap.headroom ?? Math.max(0, limit - active);
  const queue = summary.queue ?? cap.prune ?? 0;
  const pct = Number(cap.pct ?? (limit > 0 ? (active / limit) * 100 : 0));

  const activeEl = byId('statActive');
  if (activeEl) activeEl.textContent = active.toLocaleString();
  const capBar = byId('capBar');
  if (capBar) capBar.style.width = `${Math.min(100, Math.max(0, pct)).toFixed(1)}%`;
  const headEl = byId('statHeadroom');
  if (headEl) headEl.textContent = Number(headroom).toLocaleString();
  const pruneEl = byId('statPrune');
  if (pruneEl) pruneEl.textContent = `Queue: ${Number(queue).toLocaleString()}`;
  const inboxEl = byId('statInbox');
  if (inboxEl) inboxEl.textContent = String(hudState.inbox?.waiting ?? 0);
  const alliesEl = byId('statAllies');
  if (alliesEl) alliesEl.textContent = String(hudState.allies?.totalEligible ?? 0);
  const dailyEl = byId('statDaily');
  if (dailyEl) {
    dailyEl.textContent = summary.today ? `Daily: ${summary.today.done} / ${summary.today.cap}` : 'Daily cap: 25';
  }
  const haltEl = byId('haltPill');
  if (haltEl) {
    const halted = Boolean(summary.halted);
    haltEl.textContent = halted ? 'HALT FILE ACTIVE' : 'Safe';
    haltEl.className = halted ? 'badge danger' : 'pill';
  }

  const kc = hudState.health?.keychain;
  const kcEl = byId('healthKeychain');
  if (kcEl && kc) {
    if (kc.status === 'configured') {
      const days = kc.token_days_left ?? 60;
      kcEl.className = badgeClass(days <= 7 ? 'danger' : days <= 14 ? 'warn' : 'ok');
      kcEl.textContent = `Keychain: ${days}d left`;
    } else {
      kcEl.className = badgeClass('danger');
      kcEl.textContent = 'Keychain: missing token';
    }
  }
  const v = hudState.health?.voice;
  const vEl = byId('healthVoice');
  if (vEl && v) {
    vEl.className = badgeClass(v.loaded ? 'ok' : 'warn');
    vEl.textContent = v.loaded ? `Voice: ${v.chars}c` : 'Voice: missing';
  }
  const mEl = byId('healthMode');
  if (mEl && hudState.health) {
    mEl.textContent = `${hudState.health.dryRun ? 'Dry' : 'Live'} · v${hudState.health.apiVersion || ''}`;
  }
  const wEl = byId('healthWarning');
  if (wEl) wEl.textContent = kc?.warning || '';

  const m = hudState.mission || {};
  const mText = byId('missionText');
  if (mText) {
    const parts = [m.company, m.mission, ...(m.products || []), ...(m.keywords || [])].filter(Boolean);
    mText.textContent = parts.length ? parts.join(' | ') : 'Drop mission.json in LINKEN_HOME';
  }
}

export const riskBadgeLevel = (risk) => (
  ['misinformation', 'misleading', 'high'].includes(risk) ? 'danger' : risk === 'unverified_claim' ? 'warn' : 'ok'
);

export function showUiError(targetId, err) {
  const box = byId(targetId);
  if (!box) return;
  box.textContent = err instanceof Error ? err.message : 'Request failed.';
  box.classList.remove('hidden');
}

export function renderAlliesTable(rows) {
  const body = byId('allyRows');
  if (!body) return;
  clearNode(body);
  if (!rows || rows.length === 0) {
    body.appendChild(el('tr', {}, el('td', { colSpan: 4, className: 'muted', textContent: 'Load Connections.csv via archive_load to unlock warm allies.' })));
    return;
  }
  for (const r of rows) {
    body.appendChild(el('tr', {},
      el('td', { textContent: r.name || 'Connection' }),
      el('td', { textContent: [r.position, r.company].filter(Boolean).join(' @ ') || '-' }),
      el('td', { className: 'mono', textContent: String(r.score ?? 0) }),
      el('td', { textContent: (r.reasons || []).join(', ') || r.valueTier || 'Matched' }),
    ));
  }
}

export function renderInboxTable(threads, onSelect) {
  const body = byId('inboxRows');
  if (!body) return;
  clearNode(body);
  if (!threads || threads.length === 0) {
    body.appendChild(el('tr', {}, el('td', { colSpan: 4, className: 'muted', textContent: 'Inbox zero! Load messages.csv to triage leads.' })));
    return;
  }
  threads.forEach((t, idx) => {
    const risk = t.triage?.risk || 'opinion';
    const tr = el('tr', {},
      el('td', { textContent: (t.with || []).join(', ') || t.id }),
      el('td', { textContent: t.triage?.cat || t.title || 'network' }),
      el('td', {}, el('span', { className: badgeClass(riskBadgeLevel(risk)), textContent: risk })),
      el('td', { textContent: t.triage?.move || 'reply' }),
    );
    if (onSelect) tr.addEventListener('click', () => onSelect(t, idx));
    body.appendChild(tr);
  });
}

export function parseCountInput(raw, label) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return 0;
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3}|\d{1,3}(?:\s\d{3})+)$/.test(trimmed)) {
    throw new Error(`${label} must be a whole number.`);
  }
  return Number(trimmed.replace(/[\s,]+/g, ''));
}

export function renderCommentGuidance(res) {
  const out = byId('commentOut');
  if (!out) return;
  const sigs = (res.factCheck?.signals || []).join(', ') || 'none';
  const move = res.rebuttalStrategy?.recommendedMove || 'calm_clarify';
  const angles = (res.rebuttalStrategy?.missionAngles || []).join(' | ') || 'Stay grounded';
  out.textContent = `Move: ${move} | Signals: ${sigs} | Angles: ${angles}`;
}

export function renderCompassAndLog(hud) {
  const compass = byId('compassList');
  if (compass) {
    clearNode(compass);
    for (const p of hud.compass || []) compass.appendChild(el('span', { className: 'pill', textContent: p }));
  }
  const pillarInput = byId('logPillar');
  if (pillarInput && !pillarInput.value.trim() && hud.compass?.[0]) {
    pillarInput.value = hud.compass[0];
  }
  const sum = byId('postLogSummary');
  if (sum && hud.postLog?.summary) sum.textContent = `${hud.postLog.summary.posts} Posts | ${hud.postLog.summary.rareDrops} Rare Drops`;
  const rows = byId('postLogRows');
  if (rows) {
    clearNode(rows);
    for (const item of hud.postLog?.entries || []) {
      rows.appendChild(el('tr', {},
        el('td', { className: 'mono', textContent: item.time }),
        el('td', { textContent: item.title }),
        el('td', { textContent: item.pillar }),
        el('td', { className: 'mono', textContent: `${item.impressions} / ${item.comments} / ${item.reactions}` }),
      ));
    }
  }
}

