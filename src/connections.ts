// SPDX-License-Identifier: Apache-2.0
// connections_list, connections_mark, connections_next, connections_check, and the halt file. None of them talks to
// LinkedIn: they read and write LINKEN_HOME/connections.json and removals.json (600). A person or an agent does the removing,
// one at a time, and reports back with connections_mark. connections_next paces it: a daily cap that ramps up, a sitting
// cap, a random gap since the last removal or skip, and a stop while the halt file exists.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LinkError, type Config } from './core.ts';
import { connectionsFile, readConnections, readJson, writeJson, type Connection } from './store.ts';
import { loadRules, normUrl, type Rules } from './rater.ts';
import { levelOf, liveVerdict, queueLevels } from './levels.ts';

type Env = Record<string, string | undefined>;
export interface Event {
  time: string;
  url: string;
  action: string;
  note?: string;
}

const removalsFile = (config: Config) => join(config.home, 'removals.json');
const IDLE_MS = 30 * 60_000;

const events = (config: Config): Event[] => readJson<Event[]>(removalsFile(config), () => []);

/** The halt file: LINKEN_HALT_FILE, or `halt` in LINKEN_HOME when it is unset. */
export const haltPath = (env: Env, config: Config): string => env.LINKEN_HALT_FILE || join(config.home, 'halt');

/** Throws while the halt file exists: every LinkedIn action stops until a person deletes it. */
export function refuseWhileHalted(env: Env, config: Config): void {
  const file = haltPath(env, config);
  if (existsSync(file)) throw new LinkError(`Halted: ${file} exists, written after a LinkedIn warning. Read it, wait, and delete it yourself to continue.`);
}

const name = (c: Connection) => `${c.first} ${c.last}`.trim();
/** The LOCAL calendar date (YYYY-MM-DD) of a time, so a day ends at the owner's midnight, not at UTC midnight. */
const day = (time: string | Date) => {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** One page of the loaded connections that have no state, optionally only one tier or one reason. */
export function connectionsList(input: { tier?: string; reason?: string; limit: number; offset: number }, config: Config) {
  const rows = readConnections(config).filter((c) => (!input.tier || c.tier === input.tier) && (!input.reason || c.reason === input.reason) && !c.state);
  return {
    total: rows.length,
    rows: rows.slice(input.offset, input.offset + input.limit).map((c) => ({
      name: name(c), position: c.position, company: c.company, connected_on: c.connected, tier: c.tier, reason: c.reason, url: c.url,
    })),
  };
}

/** Writes the halt file: every LinkedIn action stops until a person deletes it. */
export function writeHalt(time: string, note: string | undefined, config: Config, env: Env): void {
  const file = haltPath(env, config);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${time}\n${note ?? 'LinkedIn warning'}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

/** Records one mark on its connection. A removal is final: a removed row refuses any later mark. */
function markRow(input: { url: string; action: string; note?: string }, url: string, config: Config): void {
  const rows = readConnections(config);
  const c = rows.find((r) => r.url === url);
  if (!c) throw new LinkError(`${input.url} is not in the loaded connections.`);
  if (c.state === 'removed') throw new LinkError(`${input.url} is already removed; a removal is final.`);
  if (input.action === 'keep') Object.assign(c, { mark: 'keep', tier: 'KEEP', reason: 'override', state: undefined });
  else if (input.action === 'remove') Object.assign(c, { mark: 'remove', tier: 'REMOVE', reason: 'override', state: undefined });
  else c.state = input.action as 'removed' | 'skipped';
  if (input.note) c.note = input.note;
  writeJson(connectionsFile(config), rows);
}

/** Records the owner's decision for one connection; a warning also writes the halt file. */
export function connectionsMark(input: { url: string; action: string; note?: string }, config: Config, env: Env) {
  const time = new Date().toISOString();
  const url = normUrl(input.url);
  if (!url && input.action !== 'warning') throw new LinkError('connections_mark needs a profile URL.');
  const all = events(config);
  all.push({ time, url, action: input.action, ...(input.note ? { note: input.note } : {}) });
  if (input.action === 'warning') writeHalt(time, input.note, config, env);
  else markRow(input, url, config);
  writeJson(removalsFile(config), all);
  return { marked: input.action, url, halted: input.action === 'warning' };
}

/** A cap from the environment may only lower the built-in one; a higher, zero or malformed value is ignored. */
const lowered = (raw: string | undefined, builtin: number): number => (/^[1-9]\d*$/.test(raw ?? '') ? Math.min(builtin, Number(raw)) : builtin);

/** The pace: day 1 to 3 since the last warning 25 a day, 4 to 7 50, 8 on 80; a sitting is 25, or 40 from day 8. */
export function pace(all: Event[], now: Date, env: Env = {}, actions = ['removed']) {
  const warned = all.findLastIndex((e) => e.action === 'warning');
  const since = all.slice(warned + 1);
  const removed = since.filter((e) => actions.includes(e.action));
  const today = day(now);
  const days = new Set(removed.map((e) => day(e.time)));
  days.add(today);
  const n = days.size;
  const sitting: Event[] = [];
  for (let at = now.getTime(), i = removed.length - 1; i >= 0 && at - Date.parse(removed[i].time) <= IDLE_MS; i--) {
    sitting.push(removed[i]);
    at = Date.parse(removed[i].time);
  }
  return {
    dailyCap: lowered(env.LINKEN_DAILY_CAP, n <= 3 ? 25 : n <= 7 ? 50 : 80),
    sittingCap: lowered(env.LINKEN_SITTING_CAP, n >= 8 ? 40 : 25),
    doneToday: removed.filter((e) => day(e.time) === today).length,
    doneSitting: sitting.length,
    lastActed: since.findLast((e) => e.action === 'removed' || e.action === 'skipped')?.time,
  };
}

/** LINKEN_GAP as [min, max] seconds; anything that is not "min-max" gives the default 15-45. */
export const gapRange = (raw: string | undefined): number[] => (/^\d+(\.\d+)?-\d+(\.\d+)?$/.test(raw ?? '') ? raw! : '15-45').split('-').map(Number);

/** The next connection to remove, clear spam before borderline (src/levels.ts), after the halt, daily, sitting and gap checks. */
export async function connectionsNext(config: Config, env: Env) {
  refuseWhileHalted(env, config);
  const p = pace(events(config), new Date(), env);
  if (p.doneToday >= p.dailyCap) throw new LinkError(`Daily cap reached: ${p.doneToday} of ${p.dailyCap} removed today. Continue tomorrow.`);
  if (p.doneSitting >= p.sittingCap) throw new LinkError(`Sitting cap reached: ${p.doneSitting} of ${p.sittingCap}. A new sitting starts after 30 minutes idle.`);
  const [lo, hi] = gapRange(env.LINKEN_GAP);
  const gap = (lo + Math.random() * (hi - lo)) * 1000 - (p.lastActed ? Date.now() - Date.parse(p.lastActed) : Infinity);
  if (gap > 0) await new Promise((done) => setTimeout(done, gap));
  const rules = loadRules(env);
  const rows = readConnections(config).filter((c) => !c.state && c.url);
  for (const level of queueLevels(rules)) {
    const c = rows.find((r) => levelOf(r, rules)[0] === level);
    if (c) {
      return { name: name(c), position: c.position, company: c.company, connected_on: c.connected, level, reason: c.reason, url: c.url, remaining_today: p.dailyCap - p.doneToday };
    }
  }
  return { done: true, remaining_today: p.dailyCap - p.doneToday };
}

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim();

type Page = { url: string; name: string; degree?: string; location?: string; headline: string; company?: string; mutuals?: number };

/** Why the page is not this connection's profile (its name, or a degree other than 1st when one is given), or undefined when it is. */
function notThisProfile(c: Connection, page: Page): string | undefined {
  const shown = plain(page.name);
  if (!shown.includes(plain(c.first)) || !shown.includes(plain(c.last))) return 'name on the page differs from the export';
  if (page.degree !== undefined && !/^1(st)?\b/i.test(page.degree.trim())) return 'not a 1st-degree connection';
  return undefined;
}

/** REMOVE or SKIP for one page against its stored connection using pre-loaded rules. */
function verdictFor(c: Connection | undefined, page: Page, rules: Rules) {
  const skip = (reason: string) => ({ verdict: 'SKIP', reason });
  if (!c) return skip('not in the loaded connections');
  if (c.state) return skip(`already ${c.state}`);
  const mismatch = notThisProfile(c, page);
  if (mismatch) return skip(mismatch);
  return liveVerdict(c, page, rules);
}

/** REMOVE or SKIP for one profile page, from what the page shows. The export has no location or headline. */
export function connectionsCheck(input: Page, config: Config, env: Env) {
  return verdictFor(readConnections(config).find((r) => r.url === normUrl(input.url)), input, loadRules(env));
}

/** One verdict per row of one screen of the Connections list using a single rules load. */
export function connectionsCheckList(input: { rows: Omit<Page, 'degree'>[] }, config: Config, env: Env) {
  const all = readConnections(config);
  const rules = loadRules(env);
  return { verdicts: input.rows.map((r) => ({ url: r.url, ...verdictFor(all.find((c) => c.url === normUrl(r.url)), r, rules) })) };
}

const countOf = (values: string[]) => values.reduce<Record<string, number>>((n, v) => ((n[v] = (n[v] ?? 0) + 1), n), {});

/** The state of the clean-up in one call: counts, queue, 30k capacity headroom, caps, and last warning. */
export function connectionsSummary(config: Config, env: Env) {
  const rows = readConnections(config);
  const rules = loadRules(env);
  const all = events(config);
  const now = new Date();
  const p = pace(all, now, env);
  const warning = all.findLast((e) => e.action === 'warning')?.time;
  const days = (iso: string) => Math.round((Date.parse(`${day(now)}T00:00:00Z`) - Date.parse(`${day(iso)}T00:00:00Z`)) / 86_400_000);
  const active = rows.filter((c) => !c.state).length;
  const queue = rows.filter((c) => !c.state && c.url && queueLevels(rules).includes(levelOf(c, rules)[0])).length;
  const limit = rules.connection_limit ?? 30_000;
  return {
    by_tier: countOf(rows.map((c) => c.tier)),
    by_reason: countOf(rows.map((c) => c.reason)),
    by_state: countOf(rows.flatMap((c) => (c.state ? [c.state] : []))),
    by_level: countOf(rows.filter((c) => !c.state).map((c) => levelOf(c, rules)[0])),
    queue,
    capacity: {
      limit,
      active,
      headroom: Math.max(0, limit - active),
      pct: Math.round((active / limit) * 1000) / 10,
      prune: Math.max(queue, Math.max(0, active - (limit - 500))),
    },
    today: { done: p.doneToday, cap: p.dailyCap },
    sitting: { done: p.doneSitting, cap: p.sittingCap },
    last_removed: all.findLast((e) => e.action === 'removed')?.time ?? null,
    last_warning: warning ?? null,
    days_since_warning: warning ? days(warning) : null,
    halted: existsSync(haltPath(env, config)),
  };
}
