// SPDX-License-Identifier: Apache-2.0
// Export-only network allies (people_suggest and people_mark): fictional fixtures only, zero network calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readDoc, RECORD_FIX, stateOf, writeDoc } from '../src/state.ts';
import { StateCorruptError } from '../src/store.ts';
import { assertMode, liveConfig } from './fake-linkedin.ts';
import { call } from './rpc.ts';

const URL_OF = (slug: string) => `https://www.linkedin.com/in/example-${slug}`;

function setup() {
  const config = liveConfig();
  mkdirSync(config.home, { recursive: true });
  writeFileSync(join(config.home, 'mission.json'), JSON.stringify({
    company: 'Northstar',
    mission: 'open robotics',
    products: ['ShopBot'],
  }));
  const rows = [
    { first: 'Ada', last: 'Ally', url: URL_OF('ada'), email: '', company: 'Northstar Partner', position: 'Robotics Director', connected: '2025-01-10', sent: 2, received: 1, started: true, endorsed: true, invited: false, pitchFirst: false, keep: false, tier: 'PROTECTED', reason: 'thread' },
    { first: 'Bob', last: 'Builder', url: URL_OF('bob'), email: '', company: 'Midwest ShopBot Users', position: 'Plant Manager', connected: '2025-02-10', sent: 0, received: 0, started: false, endorsed: false, invited: false, pitchFirst: false, keep: false, tier: 'KEEP', reason: 'mission' },
    { first: 'Ned', last: 'Neutral', url: URL_OF('ned'), email: '', company: 'Generic Corp', position: 'Clerk', connected: '2025-03-01', sent: 0, received: 0, started: false, endorsed: false, invited: false, pitchFirst: false, keep: false, tier: 'REVIEW', reason: 'other' },
    { first: 'Sal', last: 'Sales', url: URL_OF('sal'), email: '', company: 'Pitch Co', position: 'Sales Rep', connected: '2025-01-01', sent: 0, received: 0, started: false, endorsed: false, invited: false, pitchFirst: true, keep: false, tier: 'REMOVE', reason: 'pitch' },
    { first: 'Rem', last: 'Removed', url: URL_OF('rem'), email: '', company: 'Northstar', position: 'Engineer', connected: '2025-01-01', sent: 0, received: 0, started: false, endorsed: false, invited: false, pitchFirst: false, keep: false, tier: 'KEEP', reason: 'mission', state: 'removed' },
  ];
  writeDoc(config, 'connections', rows);
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await call(config, undefined, name, args, env);
    return { isError: r.isError, text: r.content[0].text, json: r.isError ? undefined : JSON.parse(r.content[0].text) };
  };
  return { config, tool };
}

test('people_suggest ranks mission allies first and excludes REMOVE and removed rows', async () => {
  const { tool } = setup();
  const out = (await tool('people_suggest', { limit: 10 })).json;
  assert.equal(out.totalEligible, 3);
  assert.deepEqual(out.suggestions.map((s: { name: string }) => s.name), ['Ada Ally', 'Bob Builder', 'Ned Neutral']);
  assert.ok(out.suggestions[0].score >= out.suggestions[1].score);
  assert.ok(out.suggestions[0].reasons.some((r: string) => r.startsWith('mission match:')));
  assert.match(out.suggestions[0].starter, /Quick catch-up about/);
});

test('people_mark records decisions in linken.db at 600, hides marked URLs, and guards a corrupt record', async () => {
  const { config, tool } = setup();
  const marked = (await tool('people_mark', { url: URL_OF('ada'), action: 'contacted', note: 'Sent Q4 note' })).json;
  assert.equal(marked.marked, 'contacted');
  assert.deepEqual(marked.counts, { ally: 0, contacted: 1, skipped: 0 });
  assertMode(join(config.home, 'linken.db'), 0o600);
  assert.equal(readDoc<Record<string, { action: string }>>(config, 'grow-state', () => ({}))[URL_OF('ada')]?.action, 'contacted');

  const after = (await tool('people_suggest', { limit: 10 })).json;
  assert.deepEqual(after.suggestions.map((s: { name: string }) => s.name), ['Bob Builder', 'Ned Neutral']);

  const unknown = await tool('people_mark', { url: URL_OF('ghost'), action: 'ally' });
  assert.equal(unknown.isError, true);

  stateOf(config).sql.run("UPDATE docs SET body = '{broken' WHERE name = 'grow-state'");
  const corrupt = await tool('people_suggest', { limit: 5 });
  assert.equal(corrupt.isError, true);
  assert.equal(corrupt.text, `The "grow-state" record in ${join(config.home, 'linken.db')} is not readable JSON. ${RECORD_FIX}`);
  assert.throws(() => { throw new StateCorruptError('/tmp/grow-state.json'); }, StateCorruptError);
});
