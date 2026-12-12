// SPDX-License-Identifier: Apache-2.0
// Tests all 5 Adventure 2 Company Page tools in guided and API-ready modes, human Publish gate enforcement,
// Worker durableSql parity, and zero node:* imports in src/company.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { durableSql, readDoc, sqlFiles } from '../src/state.ts';
import { needsApproval, validateSpec } from '../trusted/linken-linkedin.mjs';
import { fakeDurableStorage } from './fake-durable.ts';
import { POST_URN, fakeLinkedIn, liveConfig, reply } from './fake-linkedin.ts';
import { call } from './rpc.ts';

const ORG_URN = 'urn:li:organization:99001';
const PAGES = [{ slug: 'northstar', name: 'Northstar Robotics', urn: ORG_URN, pillars: ['local autonomy', 'shopfloor tooling', 'open hardware'] }];

test('src/company.ts has zero node:* imports and zero em dashes; skill parity is clean', () => {
  const src = readFileSync(new URL('../src/company.ts', import.meta.url), 'utf8');
  assert.equal(/from 'node:|import\(['"]node:/.test(src), false, 'src/company.ts must not import node:*');
  assert.equal(/\u2014| \u2013 /.test(src), false, 'src/company.ts must not contain em/en dashes');
  const skill = readFileSync(new URL('../skills/linken-company/SKILL.md', import.meta.url), 'utf8');
  assert.equal(skill, readFileSync(new URL('../.agents/skills/linken-company/SKILL.md', import.meta.url), 'utf8'));
  assert.equal(/\u2014| \u2013 /.test(skill), false);
});

test('all 5 company tools work in Terms-safe guided mode on durableSql without touching LinkedIn', async () => {
  const sql = durableSql(fakeDurableStorage());
  const config = { ...liveConfig(), state: { sql, files: sqlFiles(sql) } };
  const linkedin = fakeLinkedIn();

  const empty = JSON.parse((await call(config, linkedin.transport, 'company_list', {})).content[0].text);
  assert.deepEqual([empty.configured, empty.org_scopes_active, empty.mode], [false, false, 'guided']);

  config.state.files.write('company.json', JSON.stringify(PAGES));
  const listed = JSON.parse((await call(config, linkedin.transport, 'company_list', {})).content[0].text);
  assert.deepEqual([listed.configured, listed.pages[0].slug, listed.pages[0].mode], [true, 'northstar', 'guided']);

  const good = JSON.parse((await call(config, linkedin.transport, 'company_draft_analyze', {
    company: 'northstar',
    text: 'We shipped local autonomy firmware for 12 shopfloor cells.\n\nLatency dropped from 18 ms to 4 ms because nothing leaves the LAN. How are your teams handling local inference?\n\nhttps://example.com/notes #Robotics',
  })).content[0].text);
  assert.equal(good.verdict, 'ready');
  assert.equal(good.hygiene.zeroEmDash, true);
  assert.ok(good.pillarAlignment.matched.includes('local autonomy'));

  const bad = JSON.parse((await call(config, linkedin.transport, 'company_draft_analyze', {
    company: 'northstar',
    text: 'https://a.example.com https://b.example.com\nThrilled to announce \u2014 synergy! #1 #2 #3 #4',
  })).content[0].text);
  assert.equal(bad.verdict, 'rework');
  assert.equal(bad.hygiene.zeroEmDash, false);
  assert.ok(bad.flags.includes('em_dash') && bad.flags.includes('multiple_links:2') && bad.flags.includes('link_in_hook'));

  const guidedPub = JSON.parse((await call(config, linkedin.transport, 'company_post_publish', {
    company: 'northstar', text: 'Local autonomy update: 4 ms cycle time across 12 cells.',
  })).content[0].text);
  assert.deepEqual([guidedPub.mode, guidedPub.published], ['guided', false]);
  assert.equal(guidedPub.handoff.admin_url, 'https://www.linkedin.com/company/99001/admin/');
  // Guided publish with explicit URN and no company.json succeeds (no unknown-company lookup)
  const bareConfig = { ...liveConfig(), state: { sql: durableSql(fakeDurableStorage()), files: sqlFiles(durableSql(fakeDurableStorage())) } };
  const unconfiguredPub = JSON.parse((await call(bareConfig, linkedin.transport, 'company_post_publish', {
    urn: ORG_URN, text: 'Unconfigured page handoff test.',
  })).content[0].text);
  assert.deepEqual([unconfiguredPub.mode, unconfiguredPub.published, unconfiguredPub.handoff.admin_url], ['guided', false, 'https://www.linkedin.com/company/99001/admin/']);
  assert.equal((await call(config, linkedin.transport, 'company_post_publish', { company: 'northstar', mode: 'api', text: 'Blocked' })).isError, true);

  const q1 = JSON.parse((await call(config, linkedin.transport, 'company_comments_next', {
    company: 'northstar', add: [{ id: 'c1', author_name: 'Mina Ally', text: 'CAN-bus?', post: POST_URN }],
  })).content[0].text);
  assert.equal(q1.remaining, 1);
  const q2 = JSON.parse((await call(config, linkedin.transport, 'company_comments_next', { company: 'northstar', mark_id: 'c1', mark_action: 'done' })).content[0].text);
  assert.equal(q2.remaining, 0);

  const snap = JSON.parse((await call(config, linkedin.transport, 'company_analytics_sync', {
    company: 'northstar', snapshot: { followers: 1420, impressions: 6800, clicks: 210, reactions: 95, comments: 14, shares: 9 },
  })).content[0].text);
  assert.deepEqual([snap.mode, snap.stored, snap.snapshot.followers], ['guided', true, 1420]);
  const readBack = JSON.parse((await call(config, linkedin.transport, 'company_analytics_sync', { company: 'northstar' })).content[0].text);
  assert.deepEqual([readBack.latest.impressions, readBack.history_count], [6800, 1]);
  assert.equal(linkedin.calls.length, 0);
});

test('API-ready mode routes company_post_publish strictly through Publish gate transport and enforces guards', async () => {
  const sql = durableSql(fakeDurableStorage());
  const config = { ...liveConfig(), state: { sql, files: sqlFiles(sql) }, mediaStat: async () => ({ size: 1024 }) };
  config.state.files.write('company.json', JSON.stringify(PAGES));
  const env = { LINKEN_ORG_SCOPES: 'w_organization_social,r_organization_social' };
  const linkedin = fakeLinkedIn({
    'POST /rest/images': () => reply(200, { value: { uploadUrl: 'https://www.linkedin.com/dms-uploads/img1', image: 'urn:li:image:img1' } }),
    'PUT /dms-uploads/img1': () => reply(201, {}),
    'GET /rest/socialActions/': async () => {
      await call(config, fakeLinkedIn().transport, 'company_comments_next', { company: 'northstar', mark_id: 'c0', mark_action: 'done' }, { LINKEN_ORG_SCOPES: '0' });
      return reply(200, { elements: [{ $URN: 'urn:li:comment:(urn:li:share:7000000000000000042,501)', actor: 'urn:li:person:abc', message: { text: 'Great benchmark.' }, created: { time: 1765411200000 } }] });
    },
    'GET /rest/organizationalEntityShareStatistics': (spec) => {
      const start = Number(new URL(spec.url).searchParams.get('start') ?? '0');
      return start === 0
        ? reply(200, { elements: [{ totalShareStatistics: { impressionCount: 1000, clickCount: 40, likeCount: 10, commentCount: 2, shareCount: 1 } }], paging: { links: [{ rel: 'next' }] } })
        : reply(200, { elements: [{ totalShareStatistics: { impressionCount: 3000, clickCount: 110, likeCount: 54, commentCount: 9, shareCount: 4 } }], paging: { links: [] } });
    },
    'GET /rest/organizationalEntityFollowerStatistics': () => reply(200, { elements: [{ followerCounts: { organicFollowerCount: 910, paidFollowerCount: 90 } }] }),
  });

  const listed = JSON.parse((await call(config, linkedin.transport, 'company_list', {}, env)).content[0].text);
  assert.deepEqual([listed.org_scopes_active, listed.mode, listed.pages[0].mode], [true, 'api', 'api']);

  const published = JSON.parse((await call(config, linkedin.transport, 'company_post_publish', {
    company: 'northstar', media: '/tmp/bench.png', text: 'Shipped local autonomy v2 (open hardware) #Robotics',
  }, env)).content[0].text);
  assert.deepEqual([published.mode, published.published, published.urn], ['api', true, POST_URN]);
  const postSpec = linkedin.calls[2];
  assert.equal((postSpec.json as { author: string; content?: { media?: { id?: string } } }).author, ORG_URN);
  assert.equal((postSpec.json as { content?: { media?: { id?: string } } }).content?.media?.id, 'urn:li:image:img1');
  assert.equal(needsApproval(validateSpec(postSpec)), true, 'company_post_publish MUST require human Publish approval');

  await call(config, linkedin.transport, 'company_comments_next', { company: 'northstar', add: [{ id: 'c0', text: 'Existing' }, { id: 'c_keep', text: 'Keep on error' }] }, { LINKEN_ORG_SCOPES: '0' });
  const badPostErr = await call(config, linkedin.transport, 'company_comments_next', { company: 'northstar', post: 'https://www.linkedin.com/posts/acme-update', mark_id: 'c_keep', mark_action: 'done' }, env);
  assert.equal(badPostErr.isError, true);
  const comments = JSON.parse((await call(config, linkedin.transport, 'company_comments_next', { company: 'northstar' }, env)).content[0].text);
  assert.deepEqual([comments.mode, comments.remaining, comments.items.map((i: { text: string }) => i.text)], ['api', 2, ['Keep on error', 'Great benchmark.']]);

  const analytics = JSON.parse((await call(config, linkedin.transport, 'company_analytics_sync', { company: 'northstar', start: '2026-12-01', end: '2026-12-08' }, env)).content[0].text);
  assert.deepEqual([analytics.mode, analytics.snapshot.followers, analytics.snapshot.impressions, analytics.snapshot.clicks, analytics.snapshot.engagement_rate], ['api', 1000, 4000, 150, 5.75]);
  assert.equal(readDoc<Record<string, { latest: { impressions: number } }>>(config, 'company-analytics', () => ({})).northstar.latest.impressions, 4000);

  // Refused API analytics sync (both 403) preserves existing snapshot and reports synced: false
  const denied = fakeLinkedIn({
    'GET /rest/organizationalEntityShareStatistics': () => reply(403, { message: 'No org analytics scope' }),
    'GET /rest/organizationalEntityFollowerStatistics': () => reply(403, { message: 'No org follower scope' }),
  });
  const refused = JSON.parse((await call(config, denied.transport, 'company_analytics_sync', { company: 'northstar' }, env)).content[0].text);
  assert.deepEqual([refused.synced, refused.stored, refused.warnings.length, refused.latest.impressions], [false, false, 2, 4000]);
  assert.equal(readDoc<Record<string, { latest: { impressions: number } }>>(config, 'company-analytics', () => ({})).northstar.latest.impressions, 4000);

  const dryPub = JSON.parse((await call({ ...config, dryRun: true }, linkedin.transport, 'company_post_publish', { company: 'northstar', text: 'Dry run' }, env)).content[0].text);
  assert.deepEqual([dryPub.dry_run, dryPub.requests[0].json.author], [true, ORG_URN]);
  assert.equal((await call(config, linkedin.transport, 'company_list', {}, { ...env, LINKEDIN_ACCESS_TOKEN: 'secret' })).isError, true);
  config.state.files.write('halt', 'Paused');
  assert.match((await call(config, linkedin.transport, 'company_post_publish', { company: 'northstar', text: 'Blocked' }, env)).content[0].text, /Halted/);
});
