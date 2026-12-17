// SPDX-License-Identifier: Apache-2.0
// Validates docs/setup-hosts.md JSON/YAML/TOML recipes, all 13+ supported hosts, registry metadata, and zero em dashes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HOSTS_DOC = new URL('../docs/setup-hosts.md', import.meta.url);

test('docs/setup-hosts.md covers all 13+ documented hosts with valid JSON and YAML blocks', () => {
  const md = readFileSync(HOSTS_DOC, 'utf8');
  assert.equal(/\bharvey\b/i.test(md), false, 'Linken host docs exclude legal-only Harvey');
  assert.equal(md.includes('\u2014'), false, 'docs/setup-hosts.md must avoid em dashes');
  assert.equal(md.includes(' \u2013 '), false, 'docs/setup-hosts.md must avoid spaced en dashes');
  for (const host of [
    'Claude Desktop',
    'OpenAI',
    'ChatGPT',
    'Codex',
    'xAI',
    'Grok Build',
    'Antigravity',
    'Microsoft 365 Copilot',
    'GitHub Copilot',
    'Devin',
    'Cursor',
    'Windsurf',
    'Zed',
    'OpenCode',
    'Goose',
    'Ollama',
    'Open WebUI',
    'LM Studio',
    'AnythingLLM',
    '@colorado-startups/linken',
    'server.json',
    'io.github.Colorado-Startups/linken',
  ]) {
    assert.ok(md.includes(host), `missing supported host or registry item: ${host}`);
  }
  const blocks = [...md.matchAll(/```json\n([\s\S]*?)```/g)];
  assert.ok(blocks.length >= 5, 'expected at least 5 JSON config blocks');
  for (const [, raw] of blocks) {
    const parsed = JSON.parse(raw) as {
      mcpServers?: { linken?: { command?: string; url?: string; serverUrl?: string } };
      context_servers?: { linken?: { command?: string; url?: string; headers?: unknown } };
      mcp?: { linken?: { command?: string | string[]; url?: string; environment?: unknown; env?: unknown } };
    };
    const standard = parsed.mcpServers?.linken;
    const zed = parsed.context_servers?.linken;
    const opencode = parsed.mcp?.linken;
    assert.ok(
      Boolean(standard?.command || standard?.url || standard?.serverUrl || zed?.command || zed?.url || opencode?.command || opencode?.url),
      'every JSON example must configure mcpServers.linken, context_servers.linken, or mcp.linken',
    );
    if (zed?.url) {
      assert.equal(zed.headers, undefined, 'Zed remote OAuth example must omit headers');
    }
    if (opencode) {
      assert.equal(opencode.env, undefined, 'OpenCode config must use environment, not env');
    }
    assert.doesNotMatch(raw, /AQ[A-Za-z0-9_-]{20,}/, 'docs must never embed tokens');
  }
  assert.match(md, /```yaml[\s\S]*?uri:\s+https:\/\//, 'Goose YAML recipe must use uri:');
  assert.match(md, /```toml[\s\S]*?\[mcp_servers\.linken\]/, 'Codex TOML recipe must configure [mcp_servers.linken]');
});

test('tracked host wording does not keep the stale 8-host count', () => {
  const specJobs = readFileSync(new URL('../docs/spec-jobs.md', import.meta.url), 'utf8');
  const gameJs = readFileSync(new URL('../ui/game.js', import.meta.url), 'utf8');
  assert.match(specJobs, /documented 13\+ host recipes/);
  for (const [name, text] of Object.entries({ 'docs/spec-jobs.md': specJobs, 'ui/game.js': gameJs })) {
    assert.doesNotMatch(text, /\b8[- ]host\b/i, `${name} must not keep stale 8-host wording`);
  }
});

test('OpenCode stdioConfig omits LINKEN_DRY_RUN override (#244)', async () => {
  const { buildHostRecipes } = await import('../src/hosts.ts');
  const opencode = buildHostRecipes().find((h) => h.id === 'opencode');
  assert.ok(opencode?.stdioConfig, 'expected OpenCode stdioConfig');
  const parsed = JSON.parse(opencode.stdioConfig) as { mcp?: { linken?: { environment?: Record<string, string> } } };
  assert.equal(parsed.mcp?.linken?.environment?.LINKEN_DRY_RUN, undefined);
});
