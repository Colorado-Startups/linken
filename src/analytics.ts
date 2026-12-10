// SPDX-License-Identifier: Apache-2.0
// analytics_sync: read-only LinkedIn Community Management API creator analytics sync (post metrics, follower counts,
// 1st-degree connection size) routed through openSession/transport, updating the local Outcome Ledger and snapshot.
import { LinkError, type Config, type Spec, type Transport } from './core.ts';
import { safeGameEvent } from './game.ts';
import { API, apiHeaders, openSession, whoAmI, type Reply, type Session } from './session.ts';
import { writeDoc } from './state.ts';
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

interface AnalyticsWarning {
  endpoint: string;
  metric?: PostMetric;
  status: number;
  message: string;
}

const POST_URN_RE = /urn:li:(share|ugcPost):(\d+)/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDate(raw: string, label: string): { year: number; month: number; day: number; ms: number } {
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
  const s = parseDate(start, 'start');
  const e = parseDate(end, 'end');
  if (s.ms >= e.ms) throw new LinkError('start date must be earlier than end date.');
  return `(start:(year:${s.year},month:${s.month},day:${s.day}),end:(year:${e.year},month:${e.month},day:${e.day}))`;
}

function parsePostEntity(post: string): { urn: string; param: string } {
  let decoded = post;
  try {
    decoded = decodeURIComponent(post);
  } catch {
    // Use raw string if percent-encoding is malformed.
  }
  const m = POST_URN_RE.exec(decoded);
  if (!m) {
    throw new LinkError('post must contain a urn:li:share: or urn:li:ugcPost: URN for memberCreatorPostAnalytics.');
  }
  const urn = m[0];
  const key = m[1] === 'share' ? 'share' : 'ugc';
  return { urn, param: `(${key}:${encodeURIComponent(urn)})` };
}

function formatYmd(part: { year?: unknown; month?: unknown; day?: unknown } | undefined): string | null {
  if (!part || typeof part.year !== 'number' || typeof part.month !== 'number' || typeof part.day !== 'number') return null;
  return `${String(part.year).padStart(4, '0')}-${String(part.month).padStart(2, '0')}-${String(part.day).padStart(2, '0')}`;
}

function parseDaily(elements: Record<string, unknown>[], valueKey: 'count' | 'memberFollowersCount') {
  return elements
    .map((el) => ({ date: formatYmd((el?.dateRange as { start?: Record<string, unknown> } | undefined)?.start), count: Number(el?.[valueKey]) || 0 }))
    .filter((d): d is { date: string; count: number } => d.date !== null)
    .sort((a, b) => a.date.localeCompare(b.date));
}

function elementsOf(json: unknown): Record<string, unknown>[] {
  const raw = (json as { elements?: unknown[] } | null)?.elements;
  return Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
}

function parsePostReply(json: unknown, aggregation: 'TOTAL' | 'DAILY') {
  const elements = elementsOf(json);
  const total = elements.reduce((sum, el) => sum + (Number(el?.count) || 0), 0);
  return aggregation === 'DAILY' ? { total, daily: parseDaily(elements, 'count') } : { total };
}

function parseFollowersReply(json: unknown, hasRange: boolean) {
  const elements = elementsOf(json);
  if (!hasRange) return { lifetime: Number(elements[0]?.memberFollowersCount) || 0 };
  const daily = parseDaily(elements, 'memberFollowersCount');
  return { total: daily.reduce((sum, d) => sum + d.count, 0), daily };
}

async function tryGet(
  session: Session,
  endpoint: string,
  spec: Spec,
  warnings: AnalyticsWarning[],
  metric?: PostMetric,
): Promise<Reply | null> {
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

async function fetchConnections(session: Session, warnings: AnalyticsWarning[]) {
  const { author } = await whoAmI(session);
  const reply = await tryGet(session, '/rest/connections', {
    method: 'GET',
    url: `${API}/rest/connections/${encodeURIComponent(author)}`,
    headers: apiHeaders(false),
  }, warnings);
  if (!reply || session.planned) return undefined;
  const body = reply.json as { firstDegreeSize?: unknown; paging?: { total?: unknown } } | null;
  return { firstDegreeSize: Number(body?.firstDegreeSize ?? body?.paging?.total) || 0 };
}

/** Syncs LinkedIn Community Management API creator analytics (post stats, followers, 1st-degree count). */
export async function analyticsSync(
  input: AnalyticsSyncInput,
  config: Config,
  transport: Transport,
  now: Date = new Date(),
): Promise<Record<string, unknown>> {
  const aggregation = input.aggregation ?? 'TOTAL';
  const postTarget = input.post ? parsePostEntity(input.post) : null;
  const dateRange = buildDateRange(input.start, input.end);
  const rawMetrics = input.metrics ?? (postTarget ? ['IMPRESSION', 'MEMBERS_REACHED', 'REACTION', 'COMMENT', 'RESHARE'] : ['IMPRESSION', 'MEMBERS_REACHED']);
  const metrics = [...new Set(rawMetrics)] as PostMetric[];
  if (aggregation === 'DAILY') {
    const unsupported = metrics.filter((m) => DAILY_UNSUPPORTED.has(m));
    if (unsupported.length) throw new LinkError(`DAILY aggregation is not supported by LinkedIn for: ${unsupported.join(', ')}.`);
  }

  const session = openSession(config, transport);
  const warnings: AnalyticsWarning[] = [];
  const metricsOut: Record<string, { total: number; daily?: { date: string; count: number }[] }> = {};
  const rangeParam = dateRange ? `&dateRange=${dateRange}` : '';

  for (const metric of metrics) {
    const query = postTarget ? `q=entity&entity=${postTarget.param}` : 'q=me';
    const reply = await tryGet(session, '/rest/memberCreatorPostAnalytics', {
      method: 'GET',
      url: `${API}/rest/memberCreatorPostAnalytics?${query}&queryType=${metric}&aggregation=${aggregation}${rangeParam}`,
      headers: apiHeaders(false),
    }, warnings, metric);
    if (reply && !session.planned) metricsOut[metric] = parsePostReply(reply.json, aggregation);
  }

  let followers: Record<string, unknown> | undefined;
  if (input.includeFollowers !== false) {
    const fUrl = dateRange ? `${API}/rest/memberFollowersCount?q=dateRange&dateRange=${dateRange}` : `${API}/rest/memberFollowersCount?q=me`;
    const fReply = await tryGet(session, '/rest/memberFollowersCount', { method: 'GET', url: fUrl, headers: apiHeaders(false) }, warnings);
    if (fReply && !session.planned) followers = parseFollowersReply(fReply.json, Boolean(dateRange));
  }

  let connections: { firstDegreeSize: number } | undefined;
  if (input.includeConnections ?? !postTarget) {
    try {
      connections = await fetchConnections(session, warnings);
    } catch (error) {
      if (error instanceof LinkError && error.status === 403) warnings.push({ endpoint: '/rest/me', status: 403, message: error.message });
      else throw error;
    }
  }

  if (session.planned) return { dry_run: true, requests: session.planned };

  if (followers !== undefined || connections !== undefined) {
    writeDoc(config, 'analytics-snapshot', {
      syncedAt: now.toISOString(),
      ...(followers !== undefined ? { followers } : {}),
      ...(connections !== undefined ? { connections } : {}),
    });
  }

  let outcomeResult: Record<string, unknown> = {};
  if (postTarget && input.recordOutcome !== false && ['IMPRESSION', 'COMMENT', 'REACTION'].some((k) => k in metricsOut)) {
    const ledger = appendOutcomeLedger(config, {
      title: input.title ?? postTarget.urn,
      pillar: input.pillar,
      impressions: metricsOut.IMPRESSION?.total ?? 0,
      comments: metricsOut.COMMENT?.total ?? 0,
      reactions: metricsOut.REACTION?.total ?? 0,
    });
    const outcome = ledger.entries[0];
    safeGameEvent(config, { kind: 'outcome_logged', title: outcome.title, rareDrop: outcome.rareDrop, urn: postTarget.urn }, now);
    outcomeResult = { outcome, summary: ledger.summary };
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
