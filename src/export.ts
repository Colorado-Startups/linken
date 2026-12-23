// SPDX-License-Identifier: Apache-2.0
// The parse of a LinkedIn data export, with no file system and no Node module, so the Linken app can run it on the
// device and archive_load runs the same code. In: the export's CSV files as text, by lower-cased base name. Out: one
// row per connection with its message signals and ties, the threads waiting on the member, and the date range. Rating
// needs the member's rules and earlier marks, which the server holds, so it happens as the rows load (src/load.ts).
// A leaf: it imports only src/csv.ts and src/errors.ts, which import nothing.
import { parseCsv, parseTable, records } from './csv.ts';
import { LinkError } from './errors.ts';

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

type Message = Record<string, string>;

/** One message thread waiting on the member, as the inbox stores it (src/inbox.ts). */
export interface Thread {
  id: string;
  title: string;
  with: string[];
  last: string;
  messages: { from: string; date: string; text: string }[];
}

const KEEP = 3;
const CHARS = 1500;
const stamp = (date: string) => (Number.isNaN(Date.parse(date)) ? date : new Date(Date.parse(date)).toISOString());

/** The threads waiting on the member, from threads sorted oldest message first. Drafts and spam folders are left out. */
export function waitingThreads(threads: Map<string, Message[]>, mine: (m: Message) => boolean): Thread[] {
  const out: Thread[] = [];
  for (const [id, all] of threads) {
    const thread = all.filter((m) => !/^(yes|true)$/i.test(m['is message draft'] ?? ''));
    const last = thread.at(-1);
    if (!last || mine(last) || /spam/i.test(last.folder ?? '')) continue;
    out.push({
      id,
      title: last['conversation title'] ?? '',
      with: [...new Set(thread.filter((m) => !mine(m)).map((m) => m.from ?? ''))].filter(Boolean),
      last: stamp(last.date),
      messages: thread.slice(-KEEP).map((m) => ({ from: m.from ?? '', date: stamp(m.date), text: (m.content ?? '').slice(0, CHARS) })),
    });
  }
  return out;
}

/**
 * One connection as the export describes it, before rating. `opened` holds the first message of each one-to-one
 * thread this person started: the rating checks it for the member's pitch words.
 */
export interface Person {
  first: string;
  last: string;
  url: string;
  email: string;
  company: string;
  position: string;
  connected: string;
  sent: number;
  received: number;
  started: boolean;
  opened: string[];
  endorsed: boolean;
  invited: boolean;
}

/** Schema validation status for Connections.csv identity columns and CSV quoting. */
export type ConnectionsSchema = 'recognized' | 'unrecognized';

/** What the parse of one export gives the load (src/load.ts) and what archive_load reports. */
export interface Parsed {
  people: Person[];
  threads: Thread[];
  /** Which job fields the export carries: true when at least one row has a value. A header over blank cells carries nothing. */
  has: { company: boolean; position: boolean };
  from: string | null;
  to: string | null;
  owner_found: boolean;
  /** Present when Connections.csv passed identity header and well-formed CSV checks. */
  connectionsSchema?: ConnectionsSchema;
  note?: string;
  /** The member's own headline, About summary and industry, when Profile.csv carries them. */
  ownerProfile?: { headline?: string; summary?: string; industry?: string };
  /** Every share date in Shares.csv, ISO YYYY-MM-DD, sorted ascending, duplicates removed. */
  shareDates?: string[];
}

/** What archive_load says when the export carries no company or no position for anyone. */
export const NO_JOB_DATA =
  'This export carries no company or no position for anyone. Linken kept what an earlier load saved, and rates nobody empty for data the export does not carry. The live profile page decides.';

const PLAIN = ['connections.csv', 'profile.csv', 'messages.csv', 'invitations.csv', 'shares.csv'];

/** Whether the parse reads the file with this lower-cased base name: the rest of the export can stay unread. */
export const readsFile = (name: string): boolean => PLAIN.includes(name) || (/endorsement|recommendation/.test(name) && name.endsWith('.csv'));

/** YYYY-MM-DD of a date as the export writes it ("13 Nov 2026" or "2026-11-13 10:00:00 UTC"), or ''. */
function isoDate(text: string): string {
  const t = Date.parse(/utc|z$|t/i.test(text) ? text : `${text} UTC`);
  return Number.isNaN(t) ? '' : new Date(t).toISOString().slice(0, 10);
}

/** The person a message is from: its sender's profile URL, or the name in `from`. */
const keyOf = (m: Message) => normUrl(m['sender profile url'] ?? '') || (m.from ?? '').toLowerCase();

/** Finds a sender or recipient URL matching `fullName` in `messages`, or falls back to `fullName`. */
function findOwnerKeyInMessages(messages: Message[], fullName: string): string {
  const senderMatch = messages.find((m) => (m.from ?? '').trim().toLowerCase() === fullName);
  if (senderMatch) return keyOf(senderMatch);
  for (const m of messages) {
    if ((m.to ?? '').trim().toLowerCase() !== fullName) continue;
    const to = (m['recipient profile urls'] ?? '').split(',').map(normUrl).filter(Boolean);
    if (to.length === 1) return to[0];
  }
  return fullName;
}

/** Who the owner is: `ownerUrl` (LINKEN_OWNER_URL), Profile.csv First+Last name, or most frequent sender in messages. */
function ownerOf(messages: Message[], ownerUrl: string | undefined, profileRows: Message[]): string {
  if (ownerUrl) return normUrl(ownerUrl);
  const first = (profileRows[0]?.['first name'] ?? '').trim();
  const last = (profileRows[0]?.['last name'] ?? '').trim();
  const fullName = `${first} ${last}`.trim().toLowerCase();
  if (fullName) return findOwnerKeyInMessages(messages, fullName);
  const counts = new Map<string, number>();
  for (const m of messages) counts.set(keyOf(m), (counts.get(keyOf(m)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/** The messages by conversation id, each thread oldest first. */
function groupThreads(messages: Message[]): Map<string, Message[]> {
  const threads = new Map<string, Message[]>();
  for (const m of messages) threads.set(m['conversation id'], [...(threads.get(m['conversation id']) ?? []), m]);
  for (const thread of threads.values()) thread.sort((a, b) => Date.parse(a.date) - Date.parse(b.date) || 0);
  return threads;
}

/** What the messages say about one person: how many each way, whether the owner started a thread, and how theirs opened. */
type Signals = { sent: number; received: number; started: boolean; opened: string[] };

/** The signals of `url`, added when there are none yet. */
function signalsOf(signals: Map<string, Signals>, url: string): Signals {
  if (!signals.has(url)) signals.set(url, { sent: 0, received: 0, started: false, opened: [] });
  return signals.get(url)!;
}

/** Counts one message into `signals`; `first` is true for the first message of its thread. */
function countMessage(signals: Map<string, Signals>, m: Message, first: boolean, owner: string): void {
  const to = (m['recipient profile urls'] ?? '').split(',').map(normUrl).filter(Boolean);
  if (to.length !== 1) return; // a group thread is not a relationship signal
  if (keyOf(m) === owner) {
    const mine = signalsOf(signals, to[0]);
    mine.sent++;
    if (first) mine.started = true;
    return;
  }
  const them = signalsOf(signals, keyOf(m));
  them.received++;
  if (first) them.opened.push(m.content ?? '');
}

/** Per person what was sent and received, and the date of every message. */
function messageSignals(threads: Map<string, Message[]>, owner: string) {
  const signals = new Map<string, Signals>();
  const dates: string[] = [];
  for (const thread of threads.values()) thread.forEach((m, i) => (dates.push(isoDate(m.date)), countMessage(signals, m, i === 0, owner)));
  return { signals, dates };
}

/** The "first last" names (lower case) a recommendation or endorsement CSV lists, from its first and last name columns. */
function namesIn(rows: string[][]): string[] {
  const at = rows.findIndex((r) => r.some((c) => /first name/i.test(c)));
  const head = (rows[at] ?? []).map((h) => h.trim().toLowerCase());
  const names: string[] = [];
  for (const r of rows.slice(at + 1)) {
    head.forEach((h, i) => {
      const last = head.indexOf(h.replace('first name', 'last name'));
      if (h.endsWith('first name') && last >= 0 && r[i] && r[last]) names.push(`${r[i]} ${r[last]}`.trim().toLowerCase());
    });
  }
  return names;
}

/** Endorsements and recommendations, either way: any profile URL in those files, and names from first/last columns. */
function endorsedIn(files: ReadonlyMap<string, string>): Set<string> {
  const endorsed = new Set<string>();
  for (const [name, text] of files) {
    if (!/endorsement|recommendation/.test(name) || !name.endsWith('.csv')) continue;
    for (const m of text.matchAll(/https?:\/\/[^\s",]*linkedin\.com\/in\/[^\s",]+/gi)) endorsed.add(normUrl(m[0]));
    for (const person of namesIn(parseCsv(text))) endorsed.add(person);
  }
  return endorsed;
}

const NO_SIGNALS: Signals = { sent: 0, received: 0, started: false, opened: [] };
const IDENTITY_HEADERS = ['first name', 'last name', 'url'] as const;

/**
 * Parses the export's files, each by its lower-cased base name (readsFile says which it reads). `ownerUrl` is the
 * member's own profile link when the caller knows it; otherwise Profile.csv or the messages decide.
 */
export function parseExport(files: ReadonlyMap<string, string>, ownerUrl?: string): Parsed {
  const table = (name: string, anchor: string) => (files.has(name) ? records(files.get(name)!, anchor) : []);
  const connectionKeys = [...files.keys()].filter((name) => name.split(/[/\\]/).pop()!.toLowerCase() === 'connections.csv');
  if (connectionKeys.length > 1) {
    throw new LinkError(`The export holds more than one Connections.csv (${connectionKeys.sort().join(', ')}). Keep only one Connections.csv or request a fresh export from LinkedIn. Nothing changed.`);
  }
  if (!files.has('connections.csv')) throw new LinkError('The export has no Connections.csv. Request the full archive at linkedin.com/mypreferences/d/download-my-data.');
  const conn = parseTable(files.get('connections.csv')!, 'first name');
  const recognized = conn.wellFormed && conn.head !== null && IDENTITY_HEADERS.every((k) => conn.head!.filter((h) => h === k).length === 1);
  if (!recognized) {
    throw new LinkError('Connections.csv does not have a recognized, well-formed First Name, Last Name, and URL schema. Request a fresh export from LinkedIn. Nothing changed.');
  }
  const rows = conn.rows;
  // LinkedIn's Download my data page says the export has no current companies or job titles as of December 2026 (read 2026-11-26).
  const carries = (key: string) => rows.some((p) => (p[key] ?? '') !== '');
  const has = { company: carries('company'), position: carries('position') };

  const messages = table('messages.csv', 'conversation id');
  const profileRows = table('profile.csv', 'first name');
  const owner = ownerOf(messages, ownerUrl, profileRows);
  const grouped = groupThreads(messages);
  const { signals, dates } = messageSignals(grouped, owner);
  const invited = new Set(
    table('invitations.csv', 'from')
      .filter((r) => (r.direction ?? '').toUpperCase() === 'OUTGOING')
      .flatMap((r) => [normUrl(r.inviteeprofileurl ?? ''), (r.to ?? '').trim().toLowerCase()].filter(Boolean)),
  );
  const endorsed = endorsedIn(files);
  const people = rows.map((p): Person => {
    const cell = (key: string) => p[key] ?? '';
    const url = normUrl(cell('url'));
    const s = signals.get(url) ?? NO_SIGNALS;
    const [first, last] = [cell('first name'), cell('last name')];
    const full = `${first} ${last}`.trim().toLowerCase();
    return {
      first, last, url, email: cell('email address').toLowerCase(), company: cell('company'), position: cell('position'),
      connected: isoDate(cell('connected on')), sent: s.sent, received: s.received, started: s.started, opened: [...s.opened],
      endorsed: endorsed.has(url) || endorsed.has(full), invited: invited.has(url) || invited.has(full),
    };
  });
  const seen = [...dates, ...people.map((p) => p.connected)].filter(Boolean).sort();
  const profile = profileRows[0] ?? {};
  const ownerProfile: { headline?: string; summary?: string; industry?: string } = {};
  for (const key of ['headline', 'summary', 'industry'] as const) if ((profile[key] ?? '') !== '') ownerProfile[key] = profile[key];
  const shareDates = [...new Set(table('shares.csv', 'date').map((r) => isoDate(r.date ?? '')).filter((d) => d !== ''))].sort();
  return {
    people, threads: waitingThreads(grouped, (m) => keyOf(m) === owner), has, from: seen[0] ?? null, to: seen.at(-1) ?? null, owner_found: owner !== '',
    connectionsSchema: 'recognized',
    ...(people.length === 0 || (has.company && has.position) ? {} : { note: NO_JOB_DATA }),
    ...(Object.keys(ownerProfile).length > 0 ? { ownerProfile } : {}),
    ...(shareDates.length > 0 ? { shareDates } : {}),
  };
}
