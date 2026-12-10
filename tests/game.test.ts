// SPDX-License-Identifier: Apache-2.0
// The portable RPG engine (src/game.ts): XP curve and titles, hero classes, the Golden Hour, hearts, guides, the
// profile audit cooldown, daily quest claims, the Weekly Cadence Flame, and region light, each run against both
// stores, node:sqlite under Node and a Durable Object's SQLite (the stand-in in fake-durable.ts). All fixtures are
// fictional.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  claimDailyQuest,
  completeGuide,
  DAILY_QUEST_DEFS,
  isoWeek,
  levelFromXp,
  readGameState,
  readQuestBoard,
  recordGameEvent,
  recordProfileAudit,
  REGIONS,
  setHeroClass,
  titleForLevel,
  utcDay,
  xpForLevel,
} from '../src/game.ts';
import { LinkError } from '../src/errors.ts';
import { durableSql, sqlFiles, type StateConfig } from '../src/state.ts';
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

test('the XP curve, levels and titles match the design table', () => {
  assert.equal(xpForLevel(1), 0);
  assert.equal(xpForLevel(2), 100);
  assert.equal(xpForLevel(3), 300);
  assert.equal(xpForLevel(4), 600);
  const one = levelFromXp(0);
  assert.deepEqual([one.level, one.title, one.levelProgressPct, one.nextLevelXp], [1, 'Spark Apprentice', 0, 100]);
  const mid = levelFromXp(150);
  assert.deepEqual([mid.level, mid.levelFloorXp, mid.nextLevelXp, mid.levelProgressPct], [2, 100, 300, 25]);
  assert.equal(levelFromXp(300).level, 3);
  assert.equal(titleForLevel(3), 'Lantern Scout');
  assert.equal(titleForLevel(5), 'Trail Guide');
  assert.equal(titleForLevel(10), 'Beacon Knight');
  assert.equal(titleForLevel(15), 'Truth Weaver');
  assert.equal(titleForLevel(20), 'Realm Luminary');
  assert.equal(titleForLevel(30), 'Grand Lightbringer');
});

test('utcDay and isoWeek are pure UTC, with no locale dependence', () => {
  assert.equal(utcDay(at('2026-03-09T23:30:00Z')), '2026-03-09');
  assert.equal(isoWeek(at('2026-01-01T12:00:00Z')), '2026-W01');
  assert.equal(isoWeek(at('2025-12-29T12:00:00Z')), '2026-W01');
  assert.equal(isoWeek(at('2026-03-09T12:00:00Z')), '2026-W11');
  assert.equal(isoWeek(at('2026-12-31T12:00:00Z')), '2026-W53');
  assert.equal(isoWeek(at('2021-01-01T12:00:00Z')), '2020-W53');
});

for (const [store, make] of STORES) {
  test(`${store}: setHeroClass accepts a known class and refuses an unknown one`, () => {
    const config = make();
    const snap = setHeroClass(config, 'troll_slayer');
    assert.equal(snap.hero.class, 'troll_slayer');
    assert.equal(snap.hero.className, 'Troll Slayer');
    assert.throws(() => setHeroClass(config, 'lizard_king' as never), LinkError);
  });

  test(`${store}: post_publish opens a 90 minute Golden Hour, lights a beacon, and advances daily_beacon`, () => {
    const config = make();
    const now = at('2026-03-09T14:00:00Z');
    const result = recordGameEvent(config, { kind: 'post_publish', title: 'Fictional launch notes', urn: 'urn:li:share:1' }, now);
    assert.equal(result.xpGained, 80);
    assert.equal(result.stat, 'influence');
    assert.equal(result.region, 'public_square');
    const snap = readGameState(config, now);
    assert.equal(snap.goldenHour.active, true);
    assert.equal(snap.goldenHour.minutesLeft, 90);
    assert.equal(snap.recentBeacons.length, 1);
    assert.equal((snap.recentBeacons[0] as { title: string }).title, 'Fictional launch notes');
    const quest = snap.quests.find((q) => q.id === 'daily_beacon');
    assert.equal(quest?.progress, 1);
    assert.equal(quest?.complete, true);
  });

  test(`${store}: a reply inside the Golden Hour earns bonus Renown and restores a heart`, () => {
    const config = make();
    const now = at('2026-03-09T14:00:00Z');
    recordGameEvent(config, { kind: 'pace_warning' }, now);
    recordGameEvent(config, { kind: 'pace_warning' }, now);
    assert.equal(readGameState(config, now).hearts.current, 3);
    recordGameEvent(config, { kind: 'post_publish', title: 'Fictional post' }, now);
    const reply = recordGameEvent(config, { kind: 'reply_done' }, new Date(now.getTime() + 30 * 60_000));
    assert.equal(reply.goldenHourBonus, true);
    assert.equal(reply.xpGained, 25);
    assert.equal(reply.bonusXp, 15);
    assert.equal(reply.hearts, 4);
    const snap = readGameState(config, now);
    assert.equal(snap.stats.renown, 15);
    assert.equal(snap.stats.wit, 25);
    const late = recordGameEvent(config, { kind: 'reply_done' }, new Date(now.getTime() + 120 * 60_000));
    assert.equal(late.goldenHourBonus, false);
    assert.equal(late.bonusXp, 0);
  });

  test(`${store}: troll_bait_trap and pace_warning clamp hearts at 0 and never below`, () => {
    const config = make();
    const now = at('2026-03-09T14:00:00Z');
    let hearts = 5;
    for (let i = 0; i < 7; i++) hearts = recordGameEvent(config, { kind: 'troll_bait_trap' }, now).hearts;
    assert.equal(hearts, 0);
    assert.equal(recordGameEvent(config, { kind: 'pace_warning' }, now).hearts, 0);
    assert.equal(readGameState(config, now).hearts.current, 0);
  });

  test(`${store}: level ups are reported when XP crosses a threshold`, () => {
    const config = make();
    const now = at('2026-03-09T14:00:00Z');
    const first = recordGameEvent(config, { kind: 'post_publish', title: 'One' }, now);
    assert.equal(first.leveledUp, false);
    const second = recordGameEvent(config, { kind: 'post_analyze_ready' }, now);
    assert.equal(second.leveledUp, false);
    const crossing = recordGameEvent(config, { kind: 'troll_spar_win' }, now);
    assert.equal(crossing.leveledUp, true);
    assert.equal(crossing.level, 2);
    assert.equal(readGameState(config, now).hero.level, 2);
  });

  test(`${store}: recordGameEvent refuses the reward-only kinds, whose flows carry their own guards`, () => {
    const config = make();
    const now = at('2026-03-09T14:00:00Z');
    for (const kind of ['quest_claimed', 'guide_completed', 'profile_audit'] as const) {
      assert.throws(() => recordGameEvent(config, { kind }, now), LinkError);
      assert.throws(() => recordGameEvent(config, { kind }, now), /not recorded directly/);
    }
    assert.equal(readGameState(config, now).hero.xp, 0);
  });

  test(`${store}: at exactly 90 minutes the Golden Hour is over for the clock and the bonus alike`, () => {
    const config = make();
    const now = at('2026-03-09T14:00:00Z');
    recordGameEvent(config, { kind: 'post_publish', title: 'Fictional post' }, now);
    const boundary = new Date(now.getTime() + 90 * 60_000);
    assert.equal(readGameState(config, boundary).goldenHour.active, false);
    const reply = recordGameEvent(config, { kind: 'reply_done' }, boundary);
    assert.equal(reply.goldenHourBonus, false);
    assert.equal(reply.bonusXp, 0);
    const justInside = recordGameEvent(config, { kind: 'reply_done' }, new Date(boundary.getTime() - 1000));
    assert.equal(justInside.goldenHourBonus, true);
  });

  test(`${store}: completeGuide is idempotent per guide`, () => {
    const config = make();
    const now = at('2026-03-09T14:00:00Z');
    const first = completeGuide(config, 'first-post', now);
    assert.deepEqual([first.alreadyDone, first.xpGained, first.guidesDone], [false, 25, ['first-post']]);
    const again = completeGuide(config, 'first-post', now);
    assert.equal(again.alreadyDone, true);
    assert.equal(again.xpGained, 0);
    assert.equal(readGameState(config, now).stats.renown, 25);
    const other = completeGuide(config, 'first-reply', now);
    assert.deepEqual(other.guidesDone, ['first-post', 'first-reply']);
  });

  test(`${store}: recordProfileAudit awards XP once per 7 days`, () => {
    const config = make();
    const t0 = at('2026-03-02T10:00:00Z');
    const first = recordProfileAudit(config, 'audit one', t0);
    assert.equal(first.xpGained, 30);
    assert.equal(first.auditedAt, '2026-03-02T10:00:00.000Z');
    const early = recordProfileAudit(config, 'too soon', at('2026-03-05T10:00:00Z'));
    assert.equal(early.xpGained, 0);
    assert.equal(early.auditedAt, '2026-03-02T10:00:00.000Z');
    assert.equal(readGameState(config, at('2026-03-05T10:00:00Z')).profileAuditedAt, '2026-03-02T10:00:00.000Z');
    const due = recordProfileAudit(config, 'due again', at('2026-03-10T10:00:00Z'));
    assert.equal(due.xpGained, 30);
    assert.equal(due.auditedAt, '2026-03-10T10:00:00.000Z');
    assert.equal(readGameState(config, at('2026-03-10T10:00:00Z')).stats.renown, 60);
    assert.equal(readGameState(config, at('2026-03-10T10:00:00Z')).profileAuditedAt, '2026-03-10T10:00:00.000Z');
  });

  test(`${store}: claimDailyQuest refuses the incomplete, pays the finished, and refuses a second claim`, () => {
    const config = make();
    const now = at('2026-03-09T14:00:00Z');
    assert.throws(() => claimDailyQuest(config, 'daily_ally', now), /not finished/);
    assert.throws(() => claimDailyQuest(config, 'daily_nonsense', now), LinkError);
    recordGameEvent(config, { kind: 'ally_marked' }, now);
    const claim = claimDailyQuest(config, 'daily_ally', now);
    assert.equal(claim.xpGained, 40);
    assert.equal(claim.quests.find((q) => q.id === 'daily_ally')?.claimed, true);
    assert.equal(readGameState(config, now).stats.renown, 40);
    assert.throws(() => claimDailyQuest(config, 'daily_ally', now), /already claimed/);
    assert.equal(DAILY_QUEST_DEFS.length, 3);
  });

  test(`${store}: the Weekly Cadence Flame counts consecutive weeks at 2 or more beacons, rest days safe`, () => {
    const config = make();
    // Week 2026-W09: two posts. Week 2026-W10: two posts. Week 2026-W11 (now): one post so far.
    for (const [day, titles] of [
      ['2026-02-23T10:00:00Z', ['w9 one']],
      ['2026-02-25T10:00:00Z', ['w9 two']],
      ['2026-03-02T10:00:00Z', ['w10 one']],
      ['2026-03-05T10:00:00Z', ['w10 two']],
      ['2026-03-09T10:00:00Z', ['w11 one']],
    ] as const) {
      for (const title of titles) recordGameEvent(config, { kind: 'post_publish', title }, at(day));
    }
    assert.equal(isoWeek(at('2026-03-09T10:00:00Z')), '2026-W11');
    // Midweek with one beacon the flame is not lit yet, but the streak counts the completed weeks behind it.
    const board = readQuestBoard(config, at('2026-03-11T10:00:00Z'));
    assert.equal(board.cadence.beacons, 1);
    assert.equal(board.cadence.flameLit, false);
    assert.equal(board.cadence.weeklyStreak, 2);
    assert.equal(board.cadence.restDaysSafe, true);
    // Monday morning of W11, before any post that week: the streak is still 2, not wiped to 0.
    const monday = readQuestBoard(config, at('2026-03-09T06:00:00Z'));
    assert.equal(monday.cadence.beacons, 1);
    assert.equal(monday.cadence.weeklyStreak, 2);
    recordGameEvent(config, { kind: 'post_publish', title: 'w11 two' }, at('2026-03-11T10:00:00Z'));
    const lit = readQuestBoard(config, at('2026-03-12T10:00:00Z'));
    assert.equal(lit.cadence.beacons, 2);
    assert.equal(lit.cadence.flameLit, true);
    assert.equal(lit.cadence.weeklyStreak, 3);
    // Posting past the top of the healthy range never extinguishes the flame.
    for (let i = 3; i <= 5; i++) recordGameEvent(config, { kind: 'post_publish', title: `w11 extra ${i}` }, at('2026-03-13T10:00:00Z'));
    const five = readQuestBoard(config, at('2026-03-13T12:00:00Z'));
    assert.equal(five.cadence.beacons, 5);
    assert.equal(five.cadence.flameLit, true);
    assert.equal(five.cadence.weeklyStreak, 3);
    // A genuinely skipped completed week (W12 with no beacons) resets the streak to 0.
    const later = readQuestBoard(config, at('2026-03-23T10:00:00Z'));
    assert.equal(later.cadence.weeklyStreak, 0);
    assert.equal(lit.cadence.targetMin, 2);
    assert.equal(lit.cadence.targetMax, 4);
  });

  test(`${store}: regions climb from fog to radiant as beacons and events land, and the realm light follows`, () => {
    const config = make();
    const now = at('2026-03-09T14:00:00Z');
    const initial = readGameState(config, now);
    assert.equal(initial.regions.length, 7);
    assert.ok(initial.regions.every((r) => r.status === 'fog' && r.light === 0));
    assert.equal(initial.realmLightPct, 0);
    for (let i = 0; i < 8; i++) recordGameEvent(config, { kind: 'troll_spar_win' }, now);
    const mid = readGameState(config, now);
    const ravine = mid.regions.find((r) => r.id === 'trolls_ravine');
    assert.equal(ravine?.events, 8);
    assert.equal(ravine?.light, 80);
    assert.equal(ravine?.status, 'radiant');
    const forge = mid.regions.find((r) => r.id === 'founders_forge');
    assert.equal(forge?.status, 'fog');
    for (let i = 0; i < 4; i++) recordGameEvent(config, { kind: 'post_publish', title: `Beacon ${i}` }, now);
    const lit = readGameState(config, now);
    const square = lit.regions.find((r) => r.id === 'public_square');
    assert.equal(square?.light, 100);
    assert.equal(square?.status, 'radiant');
    assert.ok(lit.realmLightPct > 0);
    assert.ok(REGIONS.every((region) => lit.regions.some((r) => r.id === region.id && r.x === region.x && r.y === region.y)));
  });

  test(`${store}: the quest board names a next best move and the snapshot is complete`, () => {
    const config = make();
    const now = at('2026-03-09T14:00:00Z');
    const board = readQuestBoard(config, now);
    assert.equal(board.day, '2026-03-09');
    assert.equal(board.quests.length, 3);
    assert.match(board.nextBestMove, /Light a Knowledge Beacon/);
    const snap = readGameState(config, now);
    assert.equal(snap.hearts.max, 5);
    assert.equal(snap.hearts.current, 5);
    assert.deepEqual(snap.stats, { influence: 0, renown: 0, fellowship: 0, wit: 0 });
    assert.deepEqual(snap.guidesDone, []);
    assert.equal(snap.profileAuditedAt, null);
    assert.deepEqual(snap.recentEvents, []);
    assert.equal(snap.hero.xp, 0);
  });

  test(`${store}: recentBeacons and recentEvents cap at 12 and 15, newest first`, () => {
    const config = make();
    const now = at('2026-03-09T14:00:00Z');
    for (let i = 0; i < 20; i++) recordGameEvent(config, { kind: 'post_publish', title: `Beacon ${i}` }, now);
    const snap = readGameState(config, now);
    assert.equal(snap.recentBeacons.length, 12);
    assert.equal((snap.recentBeacons[0] as { title: string }).title, 'Beacon 19');
    assert.equal(snap.recentEvents.length, 15);
    assert.equal((snap.recentEvents[0] as { kind: string }).kind, 'post_publish');
  });
}

test('src/game.ts has zero static node:* imports, so esbuild bundles it for a Worker', () => {
  const source = readFileSync(new URL('../src/game.ts', import.meta.url), 'utf8');
  assert.equal(/from 'node:/.test(source), false);
  assert.equal(/import\('node:/.test(source), false);
  const state = readFileSync(new URL('../src/state.ts', import.meta.url), 'utf8');
  assert.equal(/from 'node:/.test(state), false);
});
