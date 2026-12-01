// SPDX-License-Identifier: Apache-2.0
// Group gate and member cleanup tests: fictional fixtures only, zero network calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { groupsCheck, groupsList, groupsMark } from '../src/groups.ts';
import type { Config } from '../src/core.ts';

const tmp = join(tmpdir(), `linken-groups-${process.pid}`);
const config: Config = { home: tmp, helper: ['/bin/false'] };
const raterFile = join(tmp, 'rater.json');

test('groups_list and groups_check enforce Colorado region/community fit, off-topic BD decline, and halt file', () => {
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  writeFileSync(raterFile, JSON.stringify({
    places: ['colorado', 'boulder', 'denver'],
    mission: ['founder', 'engineer', 'investor'],
  }));
  writeFileSync(join(tmp, 'groups.json'), JSON.stringify([{
    slug: 'colorado-startups',
    name: 'Colorado Startups',
    community: ['colorado startups'],
    off_topic_roles: ['business development', 'outsourcing'],
    spam_signals: ['guaranteed leads'],
    min_mutuals_trust: 5,
  }]));
  const env = { LINKEN_RATER: raterFile };

  assert.equal(groupsList(config, env).groups[0].slug, 'colorado-startups');

  const localReq = groupsCheck({ mode: 'request', headline: 'Startup Founder', location: 'Boulder, Colorado' }, config, env);
  assert.equal(localReq.verdict, 'APPROVE');

  const bdReq = groupsCheck({ mode: 'request', headline: 'Business Development Manager', company: 'Offshore Outsourcing Co', location: 'Remote' }, config, env);
  assert.equal(bdReq.verdict, 'DECLINE');

  const bdMember = groupsCheck({ mode: 'member', headline: 'Business Development Lead', company: 'Staffing Agency', location: 'Remote' }, config, env);
  assert.equal(bdMember.verdict, 'REMOVE');

  const outFounder = groupsCheck({ mode: 'request', headline: 'Startup Founder', location: 'Seattle, WA' }, config, env);
  assert.equal(outFounder.verdict, 'REVIEW');

  const trustedMember = groupsCheck({ mode: 'member', headline: 'Advisor', location: 'Remote', mutuals: 6 }, config, env);
  assert.equal(trustedMember.verdict, 'KEEP');

  const bareMember = groupsCheck({ mode: 'member', headline: 'Member', location: 'Remote' }, config, env);
  assert.equal(bareMember.verdict, 'REVIEW');

  const marked = groupsMark({ group: 'colorado-startups', mode: 'member', url: 'https://www.linkedin.com/in/example-bd/', action: 'removed' }, config, env);
  assert.equal(marked.marked, 'removed');
  assert.equal(groupsList(config, env).pace.today.done, 1);

  const warned = groupsMark({ group: 'colorado-startups', mode: 'member', action: 'warning', note: 'Rate prompt' }, config, env);
  assert.equal(warned.halted, true);
  assert.throws(() => groupsCheck({ mode: 'request', headline: 'Founder', location: 'Denver' }, config, env), /Halted/);
  rmSync(tmp, { recursive: true, force: true });
});
