// SPDX-License-Identifier: Apache-2.0
// Pure RPG mechanics for the Linken 3D HUD: 5-archetype Troll Combat moves, Hookshot URL extraction,
// Overworld 5-pillar compass, and strictly local LINKEN_HOME/post-log.json outcome tracking.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CommentAnalysis, MissionProfile } from './analyze.ts';
import { LinkError } from './core.ts';

export type TrollArchetypeId = 'spam_bot' | 'bad_faith_bait' | 'skeptic_claim' | 'drive_by_cynic' | 'allied_signal';

export interface TrollMove {
  id: string;
  label: string;
  hpDelta: number;
  heartDelta: number;
  trap: boolean;
  reply: string;
  note: string;
}

export interface TrollEncounter {
  archetypeId: TrollArchetypeId;
  archetypeName: string;
  bossHp: number;
  moves: TrollMove[];
}

export interface PostLogEntry {
  time: string;
  title: string;
  pillar: string;
  impressions: number;
  comments: number;
  reactions: number;
  rareDrop: boolean;
}

export interface PostLogState {
  entries: PostLogEntry[];
  summary: { posts: number; impressions: number; comments: number; reactions: number; rareDrops: number };
}

const DEFAULT_PILLARS = ['Build Proof', 'Customer Wins', 'Triage Field Notes', 'Craft & Benchmarks', 'Open Questions'];
const ARCHETYPES: Record<string, { id: TrollArchetypeId; name: string }> = {
  spam: { id: 'spam_bot', name: 'Drive-By Spammer' },
  troll: { id: 'bad_faith_bait', name: 'Bad-Faith Baiter' },
  objection: { id: 'skeptic_claim', name: 'Absolutist Skeptic' },
  claim: { id: 'drive_by_cynic', name: 'Unverified Challenger' },
};

const mkMove = (id: string, label: string, hpDelta: number, heartDelta: number, trap: boolean, reply: string, note: string): TrollMove =>
  ({ id, label, hpDelta, heartDelta, trap, reply, note });

/** Generates turn-based Troll Combat moves with Heart bait guards and copyable voice-safe replies. */
export function buildTrollEncounter(analysis: CommentAnalysis, knownFacts: string[] = []): TrollEncounter {
  const { id, name } = ARCHETYPES[analysis.intent.kind] ?? { id: 'allied_signal' as const, name: 'Allied Signal' };
  const fact = knownFacts[0] || analysis.rebuttalStrategy.missionAngles[0] || 'our local test run metrics';
  if (id === 'allied_signal') {
    return {
      archetypeId: id, archetypeName: name, bossHp: 60,
      moves: [
        mkMove('amplify', 'Amplify Ally (-60 HP, +1 Heart)', -60, 1, false,
          `Appreciate you adding that nuance. The detail around ${fact} matches what we saw too.`,
          'Reward genuine discussion under 2 hours for the Elixir bonus.'),
        mkMove('question', 'Follow-Up Question (-40 HP)', -40, 0, false,
          'Curious what held up best on your side when you tested that flow?',
          'Extends thread depth without lecturing.'),
      ],
    };
  }
  const weakReply = id === 'spam_bot' ? '' : `Fair pushback. In our check, ${fact} showed the constraint is smaller than it looks. What threshold convinced your team?`;
  return {
    archetypeId: id, archetypeName: name, bossHp: 100,
    moves: [
      mkMove('weak_point', id === 'spam_bot' ? 'Mute & Archive (-100 HP)' : 'Data Pivot (-65 HP Weak Point)', id === 'spam_bot' ? -100 : -65, 0, false,
        weakReply, id === 'spam_bot' ? 'Never reply publicly to promo spam.' : 'Calm fact + genuine question disarms trolls publicly.'),
      mkMove('boundary', 'Dry Wit Boundary (-45 HP)', -45, 0, false,
        `Different constraints here: ${fact} kept the blast radius tiny. Happy to compare notes.`,
        'One dry sentence leaves no handle to argue with.'),
      mkMove('bait_trap', 'Angry clapback (-10 HP, -1 Heart Trap)', -10, -1, true,
        'You clearly have no idea how this actually works.',
        'Bait trap: defensive hostility feeds thread trolls and drains Hearts.'),
    ],
  };
}

/** Moves external URLs from a post body into a clean first comment payload (Hookshot). */
export function extractHookshotUrls(text: string): { cleanedText: string; firstComment: string; urls: string[] } {
  const urls = [...new Set(text.match(/https?:\/\/[^\s<>()]+/gi) ?? [])];
  const cleanedText = text
    .replace(/https?:\/\/[^\s<>()]+/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { cleanedText, firstComment: urls.length ? `Links mentioned above:\n${urls.join('\n')}` : '', urls };
}

/** Derives 5 weekly mission pillars for the Overworld Compass from MissionProfile. */
export function buildCompassPillars(mission: MissionProfile): string[] {
  const arr = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : []);
  return [...arr(mission.products), ...arr(mission.keywords), ...DEFAULT_PILLARS].slice(0, 5);
}

function summarizeEntries(entries: PostLogEntry[]): PostLogState['summary'] {
  return entries.reduce(
    (acc, e) => ({
      posts: acc.posts + 1,
      impressions: acc.impressions + (Number(e.impressions) || 0),
      comments: acc.comments + (Number(e.comments) || 0),
      reactions: acc.reactions + (Number(e.reactions) || 0),
      rareDrops: acc.rareDrops + (e.rareDrop ? 1 : 0),
    }),
    { posts: 0, impressions: 0, comments: 0, reactions: 0, rareDrops: 0 },
  );
}

/** Reads local Outcome Ledger entries strictly from LINKEN_HOME/post-log.json. */
export function readOutcomeLedger(home: string): PostLogState {
  const file = join(home, 'post-log.json');
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    const entries = Array.isArray(parsed) ? (parsed as PostLogEntry[]) : [];
    return { entries, summary: summarizeEntries(entries) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { entries: [], summary: summarizeEntries([]) };
    throw new LinkError(`Could not read ${file}: please fix or remove corrupt post-log.json.`, 400);
  }
}

/** Appends a single outcome record to LINKEN_HOME/post-log.json with 0600 permissions. */
export function appendOutcomeLedger(
  home: string,
  input: { title?: string; pillar?: string; impressions?: number; comments?: number; reactions?: number },
): PostLogState {
  const num = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));
  const impressions = num(input.impressions);
  const comments = num(input.comments);
  const reactions = num(input.reactions);
  const entry: PostLogEntry = {
    time: new Date().toISOString().slice(0, 10),
    title: String(input.title || 'Post Outcome').trim().slice(0, 80),
    pillar: String(input.pillar || DEFAULT_PILLARS[0]).trim().slice(0, 40),
    impressions, comments, reactions,
    rareDrop: comments >= 3 || impressions >= 500 || reactions >= 15,
  };
  const next = [entry, ...readOutcomeLedger(home).entries].slice(0, 50);
  const file = join(home, 'post-log.json');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return { entries: next, summary: summarizeEntries(next) };
}
