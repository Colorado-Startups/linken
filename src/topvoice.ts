// SPDX-License-Identifier: Apache-2.0
// The Top Voice radar: 6 pillars from the signals LinkedIn Help and Editorial publish, computed over the local game
// tables (src/game.ts) with indexed reads only, plus the profile coherence audit. A leaf over analyze, state, game
// and ui-rpg: no node:* import, so esbuild bundles it into the Worker unchanged.
import { extractMissionTerms, loadMissionProfile, type MissionProfile } from './analyze.ts';
import { filesOf, readDoc, stateOf, type Files, type StateConfig } from './state.ts';
import { isoWeek, readGameState, utcDay } from './game.ts';
import { readOutcomeLedger } from './ui-rpg.ts';

export const TOP_VOICE_DISCLAIMER =
  'LinkedIn Top Voice (blue badge) is an invite-only editorial program. This radar tracks the 6 official signals LinkedIn Help and Editorial publish, never guaranteeing selection.';

export type PillarStatus = 'seed' | 'growing' | 'strong' | 'ready';

export interface TopVoicePillar {
  id: 'original_voice' | 'niche_authority' | 'sustainable_cadence' | 'conversation_depth' | 'trust_and_composure' | 'profile_coherence';
  name: string;
  score: number;
  status: PillarStatus;
  evidence: string;
  nextStep: string;
}

export interface TopVoiceRadar {
  overall: number;
  tier: 'Spark' | 'Rising' | 'Contender' | 'Top Voice Pace';
  quarter: string;
  disclaimer: string;
  pillars: TopVoicePillar[];
  topAction: string;
}

/** Clamps into 0..100. */
const clamp = (value: number) => Math.max(0, Math.min(100, Math.round(value)));

/** The pillar status a score earns. */
function statusOf(score: number): PillarStatus {
  if (score < 25) return 'seed';
  if (score < 50) return 'growing';
  if (score < 75) return 'strong';
  return 'ready';
}

/** The mission profile a source names: a home path, a Files seam, or an already parsed profile. */
function missionOf(source: string | Files | MissionProfile): MissionProfile {
  if (typeof source === 'string') return loadMissionProfile(source);
  if (typeof (source as Files).read === 'function') return loadMissionProfile(source as Files);
  return source as MissionProfile;
}

/**
 * How well a member's headline and About summary carry their mission: the terms of mission.json found in the
 * profile text, the ones missing, and what to fix first. Score 0 means no overlap or nothing configured.
 */
export function auditProfileCoherence(
  input: { headline?: string; summary?: string },
  source: string | Files | MissionProfile,
): { score: number; matchedTerms: string[]; missingTerms: string[]; suggestions: string[] } {
  const profile = missionOf(source);
  const terms = extractMissionTerms(profile);
  const haystack = `${input.headline ?? ''} ${input.summary ?? ''}`.toLowerCase();
  const matchedTerms = terms.filter((term) => haystack.includes(term));
  const missingTerms = terms.filter((term) => !haystack.includes(term));
  const suggestions: string[] = [];
  if (terms.length === 0) {
    suggestions.push('Configure mission.json with your mission, products and keywords so coherence has something to measure.');
    return { score: 0, matchedTerms, missingTerms, suggestions };
  }
  if ((input.headline ?? '').trim() === '') suggestions.push('Write a headline first: it is the one line every reader and editor sees.');
  const coverage = matchedTerms.length / Math.min(terms.length, 8);
  const score = matchedTerms.length === 0 ? 0 : clamp(15 + coverage * 85);
  if (missingTerms.length > 0) {
    const key = missingTerms.slice(0, 3);
    suggestions.push(`Work ${key.map((t) => `"${t}"`).join(', ')} into your headline or About section, in your own words.`);
  }
  if (matchedTerms.length === 0) suggestions.push('Not one mission term appears in the profile: rewrite the headline around what you actually build.');
  else if (coverage >= 0.5) suggestions.push('Strong overlap. Keep the headline literal: what you build, for whom, proven how.');
  return { score, matchedTerms, missingTerms, suggestions };
}

/** The ISO week string `weeks` before the week of `now`. */
function weekShiftedBack(now: Date, weeks: number): string {
  return isoWeek(new Date(now.getTime() - weeks * 7 * 86_400_000));
}

/** One pillar assembled from its score, evidence and next step. */
function pillar(id: TopVoicePillar['id'], name: string, score: number, evidence: string, nextStep: string): TopVoicePillar {
  return { id, name, score: clamp(score), status: statusOf(clamp(score)), evidence, nextStep };
}

/**
 * The 6-pillar Top Voice radar over the local game state. Every read is one indexed query or a small document, so
 * the whole computation stays under 1 ms of CPU. Purely additive: a fresh empty state scores every pillar a seed.
 */
export function computeTopVoiceRadar(config: StateConfig, now = new Date()): TopVoiceRadar {
  const { sql } = stateOf(config);
  const files = filesOf(config);
  const game = readGameState(config, now);
  const day30 = utcDay(new Date(now.getTime() - 30 * 86_400_000));

  // 1. Original voice: a written voice.md, strong beacon scores, drafts polished through the analyzer.
  const voice = files.read('voice.md');
  const beaconAvg = sql.all<{ avg: number | null; n: number }>('SELECT AVG(score) AS avg, COUNT(*) AS n FROM game_beacons')[0];
  const polished = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM game_events WHERE kind = 'post_analyze_ready'")[0].n;
  const voiceScore =
    (voice !== null && voice.trim().length > 0 ? 40 : 0) +
    Math.min(30, Math.round(((beaconAvg?.avg ?? 0) / 100) * 30)) +
    Math.min(30, polished * 6);
  const originalVoice = pillar(
    'original_voice',
    'Original Voice',
    voiceScore,
    `${voice !== null && voice.trim().length > 0 ? 'voice.md loaded' : 'no voice.md'}, ${beaconAvg?.n ?? 0} beacons averaging ${Math.round(beaconAvg?.avg ?? 0)}, ${polished} polished drafts`,
    voice === null || voice.trim().length === 0 ? 'Write voice.md so every draft sounds like you, not the model.' : 'Run post_analyze on your next draft and polish it to ready.',
  );

  // 2. Niche authority: a configured mission, distinct lit regions, logged outcomes and rare drops.
  const mission = loadMissionProfile(files);
  const missionTerms = extractMissionTerms(mission);
  const litRegions = game.regions.filter((r) => r.light > 0).length;
  const ledger = readOutcomeLedger(config);
  const authorityScore =
    (missionTerms.length > 0 ? 40 : 0) +
    Math.min(30, litRegions * 5) +
    Math.min(30, ledger.summary.posts * 3 + ledger.summary.rareDrops * 10);
  const nicheAuthority = pillar(
    'niche_authority',
    'Niche Authority',
    authorityScore,
    `${missionTerms.length} mission terms, ${litRegions} lit regions, ${ledger.summary.posts} outcomes logged with ${ledger.summary.rareDrops} rare drops`,
    missionTerms.length === 0 ? 'Configure mission.json so your niche is written down.' : 'Log the outcome of your next post in the Top Voice Lighthouse.',
  );

  // 3. Sustainable cadence: beacons across the trailing 12 weeks (target 24, so 2 or more a week) plus the streak.
  const windowStart = weekShiftedBack(now, 12);
  const beacons12w = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM game_beacons WHERE week >= ? AND kind = 'post'", windowStart)[0].n;
  const baseline = readDoc<{ shareDates?: string[] }>(config, 'export-baseline', () => ({}));
  const dayMs = 86_400_000;
  const windowDay = utcDay(new Date(now.getTime() - 12 * 7 * dayMs));
  const baselineShares = (baseline.shareDates ?? []).filter((d) => d >= windowDay).length;
  const totalShares = beacons12w + baselineShares;
  const cadenceScore = Math.min(70, (totalShares / 24) * 70) + Math.min(30, game.cadence.weeklyStreak * 6);
  const sustainableCadence = pillar(
    'sustainable_cadence',
    'Sustainable Cadence',
    cadenceScore,
    `${totalShares} shares in 12 weeks (${beacons12w} beacons${baselineShares > 0 ? `, ${baselineShares} baseline` : ''}), streak ${game.cadence.weeklyStreak} weeks`,
    'Light 2 beacons a week. Small and steady beats a burst and a silence.',
  );

  // 4. Conversation depth: comments, replies, sparring wins and Golden Hour answers in the last 30 days.
  const engagement = sql.all<{ kind: string; n: number; golden: number }>(
    `SELECT kind, COUNT(*) AS n, SUM(CASE WHEN hearts_delta > 0 THEN 1 ELSE 0 END) AS golden
     FROM game_events WHERE day >= ? AND kind IN ('comment_create', 'reply_done', 'troll_spar_win') GROUP BY kind`,
    day30,
  );
  const countOf = (kind: string) => engagement.find((r) => r.kind === kind)?.n ?? 0;
  const golden = engagement.reduce((sum, r) => sum + (r.golden ?? 0), 0);
  const comments = countOf('comment_create');
  const replies = countOf('reply_done');
  const spars = countOf('troll_spar_win');
  const depthScore = Math.min(100, comments * 8 + replies * 8 + spars * 5 + golden * 10);
  const conversationDepth = pillar(
    'conversation_depth',
    'Conversation Depth',
    depthScore,
    `${comments} comments, ${replies} replies, ${spars} sparring wins, ${golden} Golden Hour answers in 30 days`,
    'Answer every real comment on your next post inside its Golden Hour.',
  );

  // 5. Trust and composure: hearts as the mirror, minus pace warnings, bait traps and an active halt file.
  const stumbles = sql.all<{ kind: string; n: number }>(
    "SELECT kind, COUNT(*) AS n FROM game_events WHERE day >= ? AND kind IN ('pace_warning', 'troll_bait_trap') GROUP BY kind",
    day30,
  );
  const warnings = stumbles.find((r) => r.kind === 'pace_warning')?.n ?? 0;
  const traps = stumbles.find((r) => r.kind === 'troll_bait_trap')?.n ?? 0;
  const halted = files.read('halt') !== null;
  const composureScore = clamp((game.hearts.current / game.hearts.max) * 100 - warnings * 10 - traps * 5 - (halted ? 30 : 0));
  const trustAndComposure = pillar(
    'trust_and_composure',
    'Trust and Composure',
    composureScore,
    `${game.hearts.current} of ${game.hearts.max} hearts, ${warnings} pace warnings, ${traps} bait traps${halted ? ', halt file active' : ''}`,
    halted ? 'Read the halt file, wait, and clear it before anything else.' : 'Never take the bait. Spar calm or walk away.',
  );

  // 6. Profile coherence: a recent audit plus the stored export-profile measured against the mission.
  const auditedAt = game.profileAuditedAt;
  const auditAgeDays = auditedAt === null ? null : (now.getTime() - new Date(auditedAt).getTime()) / dayMs;
  const auditScore = auditAgeDays === null ? 0 : auditAgeDays <= 7 ? 50 : auditAgeDays <= 30 ? 30 : 10;
  const exportProfile = readDoc<{ headline?: string; summary?: string }>(config, 'export-profile', () => ({}));
  const coherence = auditProfileCoherence({ headline: exportProfile.headline, summary: exportProfile.summary }, missionTerms.length > 0 ? mission : {});
  const coherenceScore = auditScore + (exportProfile.headline !== undefined || exportProfile.summary !== undefined ? Math.round(coherence.score / 2) : 0);
  const profileCoherence = pillar(
    'profile_coherence',
    'Profile Coherence',
    coherenceScore,
    `${auditedAt === null ? 'never audited' : `audited ${Math.floor(auditAgeDays ?? 0)} days ago`}, profile coherence ${coherence.score}`,
    auditedAt === null ? 'Run the profile audit at the Top Voice Lighthouse once this week.' : 'Refresh the audit weekly and align the headline with the mission.',
  );

  const pillars = [originalVoice, nicheAuthority, sustainableCadence, conversationDepth, trustAndComposure, profileCoherence];
  const overall = clamp(pillars.reduce((sum, p) => sum + p.score, 0) / pillars.length);
  const tier = overall < 25 ? 'Spark' : overall < 50 ? 'Rising' : overall < 75 ? 'Contender' : 'Top Voice Pace';
  const lowest = [...pillars].sort((a, b) => a.score - b.score)[0];
  return {
    overall,
    tier,
    quarter: `${now.getUTCFullYear()}-Q${Math.floor(now.getUTCMonth() / 3) + 1}`,
    disclaimer: TOP_VOICE_DISCLAIMER,
    pillars,
    topAction: lowest.nextStep,
  };
}
