// SPDX-License-Identifier: Apache-2.0
// Tests all 5 Lightbringer's Realm game MCP tools, silent auto-XP across LinkedIn tools, unchanged legacy payloads,
// dry-run silence, #176 URN deduplication, pace warning heart loss, and Worker durableSql parity.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { durableSql, ledgerLines, readDoc, sqlFiles, stateOf } from '../src/state.ts';
import { loadParsed } from '../src/load.ts';
import { parseExport } from '../src/export.ts';
import { fakeDurableStorage } from './fake-durable.ts';
import { POST_URN, fakeLinkedIn, liveConfig, reply } from './fake-linkedin.ts';

const COMMENT_URN = `urn:li:comment:(${POST_URN},9001)`;
import { call } from './rpc.ts';

function seedWorkspace(config: ReturnType<typeof liveConfig>) {
  const files = config.state ? config.state.files : undefined;
  const parsed = parseExport(
    new Map([
      [
        'connections.csv',
        [
          'First Name,Last Name,URL,Email Address,Company,Position,Connected On',
          'Mina,Ally,https://www.linkedin.com/in/example-mina,,Northstar Robotics,Engineer,1 Jan 2022',
          'Ken,Peer,https://www.linkedin.com/in/example-ken,,Other Co,Analyst,1 Jan 2020',
        ].join('\n'),
      ],
      [
        'messages.csv',
        [
          'CONVERSATION ID,CONVERSATION TITLE,FROM,SENDER PROFILE URL,TO,RECIPIENT PROFILE URLS,DATE,SUBJECT,CONTENT,FOLDER',
          'thr-1,Hello,Mina Ally,https://www.linkedin.com/in/example-mina,Olive Owner,https://www.linkedin.com/in/example-owner,2026-01-10 09:00:00 UTC,,Can we test ShopBot?,INBOX',
        ].join('\n'),
      ],
      [
        'profile.csv',
        'First Name,Last Name,Headline,Summary,Industry\nOlive,Owner,Founder building open local autonomy,ShopBot automation,Robotics\n',
      ],
    ]),
  );
  if (files) {
    files.write('mission.json', JSON.stringify({ company: 'Northstar Robotics', mission: 'open local autonomy for small factories', products: ['ShopBot'] }));
    files.write('groups.json', JSON.stringify([{ slug: 'factory-ops', name: 'Factory Ops', keywords: ['robotics'] }]));
  } else {
    stateOf(config);
  }
  loadParsed(config, { LINKEN_DRY_RUN: '1' }, parsed);
}

test('5 game MCP tools work end-to-end across Node and Worker durableSql with strict inputs', async () => {
  const stores = [
    ['node:sqlite', () => liveConfig()],
    ['durableSql', () => {
      const sql = durableSql(fakeDurableStorage());
      return { ...liveConfig(), state: { sql, files: sqlFiles(sql) } };
    }],
  ] as const;

  for (const [label, make] of stores) {
    const config = make();
    if (!config.state) {
      const { filesOf } = await import('../src/state.ts');
      filesOf(config).write('mission.json', JSON.stringify({ company: 'Northstar Robotics', mission: 'open local autonomy for small factories', products: ['ShopBot'] }));
      filesOf(config).write('groups.json', JSON.stringify([{ slug: 'factory-ops', name: 'Factory Ops', keywords: ['robotics'] }]));
    }
    seedWorkspace(config);
    const linkedin = fakeLinkedIn({
    'POST /v2/socialActions/': () => reply(201, { id: COMMENT_URN }, { 'x-restli-id': COMMENT_URN }),
  });

    const s0 = JSON.parse((await call(config, linkedin.transport, 'game_state')).content[0].text);
    assert.equal(s0.hero.xp, 0, `${label}: fresh xp`);
    assert.equal(s0.heroClasses.length, 5);
    assert.equal(s0.regions.length, 7);

    const cls = JSON.parse((await call(config, linkedin.transport, 'game_act', { action: 'set_class', heroClass: 'diplomat' })).content[0].text);
    assert.equal(cls.hero.class, 'diplomat');

    const allGuides = JSON.parse((await call(config, linkedin.transport, 'game_guide')).content[0].text);
    assert.equal(allGuides.guides.length, 6);
    assert.equal(allGuides.hosts.length, 13);

    const g1 = JSON.parse((await call(config, linkedin.transport, 'game_guide', { id: 'pairing_ai_companion', mcpUrl: 'https://linken.example/mcp' })).content[0].text);
    assert.equal(g1.guide.id, 'pairing_ai_companion');
    assert.equal(g1.hosts.length, 13);

    const doneGuide = JSON.parse((await call(config, linkedin.transport, 'game_act', { action: 'complete_guide', guideId: 'lightbringers_code' })).content[0].text);
    assert.equal(doneGuide.alreadyDone, false);
    assert.equal(doneGuide.xpGained, 25);

    const dupGuide = JSON.parse((await call(config, linkedin.transport, 'game_act', { action: 'complete_guide', guideId: 'lightbringers_code' })).content[0].text);
    assert.equal(dupGuide.alreadyDone, true);
    assert.equal(dupGuide.xpGained, 0);

    const audit = JSON.parse((await call(config, linkedin.transport, 'game_act', {
      action: 'profile_audit',
      headline: 'Founder at Northstar Robotics building ShopBot',
      summary: 'Open local autonomy for small factories.',
      detail: 'weekly check',
    })).content[0].text);
    assert.equal(audit.xpGained, 30);
    assert.ok(audit.coherence.score >= 60);

    const radarRes = JSON.parse((await call(config, linkedin.transport, 'game_topvoice', { headline: 'ShopBot local autonomy' })).content[0].text);
    assert.equal(radarRes.radar.pillars.length, 6);
    assert.ok(radarRes.profileAudit.matchedTerms.includes('shopbot'));

    const outcome = JSON.parse((await call(config, linkedin.transport, 'game_act', {
      action: 'log_outcome',
      title: 'ShopBot telemetry field notes',
      impressions: 900,
      comments: 6,
      reactions: 24,
    })).content[0].text);
    assert.equal(outcome.outcome.rareDrop, true);
    assert.equal(outcome.event.xpGained, 40);

    const spar = JSON.parse((await call(config, linkedin.transport, 'game_act', { action: 'spar_win', detail: 'golem' })).content[0].text);
    assert.equal(spar.xpGained, 20);

    const missingHero = await call(config, linkedin.transport, 'game_act', { action: 'set_class' });
    assert.equal(missingHero.isError, true);

    const missingQuest = await call(config, linkedin.transport, 'game_act', { action: 'claim_quest' });
    assert.equal(missingQuest.isError, true);

    const qBoard = JSON.parse((await call(config, linkedin.transport, 'game_quests')).content[0].text);
    assert.equal(qBoard.quests.length, 3);
  }
});

test('auto-XP hooks award XP across LinkedIn tools, preserve legacy payloads, respect dry-run, and dedup duplicate post URN (#176)', async () => {
  const sql = durableSql(fakeDurableStorage());
  const files = sqlFiles(sql);
  files.write('mission.json', JSON.stringify({ company: 'Northstar Robotics', mission: 'open local autonomy for small factories', products: ['ShopBot'] }));
  files.write('groups.json', JSON.stringify([{ slug: 'factory-ops', name: 'Factory Ops', keywords: ['robotics'] }]));
  const config = { ...liveConfig(), state: { sql, files } };
  seedWorkspace(config);
  const linkedin = fakeLinkedIn({
    'POST /v2/socialActions/': () => reply(201, { id: COMMENT_URN }, { 'x-restli-id': COMMENT_URN }),
  });

  // Dry-run post_publish and post_analyze write zero beacons, zero ledger lines, zero XP.
  const dryAnalyze = await call({ ...config, dryRun: true }, linkedin.transport, 'post_analyze', {
    text: 'We shipped ShopBot to 3 small factories this week.\nTurns out open local autonomy beats slide decks.\nWhat broke first in your shop rollout?',
    goal: 'ShopBot factory rollout',
  }, { LINKEN_DRY_RUN: '1' });
  assert.equal(JSON.parse(dryAnalyze.content[0].text).verdict, 'ready');
  const dryPub = await call({ ...config, dryRun: true }, linkedin.transport, 'post_publish', { text: 'Dry run check' }, { LINKEN_DRY_RUN: '1' });
  assert.notEqual(dryPub.isError, true);
  assert.equal(JSON.parse(dryPub.content[0].text).dry_run, true);
  assert.equal(ledgerLines(config).length, 0);
  const sAfterDry = JSON.parse((await call(config, linkedin.transport, 'game_state')).content[0].text);
  assert.equal(sAfterDry.hero.xp, 0);

  // Ready draft in post_analyze awards +15 Influence; daily_beacon becomes claimable!
  const ready = await call(config, linkedin.transport, 'post_analyze', {
    text: 'We shipped ShopBot to 3 small factories this week.\nTurns out open local autonomy beats slide decks.\nWhat broke first in your shop rollout?',
    goal: 'ShopBot factory rollout',
  });
  assert.equal(JSON.parse(ready.content[0].text).verdict, 'ready');
  let state = JSON.parse((await call(config, linkedin.transport, 'game_state')).content[0].text);
  assert.equal(state.stats.influence, 15);

  // Claim daily_beacon (+40 Renown)
  const claimed = JSON.parse((await call(config, linkedin.transport, 'game_act', { action: 'claim_quest', questId: 'daily_beacon' })).content[0].text);
  assert.equal(claimed.claimed, true);

  // Live post_publish preserves exact payload AND awards +80 Influence + opens Golden Hour
  const pub1 = JSON.parse((await call(config, linkedin.transport, 'post_publish', { text: 'Live beacon on ShopBot' })).content[0].text);
  assert.deepEqual(pub1, {
    urn: POST_URN,
    url: `https://www.linkedin.com/feed/update/${POST_URN}/`,
    kind: 'text',
    chars: 22,
    ledger: 'written',
  });

  // Duplicate post_publish with identical POST_URN (#176) writes NO second ledger line and NO second XP/beacon
  const pub2 = JSON.parse((await call(config, linkedin.transport, 'post_publish', { text: 'Live beacon on ShopBot' })).content[0].text);
  assert.equal(pub2.urn, POST_URN);
  assert.equal(ledgerLines(config).length, 1);

  state = JSON.parse((await call(config, linkedin.transport, 'game_state')).content[0].text);
  assert.equal(state.stats.influence, 95);
  assert.equal(state.goldenHour.active, true);
  assert.equal(state.recentBeacons.length, 1);

  // comment_create inside Golden Hour grants +35 Wit +25 bonus Renown
  const cmt = JSON.parse((await call(config, linkedin.transport, 'comment_create', { post: POST_URN, text: 'Helpful detail.' })).content[0].text);
  assert.equal(cmt.comment, COMMENT_URN);

  // replies_mark done (+25 Wit +15 Golden Hour Renown), inbox_mark done (+15 Fellowship), people_mark ally (+30 Fellowship), connections_mark keep (+10 Renown), groups_mark approved (+10 Renown)
  const commentLink = `https://www.linkedin.com/feed/update/${POST_URN}?commentUrn=${encodeURIComponent(COMMENT_URN)}`;
  const repAdd = JSON.parse((await call(config, linkedin.transport, 'replies_add', { items: [{ link: commentLink, author_name: 'Sam', text: 'Question?' }] })).content[0].text);
  assert.equal(repAdd.added, 1);
  const replyId = JSON.parse((await call(config, linkedin.transport, 'replies_next', { limit: 5 })).content[0].text).items[0].id as string;
  assert.equal(JSON.parse((await call(config, linkedin.transport, 'replies_mark', { id: replyId, action: 'done' })).content[0].text).marked, 'done');
  assert.equal(JSON.parse((await call(config, linkedin.transport, 'inbox_mark', { thread: 'thr-1', action: 'done' })).content[0].text).marked, 'done');
  assert.equal(JSON.parse((await call(config, linkedin.transport, 'people_mark', { url: 'https://www.linkedin.com/in/example-mina', action: 'ally' })).content[0].text).marked, 'ally');
  assert.equal(JSON.parse((await call(config, linkedin.transport, 'connections_mark', { url: 'https://www.linkedin.com/in/example-ken', action: 'keep' })).content[0].text).marked, 'keep');
  assert.equal(JSON.parse((await call(config, linkedin.transport, 'groups_mark', { group: 'factory-ops', mode: 'request', action: 'approved' })).content[0].text).marked, 'approved');

  state = JSON.parse((await call(config, linkedin.transport, 'game_state')).content[0].text);
  assert.equal(state.stats.wit, 60);
  assert.equal(state.stats.fellowship, 45);
  assert.equal(state.stats.renown, 100);
  assert.equal(state.hearts.current, 5);

  // Logging that post's outcome must not inflate weekly publish cadence or 12-week LinkedIn shares.
  await call(config, linkedin.transport, 'game_act', { action: 'log_outcome', title: 'Live beacon on ShopBot', impressions: 400, comments: 2, reactions: 10 });
  const radarAfterOutcome = JSON.parse((await call(config, linkedin.transport, 'game_topvoice')).content[0].text);
  const cadencePillar = radarAfterOutcome.radar.pillars.find((p: { id: string }) => p.id === 'sustainable_cadence');
  assert.match(cadencePillar.evidence, /^1 shares in 12 weeks \(1 beacons\)/);

  // Pace warning in groups_mark and bait_trap each cost 1 heart
  await call(config, linkedin.transport, 'groups_mark', { group: 'factory-ops', mode: 'request', action: 'warning', note: 'checkpoint' });
  await call(config, linkedin.transport, 'game_act', { action: 'bait_trap', detail: 'clicked trap' });
  state = JSON.parse((await call(config, linkedin.transport, 'game_state')).content[0].text);
  assert.equal(state.cadence.beacons, 1);
  assert.equal(state.hearts.current, 3);
  assert.equal(readDoc<{ done?: boolean }>(config, 'nonexistent', () => ({ done: false })).done, false);
});
