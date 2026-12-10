// SPDX-License-Identifier: Apache-2.0
// Network growth allies from the member's own LinkedIn data export (never scrapes or contacts LinkedIn): suggests
// high-value mission/vision/product allies to reconnect with and persists marks in the grow-state record of linken.db.
import { extractMissionTerms, loadMissionProfile } from './analyze.ts';
import { LinkError, type Config } from './core.ts';
import { safeGameEvent } from './game.ts';
import { loadRules, normUrl, scoreMissionValue, utcDaysBetween, type Rules } from './rater.ts';
import { allyCandidates, connectionAt, requireConnections, type Connection } from './store.ts';
import { filesOf, readDoc, writeDoc, type Files } from './state.ts';

export type GrowMark = 'ally' | 'contacted' | 'skipped';
type Env = Record<string, string | undefined>;
type GrowEntry = { action: GrowMark; note?: string; time: string };
type GrowState = Record<string, GrowEntry>;

export interface AllySuggestion {
  name: string;
  position: string;
  company: string;
  url: string;
  score: number;
  valueTier: string;
  reasons: string[];
  starter: string;
}


/** The combined unique lowercased mission, vision, product and company terms, from mission.json and the rules. */
export function missionTerms(files: Files, rules: Rules): string[] {
  const profile = loadMissionProfile(files);
  const raw = [
    ...extractMissionTerms(profile),
    ...rules.mission,
    ...(rules.vision ?? []),
    ...(rules.products ?? []),
    ...(rules.company ?? []),
  ];
  return [...new Set(raw.map((t) => t.trim().toLowerCase()).filter(Boolean))];
}

/** Builds concise human-readable match reasons for a suggested ally. */
function candidateReasons(c: Connection, matched: readonly string[], dormant: boolean, dormantDays: number): string[] {
  const reasons: string[] = [];
  if (matched.length > 0) reasons.push(`mission match: ${matched.join(', ')}`);
  if (c.sent > 0 || c.received > 0) reasons.push(`past messages: ${c.sent + c.received}`);
  if (c.endorsed || c.invited || c.keep) reasons.push('strong prior tie');
  if (dormant) reasons.push(`dormant >= ${dormantDays}d`);
  return reasons;
}

/** Picks the primary conversation topic from mission matches, company, position, or fallback. */
function candidateTopic(c: Connection, matched: readonly string[]): string {
  return matched[0] || c.company || c.position || 'what you are building';
}

/** Counts reasons and computes rank score for one eligible connection. */
export function scoreCandidate(c: Connection, terms: readonly string[], dormantDays: number, now: Date): AllySuggestion {
  const base = scoreMissionValue(c, terms);
  const days = utcDaysBetween(c.connected, now);
  const dormant = Number.isFinite(days) && days >= dormantDays;
  const depthBonus = Math.min(12, (c.sent + c.received) * 3) + (dormant ? 8 : 0);
  const score = Math.min(100, base.missionScore + depthBonus);
  const name = `${c.first} ${c.last}`.trim();
  const starter = `Quick catch-up about ${candidateTopic(c, base.matched)}: what changed most for your team this quarter?`;
  return {
    name,
    position: c.position,
    company: c.company,
    url: c.url,
    score,
    valueTier: base.valueTier,
    reasons: candidateReasons(c, base.matched, dormant, dormantDays),
    starter,
  };
}

/** Counts recorded grow actions by status. */
function markCounts(state: GrowState): Record<GrowMark, number> {
  const counts: Record<GrowMark, number> = { ally: 0, contacted: 0, skipped: 0 };
  for (const entry of Object.values(state)) if (entry.action in counts) counts[entry.action] += 1;
  return counts;
}

/**
 * Suggests worthwhile mission allies purely from the member's loaded data export. SQL ranks every eligible row by
 * scoreCandidate's score (src/store.ts allyCandidates), then ties by name, so only the suggestions are built here.
 */
export function peopleSuggest(input: { limit: number; dormantDays?: number }, config: Config, env: Env) {
  requireConnections(config);
  const marks = readDoc<GrowState>(config, 'grow-state', () => ({}));
  const terms = missionTerms(filesOf(config), loadRules(env, filesOf(config)));
  const dormantDays = input.dormantDays ?? 90;
  const now = new Date();
  const { total, rows } = allyCandidates(config, { terms, marked: Object.keys(marks), limit: input.limit, dormantDays, now });
  return {
    totalEligible: total,
    limit: input.limit,
    suggestions: rows.map(({ c }) => scoreCandidate(c, terms, dormantDays, now)),
  };
}

/** Records `ally`, `contacted`, or `skipped` in the grow-state record (never touches LinkedIn). */
export function peopleMark(input: { url: string; action: GrowMark; note?: string }, config: Config) {
  const url = normUrl(input.url);
  if (!url) throw new LinkError('people_mark needs a profile URL.');
  if (!connectionAt(config, url)) throw new LinkError(`${input.url} is not in the loaded connections.`);
  const state = readDoc<GrowState>(config, 'grow-state', () => ({}));
  state[url] = { action: input.action, ...(input.note ? { note: input.note } : {}), time: new Date().toISOString() };
  writeDoc(config, 'grow-state', state);
  if (input.action === 'ally' || input.action === 'contacted') {
    safeGameEvent(config, { kind: 'ally_marked', detail: url });
  }
  return { marked: input.action, url, counts: markCounts(state) };
}
