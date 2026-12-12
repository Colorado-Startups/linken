// SPDX-License-Identifier: Apache-2.0
// Pure DOM helpers + L6a shell state bootstrap (zero HTML sinks, zero inline style strings).
import { getJson, postJson } from './api.ts';

export { getJson, postJson };
export type BadgeLevel = 'ok' | 'warn' | 'danger';
export type ElChild = Node | string | number | boolean | null | undefined;
export interface ElAttrs { className?: string; textContent?: string; disabled?: boolean; value?: string; [key: string]: unknown }
export interface GameHeaderState { hero?: { level?: number; title?: string; xp?: number; nextLevelXp?: number; levelProgressPct?: number; class?: string }; hearts?: { current?: number; max?: number }; goldenHour?: { active?: boolean; minutesLeft?: number }; cadence?: { beacons?: number; targetMin?: number; targetMax?: number; weeklyStreak?: number }; heroClasses?: Array<{ id: string; name: string; focusStat: string }> }
export interface HudStateView { summary?: { capacity?: { limit?: number; active?: number; headroom?: number; prune?: number; pct?: number }; queue?: number; today?: { done: number; cap: number }; halted?: boolean }; inbox?: { waiting?: number }; allies?: { totalEligible?: number }; mission?: { company?: string; mission?: string; products?: string[]; keywords?: string[] }; health?: { keychain?: { status: string; token_days_left?: number | null; warning?: string }; voice?: { loaded: boolean; chars: number }; dryRun?: boolean; apiVersion?: string } }
export interface AllyRow { name?: string; position?: string; company?: string; score?: number; reasons?: string[]; valueTier?: string }
export interface InboxThreadRow { id: string; with?: string[]; title?: string; triage?: { risk?: string; cat?: string; move?: string } }
export interface CommentGuidanceData { factCheck?: { signals?: string[] }; rebuttalStrategy?: { recommendedMove?: string; missionAngles?: string[] } }
export interface CompassHudData { compass?: string[]; postLog?: { summary?: { posts: number; rareDrops: number }; entries?: Array<{ time: string; title: string; pillar: string; impressions: number; comments: number; reactions: number }> } }
export const byId = (id: string): HTMLElement | null => document.getElementById(id);
export function clearNode(node: Node | null | undefined): void {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: ElAttrs = {}, ...children: ElChild[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    if (k === 'className') node.className = String(v);
    else if (k === 'textContent') node.textContent = String(v);
    else if (k === 'disabled' && 'disabled' in node) (node as HTMLButtonElement).disabled = Boolean(v);
    else if (k === 'value' && 'value' in node) (node as HTMLInputElement).value = String(v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child === undefined || child === null || typeof child === 'boolean') continue;
    node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

export function badgeClass(level: string): string {
  if (level === 'danger') return 'badge danger';
  if (level === 'warn') return 'badge warn';
  return 'badge';
}

export function renderScoreRow(label: string, value: number, tone = 'emerald'): HTMLDivElement {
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

export function setupViewTabs(): { activate: (target: string | null) => void } {
  const buttons = [...document.querySelectorAll('[data-tab-target]')];
  const sections = [...document.querySelectorAll('[data-tab-panel]')];
  const grids = [...document.querySelectorAll('section.cols-2')];
  const activate = (target: string | null): void => {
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

export function renderHeroHeader(game: GameHeaderState): void {
  const [hero, hearts, golden, cadence] = [game.hero || {}, game.hearts || { current: 5, max: 5 }, game.goldenHour || { active: false, minutesLeft: 0 }, game.cadence || { beacons: 0, targetMin: 2, targetMax: 4, weeklyStreak: 0 }];

  const maxH = Math.max(1, Number(hearts.max ?? 5)), curH = Math.max(0, Math.min(maxH, Number(hearts.current ?? 5)));
  const heartIcons = `${'\u2665'.repeat(curH)}${'\u2661'.repeat(maxH - curH)}`;

  const titleEl = byId('heroTitleBadge');
  if (titleEl) titleEl.textContent = `Lv ${hero.level ?? 1} ${hero.title || 'Spark'}`;
  const xpPill = byId('heroXpPill');
  if (xpPill) xpPill.textContent = `${hero.xp ?? 0} / ${hero.nextLevelXp ?? 100} XP`;
  const xpPct = Math.max(0, Math.min(100, Number.isFinite(Number(hero.levelProgressPct)) ? Math.round(Number(hero.levelProgressPct)) : 0));
  const xpBar = byId('heroXpBar');
  if (xpBar) { xpBar.style.width = `${Math.max(4, xpPct)}%`; xpBar.parentElement?.setAttribute('aria-valuenow', String(xpPct)); }
  const heartsPill = byId('rpgHeartsPill');
  if (heartsPill) heartsPill.textContent = `${heartIcons} · Flame ${cadence.beacons ?? 0}/${cadence.targetMax ?? 4}`;
  const goldenPill = byId('goldenHourPill');
  if (goldenPill) {
    goldenPill.textContent = golden.active ? `Golden ${golden.minutesLeft ?? 0}m` : 'Golden Idle';
    goldenPill.className = badgeClass(golden.active ? 'ok' : 'warn');
  }
  const select = byId('heroClassSelect');
  if (typeof HTMLSelectElement !== 'undefined' && select instanceof HTMLSelectElement && Array.isArray(game.heroClasses)) {
    if (select.options.length === 0) {
      for (const cls of game.heroClasses) {
        select.appendChild(el('option', { value: cls.id, textContent: `${cls.name} (${cls.focusStat})` }));
      }
    }
    if (hero.class) select.value = hero.class;
  }
}

export function renderHealthSummary(hudState: HudStateView): void {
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

export const riskBadgeLevel = (risk: string): BadgeLevel => (
  ['misinformation', 'misleading', 'high'].includes(risk) ? 'danger' : risk === 'unverified_claim' ? 'warn' : 'ok'
);

export function showUiError(targetId: string, err: unknown): void {
  const box = byId(targetId);
  if (!box) return;
  box.textContent = err instanceof Error ? err.message : 'Request failed.';
  box.classList.remove('hidden');
}

export function renderAlliesTable(rows: AllyRow[] | null | undefined): void {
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

export function renderInboxTable(threads: InboxThreadRow[] | null | undefined, onSelect?: (thread: InboxThreadRow, index: number) => void): void {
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

export function parseCountInput(raw: unknown, label: string): number {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return 0;
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3}|\d{1,3}(?:\s\d{3})+)$/.test(trimmed)) {
    throw new Error(`${label} must be a whole number.`);
  }
  return Number(trimmed.replace(/[\s,]+/g, ''));
}

export function renderCommentGuidance(res: CommentGuidanceData): void {
  const out = byId('commentOut');
  if (!out) return;
  const sigs = (res.factCheck?.signals || []).join(', ') || 'none';
  const move = res.rebuttalStrategy?.recommendedMove || 'calm_clarify';
  const angles = (res.rebuttalStrategy?.missionAngles || []).join(' | ') || 'Stay grounded';
  out.textContent = `Move: ${move} | Signals: ${sigs} | Angles: ${angles}`;
}

export function renderCompassAndLog(hud: CompassHudData): void {
  const compass = byId('compassList');
  if (compass) {
    clearNode(compass);
    for (const p of hud.compass || []) compass.appendChild(el('span', { className: 'pill', textContent: p }));
  }
  const pillarInput = byId('logPillar');
  if (pillarInput instanceof HTMLInputElement && !pillarInput.value.trim() && hud.compass?.[0]) {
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
