// SPDX-License-Identifier: Apache-2.0
// Tests analytics_sync across Community Management endpoints, validation, partial 403 warnings, Outcome Ledger, and Worker SQLite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readGameState } from '../src/game.ts';
import { durableSql, readDoc, sqlFiles } from '../src/state.ts';
import { fakeDurableStorage } from './fake-durable.ts';
import { POST_URN, fakeLinkedIn, liveConfig, reply } from './fake-linkedin.ts';
import { call } from './rpc.ts';

test('analytics_sync fetches single-post metrics + followers and updates Outcome Ledger and XP', async () => {
  const counts: Record<string, number> = { IMPRESSION: 1200, MEMBERS_REACHED: 800, REACTION: 35, COMMENT: 8, RESHARE: 4 };
  const linkedin = fakeLinkedIn({
    'GET /rest/memberCreatorPostAnalytics': (spec) => reply(200, { elements: [{ count: counts[new URL(spec.url).searchParams.get('queryType') ?? ''] ?? 0 }] }),
    'GET /rest/memberFollowersCount': () => reply(200, { elements: [{ memberFollowersCount: 512 }] }),
  });
  const config = liveConfig();
  const res = await call(config, linkedin.transport, 'analytics_sync', { post: `https://www.linkedin.com/feed/update/${POST_URN}/`, title: 'Launch Metrics', pillar: 'Build Proof' });
  assert.notEqual(res.isError, true, res.content[0].text);
  const body = JSON.parse(res.content[0].text);
  assert.equal(body.scope, 'post');
  assert.equal(body.metrics.IMPRESSION.total, 1200);
  assert.equal(body.followers.lifetime, 512);
  assert.equal(body.outcome.rareDrop, true);
  assert.equal(readGameState(config).hero.xp, 40);
  assert.ok(linkedin.calls.some((c) => decodeURIComponent(c.url).includes(`(share:${POST_URN})`)));
});

test('analytics_sync supports ugcPost daily me sync, followers dateRange, connections via /rest/me fallback, and durableSql', async () => {
  const ugc = 'urn:li:ugcPost:7325786486870552578';
  const sql = durableSql(fakeDurableStorage());
  const config = { ...liveConfig(), state: { sql, files: sqlFiles(sql) } };
  const linkedin = fakeLinkedIn({
    'GET /rest/memberCreatorPostAnalytics': () => reply(200, { elements: [{ count: 15, dateRange: { start: { year: 2026, month: 5, day: 4 } } }] }),
    'GET /rest/memberFollowersCount': () => reply(200, { elements: [{ memberFollowersCount: 3, dateRange: { start: { year: 2026, month: 5, day: 4 } } }] }),
    'GET /rest/connections/': () => reply(200, { firstDegreeSize: 420 }),
    'GET /v2/userinfo': () => reply(403, { message: 'Use /rest/me' }),
    'GET /rest/me': () => reply(200, { id: 'cm99', localizedFirstName: 'Ada', localizedLastName: 'Lovelace' }),
  });
  const meRes = JSON.parse((await call(config, linkedin.transport, 'analytics_sync', { metrics: ['IMPRESSION', 'REACTION'], aggregation: 'DAILY', start: '2026-05-04', end: '2026-05-06' })).content[0].text);
  assert.equal(meRes.metrics.IMPRESSION.daily[0].date, '2026-05-04');
  assert.equal(meRes.followers.total, 3);
  assert.equal(meRes.connections.firstDegreeSize, 420);
  assert.equal(readDoc<{ connections?: { firstDegreeSize: number } }>(config, 'analytics-snapshot', () => ({})).connections?.firstDegreeSize, 420);

  const ugcRes = JSON.parse((await call(config, linkedin.transport, 'analytics_sync', { post: ugc, metrics: ['IMPRESSION'], includeFollowers: false, recordOutcome: false })).content[0].text);
  assert.equal(ugcRes.post, ugc);
  assert.ok(linkedin.calls.some((c) => decodeURIComponent(c.url).includes(`(ugc:${ugc})`)));
});

test('analytics_sync validates inputs, handles partial 403 warnings, propagates 401, refuses server token, and respects dry-run', async () => {
  const linkedin = fakeLinkedIn({
    'GET /rest/memberCreatorPostAnalytics': () => reply(403, { message: 'Awaiting Community Management approval' }),
    'GET /rest/memberFollowersCount': () => reply(200, { elements: [{ memberFollowersCount: 88 }] }),
    'GET /rest/connections/': () => reply(403, { message: 'Missing r_1st_connections_size' }),
  });
  const config = liveConfig();
  const partial = JSON.parse((await call(config, linkedin.transport, 'analytics_sync', { metrics: ['IMPRESSION'] })).content[0].text);
  assert.equal(partial.followers.lifetime, 88);
  assert.equal(partial.warnings.length, 2);

  for (const bad of [{ post: 'urn:li:activity:123' }, { start: '2026-05-01' }, { start: '2026-05-10', end: '2026-05-05' }, { start: '2026-02-30', end: '2026-03-02' }, { aggregation: 'DAILY', metrics: ['MEMBERS_REACHED'] }]) {
    assert.equal((await call(config, linkedin.transport, 'analytics_sync', bad)).isError, true, JSON.stringify(bad));
  }
  const dry = JSON.parse((await call({ ...config, dryRun: true }, undefined, 'analytics_sync', { post: POST_URN })).content[0].text);
  assert.equal(dry.dry_run, true);
  assert.equal(dry.requests.length, 6);
  assert.equal(readDoc<unknown[]>(config, 'post-log', () => []).length, 0);

  const expired = fakeLinkedIn({ 'GET /rest/memberCreatorPostAnalytics': () => reply(401, { message: 'Expired' }) });
  assert.equal((await call(config, expired.transport, 'analytics_sync', { metrics: ['IMPRESSION'] })).isError, true);

  const envTok = await call(config, linkedin.transport, 'analytics_sync', {}, { LINKEDIN_ACCESS_TOKEN: 'secret-token' });
  assert.equal(envTok.isError, true);
  assert.match(envTok.content[0].text, /LINKEDIN_ACCESS_TOKEN is set/);
});
