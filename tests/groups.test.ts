// SPDX-License-Identifier: Apache-2.0
// Group gate and member cleanup tests: fictional fixtures only, zero network calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { groupsCheck, groupsList, groupsMark } from '../src/groups.ts';
import type { Config } from '../src/core.ts';
import { closeState } from '../src/state.ts';
import { call } from './rpc.ts';

const tmp = join(tmpdir(), `linken-groups-${process.pid}`);
const config: Config = { home: tmp, helper: ['/bin/false'] };
const raterFile = join(tmp, 'rater.json');

test('groups_list, groups_check, groups_mark, and MCP tools enforce gate tiers, cap, and halt file', async () => {
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  writeFileSync(raterFile, JSON.stringify({
    places: ['colorado', 'boulder', 'denver'],
    mission: ['founder', 'engineer', 'investor'],
    also_remove: ['seller'],
  }));
  writeFileSync(join(tmp, 'groups.json'), JSON.stringify([{
    slug: 'colorado-startups',
    name: 'Colorado Startups',
    community: ['colorado startups'],
    off_topic_roles: ['business development', 'outsourcing'],
    spam_signals: ['guaranteed leads'],
    min_mutuals_trust: 5,
  }]));
  const env = { LINKEN_RATER: raterFile, LINKEN_DAILY_CAP: '1' };

  const mcpList = JSON.parse((await call(config, undefined, 'groups_list', {}, env)).content[0].text);
  assert.equal(mcpList.groups[0].slug, 'colorado-startups');

  const localDev = JSON.parse((await call(config, undefined, 'groups_check', {
    mode: 'request', headline: 'Software Development & Architecture', location: 'Boulder, Colorado',
  }, env)).content[0].text);
  assert.equal(localDev.verdict, 'APPROVE');

  assert.equal(groupsCheck({ mode: 'request', headline: 'Seller Advisory Partner', location: 'Denver, Colorado' }, config, env).verdict, 'APPROVE');
  assert.equal(groupsCheck({ mode: 'request', headline: 'Business Development Manager', company: 'Offshore Outsourcing Co', location: 'Remote' }, config, env).verdict, 'DECLINE');
  assert.equal(groupsCheck({ mode: 'member', headline: 'Business Development Lead', company: 'Staffing Agency', location: 'Remote' }, config, env).verdict, 'REMOVE');
  assert.equal(groupsCheck({ mode: 'request', headline: 'Startup Founder', location: 'Seattle, WA' }, config, env).verdict, 'REVIEW');
  assert.equal(groupsCheck({ mode: 'member', headline: 'Advisor', location: 'Remote', mutuals: 6 }, config, env).verdict, 'KEEP');
  assert.equal(groupsCheck({ mode: 'member', headline: 'Member', location: 'Remote' }, config, env).verdict, 'REVIEW');
  assert.throws(() => groupsCheck({ group: 'missing-group', mode: 'request', headline: 'Founder' }, config, env), /not in groups\.json/);

  const marked = JSON.parse((await call(config, undefined, 'groups_mark', {
    group: 'colorado-startups', mode: 'member', url: 'https://www.linkedin.com/in/example-bd/', action: 'removed',
  }, env)).content[0].text);
  assert.equal(marked.marked, 'removed');
  const capped = groupsCheck({ mode: 'member', headline: 'Software Development', location: 'Remote' }, config, env);
  assert.equal(capped.pace_ok, false);
  assert.equal(capped.remaining_today, 0);

  const warned = groupsMark({ group: 'colorado-startups', mode: 'member', action: 'warning', note: 'Rate prompt' }, config, env);
  assert.equal(warned.halted, true);
  assert.throws(() => groupsCheck({ mode: 'request', headline: 'Founder', location: 'Denver' }, config, env), /Halted/);
  assert.equal(groupsList(config, env).pace.halted, true);
  closeState(tmp);
  rmSync(tmp, { recursive: true, force: true });
});
