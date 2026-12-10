// SPDX-License-Identifier: Apache-2.0
// Host-agnostic LinkedIn draft and rebuttal analyzers (no embedded LLM API keys): scores post drafts for human voice,
// dry wit, resonance, and mission alignment, and structures comments into intent, misinformation risk, and witty rebuttal
// strategy before post_publish or comment_create.
import { LinkError } from './core.ts';
import { nodeFiles, type Files } from './state.ts';

export interface MissionProfile {
  mission?: string;
  vision?: string;
  products?: string[];
  company?: string;
  keywords?: string[];
}

export interface PostAnalysis {
  score: number;
  verdict: 'ready' | 'tighten' | 'rework';
  breakdown: {
    humanVoice: number;
    witAndDryness: number;
    resonanceAndDiscussion: number;
    missionAlignment: number | null;
  };
  matchedTerms: string[];
  flags: string[];
  suggestions: string[];
  dwellAndSaves: {
    score: number;
    band: 'quick_hit' | 'sweet_spot' | 'deep_essay';
    chars: number;
    hookChars: number;
    hookFitsFold: boolean;
    saveSignals: string[];
    tips: string[];
  };
  highlights: { phrase: string; kind: 'ai_filler' | 'buzzword' | 'em_dash' | 'engagement_bait' }[];
}

export type CommentIntentKind = 'spam' | 'troll' | 'objection' | 'claim' | 'question' | 'endorsement';
export type FactAssessment = 'accurate' | 'partial' | 'unverified_claim' | 'misleading' | 'misinformation' | 'opinion';

export interface CommentAnalysis {
  intent: { kind: CommentIntentKind; assertions: string[] };
  factCheck: { assessment: FactAssessment; signals: string[]; verificationPrompts: string[] };
  rebuttalStrategy: {
    recommendedMove: 'ignore_or_archive' | 'spot_check_claim' | 'flip_objection' | 'pivot_with_wit' | 'amplify_ally';
    toneGuardrails: string[];
    missionAngles: string[];
  };
}

const AI_FILLER = [
  'delve', 'tapestry', 'testament', 'game-changer', 'game changer', 'revolutionize',
  'unlock the power', "in today's fast-paced", "let's dive in", 'crucial to remember',
  'moreover', 'furthermore', 'unleash', 'elevate your', 'synergy', 'paradigm shift',
];
const BUZZWORDS = ['disrupt', 'thought leader', '10x', 'crushing it', 'humbled and honored', 'thrilled to announce'];
const BAIT_PATTERNS: readonly { phrase: string; pattern: RegExp }[] = [
  { phrase: 'comment yes', pattern: /\bcomment yes\b/i },
  { phrase: 'like if you agree', pattern: /\blike if you agree\b/i },
  { phrase: 'repost if you', pattern: /\brepost if your?\b/i },
  { phrase: 'drop a reaction', pattern: /\bdrop an?\s+(?:like\b|comment\b|reaction\b|emoji\b|\p{Extended_Pictographic})/iu },
  { phrase: 'tag 3', pattern: /\btag 3\b/i },
  { phrase: 'agree?', pattern: /\bagree\?/i },
];
const WIT_PIVOTS = ['turns out', 'meanwhile', 'except', 'instead', 'ironically', 'oddly', 'yet', 'but'];
const ABSOLUTIST_WORDS = ['always', 'never', '100%', 'impossible', 'guaranteed', 'everybody knows', 'proven fact', 'zero'];
const HOSTILE_WORDS = ['scam', 'fake', 'clueless', 'zero clue', 'naive', 'nonsense', 'garbage', 'stupid'];
const SPAM_PHRASES = ['dm me', 'check my profile', 'whatsapp', 'telegram', 'crypto signal', 'guaranteed returns', 'backlinks'];
const STOP_WORDS = new Set([
  'and', 'for', 'the', 'our', 'are', 'but', 'not', 'you', 'all', 'can', 'has', 'its', 'was', 'one', 'who', 'how',
  'that', 'this', 'with', 'from', 'your', 'have', 'more', 'will', 'about', 'what', 'when', 'into', 'they', 'their', 'make', 'build',
]);

/** Clamps a numeric score cleanly into 0..100. */
function clamp(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** Splits input text into trimmed non-empty sentences. */
function splitSentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

/** Returns lowercased phrases from `list` found inside `lowerText`. */
function matchingPhrases(lowerText: string, list: readonly string[]): string[] {
  return list.filter((phrase) => lowerText.includes(phrase.toLowerCase()));
}

/** Returns engagement bait matches found in `text` using word boundaries so words like "disagree?" stay clean. */
function matchingBait(text: string): Array<{ phrase: string; match: string }> {
  const hits: Array<{ phrase: string; match: string }> = [];
  for (const entry of BAIT_PATTERNS) {
    const found = entry.pattern.exec(text);
    if (found) hits.push({ phrase: entry.phrase, match: found[0] });
  }
  return hits;
}

/**
 * Reads the member's optional mission.json: from `source`'s files, or from a home folder under Node. No file gives an
 * empty profile; a file that is not a JSON object throws a LinkError naming it.
 */
export function loadMissionProfile(source: string | Files): MissionProfile {
  const files = typeof source === 'string' ? nodeFiles(source) : source;
  const path = files.where('mission.json');
  let raw: string | null;
  try {
    raw = files.read('mission.json');
  } catch (error) {
    throw new LinkError(`Could not read ${path}: ${(error as NodeJS.ErrnoException).code ?? 'read error'}`);
  }
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new LinkError(`${path} must contain a JSON object.`);
    }
    return parsed as MissionProfile;
  } catch (error) {
    if (error instanceof LinkError) throw error;
    throw new LinkError(`Corrupt JSON in ${path}. Fix or remove the file before running Linken.`);
  }
}

/** Collects normalized terms >= 3 chars from a MissionProfile and optional goal text. */
export function extractMissionTerms(profile: MissionProfile, goal?: string): string[] {
  const products = Array.isArray(profile.products) ? profile.products.filter((v): v is string => typeof v === 'string') : [];
  const keywords = Array.isArray(profile.keywords) ? profile.keywords.filter((v): v is string => typeof v === 'string') : [];
  const rawParts = [
    typeof profile.company === 'string' ? profile.company : '',
    typeof profile.mission === 'string' ? profile.mission : '',
    typeof profile.vision === 'string' ? profile.vision : '',
    goal ?? '',
    ...products,
    ...keywords,
  ];
  const tokens = rawParts.join(' ').toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) ?? [];
  return [...new Set(tokens.filter((word) => !STOP_WORDS.has(word)))];
}

/** Scores human voice by penalizing AI filler, typographic AI tells, hashtags, and hype fluff. */
function scoreHumanVoice(text: string, lower: string, flags: string[], suggestions: string[]): number {
  let score = 95;
  const fillerHits = matchingPhrases(lower, AI_FILLER);
  const hypeHits = matchingPhrases(lower, BUZZWORDS);
  const hashtagCount = (text.match(/(?:^|\s)#\w+/g) ?? []).length;
  const hasTypographicDash = /\u2014| \u2013 /.test(text);
  if (fillerHits.length > 0) {
    score -= fillerHits.length * 18;
    flags.push(`ai_filler:${fillerHits.join(',')}`);
    suggestions.push(`Replace AI filler (${fillerHits.slice(0, 3).join(', ')}) with concrete plain words.`);
  }
  if (hypeHits.length > 0) {
    score -= hypeHits.length * 14;
    flags.push(`buzzwords:${hypeHits.join(',')}`);
    suggestions.push('Cut corporate hype phrases and name what actually shipped or broke.');
  }
  if (hasTypographicDash) {
    score -= 12;
    flags.push('em_dash');
    suggestions.push('Replace em dashes with periods, commas, or colons for crisp plain rhythm.');
  }
  if (hashtagCount > 3) {
    score -= (hashtagCount - 3) * 8;
    flags.push(`hashtag_spam:${hashtagCount}`);
    suggestions.push('Trim hashtags to 0 to 3 focused tags.');
  }
  return clamp(score);
}

/** Scores dry wit from sentence brevity, contrast pivots, and a punchy ending line. */
function scoreWit(text: string, lower: string, suggestions: string[]): number {
  const sentences = splitSentences(text);
  const words = text.trim().split(/\s+/).filter(Boolean);
  const avgWords = sentences.length > 0 ? words.length / sentences.length : words.length;
  const pivots = matchingPhrases(lower, WIT_PIVOTS);
  const lastSentence = sentences.at(-1) ?? '';
  let score = 62;
  if (avgWords <= 18) score += 16;
  else if (avgWords > 26) {
    score -= 14;
    suggestions.push('Tighten long sentences under 20 words so the dry punchline lands.');
  }
  score += Math.min(18, pivots.length * 9);
  if (sentences.length >= 2 && lastSentence.split(/\s+/).length <= 14) score += 8;
  return clamp(score);
}

/** Scores hook clarity before LinkedIn's fold, concreteness, discussion invite, and length. */
function scoreResonance(text: string, flags: string[], suggestions: string[]): number {
  const hook = text.split('\n')[0]?.trim() ?? '';
  const hasSpecifics = /\d+|https?:\/\/|`|"[A-Za-z0-9]/.test(text);
  const invitesDiscussion = /\?/.test(text);
  let score = 55;
  if (hook.length >= 15 && hook.length <= 140) score += 18;
  else suggestions.push('Sharpen the first line to 15 to 140 characters so the hook fits above the fold.');
  if (hasSpecifics) score += 14;
  else suggestions.push('Add one concrete number, example, or artifact to ground the claim.');
  if (invitesDiscussion) score += 10;
  else suggestions.push('End with a sharp question or falsifiable claim to spark discussion.');
  if (text.length < 60) {
    score -= 15;
    flags.push('too_short');
  } else if (text.length > 2200) {
    score -= 10;
    flags.push('too_long');
  }
  return clamp(score);
}

/** Scores alignment with configured mission/vision/products/company and optional post goal. */
function scoreMission(lower: string, profile: MissionProfile, goal: string | undefined, suggestions: string[]): { score: number | null; matched: string[] } {
  const terms = extractMissionTerms(profile, goal);
  if (terms.length === 0) return { score: null, matched: [] };
  const matched = terms.filter((term) => lower.includes(term));
  const coverage = matched.length / Math.min(terms.length, 6);
  const score = clamp(35 + coverage * 65);
  if (matched.length === 0) {
    suggestions.push('Tie one sentence to your mission, vision, product, or company focus.');
  }
  return { score, matched };
}

/** Computes aggregate score and readiness verdict from the four dimensions. */
function aggregatePostScore(humanVoice: number, wit: number, resonance: number, mission: number | null): { score: number; verdict: PostAnalysis['verdict'] } {
  const raw = mission === null
    ? humanVoice * 0.4 + wit * 0.25 + resonance * 0.35
    : humanVoice * 0.35 + wit * 0.2 + resonance * 0.25 + mission * 0.2;
  const score = clamp(raw);
  const verdict: PostAnalysis['verdict'] = score >= 78 ? 'ready' : score >= 55 ? 'tighten' : 'rework';
  return { score, verdict };
}

/** The length band a draft's character count falls in: under 800 a quick hit, 800 to 2000 the sweet spot, past that a deep essay. */
function dwellBand(chars: number): 'quick_hit' | 'sweet_spot' | 'deep_essay' {
  if (chars < 800) return 'quick_hit';
  if (chars <= 2000) return 'sweet_spot';
  return 'deep_essay';
}

/**
 * Scores dwell time and save-worthiness: the hook above the fold, concrete numbers, structure a reader scans, depth
 * worth saving, and a discussion invite. Engagement bait phrases cost score and earn a tip each.
 */
function scoreDwellAndSaves(text: string): PostAnalysis['dwellAndSaves'] {
  const lines = text.split('\n');
  const hook = lines.find((line) => line.trim().length > 0)?.trim() ?? '';
  const hookChars = hook.length;
  const hookFitsFold = hookChars >= 15 && hookChars <= 140;
  const paragraphs = text.split(/\n\s*\n/).filter((p) => p.trim().length > 0);
  const saveSignals: string[] = [];
  if (/\d/.test(text)) saveSignals.push('concrete_numbers');
  if (/^\s*(?:[-*]|\d+[.)])\s+\S/m.test(text)) saveSignals.push('structured_list');
  if (paragraphs.length >= 2) saveSignals.push('scannable_breaks');
  if (hookFitsFold) saveSignals.push('clear_hook');
  if (text.length >= 800) saveSignals.push('substantive_depth');
  if (/\?/.test(text)) saveSignals.push('discussion_question');
  const bait = matchingBait(text);
  const tips: string[] = [];
  for (const item of bait) tips.push(`Cut the engagement bait "${item.phrase}": LinkedIn downranks it and readers smell it.`);
  if (!hookFitsFold) tips.push('Fit the hook in 15 to 140 characters so it lands above the fold.');
  if (!saveSignals.includes('discussion_question')) tips.push('Close with one genuine question worth answering.');
  if (!saveSignals.includes('concrete_numbers')) tips.push('Anchor the post with one concrete number a reader can quote.');
  const score = clamp(40 + saveSignals.length * 10 - bait.length * 25);
  return { score, band: dwellBand(text.length), chars: text.length, hookChars, hookFitsFold, saveSignals, tips };
}

/** The phrase as it appears in the draft, with its original casing. */
function exactOccurrence(text: string, lower: string, phrase: string): string {
  const at = lower.indexOf(phrase.toLowerCase());
  return at < 0 ? phrase : text.slice(at, at + phrase.length);
}

/** The exact phrases the Beacon Forge AI-Slop Sweeper paints: AI filler, buzzwords, typographic dashes, engagement bait. */
function sweepHighlights(text: string, lower: string): PostAnalysis['highlights'] {
  const highlights: PostAnalysis['highlights'] = [];
  for (const phrase of matchingPhrases(lower, AI_FILLER)) highlights.push({ phrase: exactOccurrence(text, lower, phrase), kind: 'ai_filler' });
  for (const phrase of matchingPhrases(lower, BUZZWORDS)) highlights.push({ phrase: exactOccurrence(text, lower, phrase), kind: 'buzzword' });
  if (text.includes('\u2014')) highlights.push({ phrase: '\u2014', kind: 'em_dash' });
  if (/ \u2013 /.test(text)) highlights.push({ phrase: '\u2013', kind: 'em_dash' });
  for (const item of matchingBait(text)) highlights.push({ phrase: item.match, kind: 'engagement_bait' });
  return highlights;
}

/** Evaluates a LinkedIn post draft for human tone, dry wit, discussion resonance, and mission alignment. */
export function analyzePostDraft(input: { text: string; goal?: string; home?: string | Files; profile?: MissionProfile }): PostAnalysis {
  const text = input.text.trim();
  const lower = text.toLowerCase();
  const profile = input.profile ?? (input.home ? loadMissionProfile(input.home) : {});
  const flags: string[] = [];
  const suggestions: string[] = [];
  const humanVoice = scoreHumanVoice(text, lower, flags, suggestions);
  const witAndDryness = scoreWit(text, lower, suggestions);
  const resonanceAndDiscussion = scoreResonance(text, flags, suggestions);
  const missionResult = scoreMission(lower, profile, input.goal, suggestions);
  const { score, verdict } = aggregatePostScore(humanVoice, witAndDryness, resonanceAndDiscussion, missionResult.score);
  return {
    score,
    verdict,
    breakdown: {
      humanVoice,
      witAndDryness,
      resonanceAndDiscussion,
      missionAlignment: missionResult.score,
    },
    matchedTerms: missionResult.matched,
    flags,
    suggestions,
    dwellAndSaves: scoreDwellAndSaves(text),
    highlights: sweepHighlights(text, lower),
  };
}

/** Classifies a comment's primary intent for the Boss Battle rebuttal pipeline. */
function classifyIntent(text: string, lower: string): CommentIntentKind {
  if (matchingPhrases(lower, SPAM_PHRASES).length > 0) return 'spam';
  if (matchingPhrases(lower, HOSTILE_WORDS).length > 0) return 'troll';
  if (/\b(why|how|what|when|does|do you|can it)\b|\?/.test(lower)) return 'question';
  if (/\b(disagree|wrong|actually|however|but|false|misleading|not true)\b/.test(lower)) return 'objection';
  if (/\b(\d+%|research|studies|benchmarks|always|never|causes|beats)\b/.test(lower)) return 'claim';
  return text.length > 0 ? 'endorsement' : 'claim';
}

/** Detects factual contradictions against caller-supplied `knownFacts` using keyword overlap + negation contrast. */
function findFactConflict(lowerComment: string, knownFacts: readonly string[]): string[] {
  const hits: string[] = [];
  const negInComment = /\b(never|not|no|zero|false|fake|doesn't|isn't|aren't)\b/.test(lowerComment);
  for (const fact of knownFacts) {
    const terms = (fact.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).slice(0, 5);
    const overlap = terms.filter((t) => lowerComment.includes(t));
    const negInFact = /\b(never|not|no|zero)\b/.test(fact.toLowerCase());
    if (overlap.length >= 2 && negInComment !== negInFact) hits.push(`Contradicts known fact: "${fact}"`);
  }
  return hits;
}

/** Maps detected factual signals and intent to a FactAssessment label. */
function classifyAssessment(intent: CommentIntentKind, hasConflicts: boolean, hasAbsolutist: boolean, hasUnsourcedStats: boolean): FactAssessment {
  if (hasConflicts) return 'misinformation';
  if (intent === 'troll' && hasAbsolutist) return 'misleading';
  if (hasUnsourcedStats || (intent === 'claim' && hasAbsolutist)) return 'unverified_claim';
  return 'opinion';
}

/** Assesses misinformation risk and produces verification prompts without calling external APIs. */
function assessFactCheck(text: string, lower: string, intent: CommentIntentKind, knownFacts: readonly string[]): CommentAnalysis['factCheck'] {
  const signals: string[] = [];
  const absolutists = matchingPhrases(lower, ABSOLUTIST_WORDS);
  const hasUnsourcedStats = /\d+%|\$\d+[kmb]?/i.test(text) && !/https?:\/\//i.test(text);
  const conflicts = findFactConflict(lower, knownFacts);
  if (absolutists.length > 0) signals.push(`absolutist_language:${absolutists.join(',')}`);
  if (hasUnsourcedStats) signals.push('unsourced_numeric_claim');
  signals.push(...conflicts);
  const assessment = classifyAssessment(intent, conflicts.length > 0, absolutists.length > 0, hasUnsourcedStats);
  const verificationPrompts = signals.length > 0
    ? ['Verify numeric claims against primary sources before quoting.', 'Separate the commenter\'s premise from verifiable evidence.']
    : ['Check if the commenter\'s point needs data or just a crisp human reply.'];
  return { assessment, signals, verificationPrompts };
}

/** Chooses the rebuttal move and ties back to mission/vision/product angles. */
function buildRebuttalStrategy(
  intent: CommentIntentKind,
  assessment: FactAssessment,
  profile: MissionProfile,
  postContext: string | undefined,
): CommentAnalysis['rebuttalStrategy'] {
  let recommendedMove: CommentAnalysis['rebuttalStrategy']['recommendedMove'] = 'pivot_with_wit';
  if (intent === 'spam') recommendedMove = 'ignore_or_archive';
  else if (assessment === 'misinformation' || assessment === 'misleading' || assessment === 'unverified_claim') recommendedMove = 'spot_check_claim';
  else if (intent === 'objection' || intent === 'troll') recommendedMove = 'flip_objection';
  else if (intent === 'endorsement') recommendedMove = 'amplify_ally';

  const terms = extractMissionTerms(profile, postContext).slice(0, 6);
  const missionAngles = terms.length > 0
    ? [`Bridge back to: ${terms.join(', ')}`, 'Show concrete product or user outcome without sounding pitchy.']
    : ['Advance your mission, vision, or product outcome in 1 to 3 crisp sentences.'];

  return {
    recommendedMove,
    toneGuardrails: [
      'Dry, witty, human voice; never defensive or pompous.',
      'Dismantle the bad premise with humor and evidence, not personal insults.',
      'Zero em dashes and zero AI filler; end on a clean point.',
    ],
    missionAngles,
  };
}

/** Runs the 3-step comment Boss Battle analyzer: (1) intent, (2) fact/misinformation check, (3) witty rebuttal strategy. */
export function analyzeCommentRebuttal(input: {
  comment: string;
  postContext?: string;
  knownFacts?: string[];
  home?: string | Files;
  profile?: MissionProfile;
}): CommentAnalysis {
  const comment = input.comment.trim();
  const lower = comment.toLowerCase();
  const profile = input.profile ?? (input.home ? loadMissionProfile(input.home) : {});
  const intentKind = classifyIntent(comment, lower);
  const assertions = splitSentences(comment).slice(0, 3);
  const factCheck = assessFactCheck(comment, lower, intentKind, input.knownFacts ?? []);
  const rebuttalStrategy = buildRebuttalStrategy(intentKind, factCheck.assessment, profile, input.postContext);
  return {
    intent: { kind: intentKind, assertions },
    factCheck,
    rebuttalStrategy,
  };
}
