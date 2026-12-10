// SPDX-License-Identifier: Apache-2.0
// groups_list, groups_check, and groups_mark: local rule gating and pace limits for LinkedIn group admin review.
// None of these talk to LinkedIn: the member or visible browser approves, declines, or removes one card at a time.
import { LinkError, type Config } from './core.ts';
import { gapRange, isHalted, pace, refuseWhileHalted, writeHalt, type Event } from './connections.ts';
import { safeGameEvent } from './game.ts';
import { hasWord, loadRules, normUrl, type Rules } from './rater.ts';
import { filesOf, readDoc, StateCorruptError, writeDoc } from './state.ts';

type Env = Record<string, string | undefined>;
export type GroupMode = 'request' | 'member';
export type GroupVerdict = 'APPROVE' | 'KEEP' | 'REVIEW' | 'DECLINE' | 'REMOVE';

export interface GroupRule {
  slug: string;
  name: string;
  url?: string;
  places?: string[];
  mission?: string[];
  community?: string[];
  off_topic_roles?: string[];
  spam_signals?: string[];
  min_mutuals_trust?: number;
}

export interface GroupCandidate {
  group?: string;
  mode: GroupMode;
  name?: string;
  headline: string;
  company?: string;
  location?: string;
  note?: string;
  mutuals?: number;
  url?: string;
}

const groupEvents = (config: Config): Event[] => readDoc<Event[]>(config, 'group-events', () => []);
const paceOf = (events: Event[], env: Env) => pace(events, new Date(), env, ['declined', 'removed']);
const matched = (text: string, words: string[]) => [...new Set(words.filter((w) => w && hasWord(text, [w])))];

function loadGroups(config: Config): GroupRule[] {
  // groups.json is the member's own file: they write the rules for their groups.
  const files = filesOf(config);
  const text = files.read('groups.json');
  let rows: GroupRule[] = [];
  if (text !== null) {
    try {
      rows = JSON.parse(text) as GroupRule[];
    } catch {
      throw new StateCorruptError(files.where('groups.json'));
    }
  }
  return rows.length > 0 ? rows : [{ slug: 'default', name: 'Default Community Group', community: [] }];
}

function selectGroup(groups: GroupRule[], slug?: string): GroupRule {
  if (!slug) return groups[0];
  const hit = groups.find((g) => g.slug === slug || g.name.toLowerCase() === slug.toLowerCase());
  if (!hit) throw new LinkError(`Group "${slug}" is not in groups.json.`);
  return hit;
}

function resolveWordSets(rule: GroupRule, base: Rules) {
  return {
    places: rule.places?.length ? rule.places : base.places,
    mission: rule.mission?.length ? rule.mission : base.mission,
    community: rule.community ?? [],
    offRoles: [...base.sales, ...base.seller_companies, ...base.seller_headlines, ...(rule.off_topic_roles ?? [])],
    spamWords: [...base.spam_titles, ...base.spam_companies, ...base.pitch, ...(rule.spam_signals ?? [])],
    minMutuals: rule.min_mutuals_trust ?? 5,
  };
}

function outOfRegionVerdict(mode: GroupMode, hits: { sales: number; mission: number; hasPlaces: boolean }, trusted: boolean): { verdict: GroupVerdict; reason: string } {
  if (trusted) return { verdict: mode === 'member' ? 'KEEP' : 'REVIEW', reason: 'trusted mutual connections met threshold' };
  if (hits.hasPlaces && hits.sales > 0 && hits.mission === 0) {
    return { verdict: mode === 'request' ? 'DECLINE' : 'REMOVE', reason: 'out-of-region off-topic sales or outsourcing role' };
  }
  if (hits.mission > 0) return { verdict: 'REVIEW', reason: 'out-of-region mission role needs human check' };
  return { verdict: mode === 'request' ? 'DECLINE' : 'REVIEW', reason: 'outside target region without mission fit' };
}

function pickVerdict(mode: GroupMode, hits: { spam: number; community: number; place: number; sales: number; mission: number; hasPlaces: boolean }, trusted: boolean): { verdict: GroupVerdict; reason: string } {
  const reject: GroupVerdict = mode === 'request' ? 'DECLINE' : 'REMOVE';
  const pass: GroupVerdict = mode === 'request' ? 'APPROVE' : 'KEEP';
  if (hits.community > 0) return { verdict: pass, reason: 'community fit matched' };
  if (hits.spam > 0) return { verdict: reject, reason: 'spam or cold-pitch signal matched' };
  if (hits.place > 0) return { verdict: pass, reason: 'target region matched' };
  return outOfRegionVerdict(mode, hits, trusted);
}

/** Configured groups and shared anti-automation pace status. */
export function groupsList(config: Config, env: Env) {
  const groups = loadGroups(config);
  const p = paceOf(groupEvents(config), env);
  return {
    groups,
    pace: {
      today: { done: p.doneToday, cap: p.dailyCap },
      sitting: { done: p.doneSitting, cap: p.sittingCap },
      gap_seconds: gapRange(env.LINKEN_GAP),
      halted: isHalted(env, config),
    },
  };
}

/** Rates one pending join request or existing group member cleanly using local rules only. */
export function groupsCheck(input: GroupCandidate, config: Config, env: Env) {
  refuseWhileHalted(env, config);
  const rule = selectGroup(loadGroups(config), input.group);
  const sets = resolveWordSets(rule, loadRules(env, filesOf(config)));
  const loc = input.location ?? '';
  const roleBlob = [input.headline, input.company ?? '', input.note ?? ''].join(' ');
  const fullBlob = [input.name ?? '', roleBlob, loc].join(' ');
  const placeHits = matched(loc || fullBlob, sets.places);
  const communityHits = matched(fullBlob, sets.community);
  const missionHits = matched(roleBlob, sets.mission);
  const salesHits = matched(roleBlob, sets.offRoles);
  const spamHits = matched(roleBlob, sets.spamWords);
  const decision = pickVerdict(
    input.mode,
    { spam: spamHits.length, community: communityHits.length, place: placeHits.length, sales: salesHits.length, mission: missionHits.length, hasPlaces: sets.places.length > 0 },
    (input.mutuals ?? 0) >= sets.minMutuals,
  );
  const p = paceOf(groupEvents(config), env);
  return {
    group: rule.slug,
    mode: input.mode,
    ...decision,
    place_hits: placeHits,
    community_hits: communityHits,
    mission_hits: missionHits,
    sales_hits: salesHits,
    spam_hits: spamHits,
    pace_ok: p.doneToday < p.dailyCap && p.doneSitting < p.sittingCap,
    remaining_today: Math.max(0, p.dailyCap - p.doneToday),
    remaining_sitting: Math.max(0, p.sittingCap - p.doneSitting),
  };
}

/** Records one group admin decision (or writes the shared halt file on warning). */
export function groupsMark(input: { group: string; mode: GroupMode; url?: string; action: string; note?: string }, config: Config, env: Env) {
  const time = new Date().toISOString();
  const url = normUrl(input.url ?? '');
  const events = groupEvents(config);
  events.push({ time, url, action: input.action, note: `${input.group}:${input.mode}${input.note ? ` ${input.note}` : ''}` });
  if (input.action === 'warning') writeHalt(time, input.note, config, env);
  writeDoc(config, 'group-events', events);
  if (input.action === 'warning') {
    safeGameEvent(config, { kind: 'pace_warning', detail: input.note });
  } else if (input.action !== 'skipped') {
    safeGameEvent(config, { kind: 'group_steward', detail: input.group });
  }
  return { marked: input.action, group: input.group, mode: input.mode, url, halted: input.action === 'warning' };
}
