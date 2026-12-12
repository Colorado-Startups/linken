// SPDX-License-Identifier: Apache-2.0
// Adventure Hub switcher + Adventure 2 (Company Page) + Adventure 3 (Group Citadel + Weekly Threads).
import { classifyEntity } from './adventure1.ts';
import { getJson, isQueuedWrite, postJson, type HudWriteResult } from './api.ts';
import type { AudioController } from './audio.ts';
import { badgeClass, byId, clearNode, el, parseCountInput, renderScoreRow, showUiError, type BadgeLevel } from './dom.ts';

export type AdventureId = 'adv1' | 'adv2' | 'adv3';
export type ThreadDay = 'mon' | 'wed' | 'fri';
export interface CompanyPageView { slug: string; name: string; urn: string; pillars?: string[]; hashtags?: string[]; mode: 'guided' | 'api'; url?: string }
export interface GroupRuleView { slug: string; name: string; url?: string; places?: string[]; mission?: string[]; community?: string[]; min_mutuals_trust?: number }
export interface GroupPaceView { today: { done: number; cap: number }; sitting: { done: number; cap: number }; gap_seconds: [number, number]; halted: boolean }
export interface WeeklyThreadSpec { day: ThreadDay; tabLabel: string; title: string; goal: string; opener: string; promptLines: string[]; checklist: string[]; defaultPillars: string[] }
export interface Adventures23Deps { audio: AudioController; showXpToast: (label: string) => void; tabs?: { activate: (target: string | null) => void }; refreshAll: () => Promise<void> }
interface CompanyAnalyticsLatest { recorded_at?: string; source?: string; followers?: number; impressions?: number; clicks?: number; reactions?: number; comments?: number; shares?: number; engagement_rate?: number }
interface GroupCheckResult { verdict: string; reason: string; place_hits: string[]; community_hits: string[]; mission_hits: string[]; sales_hits: string[]; spam_hits: string[]; pace_ok: boolean; remaining_today: number }

const ADV_IDS: readonly AdventureId[] = ['adv1', 'adv2', 'adv3'];
const DEFAULT_PILLAR_POOL = ['Local Builders', 'Open Proof', 'Warm Intros', 'Product Craft', 'Hiring & Roles'];
const SNAP_FIELDS = [['coSnapFollowers', 'followers', 'Followers'], ['coSnapImpr', 'impressions', 'Impressions'], ['coSnapClicks', 'clicks', 'Clicks'], ['coSnapReact', 'reactions', 'Reactions'], ['coSnapComm', 'comments', 'Comments'], ['coSnapShares', 'shares', 'Shares']] as const;
const safeHttps = (u: unknown): string | undefined => (typeof u === 'string' && u.startsWith('https://') ? u : undefined);
const valOf = (id: string): string => (byId(id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null)?.value ?? '';
export const WEEKLY_THREADS: Record<ThreadDay, WeeklyThreadSpec> = {
  mon: { day: 'mon', tabLabel: 'Mon Welcome', title: 'Monday Welcome & Introductions', goal: 'Greet new Elves, surface what everyone builds, and spark warm 1:1 intros.', opener: 'Welcome to this week in', promptLines: ['Drop 2 lines on what you are building and who you want to meet this week.', 'Reply to one person above yours with a helpful lead or question.'], checklist: ['Tag 2 recent approved Elves to break the ice', 'Confirm zero em dashes before posting', 'Reply to every intro inside 60 minutes'], defaultPillars: ['Local Builders', 'Warm Intros'] },
  wed: { day: 'wed', tabLabel: 'Wed Asks & Offers', title: 'Wednesday Asks & Offers', goal: 'Trade concrete help, feedback, pilots, and referrals without cold spam.', opener: 'Midweek swap for', promptLines: ['One specific Ask (feedback, test user, intro, or role).', 'One concrete Offer (20-min review, benchmark note, or warm intro).'], checklist: ['Lead with one sample Offer in the first comment', 'Mute promo spam links that offer zero help', 'Connect two matched members in thread'], defaultPillars: ['Product Craft', 'Hiring & Roles'] },
  fri: { day: 'fri', tabLabel: 'Fri Colorado Wins', title: 'Friday Colorado Wins', goal: 'Celebrate real shipped milestones, metrics, and community proof.', opener: 'Friday shipped roundup in', promptLines: ['Share one win from this week (launch, first customer, clean bug fix, or lesson).', 'Include one number or artifact link in your reply so others can celebrate it.'], checklist: ['Seed with one grounded team milestone', 'Spotlight a quiet builder win in comments', 'Save top 2 wins for next week recap'], defaultPillars: ['Local Builders', 'Open Proof'] },
};
const GROUP_DRILLS = [
  { label: 'Local Elf', mode: 'request' as const, vals: ['Maya Lin', 'Robotics Engineer building shopfloor tooling', 'Front Range Labs', 'Boulder, Colorado', '4', 'Shipping offline PLC diagnostics for local shops.', ''] },
  { label: 'Sales Troll', mode: 'member' as const, vals: ['Growth Bot', 'Outbound Lead Gen & Offshore Staffing', 'Guaranteed Leads Agency', 'Remote', '0', 'DM me for guaranteed booked appointments.', ''] },
  { label: 'Trusted Mutual', mode: 'member' as const, vals: ['Jordan Lee', 'Product Advisor', 'Stealth', 'Remote', '6', 'Mentor for Front Range hardware founders.', ''] },
];

/** Maps ArrowLeft, ArrowRight, Home, and End keys across the 3 Adventure Hub tabs. */
export const nextAdventureByKey = (current: AdventureId, key: string): AdventureId | null => {
  const idx = ADV_IDS.indexOf(current);
  return key === 'ArrowRight' ? ADV_IDS[(idx + 1) % 3] : key === 'ArrowLeft' ? ADV_IDS[(idx + 2) % 3] : key === 'Home' ? 'adv1' : key === 'End' ? 'adv3' : null;
};

/** Computes Adventure panel switch state and Adventure 1 sub-tab restoration cleanly. */
export function computeAdventureSwitch(current: AdventureId, next: AdventureId, currentSubTab: string | null, savedAdv1Tab: string | null): { active: AdventureId; savedAdv1Tab: string | null; subTabToActivate: string | null } {
  const remembered = current === 'adv1' ? (currentSubTab || savedAdv1Tab || 'all') : (savedAdv1Tab || 'all');
  return { active: next, savedAdv1Tab: remembered, subTabToActivate: next === 'adv1' ? remembered : null };
}

/** Computes live Company Page draft metrics (3,000-char limit, line-1 hook fold, links, tags, em-dash check, pillars). */
export function computeCompanyDraftStats(text: string, pillars: string[] = []): { chars: number; withinLimit: boolean; hookChars: number; hookFitsFold: boolean; links: number; hashtags: number; zeroEmDash: boolean; matchedPillars: string[] } {
  const [hook, lower] = [text.split('\n').map((l) => l.trim()).find(Boolean) ?? '', text.toLowerCase()];
  return { chars: text.length, withinLimit: text.length <= 3000, hookChars: hook.length, hookFitsFold: hook.length >= 15 && hook.length <= 140, links: (text.match(/https?:\/\/[^\s)>]+/gi) ?? []).length, hashtags: [...text.matchAll(/(?:^|\s)(#[\p{L}\p{M}\p{N}_]+)/gu)].length, zeroEmDash: !/\u2014| \u2013 /.test(text), matchedPillars: pillars.filter((p) => p.trim() && lower.includes(p.toLowerCase())) };
}

/** Enforces the Human Publish Gate checkbox, non-empty draft, in-flight lock, and Halt Guard for Company Posts. */
export const canPublishCompany = (o: { gateChecked: boolean; text: string; publishing: boolean; halted: boolean }): boolean => Boolean(o.gateChecked && o.text.trim().length > 0 && !o.publishing && !o.halted);

/** Formats POST /api/company/publish outcomes for Worker 202 queues, dry-run, guided checklists, and API publish. */
export function formatCompanyPublishOutcome(res: HudWriteResult<{ mode?: string; published?: boolean; dry_run?: boolean; urn?: string; url?: string; message?: string; checklist?: string[]; handoff?: { admin_url?: string; copy_text?: string } }>): { tone: BadgeLevel; text: string; url?: string; checklist: string[]; copyText?: string } {
  if (isQueuedWrite(res)) return { tone: 'warn', text: `Queued (202): ${res.message || 'Awaiting human approval in Worker queue.'}${res.id ? ` [${res.id}]` : ''}`, checklist: [] };
  if (res.dry_run) return { tone: 'warn', text: 'Dry-run gate verified Company Page payload; nothing published.', checklist: [] };
  if (res.mode === 'guided' || res.published === false) return { tone: 'warn', text: 'Guided Checklist ready (never auto-published).', checklist: Array.isArray(res.checklist) ? res.checklist : [], url: safeHttps(res.handoff?.admin_url), copyText: typeof res.handoff?.copy_text === 'string' ? res.handoff.copy_text : undefined };
  return { tone: 'ok', text: `Published via Human Gate${res.urn ? ` (${res.urn})` : ''}`, url: safeHttps(res.url), checklist: [] };
}

/** Maps Group Citadel check verdicts to Elf/Troll shield labels and badge colors. */
export const badgeForGroupVerdict = (verdict: string): { label: string; level: BadgeLevel } =>
  verdict === 'APPROVE' || verdict === 'KEEP' ? { label: `Elf Ally (${verdict})`, level: 'ok' } : verdict === 'DECLINE' || verdict === 'REMOVE' ? { label: `Troll Shield (${verdict})`, level: 'danger' } : { label: `Human Check (${verdict || 'REVIEW'})`, level: 'warn' };

/** Enforces Halt Guard, in-flight lock, and daily/sitting pace caps on Group Citadel decline/remove actions. */
export const canRunGroupAction = (action: string, pace: GroupPaceView | null, busy: boolean): boolean =>
  !busy && !pace?.halted && (!(action === 'declined' || action === 'removed') || !pace || (pace.today.done < pace.today.cap && pace.sitting.done < pace.sitting.cap));

/** Builds a clean Weekly Thread post template and admin checklist with zero em dashes. */
export function buildWeeklyThread(day: ThreadDay, opts: { groupName?: string; pillars?: string[]; focus?: string } = {}): { title: string; text: string; checklist: string[]; tags: string[] } {
  const [spec, group, focus] = [WEEKLY_THREADS[day], opts.groupName?.trim() || 'our community', opts.focus?.trim()];
  const tags = [...new Set((opts.pillars?.length ? opts.pillars : spec.defaultPillars).map((p) => p.trim()).filter(Boolean))];
  return { title: spec.title, text: [`${spec.title} | ${group}`, '', `${spec.opener} ${group}.`, ...spec.promptLines, ...(focus ? [`Spotlight: ${focus}`] : []), ...(tags.length ? [`Topics: ${tags.join(' | ')}`] : [])].join('\n'), checklist: spec.checklist, tags };
}

/** Preserves manual Weekly Thread edits while updating generated Spotlight and Topics lines. */
export function syncThreadText(current: string, generated: string, edited: boolean, tags: string[], focus?: string): string {
  if (!edited || !current.trim()) return generated;
  const body = current.split('\n').filter((l) => !l.startsWith('Topics: ') && !l.startsWith('Spotlight: '));
  while (body.length && !body[body.length - 1].trim()) body.pop();
  return [...body, ...(focus?.trim() ? [`Spotlight: ${focus.trim()}`] : []), ...(tags.length ? [`Topics: ${tags.join(' | ')}`] : [])].join('\n');
}

/** Manages per-(group, day) Weekly Thread drafts, Spotlight focus, and pillar tags cleanly across switches. */
export function createThreadDraftStore() {
  const store = new Map<string, { text?: string; focus: string; pillars: Set<string> }>();
  const get = (group: string, day: ThreadDay) => { const k = `${group || 'default'}:${day}`; let d = store.get(k); if (!d) { d = { focus: '', pillars: new Set(WEEKLY_THREADS[day].defaultPillars) }; store.set(k, d); } return d; };
  const render = (groupSlug: string, groupName: string | undefined, day: ThreadDay) => {
    const d = get(groupSlug, day);
    const built = buildWeeklyThread(day, { groupName, pillars: [...d.pillars], focus: d.focus });
    const text = syncThreadText(d.text ?? '', built.text, d.text !== undefined, built.tags, d.focus);
    if (d.text !== undefined) d.text = text;
    return { draft: d, built, text };
  };
  return { get, render, reset: (group: string, day: ThreadDay) => store.delete(`${group || 'default'}:${day}`) };
}

function buildMiniRing(pct: number, label: string): SVGSVGElement {
  const [ns, val, c] = ['http://www.w3.org/2000/svg', Math.max(0, Math.min(100, Math.round(pct))), Math.PI * 44];
  const s = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>, txt?: string) => { const n = document.createElementNS(ns, tag) as SVGElementTagNameMap[K]; for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); if (txt !== undefined) n.textContent = txt; return n; };
  const svg = s('svg', { viewBox: '0 0 56 56', class: 'mini-ring', 'aria-label': `${label}: ${val}%` });
  svg.append(s('circle', { cx: '28', cy: '28', r: '22', class: 'beacon-track' }), s('circle', { cx: '28', cy: '28', r: '22', class: 'beacon-arc', 'stroke-dasharray': `${((val / 100) * c).toFixed(1)} ${c.toFixed(1)}` }), s('text', { x: '28', y: '32', 'text-anchor': 'middle', class: 'mini-ring-val' }, `${val}%`));
  return svg;
}
const copyWithFeedback = async (btn: HTMLButtonElement, text: string, label: string) => {
  try { if (!navigator.clipboard?.writeText || !text) btn.textContent = 'Copy Manually'; else { await navigator.clipboard.writeText(text); btn.textContent = 'Copied'; } } catch { btn.textContent = 'Copy Failed'; }
  setTimeout(() => { btn.textContent = label; }, 1400);
};
const fillSelect = (id: string, rows: Array<[string, string]>, empty?: string) => {
  const sel = byId(id) as HTMLSelectElement | null; if (!sel) return;
  const prev = sel.value; clearNode(sel);
  if (!rows.length && empty) sel.appendChild(el('option', { value: '', textContent: empty }));
  for (const [value, textContent] of rows) sel.appendChild(el('option', { value, textContent }));
  if (prev && rows.some(([v]) => v === prev)) sel.value = prev;
};

/** Wires Adventure Hub switching, Adventure 2 Company Page HUD, and Adventure 3 Group Citadel HUD. */
export function createAdventures23(deps: Adventures23Deps): { bind: () => void; render: (opts?: { halted?: boolean }) => Promise<void> } {
  let [activeAdv, savedAdv1Tab, globalMode, halted] = ['adv1' as AdventureId, 'all' as string | null, 'guided' as 'guided' | 'api', false];
  let [coPublishing, commentsLoaded, groupMode, groupBusy, activeDay] = [false, false, 'request' as 'request' | 'member', false, 'mon' as ThreadDay];
  let [pages, groups, pace, lastAnalytics, lastCheck] = [[] as CompanyPageView[], [] as GroupRuleView[], null as GroupPaceView | null, {} as Record<string, { latest?: CompanyAnalyticsLatest }>, null as GroupCheckResult | null];
  const [triageLog, drafts] = [[] as Array<{ name: string; mode: string; verdict: string; action: string }>, createThreadDraftStore()];
  const curSlug = () => curGroup()?.slug ?? 'default';

  const curPage = () => pages.find((p) => p.slug === valOf('coPageSelect')) ?? pages[0] ?? null;
  const curGroup = () => groups.find((g) => g.slug === valOf('grpSelect')) ?? groups[0] ?? null;
  const effectivePace = (): GroupPaceView | null => pace ? { ...pace, halted: pace.halted || halted } : (halted ? { today: { done: 0, cap: 25 }, sitting: { done: 0, cap: 10 }, gap_seconds: [15, 45], halted: true } : null);
  const setStatus = (id: string, text: string, level: BadgeLevel = 'ok') => { const n = byId(id); if (n) { n.textContent = text; n.className = badgeClass(level); } };
  const coTarget = () => ({ company: curPage()?.slug || undefined, urn: !curPage() && valOf('coOrgUrn').trim() ? valOf('coOrgUrn').trim() : undefined });
  const safeAct = async (errId: string, fn: () => Promise<void>) => { try { await fn(); } catch (e) { showUiError(errId, e); } };
  const updateCoDraftMeter = () => {
    const [gate, btn, meter, text] = [byId('coPublishGateCheck') as HTMLInputElement | null, byId('coPublishBtn') as HTMLButtonElement | null, byId('coLiveMeter'), valOf('coPostText')];
    const st = computeCompanyDraftStats(text, curPage()?.pillars ?? []);
    if (btn) btn.disabled = !canPublishCompany({ gateChecked: Boolean(gate?.checked), text, publishing: coPublishing, halted });
    if (!meter) return;
    clearNode(meter);
    meter.append(el('span', { className: badgeClass(st.withinLimit ? 'ok' : 'danger'), textContent: `${st.chars}/3000 chars` }), el('span', { className: badgeClass(st.hookFitsFold ? 'ok' : 'warn'), textContent: `Hook ${st.hookChars}/140` }), el('span', { className: badgeClass(st.zeroEmDash ? 'ok' : 'danger'), textContent: st.zeroEmDash ? 'Em-dash OK' : 'Remove em-dash' }), el('span', { className: 'pill', textContent: `Links ${st.links}/1 | Tags ${st.hashtags}/3` }));
  };
  const renderCompanyHeader = () => {
    const [page, hint, pList] = [curPage(), byId('coScopeHint'), byId('coPillarsList')];
    const mode = page?.mode ?? globalMode;
    setStatus('coModeBadge', mode === 'api' ? 'API-ready' : 'Guided', mode === 'api' ? 'ok' : 'warn');
    if (hint) hint.textContent = pages.length ? `${page?.name ?? ''} (${page?.slug ?? ''}) | ${mode === 'api' ? 'Org scopes active via Human Gate' : 'Terms-safe Guided checklist mode'}` : 'Add company.json in LINKEN_HOME or enter an org URN below.';
    if (pList) { clearNode(pList); for (const p of page?.pillars ?? []) pList.appendChild(el('span', { className: 'pill', textContent: p })); if (!(page?.pillars?.length)) pList.appendChild(el('span', { className: 'muted', textContent: 'Using mission.json defaults for pillar scoring.' })); }
    updateCoDraftMeter();
  };
  const renderAnalyticsCard = (snap?: CompanyAnalyticsLatest | null) => {
    const [grid, badge] = [byId('coAnalyticsKpis'), byId('coAnalyticsBadge')];
    const s = snap ?? lastAnalytics[curPage()?.slug ?? 'default']?.latest ?? lastAnalytics.default?.latest ?? null;
    if (badge) { badge.textContent = s?.source ? `${s.source.toUpperCase()} ${s.recorded_at?.slice(0, 10) ?? ''}` : 'No snapshot yet'; badge.className = badgeClass(s ? 'ok' : 'warn'); }
    if (!grid) return;
    clearNode(grid);
    const kpi = (k: string, v: number | undefined) => el('div', { className: 'stat' }, el('div', { className: 'stat-k', textContent: k }), el('div', { className: 'stat-v', textContent: v !== undefined ? Number(v).toLocaleString() : '-' }));
    const eng = s?.engagement_rate ?? (s?.impressions ? Number((((Number(s.clicks ?? 0) + Number(s.reactions ?? 0) + Number(s.comments ?? 0) + Number(s.shares ?? 0)) / s.impressions) * 100).toFixed(1)) : 0);
    grid.append(kpi('Followers', s?.followers), kpi('Impressions', s?.impressions), kpi('Clicks', s?.clicks), el('div', { className: 'stat kpi-ring-card' }, buildMiniRing(eng, 'Engagement Rate'), el('div', {}, el('div', { className: 'stat-k', textContent: 'Eng. Rate' }), el('div', { className: 'muted', textContent: `R:${s?.reactions ?? 0} C:${s?.comments ?? 0} S:${s?.shares ?? 0}` }))));
  };
  const loadComments = async (extra: Record<string, unknown> = {}): Promise<boolean> => {
    const list = byId('coCommentsList');
    if (!list) return false;
    try {
      const isLocalMut = Boolean(extra.add || extra.mark_id);
      const res = await postJson<{ company?: { slug?: string } | null; remaining?: number; items?: Array<{ id: string; author_name?: string | null; text: string }>; checklist?: string[]; warnings?: Array<{ message: string }>; dry_run?: boolean }>('/api/company/comments', { company: curPage()?.slug || undefined, limit: 8, ...(isLocalMut ? { mode: 'guided' } : {}), ...extra });
      if (res.dry_run) { setStatus('coCommentsStatus', 'Dry-run verified API comments request (queue unchanged).', 'warn'); return false; }
      commentsLoaded = true;
      const rowCompany = res.company?.slug ?? (typeof extra.company === 'string' ? extra.company : curPage()?.slug);
      setStatus('coCommentsRemaining', `${res.remaining ?? 0} waiting`, (res.remaining ?? 0) > 0 ? 'warn' : 'ok');
      setStatus('coCommentsStatus', res.warnings?.[0]?.message ?? 'Company comments synced.', res.warnings?.length ? 'warn' : 'ok');
      clearNode(list);
      const items = res.items ?? [];
      if (!items.length) { list.appendChild(el('div', { className: 'muted', textContent: res.checklist?.[0] ?? 'Company comments queue is clear.' })); return true; }
      for (const item of items) {
        const ent = classifyEntity(item.text);
        const mk = (lbl: string, act: 'done' | 'skip' | 'hide', cls = 'btn-secondary') => el('button', { className: cls, type: 'button', textContent: lbl, onClick: async () => { if (await loadComments({ company: rowCompany, mark_id: item.id, mark_action: act })) { deps.audio.playChime(act === 'done' ? 'chest' : 'chime'); if (act === 'done') deps.showXpToast('+15 XP Page Reply!'); } } });
        list.appendChild(el('div', { className: 'stat' }, el('div', { className: 'panel-head' }, el('strong', { textContent: item.author_name || 'Reader' }), el('span', { className: badgeClass(ent.level), textContent: ent.label })), el('div', { className: 'muted', textContent: item.text }), el('div', { className: 'btn-row' }, el('button', { className: 'btn-secondary', type: 'button', textContent: 'Score', onClick: () => void safeAct('coCommentsStatus', async () => { const a = await postJson<{ rebuttalStrategy?: { recommendedMove?: string } }>('/api/analyze-comment', { comment: item.text }); setStatus('coCommentsStatus', `Move: ${a.rebuttalStrategy?.recommendedMove ?? 'calm_clarify'}`, 'ok'); }) }), mk('Done', 'done', 'btn-primary'), mk('Skip', 'skip'), mk('Hide', 'hide', 'btn-danger'))));
      }
      return true;
    } catch (e) { showUiError('coCommentsStatus', e); return false; }
  };
  const markGroupCandidate = async (action: string) => {
    const g = curGroup();
    if (!g || groupBusy) return;
    groupBusy = true; renderVerdictActions();
    try {
      await postJson('/api/groups/mark', { group: g.slug, mode: groupMode, url: valOf('grpCandUrl') || undefined, action, note: valOf('grpCandHeadline').slice(0, 120) || undefined });
      triageLog.unshift({ name: valOf('grpCandName') || valOf('grpCandHeadline').slice(0, 28) || 'Member', mode: groupMode, verdict: lastCheck?.verdict ?? action.toUpperCase(), action });
      const hist = byId('grpHistoryList');
      if (hist) { clearNode(hist); for (const t of triageLog.slice(0, 6)) hist.appendChild(el('div', { className: 'panel-head' }, el('span', { textContent: `${t.name} (${t.mode})` }), el('span', { className: badgeClass(t.action === 'declined' || t.action === 'removed' ? 'danger' : 'ok'), textContent: `${t.verdict} -> ${t.action}` }))); }
      deps.audio.playChime(action === 'approved' || action === 'kept' ? 'chest' : action === 'declined' || action === 'removed' ? 'hit' : 'chime');
      deps.showXpToast('+15 XP Citadel!');
      await deps.refreshAll();
    } catch (e) { showUiError('grpStatus', e); } finally { groupBusy = false; renderVerdictActions(); }
  };
  const renderVerdictActions = () => {
    const row = byId('grpActionsRow');
    if (!row) return;
    clearNode(row);
    const [ep, btns] = [effectivePace(), (groupMode === 'request' ? [['Approve Elf', 'approved', 'btn-primary'], ['Decline Troll', 'declined', 'btn-danger'], ['Skip', 'skipped', 'btn-secondary']] : [['Keep Elf', 'kept', 'btn-primary'], ['Remove Troll', 'removed', 'btn-danger'], ['Skip', 'skipped', 'btn-secondary']]) as Array<[string, string, string]>];
    for (const [label, action, cls] of btns) row.appendChild(el('button', { className: cls, type: 'button', textContent: label, disabled: !canRunGroupAction(action, ep, groupBusy), onClick: () => void markGroupCandidate(action) }));
  };
  const renderGroupHeader = () => {
    const [g, ep, gap, pills] = [curGroup(), effectivePace(), byId('grpGapHint'), byId('grpRulesPills')];
    if (ep) { setStatus('grpPaceBadge', ep.halted ? 'HALTED - Writes Locked' : `Today: ${ep.today.done}/${ep.today.cap}`, ep.halted || ep.today.done >= ep.today.cap ? 'danger' : 'ok'); setStatus('grpSittingBadge', `Sitting: ${ep.sitting.done}/${ep.sitting.cap}`, ep.sitting.done >= ep.sitting.cap ? 'warn' : 'ok'); if (gap) gap.textContent = `Safe gap: ${ep.gap_seconds[0]}-${ep.gap_seconds[1]}s | Mutual trust >= ${g?.min_mutuals_trust ?? 5}`; }
    if (pills && g) {
      clearNode(pills);
      const tags = [...(g.places ?? []), ...(g.mission ?? []), ...(g.community ?? [])].slice(0, 10);
      for (const t of tags) pills.appendChild(el('span', { className: 'pill', textContent: t }));
      if (!tags.length) pills.appendChild(el('span', { className: 'muted', textContent: 'Using default rater.json place and mission rules.' }));
      const link = safeHttps(g.url); if (link) pills.appendChild(el('a', { className: 'btn-secondary', href: link, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open Group' }));
    }
    renderVerdictActions();
  };
  const renderWeeklyThread = () => {
    const [spec, g, goal, pBox, prev, chk, focusEl] = [WEEKLY_THREADS[activeDay], curGroup(), byId('grpThreadGoal'), byId('grpThreadPillars'), byId('grpThreadPreview') as HTMLTextAreaElement | null, byId('grpThreadChecklist'), byId('grpThreadFocus') as HTMLInputElement | null];
    const { draft: d, built, text } = drafts.render(curSlug(), g?.name, activeDay);
    for (const btn of document.querySelectorAll('[data-thread-day]')) { const m = btn.getAttribute('data-thread-day') === activeDay; btn.classList.toggle('active', m); btn.setAttribute('aria-pressed', m ? 'true' : 'false'); }
    if (goal) goal.textContent = spec.goal;
    if (focusEl && focusEl.value !== d.focus) focusEl.value = d.focus;
    if (pBox) { clearNode(pBox); for (const p of [...new Set([...(g?.community ?? []), ...(g?.mission ?? []), ...DEFAULT_PILLAR_POOL])].slice(0, 7)) { const on = d.pillars.has(p); pBox.appendChild(el('button', { className: on ? 'pillar-chip active' : 'pillar-chip', type: 'button', 'aria-pressed': on ? 'true' : 'false', textContent: p, onClick: () => { if (d.pillars.has(p)) d.pillars.delete(p); else d.pillars.add(p); renderWeeklyThread(); } })); } }
    if (prev) prev.value = text;
    if (chk) { clearNode(chk); for (const item of built.checklist) chk.appendChild(el('label', { className: 'check-item' }, el('input', { type: 'checkbox' }), el('span', { textContent: item }))); }
  };
  const setGroupMode = (mode: 'request' | 'member') => { groupMode = mode; for (const [id, m] of [['grpModeReqBtn', 'request'], ['grpModeMemBtn', 'member']] as const) { byId(id)?.classList.toggle('active', mode === m); byId(id)?.setAttribute('aria-pressed', mode === m ? 'true' : 'false'); } renderVerdictActions(); };
  const activateAdventure = (next: AdventureId, moveFocus = false) => {
    const plan = computeAdventureSwitch(activeAdv, next, document.querySelector('[data-tab-target].active')?.getAttribute('data-tab-target') ?? null, savedAdv1Tab);
    [activeAdv, savedAdv1Tab] = [plan.active, plan.savedAdv1Tab];
    for (const id of ADV_IDS) {
      const [btn, panel, on] = [document.querySelector(`[data-adv="${id}"]`) as HTMLElement | null, document.querySelector(`[data-adv-panel="${id}"]`), id === next];
      if (btn) { btn.classList.toggle('active', on); btn.setAttribute('aria-selected', on ? 'true' : 'false'); btn.setAttribute('tabindex', on ? '0' : '-1'); if (on && moveFocus) btn.focus(); }
      if (panel) panel.classList.toggle('hidden', !on);
    }
    deps.tabs?.activate(plan.subTabToActivate);
    if (next === 'adv2' && !commentsLoaded && (curPage()?.mode ?? globalMode) === 'guided') void loadComments();
  };
  const render = async (opts: { halted?: boolean } = {}) => {
    if (opts.halted !== undefined) halted = opts.halted;
    const [coR, grpR, anaR] = await Promise.allSettled([getJson<{ mode?: 'guided' | 'api'; pages?: CompanyPageView[] }>('/api/company'), getJson<{ groups?: GroupRuleView[]; pace?: GroupPaceView }>('/api/groups'), getJson<{ companyAnalytics?: Record<string, { latest?: CompanyAnalyticsLatest }> }>('/api/analytics')]);
    if (coR.status === 'fulfilled') { [globalMode, pages] = [coR.value.mode === 'api' ? 'api' : 'guided', coR.value.pages ?? []]; fillSelect('coPageSelect', pages.map((p) => [p.slug, `${p.name} (${p.mode})`]), 'Default (mission profile)'); renderCompanyHeader(); }
    if (anaR.status === 'fulfilled') { lastAnalytics = anaR.value.companyAnalytics ?? {}; renderAnalyticsCard(); }
    if (grpR.status === 'fulfilled') { [groups, pace] = [grpR.value.groups ?? [], grpR.value.pace ?? null]; if (pace) halted = halted || pace.halted; fillSelect('grpSelect', groups.map((g) => [g.slug, g.name])); renderGroupHeader(); renderWeeklyThread(); }
  };
  const bind = () => {
    const on = (id: string, ev: string, fn: () => unknown) => byId(id)?.addEventListener(ev, () => void fn());
    for (const btn of document.querySelectorAll('[data-adv]')) btn.addEventListener('click', () => { const id = btn.getAttribute('data-adv') as AdventureId; if (ADV_IDS.includes(id)) { deps.audio.playChime('chime'); activateAdventure(id); } });
    byId('adventureHub')?.addEventListener('keydown', (e) => { const nxt = nextAdventureByKey(activeAdv, (e as KeyboardEvent).key); if (nxt) { e.preventDefault(); activateAdventure(nxt, true); } });
    on('coPageSelect', 'change', () => { commentsLoaded = false; clearNode(byId('coCommentsList')); setStatus('coCommentsRemaining', '0 waiting', 'ok'); setStatus('coCommentsStatus', (curPage()?.mode ?? globalMode) === 'guided' ? 'Loading guided comments...' : 'API-ready page selected. Click Refresh to fetch comments.', 'ok'); renderCompanyHeader(); renderAnalyticsCard(); if ((curPage()?.mode ?? globalMode) === 'guided') void loadComments(); });
    on('coRefreshBtn', 'click', () => render());
    for (const id of ['coPostText', 'coGoal']) on(id, 'input', updateCoDraftMeter);
    on('coPublishGateCheck', 'change', updateCoDraftMeter);
    on('coAnalyzeBtn', 'click', () => safeAct('coAnalyzeTips', async () => {
      const res = await postJson<{ score: number; verdict: string; pillarAlignment: { score: number | null }; hookClarity: { dwellScore: number }; breakdown: { humanVoice: number }; suggestions: string[] }>('/api/company/analyze', { company: curPage()?.slug || undefined, text: valOf('coPostText'), goal: valOf('coGoal') || undefined, hasMedia: (byId('coHasMedia') as HTMLInputElement | null)?.checked });
      setStatus('coVerdict', `${res.verdict} (${res.score})`, res.verdict === 'ready' ? 'ok' : res.verdict === 'tighten' ? 'warn' : 'danger');
      const [bars, tips] = [byId('coAnalyzeBars'), byId('coAnalyzeTips')];
      if (bars) { clearNode(bars); if (res.pillarAlignment.score !== null) bars.appendChild(renderScoreRow('Pillar Fit', res.pillarAlignment.score)); bars.append(renderScoreRow('Hook & Dwell', res.hookClarity.dwellScore), renderScoreRow('Human Voice', res.breakdown.humanVoice)); }
      if (tips) tips.textContent = res.suggestions.join(' | ') || 'Clean voice and pillar fit. Ready for the Human Publish Gate.';
      if (res.verdict === 'ready') { deps.audio.playChime('chest'); deps.showXpToast('+15 XP Page Forge!'); }
    }));
    on('coPublishBtn', 'click', async () => {
      const gate = byId('coPublishGateCheck') as HTMLInputElement | null;
      if (!canPublishCompany({ gateChecked: Boolean(gate?.checked), text: valOf('coPostText'), publishing: coPublishing, halted })) return;
      coPublishing = true; updateCoDraftMeter(); clearNode(byId('coPublishChecklist'));
      try {
        const out = formatCompanyPublishOutcome(await postJson('/api/company/publish', { ...coTarget(), text: valOf('coPostText'), media: valOf('coMediaPath').trim() || undefined, title: valOf('coMediaTitle').trim() || undefined }));
        const [st, box] = [byId('coPublishStatus'), byId('coPublishChecklist')];
        if (st) { clearNode(st); st.className = badgeClass(out.tone); st.appendChild(document.createTextNode(out.text)); if (out.url) st.appendChild(el('a', { href: out.url, target: '_blank', rel: 'noopener noreferrer', textContent: ' Open Page' })); }
        if (box && out.checklist.length) { box.appendChild(el('ul', { className: 'checklist-ul' }, ...out.checklist.map((c) => el('li', { textContent: c })))); if (out.copyText) { const cBtn = el('button', { className: 'btn-secondary', type: 'button', textContent: 'Copy Text', onClick: () => void copyWithFeedback(cBtn, out.copyText!, 'Copy Text') }); box.appendChild(cBtn); } }
        if (gate) gate.checked = false; deps.audio.playChime('chest'); void deps.refreshAll();
      } catch (e) { setStatus('coPublishStatus', e instanceof Error ? e.message : 'Request failed.', 'danger'); } finally { coPublishing = false; updateCoDraftMeter(); }
    });
    on('coCommentsRefreshBtn', 'click', () => loadComments());
    on('coCommentAddBtn', 'click', () => safeAct('coCommentsStatus', async () => { const text = valOf('coCommentAddText').trim(); if (!text) throw new Error('Enter comment text to add.'); if (await loadComments({ add: [{ author_name: valOf('coCommentAuthor').trim() || undefined, text }] })) { const i = byId('coCommentAddText') as HTMLInputElement | null; if (i) i.value = ''; } }));
    on('coAnalyticsSyncBtn', 'click', async () => { const btn = byId('coAnalyticsSyncBtn') as HTMLButtonElement | null; if (btn) btn.disabled = true; await safeAct('coAnalyticsStatus', async () => { const res = await postJson<{ latest?: CompanyAnalyticsLatest; snapshot?: CompanyAnalyticsLatest; checklist?: string[] }>('/api/analytics/sync', { ...coTarget(), mode: curPage()?.mode ?? globalMode }); renderAnalyticsCard(res.snapshot ?? res.latest); const st = byId('coAnalyticsStatus'); if (st) { st.className = 'muted'; st.textContent = res.checklist?.join(' | ') ?? 'Company analytics synced.'; } deps.audio.playChime('chime'); }); if (btn) btn.disabled = false; });
    on('coSnapSaveBtn', 'click', () => safeAct('coAnalyticsStatus', async () => {
      const snapshot: Record<string, unknown> = {};
      for (const [id, k, lbl] of SNAP_FIELDS) if (valOf(id).trim()) snapshot[k] = parseCountInput(valOf(id), lbl);
      if (valOf('coSnapNote').trim()) snapshot.note = valOf('coSnapNote').trim().slice(0, 400);
      if (!Object.keys(snapshot).length) throw new Error('Enter at least one metric or note.');
      renderAnalyticsCard((await postJson<{ snapshot?: CompanyAnalyticsLatest }>('/api/analytics/sync', { ...coTarget(), snapshot })).snapshot); setStatus('coAnalyticsStatus', 'Snapshot saved to SQLite.', 'ok'); deps.audio.playChime('chest');
    }));
    on('grpSelect', 'change', () => { renderGroupHeader(); renderWeeklyThread(); });
    on('grpModeReqBtn', 'click', () => setGroupMode('request'));
    on('grpModeMemBtn', 'click', () => setGroupMode('member'));
    const drills = byId('grpDrillsBar');
    if (drills) { clearNode(drills); for (const d of GROUP_DRILLS) drills.appendChild(el('button', { className: 'btn-secondary', type: 'button', textContent: d.label, onClick: () => { setGroupMode(d.mode); lastCheck = null; const vc = byId('grpVerdictCard'); if (vc) { clearNode(vc); vc.appendChild(el('div', { className: 'muted', textContent: 'Sample loaded. Click Check Card.' })); } ['grpCandName', 'grpCandHeadline', 'grpCandCompany', 'grpCandLocation', 'grpCandMutuals', 'grpCandNote', 'grpCandUrl'].forEach((id, i) => { const n = byId(id) as HTMLInputElement | null; if (n) n.value = d.vals[i]; }); } })); }
    on('grpCheckBtn', 'click', () => safeAct('grpStatus', async () => {
      const mut = valOf('grpCandMutuals').trim();
      const res = await postJson<GroupCheckResult>('/api/groups/check', { group: curGroup()?.slug, mode: groupMode, name: valOf('grpCandName') || undefined, headline: valOf('grpCandHeadline'), company: valOf('grpCandCompany') || undefined, location: valOf('grpCandLocation') || undefined, note: valOf('grpCandNote') || undefined, url: valOf('grpCandUrl') || undefined, mutuals: mut ? parseCountInput(mut, 'Mutuals') : undefined });
      lastCheck = res; const gst = byId('grpStatus'); if (gst) gst.textContent = '';
      const [card, b, hits] = [byId('grpVerdictCard'), badgeForGroupVerdict(res.verdict), [...res.community_hits, ...res.place_hits, ...res.mission_hits, ...res.sales_hits, ...res.spam_hits]];
      if (card) { clearNode(card); card.append(el('div', { className: 'panel-head' }, el('span', { className: badgeClass(b.level), textContent: b.label }), el('span', { className: 'pill', textContent: res.pace_ok ? `Cap OK (${res.remaining_today} left)` : 'Cap Reached' })), el('div', { className: 'muted', textContent: res.reason })); if (hits.length) card.appendChild(el('div', { className: 'btn-row' }, ...hits.map((h) => el('span', { className: 'pill', textContent: h })))); }
      renderVerdictActions(); deps.audio.playChime(b.level === 'ok' ? 'chime' : b.level === 'danger' ? 'hit' : 'warn');
    }));
    on('grpHaltBtn', 'click', () => safeAct('grpStatus', async () => { await postJson('/api/groups/mark', { group: curGroup()?.slug || 'default', mode: groupMode, action: 'warning', note: 'Manual Group Halt Guard activated in HUD' }); deps.audio.playChime('warn'); deps.showXpToast('HALT ACTIVE'); await deps.refreshAll(); }));
    for (const btn of document.querySelectorAll('[data-thread-day]')) btn.addEventListener('click', () => { const d = btn.getAttribute('data-thread-day') as ThreadDay; if (d in WEEKLY_THREADS) { activeDay = d; renderWeeklyThread(); } });
    on('grpThreadPreview', 'input', () => { drafts.get(curSlug(), activeDay).text = valOf('grpThreadPreview'); });
    on('grpThreadFocus', 'input', () => { drafts.get(curSlug(), activeDay).focus = valOf('grpThreadFocus'); renderWeeklyThread(); });
    on('grpCopyThreadBtn', 'click', () => { const b = byId('grpCopyThreadBtn') as HTMLButtonElement | null; if (b) void copyWithFeedback(b, valOf('grpThreadPreview'), 'Copy Thread'); });
    on('grpResetThreadBtn', 'click', () => { drafts.reset(curSlug(), activeDay); renderWeeklyThread(); });
    renderWeeklyThread();
  };
  return { bind, render };
}
