// SPDX-License-Identifier: Apache-2.0
// Validates Agent Plugins 1.0.0 manifests (plugin.json + mcp.json + .cursor-plugin), universal bundle build, and .mcpb zip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPluginBundle } from '../tools/build-plugin-bundle.mjs';
import { readZip, unpackZip } from '../src/zip.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));

test('root Agent Plugins 1.0.0 and Cursor manifests declare Linken MCP server and skills cleanly (#224)', () => {
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  const plugin = JSON.parse(readFileSync(join(REPO, 'plugin.json'), 'utf8'));
  const mcp = JSON.parse(readFileSync(join(REPO, 'mcp.json'), 'utf8'));
  const cursor = JSON.parse(readFileSync(join(REPO, '.cursor-plugin/plugin.json'), 'utf8'));

  assert.equal(plugin.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.equal(plugin.name, 'linken');
  assert.equal(plugin.version, pkg.version);
  assert.equal(mcp.$schema, 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json');
  assert.equal(mcp.mcpServers.linken.type, 'stdio');
  assert.equal(mcp.mcpServers.linken.command, '/bin/sh');
  assert.deepEqual(mcp.mcpServers.linken.args, ['${PLUGIN_ROOT}/plugin/run.sh', '${PLUGIN_ROOT}', '${PLUGIN_DATA}']);
  assert.equal(cursor.skills, './skills/');
  assert.doesNotMatch(JSON.stringify(mcp), /AQ[A-Za-z0-9_-]{20,}/);
});

test('buildPluginBundle produces self-contained cross-host folder and valid .mcpb zip without AGENTS.md or CLAUDE.md', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'linken-bundle-'));
  const unpackDir = mkdtempSync(join(tmpdir(), 'linken-mcpb-'));
  try {
    const res = buildPluginBundle({ rootDir: REPO, outDir });
    assert.equal(existsSync(join(res.pluginDir, 'plugin.json')), true);
    assert.equal(existsSync(join(res.pluginDir, 'mcp.json')), true);
    assert.equal(existsSync(join(res.pluginDir, '.claude-plugin/plugin.json')), true);
    assert.equal(existsSync(join(res.pluginDir, '.cursor-plugin/plugin.json')), true);
    assert.equal(existsSync(join(res.pluginDir, 'src/server.ts')), true);
    assert.equal(existsSync(join(res.pluginDir, 'skills/linken-play/SKILL.md')), true);
    assert.equal(existsSync(join(res.pluginDir, 'AGENTS.md')), false, 'contributor AGENTS.md must stay excluded');
    assert.equal(existsSync(join(res.pluginDir, 'CLAUDE.md')), false, 'contributor CLAUDE.md must stay excluded');

    const zip = readZip(res.mcpbPath);
    const names = new Set(zip.entries.map((e) => e.name));
    assert.equal(names.has('manifest.json'), true);
    assert.equal(names.has('icon.png'), true);
    assert.equal(names.has('AGENTS.md'), false);
    assert.equal(names.has('CLAUDE.md'), false);

    unpackZip(zip, unpackDir);
    const mcpbManifest = JSON.parse(readFileSync(join(unpackDir, 'manifest.json'), 'utf8'));
    assert.equal(mcpbManifest.manifest_version, '0.3');
    assert.equal(mcpbManifest.name, 'linken');
    assert.equal(mcpbManifest.icon, 'icon.png');
    assert.equal(mcpbManifest.server.type, 'node');
    assert.equal(existsSync(join(unpackDir, 'skills/linken-post/SKILL.md')), true);
    assert.equal(existsSync(join(unpackDir, 'icon.png')), true);
    assert.equal(existsSync(join(unpackDir, 'AGENTS.md')), false);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
    rmSync(unpackDir, { recursive: true, force: true });
  }
});
