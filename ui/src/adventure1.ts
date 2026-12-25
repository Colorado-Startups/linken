// SPDX-License-Identifier: Apache-2.0
// Adventure 1 Personal Profile HUD: Forge Publish Gate, Arena Elves/Trolls + 90m Golden Hour,
// Inbox R/S/X/D triage, Connections Halt Guard rating, and Top Voice Radar + Profile Audit + Analytics Sync.
import { getJson, isQueuedWrite, postJson, type HudWriteResult } from './api.ts';
import type { AudioController } from './audio.ts';
import { badgeClass, byId, clearNode, el, renderScoreRow, showUiError, type BadgeLevel, type ElChild, type GameHeaderState, type HudStateView } from './dom.ts';

export interface DraftMeter { score: number; hookChars: number; hookFitsFold: boolean; band: 'quick_hit' | 'sweet_spot' | 'deep_essay'; pillarMatch: boolean; previewHook: string; previewBody: string }
export interface GoldenView { active: boolean; pct: number; label: string; badge: 'ok' | 'warn' }
export interface EntityClass { kind: 'elf' | 'troll'; label: string; level: BadgeLevel }
export interface ReplyQueueItem { id: string; link: string; comment: { author_name?: string | null; text: string } }
export interface InboxQueueThread { id: string; title?: string; with?: string[]; link?: string; messages?: Array<{ text?: string }>; triage?: { cat?: string; risk?: string; move?: string } }
export interface ConnRow { name: string; position?: string; company?: string; tier?: string; reason?: string; url: string }
export interface RadarSnapshot { overall: number; tier: string; topAction?: string }
export type NotificationKindView = 'comment' | 'mention' | 'reaction' | 'repost' | 'connection' | 'milestone' | 'company' | 'group' | 'other';
export interface NotificationCardView { id: string; kind: NotificationKindView; signal: 'elf' | 'signal' | 'troll' | 'noise'; priority: number; actor: string | null; text: string; url: string | null; date: string | null; status: 'pending' | 'done' | 'skipped' | 'snoozed' }
export interface Adventure1Deps { audio: AudioController; showXpToast: (label: string) => void; refreshAll: () => Promise<void> }

const GOLDEN_MS = 90 * 60_000;
const TROLL_RE = /\b(dm me|whatsapp|telegram|crypto signal|scam|fake|clueless|garbage|backlinks|guaranteed returns)\b/i;
const AUDIT_CHECKS = ['Headline states who + what', 'About shows concrete proof', 'Featured links current artifact', 'Keywords match mission'];

/** Computes live virality, hook fold-fit, pillar overlap, and fold preview for a post draft. */
export function computeDraftMeter(text: string, goal = ''): DraftMeter {
  const [trimmed, lines] = [text.trim(), text.split('\n').map((l) => l.trim()).filter(Boolean)];
  const hook = lines[0] ?? '';
  const hookFitsFold = hook.length >= 15 && hook.length <= 140;
  const band: DraftMeter['band'] = trimmed.length < 800 ? 'quick_hit' : trimmed.length <= 2000 ? 'sweet_spot' : 'deep_essay';
  const tokens = goal.toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) ?? [];
  const pillarMatch = tokens.length > 0 && tokens.some((t) => trimmed.toLowerCase().includes(t));
  const score = trimmed ? Math.min(100, 45 + (hookFitsFold ? 20 : 0) + (/\d/.test(trimmed) ? 15 : 0) + (/\?/.test(trimmed) ? 10 : 0) + (pillarMatch ? 10 : 0)) : 0;
  return { score, hookChars: hook.length, hookFitsFold, band, pillarMatch, previewHook: hook.length > 140 ? `${hook.slice(0, 137)}...` : hook, previewBody: lines.slice(1).join(' ').slice(0, 180) };
}

/** Formats the 90-minute Golden Hour countdown indicator and progress percentage. */
export function formatGoldenHour(golden: { active?: boolean; until?: string | null; minutesLeft?: number } | undefined, nowMs = Date.now()): GoldenView {
  if (!golden?.active) return { active: false, pct: 0, label: 'Golden Hour idle (publish to open 90m window)', badge: 'warn' };
  const untilMs = golden.until ? Date.parse(golden.until) : NaN;
  if (Number.isFinite(untilMs)) {
    const left = Math.max(0, untilMs - nowMs);
    if (left <= 0) return { active: false, pct: 0, label: 'Golden Hour ended', badge: 'warn' };
    return { active: true, pct: Math.min(100, Math.max(2, Math.round((left / GOLDEN_MS) * 100))), label: `Golden Hour ${Math.floor(left / 60_000)}m ${String(Math.floor((left % 60_000) / 1000)).padStart(2, '0')}s left`, badge: 'ok' };
  }
  const mins = Math.max(0, Math.min(90, Math.round(golden.minutesLeft ?? 0)));
  return { active: mins > 0, pct: Math.round((mins / 90) * 100), label: mins > 0 ? `Golden Hour ${mins}m left` : 'Golden Hour idle', badge: mins > 0 ? 'ok' : 'warn' };
}

/** Classifies a comment, inbox thread, or connection signal as Elf (ally/support) vs Troll (spam/adversarial). */
export function classifyEntity(text: string, risk?: string, cat?: string): EntityClass {
  if (cat === 'spam' || cat === 'REMOVE' || risk === 'misinformation' || risk === 'misleading' || TROLL_RE.test(text)) return { kind: 'troll', label: 'Troll Shield', level: 'danger' };
  return { kind: 'elf', label: cat === 'mission_lead' || cat === 'KEEP' || /\?/.test(text) ? 'Elf Ally' : 'Elf Signal', level: 'ok' };
}

/** Returns true when keyboard focus is inside a text-entry control so R/S/X/D shortcuts never hijack typing. */
export function isTypingTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(typeof t.tagName === 'string' ? t.tagName.toUpperCase() : '') || t.isContentEditable === true;
}

/** Returns true when a keydown event may trigger an Inbox triage shortcut (blocks repeat, modifiers, and text inputs). */
export const shouldHandleInboxKey = (e: { repeat?: boolean; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; target?: unknown }): boolean =>
  !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !isTypingTarget(e.target);

/** Maps R/S/X/D keystrokes to inbox triage actions. */
export function resolveInboxShortcut(key: string): { action: 'reply' | 'skip' | 'spam' | 'done'; apiAction?: 'skip' | 'spam' | 'done' } | null {
  const map: Record<string, { action: 'reply' | 'skip' | 'spam' | 'done'; apiAction?: 'skip' | 'spam' | 'done' }> = {
    r: { action: 'reply' }, s: { action: 'skip', apiAction: 'skip' }, x: { action: 'spam', apiAction: 'spam' }, d: { action: 'done', apiAction: 'done' },
  };
  return map[key.toLowerCase()] ?? null;
}

/** Formats POST /api/publish responses cleanly for Worker 202 queued writes or local helper gate output. */
export function formatPublishOutcome(res: HudWriteResult<{ urn?: string; url?: string; dry_run?: boolean; message?: string }>): { tone: BadgeLevel; text: string; url?: string } {
  if (isQueuedWrite(res)) return { tone: 'warn', text: `Queued (202): ${res.message || 'Awaiting human approval in Worker queue.'}${res.id ? ` [${res.id}]` : ''}` };
  if (res.dry_run) return { tone: 'warn', text: 'Dry-run gate verified request payload; nothing published.' };
  return { tone: 'ok', text: `Published via Human Gate${res.urn ? ` (${res.urn})` : ''}`, url: typeof res.url === 'string' ? res.url : undefined };
}

/** Infers a notification category from pasted line text when Auto Kind is selected. */
export function inferNotificationKind(text: string): NotificationKindView {
  if (/\b(mentioned you|tagged you)\b|@\w+/i.test(text)) return 'mention';
  if (/\b(commented|replied|comment on)\b/i.test(text)) return 'comment';
  if (/\b(accepted your invitation|wants to connect|invitation to connect|followed you)\b/i.test(text)) return 'connection';
  if (/\b(company page|followers)\b/i.test(text)) return 'company';
  if (/\b(group|join request)\b/i.test(text)) return 'group';
  if (/\b(reposted|shared your)\b/i.test(text)) return 'repost';
  if (/\b(work anniversary|new position|new role|birthday|milestone|promoted)\b/i.test(text)) return 'milestone';
  if (/\b(liked|reacted|celebrated|supported|loved|insightful|funny)\b/i.test(text)) return 'reaction';
  return 'other';
}

/** Parses pasted multi-line notification text (max 25 lines) into structured inputs; per-line URLs take precedence. */
export function parseNotificationBatch(raw: string, selectedKind = 'auto', actor = '', url = ''): Array<{ kind: NotificationKindView; actor?: string; text: string; url?: string }> {
  const cleanActor = actor.trim() || undefined;
  const cleanUrl = url.trim() || undefined;
  const explicitKind = selectedKind && selectedKind !== 'auto' ? (selectedKind as NotificationKindView) : null;
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length > 25) throw new Error(`At most 25 notifications per batch (got ${lines.length}). Split into smaller batches.`);
  return lines.map((line) => {
    const inlineUrl = line.match(/https:\/\/[^\s<>()]+/i)?.[0];
    const text = inlineUrl ? line.replace(inlineUrl, '').replace(/\s{2,}/g, ' ').trim() || line : line;
    const pickedUrl = inlineUrl ?? cleanUrl;
    return { kind: explicitKind ?? inferNotificationKind(line), ...(cleanActor ? { actor: cleanActor } : {}), text, ...(pickedUrl ? { url: pickedUrl } : {}) };
  });
}

/** Restricts Watch Open links to https://linkedin.com or https://www.linkedin.com, normalizing regional/mobile subdomains to www.linkedin.com to match the explicit desktop opener allowlist. */
export function safeLinkedInUrl(raw?: string | null): string {
  if (raw) {
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' && !u.username && !u.password && !u.port) {
        const host = u.hostname.toLowerCase();
        if (host === 'www.linkedin.com' || host === 'linkedin.com') return u.toString();
        if (/^(?:[a-z]{2}|m|mobile|touch)\.linkedin\.com$/.test(host)) {
          u.hostname = 'www.linkedin.com';
          return u.toString();
        }
      }
    } catch { /* fallback below */ }
  }
  return 'https://www.linkedin.com/notifications/';
}

/** Maps a notification signal tier to badge label and tone. */
export const signalBadgeFor = (signal: string): { label: string; level: BadgeLevel } =>
  signal === 'troll' ? { label: 'Troll', level: 'danger' } : signal === 'noise' ? { label: 'Noise', level: 'warn' } : signal === 'elf' ? { label: 'Elf', level: 'ok' } : { label: 'Signal', level: 'ok' };

function buildRadarGauge(score: number, tier: string): SVGSVGElement {
  const [ns, pct, r] = ['http://www.w3.org/2000/svg', Math.max(0, Math.min(100, Math.round(score))), 28];
  const c = Math.PI * 2 * r;
  const s = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>, txt?: string): SVGElementTagNameMap[K] => {
    const n = document.createElementNS(ns, tag) as SVGElementTagNameMap[K];
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (txt !== undefined) n.textContent = txt;
    return n;
  };
  const svg = s('svg', { viewBox: '0 0 72 72', class: 'beacon-svg', 'aria-label': `Top Voice Beacon ${pct} out of 100` });
  svg.append(s('circle', { cx: '36', cy: '36', r: '28', class: 'beacon-track' }), s('circle', { cx: '36', cy: '36', r: '28', class: 'beacon-arc', 'stroke-dasharray': `${((pct / 100) * c).toFixed(1)} ${c.toFixed(1)}` }), s('text', { x: '36', y: '39', 'text-anchor': 'middle', class: 'beacon-val' }, String(pct)), s('text', { x: '36', y: '52', 'text-anchor': 'middle', class: 'beacon-tier' }, tier.slice(0, 9)));
  return svg;
}

const renderQueueCard = (title: string, badgeText: string, level: BadgeLevel, body: string, actions: ElChild[], cls = 'stat') =>
  el('div', { className: cls }, el('div', { className: 'panel-head' }, el('strong', { textContent: title }), el('span', { className: badgeClass(level), textContent: badgeText })), el('div', { className: 'muted', textContent: body }), el('div', { className: 'btn-row' }, ...actions));

/** Wires Adventure 1 Personal Profile interactive workflows into the HUD DOM. */
export function createAdventure1(deps: Adventure1Deps): { bind: () => void; render: (snap: { hud?: HudStateView | null; game?: GameHeaderState | null; radar?: RadarSnapshot | null }) => Promise<void> } {
  let inboxQueue: InboxQueueThread[] = [];
  let [inboxIdx, halted, combo, publishing, inboxBusy, connOffset] = [0, false, 1, false, false, 0];
  let [notifStatusFilter, notifKindFilter, notifOffset, notifBusy] = ['pending' as 'pending' | 'done' | 'skipped', '', 0, false];
  let goldenData: { active?: boolean; until?: string | null; minutesLeft?: number } = {};
  let goldenTick: ReturnType<typeof setInterval> | null = null;

  const act = async (url: string, body: unknown, errId: string, sound: 'chime' | 'chest' | 'hit' | 'warn', toast?: string, next?: () => Promise<void>): Promise<void> => {
    try { await postJson(url, body); deps.audio.playChime(sound); if (toast) deps.showXpToast(toast); if (next) await next(); deps.refreshAll().catch(() => {}); }
    catch (err) { showUiError(errId, err); }
  };

  const updateDraftPreview = (): void => {
    const [postEl, goalEl, gateCheck, pubBtn] = [byId('postText') as HTMLTextAreaElement | null, byId('postGoal') as HTMLInputElement | null, byId('publishGateCheck') as HTMLInputElement | null, byId('publishPostBtn') as HTMLButtonElement | null];
    const m = computeDraftMeter(postEl?.value ?? '', goalEl?.value ?? '');
    const [box, prev] = [byId('forgeLiveMeter'), byId('forgePreviewCard')];
    if (box) { clearNode(box); box.appendChild(renderScoreRow(`Virality (${m.band})`, m.score, m.score >= 75 ? 'emerald' : 'gold')); }
    if (prev) { clearNode(prev); prev.append(el('div', { className: 'panel-head' }, el('strong', { textContent: m.previewHook || 'Write a sharp hook line...' }), el('span', { className: badgeClass(m.hookFitsFold ? 'ok' : 'warn'), textContent: `Hook ${m.hookChars}/140` })), el('div', { className: 'muted', textContent: m.previewBody || (m.pillarMatch ? 'Pillar match active.' : 'Add goal keyword for pillar match.') })); }
    if (pubBtn) pubBtn.disabled = publishing || !(Boolean(gateCheck?.checked) && (postEl?.value.trim().length ?? 0) > 0 && !halted);
  };

  const paintGoldenHour = (): void => {
    const [g, lbl, bar] = [formatGoldenHour(goldenData), byId('goldenHourLabel'), byId('goldenHourBar')];
    if (lbl) { lbl.textContent = g.label; lbl.className = badgeClass(g.badge); }
    if (bar) bar.style.width = `${g.pct}%`;
    if (!g.active && goldenTick) { clearInterval(goldenTick); goldenTick = null; }
  };

  const renderRepliesQueue = async (): Promise<void> => {
    const list = byId('repliesQueueList');
    if (!list) return;
    try {
      const items = (await getJson<{ items?: ReplyQueueItem[] }>('/api/replies?limit=8')).items ?? [];
      clearNode(list);
      if (items.length === 0) { list.appendChild(el('div', { className: 'muted', textContent: 'Replies queue clear. Paste comment links via replies_add to power Elves & shield Trolls.' })); return; }
      for (const item of items) {
        const ent = classifyEntity(item.comment.text);
        const mk = (lbl: string, action: 'done' | 'skip' | 'hide', cls = 'btn-secondary') => el('button', { className: cls, type: 'button', textContent: lbl, onClick: () => void act('/api/replies/mark', { id: item.id, action }, 'commentOut', action === 'done' ? 'chest' : 'chime', action === 'done' ? '+25 XP Reply!' : undefined, renderRepliesQueue) });
        list.appendChild(renderQueueCard(item.comment.author_name || 'Commenter', ent.label, ent.level, item.comment.text, [
          el('button', { className: 'btn-secondary', type: 'button', textContent: ent.kind === 'troll' ? 'Spar' : 'Boost', onClick: () => { const c = byId('commentText') as HTMLTextAreaElement | null; if (c) c.value = item.comment.text; byId('runCommentBtn')?.click(); } }),
          mk(ent.kind === 'troll' ? 'Hide' : 'Done', ent.kind === 'troll' ? 'hide' : 'done', 'btn-primary'),
          mk('Skip', 'skip'),
        ]));
      }
    } catch (err) { showUiError('commentOut', err); }
  };

  const runInboxAction = async (action: 'done' | 'skip' | 'spam'): Promise<void> => {
    const cur = inboxQueue[inboxIdx];
    if (!cur || inboxBusy) return;
    inboxBusy = true;
    try {
      combo = action === 'skip' ? 1 : Math.min(5, combo + 1);
      const cb = byId('comboBadge');
      if (cb) cb.textContent = `Combo ${combo}x`;
      await act('/api/inbox/mark', { thread: cur.id, action }, 'inboxStatus', action === 'spam' ? 'hit' : 'chime', action !== 'skip' ? '+15 XP Inbox!' : undefined, loadInboxQueue);
    } finally { inboxBusy = false; }
  };

  const renderInboxQueue = (): void => {
    const [focus, body] = [byId('inboxFocusCard'), byId('inboxRows')];
    if (inboxIdx >= inboxQueue.length) inboxIdx = 0;
    const cur = inboxQueue[inboxIdx];
    if (focus) {
      clearNode(focus);
      if (!cur) focus.appendChild(el('div', { className: 'muted', textContent: 'Inbox zero. Press R/S/X/D when threads arrive.' }));
      else {
        const lastMsg = cur.messages?.at(-1)?.text ?? '';
        const ent = classifyEntity(lastMsg, cur.triage?.risk, cur.triage?.cat);
        const safeUrl = cur.link?.startsWith('https://') ? cur.link : null;
        focus.appendChild(renderQueueCard((cur.with ?? []).join(', ') || cur.id, `${ent.label} (${cur.triage?.cat ?? 'network'})`, ent.level, lastMsg || cur.title || 'Thread ready', [
          el('button', { className: 'btn-secondary', type: 'button', textContent: '[R] Reply', onClick: () => byId('inboxReplyInput')?.focus() }),
          el('button', { className: 'btn-secondary', type: 'button', textContent: '[S] Skip', onClick: () => void runInboxAction('skip') }),
          el('button', { className: 'btn-danger', type: 'button', textContent: '[X] Troll', onClick: () => void runInboxAction('spam') }),
          el('button', { className: 'btn-primary', type: 'button', textContent: '[D] Done', onClick: () => void runInboxAction('done') }),
          safeUrl ? el('a', { className: 'btn-secondary', href: safeUrl, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open Thread' }) : null,
        ], ''));
      }
    }
    if (body) {
      clearNode(body);
      if (inboxQueue.length === 0) { body.appendChild(el('tr', {}, el('td', { colSpan: 4, className: 'muted', textContent: 'Inbox zero! Load messages.csv to triage leads.' }))); return; }
      inboxQueue.forEach((thr, idx) => {
        const ent = classifyEntity(thr.messages?.at(-1)?.text ?? '', thr.triage?.risk, thr.triage?.cat);
        const row = el('tr', { className: idx === inboxIdx ? 'row-active' : '', onClick: () => { inboxIdx = idx; renderInboxQueue(); } },
          el('td', { textContent: (thr.with ?? []).join(', ') || thr.id }), el('td', {}, el('span', { className: badgeClass(ent.level), textContent: ent.label })),
          el('td', { textContent: thr.triage?.risk || 'opinion' }), el('td', { textContent: thr.triage?.move || 'reply' }));
        body.appendChild(row);
      });
    }
  };

  const loadInboxQueue = async (): Promise<void> => { try { inboxQueue = (await getJson<{ threads?: InboxQueueThread[] }>('/api/inbox?limit=12')).threads ?? []; renderInboxQueue(); } catch { /* noop */ } };

  const renderNotificationsQueue = async (): Promise<void> => {
    const [list, remBadge, donePill, statusEl, prevBtn, nextBtn, pageInfo] = [byId('notifQueueList'), byId('notifRemainingBadge'), byId('notifCompletedPill'), byId('notifStatus'), byId('notifPrevBtn') as HTMLButtonElement | null, byId('notifNextBtn') as HTMLButtonElement | null, byId('notifPageInfo')];
    if (!list) return;
    try {
      const qs = new URLSearchParams({ status: notifStatusFilter, limit: '20', offset: String(notifOffset), ...(notifKindFilter ? { kind: notifKindFilter } : {}) });
      const res = await getJson<{ count?: number; offset?: number; nextOffset?: number | null; items?: NotificationCardView[]; summary?: { pending?: number; done?: number; streak_days?: number; badge?: string } }>(`/api/notifications?${qs}`);
      const items = res.items ?? [];
      if (items.length === 0 && notifOffset > 0) { notifOffset = Math.max(0, notifOffset - 20); return await renderNotificationsQueue(); }
      const [pending, done, streak, badge] = [res.summary?.pending ?? 0, res.summary?.done ?? 0, res.summary?.streak_days ?? 0, res.summary?.badge ?? 'Ready'];
      const [total, curOffset, nextOff] = [res.count ?? items.length, res.offset ?? notifOffset, res.nextOffset ?? null];
      if (remBadge) { remBadge.textContent = `${pending} remaining`; remBadge.className = badgeClass(pending > 0 ? 'warn' : 'ok'); }
      if (donePill) donePill.textContent = `${done} done | ${streak}d streak | ${badge}`;
      if (prevBtn) { prevBtn.hidden = total <= 20 && curOffset === 0; prevBtn.disabled = curOffset === 0; }
      if (nextBtn) { nextBtn.hidden = total <= 20 && nextOff === null; nextBtn.disabled = nextOff === null; }
      if (pageInfo) pageInfo.textContent = total > 20 || curOffset > 0 ? `${curOffset + 1}-${curOffset + items.length} of ${total}` : '';
      clearNode(list);
      if (items.length === 0) { list.appendChild(el('div', { className: 'muted', textContent: notifStatusFilter === 'pending' ? 'Notifications queue clear. Paste alerts above to start your Watch quest.' : `No ${notifStatusFilter} notifications yet.` })); return; }
      for (const item of items) {
        const sig = signalBadgeFor(item.signal);
        const safeUrl = safeLinkedInUrl(item.url);
        const markBtn = (lbl: string, action: 'done' | 'skipped', cls: string) => el('button', { className: cls, type: 'button', textContent: lbl, onClick: () => void act('/api/notifications/mark', { id: item.id, action }, 'notifStatus', action === 'done' ? 'chest' : 'chime', action === 'done' ? '+10 XP Watch!' : undefined, renderNotificationsQueue) });
        list.appendChild(renderQueueCard(`${item.actor || 'LinkedIn'} (${item.kind.toUpperCase()} · P${item.priority})`, sig.label, sig.level, `${item.text}${item.date ? ` (${item.date})` : ''}`, [
          el('a', { className: 'btn-secondary', href: safeUrl, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open' }),
          item.status !== 'done' ? markBtn('Mark Done (+10 XP)', 'done', 'btn-primary') : null,
          item.status === 'pending' ? markBtn('Skip', 'skipped', 'btn-secondary') : null,
        ]));
      }
      if (statusEl && statusEl.textContent?.startsWith('Request failed')) statusEl.textContent = '';
    } catch (err) { showUiError('notifStatus', err); }
  };

  const addNotifications = async (batch: boolean): Promise<void> => {
    const [pasteEl, kindEl, actorEl, urlEl, statusEl] = [byId('notifPasteInput') as HTMLTextAreaElement | null, byId('notifKindSelect') as HTMLSelectElement | null, byId('notifActorInput') as HTMLInputElement | null, byId('notifUrlInput') as HTMLInputElement | null, byId('notifStatus')];
    const raw = pasteEl?.value ?? '';
    if (notifBusy || !raw.trim()) { if (!raw.trim()) showUiError('notifStatus', new Error('Paste at least one notification first.')); return; }
    const [kindVal, actorVal, urlVal] = [kindEl?.value ?? 'auto', actorEl?.value ?? '', urlEl?.value ?? ''];
    notifBusy = true;
    try {
      const items = batch ? parseNotificationBatch(raw, kindVal, actorVal, urlVal) : [{ kind: (kindVal !== 'auto' ? kindVal : inferNotificationKind(raw)) as NotificationKindView, ...(actorVal.trim() ? { actor: actorVal.trim() } : {}), text: raw.trim(), ...(urlVal.trim() ? { url: urlVal.trim() } : {}) }];
      const out = await postJson<{ added?: number; deduplicated?: number; pending?: number }>('/api/notifications/add', { items });
      if (pasteEl) pasteEl.value = ''; if (actorEl) actorEl.value = ''; if (urlEl) urlEl.value = '';
      if (statusEl) statusEl.textContent = `Added ${out.added ?? 0}, skipped ${out.deduplicated ?? 0} duplicate(s). ${out.pending ?? 0} remaining.`;
      deps.audio.playChime('chime');
      notifOffset = 0;
      await renderNotificationsQueue();
    } catch (err) { showUiError('notifStatus', err); } finally { notifBusy = false; }
  };

  const renderConnectionsQueue = async (): Promise<void> => {
    const [box, guard] = [byId('connRateList'), byId('connGuardBadge')];
    if (!box) return;
    try {
      const limit = 6;
      const res = await getJson<{ loaded?: boolean; halted?: boolean; total?: number; rows?: ConnRow[]; summary?: { halted?: boolean; today?: { done: number; cap: number } } }>(`/api/connections?limit=${limit}&offset=${connOffset}`);
      halted = Boolean(res.halted ?? res.summary?.halted);
      if (guard) { guard.textContent = halted ? 'HALTED - Writes Locked' : `Halt Guard: Safe (${res.summary?.today?.done ?? 0}/${res.summary?.today?.cap ?? 25} today)`; guard.className = badgeClass(halted ? 'danger' : 'ok'); }
      updateDraftPreview();
      clearNode(box);
      const [rows, total] = [res.rows ?? [], Number(res.total ?? 0)];
      if (!res.loaded || rows.length === 0) {
        if (connOffset > 0 && res.loaded) { connOffset = Math.max(0, connOffset - limit); await renderConnectionsQueue(); return; }
        box.appendChild(el('div', { className: 'muted', textContent: res.loaded ? 'All loaded connections rated.' : 'Load Connections.csv to rate Elves & Trolls.' })); return;
      }
      for (const r of rows) {
        const ent = classifyEntity(`${r.position ?? ''} ${r.reason ?? ''}`, undefined, r.tier);
        const btn = (lbl: string, action: 'keep' | 'remove' | 'skipped', note: string, cls = 'btn-secondary') => el('button', { className: cls, type: 'button', textContent: lbl, disabled: halted && action !== 'skipped', onClick: () => void act('/api/connections/rate', { url: r.url, action, note }, 'connStatus', action === 'keep' ? 'chest' : 'chime', '+10 XP Steward!', renderConnectionsQueue) });
        box.appendChild(renderQueueCard(r.name, `${ent.label} (${r.tier ?? 'UNRATED'})`, ent.level, `${[r.position, r.company].filter(Boolean).join(' @ ') || 'Connection'} | ${r.reason ?? 'review'}`, [btn('Elf Keep', 'keep', 'elf:high', 'btn-primary'), btn('Troll Remove', 'remove', 'troll:prune', 'btn-danger'), btn('Skip', 'skipped', 'skip')]));
      }
      if (total > limit) {
        const [page, pages] = [Math.floor(connOffset / limit) + 1, Math.ceil(total / limit)];
        box.appendChild(el('div', { className: 'btn-row' },
          el('button', { className: 'btn-secondary', type: 'button', textContent: 'Prev', disabled: connOffset <= 0, onClick: () => { connOffset = Math.max(0, connOffset - limit); void renderConnectionsQueue(); } }),
          el('span', { className: 'muted', textContent: `Page ${page}/${pages} (${total})` }),
          el('button', { className: 'btn-secondary', type: 'button', textContent: 'Next', disabled: connOffset + limit >= total, onClick: () => { connOffset += limit; void renderConnectionsQueue(); } }),
        ));
      }
    } catch (err) { showUiError('connStatus', err); }
  };

  const renderAnalyticsAndAudit = async (radar?: RadarSnapshot | null): Promise<void> => {
    const [gauge, checkBox] = [byId('radarGaugeBox'), byId('auditChecklist')];
    if (gauge && radar) { clearNode(gauge); gauge.append(buildRadarGauge(radar.overall, radar.tier), el('div', { className: 'muted', textContent: radar.topAction ?? '' })); }
    if (checkBox && checkBox.childElementCount === 0) for (const item of AUDIT_CHECKS) checkBox.appendChild(el('label', { className: 'check-item' }, el('input', { type: 'checkbox' }), el('span', { textContent: item })));
    try {
      const a = await getJson<{ snapshot?: { followers?: { lifetime?: number }; connections?: { firstDegreeSize?: number }; syncedAt?: string } }>('/api/analytics');
      const box = byId('analyticsStatsBox');
      if (box) box.textContent = `Followers: ${a.snapshot?.followers?.lifetime ?? '-'} | 1st-deg: ${a.snapshot?.connections?.firstDegreeSize ?? '-'} | Last sync: ${a.snapshot?.syncedAt ? a.snapshot.syncedAt.slice(0, 10) : 'not synced'}`;
    } catch { /* ignore */ }
  };

  const bind = (): void => {
    for (const id of ['postText', 'postGoal']) byId(id)?.addEventListener('input', updateDraftPreview);
    byId('publishGateCheck')?.addEventListener('change', updateDraftPreview);
    byId('publishPostBtn')?.addEventListener('click', async () => {
      const [gate, postEl, visEl, status] = [byId('publishGateCheck') as HTMLInputElement | null, byId('postText') as HTMLTextAreaElement | null, byId('postVisibility') as HTMLSelectElement | null, byId('publishStatus')];
      if (publishing || halted || !gate?.checked || !postEl?.value.trim()) return;
      publishing = true; updateDraftPreview();
      try {
        const out = formatPublishOutcome(await postJson<HudWriteResult<{ urn?: string; url?: string; dry_run?: boolean; message?: string }>>('/api/publish', { text: postEl.value, visibility: visEl?.value === 'CONNECTIONS' ? 'CONNECTIONS' : 'PUBLIC' }));
        if (status) { clearNode(status); status.className = badgeClass(out.tone); status.appendChild(document.createTextNode(out.text)); if (out.url) status.appendChild(el('a', { href: out.url, target: '_blank', rel: 'noopener noreferrer', textContent: ' Open Post' })); }
        gate.checked = false; deps.audio.playChime('chest'); deps.refreshAll().catch(() => {});
      } catch (err) { if (status) status.className = badgeClass('danger'); showUiError('publishStatus', err); }
      finally { publishing = false; updateDraftPreview(); }
    });
    byId('repliesRefreshBtn')?.addEventListener('click', () => void renderRepliesQueue());
    byId('notifAddBtn')?.addEventListener('click', () => void addNotifications(false));
    byId('notifBatchBtn')?.addEventListener('click', () => void addNotifications(true));
    byId('notifRefreshBtn')?.addEventListener('click', () => void renderNotificationsQueue());
    byId('notifPrevBtn')?.addEventListener('click', () => { notifOffset = Math.max(0, notifOffset - 20); void renderNotificationsQueue(); });
    byId('notifNextBtn')?.addEventListener('click', () => { notifOffset += 20; void renderNotificationsQueue(); });
    byId('notifFilterKind')?.addEventListener('change', (e) => { notifKindFilter = (e.target as HTMLSelectElement).value; notifOffset = 0; void renderNotificationsQueue(); });
    for (const btn of document.querySelectorAll('[data-notif-status]')) {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-notif-status');
        if (next !== 'pending' && next !== 'done' && next !== 'skipped') return;
        notifStatusFilter = next;
        notifOffset = 0;
        for (const b of document.querySelectorAll('[data-notif-status]')) {
          const active = b.getAttribute('data-notif-status') === next;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        }
        void renderNotificationsQueue();
      });
    }
    byId('connHaltBtn')?.addEventListener('click', () => void act('/api/connections/rate', { action: 'warning', note: 'Manual Halt Guard activated in HUD' }, 'connStatus', 'warn', 'HALT ACTIVE', renderConnectionsQueue));
    byId('analyticsSyncBtn')?.addEventListener('click', async () => {
      const btn = byId('analyticsSyncBtn') as HTMLButtonElement | null;
      if (btn) btn.disabled = true;
      try { await postJson('/api/analytics/sync', { includeFollowers: true, includeConnections: true }); deps.audio.playChime('chime'); await renderAnalyticsAndAudit(); }
      catch (err) { showUiError('analyticsStatsBox', err); } finally { if (btn) btn.disabled = false; }
    });
    byId('runAuditBtn')?.addEventListener('click', async () => {
      const [h, s, checked] = [(byId('auditHeadline') as HTMLInputElement | null)?.value ?? '', (byId('auditSummary') as HTMLInputElement | null)?.value ?? '', [...(byId('auditChecklist')?.querySelectorAll('input:checked') ?? [])].length];
      try {
        const res = await postJson<{ xpGained?: number; coherence?: { score: number; matchedTerms: string[]; suggestions: string[] } }>('/api/game/act', { action: 'profile_audit', headline: h, summary: s, detail: `${checked}/${AUDIT_CHECKS.length} checklist` });
        const out = byId('auditResult');
        if (out) out.textContent = res.coherence ? `Coherence ${res.coherence.score}/100 | Matched: ${res.coherence.matchedTerms.join(', ') || 'none'} | ${res.coherence.suggestions[0] ?? ''}` : `Audit saved (+${res.xpGained ?? 0} XP)`;
        deps.audio.playChime('chest'); if (res.xpGained) deps.showXpToast(`+${res.xpGained} XP Audit!`); deps.refreshAll().catch(() => {});
      } catch (err) { showUiError('auditResult', err); }
    });
    window.addEventListener('keydown', (e) => {
      if (!shouldHandleInboxKey(e)) return;
      const panel = document.querySelector('[data-tab-panel="dungeon"]');
      if (!panel || panel.classList.contains('hidden')) return;
      const sc = resolveInboxShortcut(e.key);
      if (!sc) return;
      e.preventDefault();
      if (sc.action === 'reply') byId('inboxReplyInput')?.focus();
      else if (sc.apiAction) void runInboxAction(sc.apiAction);
    });
    updateDraftPreview();
  };

  const render = async (snap: { hud?: HudStateView | null; game?: GameHeaderState | null; radar?: RadarSnapshot | null }): Promise<void> => {
    halted = Boolean(snap.hud?.summary?.halted);
    goldenData = (snap.game?.goldenHour as { active?: boolean; until?: string | null; minutesLeft?: number }) ?? {};
    paintGoldenHour();
    if (goldenTick) clearInterval(goldenTick);
    if (goldenData.active) goldenTick = setInterval(paintGoldenHour, 1000);
    await Promise.all([renderRepliesQueue(), loadInboxQueue(), renderNotificationsQueue(), renderConnectionsQueue(), renderAnalyticsAndAudit(snap.radar)]);
    updateDraftPreview();
  };
  return { bind, render };
}
