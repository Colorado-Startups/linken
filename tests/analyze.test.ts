// SPDX-License-Identifier: Apache-2.0
// Pre-publish post analyzer and 3-step Boss Battle comment rebuttal analyzer, plus MCP tool registration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { analyzeCommentRebuttal, analyzePostDraft, loadMissionProfile } from '../src/analyze.ts';
import { LinkError } from '../src/core.ts';
import { buildServer } from '../src/server.ts';
import { fakeLinkedIn, liveConfig } from './fake-linkedin.ts';

test('post analyzer rewards dry, human, concrete drafts and mission overlap', () => {
  const home = mkdtempSync(join(tmpdir(), 'linken-mission-'));
  writeFileSync(join(home, 'mission.json'), JSON.stringify({
    company: 'Northstar Robotics',
    mission: 'open local autonomy for small factories',
    products: ['ShopBot'],
  }));
  const dry = analyzePostDraft({
    home,
    goal: 'ShopBot factory rollout',
    text: 'We shipped ShopBot to 3 small factories this week.\nTurns out open local autonomy beats glossy slide decks every time.\nWhat broke first in your shop rollout?',
  });
  assert.equal(dry.verdict, 'ready');
  assert.ok(dry.score >= 78, `expected ready score, got ${dry.score}`);
  assert.ok((dry.breakdown.missionAlignment ?? 0) >= 65);
  assert.ok(dry.matchedTerms.includes('shopbot'));
  assert.deepEqual(dry.flags, []);
});

test('post analyzer penalizes AI filler, em dashes, buzzwords, and hashtag spam', () => {
  const sloppy = analyzePostDraft({
    text: "Let's dive in! Moreover, this game-changer will revolutionize the tapestry \u2014 moreover it is a testament to synergy #ai #future #tech #growth #blessed",
  });
  assert.equal(sloppy.verdict, 'rework');
  assert.ok(sloppy.score < 55, `expected rework score, got ${sloppy.score}`);
  assert.ok(sloppy.flags.some((f) => f.startsWith('ai_filler:')));
  assert.ok(sloppy.flags.includes('em_dash'));
  assert.ok(sloppy.flags.some((f) => f.startsWith('hashtag_spam:')));
  assert.equal(sloppy.breakdown.missionAlignment, null);
});

test('loadMissionProfile returns empty on ENOENT, throws LinkError on corrupt JSON, and guards non-array fields', () => {
  const dir = mkdtempSync(join(tmpdir(), 'linken-mission-bad-'));
  assert.deepEqual(loadMissionProfile(dir), {});
  writeFileSync(join(dir, 'mission.json'), JSON.stringify({ company: 'Northstar', products: 'not-an-array', keywords: 42 }));
  const res = analyzePostDraft({ home: dir, text: 'Northstar shipped 2 local tools.\nWhat broke this week?' });
  assert.ok(res.matchedTerms.includes('northstar'));
  writeFileSync(join(dir, 'mission.json'), '{not-valid-json');
  assert.throws(() => loadMissionProfile(dir), LinkError);
});

test('comment analyzer executes 3-step intent, misinformation check, and witty rebuttal strategy', () => {
  const analysis = analyzeCommentRebuttal({
    comment: 'Local autonomy never works in factories and 99% of robots fail week one. You clearly have zero clue.',
    postContext: 'ShopBot factory rollout lessons',
    knownFacts: ['Local autonomy works reliably across 3 pilot factories in Q4.'],
    profile: { company: 'Northstar Robotics', products: ['ShopBot'], mission: 'open local autonomy' },
  });
  assert.equal(analysis.intent.kind, 'troll');
  assert.equal(analysis.intent.assertions.length, 2);
  assert.equal(analysis.factCheck.assessment, 'misinformation');
  assert.ok(analysis.factCheck.signals.includes('unsourced_numeric_claim'));
  assert.ok(analysis.factCheck.signals.some((s) => s.startsWith('Contradicts known fact:')));
  assert.equal(analysis.rebuttalStrategy.recommendedMove, 'spot_check_claim');
  assert.ok(analysis.rebuttalStrategy.missionAngles[0]?.includes('shopbot'));
});

test('comment analyzer flags spam separately from genuine questions', () => {
  const spam = analyzeCommentRebuttal({ comment: 'Guaranteed returns on crypto signal! DM me on WhatsApp now.' });
  assert.equal(spam.intent.kind, 'spam');
  assert.equal(spam.rebuttalStrategy.recommendedMove, 'ignore_or_archive');

  const question = analyzeCommentRebuttal({ comment: 'How does latency behave offline without Wi-Fi?' });
  assert.equal(question.intent.kind, 'question');
  assert.equal(question.factCheck.assessment, 'opinion');
  assert.equal(question.rebuttalStrategy.recommendedMove, 'pivot_with_wit');

  const cleanAngles = analyzeCommentRebuttal({
    comment: 'This looks wrong.',
    profile: { company: 'Guild and Labs', mission: 'Build open AI literacy for founders and builders in the city' },
  });
  const firstAngle = cleanAngles.rebuttalStrategy.missionAngles[0] ?? '';
  for (const sw of ['and', 'for', 'the', 'our']) {
    assert.equal(new RegExp(`\\b${sw}\\b`).test(firstAngle.replace(/^Bridge back to:\s*/i, '')), false, `stopword leaked: ${sw}`);
  }
});

test('MCP server exposes post_analyze and comment_analyze over tools/call', async () => {
  const callTool = async (name: string, args: Record<string, unknown>) => {
    const req = new Request('https://link.example.test/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const handler = createMcpHandler(() => buildServer(liveConfig(), { transport: fakeLinkedIn().transport, env: {} }));
    const raw = await (await handler.fetch(req)).text();
    const line = raw.split('\n').find((l) => l.startsWith('data: '));
    const parsed = JSON.parse(line ? line.slice('data: '.length) : raw);
    return JSON.parse(parsed.result.content[0].text);
  };

  const postOut = await callTool('post_analyze', { text: 'Built 2 small tools.\nTurns out boring code ships faster.\nWhat did you delete this week?' });
  assert.equal(postOut.verdict, 'ready');
  const commentOut = await callTool('comment_analyze', { comment: 'Studies prove 80% of local tools always fail.' });
  assert.equal(commentOut.intent.kind, 'claim');
  assert.equal(commentOut.factCheck.assessment, 'unverified_claim');
});
