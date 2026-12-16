// SPDX-License-Identifier: Apache-2.0
// The Lightbringer's Codex: six concise 60-second playbooks mapped to the seven realm regions.
// Pure data and lookup helpers with zero static node:* imports so Cloudflare Workers bundle it unchanged.
import { LinkError } from './errors.ts';
import type { RegionId } from './game.ts';

export type GuideId =
  | 'lightbringers_code'
  | 'hooks_and_saves'
  | 'slaying_trolls'
  | 'warm_allies'
  | 'safe_pace_terms'
  | 'pairing_ai_companion';

export interface CodexGuide {
  id: GuideId;
  title: string;
  region: RegionId;
  readSeconds: number;
  summary: string;
  steps: readonly string[];
  checklist: readonly string[];
  takeaway: string;
}

export const CODEX_GUIDES: readonly CodexGuide[] = [
  {
    id: 'lightbringers_code',
    title: "The Lightbringer's Code",
    region: 'top_voice_lighthouse',
    readSeconds: 60,
    summary: 'Ship verified proof, hold a steady 2 to 4 beacons a week, and build real trust instead of vanity noise.',
    steps: [
      'Lead with lived work: share shipped artifacts, measured results, or concrete tradeoffs from your own projects.',
      'Score every draft with post_analyze until the verdict is ready and generic AI filler is gone.',
      'Keep the Weekly Cadence Flame lit at 2 to 4 beacons per ISO week; rest days never break your streak.',
      'Log real-world outcomes (replies, referrals, booked talks) at Top Voice Lighthouse so quality stays visible.',
    ],
    checklist: [
      'Every number in the draft is verified or labeled as a goal',
      'Zero hollow engagement bait or invented claims',
      'Human reads exact text and clicks Publish in the approval dialog',
    ],
    takeaway: 'Consistent proof beats daily noise: two honest beacons a week keep the lighthouse bright.',
  },
  {
    id: 'hooks_and_saves',
    title: 'Hooks, Saves, and the Golden Hour',
    region: 'founders_forge',
    readSeconds: 60,
    summary: 'Earn bookmarks in the first two lines, then stay present during the 90-minute Golden Hour after publishing.',
    steps: [
      'Open line 1 with one concrete contrast, benchmark, or lesson before the fold.',
      'Include compact reference tables, checklists, or 5-slide carousels that readers save for later.',
      'After post_publish opens the 90-minute Golden Hour, answer early comments in the ravine for bonus Renown and heart recovery.',
    ],
    checklist: [
      'First two lines state clearly who benefits and what changed',
      'Post delivers one reusable artifact or framework worth saving',
      '15 minutes reserved after publishing to reply to early readers',
    ],
    takeaway: 'Sharp hooks earn attention, useful artifacts earn saves, and Golden Hour replies build community.',
  },
  {
    id: 'slaying_trolls',
    title: 'Slaying Trolls in the Ravine',
    region: 'trolls_ravine',
    readSeconds: 60,
    summary: 'Decode subtext, verify facts, and disarm bad-faith bait without feeding spirals or losing a heart.',
    steps: [
      'Run comment_analyze with postContext and knownFacts to decode intent, check facts, and select a calm rebuttal angle.',
      'Spot troll bait traps: hostile absolutes, personal jabs, or off-topic provocations meant to derail your thread.',
      'Write crisp, fact-grounded wit for silent readers watching the thread, or skip and hide noise instead of arguing.',
    ],
    checklist: [
      'Intent decoded before drafting a reply',
      'Every factual claim checked against known sources',
      'Exact reply approved by the member before comment_create',
    ],
    takeaway: 'Reply for thoughtful onlookers, never to win an argument with bad-faith bait.',
  },
  {
    id: 'warm_allies',
    title: 'Warm Allies Over Cold Pitching',
    region: 'bridge_of_allies',
    readSeconds: 60,
    summary: 'Reconnect with peers who already know your work from your own LinkedIn export, with zero scraping.',
    steps: [
      'Load your local LinkedIn data archive with archive_load (Connections.csv and messages.csv).',
      'Call people_suggest to rank mission-aligned allies by shared context and conversation depth.',
      'Send a specific human catch-up note yourself, then mark ally, contacted, or skipped via people_mark.',
    ],
    checklist: [
      'Data comes strictly from your own local export',
      'Catch-up message cites real shared work or history',
      'Zero automated mass invites or cold pitch templates',
    ],
    takeaway: 'One genuine check-in with an existing ally beats a hundred cold outreach blasts.',
  },
  {
    id: 'safe_pace_terms',
    title: 'Safe Pace, Caps, and Platform Terms',
    region: 'guild_citadel',
    readSeconds: 60,
    summary: 'Respect daily pace caps, isolate Keychain credentials, and halt immediately on any platform warning.',
    steps: [
      'Warm up gradually: 25 actions/day on days 1 to 3, 50/day on days 4 to 7, and 80/day from day 8 with 15 to 45s random gaps.',
      'Read only the single visible card or page you opened; never crawl profiles or automate background clicks.',
      'On any CAPTCHA, checkpoint, or rate warning, log a warning immediately so the shared halt file stops all writes.',
    ],
    checklist: [
      'LINKEDIN_ACCESS_TOKEN stays in Keychain or host app, never in server env',
      'Every publish and comment passes explicit human approval',
      'Daily and sitting caps verified before any cleanup or group review',
    ],
    takeaway: 'Account longevity comes first: steady human-paced stewardship keeps your realm safe.',
  },
  {
    id: 'pairing_ai_companion',
    title: 'Pairing Your AI Companion',
    region: 'whispering_inbox',
    readSeconds: 60,
    summary: 'Connect Linken over standard MCP using a documented host route and verify the selected installed artifact.',
    steps: [
      'Choose your host from AI_HOSTS and use its documented CLI, JSON, YAML, or deeplink recipe from buildHostRecipes. Recipe and schema checks are not buyer-host proof.',
      'Run linken_status to confirm connection health and load your voice guide (voice.md) and mission context (mission.json).',
      'Rehearse one full flow with LINKEN_DRY_RUN=1 before your first live post so every gate is familiar.',
    ],
    checklist: [
      'Use the source, installed, or verified published-version command in docs/setup-hosts.md, or the MCP URL for a deployment you control',
      'Voice guide and mission file reviewed in LINKEN_HOME',
      'Dry-run rehearsal completed with zero live network writes',
    ],
    takeaway: 'Any MCP host becomes a safe LinkedIn companion when tokens stay isolated and humans hold the Publish key.',
  },
];

function cloneGuide(guide: CodexGuide): CodexGuide {
  return {
    ...guide,
    steps: [...guide.steps],
    checklist: [...guide.checklist],
  };
}

/** Returns all six Lightbringer's Codex playbooks. */
export function listGuides(): CodexGuide[] {
  return CODEX_GUIDES.map(cloneGuide);
}

/** Returns one playbook by id, throwing a LinkError when the id is unknown. */
export function getGuide(id: string): CodexGuide {
  const found = CODEX_GUIDES.find((guide) => guide.id === id);
  if (!found) {
    throw new LinkError(`Unknown guide "${id}". Pick one of: ${CODEX_GUIDES.map((g) => g.id).join(', ')}.`);
  }
  return cloneGuide(found);
}
