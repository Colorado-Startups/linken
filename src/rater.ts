// SPDX-License-Identifier: Apache-2.0
// The connection rater: a pure function from one connection's export data and the rules to a tier and a reason.
// Eleven rules (and a no_url guard before them), the first match wins. No AI and no network: the rules are word lists and counts. The generic word
// lists ship in rules/rater.default.json; LINKEN_RATER names an optional overlay file merged on top (lists joined,
// other values replaced). Keep lists are CSV files named in `keep_files`, matched on url, email or first and last name.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import DEFAULT_RULES from '../rules/rater.default.json' with { type: 'json' };
import { LinkError } from './core.ts';
import { parseCsv } from './csv.ts';
import { nodeFiles, type Files } from './state.ts';

type Tier = 'PROTECTED' | 'KEEP' | 'REVIEW' | 'REMOVE';

export interface Rules {
  new_days: number;
  low_days: number;
  pitch: string[];
  sales: string[];
  mission: string[];
  places: string[];
  keep_files: string[];
  /** Levels (src/levels.ts): clear-spam titles and companies, seller companies and headlines, and the mutual
   *  connections below which a bare profile counts as incomplete. */
  spam_titles: string[];
  spam_companies: string[];
  seller_companies: string[];
  seller_headlines: string[];
  bare_mutuals: number;
  /** Opt-in levels to remove beyond spam and borderline; today only "seller". */
  also_remove: string[];
  vision?: string[];
  products?: string[];
  company?: string[];
  connection_limit?: number;
}

/** What the export says about one connection. `connected` is YYYY-MM-DD or empty. */
export interface Row {
  first: string;
  last: string;
  url: string;
  email: string;
  company: string;
  position: string;
  connected: string;
  /** Messages the owner sent them in 1:1 threads, and received from them. */
  sent: number;
  received: number;
  /** The owner started a 1:1 thread with them. */
  started: boolean;
  /** An endorsement or recommendation either way. */
  endorsed: boolean;
  /** The owner sent them the invitation: someone they chose. */
  invited: boolean;
  /** They wrote first, with a pitch phrase. */
  pitchFirst: boolean;
  /** On a keep list. */
  keep: boolean;
  /** The owner's override from connections_mark. */
  mark?: 'keep' | 'remove';
  /** The export carried no company or no position, and no earlier load saved them, so a blank says nothing. */
  jobUnknown?: boolean;
}

/** The keep lists: profile URLs, emails and lower-case "first last" names. */
export interface Keep {
  urls: Set<string>;
  emails: Set<string>;
  names: Set<string>;
}

export interface Rating {
  tier: Tier;
  reason: string;
}

/** The URL as a key: lower case, no query, no trailing slash. */
export const normUrl = (url: string): string => url.trim().toLowerCase().replace(/[?#].*$/, '').replace(/\/+$/, '');

/** True when `text` holds any of `words` as whole words or phrases, ignoring case. */
export function hasWord(text: string, words: string[]): boolean {
  const low = text.toLowerCase();
  return words.some((word) => {
    const w = word.toLowerCase();
    for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + 1)) {
      if (!/[a-z0-9]/.test(low[i - 1] ?? ' ') && !/[a-z0-9]/.test(low[i + w.length] ?? ' ')) return true;
    }
    return false;
  });
}

/**
 * The default rules with the member's overlay, when there is one, merged on top. The overlay is LINKEN_RATER, else
 * rater.json among the member's files: `files`, or the Linken folder (LINKEN_HOME, or ~/.linken from HOME) under Node.
 */
export function loadRules(env: Record<string, string | undefined>, given?: Files): Rules {
  const rules = structuredClone(DEFAULT_RULES) as unknown as Rules;
  const home = env.LINKEN_HOME || (env.HOME ? join(env.HOME, '.linken') : '');
  const files = given ?? nodeFiles(home);
  const name = env.LINKEN_RATER ? files.named(env.LINKEN_RATER) : given || home ? 'rater.json' : undefined;
  const text = name === undefined ? null : files.read(name);
  if (text === null) {
    if (env.LINKEN_RATER) throw new LinkError(`LINKEN_RATER names ${files.where(name as string)}, and there is no file there.`);
    return rules;
  }
  const overlay = JSON.parse(text) as Record<string, unknown>;
  for (const [key, value] of Object.entries(overlay)) {
    const old = (rules as unknown as Record<string, unknown>)[key];
    (rules as unknown as Record<string, unknown>)[key] = Array.isArray(old) && Array.isArray(value) ? [...old, ...value] : value;
  }
  return rules;
}

/** One cell of a row, or '' when the column is missing (index below 0) or the row is short. */
const cellAt = (row: string[], index: number): string => (index >= 0 ? (row[index] ?? '') : '');

/** Adds the urls, emails and "first last" names of one keep file's CSV text to `keep`. */
function addKeepRows(keep: Keep, text: string): void {
  const [head = [], ...rows] = parseCsv(text);
  const col = (name: string) => head.map((h) => h.trim().toLowerCase().replace(/\s+/g, '_')).indexOf(name);
  const [u, e, f, l] = [col('url'), col('email'), col('first_name'), col('last_name')];
  for (const r of rows) {
    if (cellAt(r, u)) keep.urls.add(normUrl(r[u]));
    if (cellAt(r, e)) keep.emails.add(r[e].trim().toLowerCase());
    if (cellAt(r, f) && cellAt(r, l)) keep.names.add(`${r[f]} ${r[l]}`.trim().toLowerCase());
  }
}

/** The keep lists: urls, emails and "first last" names from every file in `keep_files`. */
export function loadKeep(rules: Rules): Keep {
  const keep: Keep = { urls: new Set(), emails: new Set(), names: new Set() };
  for (const file of rules.keep_files) addKeepRows(keep, readFileSync(file, 'utf8'));
  return keep;
}

type Rule = (row: Row, rules: Rules, days: number) => Rating | undefined;

/** A rule that gives `tier` and `reason` when `test` holds, and no verdict otherwise. */
const when =
  (test: (row: Row, rules: Rules, days: number) => boolean, tier: Tier, reason: string): Rule =>
  (row, rules, days) =>
    test(row, rules, days) ? { tier, reason } : undefined;

/** The rules in order, the first match wins; REVIEW 'other' is the answer when none matches. */
const RULES: Rule[] = [
  when((row) => !row.url, 'REVIEW', 'no_url'), // 0: nothing to serve or match on
  when((row) => row.mark === 'keep', 'KEEP', 'override'), // 1
  when((row) => row.mark === 'remove', 'REMOVE', 'override'), // 1
  when((row) => row.started || row.sent >= 2, 'PROTECTED', 'thread'), // 2
  when((row) => row.endorsed, 'PROTECTED', 'endorsed'), // 3
  when((row) => row.invited, 'PROTECTED', 'invited'), // 3b: you sent the invitation
  when((row) => row.keep, 'PROTECTED', 'keeplist'), // 4
  when((row, rules, days) => days <= rules.new_days && !row.pitchFirst, 'PROTECTED', 'new'), // 5
  when((row) => row.pitchFirst && row.sent === 0, 'REMOVE', 'pitch'), // 6
  when((row, rules) => hasWord(row.position, rules.sales), 'REMOVE', 'sales'), // 7
  when((row, rules) => hasWord(`${row.position} ${row.company}`, [...rules.mission, ...rules.places]), 'KEEP', 'mission'), // 8
  when((row) => !row.jobUnknown && !row.position.trim() && !row.company.trim(), 'REMOVE', 'empty'), // 9: a blank the export showed
  when((row, rules, days) => row.sent + row.received === 0 && days > rules.low_days, 'REMOVE', 'low'), // 10
];

/** Integer UTC calendar days between `fromIsoDate` (`YYYY-MM-DD`) and `now`. */
export function utcDaysBetween(fromIsoDate: string, now: Date): number {
  if (!fromIsoDate) return Infinity;
  const fromMs = Date.parse(`${fromIsoDate}T00:00:00Z`);
  if (Number.isNaN(fromMs)) return Infinity;
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.floor((todayMs - fromMs) / 86_400_000);
}

export type MissionValueTier = 'ally' | 'useful' | 'neutral' | 'prune_candidate';

export interface MissionValue {
  missionScore: number;
  valueTier: MissionValueTier;
  matched: string[];
}

function hasWarmSignal(row: Pick<Row, 'sent' | 'received' | 'endorsed' | 'invited' | 'keep' | 'mark'>): boolean {
  return row.endorsed || row.invited || row.keep || row.mark === 'keep' || row.sent > 0 || row.received > 0;
}

function toValueTier(missionScore: number, tier?: string): MissionValueTier {
  if (tier === 'PROTECTED' || tier === 'KEEP' || missionScore >= 75) return 'ally';
  if (tier === 'REMOVE' || missionScore < 30) return 'prune_candidate';
  return missionScore >= 50 ? 'useful' : 'neutral';
}

/** The ally terms a connection's job holds as whole words. */
export const matchedTerms = (row: Pick<Row, 'position' | 'company'>, terms: readonly string[]): string[] =>
  terms.filter((t) => hasWord(`${row.position} ${row.company}`, [t]));

/**
 * The part of a mission score that needs no terms: 40, 10 more for any message, 12 more for a warm tie, 30 less for a
 * removal. src/store.ts stores it beside each connection, so people_suggest can rank in SQL.
 */
export function allyBase(row: Pick<Row, 'sent' | 'received' | 'endorsed' | 'invited' | 'keep' | 'mark'> & { tier?: string }): number {
  let score = 40;
  if (row.sent > 0 || row.received > 0) score += 10;
  if (hasWarmSignal(row)) score += 12;
  if (row.tier === 'REMOVE' || row.mark === 'remove') score -= 30;
  return score;
}

/** Scores how strongly a connection aligns with configured mission, vision, product, and company terms. */
export function scoreMissionValue(
  row: Pick<Row, 'position' | 'company' | 'sent' | 'received' | 'endorsed' | 'invited' | 'keep' | 'mark'> & { tier?: string },
  terms: readonly string[],
): MissionValue {
  const matched = matchedTerms(row, terms);
  const missionScore = Math.max(0, Math.min(100, allyBase(row) + Math.min(35, matched.length * 18)));
  return { missionScore, valueTier: toValueTier(missionScore, row.tier), matched };
}

/** Rates one connection at time `now` using integer UTC calendar days. */
export function rate(row: Row, rules: Rules, now: Date): Rating {
  const days = utcDaysBetween(row.connected, now);
  for (const rule of RULES) {
    const rating = rule(row, rules, days);
    if (rating) return rating;
  }
  return { tier: 'REVIEW', reason: 'other' }; // 11
}
