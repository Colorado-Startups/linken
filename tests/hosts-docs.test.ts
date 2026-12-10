// SPDX-License-Identifier: Apache-2.0
// Validates docs/setup-hosts.md JSON/YAML recipes, all 8 supported hosts, and zero Nintendo brand names or tokens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HOSTS_DOC = new URL('../docs/setup-hosts.md', import.meta.url);

test('docs/setup-hosts.md covers all 8 verified hosts with valid JSON and YAML blocks', () => {
  const md = readFileSync(HOSTS_DOC, 'utf8');
  assert.equal(/\bzelda\b|ocarina of time|\bhyrule\b/i.test(md), false, 'public host docs must avoid Nintendo trademarks');
  assert.equal(/\bharvey\b/i.test(md), false, 'Linken host docs exclude legal-only Harvey');
  assert.equal(md.includes('\u2014'), false, 'docs/setup-hosts.md must avoid em dashes');
  for (const host of [
    'Devin',
    'Claude Desktop',
    'Antigravity',
    'Zed',
    'OpenCode',
    'Goose',
    'Ollama Desktop',
    'Ollama',
    'Microsoft 365 Copilot',
    'Microsoft Copilot',
  ]) {
    assert.ok(md.includes(host), `missing supported host: ${host}`);
  }
  const blocks = [...md.matchAll(/```json\n([\s\S]*?)```/g)];
  assert.ok(blocks.length >= 4, 'expected at least 4 JSON config blocks');
  for (const [, raw] of blocks) {
    const parsed = JSON.parse(raw) as {
      mcpServers?: { linken?: { command?: string; url?: string } };
      context_servers?: { linken?: { command?: string; url?: string; headers?: unknown } };
      mcp?: { linken?: { command?: string | string[]; url?: string; environment?: unknown; env?: unknown } };
    };
    const standard = parsed.mcpServers?.linken;
    const zed = parsed.context_servers?.linken;
    const opencode = parsed.mcp?.linken;
    assert.ok(
      Boolean(standard?.command || standard?.url || zed?.command || zed?.url || opencode?.command || opencode?.url),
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
});

test('OpenCode stdioConfig omits LINKEN_DRY_RUN override (#244)', async () => {
  const { buildHostRecipes } = await import('../src/hosts.ts');
  const opencode = buildHostRecipes().find((h) => h.id === 'opencode');
  assert.ok(opencode?.stdioConfig, 'expected OpenCode stdioConfig');
  const parsed = JSON.parse(opencode.stdioConfig) as { mcp?: { linken?: { environment?: Record<string, string> } } };
  assert.equal(parsed.mcp?.linken?.environment?.LINKEN_DRY_RUN, undefined);
});
