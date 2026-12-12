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
const mkSqlCfg = (extra = {}) => { const sql = durableSql(fakeDurableStorage()); return { ...liveConfig(), ...extra, state: { sql, files: sqlFiles(sql) } }; };
const runJson = async (cfg: ReturnType<typeof liveConfig>, t: ReturnType<typeof fakeLinkedIn>['transport'], name: string, args: Record<string, unknown>, env?: Record<string, string>) => {
  const res = await call(cfg, t, name, args, env);
  assert.notEqual(res.isError, true, res.content[0].text);
  return JSON.parse(res.content[0].text);
};

test('src/company.ts has zero node:* imports and zero em dashes; skill parity is clean', () => {
  const src = readFileSync(new URL('../src/company.ts', import.meta.url), 'utf8');
  assert.equal(/from 'node:|import\(['"]node:/.test(src), false, 'src/company.ts must not import node:*');
  assert.equal(/\u2014| \u2013 /.test(src), false, 'src/company.ts must not contain em/en dashes');
  const skill = readFileSync(new URL('../skills/linken-company/SKILL.md', import.meta.url), 'utf8');
  assert.equal(skill, readFileSync(new URL('../.agents/skills/linken-company/SKILL.md', import.meta.url), 'utf8'));
  assert.equal(/\u2014| \u2013 /.test(skill), false);
});

test('all 5 company tools work in Terms-safe guided mode on durableSql without touching LinkedIn', async () => {
  const config = mkSqlCfg();
  const linkedin = fakeLinkedIn();
  const empty = await runJson(config, linkedin.transport, 'company_list', {});
  assert.deepEqual([empty.configured, empty.org_scopes_active, empty.mode], [false, false, 'guided']);

  config.state.files.write('company.json', JSON.stringify(PAGES));
  const listed = await runJson(config, linkedin.transport, 'company_list', {});
  assert.deepEqual([listed.configured, listed.pages[0].slug, listed.pages[0].mode], [true, 'northstar', 'guided']);

  const good = await runJson(config, linkedin.transport, 'company_draft_analyze', { company: 'northstar', text: 'We shipped local autonomy firmware for 12 shopfloor cells.\n\nLatency dropped from 18 ms to 4 ms because nothing leaves the LAN. How are your teams handling local inference?\n\nhttps://example.com/notes #Robotics' });
  assert.equal(good.verdict, 'ready');
  assert.equal(good.hygiene.zeroEmDash, true);
  assert.ok(good.pillarAlignment.matched.includes('local autonomy'));

  const bad = await runJson(config, linkedin.transport, 'company_draft_analyze', { company: 'northstar', text: 'https://a.example.com https://b.example.com\nThrilled to announce \u2014 synergy! #1 #2 #3 #4' });
  assert.deepEqual([bad.verdict, bad.hygiene.zeroEmDash], ['rework', false]);
  assert.ok(bad.flags.includes('em_dash') && bad.flags.includes('multiple_links:2') && bad.flags.includes('link_in_hook'));

  const guidedPub = await runJson(config, linkedin.transport, 'company_post_publish', { company: 'northstar', text: 'Local autonomy update: 4 ms cycle time across 12 cells.' });
  assert.deepEqual([guidedPub.mode, guidedPub.published, guidedPub.handoff.admin_url], ['guided', false, 'https://www.linkedin.com/company/99001/admin/']);
  const unconfiguredPub = await runJson(mkSqlCfg(), linkedin.transport, 'company_post_publish', { urn: ORG_URN, text: 'Unconfigured page handoff test.' });
  assert.deepEqual([unconfiguredPub.mode, unconfiguredPub.published, unconfiguredPub.handoff.admin_url], ['guided', false, 'https://www.linkedin.com/company/99001/admin/']);
  assert.equal((await call(config, linkedin.transport, 'company_post_publish', { company: 'northstar', mode: 'api', text: 'Blocked' })).isError, true);

  const qUrl = `https://www.linkedin.com/feed/update/${POST_URN}/?commentUrn=urn%3Ali%3Acomment%3A%28share%3A7000000000000000042%2C456%29`;
  const q1 = await runJson(config, linkedin.transport, 'company_comments_next', { company: 'northstar', post: POST_URN, add: [{ id: 'c1', author_name: 'Mina Ally', text: 'CAN-bus?', post: qUrl }] });
  assert.deepEqual([q1.remaining, q1.items[0].post], [1, qUrl]);
  assert.equal((await runJson(config, linkedin.transport, 'company_comments_next', { company: 'northstar', mark_id: 'c1', mark_action: 'done' })).remaining, 0);

  const snap = await runJson(config, linkedin.transport, 'company_analytics_sync', { company: 'northstar', snapshot: { followers: 1420, impressions: 6800, clicks: 210, reactions: 95, comments: 14, shares: 9 } });
  assert.deepEqual([snap.mode, snap.stored, snap.snapshot.followers], ['guided', true, 1420]);
  const readBack = await runJson(config, linkedin.transport, 'company_analytics_sync', { company: 'northstar' });
  assert.deepEqual([readBack.latest.impressions, readBack.history_count, linkedin.calls.length], [6800, 1, 0]);
});

test('API-ready mode routes company_post_publish strictly through Publish gate transport and enforces guards', async () => {
  const config = mkSqlCfg({ mediaStat: async () => ({ size: 1024 }) });
  config.state.files.write('company.json', JSON.stringify(PAGES));
  const env = { LINKEN_ORG_SCOPES: 'w_organization_social,r_organization_social' };
  const linkedin = fakeLinkedIn({
    'POST /rest/images': () => reply(200, { value: { uploadUrl: 'https://www.linkedin.com/dms-uploads/img1', image: 'urn:li:image:img1' } }),
    'PUT /dms-uploads/img1': () => reply(201, {}),
    'GET /rest/socialActions/': async () => {
      await call(config, fakeLinkedIn().transport, 'company_comments_next', { company: 'northstar', mark_id: 'c0', mark_action: 'done' }, { LINKEN_ORG_SCOPES: '0' });
      return reply(200, { elements: [{ $URN: 'urn:li:comment:(urn:li:share:7000000000000000042,501)', actor: 'urn:li:person:abc', message: { text: 'Great benchmark.' }, created: { time: 1765411200000 } }] });
    },
    'GET /rest/organizationalEntityShareStatistics': (spec) => Number(new URL(spec.url).searchParams.get('start') ?? '0') === 0
      ? reply(200, { elements: [{ totalShareStatistics: { impressionCount: 1000, clickCount: 40, likeCount: 10, commentCount: 2, shareCount: 1 } }], paging: { links: [{ rel: 'next' }] } })
      : reply(200, { elements: [{ totalShareStatistics: { impressionCount: 3000, clickCount: 110, likeCount: 54, commentCount: 9, shareCount: 4 } }], paging: { links: [] } }),
    'GET /rest/organizationalEntityFollowerStatistics': () => reply(200, { elements: [{ followerCounts: { organicFollowerCount: 910, paidFollowerCount: 90 } }] }),
  });

  const listed = await runJson(config, linkedin.transport, 'company_list', {}, env);
  assert.deepEqual([listed.org_scopes_active, listed.mode, listed.pages[0].mode], [true, 'api', 'api']);

  const published = await runJson(config, linkedin.transport, 'company_post_publish', { company: 'northstar', media: '/tmp/bench.png', text: 'Shipped local autonomy v2 (open hardware) #Robotics' }, env);
  assert.deepEqual([published.mode, published.published, published.urn], ['api', true, POST_URN]);
  const postSpec = linkedin.calls[2];
  assert.equal((postSpec.json as { author: string; content?: { media?: { id?: string } } }).author, ORG_URN);
  assert.equal((postSpec.json as { content?: { media?: { id?: string } } }).content?.media?.id, 'urn:li:image:img1');
  assert.equal(needsApproval(validateSpec(postSpec)), true, 'company_post_publish MUST require human Publish approval');

  await runJson(config, linkedin.transport, 'company_comments_next', { company: 'northstar', add: [{ id: 'c0', text: 'Existing' }, { id: 'c_keep', text: 'Keep on error' }] }, { LINKEN_ORG_SCOPES: '0' });
  assert.equal((await call(config, linkedin.transport, 'company_comments_next', { company: 'northstar', post: 'https://www.linkedin.com/posts/acme-update', mark_id: 'c_keep', mark_action: 'done' }, env)).isError, true);
  const comments = await runJson(config, linkedin.transport, 'company_comments_next', { company: 'northstar' }, env);
  assert.deepEqual([comments.mode, comments.remaining, comments.items.map((i: { text: string }) => i.text)], ['api', 2, ['Keep on error', 'Great benchmark.']]);
  const byUrl = await runJson(config, linkedin.transport, 'company_comments_next', { company: 'northstar', post: `https://www.linkedin.com/feed/update/${POST_URN}/` }, env);
  assert.deepEqual([byUrl.remaining, byUrl.items.map((i: { text: string }) => i.text)], [1, ['Great benchmark.']]);

  const analytics = await runJson(config, linkedin.transport, 'company_analytics_sync', { company: 'northstar', start: '2026-12-01', end: '2026-12-08' }, env);
  assert.deepEqual([analytics.mode, analytics.snapshot.followers, analytics.snapshot.impressions, analytics.snapshot.clicks, analytics.snapshot.engagement_rate], ['api', 1000, 4000, 150, 5.75]);
  assert.equal(readDoc<Record<string, { latest: { impressions: number } }>>(config, 'company-analytics', () => ({})).northstar.latest.impressions, 4000);

  const denied = fakeLinkedIn({ 'GET /rest/organizationalEntityShareStatistics': () => reply(403, { message: 'No org scope' }), 'GET /rest/organizationalEntityFollowerStatistics': () => reply(403, { message: 'No org scope' }) });
  const refused = await runJson(config, denied.transport, 'company_analytics_sync', { company: 'northstar' }, env);
  assert.deepEqual([refused.synced, refused.stored, refused.warnings.length, refused.latest.impressions], [false, false, 2, 4000]);
  assert.equal(readDoc<Record<string, { latest: { impressions: number } }>>(config, 'company-analytics', () => ({})).northstar.latest.impressions, 4000);

  const dryPub = await runJson({ ...config, dryRun: true }, linkedin.transport, 'company_post_publish', { company: 'northstar', text: 'Dry run' }, env);
  assert.deepEqual([dryPub.dry_run, dryPub.requests[0].json.author], [true, ORG_URN]);
  assert.equal((await call(config, linkedin.transport, 'company_list', {}, { ...env, LINKEDIN_ACCESS_TOKEN: 'secret' })).isError, true);
  config.state.files.write('halt', 'Paused');
  assert.match((await call(config, linkedin.transport, 'company_post_publish', { company: 'northstar', text: 'Blocked' }, env)).content[0].text, /Halted/);
});
