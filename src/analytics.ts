// SPDX-License-Identifier: Apache-2.0
// analytics_sync: LinkedIn Community Management API creator analytics sync via openSession/transport.
import { LinkError, type Config, type Spec, type Transport } from './core.ts';
import { safeGameEvent } from './game.ts';
import { API, apiHeaders, openSession, whoAmI, type Reply, type Session } from './session.ts';
import { readDoc, writeDoc } from './state.ts';
import { appendOutcomeLedger } from './ui-rpg.ts';

export const POST_METRICS = [
  'IMPRESSION', 'MEMBERS_REACHED', 'REACTION', 'COMMENT', 'RESHARE',
  'POST_SAVE', 'POST_SEND', 'LINK_CLICKS', 'PREMIUM_CTA_CLICKS',
  'FOLLOWER_GAINED_FROM_CONTENT', 'PROFILE_VIEW_FROM_CONTENT',
] as const;

export type PostMetric = typeof POST_METRICS[number];

export const DAILY_UNSUPPORTED = new Set<PostMetric>([
  'MEMBERS_REACHED', 'LINK_CLICKS', 'FOLLOWER_GAINED_FROM_CONTENT', 'PROFILE_VIEW_FROM_CONTENT',
]);

const DEFAULT_METRICS = {
  post: { TOTAL: ['IMPRESSION', 'MEMBERS_REACHED', 'REACTION', 'COMMENT', 'RESHARE'], DAILY: ['IMPRESSION', 'REACTION', 'COMMENT', 'RESHARE'] },
  member: { TOTAL: ['IMPRESSION', 'MEMBERS_REACHED'], DAILY: ['IMPRESSION'] },
} as const;

export interface AnalyticsSyncInput {
  post?: string;
  metrics?: PostMetric[];
  aggregation?: 'TOTAL' | 'DAILY';
  start?: string;
  end?: string;
  includeFollowers?: boolean;
  includeConnections?: boolean;
  recordOutcome?: boolean;
  title?: string;
  pillar?: string;
}

interface AnalyticsWarning { endpoint: string; metric?: PostMetric; status: number; message: string }
const POST_URN_RE = /urn:li:(share|ugcPost):(\d+)/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PAGE_SIZE = 100;
const MAX_PAGES = 10;

function parseDate(raw: string, label: string) {
  const m = DATE_RE.exec(raw.trim());
  if (!m) throw new LinkError(`${label} must use YYYY-MM-DD format.`);
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(year, month - 1, day);
  const d = new Date(ms);
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    throw new LinkError(`${label} is not a valid calendar date: ${raw}.`);
  }
  return { year, month, day, ms };
}

function buildDateRange(start?: string, end?: string): string | undefined {
  if (start === undefined && end === undefined) return undefined;
  if (!start || !end) throw new LinkError('Both start and end dates (YYYY-MM-DD) are required for a date range.');
  const [s, e] = [parseDate(start, 'start'), parseDate(end, 'end')];
  if (s.ms >= e.ms) throw new LinkError('start date must be earlier than end date.');
  return `(start:(year:${s.year},month:${s.month},day:${s.day}),end:(year:${e.year},month:${e.month},day:${e.day}))`;
}

function parsePostEntity(post: string): { urn: string; param: string } {
  let decoded = post;
  try { decoded = decodeURIComponent(post); } catch { /* keep raw if malformed */ }
  const m = POST_URN_RE.exec(decoded);
  if (!m) throw new LinkError('post must be a canonical urn:li:share: or urn:li:ugcPost: URN (or URL containing one, as returned by post_publish); urn:li:activity: feed links are not supported by memberCreatorPostAnalytics.');
  return { urn: m[0], param: `(${m[1] === 'share' ? 'share' : 'ugc'}:${encodeURIComponent(m[0])})` };
}

function formatYmd(part: { year?: unknown; month?: unknown; day?: unknown } | undefined): string | null {
  if (!part || typeof part.year !== 'number' || typeof part.month !== 'number' || typeof part.day !== 'number') return null;
  return `${String(part.year).padStart(4, '0')}-${String(part.month).padStart(2, '0')}-${String(part.day).padStart(2, '0')}`;
}

function elementsOf(json: unknown): Record<string, unknown>[] {
  const raw = (json as { elements?: unknown[] } | null)?.elements;
  return Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
}

function parseDaily(elements: Record<string, unknown>[], valueKey: 'count' | 'memberFollowersCount') {
  return elements
    .map((el) => ({ date: formatYmd((el?.dateRange as { start?: Record<string, unknown> } | undefined)?.start), count: Number(el?.[valueKey]) || 0 }))
    .filter((d): d is { date: string; count: number } => d.date !== null)
    .sort((a, b) => a.date.localeCompare(b.date));
}

async function tryGet(session: Session, endpoint: string, spec: Spec, warnings: AnalyticsWarning[], metric?: PostMetric): Promise<Reply | null> {
  try {
    return await session.send(spec);
  } catch (error) {
    if (error instanceof LinkError && error.status === 403) {
      warnings.push({ endpoint, ...(metric ? { metric } : {}), status: 403, message: error.message });
      return null;
    }
    throw error;
  }
}

async function fetchPaged(session: Session, endpoint: string, baseUrl: string, warnings: AnalyticsWarning[], metric?: PostMetric) {
  const elements: Record<string, unknown>[] = [];
  for (let start = 0, page = 0; page < MAX_PAGES; page++) {
    const url = page === 0 && session.planned !== null ? baseUrl : `${baseUrl}&start=${start}&count=${PAGE_SIZE}`;
    const reply = await tryGet(session, endpoint, { method: 'GET', url, headers: apiHeaders(false) }, warnings, metric);
    if (!reply || session.planned) return null;
    const els = elementsOf(reply.json);
    elements.push(...els);
    const paging = (reply.json as { paging?: { links?: { rel?: string }[]; total?: unknown } } | null)?.paging;
    const hasNext = Array.isArray(paging?.links) && paging.links.some((l) => l?.rel === 'next');
    start += els.length;
    const moreByTotal = typeof paging?.total === 'number' && start < paging.total;
    if (els.length === 0 || (!hasNext && !moreByTotal && els.length < PAGE_SIZE)) return { elements, truncated: false };
  }
  warnings.push({ endpoint, ...(metric ? { metric } : {}), status: 206, message: `Pagination stopped at ${MAX_PAGES} pages; series may be incomplete.` });
  return { elements, truncated: true };
}

/** Syncs LinkedIn Community Management API creator analytics (post stats, followers, 1st-degree count). */
export async function analyticsSync(input: AnalyticsSyncInput, config: Config, transport: Transport, now = new Date()): Promise<Record<string, unknown>> {
  const aggregation = input.aggregation ?? 'TOTAL';
  const postTarget = input.post ? parsePostEntity(input.post) : null;
  const dateRange = buildDateRange(input.start, input.end);
  if (postTarget && input.recordOutcome === true && dateRange) {
    throw new LinkError('recordOutcome: true requires lifetime single-post metrics without start/end dates.');
  }
  const metrics = [...new Set(input.metrics ?? DEFAULT_METRICS[postTarget ? 'post' : 'member'][aggregation])] as PostMetric[];
  if (aggregation === 'DAILY') {
    const bad = metrics.filter((m) => DAILY_UNSUPPORTED.has(m));
    if (bad.length) throw new LinkError(`DAILY aggregation is not supported by LinkedIn for: ${bad.join(', ')}.`);
  }

  const session = openSession(config, transport);
  const warnings: AnalyticsWarning[] = [];
  const metricsOut: Record<string, { total: number; daily?: { date: string; count: number }[]; truncated?: boolean }> = {};
  const rangeParam = dateRange ? `&dateRange=${dateRange}` : '';

  for (const metric of metrics) {
    const query = postTarget ? `q=entity&entity=${postTarget.param}` : 'q=me';
    const baseUrl = `${API}/rest/memberCreatorPostAnalytics?${query}&queryType=${metric}&aggregation=${aggregation}${rangeParam}`;
    const res = aggregation === 'DAILY'
      ? await fetchPaged(session, '/rest/memberCreatorPostAnalytics', baseUrl, warnings, metric)
      : await tryGet(session, '/rest/memberCreatorPostAnalytics', { method: 'GET', url: baseUrl, headers: apiHeaders(false) }, warnings, metric)
          .then((r) => (r && !session.planned ? { elements: elementsOf(r.json), truncated: false } : null));
    if (res) {
      const total = res.elements.reduce((s, el) => s + (Number(el?.count) || 0), 0);
      metricsOut[metric] = aggregation === 'DAILY'
        ? { total, daily: parseDaily(res.elements, 'count'), ...(res.truncated ? { truncated: true } : {}) }
        : { total };
    }
  }

  let followers: Record<string, unknown> | undefined;
  if (input.includeFollowers !== false) {
    if (dateRange) {
      const fRes = await fetchPaged(session, '/rest/memberFollowersCount', `${API}/rest/memberFollowersCount?q=dateRange&dateRange=${dateRange}`, warnings);
      if (fRes) {
        const daily = parseDaily(fRes.elements, 'memberFollowersCount');
        followers = { total: daily.reduce((s, d) => s + d.count, 0), daily, ...(fRes.truncated ? { truncated: true } : {}) };
      }
    } else {
      const fReply = await tryGet(session, '/rest/memberFollowersCount', { method: 'GET', url: `${API}/rest/memberFollowersCount?q=me`, headers: apiHeaders(false) }, warnings);
      if (fReply && !session.planned) followers = { lifetime: Number(elementsOf(fReply.json)[0]?.memberFollowersCount) || 0 };
    }
  }

  let connections: { firstDegreeSize: number } | undefined;
  if (input.includeConnections ?? !postTarget) {
    try {
      const { author } = await whoAmI(session);
      const cReply = await tryGet(session, '/rest/connections', { method: 'GET', url: `${API}/rest/connections/${encodeURIComponent(author)}`, headers: apiHeaders(false) }, warnings);
      if (cReply && !session.planned) {
        const body = cReply.json as { firstDegreeSize?: unknown; paging?: { total?: unknown } } | null;
        connections = { firstDegreeSize: Number(body?.firstDegreeSize ?? body?.paging?.total) || 0 };
      }
    } catch (error) {
      if (error instanceof LinkError && error.status === 403) warnings.push({ endpoint: '/rest/me', status: 403, message: error.message });
      else throw error;
    }
  }

  if (session.planned) return { dry_run: true, requests: session.planned };

  if (followers !== undefined || connections !== undefined) {
    const prev = readDoc<Record<string, unknown>>(config, 'analytics-snapshot', () => ({}));
    writeDoc(config, 'analytics-snapshot', { ...prev, syncedAt: now.toISOString(), ...(followers !== undefined ? { followers } : {}), ...(connections !== undefined ? { connections } : {}) });
  }

  let outcomeResult: Record<string, unknown> = {};
  if (postTarget && !dateRange && input.recordOutcome !== false) {
    const synced = readDoc<Record<string, string>>(config, 'analytics-outcomes', () => ({}));
    const hasAll = ['IMPRESSION', 'COMMENT', 'REACTION'].every((k) => k in metricsOut);
    if (synced[postTarget.urn] || !hasAll) {
      outcomeResult = { outcomeRecorded: false };
    } else {
      const ledger = appendOutcomeLedger(config, {
        title: input.title ?? postTarget.urn,
        pillar: input.pillar,
        impressions: metricsOut.IMPRESSION.total,
        comments: metricsOut.COMMENT.total,
        reactions: metricsOut.REACTION.total,
      });
      const outcome = ledger.entries[0];
      writeDoc(config, 'analytics-outcomes', { ...synced, [postTarget.urn]: now.toISOString() });
      safeGameEvent(config, { kind: 'outcome_logged', title: outcome.title, rareDrop: outcome.rareDrop, urn: postTarget.urn }, now);
      outcomeResult = { outcomeRecorded: true, outcome, summary: ledger.summary };
    }
  }

  return {
    scope: postTarget ? 'post' : 'member',
    ...(postTarget ? { post: postTarget.urn } : {}),
    aggregation,
    metrics: metricsOut,
    ...(followers !== undefined ? { followers } : {}),
    ...(connections !== undefined ? { connections } : {}),
    ...(warnings.length ? { warnings } : {}),
    ...outcomeResult,
  };
}
