// SPDX-License-Identifier: Apache-2.0
// Pure local API bridge for the Linken Linux desktop Tauri shell (zero HTML sinks, zero dynamic eval, zero Node imports).
// Implements the 3-Adventure Lightbringer's Realm HUD endpoints backed by Tauri state_load/state_save and secret_has.

export const MAX_STATE_BYTES = 128 * 1024;
export const MAX_NOTIFICATIONS = 200;
const MAX_COMPANY_COMMENTS = 200;
const MAX_GROUP_EVENTS = 500;
const UTF8_ENCODER = new TextEncoder();

const utf8ByteLength = (text) => UTF8_ENCODER.encode(text).byteLength;

class StateSizeLimitError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StateSizeLimitError';
  }
}

function capNotifications(list, max = MAX_NOTIFICATIONS) {
  if (!Array.isArray(list) || list.length <= max) return Array.isArray(list) ? list : [];
  let dropCount = list.length - max;
  const keep = new Array(list.length).fill(true);
  for (let i = list.length - 1; i >= 0 && dropCount > 0; i -= 1) {
    if (list[i]?.status !== 'pending') {
      keep[i] = false;
      dropCount -= 1;
    }
  }
  const filtered = list.filter((_, i) => keep[i]);
  return filtered.length > max ? filtered.slice(0, max) : filtered;
}

const HERO_CLASSES = [
  { id: 'beacon_builder', name: 'Beacon Builder', tagline: 'Lights knowledge beacons that guide the realm', focusStat: 'influence' },
  { id: 'town_crier', name: 'Town Crier', tagline: 'Carries the news of the square far and wide', focusStat: 'influence' },
  { id: 'diplomat', name: 'Diplomat', tagline: 'Binds the fellowship one ally at a time', focusStat: 'fellowship' },
  { id: 'troll_slayer', name: 'Troll Slayer', tagline: 'Sparring champion of the ravine', focusStat: 'wit' },
  { id: 'guild_warden', name: 'Guild Warden', tagline: 'Keeps the citadel and its roster in order', focusStat: 'renown' },
];

const REGIONS = [
  { id: 'founders_forge', name: "Founder's Forge", subtitle: 'Where drafts are hammered into beacons', stat: 'influence', x: 18, y: 30 },
  { id: 'public_square', name: 'Public Square', subtitle: 'Where posts meet the realm', stat: 'influence', x: 50, y: 18 },
  { id: 'bridge_of_allies', name: 'Bridge of Allies', subtitle: 'Where fellowship is rekindled', stat: 'fellowship', x: 78, y: 38 },
  { id: 'trolls_ravine', name: "Troll's Ravine", subtitle: 'Where replies are won in the arena', stat: 'wit', x: 30, y: 62 },
  { id: 'whispering_inbox', name: 'Whispering Inbox', subtitle: 'Where waiting voices are answered', stat: 'fellowship', x: 66, y: 58 },
  { id: 'guild_citadel', name: 'Guild Citadel', subtitle: 'Where the network is stewarded', stat: 'renown', x: 84, y: 74 },
  { id: 'top_voice_lighthouse', name: 'Top Voice Lighthouse', subtitle: 'Where outcomes shine across the sea', stat: 'renown', x: 44, y: 86 },
];

const GUIDES = [
  { id: 'lightbringers_code', title: "The Lightbringer's Code", region: 'top_voice_lighthouse', readSeconds: 60, summary: 'Ship verified proof, hold a steady 2 to 4 beacons a week, and build real trust instead of vanity noise.', takeaway: 'Consistent proof beats daily noise.' },
  { id: 'hooks_and_saves', title: 'Hooks, Saves, and the Golden Hour', region: 'founders_forge', readSeconds: 60, summary: 'Earn bookmarks in the first two lines and stay present during the 90-minute Golden Hour.', takeaway: 'Sharp hooks earn attention; useful artifacts earn saves.' },
  { id: 'slaying_trolls', title: 'Slaying Trolls in the Ravine', region: 'trolls_ravine', readSeconds: 60, summary: 'Decode subtext, verify facts, and disarm bad-faith bait without feeding spirals.', takeaway: 'Reply for thoughtful onlookers, never to feed bait.' },
  { id: 'warm_allies', title: 'Warm Allies Over Cold Pitching', region: 'bridge_of_allies', readSeconds: 60, summary: 'Reconnect with peers who already know your work from your local export.', takeaway: 'One genuine check-in beats a hundred cold pitches.' },
  { id: 'safe_pace_terms', title: 'Safe Pace, Caps, and Platform Terms', region: 'guild_citadel', readSeconds: 60, summary: 'Respect daily and sitting caps (25/25 on days 1-3), isolate credentials, and halt on warnings.', takeaway: 'Account longevity comes first.' },
  { id: 'pairing_ai_companion', title: 'Pairing Your AI Companion', region: 'public_square', readSeconds: 60, summary: 'Connect your AI desktop host over MCP while keeping your approval gate intact.', takeaway: 'You keep the Publish click.' },
];

const HOSTS = [
  { id: 'claude-desktop', name: 'Claude Desktop', configPath: 'claude_desktop_config.json', stdioConfig: '{\n  "mcpServers": {\n    "linken": { "command": "npx", "args": ["-y", "@colorado-startups/linken"] }\n  }\n}', stdioStep: 'Configure MCP host with LINKEN_HELPER_CMD for live LinkedIn calls.' },
  { id: 'opencode', name: 'OpenCode', configPath: 'opencode.json', stdioConfig: '{\n  "mcp": {\n    "linken": { "type": "local", "command": ["npx", "-y", "@colorado-startups/linken"] }\n  }\n}', stdioStep: 'Pair over stdio using LINKEN_HELPER_CMD for live calls.' },
];

const BOSSES = {
  spam_bot: { name: 'Link-Drop Goblin', portrait: 'boss-goblin.webp', hp: 100, move: 'mute_archive' },
  bad_faith_bait: { name: 'Rage-Bait Ogre', portrait: 'boss-ogre.webp', hp: 100, move: 'dry_boundary' },
  skeptic_claim: { name: 'Well-Actually Golem', portrait: 'boss-golem.webp', hp: 100, move: 'data_pivot' },
  drive_by_cynic: { name: 'Fake-Stat Phantom', portrait: 'boss-phantom.webp', hp: 100, move: 'ask_source' },
  allied_signal: { name: 'Rogue Ally Scout', portrait: 'boss-ally.webp', hp: 60, move: 'amplify' },
};

const QUEST_DEFS = [
  { id: 'daily_beacon', title: 'Light a Knowledge Beacon', description: 'Polish a draft to ready or publish one post', target: 1 },
  { id: 'daily_engage', title: 'Keep Conversations Alive', description: 'Reply, clear inbox leads, or spar in Troll Arena', target: 2 },
  { id: 'daily_ally', title: 'Grow the Fellowship', description: 'Rekindle an ally or steward your network cap', target: 1 },
];

const DEFAULT_PILLARS = ['Build Proof', 'Open Hardware', 'Local-First Tools', 'Warm Intros', 'Colorado Wins'];
const xpForLevel = (lvl) => (lvl <= 1 ? 0 : 50 * (lvl - 1) * lvl);
const titleForLevel = (lvl) => (lvl >= 30 ? 'Grand Lightbringer' : lvl >= 20 ? 'Realm Luminary' : lvl >= 15 ? 'Truth Weaver' : lvl >= 10 ? 'Beacon Knight' : lvl >= 5 ? 'Trail Guide' : lvl >= 3 ? 'Lantern Scout' : 'Spark Apprentice');
const levelFromXp = (xp) => {
  let level = 1;
  while (xpForLevel(level + 1) <= xp) level += 1;
  const floor = xpForLevel(level);
  const next = xpForLevel(level + 1);
  return { level, title: titleForLevel(level), xp, nextLevelXp: next, levelProgressPct: Math.round(((xp - floor) / (next - floor)) * 100) };
};
const todayStr = () => new Date().toISOString().slice(0, 10);
const parseBody = (raw) => {
  if (!raw) return {};
  try {
    const p = JSON.parse(raw);
    return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  } catch {
    return {};
  }
};
const ok = (data) => ({ status: 200, data });
const err = (status, message) => ({ status, data: { error: message } });

function createDefaultState() {
  return {
    workspace: '',
    halted: false,
    game: {
      class: 'beacon_builder',
      xp: 0,
      hearts: 5,
      guidesDone: [],
      stats: { influence: 0, renown: 0, fellowship: 0, wit: 0 },
      quests: { daily_beacon: { progress: 0, claimed: false }, daily_engage: { progress: 0, claimed: false }, daily_ally: { progress: 0, claimed: false } },
      beacons: 0,
      goldenHourUntil: null,
      profileAuditedAt: null,
    },
    postLog: [],
    notifications: [
      { id: 'n-1', kind: 'comment', signal: 'elf', priority: 9, actor: 'Sam Rivera', text: 'Tested the local build and startup stayed crisp.', url: 'https://www.linkedin.com/feed/', date: todayStr(), status: 'pending' },
      { id: 'n-2', kind: 'mention', signal: 'signal', priority: 7, actor: 'Alex Chen', text: 'Mentioned local-first checks in a builder roundup.', url: 'https://www.linkedin.com/feed/', date: todayStr(), status: 'pending' },
    ],
    replies: [
      { id: 'r-1', link: 'https://www.linkedin.com/feed/', comment: { author_name: 'Maya Patel', text: 'How did the offline fallback behave under load?' }, status: 'pending' },
    ],
    inbox: [
      { id: 'thr-1', title: 'Local Build Notes', with: ['Jordan Lee'], link: 'https://www.linkedin.com/messaging/', messages: [{ text: 'Would love to compare notes on local checks this week.' }], triage: { cat: 'mission_lead', risk: 'none', move: 'reply' }, status: 'pending' },
      { id: 'thr-2', title: 'Guaranteed Leads', with: ['Growth Bot'], link: 'https://www.linkedin.com/messaging/', messages: [{ text: 'DM me on WhatsApp for guaranteed crypto signal leads.' }], triage: { cat: 'spam', risk: 'misleading', move: 'skip' }, status: 'pending' },
    ],
    connections: [
      { name: 'Sam Rivera', position: 'Hardware Engineer', company: 'Front Range Shop', tier: 'KEEP', reason: 'local builder', url: 'https://www.linkedin.com/feed/#sample-sam-rivera' },
      { name: 'Devon Brooks', position: 'Cold Outbound Rep', company: 'Mass Leads Co', tier: 'REVIEW', reason: 'check relevance', url: 'https://www.linkedin.com/feed/#sample-devon-brooks' },
    ],
    allies: [
      { name: 'Sam Rivera', position: 'Hardware Engineer', company: 'Front Range Shop', score: 92, reasons: ['shared craft', 'local builder'], valueTier: 'HIGH' },
    ],
    company: {
      pages: [
        { slug: 'colorado-builders', name: 'Colorado Builders (Sample)', urn: 'sample-org-1', pillars: ['local autonomy', 'open proof', 'craft'], mode: 'guided', url: 'https://www.linkedin.com/feed/' },
      ],
      comments: { 'colorado-builders': [{ id: 'cc-1', author_name: 'Casey Wu', text: 'Do you publish the reproducible checklist too?', status: 'pending' }] },
      analytics: {},
    },
    groups: {
      list: [{ slug: 'front-range-builders', name: 'Front Range Builders (Sample)', url: 'https://www.linkedin.com/feed/', places: ['Colorado', 'Boulder', 'Denver'], mission: ['robotics', 'open source', 'local'], community: ['builder', 'founder', 'hardware'], min_mutuals_trust: 5 }],
      events: [],
    },
  };
}

const asArr = (val, fallback) => (Array.isArray(val) ? val : fallback);
const isSafeKey = (k) => typeof k === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(k) && !['__proto__', 'constructor', 'prototype'].includes(k);

function mergeState(raw) {
  const base = createDefaultState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const gRaw = raw.game && typeof raw.game === 'object' && !Array.isArray(raw.game) ? raw.game : {};
  const cRaw = raw.company && typeof raw.company === 'object' && !Array.isArray(raw.company) ? raw.company : {};
  const grRaw = raw.groups && typeof raw.groups === 'object' && !Array.isArray(raw.groups) ? raw.groups : {};
  const comments = { ...base.company.comments };
  if (cRaw.comments && typeof cRaw.comments === 'object' && !Array.isArray(cRaw.comments)) {
    for (const [k, v] of Object.entries(cRaw.comments)) if (isSafeKey(k) && Array.isArray(v)) comments[k] = v.slice(0, MAX_COMPANY_COMMENTS);
  }
  const analytics = { ...base.company.analytics };
  if (cRaw.analytics && typeof cRaw.analytics === 'object' && !Array.isArray(cRaw.analytics)) {
    for (const [k, v] of Object.entries(cRaw.analytics)) if (isSafeKey(k) && v && typeof v === 'object') analytics[k] = v;
  }
  return {
    ...base,
    workspace: typeof raw.workspace === 'string' ? raw.workspace : base.workspace,
    halted: Boolean(raw.halted),
    game: {
      ...base.game,
      ...gRaw,
      guidesDone: asArr(gRaw.guidesDone, base.game.guidesDone),
      stats: { ...base.game.stats, ...(gRaw.stats && typeof gRaw.stats === 'object' ? gRaw.stats : {}) },
      quests: { ...base.game.quests, ...(gRaw.quests && typeof gRaw.quests === 'object' ? gRaw.quests : {}) },
    },
    postLog: asArr(raw.postLog, base.postLog),
    notifications: capNotifications(asArr(raw.notifications, base.notifications)),
    replies: asArr(raw.replies, base.replies),
    inbox: asArr(raw.inbox, base.inbox),
    connections: asArr(raw.connections, base.connections),
    allies: asArr(raw.allies, base.allies),
    company: { ...base.company, pages: asArr(cRaw.pages, base.company.pages), comments, analytics },
    groups: { ...base.groups, list: asArr(grRaw.list, base.groups.list), events: asArr(grRaw.events, base.groups.events).slice(-MAX_GROUP_EVENTS) },
  };
}

function summarizePostLog(entries) {
  return entries.reduce(
    (acc, e) => ({ posts: acc.posts + 1, impressions: acc.impressions + (Number(e.impressions) || 0), comments: acc.comments + (Number(e.comments) || 0), reactions: acc.reactions + (Number(e.reactions) || 0), rareDrops: acc.rareDrops + (e.rareDrop ? 1 : 0) }),
    { posts: 0, impressions: 0, comments: 0, reactions: 0, rareDrops: 0 },
  );
}

function scoreDraft(text, goal = '', pillars = DEFAULT_PILLARS) {
  const trimmed = String(text || '').trim();
  const hook = trimmed.split('\n').map((l) => l.trim()).find(Boolean) || '';
  const hookOk = hook.length >= 15 && hook.length <= 140;
  const hasNum = /\d/.test(trimmed);
  const hasQ = /\?/.test(trimmed);
  const lower = trimmed.toLowerCase();
  const matched = pillars.filter((p) => p && lower.includes(p.toLowerCase()));
  const goalHit = goal.trim() && lower.includes(goal.trim().toLowerCase().split(/\s+/)[0]);
  const score = Math.min(100, 48 + (hookOk ? 20 : 0) + (hasNum ? 14 : 0) + (hasQ ? 10 : 0) + (matched.length || goalHit ? 8 : 0));
  const verdict = score >= 75 ? 'ready' : score >= 55 ? 'tighten' : 'rework';
  const suggestions = [];
  if (!hookOk) suggestions.push('Keep line 1 between 15 and 140 chars.');
  if (!hasNum) suggestions.push('Add one measured number or concrete artifact.');
  if (!hasQ) suggestions.push('Close with one genuine question.');
  return {
    verdict,
    score,
    breakdown: { humanVoice: Math.min(100, 62 + (trimmed.includes('\u2014') ? -15 : 22)), witAndDryness: Math.min(100, 58 + (trimmed.length < 1800 ? 20 : 8)), resonanceAndDiscussion: hasQ ? 88 : 54, missionAlignment: matched.length || goalHit ? 86 : 60 },
    dwellAndSaves: { score: Math.min(100, 50 + (hookOk ? 20 : 0) + (hasNum ? 15 : 0) + (trimmed.length >= 80 ? 12 : 0)), band: trimmed.length < 800 ? 'quick_hit' : trimmed.length <= 2000 ? 'sweet_spot' : 'deep_essay' },
    pillarAlignment: { score: matched.length ? Math.min(100, 65 + matched.length * 15) : null, matched },
    hookClarity: { dwellScore: hookOk ? 88 : 52 },
    highlights: hasNum ? [{ kind: 'proof', phrase: 'measured metric' }] : [],
    suggestions,
  };
}

function classifyComment(comment, knownFacts = []) {
  const lower = String(comment || '').toLowerCase();
  let id = 'allied_signal';
  let assessment = 'supported';
  if (/whatsapp|telegram|crypto|guaranteed|dm me|backlinks/.test(lower)) { id = 'spam_bot'; assessment = 'misleading'; }
  else if (/garbage|clueless|stupid|scam|trash/.test(lower)) { id = 'bad_faith_bait'; assessment = 'misleading'; }
  else if (/\d+%\s*of|independent benchmarks|always win|prove/.test(lower)) { id = 'drive_by_cynic'; assessment = 'misinformation'; }
  else if (/disagree|never work|fail/.test(lower)) { id = 'skeptic_claim'; assessment = 'opinion'; }
  const b = BOSSES[id];
  const fact = knownFacts[0] || 'our verified local test check';
  const moves = id === 'allied_signal'
    ? [{ id: 'amplify', label: 'Amplify Ally', hpDelta: -60, heartDelta: 1, trap: false, reply: `Appreciate the question. ${fact} held steady in our check.`, note: 'Reward genuine signal during the Golden Hour.' }]
    : [
        { id: b.move, label: id === 'spam_bot' ? 'Mute & Archive' : 'Data Pivot', hpDelta: id === 'spam_bot' ? -100 : -65, heartDelta: 0, trap: false, reply: id === 'spam_bot' ? '' : `Fair pushback. In our check, ${fact} bounded the risk. What convinced your team?`, note: id === 'spam_bot' ? 'Never feed spam publicly.' : 'Calm evidence disarms bad-faith noise.' },
        { id: 'boundary', label: 'Dry Wit Boundary', hpDelta: -45, heartDelta: 0, trap: false, reply: `Different constraints here: ${fact}. Happy to compare notes.`, note: 'Keep one calm boundary.' },
        { id: 'bait_trap', label: 'Angry clapback (-1 Heart Trap)', hpDelta: -10, heartDelta: -1, trap: true, reply: 'You clearly have no clue.', note: 'Bait trap drains Hearts.' },
      ];
  return {
    factCheck: { assessment, signals: [id] },
    rebuttalStrategy: { recommendedMove: b.move, missionAngles: knownFacts.length ? knownFacts : ['local-first verification'] },
    trollCombat: { archetypeId: id, archetypeName: b.name, bossHp: b.hp, bossPortrait: b.portrait, moves },
  };
}

function hookshotUrls(text) {
  const urls = [...new Set(String(text || '').match(/https?:\/\/[^\s<>()]+/gi) || [])];
  const cleanedText = String(text || '').replace(/https?:\/\/[^\s<>()]+/gi, '').replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n').trim();
  return { cleanedText, firstComment: urls.length ? `Links mentioned above:\n${urls.join('\n')}` : '', urls };
}

function radarFrom(state) {
  const g = state.game;
  const pillars = [
    { name: 'Clarity & Hooks', score: Math.min(100, 20 + g.stats.influence) },
    { name: 'Proof & Artifacts', score: Math.min(100, 15 + state.postLog.length * 15) },
    { name: 'Golden Hour Replies', score: Math.min(100, 15 + g.stats.wit) },
    { name: 'Warm Fellowship', score: Math.min(100, 20 + g.stats.fellowship) },
    { name: 'Safe Stewardship', score: Math.min(100, 30 + g.stats.renown) },
    { name: 'Codex Mastery', score: Math.min(100, Math.round((g.guidesDone.length / GUIDES.length) * 100)) },
  ];
  const overall = Math.round(pillars.reduce((s, p) => s + p.score, 0) / pillars.length);
  return { overall, tier: overall >= 75 ? 'Luminary' : overall >= 50 ? 'Beacon' : overall >= 25 ? 'Lantern' : 'Spark', pillars, topAction: g.guidesDone.length ? 'Forge a grounded post' : 'Complete a Codex guide' };
}

function gameStateView(state) {
  const g = state.game;
  const lvl = levelFromXp(g.xp);
  const doneQuestBonus = Object.values(g.quests).filter((q) => q.claimed).length * 4;
  const realmLightPct = Math.min(100, Math.round((g.guidesDone.length / GUIDES.length) * 30 + Math.min(50, g.xp / 4) + doneQuestBonus));
  const untilMs = g.goldenHourUntil ? Date.parse(g.goldenHourUntil) : NaN;
  const minsLeft = Number.isFinite(untilMs) ? Math.max(0, Math.ceil((untilMs - Date.now()) / 60000)) : 0;
  return {
    hero: { ...lvl, class: g.class },
    hearts: { current: g.hearts, max: 5 },
    goldenHour: { active: minsLeft > 0, until: g.goldenHourUntil, minutesLeft: minsLeft },
    cadence: { beacons: g.beacons, targetMin: 2, targetMax: 4, weeklyStreak: g.beacons > 0 ? 1 : 0 },
    realmLightPct,
    guidesDone: [...g.guidesDone],
    regions: REGIONS.map((r) => ({ ...r, lit: realmLightPct > 0 })),
    heroClasses: HERO_CLASSES,
  };
}

function questBoardView(state) {
  return {
    nextBestMove: 'Forge a grounded draft, spar in the Arena, or complete a Codex guide.',
    quests: QUEST_DEFS.map((d) => {
      const q = state.game.quests[d.id] || { progress: 0, claimed: false };
      return { ...d, progress: q.progress, claimed: q.claimed, complete: q.progress >= d.target };
    }),
  };
}

const SITTING_GAP_MS = 30 * 60_000;

function groupPaceView(state) {
  const today = todayStr();
  const capped = state.groups.events
    .filter((e) => e.action === 'declined' || e.action === 'removed')
    .sort((a, b) => (Date.parse(a.time || '') || 0) - (Date.parse(b.time || '') || 0));
  const doneToday = capped.filter((e) => String(e.time || '').slice(0, 10) === today).length;
  let sittingDone = 0;
  let at = Date.now();
  for (let i = capped.length - 1; i >= 0; i -= 1) {
    const ms = Date.parse(capped[i].time || '');
    if (!Number.isFinite(ms) || at - ms >= SITTING_GAP_MS) break;
    sittingDone += 1;
    at = ms;
  }
  return { today: { done: doneToday, cap: 25 }, sitting: { done: sittingDone, cap: 25 }, gap_seconds: [15, 45], halted: Boolean(state.halted) };
}

function bumpQuest(state, id) {
  const q = state.game.quests[id];
  if (q && !q.claimed) q.progress += 1;
}

/** Creates the stateful local desktop HUD API handler for Tauri or Node unit tests. */
export function createDesktopHudApi(deps = {}) {
  const loadState = deps.loadState || (async () => null);
  const saveState = deps.saveState || (async () => {});
  const secretHas = deps.secretHas || (async () => false);
  let state = createDefaultState();
  let corruptWarning = '';
  let readyPromise = null;
  let persistQueue = Promise.resolve();
  const skipSave = (value) => ({ __skipSave: true, value });

  const ensureLoaded = async () => {
    if (!readyPromise) {
      readyPromise = (async () => {
        try {
          const raw = await loadState();
          if (raw && String(raw).trim()) {
            state = mergeState(JSON.parse(raw));
          }
        } catch {
          state = createDefaultState();
          corruptWarning = 'Saved desktop state JSON was unreadable; started in safe recovery mode. Click Reset Local State or delete linken-state.json.';
        }
      })();
    }
    await readyPromise;
  };

  const mutate = (fn) => {
    const run = async () => {
      const prevState = structuredClone(state);
      const prevCorruptWarning = corruptWarning;
      let out;
      try {
        out = fn();
      } catch (e) {
        state = prevState;
        corruptWarning = prevCorruptWarning;
        throw e;
      }
      if (out && typeof out === 'object' && out.__skipSave === true) {
        return out.value;
      }
      const serialized = JSON.stringify(state);
      const byteLength = utf8ByteLength(serialized);
      if (byteLength > MAX_STATE_BYTES) {
        state = prevState;
        corruptWarning = prevCorruptWarning;
        throw new StateSizeLimitError(
          `Desktop state exceeds ${MAX_STATE_BYTES} bytes limit (${byteLength} bytes); change rolled back.`,
        );
      }
      corruptWarning = '';
      try {
        await saveState(serialized);
      } catch (saveErr) {
        state = prevState;
        corruptWarning = prevCorruptWarning;
        throw saveErr;
      }
      return out;
    };
    const next = persistQueue.catch(() => {}).then(run);
    persistQueue = next;
    return next;
  };

  const saveErrorResponse = (e) => {
    if (e instanceof StateSizeLimitError) return err(413, e.message);
    return err(500, `Failed to save local desktop state: ${String(e instanceof Error ? e.message : e)}`);
  };

  const reset = async () => {
    const prevReady = readyPromise;
    try {
      const view = await mutate(() => {
        state = createDefaultState();
        return gameStateView(state);
      });
      readyPromise = Promise.resolve();
      return view;
    } catch (e) {
      readyPromise = prevReady;
      throw e;
    }
  };

  const getSnapshot = async () => {
    await ensureLoaded();
    return structuredClone(state);
  };

  const saveWorkspace = async (note) => {
    await ensureLoaded();
    return mutate(() => {
      state.workspace = String(note || '');
      return state.workspace;
    });
  };

  const reload = async () => {
    await persistQueue.catch(() => {});
    readyPromise = null;
    corruptWarning = '';
    await ensureLoaded();
    return state.workspace || '';
  };

  const handle = async (rawUrl, init = {}) => {
    await ensureLoaded();
    const u = new URL(rawUrl, 'http://127.0.0.1');
    const path = u.pathname;
    const method = (init.method || 'GET').toUpperCase();
    const b = method === 'POST' ? parseBody(init.body) : {};

    if (method === 'GET') {
      if (path === '/api/state') {
        const hasKey = await secretHas('linkedin-token').catch(() => false);
        const warning = corruptWarning || (hasKey ? '' : 'Local Linux desktop mode: store credentials in Vault & Setup for live LinkedIn calls.');
        return ok({
          summary: { loaded: true, halted: Boolean(state.halted), capacity: { limit: 30000, active: state.connections.length, headroom: 30000 - state.connections.length, prune: 0, pct: 0.1 }, queue: state.connections.filter((c) => c.tier === 'REVIEW').length, today: groupPaceView(state).today },
          inbox: { waiting: state.inbox.filter((t) => t.status === 'pending').length },
          replies: { waiting: state.replies.filter((r) => r.status === 'pending').length },
          allies: { totalEligible: state.allies.length, suggestions: state.allies },
          mission: { company: 'Local Desktop Sandbox', mission: 'Build grounded proof behind your Human Publish Gate.', products: ['Linken'], keywords: ['local-first', 'open source'] },
          health: { keychain: { status: hasKey ? 'configured' : 'missing', token_days_left: hasKey ? 60 : null, warning }, voice: { loaded: true, chars: 120 }, dryRun: true, apiVersion: 'desktop' },
          compass: DEFAULT_PILLARS,
          postLog: { entries: state.postLog, summary: summarizePostLog(state.postLog) },
          assets: { png: [], video: [], glb: [] },
        });
      }
      if (path === '/api/post-log') return ok({ entries: state.postLog, summary: summarizePostLog(state.postLog) });
      if (path === '/api/game/state') return ok(gameStateView(state));
      if (path === '/api/game/quests') return ok(questBoardView(state));
      if (path === '/api/game/guides') return ok({ guides: GUIDES, hosts: HOSTS });
      if (path === '/api/game/radar') return ok(radarFrom(state));
      if (path === '/api/replies') {
        const items = state.replies.filter((r) => r.status === 'pending');
        return ok({ waiting: items.length, items });
      }
      if (path === '/api/notifications') {
        const status = u.searchParams.get('status') || 'pending';
        const kind = u.searchParams.get('kind') || '';
        const limit = Math.max(1, Math.min(100, Number(u.searchParams.get('limit')) || 20));
        const offset = Math.max(0, Number(u.searchParams.get('offset')) || 0);
        const filtered = state.notifications.filter((n) => n.status === status && (!kind || n.kind === kind));
        const page = filtered.slice(offset, offset + limit);
        const nextOffset = offset + page.length < filtered.length ? offset + page.length : null;
        const pending = state.notifications.filter((n) => n.status === 'pending').length;
        const done = state.notifications.filter((n) => n.status === 'done').length;
        return ok({ count: filtered.length, offset, nextOffset, items: page, summary: { pending, done, streak_days: done > 0 ? 1 : 0, badge: pending ? 'Watch Active' : 'Clear' } });
      }
      if (path === '/api/inbox') {
        const threads = state.inbox.filter((t) => t.status === 'pending');
        return ok({ waiting: threads.length, threads });
      }
      if (path === '/api/connections') {
        const limit = Math.max(1, Math.min(100, Number(u.searchParams.get('limit')) || 20));
        const offset = Math.max(0, Number(u.searchParams.get('offset')) || 0);
        return ok({ loaded: true, halted: Boolean(state.halted), summary: { halted: Boolean(state.halted), today: groupPaceView(state).today }, total: state.connections.length, rows: state.connections.slice(offset, offset + limit) });
      }
      if (path === '/api/company') return ok({ configured: true, mode: 'guided', pages: state.company.pages });
      if (path === '/api/groups') return ok({ groups: state.groups.list, pace: groupPaceView(state) });
      if (path === '/api/analytics') return ok({ snapshot: {}, outcomes: { entries: state.postLog, summary: summarizePostLog(state.postLog) }, companyAnalytics: state.company.analytics });
      return err(404, `Unknown desktop GET endpoint: ${path}`);
    }

    if (method === 'POST') {
      try {
        if (path === '/api/analyze-post') {
          const text = String(b.text || '');
          if (!text.trim()) return err(400, 'Draft post text is required.');
          const res = scoreDraft(text, String(b.goal || ''));
          if (res.verdict === 'ready') {
            await mutate(() => { state.game.xp += 15; state.game.stats.influence += 10; bumpQuest(state, 'daily_beacon'); });
          }
          return ok(res);
        }
        if (path === '/api/hookshot') return String(b.text || '').trim() ? ok(hookshotUrls(b.text)) : err(400, 'Draft text is required for Hookshot.');
        if (path === '/api/practice-dispatch') {
          const text = String(b.text || '').trim();
          if (!text) return err(400, 'Rehearsal text is required.');
          const target = b.action === 'comment_create' ? '/v2/socialActions/' : '/rest/posts';
          return ok({ dry_run: true, requests: [{ method: 'POST', url: `https://api.linkedin.com${target}` }] });
        }
        if (path === '/api/analyze-comment') {
          if (!String(b.comment || '').trim()) return err(400, 'Comment text is required.');
          return ok(classifyComment(b.comment, Array.isArray(b.knownFacts) ? b.knownFacts : []));
        }
        if (path === '/api/game/act') {
          const action = String(b.action || '');
          return await mutate(() => {
            if (action === 'set_class') state.game.class = String(b.heroClass || 'beacon_builder');
            else if (action === 'complete_guide') {
              const gid = String(b.guideId || '');
              if (!state.game.guidesDone.includes(gid)) { state.game.guidesDone.push(gid); state.game.xp += 25; state.game.stats.renown += 10; }
            } else if (action === 'claim_quest') {
              const qid = String(b.questId || '');
              const def = QUEST_DEFS.find((d) => d.id === qid);
              const q = def && Object.hasOwn(state.game.quests, qid) ? state.game.quests[qid] : null;
              if (!def || !q || q.claimed || q.progress < def.target) return skipSave(err(400, `Quest "${qid}" is not ready to claim.`));
              q.claimed = true;
              state.game.xp += 40;
            } else if (action === 'profile_audit') {
              state.game.profileAuditedAt = new Date().toISOString();
              state.game.xp += 15;
              state.game.stats.renown += 10;
            } else if (action === 'log_outcome') {
              const impressions = Math.max(0, Math.round(Number(b.impressions) || 0));
              const comments = Math.max(0, Math.round(Number(b.comments) || 0));
              const reactions = Math.max(0, Math.round(Number(b.reactions) || 0));
              const rareDrop = comments >= 3 || impressions >= 500 || reactions >= 15;
              const entry = { time: todayStr(), title: String(b.title || 'Post Outcome').slice(0, 80), pillar: String(b.pillar || DEFAULT_PILLARS[0]).slice(0, 40), impressions, comments, reactions, rareDrop };
              state.postLog = [entry, ...state.postLog].slice(0, 50);
              state.game.xp += rareDrop ? 40 : 20;
              return ok({ outcome: entry, summary: summarizePostLog(state.postLog) });
            } else if (action === 'spar_win') { state.game.xp += 20; state.game.stats.wit += 12; bumpQuest(state, 'daily_engage'); }
            else if (action === 'bait_trap') { state.game.hearts = Math.max(0, state.game.hearts - 1); }
            else return skipSave(err(400, `Unsupported game action "${action}".`));
            return ok(gameStateView(state));
          });
        }
        if (path === '/api/post-log') {
          return await mutate(() => {
            const entry = { time: todayStr(), title: String(b.title || 'Post Outcome').slice(0, 80), pillar: String(b.pillar || DEFAULT_PILLARS[0]).slice(0, 40), impressions: Math.max(0, Math.round(Number(b.impressions) || 0)), comments: Math.max(0, Math.round(Number(b.comments) || 0)), reactions: Math.max(0, Math.round(Number(b.reactions) || 0)), rareDrop: false };
            state.postLog = [entry, ...state.postLog].slice(0, 50);
            return ok({ entries: state.postLog, summary: summarizePostLog(state.postLog) });
          });
        }
        if (path === '/api/notifications/add') {
          const items = Array.isArray(b.items) ? b.items : b.text ? [b] : [];
          if (!items.length || items.length > 25) return err(400, 'Provide 1 to 25 notifications.');
          return await mutate(() => {
            const incoming = items.map((it) => ({
              id: `n-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
              kind: String(it.kind || 'other'),
              signal: 'signal',
              priority: 5,
              actor: it.actor ? String(it.actor) : 'Member',
              text: String(it.text || ''),
              url: it.url ? String(it.url) : 'https://www.linkedin.com/feed/',
              date: todayStr(),
              status: 'pending',
            })).reverse();
            state.notifications = capNotifications([...incoming, ...state.notifications]);
            return ok({ added: items.length, deduplicated: 0, pending: state.notifications.filter((n) => n.status === 'pending').length });
          });
        }
        if (path === '/api/notifications/mark') {
          return await mutate(() => {
            const item = state.notifications.find((n) => n.id === String(b.id || ''));
            if (!item) return skipSave(err(404, 'Notification not found.'));
            item.status = String(b.action || 'done');
            if (item.status === 'done') { state.game.xp += 10; state.game.stats.fellowship += 5; bumpQuest(state, 'daily_engage'); }
            return ok({ marked: item.status });
          });
        }
        if (path === '/api/replies/mark') {
          return await mutate(() => {
            const item = state.replies.find((r) => r.id === String(b.id || ''));
            if (!item) return skipSave(err(404, 'Reply item not found.'));
            item.status = String(b.action || 'done');
            if (item.status === 'done') { state.game.xp += 25; bumpQuest(state, 'daily_engage'); }
            return ok({ marked: item.status });
          });
        }
        if (path === '/api/inbox/mark') {
          return await mutate(() => {
            const thr = state.inbox.find((t) => t.id === String(b.thread || ''));
            if (!thr) return skipSave(err(404, 'Inbox thread not found.'));
            thr.status = String(b.action || 'done');
            if (thr.status !== 'skip') { state.game.xp += 15; state.game.stats.fellowship += 6; bumpQuest(state, 'daily_engage'); }
            return ok({ marked: thr.status });
          });
        }
        if (path === '/api/connections/rate') {
          return await mutate(() => {
            if (b.action === 'warning') { state.halted = true; return ok({ halted: true }); }
            if (state.halted) return skipSave(err(400, 'HALT active: connection actions are paused.'));
            const row = state.connections.find((c) => c.url === String(b.url || ''));
            if (row) row.tier = String(b.action || 'keep').toUpperCase();
            bumpQuest(state, 'daily_ally');
            return ok({ marked: String(b.action || 'keep') });
          });
        }
        if (path === '/api/company/analyze') {
          const page = state.company.pages.find((p) => p.slug === b.company) || state.company.pages[0];
          return ok({ ...scoreDraft(b.text, String(b.goal || ''), page?.pillars || DEFAULT_PILLARS), org_scopes_active: false });
        }
        if (path === '/api/company/publish') {
          if (state.halted) return err(400, 'HALT file active: writes are locked.');
          const text = String(b.text || '').trim();
          if (!text) return err(400, 'Post text is required.');
          return ok({ mode: 'guided', published: false, checklist: ['Verify opening hook fits above the fold', 'Confirm proof metric and tone', 'Publish manually on your LinkedIn Company Page'], handoff: { admin_url: 'https://www.linkedin.com/feed/', copy_text: text } });
        }
        if (path === '/api/company/comments') {
          const slug = String(b.company || state.company.pages[0]?.slug || 'default');
          if (!isSafeKey(slug)) return err(400, 'Invalid company slug.');
          const hasAdd = Array.isArray(b.add) && b.add.length > 0;
          const hasMark = Boolean(b.mark_id);
          if (hasAdd || hasMark) {
            return await mutate(() => {
              const list = Object.hasOwn(state.company.comments, slug) ? state.company.comments[slug] : [];
              let nextList = list;
              if (hasAdd) {
                const incoming = b.add.map((c) => ({ id: `cc-${Date.now()}-${Math.floor(Math.random() * 1000)}`, author_name: c.author_name || 'Reader', text: String(c.text || ''), status: 'pending' })).reverse();
                nextList = [...incoming, ...nextList].slice(0, MAX_COMPANY_COMMENTS);
              }
              if (hasMark) {
                const hit = nextList.find((c) => c.id === b.mark_id);
                if (hit) hit.status = String(b.mark_action || 'done');
              }
              state.company.comments[slug] = nextList;
              const pending = nextList.filter((c) => c.status === 'pending');
              return ok({ company: { slug }, remaining: pending.length, items: pending, checklist: ['Guided mode: reply manually on LinkedIn.'] });
            });
          }
          const list = Object.hasOwn(state.company.comments, slug) ? state.company.comments[slug] : [];
          const pending = list.filter((c) => c.status === 'pending');
          return ok({ company: { slug }, remaining: pending.length, items: pending, checklist: ['Guided mode: reply manually on LinkedIn.'] });
        }
        if (path === '/api/groups/check') {
          if (state.halted) return err(400, 'HALT active: group checks are paused.');
          const g = state.groups.list.find((x) => x.slug === b.group) || state.groups.list[0];
          const blob = `${b.headline || ''} ${b.company || ''} ${b.location || ''} ${b.note || ''}`.toLowerCase();
          const placeHits = (g.places || []).filter((w) => blob.includes(w.toLowerCase()));
          const communityHits = (g.community || []).filter((w) => blob.includes(w.toLowerCase()));
          const missionHits = (g.mission || []).filter((w) => blob.includes(w.toLowerCase()));
          const spamHits = ['whatsapp', 'guaranteed', 'dm me', 'crypto'].filter((w) => blob.includes(w));
          const salesHits = ['outbound', 'lead gen', 'offshore staffing'].filter((w) => blob.includes(w));
          const trusted = (Number(b.mutuals) || 0) >= (g.min_mutuals_trust || 5);
          const mode = b.mode === 'member' ? 'member' : 'request';
          let verdict = mode === 'request' ? 'APPROVE' : 'KEEP';
          let reason = 'community or target region matched';
          if (spamHits.length || salesHits.length) { verdict = mode === 'request' ? 'DECLINE' : 'REMOVE'; reason = 'spam or off-topic sales signal'; }
          else if (!placeHits.length && !communityHits.length && !missionHits.length) { verdict = trusted ? (mode === 'member' ? 'KEEP' : 'REVIEW') : 'REVIEW'; reason = trusted ? 'trusted mutual connections met threshold' : 'needs human review'; }
          const p = groupPaceView(state);
          return ok({ group: g.slug, mode, verdict, reason, place_hits: placeHits, community_hits: communityHits, mission_hits: missionHits, sales_hits: salesHits, spam_hits: spamHits, pace_ok: p.today.done < p.today.cap && p.sitting.done < p.sitting.cap, remaining_today: Math.max(0, p.today.cap - p.today.done), remaining_sitting: Math.max(0, p.sitting.cap - p.sitting.done) });
        }
        if (path === '/api/groups/mark') {
          const action = String(b.action || 'skipped');
          return await mutate(() => {
            if (action !== 'warning') {
              if (state.halted) return skipSave(err(400, 'HALT active: group writes are paused.'));
              const p = groupPaceView(state);
              if ((action === 'declined' || action === 'removed') && (p.today.done >= p.today.cap || p.sitting.done >= p.sitting.cap)) {
                return skipSave(err(400, 'Daily or sitting pace cap reached.'));
              }
            }
            state.groups.events = [...state.groups.events, { time: new Date().toISOString(), group: String(b.group || 'default'), action, note: String(b.note || '') }].slice(-MAX_GROUP_EVENTS);
            if (action === 'warning') state.halted = true;
            else if (action !== 'skipped') { state.game.xp += 15; state.game.stats.renown += 6; }
            return ok({ marked: action, halted: action === 'warning', pace: groupPaceView(state) });
          });
        }
        if (path === '/api/analytics/sync') {
          const slug = String(b.company || 'default');
          if (!isSafeKey(slug)) return err(400, 'Invalid company slug.');
          if (b.snapshot && typeof b.snapshot === 'object' && !Array.isArray(b.snapshot)) {
            return await mutate(() => {
              const latest = { ...b.snapshot, source: 'manual', recorded_at: new Date().toISOString() };
              state.company.analytics[slug] = { latest };
              return ok({ stored: true, snapshot: latest, latest });
            });
          }
          const existing = Object.hasOwn(state.company.analytics, slug) ? state.company.analytics[slug]?.latest || null : null;
          return ok({ mode: 'guided', latest: existing, checklist: ['Enter metrics below to save a local snapshot.'] });
        }
        if (path === '/api/publish') {
          if (state.halted) return err(400, 'HALT active: writes are locked.');
          if (!String(b.text || '').trim()) return err(400, 'Post text is required.');
          return ok({ dry_run: true, message: 'Desktop shell runs safe rehearsal; live publishing requires LINKEN_HELPER_CMD Human Publish Gate.' });
        }
        return err(404, `Unknown desktop POST endpoint: ${path}`);
      } catch (e) {
        return saveErrorResponse(e);
      }
    }

    return err(405, `Unsupported method: ${method}`);
  };

  return { handle, reset, getSnapshot, saveWorkspace, reload, getCorruptWarning: () => corruptWarning };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const invoke = window.__TAURI__?.core?.invoke;
  const api = createDesktopHudApi({
    loadState: invoke ? () => invoke('state_load') : async () => null,
    saveState: invoke ? (stateJson) => invoke('state_save', { stateJson }) : async () => {},
    secretHas: invoke ? (key) => invoke('secret_has', { key }) : async () => false,
  });
  window.__LINKEN_DESKTOP_API__ = api.handle;
  window.__LINKEN_DESKTOP_RESET__ = api.reset;
  window.__LINKEN_DESKTOP_STATE__ = { getSnapshot: api.getSnapshot, saveWorkspace: api.saveWorkspace, reload: api.reload, reset: api.reset };

  window.addEventListener('DOMContentLoaded', () => {
    const toggleBtn = document.getElementById('vaultToggleBtn');
    const panel = document.getElementById('desktopVaultPanel');
    if (toggleBtn && panel) {
      toggleBtn.addEventListener('click', () => {
        const hidden = panel.classList.toggle('hidden');
        toggleBtn.setAttribute('aria-expanded', String(!hidden));
      });
    }
    const resetBtn = document.getElementById('desktopResetStateBtn');
    if (resetBtn) {
      resetBtn.addEventListener('click', async () => {
        const status = document.getElementById('statusLine');
        try {
          const confirmed = typeof window.confirm === 'function'
            ? (await Promise.resolve(window.confirm('Reset local desktop state? This erases saved XP, quests, post log, notifications, replies, inbox marks, connection ratings, Company/Group snapshots, halt status, and the workspace note.'))) === true
            : false;
          if (!confirmed) {
            if (status) status.textContent = 'Reset cancelled; local state kept.';
            return;
          }
          await api.reset();
          if (status) status.textContent = 'Local desktop state reset cleanly.';
          window.location.reload();
        } catch (err) {
          if (status) status.textContent = `Reset failed: ${String(err)}`;
        }
      });
    }
  });
}
