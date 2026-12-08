// SPDX-License-Identifier: Apache-2.0
// A fictional LinkedIn data export at a member's real scale, for the CPU budget test. Every person is made up: first
// names carry a number and every profile slug starts with "example-". Same groups as tools/sample-export.mjs, repeated,
// with a seniority before each title and the person's number after each company, so nearly every job differs, as in a
// real network: a fixture of a few repeated jobs would hide what rating each one costs.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// [reason it rates as, position, company, days since connected, first names]; the last name is the reason.
const GROUPS: [string, string, string, number, string[]][] = [
  ['thread', 'Analyst', 'Acme Corp', 800, ['Ada', 'Ben', 'Cy', 'Dee']],
  ['endorsed', 'Designer', 'Northwind', 800, ['Eli', 'Fay', 'Gus']],
  ['new', 'Engineer', 'Globex', 20, ['Hal', 'Ivy', 'Jon', 'Kit']],
  ['pitch', 'Founder', 'Initech', 800, ['Lee', 'Mia', 'Ned', 'Oda']],
  ['sales', 'Sales Manager', 'Umbrella Co', 800, ['Pam', 'Quin', 'Rex', 'Sue', 'Tad']],
  ['spam', 'Growth Hacker', 'Fiverr', 800, ['Ula', 'Vin']],
  ['empty', '', '', 800, ['Xia', 'Yul', 'Zed']],
  ['low', 'Accountant', 'Hooli', 800, ['Abe', 'Bea', 'Cal', 'Dot', 'Eve', 'Fin']],
  ['other', 'Teacher', 'Stark School', 200, ['Gil', 'Hug', 'Ida', 'Jan', 'Kay', 'Lou']],
];
const SENIORITY = ['', 'Senior ', 'Lead ', 'Associate ', 'Principal '];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const q = (s: string) => `"${s.replaceAll('"', '""')}"`;
const slug = (first: string, last: string) => `https://www.linkedin.com/in/example-${first}-${last}`.toLowerCase();
const at = (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000);
const ago = (now: Date, days: number) => {
  const d = at(now, days);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};
const stamp = (d: Date) => `${d.toISOString().slice(0, 19).replace('T', ' ')} UTC`;

export interface BigExport {
  dir: string;
  connections: number;
  messages: number;
  urls: string[];
}

/**
 * Writes Connections.csv, messages.csv and Endorsement_Received_Info.csv for `count` fictional people into `dir`.
 * Thread people trade 3 messages with the owner, pitchers send 1, and every "other" person waits on a reply, so the
 * inbox holds about one thread in eight.
 */
export function writeBigExport(dir: string, count = 5000, now = new Date()): BigExport {
  mkdirSync(dir, { recursive: true });
  const kinds = GROUPS.flatMap(([reason, pos, co, days, firsts]) => firsts.map((first) => ({ first, reason, pos, co, days })));
  const people = Array.from({ length: count }, (_, i) => {
    const k = kinds[i % kinds.length];
    const first = `${k.first}${i}`;
    const job = k.pos ? { pos: `${SENIORITY[i % SENIORITY.length]}${k.pos}`, co: `${k.co} ${i}` } : {};
    return { ...k, ...job, first, url: slug(first, k.reason) };
  });
  const rows = people.map((p) => [p.first, p.reason, p.url, '', q(p.co), q(p.pos), ago(now, p.days)].join(','));
  writeFileSync(join(dir, 'Connections.csv'), ['Notes:', '"Fictional sample for Linken. Not real people."', '', 'First Name,Last Name,URL,Email Address,Company,Position,Connected On', ...rows, ''].join('\n'));

  const owner = ['Olive Owner', 'https://www.linkedin.com/in/example-olive-owner'];
  const lines: string[] = [];
  const msg = (id: string, from: string[], to: string[], day: number, text: string) =>
    lines.push([id, from[0], from[1], to[0], to[1], stamp(at(now, day)), q(text), 'INBOX'].join(','));
  people.forEach((p, i) => {
    const them = [`${p.first} ${p.reason}`, p.url];
    if (p.reason === 'thread') {
      msg(`t${i}`, owner, them, 40, 'Hello, good to meet you.');
      msg(`t${i}`, them, owner, 39, 'Likewise, and thanks for the note about the fusion meetup next month.');
      msg(`t${i}`, owner, them, 38, 'Talk soon.');
    } else if (p.reason === 'pitch') msg(`p${i}`, them, owner, 30, 'Hi! Can we book a call for 15 minutes about our services?');
    else if (p.reason === 'other') {
      msg(`o${i}`, owner, them, 12, 'Would you share how your school runs its robotics club?');
      msg(`o${i}`, them, owner, 10 - (i % 9), 'Happy to. We meet on Thursdays and the students pick the projects. Could you visit one week?');
    }
  });
  writeFileSync(join(dir, 'messages.csv'), ['CONVERSATION ID,FROM,SENDER PROFILE URL,TO,RECIPIENT PROFILE URLS,DATE,CONTENT,FOLDER', ...lines, ''].join('\n'));

  const endorsers = people.filter((p) => p.reason === 'endorsed').map((p) => `2025-01-01,Math,${p.first},${p.reason},${p.url},ACCEPTED`);
  writeFileSync(join(dir, 'Endorsement_Received_Info.csv'), ['Endorsement Date,Skill Name,Endorser First Name,Endorser Last Name,Endorser Public Url,Endorsement Status', ...endorsers, ''].join('\n'));
  return { dir, connections: count, messages: lines.length, urls: people.map((p) => p.url) };
}
