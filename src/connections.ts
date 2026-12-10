// SPDX-License-Identifier: Apache-2.0
// connections_list, connections_mark, connections_next, connections_check, and the halt file. None of them talks to
// LinkedIn: they read and write the connections and events rows (src/store.ts). A person or an agent does the removing,
// one at a time, and reports back with connections_mark. connections_next paces it: a daily cap that ramps up, a sitting
// cap, a random gap since the last removal or skip, and a stop while the halt file exists. Each tool reads only the rows
// it needs (src/store.ts), so its cost stays flat as the export grows.
import { LinkError, type Config } from './core.ts';
import { safeGameEvent } from './game.ts';
import {
  appendEvent, connectionAt, connectionsAt, connectionGroups, countAtLevels, firstAtLevel, IDLE_MS, lastEventTime, listConnections, localDay, paceEvents,
  requireConnections, saveConnection, type Connection, type Event,
} from './store.ts';
import { filesOf, stateOf, type Files } from './state.ts';
import { loadRules, normUrl, type Rules } from './rater.ts';
import { liveVerdict, queueLevels } from './levels.ts';

export type { Event } from './store.ts';
type Env = Record<string, string | undefined>;

/** The halt file's name: LINKEN_HALT_FILE, or `halt` in LINKEN_HOME when it is unset. */
const haltName = (env: Env, files: Files): string => (env.LINKEN_HALT_FILE ? files.named(env.LINKEN_HALT_FILE) : 'halt');

/** Where the member finds the halt file: its path under Node. */
export const haltPath = (env: Env, config: Config): string => {
  const files = filesOf(config);
  return files.where(haltName(env, files));
};

/** Whether the halt file exists. */
export const isHalted = (env: Env, config: Config): boolean => {
  const files = filesOf(config);
  return files.read(haltName(env, files)) !== null;
};

/** Throws while the halt file exists: every LinkedIn action stops until a person deletes it. */
export function refuseWhileHalted(env: Env, config: Config): void {
  if (isHalted(env, config)) {
    throw new LinkError(`Halted: ${haltPath(env, config)} exists, written after a LinkedIn warning. Read it, wait, and delete it yourself to continue.`);
  }
}

const name = (c: Connection) => `${c.first} ${c.last}`.trim();

/** One page of the loaded connections that have no state, optionally only one tier or one reason. */
export function connectionsList(input: { tier?: string; reason?: string; limit: number; offset: number }, config: Config) {
  const { total, rows } = listConnections(config, input);
  return {
    total,
    rows: rows.map((c) => ({
      name: name(c), position: c.position, company: c.company, connected_on: c.connected, tier: c.tier, reason: c.reason, url: c.url,
    })),
  };
}

/** Writes the halt file: every LinkedIn action stops until a person deletes it. */
export function writeHalt(time: string, note: string | undefined, config: Config, env: Env): void {
  const files = filesOf(config);
  files.write(haltName(env, files), `${time}\n${note ?? 'LinkedIn warning'}\n`);
}

/** Records one mark on its connection. A removal is final: a removed row refuses any later mark. */
function markRow(input: { url: string; action: string; note?: string }, url: string, config: Config, env: Env): void {
  const rows = connectionsAt(config, url);
  if (rows.length === 0) throw new LinkError(`${input.url} is not in the loaded connections.`);
  if (rows.some((row) => row.c.state === 'removed')) throw new LinkError(`${input.url} is already removed; a removal is final.`);
  const rules = loadRules(env, filesOf(config));
  for (const { id, c } of rows) {
    if (input.action === 'keep') Object.assign(c, { mark: 'keep', tier: 'KEEP', reason: 'override', state: undefined });
    else if (input.action === 'remove') Object.assign(c, { mark: 'remove', tier: 'REMOVE', reason: 'override', state: undefined });
    else c.state = input.action as 'removed' | 'skipped';
    if (input.note) c.note = input.note;
    saveConnection(config, id, c, rules);
  }
}

/**
 * Records the owner's decision for one connection; a warning also writes the halt file. The event and the row change
 * land together or not at all, and a second server on the same folder waits for the first.
 */
export function connectionsMark(input: { url: string; action: string; note?: string }, config: Config, env: Env) {
  const time = new Date().toISOString();
  const url = normUrl(input.url);
  if (!url && input.action !== 'warning') throw new LinkError('connections_mark needs a profile URL.');
  stateOf(config).sql.transaction(() => {
    appendEvent(config, { time, url, action: input.action, ...(input.note ? { note: input.note } : {}) });
    // A warning needs no rules: a broken rater.json must never stand between a LinkedIn warning and the halt.
    if (input.action === 'warning') writeHalt(time, input.note, config, env);
    else markRow(input, url, config, env);
  });
  if (input.action === 'warning') {
    safeGameEvent(config, { kind: 'pace_warning', detail: input.note });
  } else if (input.action === 'removed' || input.action === 'keep') {
    safeGameEvent(config, { kind: 'connection_steward', detail: url });
  }
  return { marked: input.action, url, halted: input.action === 'warning' };
}

/** A cap from the environment may only lower the built-in one; a higher, zero or malformed value is ignored. */
const lowered = (raw: string | undefined, builtin: number): number => (/^[1-9]\d*$/.test(raw ?? '') ? Math.min(builtin, Number(raw)) : builtin);

/** The pace: day 1 to 3 since the last warning 25 a day, 4 to 7 50, 8 on 80; a sitting is 25, or 40 from day 8. */
export function pace(all: Event[], now: Date, env: Env = {}, actions = ['removed']) {
  const warned = all.findLastIndex((e) => e.action === 'warning');
  const since = all.slice(warned + 1);
  const removed = since.filter((e) => actions.includes(e.action));
  const today = localDay(now);
  const removedDays = removed.map((e) => localDay(e.time));
  const n = new Set([...removedDays, today]).size;
  const sitting: Event[] = [];
  for (let at = now.getTime(), i = removed.length - 1; i >= 0 && at - Date.parse(removed[i].time) <= IDLE_MS; i--) {
    sitting.push(removed[i]);
    at = Date.parse(removed[i].time);
  }
  return {
    dailyCap: lowered(env.LINKEN_DAILY_CAP, n <= 3 ? 25 : n <= 7 ? 50 : 80),
    sittingCap: lowered(env.LINKEN_SITTING_CAP, n >= 8 ? 40 : 25),
    doneToday: removedDays.filter((d) => d === today).length,
    doneSitting: sitting.length,
    lastActed: since.findLast((e) => e.action === 'removed' || e.action === 'skipped')?.time,
  };
}

/** LINKEN_GAP as [min, max] seconds; anything that is not "min-max" gives the default 15-45. */
export const gapRange = (raw: string | undefined): number[] => (/^\d+(\.\d+)?-\d+(\.\d+)?$/.test(raw ?? '') ? raw! : '15-45').split('-').map(Number);

/** The next connection to remove, clear spam before borderline (src/levels.ts), after the halt, daily, sitting and gap checks. */
export async function connectionsNext(config: Config, env: Env) {
  refuseWhileHalted(env, config);
  const now = new Date();
  const p = pace(paceEvents(config, now), now, env);
  if (p.doneToday >= p.dailyCap) throw new LinkError(`Daily cap reached: ${p.doneToday} of ${p.dailyCap} removed today. Continue tomorrow.`);
  if (p.doneSitting >= p.sittingCap) throw new LinkError(`Sitting cap reached: ${p.doneSitting} of ${p.sittingCap}. A new sitting starts after 30 minutes idle.`);
  const [lo, hi] = gapRange(env.LINKEN_GAP);
  const gap = (lo + Math.random() * (hi - lo)) * 1000 - (p.lastActed ? Date.now() - Date.parse(p.lastActed) : Infinity);
  if (gap > 0) await new Promise((done) => setTimeout(done, gap));
  requireConnections(config);
  const rules = loadRules(env, filesOf(config));
  for (const level of queueLevels(rules)) {
    const c = firstAtLevel(config, level, rules);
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
  return verdictFor(connectionAt(config, normUrl(input.url))?.c, input, loadRules(env, filesOf(config)));
}

/** One verdict per row of one screen of the Connections list using a single rules load. */
export function connectionsCheckList(input: { rows: Omit<Page, 'degree'>[] }, config: Config, env: Env) {
  requireConnections(config);
  const rules = loadRules(env, filesOf(config));
  return { verdicts: input.rows.map((r) => ({ url: r.url, ...verdictFor(connectionAt(config, normUrl(r.url))?.c, r, rules) })) };
}

const add = (into: Record<string, number>, key: string, n: number) => (into[key] = (into[key] ?? 0) + n);

/** The state of the clean-up in one call: counts, queue, 30k capacity headroom, caps, and last warning. */
export function connectionsSummary(config: Config, env: Env) {
  requireConnections(config);
  const rules = loadRules(env, filesOf(config));
  const now = new Date();
  const p = pace(paceEvents(config, now), now, env);
  const warning = lastEventTime(config, 'warning');
  const days = (iso: string) => Math.round((Date.parse(`${localDay(now)}T00:00:00Z`) - Date.parse(`${localDay(iso)}T00:00:00Z`)) / 86_400_000);
  // One grouped count in SQL; each group is in order of its first row, so every count keeps the order rows first show it.
  const [byTier, byReason, byState, byLevel] = [{}, {}, {}, {}] as Record<string, number>[];
  let active = 0;
  for (const g of connectionGroups(config, rules)) {
    add(byTier, g.tier, g.n);
    add(byReason, g.reason, g.n);
    if (g.state) add(byState, g.state, g.n);
    else {
      add(byLevel, g.level, g.n);
      active += g.n;
    }
  }
  const queue = countAtLevels(config, queueLevels(rules), rules);
  const limit = rules.connection_limit ?? 30_000;
  return {
    by_tier: byTier,
    by_reason: byReason,
    by_state: byState,
    by_level: byLevel,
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
    last_removed: lastEventTime(config, 'removed') ?? null,
    last_warning: warning ?? null,
    days_since_warning: warning ? days(warning) : null,
    halted: isHalted(env, config),
  };
}
