// SPDX-License-Identifier: Apache-2.0
// The portable RPG engine: XP, levels, hearts, the Golden Hour, daily quests, the Weekly Cadence Flame, and the
// light of the seven regions. Pure state over the Sql seam, with no static node:* import, so esbuild bundles this
// file into a Cloudflare Worker unchanged. Every write runs in one sql.transaction and every read is an indexed
// query, so a call stays well under the 1.5 ms CPU budget at 5,000 connections.
import { LinkError } from './errors.ts';
import { stateOf, type Sql, type StateConfig } from './state.ts';

export type GameStat = 'influence' | 'renown' | 'fellowship' | 'wit';

export type HeroClassId = 'beacon_builder' | 'town_crier' | 'diplomat' | 'troll_slayer' | 'guild_warden';

export const HERO_CLASSES: readonly { id: HeroClassId; name: string; tagline: string; focusStat: GameStat }[] = [
  { id: 'beacon_builder', name: 'Beacon Builder', tagline: 'Lights knowledge beacons that guide the realm', focusStat: 'influence' },
  { id: 'town_crier', name: 'Town Crier', tagline: 'Carries the news of the square far and wide', focusStat: 'influence' },
  { id: 'diplomat', name: 'Diplomat', tagline: 'Binds the fellowship one ally at a time', focusStat: 'fellowship' },
  { id: 'troll_slayer', name: 'Troll Slayer', tagline: 'Sparring champion of the ravine', focusStat: 'wit' },
  { id: 'guild_warden', name: 'Guild Warden', tagline: 'Keeps the citadel and its roster in order', focusStat: 'renown' },
];

export type RegionId =
  | 'founders_forge'
  | 'public_square'
  | 'bridge_of_allies'
  | 'trolls_ravine'
  | 'whispering_inbox'
  | 'guild_citadel'
  | 'top_voice_lighthouse';

export const REGIONS: readonly { id: RegionId; name: string; subtitle: string; stat: GameStat; x: number; y: number }[] = [
  { id: 'founders_forge', name: "Founder's Forge", subtitle: 'Where drafts are hammered into beacons', stat: 'influence', x: 18, y: 30 },
  { id: 'public_square', name: 'Public Square', subtitle: 'Where posts meet the realm', stat: 'influence', x: 50, y: 18 },
  { id: 'bridge_of_allies', name: 'Bridge of Allies', subtitle: 'Where fellowship is rekindled', stat: 'fellowship', x: 78, y: 38 },
  { id: 'trolls_ravine', name: "Troll's Ravine", subtitle: 'Where replies are won in the arena', stat: 'wit', x: 30, y: 62 },
  { id: 'whispering_inbox', name: 'Whispering Inbox', subtitle: 'Where waiting voices are answered', stat: 'fellowship', x: 66, y: 58 },
  { id: 'guild_citadel', name: 'Guild Citadel', subtitle: 'Where the network is stewarded', stat: 'renown', x: 84, y: 74 },
  { id: 'top_voice_lighthouse', name: 'Top Voice Lighthouse', subtitle: 'Where outcomes shine across the sea', stat: 'renown', x: 44, y: 86 },
];

export type GameEventKind =
  | 'post_publish'
  | 'post_analyze_ready'
  | 'comment_create'
  | 'reply_done'
  | 'ally_marked'
  | 'inbox_cleared'
  | 'notification_cleared'
  | 'connection_steward'
  | 'group_steward'
  | 'guide_completed'
  | 'outcome_logged'
  | 'troll_spar_win'
  | 'troll_bait_trap'
  | 'pace_warning'
  | 'profile_audit'
  | 'quest_claimed';

export const DAILY_QUEST_DEFS: readonly { id: string; title: string; description: string; target: number }[] = [
  { id: 'daily_beacon', title: 'Light a Knowledge Beacon', description: 'Polish a draft to ready or publish one post', target: 1 },
  { id: 'daily_engage', title: 'Keep Conversations Alive', description: 'Reply to comments, clear inbox leads, or spar in Troll Arena', target: 2 },
  { id: 'daily_ally', title: 'Grow the Fellowship', description: 'Rekindle an ally or steward your network cap', target: 1 },
];

const HEARTS_MAX = 5;
const GOLDEN_HOUR_MS = 90 * 60_000;

/** The XP total at which `level` begins: level 2 at 100, level 3 at 300, each step 100 wider than the last. */
export function xpForLevel(level: number): number {
  return level <= 1 ? 0 : 50 * (level - 1) * level;
}

/** The hero's title at a level. */
export function titleForLevel(level: number): string {
  if (level >= 30) return 'Grand Lightbringer';
  if (level >= 20) return 'Realm Luminary';
  if (level >= 15) return 'Truth Weaver';
  if (level >= 10) return 'Beacon Knight';
  if (level >= 5) return 'Trail Guide';
  if (level >= 3) return 'Lantern Scout';
  return 'Spark Apprentice';
}

/** The level a total XP amount reaches, with progress toward the next. */
export function levelFromXp(xp: number): { level: number; title: string; currentXp: number; levelFloorXp: number; nextLevelXp: number; levelProgressPct: number } {
  let level = 1;
  while (xpForLevel(level + 1) <= xp) level += 1;
  const levelFloorXp = xpForLevel(level);
  const nextLevelXp = xpForLevel(level + 1);
  const levelProgressPct = Math.round(((xp - levelFloorXp) / (nextLevelXp - levelFloorXp)) * 100);
  return { level, title: titleForLevel(level), currentXp: xp, levelFloorXp, nextLevelXp, levelProgressPct };
}

/** The UTC day of a moment, YYYY-MM-DD. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** The UTC ISO week of a moment, YYYY-Www, with no locale dependence. */
export function isoWeek(now: Date): string {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return weekOf(thursdayOf(day));
}

/** The Thursday of the ISO week a UTC midnight belongs to. */
function thursdayOf(day: Date): Date {
  const weekday = (day.getUTCDay() + 6) % 7;
  const thursday = new Date(day);
  thursday.setUTCDate(day.getUTCDate() - weekday + 3);
  return thursday;
}

/** The ISO week string of a Thursday. */
function weekOf(thursday: Date): string {
  const jan4 = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4));
  const first = thursdayOf(jan4);
  const week = 1 + Math.round((thursday.getTime() - first.getTime()) / (7 * 86_400_000));
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** The ISO week string `delta` weeks away from `week`. */
function shiftWeek(week: string, delta: number): string {
  const [year, w] = week.split('-W').map(Number);
  const thursday = thursdayOf(new Date(Date.UTC(year, 0, 4)));
  thursday.setUTCDate(thursday.getUTCDate() + (w - 1 + delta) * 7);
  return weekOf(thursday);
}

interface ProfileRow {
  hero_class: string;
  xp: number;
  influence: number;
  renown: number;
  fellowship: number;
  wit: number;
  hearts: number;
  golden_hour_until: string | null;
  guides_done: string;
  profile_audited_at: string | null;
}

/** The one profile row, created with its defaults when missing. */
function ensureProfile(sql: Sql, now: Date): ProfileRow {
  sql.run("INSERT INTO game_profile (id, updated_at) VALUES (1, ?) ON CONFLICT (id) DO NOTHING", now.toISOString());
  return sql.all<ProfileRow>('SELECT * FROM game_profile WHERE id = 1')[0];
}

/** The guide ids stored in the profile: a corrupt or non-array string reads as none, never throwing. */
function parseGuides(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** The reward table: base XP, the stat it feeds, its home region, the heart delta, and the daily quest it advances. */
const EVENT_RULES: Record<GameEventKind, { xp: number; stat: GameStat; region: RegionId; heartsDelta?: number; quest?: string }> = {
  post_publish: { xp: 80, stat: 'influence', region: 'public_square', quest: 'daily_beacon' },
  post_analyze_ready: { xp: 15, stat: 'influence', region: 'founders_forge', quest: 'daily_beacon' },
  comment_create: { xp: 35, stat: 'wit', region: 'trolls_ravine', quest: 'daily_engage' },
  reply_done: { xp: 25, stat: 'wit', region: 'trolls_ravine', quest: 'daily_engage' },
  ally_marked: { xp: 30, stat: 'fellowship', region: 'bridge_of_allies', quest: 'daily_ally' },
  inbox_cleared: { xp: 15, stat: 'fellowship', region: 'whispering_inbox', quest: 'daily_engage' },
  notification_cleared: { xp: 10, stat: 'fellowship', region: 'whispering_inbox', quest: 'daily_engage' },
  connection_steward: { xp: 10, stat: 'renown', region: 'guild_citadel', quest: 'daily_ally' },
  group_steward: { xp: 10, stat: 'renown', region: 'guild_citadel', quest: 'daily_ally' },
  guide_completed: { xp: 25, stat: 'renown', region: 'top_voice_lighthouse' },
  outcome_logged: { xp: 20, stat: 'renown', region: 'top_voice_lighthouse' },
  troll_spar_win: { xp: 20, stat: 'wit', region: 'trolls_ravine', quest: 'daily_engage' },
  troll_bait_trap: { xp: 0, stat: 'wit', region: 'trolls_ravine', heartsDelta: -1 },
  pace_warning: { xp: 0, stat: 'renown', region: 'guild_citadel', heartsDelta: -1 },
  profile_audit: { xp: 30, stat: 'renown', region: 'top_voice_lighthouse' },
  quest_claimed: { xp: 40, stat: 'renown', region: 'top_voice_lighthouse' },
};

/** The Golden Hour bonus for a comment or reply while it is lit: bonus Renown XP and a heart back. */
const GOLDEN_BONUS: Record<string, { xp: number }> = { comment_create: { xp: 25 }, reply_done: { xp: 15 } };

export interface GameEventInput {
  kind: GameEventKind;
  region?: RegionId;
  title?: string;
  score?: number;
  urn?: string;
  detail?: string;
  rareDrop?: boolean;
}

export interface GameEventResult {
  xpGained: number;
  bonusXp: number;
  stat: GameStat;
  level: number;
  leveledUp: boolean;
  hearts: number;
  goldenHourBonus: boolean;
  region: RegionId;
}

/** Advances one of today's daily quests by one step, created first when missing, capped at its target. */
function advanceQuest(sql: Sql, day: string, questId: string, now: Date): void {
  const def = DAILY_QUEST_DEFS.find((d) => d.id === questId);
  if (!def) return;
  sql.run(
    `INSERT INTO game_quests (day, quest_id, progress, target, updated_at) VALUES (?, ?, 1, ?, ?)
     ON CONFLICT (day, quest_id) DO UPDATE SET progress = MIN(progress + 1, target), updated_at = excluded.updated_at`,
    day,
    questId,
    def.target,
    now.toISOString(),
  );
}

/** The mutation half of recordGameEvent, inside a transaction the caller opened. */
export function applyGameEvent(sql: Sql, input: GameEventInput, now: Date): GameEventResult {
  const rule = EVENT_RULES[input.kind];
  {
    const before = ensureProfile(sql, now);
    const region = input.region ?? rule.region;
    if (input.kind === 'post_publish' && input.urn) {
      const seen = sql.all<{ ok: number }>("SELECT 1 AS ok FROM game_beacons WHERE kind = 'post' AND urn = ? LIMIT 1", input.urn);
      if (seen.length > 0) {
        return {
          xpGained: 0,
          bonusXp: 0,
          stat: rule.stat,
          level: levelFromXp(before.xp).level,
          leveledUp: false,
          hearts: before.hearts,
          goldenHourBonus: false,
          region,
        };
      }
    }
    const time = now.toISOString();
    const day = utcDay(now);
    let xpGained = input.kind === 'outcome_logged' && input.rareDrop ? 40 : rule.xp;
    let bonusXp = 0;
    let heartsDelta = rule.heartsDelta ?? 0;
    let goldenHourBonus = false;
    let goldenHourUntil = before.golden_hour_until;
    if (input.kind === 'post_publish') {
      goldenHourUntil = new Date(now.getTime() + GOLDEN_HOUR_MS).toISOString();
    } else if (GOLDEN_BONUS[input.kind] && goldenHourUntil !== null && now.getTime() < new Date(goldenHourUntil).getTime()) {
      goldenHourBonus = true;
      bonusXp = GOLDEN_BONUS[input.kind].xp;
      heartsDelta += 1;
    }
    const total = xpGained + bonusXp;
    const hearts = Math.min(HEARTS_MAX, Math.max(0, before.hearts + heartsDelta));
    const stats = { influence: before.influence, renown: before.renown, fellowship: before.fellowship, wit: before.wit };
    stats[rule.stat] += xpGained;
    stats.renown += bonusXp;
    sql.run(
      'UPDATE game_profile SET xp = xp + ?, influence = ?, renown = ?, fellowship = ?, wit = ?, hearts = ?, golden_hour_until = ?, updated_at = ? WHERE id = 1',
      total,
      stats.influence,
      stats.renown,
      stats.fellowship,
      stats.wit,
      hearts,
      goldenHourUntil,
      time,
    );
    sql.run(
      'INSERT INTO game_events (time, day, kind, region, xp, stat, hearts_delta, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      time,
      day,
      input.kind,
      region,
      total,
      rule.stat,
      heartsDelta,
      input.detail ?? null,
    );
    if (input.kind === 'post_publish' || (input.kind === 'outcome_logged' && input.title !== undefined)) {
      sql.run(
        'INSERT INTO game_beacons (time, day, week, region, kind, title, score, urn) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        time,
        day,
        isoWeek(now),
        region,
        input.kind === 'post_publish' ? 'post' : 'outcome',
        input.title ?? 'A post in the Public Square',
        input.score ?? 0,
        input.urn ?? null,
      );
    }
    if (rule.quest) advanceQuest(sql, day, rule.quest, now);
    const xpAfter = before.xp + total;
    return {
      xpGained,
      bonusXp,
      stat: rule.stat,
      level: levelFromXp(xpAfter).level,
      leveledUp: levelFromXp(xpAfter).level > levelFromXp(before.xp).level,
      hearts,
      goldenHourBonus,
      region,
    };
  }
}

/**
 * Records one game event atomically: XP and stat gain, heart change clamped to 0..5, the Golden Hour a publish
 * opens, the beacon a publish or a logged outcome lights, the event row, and the daily quest step it counts for.
 */
/** Kinds only their own flow may award: quest claims, guide completions, and profile audits carry guards of their own. */
const REWARD_ONLY: Record<string, string> = {
  quest_claimed: 'claimDailyQuest',
  guide_completed: 'completeGuide',
  profile_audit: 'recordProfileAudit',
};

export function recordGameEvent(config: StateConfig, input: GameEventInput, now = new Date()): GameEventResult {
  const owner = REWARD_ONLY[input.kind];
  if (owner !== undefined) throw new LinkError(`The "${input.kind}" reward is not recorded directly. Use ${owner} instead, so its guard runs.`);
  const { sql } = stateOf(config);
  return sql.transaction(() => applyGameEvent(sql, input, now));
}

/**
 * Best-effort game telemetry helper: calls recordGameEvent and swallows errors so real LinkedIn actions never fail
 * because of game state. Skips missing or corrupt state silently.
 */
export function safeGameEvent(config: StateConfig & { dryRun?: boolean }, input: GameEventInput, now = new Date()): void {
  if (config.dryRun) return;
  try {
    recordGameEvent(config, input, now);
  } catch { /* game telemetry never blocks LinkedIn actions */ }
}

/** Sets the hero class; an unknown id is a LinkError. Returns the fresh snapshot. */
export function setHeroClass(config: StateConfig, heroClass: HeroClassId, now = new Date()): GameStateSnapshot {
  if (!HERO_CLASSES.some((c) => c.id === heroClass)) throw new LinkError(`Unknown hero class "${heroClass}". Pick one of: ${HERO_CLASSES.map((c) => c.id).join(', ')}.`);
  const { sql } = stateOf(config);
  sql.transaction(() => {
    ensureProfile(sql, now);
    sql.run('UPDATE game_profile SET hero_class = ?, updated_at = ? WHERE id = 1', heroClass, now.toISOString());
  });
  return readGameState(config, now);
}

/** Marks a guide done once: the first completion awards guide_completed XP, repeats change nothing. */
export function completeGuide(config: StateConfig, guideId: string, now = new Date()): { alreadyDone: boolean; guidesDone: string[]; xpGained: number } {
  const { sql } = stateOf(config);
  return sql.transaction(() => {
    const profile = ensureProfile(sql, now);
    const done = parseGuides(profile.guides_done);
    if (done.includes(guideId)) return { alreadyDone: true, guidesDone: done, xpGained: 0 };
    done.push(guideId);
    sql.run('UPDATE game_profile SET guides_done = ?, updated_at = ? WHERE id = 1', JSON.stringify(done), now.toISOString());
    const result = applyGameEvent(sql, { kind: 'guide_completed', detail: guideId }, now);
    return { alreadyDone: false, guidesDone: done, xpGained: result.xpGained };
  });
}

const AUDIT_COOLDOWN_MS = 7 * 86_400_000;

/** Records a profile audit: the XP award comes only the first time, or 7 or more days after the last audit. */
export function recordProfileAudit(config: StateConfig, detail?: string, now = new Date()): { auditedAt: string; xpGained: number } {
  const { sql } = stateOf(config);
  return sql.transaction(() => {
    const profile = ensureProfile(sql, now);
    const last = profile.profile_audited_at;
    const eligible = last === null || now.getTime() - new Date(last).getTime() >= AUDIT_COOLDOWN_MS;
    if (!eligible) return { auditedAt: last, xpGained: 0 };
    sql.run('UPDATE game_profile SET profile_audited_at = ?, updated_at = ? WHERE id = 1', now.toISOString(), now.toISOString());
    return { auditedAt: now.toISOString(), xpGained: applyGameEvent(sql, { kind: 'profile_audit', detail }, now).xpGained };
  });
}

interface QuestRow {
  day: string;
  quest_id: string;
  progress: number;
  target: number;
  claimed: number;
}

export interface QuestView {
  id: string;
  title: string;
  description: string;
  progress: number;
  target: number;
  complete: boolean;
  claimed: boolean;
}

/** Today's quest rows, created from the definitions when missing. */
function ensureQuests(sql: Sql, day: string, now: Date): QuestRow[] {
  for (const def of DAILY_QUEST_DEFS) {
    sql.run('INSERT INTO game_quests (day, quest_id, target, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (day, quest_id) DO NOTHING', day, def.id, def.target, now.toISOString());
  }
  return sql.all<QuestRow>('SELECT * FROM game_quests WHERE day = ? ORDER BY quest_id', day);
}

function questViews(rows: QuestRow[]): QuestView[] {
  return DAILY_QUEST_DEFS.map((def) => {
    const row = rows.find((r) => r.quest_id === def.id);
    const progress = row?.progress ?? 0;
    return { id: def.id, title: def.title, description: def.description, progress, target: def.target, complete: progress >= def.target, claimed: (row?.claimed ?? 0) === 1 };
  });
}

/** Claims a finished daily quest: unknown, incomplete, or already claimed quests are a LinkError. */
export function claimDailyQuest(config: StateConfig, questId: string, now = new Date()): { claimed: true; questId: string; xpGained: 40; quests: QuestView[] } {
  const { sql } = stateOf(config);
  const day = utcDay(now);
  return sql.transaction(() => {
    const rows = ensureQuests(sql, day, now);
    const row = rows.find((r) => r.quest_id === questId);
    if (!DAILY_QUEST_DEFS.some((d) => d.id === questId)) throw new LinkError(`Unknown daily quest "${questId}". Pick one of: ${DAILY_QUEST_DEFS.map((d) => d.id).join(', ')}.`);
    if (row === undefined || row.progress < row.target) throw new LinkError(`The quest "${questId}" is not finished yet: ${row?.progress ?? 0} of ${row?.target ?? 0} done.`);
    if (row.claimed === 1) throw new LinkError(`The quest "${questId}" is already claimed for ${day}.`);
    sql.run('UPDATE game_quests SET claimed = 1, updated_at = ? WHERE day = ? AND quest_id = ?', now.toISOString(), day, questId);
    applyGameEvent(sql, { kind: 'quest_claimed', detail: questId }, now);
    return { claimed: true as const, questId, xpGained: 40 as const, quests: questViews(ensureQuests(sql, day, now)) };
  });
}

export interface CadenceView {
  week: string;
  beacons: number;
  targetMin: number;
  targetMax: number;
  flameLit: boolean;
  weeklyStreak: number;
  restDaysSafe: boolean;
}

/** The Weekly Cadence Flame: lit at 2 or more beacons in the ISO week (the healthy pace is 2 to 4), with consecutive lit weeks counted. Rest days never break it. */
function cadenceOf(sql: Sql, now: Date): CadenceView {
  const week = isoWeek(now);
  const weeks = new Map(sql.all<{ week: string; n: number }>("SELECT week, COUNT(*) AS n FROM game_beacons WHERE kind = 'post' GROUP BY week").map((row) => [row.week, row.n]));
  const beacons = weeks.get(week) ?? 0;
  // The week in progress is not a miss: at 2 or more beacons it counts itself, otherwise the streak counts back
  // from the last completed week, so Monday morning never wipes it. Only a completed week under 2 resets it.
  const start = beacons >= 2 ? 0 : 1;
  let weeklyStreak = 0;
  for (let back = start; back < 260; back++) {
    if ((weeks.get(shiftWeek(week, -back)) ?? 0) >= 2) weeklyStreak += 1;
    else break;
  }
  return { week, beacons, targetMin: 2, targetMax: 4, flameLit: beacons >= 2, weeklyStreak, restDaysSafe: true };
}

function goldenHourOf(profile: ProfileRow, now: Date): { active: boolean; until: string | null; minutesLeft: number } {
  const until = profile.golden_hour_until;
  if (until === null) return { active: false, until: null, minutesLeft: 0 };
  const left = new Date(until).getTime() - now.getTime();
  return left > 0 ? { active: true, until, minutesLeft: Math.ceil(left / 60_000) } : { active: false, until, minutesLeft: 0 };
}

export interface QuestBoard {
  day: string;
  quests: QuestView[];
  goldenHour: { active: boolean; until: string | null; minutesLeft: number };
  cadence: CadenceView;
  nextBestMove: string;
}

/** The daily quest board: today's quests, the Golden Hour clock, the Weekly Cadence Flame, and the next best move. */
export function readQuestBoard(config: StateConfig, now = new Date()): QuestBoard {
  const { sql } = stateOf(config);
  const day = utcDay(now);
  const rows = ensureQuests(sql, day, now);
  const profile = ensureProfile(sql, now);
  const quests = questViews(rows);
  const goldenHour = goldenHourOf(profile, now);
  const cadence = cadenceOf(sql, now);
  const open = quests.find((q) => !q.complete);
  const nextBestMove = goldenHour.active
    ? 'Golden Hour is lit: answer fresh comments in the ravine for bonus Renown'
    : open !== undefined
      ? `${open.title}: ${open.progress} of ${open.target} done. ${open.description}`
      : quests.some((q) => q.complete && !q.claimed)
        ? 'Claim your finished quests at the Top Voice Lighthouse'
        : 'All quests claimed: light one more beacon toward the Cadence Flame';
  return { day, quests, goldenHour, cadence, nextBestMove };
}

export interface RegionView {
  id: RegionId;
  name: string;
  subtitle: string;
  stat: GameStat;
  x: number;
  y: number;
  light: number;
  beacons: number;
  events: number;
  status: 'fog' | 'twilight' | 'sunlit' | 'radiant';
}

export interface GameStateSnapshot {
  hero: { class: HeroClassId; className: string; level: number; title: string; xp: number; nextLevelXp: number; levelProgressPct: number };
  stats: Record<GameStat, number>;
  hearts: { current: number; max: number };
  goldenHour: { active: boolean; until: string | null; minutesLeft: number };
  cadence: CadenceView;
  realmLightPct: number;
  regions: RegionView[];
  recentBeacons: unknown[];
  quests: QuestView[];
  guidesDone: string[];
  profileAuditedAt: string | null;
  recentEvents: unknown[];
}

function statusOf(light: number): RegionView['status'] {
  if (light <= 0) return 'fog';
  if (light < 40) return 'twilight';
  if (light < 80) return 'sunlit';
  return 'radiant';
}

/** The whole game state in one snapshot: hero, stats, hearts, Golden Hour, cadence, regions, beacons, quests, events. */
export function readGameState(config: StateConfig, now = new Date()): GameStateSnapshot {
  const { sql } = stateOf(config);
  const profile = ensureProfile(sql, now);
  const board = readQuestBoard(config, now);
  const beaconCounts = new Map(sql.all<{ region: string; n: number }>('SELECT region, COUNT(*) AS n FROM game_beacons GROUP BY region').map((r) => [r.region, r.n]));
  const eventCounts = new Map(sql.all<{ region: string; n: number }>('SELECT region, COUNT(*) AS n FROM game_events GROUP BY region').map((r) => [r.region, r.n]));
  const regions: RegionView[] = REGIONS.map((region) => {
    const beacons = beaconCounts.get(region.id) ?? 0;
    const events = eventCounts.get(region.id) ?? 0;
    const light = Math.min(100, beacons * 25 + events * 10);
    return { ...region, light, beacons, events, status: statusOf(light) };
  });
  const realmLightPct = Math.round(regions.reduce((sum, r) => sum + r.light, 0) / regions.length);
  const heroClass = HERO_CLASSES.find((c) => c.id === profile.hero_class) ?? HERO_CLASSES[0];
  const level = levelFromXp(profile.xp);
  return {
    hero: { class: heroClass.id, className: heroClass.name, level: level.level, title: level.title, xp: profile.xp, nextLevelXp: level.nextLevelXp, levelProgressPct: level.levelProgressPct },
    stats: { influence: profile.influence, renown: profile.renown, fellowship: profile.fellowship, wit: profile.wit },
    hearts: { current: profile.hearts, max: HEARTS_MAX },
    goldenHour: board.goldenHour,
    cadence: board.cadence,
    realmLightPct,
    regions,
    recentBeacons: sql.all('SELECT * FROM game_beacons ORDER BY seq DESC LIMIT 12'),
    quests: board.quests,
    guidesDone: parseGuides(profile.guides_done),
    profileAuditedAt: profile.profile_audited_at,
    recentEvents: sql.all('SELECT * FROM game_events ORDER BY seq DESC LIMIT 15'),
  };
}
