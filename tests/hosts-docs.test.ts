// SPDX-License-Identifier: Apache-2.0
// Validates docs/setup-hosts.md JSON recipes, supported desktop/open-weight hosts, and zero Nintendo brand names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HOSTS_DOC = new URL('../docs/setup-hosts.md', import.meta.url);

test('docs/setup-hosts.md covers Antigravity, Claude, OpenCode, Zed, Ollama, Goose, Copilot with valid JSON', () => {
  const md = readFileSync(HOSTS_DOC, 'utf8');
  assert.equal(/\bzelda\b|ocarina of time|\bhyrule\b/i.test(md), false, 'public host docs must avoid Nintendo trademarks');
  assert.equal(/\bharvey\b/i.test(md), false, 'Linken host docs exclude legal-only Harvey');
  for (const host of ['Antigravity', 'Claude Desktop', 'OpenCode', 'Zed', 'Ollama Desktop', 'Goose', 'Microsoft Copilot']) {
    assert.ok(md.includes(host), `missing supported host: ${host}`);
  }
  const blocks = [...md.matchAll(/```json\n([\s\S]*?)```/g)];
  assert.ok(blocks.length >= 3, 'expected at least 3 JSON config blocks');
  for (const [, raw] of blocks) {
    const parsed = JSON.parse(raw) as { mcpServers?: { linken?: { command?: string } } };
    assert.ok(parsed.mcpServers?.linken?.command, 'every JSON example must configure mcpServers.linken');
    assert.doesNotMatch(raw, /AQ[A-Za-z0-9_-]{20,}/, 'docs must never embed tokens');
  }
});
