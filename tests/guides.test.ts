// SPDX-License-Identifier: Apache-2.0
// Validates src/guides.ts (CODEX_GUIDES, listGuides, getGuide), src/hosts.ts (AI_HOSTS, buildHostRecipes),
// Worker-safe zero static node:* imports, zero em dashes, zero Nintendo brand names, and linken-play skill parity.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LinkError } from '../src/errors.ts';
import { REGIONS } from '../src/game.ts';
import { CODEX_GUIDES, getGuide, listGuides } from '../src/guides.ts';
import { AI_HOSTS, buildHostRecipes } from '../src/hosts.ts';

const EXPECTED_GUIDE_IDS = [
  'lightbringers_code',
  'hooks_and_saves',
  'slaying_trolls',
  'warm_allies',
  'safe_pace_terms',
  'pairing_ai_companion',
];

const EXPECTED_HOST_IDS = ['devin', 'claude', 'antigravity', 'zed', 'opencode', 'goose', 'ollama', 'copilot'];
const NINTENDO_RE = /\bzelda\b|ocarina of time|\bhyrule\b|\btriforce\b|\bganondorf\b/i;
const BANNED_VENDORS_RE = /\bopenai\b|\bchatgpt\b|\bxai\b|\bgrok\b/i;

test('CODEX_GUIDES provides all six 60-second playbooks mapped to valid regions', () => {
  assert.equal(CODEX_GUIDES.length, 6);
  assert.deepEqual(
    CODEX_GUIDES.map((g) => g.id),
    EXPECTED_GUIDE_IDS,
  );
  const validRegions = new Set(REGIONS.map((r) => r.id));
  for (const guide of CODEX_GUIDES) {
    assert.ok(guide.title.length > 0);
    assert.ok(validRegions.has(guide.region), `invalid region for ${guide.id}: ${guide.region}`);
    assert.equal(guide.readSeconds, 60);
    assert.ok(guide.summary.length > 20);
    assert.ok(guide.steps.length >= 3, `${guide.id} has steps`);
    assert.ok(guide.checklist.length >= 3, `${guide.id} has checklist`);
    assert.ok(guide.takeaway.length > 15);
  }
  const listed = listGuides();
  assert.equal(listed.length, 6);
  assert.deepEqual(listed, CODEX_GUIDES);
  const fetched = getGuide('slaying_trolls');
  assert.equal(fetched.id, 'slaying_trolls');
  assert.throws(() => getGuide('unknown_guide'), LinkError);
});

test('AI_HOSTS covers all 8 verified Dec 2026 hosts and excludes OpenAI/ChatGPT and xAI/Grok', () => {
  assert.equal(AI_HOSTS.length, 8);
  assert.deepEqual(
    AI_HOSTS.map((h) => h.id),
    EXPECTED_HOST_IDS,
  );
  const serialized = JSON.stringify(AI_HOSTS);
  assert.equal(BANNED_VENDORS_RE.test(serialized), false, 'AI_HOSTS must exclude OpenAI/ChatGPT and xAI/Grok');
});

test('buildHostRecipes emits official-doc-verified recipes for all 8 hosts', () => {
  const url = 'https://worker.example.dev/mcp';
  const recipes = buildHostRecipes(url);
  assert.equal(recipes.length, 8);
  const byId = new Map(recipes.map((r) => [r.id, r]));

  const devin = byId.get('devin')!;
  assert.equal(devin.remoteCli, `devin mcp add -s user linken ${url}`);
  assert.equal(devin.stdioCli, 'devin mcp add -s user linken -- npx -y linken');
  assert.equal(devin.configPath, '~/.config/devin/mcp_config.json');

  const claude = byId.get('claude')!;
  assert.match(claude.remoteStep, /Customize -> Connectors -> Add custom connector/);
  assert.equal(claude.stdioCli, '/plugin install linken --marketplace Colorado-Startups/linken');

  const antigravity = byId.get('antigravity')!;
  assert.equal(antigravity.remoteCli, `agy mcp add --type http linken ${url}`);
  assert.equal(antigravity.stdioCli, 'agy mcp add linken -- npx -y linken');
  assert.equal(antigravity.configPath, '~/.gemini/config/mcp_config.json');

  const zed = byId.get('zed')!;
  assert.equal(zed.configPath, '~/.config/zed/settings.json');
  const zedRemote = JSON.parse(zed.remoteConfig!) as { context_servers: { linken: { url: string; headers?: unknown } } };
  assert.equal(zedRemote.context_servers.linken.url, url);
  assert.equal(zedRemote.context_servers.linken.headers, undefined);
  const zedStdio = JSON.parse(zed.stdioConfig) as { context_servers: { linken: { command: string; args: string[] } } };
  assert.equal(zedStdio.context_servers.linken.command, 'npx');
  assert.deepEqual(zedStdio.context_servers.linken.args, ['-y', 'linken']);

  const opencode = byId.get('opencode')!;
  assert.equal(opencode.remoteCli, `opencode mcp add --global --url ${url} linken`);
  assert.equal(opencode.stdioCli, 'opencode mcp add --global linken -- npx -y linken');
  assert.equal(opencode.configPath, '~/.config/opencode/opencode.json');
  const openCodeStdio = JSON.parse(opencode.stdioConfig) as { mcp: { linken: { environment?: Record<string, string>; env?: unknown } } };
  assert.ok(openCodeStdio.mcp.linken.environment);
  assert.equal(openCodeStdio.mcp.linken.env, undefined);

  const goose = byId.get('goose')!;
  assert.equal(
    goose.deeplink,
    `goose://extension?url=${encodeURIComponent(url)}&type=streamable_http&id=linken&name=Linken`,
  );
  assert.equal(goose.configPath, '~/.config/goose/config.yaml');
  assert.match(goose.remoteConfig!, /uri:\s+https:\/\/worker\.example\.dev\/mcp/);
  assert.equal(/\burl:/i.test(goose.remoteConfig!), false);

  const ollama = byId.get('ollama')!;
  assert.equal(ollama.remoteCli, `ollmcp mcp add --transport http linken ${url}`);
  assert.equal(ollama.stdioCli, 'ollmcp mcp add linken -- npx -y linken');

  const copilot = byId.get('copilot')!;
  assert.match(copilot.remoteStep, /Teams Dev Portal/);
  assert.match(copilot.remoteStep, /\.zip/);
  assert.match(copilot.stdioStep, /npx -y linken/);
});

test('src/guides.ts and src/hosts.ts have zero static node:* imports, zero em dashes, and zero Nintendo marks', () => {
  for (const rel of ['../src/guides.ts', '../src/hosts.ts']) {
    const source = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.equal(/from 'node:/.test(source), false, `${rel} must not statically import node:*`);
    assert.equal(/import\('node:/.test(source), false, `${rel} must not dynamically import node:*`);
    assert.equal(source.includes('\u2014'), false, `${rel} must not contain em dashes`);
    assert.equal(source.includes(' \u2013 '), false, `${rel} must not contain spaced en dashes`);
    assert.equal(NINTENDO_RE.test(source), false, `${rel} must not contain Nintendo marks`);
  }
});

test('skills/linken-play/SKILL.md and .agents/skills/linken-play/SKILL.md are clean and byte-for-byte identical', () => {
  const skill = readFileSync(new URL('../skills/linken-play/SKILL.md', import.meta.url), 'utf8');
  const agentSkill = readFileSync(new URL('../.agents/skills/linken-play/SKILL.md', import.meta.url), 'utf8');
  assert.equal(skill, agentSkill);
  assert.match(skill, /^---\nname: linken-play\ndescription: .{41,}\n---/s);
  assert.equal(skill.includes('\u2014'), false, 'SKILL.md must not contain em dashes');
  assert.equal(NINTENDO_RE.test(skill), false, 'SKILL.md must not contain Nintendo marks');
  assert.equal(/templates\//.test(skill), false, 'SKILL.md must not reference nonexistent templates/ paths');
});
