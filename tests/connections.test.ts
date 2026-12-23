// SPDX-License-Identifier: Apache-2.0
// The connections feature: the CSV reader, the rater (one case per rule), archive_load on a tiny made-up export, and
// the pace, halt, check and re-load behavior of the other four tools. Every person here is fictional.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCsv, parseTable, records } from '../src/csv.ts';
import { gapRange, pace } from '../src/connections.ts';
import { loadKeep, loadRules, rate, scoreMissionValue, utcDaysBetween, type Row, type Rules } from '../src/rater.ts';
import { durableSql, sqlFiles, stateOf } from '../src/state.ts';
import { appendEvent, paceEvents, readConnections, StateCorruptError, type Event } from '../src/store.ts';
import { fakeDurableStorage } from './fake-durable.ts';
import { assertMode, liveConfig, tempDir } from './fake-linkedin.ts';
import { call } from './rpc.ts';
import { folderItems, makeZip } from './zip-writer.ts';

test('the CSV reader keeps quoted commas, doubled quotes and line breaks, and skips a preamble', () => {
  assert.deepEqual(parseCsv('a,b\r\n"x, y","say ""hi""\nbye"\r\nlast,'), [['a', 'b'], ['x, y', 'say "hi"\nbye'], ['last', '']]);
  assert.deepEqual(records('Notes:\n"A long\nnote"\n\nFirst Name,Last Name\nAda,Example\n', 'first name'), [{ 'first name': 'Ada', 'last name': 'Example' }]);
  const ok = parseTable('Notes:\n"A note"\n\nFirst Name,Last Name,URL\n\r\n', 'first name');
  assert.deepEqual(ok, { head: ['first name', 'last name', 'url'], rows: [], wellFormed: true });
  assert.equal(parseTable('Given Name,Last Name\nAda,Example\n', 'first name').head, null);
  for (const bad of ['First Name,Last Name,URL\n"', 'First Name,Last Name,URL\nAda,"Ex"ample,u\n', 'First Name,Last Name,URL\nAda,Ex"ample,u\n', 'First Name,Last Name,URL\n""\n']) {
    assert.equal(parseTable(bad, 'first name').wellFormed, false, JSON.stringify(bad));
  }
});

const NOW = new Date('2026-11-13T12:00:00Z');
const RULES: Rules = { new_days: 90, low_days: 365, pitch: [], sales: ['sales'], mission: ['fusion'], places: ['denver'], keep_files: [] };
const row = (over: Partial<Row>): Row => ({
  first: 'Ada', last: 'Example', url: 'https://www.linkedin.com/in/example-ada', email: '', company: 'Acme', position: 'Analyst',
  connected: '2024-01-01', sent: 0, received: 0, started: false, endorsed: false, invited: false, pitchFirst: false, keep: false, ...over,
});

test('the rater: one case per rule, first match wins', () => {
  const cases: [string, Partial<Row>, string, string][] = [
    ['1 mark keep', { mark: 'keep', position: 'Sales' }, 'KEEP', 'override'],
    ['1 mark remove', { mark: 'remove', started: true }, 'REMOVE', 'override'],
    ['2 started a thread', { started: true, pitchFirst: true }, 'PROTECTED', 'thread'],
    ['2 sent two messages', { sent: 2 }, 'PROTECTED', 'thread'],
    ['3 endorsed', { endorsed: true, position: 'Sales' }, 'PROTECTED', 'endorsed'],
    ['3b invited', { invited: true, position: 'Sales' }, 'PROTECTED', 'invited'],
    ['4 keep list', { keep: true, position: 'Sales' }, 'PROTECTED', 'keeplist'],
    ['5 new', { connected: '2026-10-20', position: 'Sales' }, 'PROTECTED', 'new'],
    ['5 new but pitching', { connected: '2026-10-20', pitchFirst: true }, 'REMOVE', 'pitch'],
    ['6 pitch', { pitchFirst: true, position: 'Fusion engineer' }, 'REMOVE', 'pitch'],
    ['6 pitch, but you replied once', { pitchFirst: true, sent: 1, received: 1 }, 'REVIEW', 'other'],
    ['7 sales', { position: 'Head of Sales', company: 'Fusion Labs' }, 'REMOVE', 'sales'],
    ['8 mission in position', { position: 'Fusion engineer' }, 'KEEP', 'mission'],
    ['8 place in company', { company: 'Denver Bank' }, 'KEEP', 'mission'],
    ['9 empty', { position: '', company: ' ' }, 'REMOVE', 'empty'],
    ['9 not empty: the export carried no job data', { position: '', company: '', jobUnknown: true }, 'REMOVE', 'low'],
    ['10 low', {}, 'REMOVE', 'low'],
    ['10 not low: messages', { received: 1 }, 'REVIEW', 'other'],
    ['11 other', { connected: '2026-03-01' }, 'REVIEW', 'other'],
  ];
  for (const [label, over, tier, reason] of cases) assert.deepEqual(rate(row(over), RULES, NOW), { tier, reason }, label);
});

test('a LINKEN_RATER overlay joins lists, replaces numbers and leaves the default alone', () => {
  const file = join(tempDir(), 'overlay.json');
  writeFileSync(file, JSON.stringify({ mission: ['geothermal'], places: ['denver'], low_days: 200 }));
  const merged = loadRules({ LINKEN_RATER: file });
  assert.deepEqual([merged.mission, merged.places, merged.low_days], [['geothermal'], ['denver'], 200]);
  assert.ok(merged.sales.includes('recruiter'));
  assert.deepEqual(loadRules({}).mission, []);
  const home = tempDir();
  mkdirSync(join(home, '.linken'));
  writeFileSync(join(home, '.linken', 'rater.json'), JSON.stringify({ mission: ['geothermal'] }));
  assert.deepEqual(loadRules({ HOME: home }).mission, ['geothermal'], 'found in ~/.linken with no setting');
  assert.deepEqual([loadRules({ HOME: home }).low_days, loadRules({ HOME: home, LINKEN_RATER: file }).low_days], [365, 200], 'LINKEN_RATER wins');
  const starter = JSON.parse(readFileSync(new URL('../rules/starter.startups.json', import.meta.url), 'utf8'));
  assert.ok(starter.mission.includes('founder') && starter.places.length === 0, 'starter: generic words, no places');
});

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ago = (days: number) => {
  const d = new Date(Date.now() - days * 86_400_000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};
const URL_OF = (slug: string) => `https://www.linkedin.com/in/example-${slug}`;
const PEOPLE: [string, string, string, string, number][] = [
  // first, last, position, company, days since connected
  ['Pat', 'Pitch', 'Analyst', 'Acme', 800],
  ['Tom', 'Thread', 'Analyst', 'Acme', 800],
  ['Sam', 'Sales', 'Sales Manager', 'Acme', 800],
  ['Nia', 'Nobody', '', '', 800],
  ['Lou', 'Low', 'Analyst', 'Acme', 800],
  ['Neo', 'New', 'Analyst', 'Acme', 10],
  ['Eve', 'Endorser', 'Analyst', 'Acme', 800],
  ['Kay', 'Keep', 'Analyst', 'Acme', 800],
  ['Quentin', 'Quote', 'Line one\nLine two', 'Acme, Inc', 200],
];

/** A tiny export in a fresh folder: Connections.csv with a preamble, messages, an endorsement file, an invitation file. */
function exportFolder(): string {
  const dir = join(tempDir(), 'export', 'Basic_LinkedInDataExport');
  mkdirSync(dir, { recursive: true });
  const q = (s: string) => `"${s.replaceAll('"', '""')}"`;
  const connections = PEOPLE.map(([f, l, p, c, d]) => [f, l, URL_OF(f.toLowerCase()), '', q(c), q(p), ago(d)].join(','));
  writeFileSync(join(dir, 'Connections.csv'), ['Notes:', '"Made up, for tests."', '', 'First Name,Last Name,URL,Email Address,Company,Position,Connected On', ...connections, ''].join('\n'));
  const msg = (id: string, from: string, to: string, date: string, text: string) =>
    [id, from, URL_OF(from.toLowerCase()), to, URL_OF(to.toLowerCase()), `2026-0${date} 10:00:00 UTC`, text, 'INBOX'].join(',');
  writeFileSync(
    join(dir, 'messages.csv'),
    ['CONVERSATION ID,FROM,SENDER PROFILE URL,TO,RECIPIENT PROFILE URLS,DATE,CONTENT,FOLDER',
      msg('c1', 'Olive', 'Tom', '1-02', 'hello'), msg('c1', 'Tom', 'Olive', '1-03', 'hi'),
      msg('c2', 'Pat', 'Olive', '2-01', 'Please book a call with me'),
      msg('c3', 'Olive', 'Gus', '3-01', 'one'), msg('c4', 'Olive', 'Gus', '3-02', 'two'), ''].join('\n'),
  );
  writeFileSync(join(dir, 'Endorsement_Received_Info.csv'), `Endorsement Date,Skill Name,Endorser First Name,Endorser Last Name,Endorser Public Url,Endorsement Status\n2025-01-01,Math,Eve,Endorser,${URL_OF('eve')},ACCEPTED\n`);
  writeFileSync(join(dir, 'Invitations.csv'), 'From,To,Sent At,Message,Direction\nOlive,Gus,"1/1/26, 1:00 AM",,OUTGOING\n');
  return dir;
}

function setup() {
  const config = liveConfig();
  const dir = tempDir();
  const keep = join(dir, 'keep.csv');
  writeFileSync(keep, `first_name,last_name,url\nKay,Keep,\n`);
  const overlay = join(dir, 'overlay.json');
  writeFileSync(overlay, JSON.stringify({ mission: ['fusion'], places: ['denver'], keep_files: [keep] }));
  const halt = join(dir, 'halt.txt');
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, LINKEN_GAP: '0-0', LINKEN_RATER: overlay, LINKEN_HALT_FILE: halt };
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await call(config, undefined, name, args, env);
    return { isError: r.isError, text: r.content[0].text, json: r.isError ? undefined : JSON.parse(r.content[0].text) };
  };
  return { config, env, halt, tool };
}

test('archive_load rates a tiny export and stores it in linken.db at 600', async () => {
  const { config, tool } = setup();
  const out = (await tool('archive_load', { path: exportFolder() })).json;
  assert.equal(out.connections, 9);
  assert.deepEqual(out.by_reason, { pitch: 1, thread: 1, sales: 1, empty: 1, low: 1, new: 1, endorsed: 1, keeplist: 1, other: 1 });
  assert.deepEqual(out.by_tier, { REMOVE: 4, PROTECTED: 4, REVIEW: 1 });
  assert.equal(out.owner_found, true);
  assert.ok(out.from < out.to && /^\d{4}-\d\d-\d\d$/.test(out.from));
  assertMode(join(config.home, 'linken.db'), 0o600);
  assert.equal(readConnections(config).length, 9);
  const quote = (await tool('connections_list', { reason: 'other' })).json.rows[0];
  assert.deepEqual([quote.position, quote.company], ['Line one\nLine two', 'Acme, Inc']);
  assert.equal((await tool('connections_list', { tier: 'REMOVE', limit: 2 })).json.rows.length, 2);
  assert.equal((await tool('connections_next')).json.reason, 'pitch');
});

test('archive_load reads a zip into LINKEN_HOME/archive, with no unzip program', async () => {
  const { config, tool } = setup();
  const folder = exportFolder();
  const zip = join(tempDir(), 'export.zip');
  writeFileSync(zip, makeZip(folderItems(folder, join(folder, '..'))));
  assert.equal((await tool('archive_load', { path: zip })).json.connections, 9);
  assert.ok(existsSync(join(config.home, 'archive', 'Basic_LinkedInDataExport', 'Connections.csv')));
  assertMode(join(config.home, 'archive'), 0o700);
});

test('archive_load reads a zip that /usr/bin/zip wrote', { skip: !existsSync('/usr/bin/zip') }, async () => {
  const { tool } = setup();
  const folder = exportFolder();
  const zip = join(tempDir(), 'export.zip');
  execFileSync('/usr/bin/zip', ['-q', '-r', zip, '.'], { cwd: join(folder, '..') });
  assert.equal((await tool('archive_load', { path: zip })).json.connections, 9);
});

test('archive_load protects anyone the owner invited, by profile link or by name', async () => {
  const { tool } = setup();
  const dir = join(tempDir(), 'export');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'Connections.csv'), `First Name,Last Name,URL,Email Address,Company,Position,Connected On\nIvy,Invited,${URL_OF('ivy')},,Acme,Sales Manager,${ago(800)}\nNed,Named,${URL_OF('ned')},,Acme,Sales Manager,${ago(800)}\nSol,Sales,${URL_OF('sol')},,Acme,Sales Manager,${ago(800)}\n`);
  writeFileSync(join(dir, 'Invitations.csv'), `From,To,Sent At,Message,Direction,inviterProfileUrl,inviteeProfileUrl\nOlive,Ivy Invited,"1/1/26, 1:00 AM",,OUTGOING,${URL_OF('olive')},${URL_OF('ivy')}\nOlive,Ned Named,"1/1/26, 1:00 AM",,OUTGOING,,\nSol Sales,Olive,"1/1/26, 1:00 AM",,INCOMING,${URL_OF('sol')},${URL_OF('olive')}\n`);
  assert.deepEqual((await tool('archive_load', { path: dir })).json.by_reason, { invited: 2, sales: 1 });
});

test('a missing Connections.csv is a tool error', async () => {
  const { tool } = setup();
  const empty = tempDir();
  const r = await tool('archive_load', { path: empty });
  assert.equal(r.isError, true);
  assert.match(r.text, /no Connections\.csv/);
});

test('archive_load refuses unreadable or ambiguous Connections.csv and keeps prior mark and note (#293)', async () => {
  const { config, tool } = setup();
  const folder = exportFolder();
  await tool('archive_load', { path: folder });
  await tool('connections_mark', { url: URL_OF('lou'), action: 'keep', note: 'Keep fictional note' });
  const before = readConnections(config);

  const badDir = tempDir();
  writeFileSync(join(badDir, 'Connections.csv'), `Given Name,Family Name,Profile\nAda,Example,${URL_OF('ada')}\n`);
  const badRes = await tool('archive_load', { path: badDir, snapshot: { capturedAt: '2026-11-02', complete: true } });
  assert.equal(badRes.isError, true);
  assert.match(badRes.text, /recognized, well-formed/);
  assert.deepEqual(readConnections(config), before);

  const ambDir = tempDir();
  mkdirSync(join(ambDir, 'a'), { recursive: true });
  mkdirSync(join(ambDir, 'z'), { recursive: true });
  writeFileSync(join(ambDir, 'a', 'Connections.csv'), `First Name,Last Name,URL\nAda,Example,${URL_OF('ada')}\n`);
  writeFileSync(join(ambDir, 'z', 'CONNECTIONS.CSV'), `Given Name,Family Name,Profile\nAda,Example,${URL_OF('ada')}\n`);
  const ambRes = await tool('archive_load', { path: ambDir, snapshot: { capturedAt: '2026-11-02', complete: true } });
  assert.equal(ambRes.isError, true);
  assert.match(ambRes.text, /more than one Connections\.csv/);
  assert.deepEqual(readConnections(config), before);
});

test('re-loading keeps marks and removed states, and next returns rows in reason order', async () => {
  const { tool } = setup();
  const folder = exportFolder();
  await tool('archive_load', { path: folder });
  await tool('connections_mark', { url: URL_OF('lou'), action: 'keep' });
  await tool('connections_mark', { url: URL_OF('pat'), action: 'removed' });
  assert.match((await tool('connections_mark', { url: URL_OF('pat'), action: 'skipped' })).text, /removal is final/);
  assert.equal((await tool('connections_next')).json.reason, 'empty');
  await tool('archive_load', { path: folder });
  const rows = (await tool('connections_list', { limit: 100 })).json.rows;
  assert.equal(rows.find((r: { name: string }) => r.name === 'Lou Low').reason, 'override');
  assert.equal(rows.some((r: { name: string }) => r.name === 'Pat Pitch'), false);
  const unknown = await tool('connections_mark', { url: URL_OF('zed'), action: 'skipped' });
  assert.equal(unknown.isError, true);
});

test('connections_check: REMOVE only when the page agrees with the export', async () => {
  const { tool } = setup();
  await tool('archive_load', { path: exportFolder() });
  const page = { url: URL_OF('sam'), name: 'Sam Sales', degree: '1st', location: 'Austin, Texas', headline: 'Sales lead' };
  const verdict = async (over: Record<string, string>) => (await tool('connections_check', { ...page, ...over })).json;
  assert.deepEqual(await verdict({}), { verdict: 'SKIP', level: 'seller', reason: 'seller: a sales title' });
  assert.match((await verdict({ name: 'Someone Else' })).reason, /name/);
  assert.match((await verdict({ degree: '2nd' })).reason, /1st/);
  assert.match((await verdict({ location: 'Denver, Colorado' })).reason, /rescue place/);
  assert.match((await verdict({ headline: 'Fusion researcher' })).reason, /mission/);
  assert.equal((await verdict({ url: URL_OF('pat'), name: 'Pat Pitch', headline: 'Fusion researcher' })).verdict, 'SKIP');
  assert.equal((await verdict({ url: URL_OF('pat'), name: 'Pat Pitch', headline: 'Growth consultant' })).verdict, 'REMOVE');
  assert.match((await verdict({ url: URL_OF('tom'), name: 'Tom Thread' })).reason, /^core: thread/);
  const nia = { url: URL_OF('nia'), name: 'Nia Nobody', headline: '', company: '' };
  assert.equal((await tool('connections_check', { ...page, ...nia, mutuals: 3 })).json.verdict, 'REMOVE');
  assert.equal((await tool('connections_check', { ...page, ...nia, mutuals: 40 })).json.verdict, 'SKIP');
  assert.match((await tool('connections_check', { ...page, ...nia })).json.reason, /no live proof/);
  assert.match((await verdict({ url: URL_OF('zed') })).reason, /not in the loaded/);
});

const removed = (at: number, count: number) => Array.from({ length: count }, (_, i) => ({ time: new Date(at - i * 1000).toISOString(), url: `u${i}`, action: 'removed' }));

test('pace: the ramp by distinct days, the sitting cap, and a new sitting after 30 minutes idle', () => {
  const now = new Date('2026-11-13T12:00:00Z');
  const onDays = (n: number) => Array.from({ length: n }, (_, i) => ({ time: `2026-11-0${i + 1}T10:00:00Z`, url: 'u', action: 'removed' }));
  assert.deepEqual([0, 2, 3, 6, 7].map((n) => [pace(onDays(n), now).dailyCap, pace(onDays(n), now).sittingCap]), [[25, 25], [25, 25], [50, 25], [50, 25], [80, 40]]);
  const busy = pace(removed(now.getTime() - 60_000, 10), now);
  assert.equal(busy.doneSitting, 10);
  assert.equal(pace(removed(now.getTime() - 31 * 60_000, 10), now).doneSitting, 0);
  const warned = [...onDays(7), { time: '2026-11-08T10:00:00Z', url: '', action: 'warning' }];
  assert.equal(pace(warned, now).dailyCap, 25);
});

test('the pace reads a cut of the events and answers as it would on every event', () => {
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let run = 0; run < 80; run++) {
    // Half the runs end just after the member's midnight, so a sitting reaches back into yesterday.
    const now = run % 2 ? new Date(2026, 10, 20, 0, 20) : new Date(2026, 10, 20, 15, 0);
    const sql = durableSql(fakeDurableStorage());
    const config = { ...liveConfig(), state: { sql, files: sqlFiles(sql) } };
    // Fictional runs, drawn back from now: sittings of removals and skips, some marks and warnings, quiet days. Every
    // fifth run sits for hours, so a sitting runs past one page of the cut.
    const scale = run % 5 === 0 ? 8 : 40;
    const all: Event[] = [];
    const start = now.getTime() - (1 + random() * 14) * 86_400_000;
    for (let t = now.getTime() - random() * 20 * 60_000; t > start; t -= random() < (run % 5 === 0 ? 0.99 : 0.9) ? random() * scale * 60_000 : random() * 2 * 86_400_000) {
      const r = random();
      all.unshift({ time: new Date(t).toISOString(), url: `u${all.length}`, action: r < 0.02 ? 'warning' : r < 0.2 ? 'skipped' : r < 0.24 ? 'keep' : 'removed' });
    }
    for (const e of all) appendEvent(config, e);
    assert.deepEqual(pace(paceEvents(config, now), now), pace(all, now), `run ${run}, ${all.length} events`);
  }
});

test('connections_next: daily cap, sitting cap, and the gap setting', async (t) => {
  const { config, tool } = setup();
  await tool('archive_load', { path: exportFolder() });
  // Local noon, so 40 minutes back is still today: run near midnight, the caps counted yesterday's removals (#219).
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 20, 12, 0).getTime() });
  const seed = (events: Event[]) => {
    stateOf(config).sql.run('DELETE FROM events');
    for (const e of events) appendEvent(config, e);
  };
  seed(removed(Date.now() - 60_000, 25));
  assert.match((await tool('connections_next')).text, /Daily cap/);
  const earlier = [1, 2, 3, 4].map((d) => ({ time: new Date(Date.now() - d * 86_400_000).toISOString(), url: 'u', action: 'removed' }));
  seed([...earlier, ...removed(Date.now() - 60_000, 25)]);
  assert.match((await tool('connections_next')).text, /Sitting cap/);
  seed([...earlier, ...removed(Date.now() - 40 * 60_000, 25)]);
  const next = await tool('connections_next');
  assert.equal(next.json.remaining_today, 25);
  assert.equal(next.json.url, URL_OF('pat'));
});

test('a warning writes the halt file and stops connections_next and post_publish', async () => {
  const { halt, tool } = setup();
  await tool('archive_load', { path: exportFolder() });
  assert.equal((await tool('connections_next')).isError, undefined);
  await tool('connections_mark', { url: URL_OF('pat'), action: 'warning', note: 'We noticed unusual activity' });
  assert.match(readFileSync(halt, 'utf8'), /unusual activity/);
  assert.match((await tool('connections_next')).text, /Halted/);
  assert.match((await tool('post_publish', { text: 'Hello' })).text, /Halted/);
});

test('with LINKEN_HALT_FILE unset the halt file is LINKEN_HOME/halt, and a warning stops next and post_publish', async () => {
  const { config, env, tool: withVar } = setup();
  const unset = { ...env, LINKEN_HALT_FILE: undefined };
  const tool = async (name: string, args: Record<string, unknown> = {}) => (await call(config, undefined, name, args, unset)).content[0].text;
  await withVar('archive_load', { path: exportFolder() });
  await tool('connections_mark', { url: URL_OF('pat'), action: 'warning', note: 'slow down' });
  assertMode(join(config.home, 'halt'), 0o600);
  assert.match(await tool('connections_next'), /Halted/);
  assert.match(await tool('post_publish', { text: 'Hello' }), /Halted/);
});

test('a symlinked Connections.csv in the folder is ignored; a zip holding a symlink is refused', async () => {
  const { tool } = setup();
  if (process.platform !== 'win32') {
    const dir = tempDir();
    writeFileSync(join(tempDir(), 'real.csv'), 'x');
    symlinkSync(join(exportFolder(), 'Connections.csv'), join(dir, 'Connections.csv'));
    assert.match((await tool('archive_load', { path: dir })).text, /no Connections\.csv/);
  }
  const zip = join(tempDir(), 'link.zip');
  writeFileSync(zip, makeZip([{ name: 'Connections.csv', data: '/etc/passwd', method: 0, mode: 0o120777 }]));
  const r = await tool('archive_load', { path: zip });
  assert.equal(r.isError, true);
  assert.match(r.text, /symbolic link/);
});

test('a malformed LINKEN_GAP falls back to 15-45 instead of NaN', () => {
  assert.deepEqual([undefined, 'soon', '5', '1-', '2-4', '0-0'].map(gapRange), [[15, 45], [15, 45], [15, 45], [15, 45], [2, 4], [0, 0]]);
});

test('keep-list headers match with spaces or underscores, in any case', async () => {
  const keep = join(tempDir(), 'site.csv');
  writeFileSync(keep, '"Email","First Name","Last Name"\n,Kay,Keep\n');
  const overlay = join(tempDir(), 'o.json');
  writeFileSync(overlay, JSON.stringify({ keep_files: [keep] }));
  const rules = loadRules({ LINKEN_RATER: overlay });
  assert.equal(loadKeep(rules).names.has('kay keep'), true);
});

test('Profile.csv identifies archive owner even when a spammer sends more messages', async () => {
  const { tool } = setup();
  const dir = join(tempDir(), 'export-profile');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'Profile.csv'), 'First Name,Last Name,Headline\nOlive,Owner,Founder\n');
  writeFileSync(join(dir, 'Connections.csv'), `First Name,Last Name,URL,Email Address,Company,Position,Connected On\nSyd,Spammer,${URL_OF('syd')},,Sales Co,SDR,${ago(400)}\n`);
  const rows = [
    ['c1', 'Syd Spammer', URL_OF('syd'), 'Olive Owner', URL_OF('olive'), '2026-01-01 10:00:00 UTC', 'hi', 'INBOX'].join(','),
    ['c2', 'Syd Spammer', URL_OF('syd'), 'Olive Owner', URL_OF('olive'), '2026-01-02 10:00:00 UTC', 'book a call', 'INBOX'].join(','),
    ['c3', 'Syd Spammer', URL_OF('syd'), 'Olive Owner', URL_OF('olive'), '2026-01-03 10:00:00 UTC', 'following up', 'INBOX'].join(','),
  ];
  writeFileSync(join(dir, 'messages.csv'), ['CONVERSATION ID,FROM,SENDER PROFILE URL,TO,RECIPIENT PROFILE URLS,DATE,CONTENT,FOLDER', ...rows, ''].join('\n'));
  const loaded = (await tool('archive_load', { path: dir })).json;
  assert.equal(loaded.inbox_waiting, 3, 'all 3 threads wait on Olive even though Syd sent more messages');
});

test('archive_load refuses to overwrite a corrupt connections.json left by Linken 1.2, and the file stays', async () => {
  const { config, tool } = setup();
  mkdirSync(config.home, { recursive: true });
  const file = join(config.home, 'connections.json');
  writeFileSync(file, '{corrupt-state');
  const res = await tool('archive_load', { path: exportFolder() });
  assert.equal(res.isError, true);
  assert.equal(res.text, `${file} is not readable JSON. Fix or delete it.`);
  assert.equal(readFileSync(file, 'utf8'), '{corrupt-state');
  assert.throws(() => { throw new StateCorruptError('/tmp/x.json'); }, StateCorruptError);
});

test('connections_summary reports 30k capacity headroom, utcDaysBetween avoids drift, and scoreMissionValue ranks allies', async () => {
  assert.equal(utcDaysBetween('2026-10-20', new Date('2026-11-13T23:59:59Z')), 24);
  const ally = scoreMissionValue(row({ position: 'Fusion Lead', company: 'Colorado Tech', sent: 2, tier: 'PROTECTED' }), ['fusion']);
  assert.equal(ally.valueTier, 'ally');
  assert.ok(ally.missionScore >= 75);
  const prune = scoreMissionValue(row({ tier: 'REMOVE' }), ['fusion']);
  assert.equal(prune.valueTier, 'prune_candidate');
  const { tool } = setup();
  await tool('archive_load', { path: exportFolder() });
  const summary = (await tool('connections_summary')).json;
  assert.deepEqual(summary.capacity, { limit: 30000, active: 9, headroom: 29991, pct: 0, prune: 2 });
});
