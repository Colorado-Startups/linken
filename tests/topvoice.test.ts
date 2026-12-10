// SPDX-License-Identifier: Apache-2.0
// The 6-pillar Top Voice radar (src/topvoice.ts), the Dwell and Save scorer and AI-Slop Sweeper highlights in the
// post analyzer (src/analyze.ts), the 5-boss Troll Combat enrichment and conversation quest cards (src/ui-rpg.ts),
// and the optional Profile and Shares export signals (src/export.ts). Every person and company here is fictional.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyzePostDraft } from '../src/analyze.ts';
import { parseExport } from '../src/export.ts';
import { recordGameEvent, recordProfileAudit } from '../src/game.ts';
import { auditProfileCoherence, computeTopVoiceRadar, TOP_VOICE_DISCLAIMER } from '../src/topvoice.ts';
import { appendOutcomeLedger, buildTrollEncounter, buildAllyStarter, CONVERSATION_QUEST_CARDS, SPARRING_ENCOUNTERS } from '../src/ui-rpg.ts';
import { analyzeCommentRebuttal } from '../src/analyze.ts';
import type { Config } from '../src/core.ts';
import { LinkError } from '../src/errors.ts';
import { loadParsed } from '../src/load.ts';
import { closeState, durableSql, filesOf, sqlFiles, writeDoc, type StateConfig } from '../src/state.ts';
import { tempDir } from './fake-linkedin.ts';
import { fakeDurableStorage } from './fake-durable.ts';

const STORES: [string, () => StateConfig][] = [
  ['node:sqlite', () => ({ home: join(tempDir(), 'home') })],
  [
    'durableSql',
    () => {
      const sql = durableSql(fakeDurableStorage());
      return { home: join(tempDir(), 'never'), state: { sql, files: sqlFiles(sql) } };
    },
  ],
];

const at = (iso: string) => new Date(iso);

test('dwellAndSaves bands a quick hit, the sweet spot, and a deep essay by character count', () => {
  const quick = analyzePostDraft({ text: 'We shipped 3 fixes this week. What broke first in yours?' });
  assert.equal(quick.dwellAndSaves.band, 'quick_hit');
  assert.equal(quick.dwellAndSaves.chars, 'We shipped 3 fixes this week. What broke first in yours?'.length);
  const medium = analyzePostDraft({ text: `A hook line that asks what broke in your rollout this week?\n\n${'Detail and measured outcome. '.repeat(40)}` });
  assert.equal(medium.dwellAndSaves.band, 'sweet_spot');
  const long = analyzePostDraft({ text: `A hook line that asks what broke in your rollout this week?\n\n${'Detail and measured outcome. '.repeat(90)}` });
  assert.equal(long.dwellAndSaves.band, 'deep_essay');
  assert.ok(long.dwellAndSaves.saveSignals.includes('substantive_depth'));
  assert.ok(long.dwellAndSaves.saveSignals.includes('scannable_breaks'));
  assert.ok(long.dwellAndSaves.hookFitsFold);
});

test('dwellAndSaves punishes engagement bait with score loss and a tip, and rewards save signals', () => {
  const baited = analyzePostDraft({ text: 'Big week for our small team.\nComment yes if you agree? Repost if you care!\nWhat did you ship?' });
  assert.ok(baited.dwellAndSaves.score < 70, `baited score ${baited.dwellAndSaves.score}`);
  assert.ok(baited.dwellAndSaves.tips.some((tip) => /engagement bait/.test(tip)));
  const clean = analyzePostDraft({
    text: 'We measured 3 rollout failures so you do not have to.\n\n- first failure\n- second failure\n\nWhat broke first in yours?',
  });
  assert.ok(clean.dwellAndSaves.saveSignals.includes('concrete_numbers'));
  assert.ok(clean.dwellAndSaves.saveSignals.includes('structured_list'));
  assert.ok(clean.dwellAndSaves.saveSignals.includes('discussion_question'));
  assert.equal(clean.dwellAndSaves.tips.some((tip) => /engagement bait/.test(tip)), false);
  assert.ok(clean.dwellAndSaves.score > baited.dwellAndSaves.score);

  const falsePositives = analyzePostDraft({
    text: 'We had to drop a dependency after benchmarking 4 builds.\n\nWhere do you disagree?',
  });
  assert.equal(falsePositives.dwellAndSaves.tips.some((tip) => /engagement bait/.test(tip)), false);
  assert.equal(falsePositives.highlights.some((h) => h.kind === 'engagement_bait'), false);

  const dropComment = analyzePostDraft({ text: 'Shipped 2 updates.\nDrop a comment if you agree?' });
  assert.ok(dropComment.highlights.some((h) => h.kind === 'engagement_bait'));

  const dropEmoji = analyzePostDraft({ text: 'Our team shipped 3 fixes.\n\nDrop a 🔥 if this helped!' });
  assert.ok(dropEmoji.highlights.some((h) => h.kind === 'engagement_bait'));
  assert.ok(dropEmoji.dwellAndSaves.tips.some((tip) => /engagement bait/.test(tip)));

  const dropLike = analyzePostDraft({ text: 'Shipped 2 fixes today.\nDrop a like below.' });
  assert.ok(dropLike.highlights.some((h) => h.kind === 'engagement_bait'));

  const repostYour = analyzePostDraft({ text: 'Shipped 2 fixes today.\nRepost if your team agrees!' });
  assert.ok(repostYour.highlights.some((h) => h.kind === 'engagement_bait'));
});

test('highlights lists exact phrases for the AI-Slop Sweeper with casing preserved', () => {
  const sloppy = analyzePostDraft({ text: 'Moreover, thrilled to announce this game-changer \u2014 comment yes if you agree?' });
  const kinds = sloppy.highlights.map((h) => h.kind);
  assert.ok(kinds.includes('ai_filler'));
  assert.ok(kinds.includes('buzzword'));
  assert.ok(kinds.includes('em_dash'));
  assert.ok(kinds.includes('engagement_bait'));
  assert.ok(sloppy.highlights.some((h) => h.phrase === 'Moreover'));
  assert.ok(sloppy.highlights.some((h) => h.phrase === 'game-changer'));
  const clean = analyzePostDraft({ text: 'We shipped 2 fixes.\nWhat broke first in yours?' });
  assert.deepEqual(clean.highlights, []);
});

test('auditProfileCoherence matches mission terms in the profile and names the missing ones', () => {
  const mission = { mission: 'open local autonomy for small factories', products: ['ShopBot'], company: 'Northstar Robotics' };
  const strong = auditProfileCoherence(
    { headline: 'Founder at Northstar Robotics, building ShopBot for small factories', summary: 'Open local autonomy, proven on real lines.' },
    mission,
  );
  assert.ok(strong.matchedTerms.includes('shopbot'));
  assert.ok(strong.matchedTerms.includes('northstar'));
  assert.ok(strong.score >= 60, `strong score ${strong.score}`);
  const blank = auditProfileCoherence({ headline: '', summary: '' }, mission);
  assert.equal(blank.matchedTerms.length, 0);
  assert.ok(blank.missingTerms.includes('shopbot'));
  assert.ok(blank.suggestions.length > 0);
  assert.equal(blank.score, 0);
  assert.ok(blank.score < strong.score);
  const unconfigured = auditProfileCoherence({ headline: 'anything' }, {});
  assert.equal(unconfigured.score, 0);
  assert.ok(unconfigured.suggestions.some((s) => /mission\.json/.test(s)));
});

for (const [store, make] of STORES) {
  test(`${store}: the radar starts at seed on zero state, climbs with activity, and drops composure on stumbles`, () => {
    const config = make();
    const now = at('2026-03-09T14:00:00Z');
    const fresh = computeTopVoiceRadar(config, now);
    assert.equal(fresh.disclaimer, TOP_VOICE_DISCLAIMER);
    assert.match(fresh.disclaimer, /never guaranteeing selection/);
    assert.equal(fresh.pillars.length, 6);
    assert.equal(fresh.tier, 'Spark');
    assert.ok(fresh.pillars.every((p) => p.status === 'seed' || p.id === 'trust_and_composure'), 'cold pillars seed');
    assert.equal(fresh.pillars.find((p) => p.id === 'trust_and_composure')?.score, 100);
    assert.equal(fresh.quarter, '2026-Q1');
    assert.ok(typeof fresh.topAction === 'string' && fresh.topAction.length > 0);

    // Climb: a voice file, mission, polished drafts, published beacons, outcomes, conversation, audit.
    if (config.state) {
      config.state.files.write('voice.md', 'Dry, concrete, curious.');
      config.state.files.write('mission.json', JSON.stringify({ mission: 'open local autonomy', products: ['ShopBot'] }));
    } else {
      mkdirSync(config.home, { recursive: true });
      writeFileSync(join(config.home, 'voice.md'), 'Dry, concrete, curious.');
      writeFileSync(join(config.home, 'mission.json'), JSON.stringify({ mission: 'open local autonomy', products: ['ShopBot'] }));
    }
    for (const day of ['2026-03-02T10:00:00Z', '2026-03-05T10:00:00Z', '2026-03-09T10:00:00Z']) {
      recordGameEvent(config, { kind: 'post_publish', title: `Beacon ${day}`, score: 85 }, at(day));
      recordGameEvent(config, { kind: 'post_analyze_ready' }, at(day));
      recordGameEvent(config, { kind: 'reply_done' }, at(day));
    }
    appendOutcomeLedger(config, { title: 'Pilot field notes', impressions: 600, comments: 4, reactions: 18 });
    recordProfileAudit(config, 'weekly audit', now);
    const active = computeTopVoiceRadar(config, now);
    assert.ok(active.overall > fresh.overall, `overall ${active.overall} vs ${fresh.overall}`);
    assert.ok(active.pillars.find((p) => p.id === 'sustainable_cadence')!.score > 0);
    assert.ok(active.pillars.find((p) => p.id === 'conversation_depth')!.score > 0);
    assert.ok(active.pillars.find((p) => p.id === 'profile_coherence')!.score >= 50);
    assert.equal(active.topAction, [...active.pillars].sort((a, b) => a.score - b.score)[0].nextStep);

    // Stumbles: pace warnings and bait traps drag composure down.
    for (let i = 0; i < 3; i++) recordGameEvent(config, { kind: 'pace_warning' }, now);
    for (let i = 0; i < 2; i++) recordGameEvent(config, { kind: 'troll_bait_trap' }, now);
    const degraded = computeTopVoiceRadar(config, now);
    const composure = degraded.pillars.find((p) => p.id === 'trust_and_composure')!;
    assert.ok(composure.score < 100, `composure ${composure.score}`);
    assert.ok(composure.score < active.pillars.find((p) => p.id === 'trust_and_composure')!.score);
    assert.match(composure.evidence, /pace warnings/);

    // An export-baseline doc with shareDates feeds the cadence window.
    writeDoc(config, 'export-baseline', { shareDates: ['2026-01-05', '2026-01-12', '2026-01-19', '2026-01-26', '2026-02-02', '2026-02-09'] });
    const withBaseline = computeTopVoiceRadar(config, now);
    assert.match(withBaseline.pillars.find((p) => p.id === 'sustainable_cadence')!.evidence, /baseline/);
  });
}

test('SPARRING_ENCOUNTERS map cleanly onto all 5 boss archetypes through the real analyzer', () => {
  assert.equal(SPARRING_ENCOUNTERS.length, 5);
  const seen = new Set<string>();
  for (const encounter of SPARRING_ENCOUNTERS) {
    const analysis = analyzeCommentRebuttal({ comment: encounter.comment, postContext: encounter.postContext, knownFacts: encounter.knownFacts });
    const boss = buildTrollEncounter(analysis, encounter.knownFacts);
    assert.equal(boss.archetypeId, encounter.archetypeId, `${encounter.id} builds a ${encounter.archetypeId}`);
    seen.add(boss.archetypeId);
    assert.ok(boss.bossPortrait?.startsWith('boss-'));
    assert.ok((boss.bossTitle ?? '').length > 0);
    assert.ok((boss.weakPointHint ?? '').length > 0);
    assert.equal(encounter.author.length > 0, true);
    assert.equal(encounter.knownFacts.length > 0, true);
  }
  assert.deepEqual([...seen].sort(), ['allied_signal', 'bad_faith_bait', 'drive_by_cynic', 'skeptic_claim', 'spam_bot']);
  const names = SPARRING_ENCOUNTERS.map((e) => buildTrollEncounter(analyzeCommentRebuttal({ comment: e.comment })).archetypeName);
  assert.ok(names.includes('Link-Drop Goblin'));
  assert.ok(names.includes('Rage-Bait Ogre'));
  assert.ok(names.includes('Well-Actually Golem'));
  assert.ok(names.includes('Fake-Stat Phantom'));
  assert.ok(names.includes('Rogue Ally Scout'));
});

test('CONVERSATION_QUEST_CARDS are 4 genuine outreach cards and buildAllyStarter personalizes them', () => {
  assert.deepEqual(CONVERSATION_QUEST_CARDS.map((c) => c.id), ['share_artifact', 'peer_question', 'celebrate_ship', 'warm_intro']);
  for (const card of CONVERSATION_QUEST_CARDS) {
    const starter = buildAllyStarter(card.id, { name: 'Sena Okafor', company: 'Littlebeam Fabrication', position: 'Founder', topic: 'local robotics pilots' });
    assert.ok(starter.startsWith('Sena'), `${card.id} opens with the first name`);
    assert.ok(starter.includes('Littlebeam Fabrication'));
    assert.ok(starter.length > 40);
  }
  const bare = buildAllyStarter('peer_question', { name: 'Devon Aldous' });
  assert.ok(bare.startsWith('Devon'));
  assert.throws(() => buildAllyStarter('pitch_slap', { name: 'Sena' }), LinkError);
});

test('parseExport attaches ownerProfile and shareDates when present, and omits them when absent', () => {
  const connections = 'First Name,Last Name,URL,Email Address,Company,Position,Connected On\nAnn,Example,https://www.linkedin.com/in/example-ann,,Acme,Founder,1 Jan 2020\n';
  const bare = parseExport(new Map([['connections.csv', connections]]));
  assert.equal(bare.ownerProfile, undefined);
  assert.equal(bare.shareDates, undefined);

  const profile = 'First Name,Last Name,Headline,Summary,Industry\nOlive,Owner,Founder building open local autonomy,We build small factory robots.,Industrial Automation\n';
  const shares = 'Date,ShareLink,ShareCommentary,SharedUrl,MediaUrl,Visibility\n2026-02-10 09:00:00 UTC,https://example.com/1,note,,,PUBLIC\n2026-01-15 09:00:00 UTC,https://example.com/2,note,,,PUBLIC\n2026-02-10 12:00:00 UTC,https://example.com/3,duplicate day,,,PUBLIC\nnot a date,https://example.com/4,bad row,,,PUBLIC\n';
  const full = parseExport(
    new Map([
      ['connections.csv', connections],
      ['profile.csv', profile],
      ['shares.csv', shares],
    ]),
  );
  assert.equal(full.ownerProfile?.headline, 'Founder building open local autonomy');
  assert.equal(full.ownerProfile?.summary, 'We build small factory robots.');
  assert.equal(full.ownerProfile?.industry, 'Industrial Automation');
  assert.deepEqual(full.shareDates, ['2026-01-15', '2026-02-10']);

  const emptyProfile = parseExport(
    new Map([
      ['connections.csv', connections],
      ['profile.csv', 'First Name,Last Name,Headline,Summary,Industry\nOlive,Owner,,,\n'],
      ['shares.csv', 'Date,ShareLink\n\n'],
    ]),
  );
  assert.equal(emptyProfile.ownerProfile, undefined);
  assert.equal(emptyProfile.shareDates, undefined);
});

for (const [store, make] of STORES) {
  test(`${store}: loadParsed feeds computeTopVoiceRadar Profile Coherence and Sustainable Cadence`, () => {
    const config: Config = { helper: undefined, dryRun: true, gates: undefined, gatePrefix: 'mcp__linken__', ...make() };
    const now = at('2026-03-09T14:00:00Z');
    try {
      filesOf(config).write('mission.json', JSON.stringify({ mission: 'open local autonomy', products: ['ShopBot'] }));
      const before = computeTopVoiceRadar(config, now);
      assert.equal(before.pillars.find((p) => p.id === 'sustainable_cadence')?.score, 0);
      assert.equal(before.pillars.find((p) => p.id === 'profile_coherence')?.score, 0);

      const parsed = parseExport(
        new Map([
          ['connections.csv', 'First Name,Last Name,URL,Email Address,Company,Position,Connected On\nAnn,Example,https://www.linkedin.com/in/example-ann,,Acme,Founder,1 Jan 2020\n'],
          ['profile.csv', 'First Name,Last Name,Headline,Summary,Industry\nOlive,Owner,Founder building open local autonomy,We build ShopBot for small factories.,Industrial Automation\n'],
          [
            'shares.csv',
            [
              'Date,ShareLink,ShareCommentary',
              '2026-01-05 09:00:00 UTC,https://example.com/1,note',
              '2026-01-12 09:00:00 UTC,https://example.com/2,note',
              '2026-01-19 09:00:00 UTC,https://example.com/3,note',
              '2026-01-26 09:00:00 UTC,https://example.com/4,note',
              '2026-02-02 09:00:00 UTC,https://example.com/5,note',
              '2026-02-09 09:00:00 UTC,https://example.com/6,note',
            ].join('\n'),
          ],
        ]),
      );
      assert.equal(loadParsed(config, {}, parsed).done, true);

      const after = computeTopVoiceRadar(config, now);
      const cadence = after.pillars.find((p) => p.id === 'sustainable_cadence')!;
      const coherence = after.pillars.find((p) => p.id === 'profile_coherence')!;
      assert.ok(cadence.score > 0, `expected cadence score > 0, got ${cadence.score}`);
      assert.match(cadence.evidence, /6 shares in 12 weeks/);
      assert.match(cadence.evidence, /6 baseline/);
      assert.ok(coherence.score > 0, `expected coherence score > 0, got ${coherence.score}`);
      assert.match(coherence.evidence, /profile coherence [1-9]/);
    } finally {
      if (!config.state) closeState(config.home);
    }
  });
}

test('src/topvoice.ts, src/analyze.ts, src/ui-rpg.ts and src/export.ts have zero static node:* imports', () => {
  for (const file of ['topvoice.ts', 'analyze.ts', 'ui-rpg.ts', 'export.ts']) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    assert.equal(/from 'node:/.test(source), false, `${file} must not import node:* statically`);
    assert.equal(/^import\s+['"]node:/m.test(source), false, `${file} must not import node:* statically`);
  }
});

