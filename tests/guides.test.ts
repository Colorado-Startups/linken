// SPDX-License-Identifier: Apache-2.0
// Validates src/guides.ts (CODEX_GUIDES, listGuides, getGuide), src/hosts.ts (AI_HOSTS, EXCLUDED_AI_PLATFORMS, buildHostRecipes),
// Worker-safe zero static/dynamic node:* imports and linken-play skill parity.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LinkError } from '../src/errors.ts';
import { REGIONS } from '../src/game.ts';
import { CODEX_GUIDES, getGuide, listGuides } from '../src/guides.ts';
import { AI_HOSTS, EXCLUDED_AI_PLATFORMS, buildHostRecipes } from '../src/hosts.ts';

const EXPECTED_GUIDE_IDS = [
  'lightbringers_code',
  'hooks_and_saves',
  'slaying_trolls',
  'warm_allies',
  'safe_pace_terms',
  'pairing_ai_companion',
];

const EXPECTED_HOST_IDS = [
  'claude',
  'openai',
  'xai',
  'antigravity',
  'copilot',
  'devin',
  'cursor',
  'windsurf',
  'zed',
  'opencode',
  'goose',
  'ollama',
  'lmstudio',
  'hermes',
  'openclaw',
  'jan',
  'anythingllm',
];

const EXCLUDED_CHINA_RE = /\b(deepseek|qwen|kimi|moonshot|zhipu|glm|minimax|baidu|alibaba|tencent|bytedance)\b/i;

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

test('AI_HOSTS covers documented platforms and enforces the excluded host registry', () => {
  assert.ok(AI_HOSTS.length > 0, 'expected documented AI hosts');
  assert.deepEqual(
    [...AI_HOSTS.map((h) => h.id)].sort(),
    [...EXPECTED_HOST_IDS].sort(),
  );
  const serialized = JSON.stringify(AI_HOSTS);
  assert.equal(EXCLUDED_CHINA_RE.test(serialized), false, 'AI_HOSTS must exclude blocked providers from the registry');
  const excludedText = EXCLUDED_AI_PLATFORMS.join(' ');
  for (const vendor of ['DeepSeek', 'Qwen', 'Kimi', 'Moonshot', 'Zhipu', 'GLM', 'MiniMax', 'Baidu', 'Alibaba', 'Tencent', 'ByteDance']) {
    assert.ok(excludedText.includes(vendor), `EXCLUDED_AI_PLATFORMS must document ${vendor}`);
  }
});

test('buildHostRecipes emits recipes derived from official host docs', () => {
  const url = 'https://worker.example.dev/mcp';
  const recipes = buildHostRecipes(url);
  assert.equal(recipes.length, AI_HOSTS.length);
  assert.equal(EXCLUDED_CHINA_RE.test(JSON.stringify(recipes)), false);
  const byId = new Map(recipes.map((r) => [r.id, r]));

  const claude = byId.get('claude')!;
  assert.match(claude.remoteStep, /Customize -> Connectors -> Add custom connector/);
  assert.equal(claude.stdioCli, '/plugin install linken --marketplace Colorado-Startups/linken');
  assert.match(claude.stdioConfig, /@colorado-startups\/linken/);

  const openai = byId.get('openai')!;
  assert.equal(openai.configPath, '~/.codex/config.toml');
  assert.equal(openai.remoteCli, `codex mcp add linken --url ${url}`);
  assert.equal(openai.stdioCli, 'codex mcp add linken -- npx -y @colorado-startups/linken');
  assert.match(openai.stdioConfig, /\[mcp_servers\.linken\]/);

  const xai = byId.get('xai')!;
  assert.equal(xai.configPath, '~/.grok/mcp.json');
  assert.equal(xai.stdioCli, 'grok mcp add linken -- npx -y @colorado-startups/linken');
  assert.match(xai.stdioStep, /~\/\.grok\/mcp\.json/);
  assert.doesNotMatch(xai.stdioStep, /config\.toml/);

  const antigravity = byId.get('antigravity')!;
  assert.equal(antigravity.remoteCli, `agy mcp add --type http linken ${url}`);
  assert.equal(antigravity.stdioCli, 'agy mcp add linken -- npx -y @colorado-startups/linken');
  assert.equal(antigravity.configPath, '~/.gemini/config/mcp_config.json');

  const copilot = byId.get('copilot')!;
  assert.match(copilot.remoteStep, /Teams Dev Portal/);
  assert.match(copilot.remoteStep, /\.zip/);
  assert.match(copilot.stdioStep, /npx -y @colorado-startups\/linken/);

  const devin = byId.get('devin')!;
  assert.equal(devin.remoteCli, `devin mcp add -s user linken ${url}`);
  assert.equal(devin.stdioCli, 'devin mcp add -s user linken -- npx -y @colorado-startups/linken');
  assert.equal(devin.configPath, '~/.config/devin/mcp_config.json');

  const cursor = byId.get('cursor')!;
  assert.equal(cursor.configPath, '~/.cursor/mcp.json');
  assert.match(cursor.stdioStep, /\.cursor-plugin\/plugin\.json/);

  const windsurf = byId.get('windsurf')!;
  assert.equal(windsurf.configPath, '~/.codeium/windsurf/mcp_config.json');
  const windsurfRemote = JSON.parse(windsurf.remoteConfig!) as { mcpServers: { linken: { serverUrl: string } } };
  assert.equal(windsurfRemote.mcpServers.linken.serverUrl, url);

  const zed = byId.get('zed')!;
  assert.equal(zed.configPath, '~/.config/zed/settings.json');
  const zedRemote = JSON.parse(zed.remoteConfig!) as { context_servers: { linken: { url: string; headers?: unknown } } };
  assert.equal(zedRemote.context_servers.linken.url, url);
  assert.equal(zedRemote.context_servers.linken.headers, undefined);
  const zedStdio = JSON.parse(zed.stdioConfig) as { context_servers: { linken: { command: string; args: string[] } } };
  assert.equal(zedStdio.context_servers.linken.command, 'npx');
  assert.deepEqual(zedStdio.context_servers.linken.args, ['-y', '@colorado-startups/linken']);

  const opencode = byId.get('opencode')!;
  assert.equal(opencode.remoteCli, `opencode mcp add --global --url ${url} linken`);
  assert.equal(opencode.stdioCli, 'opencode mcp add --global linken -- npx -y @colorado-startups/linken');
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
  assert.match(goose.stdioConfig, /- "@colorado-startups\/linken"/);

  const ollama = byId.get('ollama')!;
  assert.equal(ollama.remoteCli, `ollmcp mcp add --transport http linken ${url}`);
  assert.equal(ollama.stdioCli, 'ollmcp mcp add linken -- npx -y @colorado-startups/linken');
  assert.match(ollama.remoteStep, /Open WebUI/);

  const lmstudio = byId.get('lmstudio')!;
  assert.equal(lmstudio.configPath, '~/.lmstudio/mcp.json');
  assert.match(lmstudio.stdioStep, /~\/\.lmstudio\/mcp\.json/);

  const hermes = byId.get('hermes')!;
  assert.equal(hermes.configPath, '~/.hermes/config.yaml');
  assert.match(hermes.remoteConfig!, /mcp_servers:[\s\S]*url:\s+https:\/\/worker\.example\.dev\/mcp/);

  const openclaw = byId.get('openclaw')!;
  assert.equal(openclaw.configPath, '~/.openclaw/openclaw.json');
  const openclawRemote = JSON.parse(openclaw.remoteConfig!) as { mcp: { servers: { linken: { url: string; transport: string } } } };
  assert.equal(openclawRemote.mcp.servers.linken.url, url);
  assert.equal(openclawRemote.mcp.servers.linken.transport, 'streamable-http');

  const jan = byId.get('jan')!;
  assert.equal(jan.configPath, '~/jan/settings/mcp_config.json');

  const anythingllm = byId.get('anythingllm')!;
  assert.equal(anythingllm.configPath, '~/.config/anythingllm-desktop/storage/plugins/anythingllm_mcp_servers.json');
  assert.match(anythingllm.stdioStep, /anythingllm_mcp_servers\.json/);
});

test('src/guides.ts and src/hosts.ts have zero static/dynamic node:* imports', () => {
  for (const rel of ['../src/guides.ts', '../src/hosts.ts']) {
    const source = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.equal(/from 'node:/.test(source), false, `${rel} must not statically import node:*`);
    assert.equal(/import\('node:/.test(source), false, `${rel} must not dynamically import node:*`);
  }
});

test('skills/linken-play/SKILL.md and .agents/skills/linken-play/SKILL.md are clean and byte-for-byte identical', () => {
  const skill = readFileSync(new URL('../skills/linken-play/SKILL.md', import.meta.url), 'utf8');
  const agentSkill = readFileSync(new URL('../.agents/skills/linken-play/SKILL.md', import.meta.url), 'utf8');
  assert.equal(skill, agentSkill);
  assert.match(skill, /^---\nname: linken-play\ndescription: .{41,}\n---/s);
  assert.equal(/templates\//.test(skill), false, 'SKILL.md must not reference nonexistent templates/ paths');
});

test('buildHostRecipes escapes quotes and newlines cleanly in custom mcpUrl', () => {
  const nastyUrl = 'https://evil.example/mcp"\ninjected: "1';
  const recipes = new Map(buildHostRecipes(nastyUrl).map((r) => [r.id, r]));
  const openai = recipes.get('openai')!;
  const goose = recipes.get('goose')!;
  const hermes = recipes.get('hermes')!;
  assert.equal(openai.remoteConfig, `[mcp_servers.linken]\nurl = ${JSON.stringify(nastyUrl)}`);
  assert.equal(openai.remoteCli!.includes('\n'), false);
  assert.equal(goose.remoteConfig!.split('\n')[4], `    uri: ${JSON.stringify(nastyUrl)}`);
  assert.equal(goose.remoteConfig!.split('\n').length, 6);
  assert.equal(hermes.remoteConfig!.split('\n')[2], `    url: ${JSON.stringify(nastyUrl)}`);
  assert.equal(hermes.remoteConfig!.split('\n').length, 4);

  const dollarUrl = 'https://evil.example/mcp$&injected$$test';
  const dollarRecipes = new Map(buildHostRecipes(dollarUrl).map((r) => [r.id, r]));
  assert.equal(dollarRecipes.get('hermes')!.remoteConfig!.split('\n')[2], `    url: ${JSON.stringify(dollarUrl)}`);
  assert.equal(dollarRecipes.get('goose')!.remoteConfig!.split('\n')[4], `    uri: ${JSON.stringify(dollarUrl)}`);
  const openclawDollar = JSON.parse(dollarRecipes.get('openclaw')!.remoteConfig!) as { mcp: { servers: { linken: { url: string } } } };
  assert.equal(openclawDollar.mcp.servers.linken.url, dollarUrl);
  assert.equal(dollarRecipes.get('claude')!.remoteCli, `claude mcp add --transport http linken ${dollarUrl}`);
});
