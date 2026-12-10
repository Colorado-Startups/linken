// SPDX-License-Identifier: Apache-2.0
// Tests analytics_sync across Community Management endpoints, pagination, deduplication, validation, and Worker SQLite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readGameState } from '../src/game.ts';
import { durableSql, readDoc, sqlFiles } from '../src/state.ts';
import { fakeDurableStorage } from './fake-durable.ts';
import { POST_URN, fakeLinkedIn, liveConfig, reply } from './fake-linkedin.ts';
import { call } from './rpc.ts';

test('analytics_sync fetches post + followers once, deduplicates Outcome Ledger/XP, and preserves snapshot connections', async () => {
  const counts: Record<string, number> = { IMPRESSION: 1200, MEMBERS_REACHED: 800, REACTION: 35, COMMENT: 8, RESHARE: 4 };
  const linkedin = fakeLinkedIn({
    'GET /rest/memberCreatorPostAnalytics': (spec) => reply(200, { elements: [{ count: counts[new URL(spec.url).searchParams.get('queryType') ?? ''] ?? 0 }] }),
    'GET /rest/memberFollowersCount': () => reply(200, { elements: [{ memberFollowersCount: 512 }] }),
    'GET /rest/connections/': () => reply(200, { firstDegreeSize: 420 }),
  });
  const config = liveConfig();
  await call(config, linkedin.transport, 'analytics_sync', { aggregation: 'DAILY', start: '2026-05-04', end: '2026-05-06' });
  const partialPost = JSON.parse((await call(config, linkedin.transport, 'analytics_sync', { post: POST_URN, metrics: ['IMPRESSION'] })).content[0].text);
  assert.equal(partialPost.outcomeRecorded, false);
  assert.equal(readDoc<unknown[]>(config, 'post-log', () => []).length, 0);
  assert.equal(readGameState(config).hero.xp, 0);
  const r1 = JSON.parse((await call(config, linkedin.transport, 'analytics_sync', { post: `https://www.linkedin.com/feed/update/${POST_URN}/`, title: 'Launch Metrics' })).content[0].text);
  const r2 = JSON.parse((await call(config, linkedin.transport, 'analytics_sync', { post: POST_URN })).content[0].text);
  assert.equal(r1.outcomeRecorded, true);
  assert.equal(r1.outcome.comments, 8);
  assert.equal(r1.outcome.reactions, 35);
  assert.equal(r1.outcome.rareDrop, true);
  assert.equal(r2.outcomeRecorded, false);
  assert.equal(readGameState(config).hero.xp, 40);
  assert.equal(readDoc<unknown[]>(config, 'post-log', () => []).length, 1);
  assert.equal(readDoc<{ connections?: { firstDegreeSize: number } }>(config, 'analytics-snapshot', () => ({})).connections?.firstDegreeSize, 420);
  assert.ok(linkedin.calls.some((c) => decodeURIComponent(c.url).includes(`(share:${POST_URN})`)));
});

test('analytics_sync paginates DAILY series, picks safe DAILY defaults, supports ugcPost, /rest/me fallback, and durableSql', async () => {
  const ugc = 'urn:li:ugcPost:7325786486870552578';
  const sql = durableSql(fakeDurableStorage());
  const config = { ...liveConfig(), state: { sql, files: sqlFiles(sql) } };
  const linkedin = fakeLinkedIn({
    'GET /rest/memberCreatorPostAnalytics': (spec) => {
      const start = Number(new URL(spec.url).searchParams.get('start') ?? '0');
      const day = start === 0 ? 4 : 5;
      return reply(200, { elements: [{ count: 10 + day, dateRange: { start: { year: 2026, month: 5, day } } }], paging: { links: start === 0 ? [{ rel: 'next' }] : [] } });
    },
    'GET /rest/memberFollowersCount': () => reply(200, { elements: [{ memberFollowersCount: 3, dateRange: { start: { year: 2026, month: 5, day: 4 } } }] }),
    'GET /rest/connections/': () => reply(200, { firstDegreeSize: 420 }),
    'GET /v2/userinfo': () => reply(403, { message: 'Use /rest/me' }),
    'GET /rest/me': () => reply(200, { id: 'cm99', localizedFirstName: 'Ada', localizedLastName: 'Lovelace' }),
  });
  const meRes = JSON.parse((await call(config, linkedin.transport, 'analytics_sync', { aggregation: 'DAILY', start: '2026-05-04', end: '2026-05-06' })).content[0].text);
  assert.equal(meRes.metrics.IMPRESSION.total, 29);
  assert.deepEqual(meRes.metrics.IMPRESSION.daily.map((d: { date: string }) => d.date), ['2026-05-04', '2026-05-05']);
  assert.equal(meRes.connections.firstDegreeSize, 420);

  const ugcRes = JSON.parse((await call(config, linkedin.transport, 'analytics_sync', { post: ugc, metrics: ['IMPRESSION'], includeFollowers: false, recordOutcome: false })).content[0].text);
  assert.equal(ugcRes.post, ugc);
  assert.ok(linkedin.calls.some((c) => decodeURIComponent(c.url).includes(`(ugc:${ugc})`)));
});

test('analytics_sync validates inputs, handles partial 403 warnings, propagates 401, refuses server token, and respects dry-run', async () => {
  const linkedin = fakeLinkedIn({
    'GET /rest/memberCreatorPostAnalytics': () => reply(403, { message: 'Awaiting approval' }),
    'GET /rest/memberFollowersCount': () => reply(200, { elements: [{ memberFollowersCount: 88 }] }),
    'GET /rest/connections/': () => reply(403, { message: 'Missing r_1st_connections_size' }),
  });
  const config = liveConfig();
  const partial = JSON.parse((await call(config, linkedin.transport, 'analytics_sync', { metrics: ['IMPRESSION'] })).content[0].text);
  assert.equal(partial.followers.lifetime, 88);
  assert.equal(partial.warnings.length, 2);

  for (const bad of [
    { post: 'urn:li:activity:123' },
    { post: 'https://www.linkedin.com/feed/update/urn:li:activity:123/' },
    { post: POST_URN, start: '2026-05-01', end: '2026-05-03', recordOutcome: true },
    { start: '2026-05-01' },
    { start: '2026-05-10', end: '2026-05-05' },
    { start: '2026-02-30', end: '2026-03-02' },
    { aggregation: 'DAILY', metrics: ['MEMBERS_REACHED'] },
  ]) {
    const res = await call(config, linkedin.transport, 'analytics_sync', bad);
    assert.equal(res.isError, true, JSON.stringify(bad));
    if (String(bad.post ?? '').includes('activity:')) assert.match(res.content[0].text, /urn:li:share: or urn:li:ugcPost:/);
  }
  const dry = JSON.parse((await call({ ...config, dryRun: true }, undefined, 'analytics_sync', { post: POST_URN })).content[0].text);
  assert.equal(dry.dry_run, true);
  assert.equal(dry.requests.length, 6);

  const expired = fakeLinkedIn({ 'GET /rest/memberCreatorPostAnalytics': () => reply(401, { message: 'Expired' }) });
  assert.equal((await call(config, expired.transport, 'analytics_sync', { metrics: ['IMPRESSION'] })).isError, true);
  assert.equal((await call(config, linkedin.transport, 'analytics_sync', {}, { LINKEDIN_ACCESS_TOKEN: 'secret-token' })).isError, true);
});
