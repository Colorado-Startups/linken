// SPDX-License-Identifier: Apache-2.0
// Pure RPG mechanics for the Linken 3D HUD: 5-archetype Troll Combat moves, Hookshot URL extraction,
// Overworld 5-pillar compass, and strictly local outcome tracking in the post-log record of LINKEN_HOME/linken.db.
import type { CommentAnalysis, MissionProfile } from './analyze.ts';
import { LinkError } from './core.ts';
import { readDoc, writeDoc, type StateConfig } from './state.ts';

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
  bossPortrait?: string;
  bossTitle?: string;
  weakPointHint?: string;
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
const BOSSES: Record<TrollArchetypeId, { name: string; portrait: string; title: string; hint: string }> = {
  spam_bot: { name: 'Link-Drop Goblin', portrait: 'boss-goblin.webp', title: 'Hoarder of the Link Pile', hint: 'Mute and archive: never feed it a public reply.' },
  bad_faith_bait: { name: 'Rage-Bait Ogre', portrait: 'boss-ogre.webp', title: 'Brute of the Bad-Faith Swamp', hint: 'It starves on calm. One dry sentence, no handles.' },
  skeptic_claim: { name: 'Well-Actually Golem', portrait: 'boss-golem.webp', title: 'Keeper of Footnotes', hint: 'Crack it with one primary source and a genuine question.' },
  drive_by_cynic: { name: 'Fake-Stat Phantom', portrait: 'boss-phantom.webp', title: 'Weaver of Unsourced Numbers', hint: 'Ask for the source. Phantoms vanish when named.' },
  allied_signal: { name: 'Rogue Ally Scout', portrait: 'boss-ally.webp', title: 'Friend in Deep Cover', hint: 'Amplify fast: reward genuine signal inside the Golden Hour.' },
};

const ARCHETYPES: Record<string, { id: TrollArchetypeId }> = {
  spam: { id: 'spam_bot' },
  troll: { id: 'bad_faith_bait' },
  objection: { id: 'skeptic_claim' },
  claim: { id: 'drive_by_cynic' },
};

const mkMove = (id: string, label: string, hpDelta: number, heartDelta: number, trap: boolean, reply: string, note: string): TrollMove =>
  ({ id, label, hpDelta, heartDelta, trap, reply, note });

/** Generates turn-based Troll Combat moves with Heart bait guards and copyable voice-safe replies. */
export function buildTrollEncounter(analysis: CommentAnalysis, knownFacts: string[] = []): TrollEncounter {
  const { id } = ARCHETYPES[analysis.intent.kind] ?? { id: 'allied_signal' as const };
  const boss = BOSSES[id];
  const fact = knownFacts[0] || analysis.rebuttalStrategy.missionAngles[0] || 'our local test run metrics';
  if (id === 'allied_signal') {
    return {
      archetypeId: id, archetypeName: boss.name, bossHp: 60, bossPortrait: boss.portrait, bossTitle: boss.title, weakPointHint: boss.hint,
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
    archetypeId: id, archetypeName: boss.name, bossHp: 100, bossPortrait: boss.portrait, bossTitle: boss.title, weakPointHint: boss.hint,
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

/** Reads the local Outcome Ledger entries from the post-log document. */
export function readOutcomeLedger(config: StateConfig): PostLogState {
  const parsed = readDoc<unknown>(config, 'post-log', () => []);
  const entries = Array.isArray(parsed) ? (parsed as PostLogEntry[]) : [];
  return { entries, summary: summarizeEntries(entries) };
}

/** Adds one outcome record to the post-log document, newest first, keeping 50. */
export function appendOutcomeLedger(
  config: StateConfig,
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
  const next = [entry, ...readOutcomeLedger(config).entries].slice(0, 50);
  writeDoc(config, 'post-log', next);
  return { entries: next, summary: summarizeEntries(next) };
}

/** One fictional practice comment per boss archetype, for Troll Arena sparring. Every author is fictional. */
export const SPARRING_ENCOUNTERS: readonly {
  id: string;
  archetypeId: TrollArchetypeId;
  author: string;
  role: string;
  comment: string;
  postContext: string;
  knownFacts: string[];
}[] = [
  {
    id: 'spar_goblin',
    archetypeId: 'spam_bot',
    author: 'Riko Vane',
    role: 'Growth Hacker at BuzzFunnel',
    comment: 'Great post! DM me on whatsapp for guaranteed returns, crypto signal inside.',
    postContext: 'A founder field note about shipping a small robotics pilot.',
    knownFacts: ['The pilot shipped to 3 small factories in Q4.'],
  },
  {
    id: 'spar_ogre',
    archetypeId: 'bad_faith_bait',
    author: 'Marta Krill',
    role: 'Self-described realist',
    comment: 'This is total garbage. You have zero clue how real factories work, and your toy robots are a scam.',
    postContext: 'A founder field note about shipping a small robotics pilot.',
    knownFacts: ['The pilot shipped to 3 small factories in Q4.', 'Every pilot line still runs today.'],
  },
  {
    id: 'spar_golem',
    archetypeId: 'skeptic_claim',
    author: 'Devon Aldous',
    role: 'Principal Engineer at HexaWorks',
    comment: 'I disagree. Local-first control is wrong for anything past a hobby line, full stop.',
    postContext: 'A founder field note about shipping a small robotics pilot.',
    knownFacts: ['Local control held 99.9% uptime across the 3 pilot factories.'],
  },
  {
    id: 'spar_phantom',
    archetypeId: 'drive_by_cynic',
    author: 'Petra Lonnic',
    role: 'Industry watcher',
    comment: 'Studies show 85% of local automation beats nothing and causes more downtime than it saves.',
    postContext: 'A founder field note about shipping a small robotics pilot.',
    knownFacts: ['Downtime fell 30% in the pilot quarter, measured on the line.'],
  },
  {
    id: 'spar_ally',
    archetypeId: 'allied_signal',
    author: 'Sena Okafor',
    role: 'Founder at Littlebeam Fabrication',
    comment: 'Strong field notes. We ran the same pilot on our line and the results line up, downtime included.',
    postContext: 'A founder field note about shipping a small robotics pilot.',
    knownFacts: ['Downtime fell 30% in the pilot quarter, measured on the line.'],
  },
];

/** The 4 genuine outreach cards of the Bridge of Allies: real conversation starters, zero pitch-slapping. */
export const CONVERSATION_QUEST_CARDS: readonly { id: string; title: string; description: string }[] = [
  { id: 'share_artifact', title: 'Share an Artifact', description: 'Send something you built or measured that is useful to their work, no ask attached.' },
  { id: 'peer_question', title: 'Ask a Peer Question', description: 'Ask one specific question only they can answer, because you actually read their work.' },
  { id: 'celebrate_ship', title: 'Celebrate a Ship', description: 'Congratulate a real launch with one concrete detail you noticed, not a generic well done.' },
  { id: 'warm_intro', title: 'Offer a Warm Intro', description: 'Connect them to someone in your fellowship who genuinely helps their current push.' },
];

/** Drafts the opening line of a genuine outreach card for one ally. Unknown cards are a LinkError. */
export function buildAllyStarter(cardId: string, ally: { name: string; company?: string; position?: string; topic?: string }): string {
  if (!CONVERSATION_QUEST_CARDS.some((c) => c.id === cardId)) {
    throw new LinkError(`Unknown conversation quest card "${cardId}". Pick one of: ${CONVERSATION_QUEST_CARDS.map((c) => c.id).join(', ')}.`);
  }
  const first = ally.name.trim().split(/\s+/)[0] || 'there';
  const where = ally.company ? ` at ${ally.company}` : '';
  const topic = ally.topic ?? 'your current project';
  switch (cardId) {
    case 'share_artifact':
      return `${first}, your work${where} on ${topic} made me finish something I had sitting in drafts: I wrote up exactly what we measured, with the numbers. No ask, just figured it saves you the same week it cost us. Want the file?`;
    case 'peer_question':
      return `${first}, you are one of the few people who has actually run ${topic} in production${where}. What broke first, and what would you check earlier next time?`;
    case 'celebrate_ship':
      return `${first}, saw the launch${where}. The part that impressed me most was how small the surface area stayed. Congratulations, that kind of restraint is rare.`;
    case 'warm_intro':
      return `${first}, a friend of mine works on exactly the ${topic} problem you described${where}. They are good people and sharp. Want me to intro you both?`;
    default:
      return '';
  }
}
