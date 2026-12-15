// SPDX-License-Identifier: Apache-2.0
// Validates Agent Plugins 1.0.0 manifests (plugin.json + mcp.json + .cursor-plugin), universal bundle build, and .mcpb zip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, closeSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNpm } from '../tools/build-npm.ts';
import { buildPluginBundle } from '../tools/build-plugin-bundle.ts';
import { readZip, unpackZip } from '../src/zip.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));

test('root Agent Plugins 1.0.0 and Cursor manifests declare Linken MCP server and skills cleanly (#224)', () => {
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  const plugin = JSON.parse(readFileSync(join(REPO, 'plugin.json'), 'utf8'));
  const mcp = JSON.parse(readFileSync(join(REPO, 'mcp.json'), 'utf8'));
  const cursor = JSON.parse(readFileSync(join(REPO, '.cursor-plugin/plugin.json'), 'utf8'));

  assert.equal(existsSync(join(REPO, 'AGENTS.md')), false, 'repo root must omit AGENTS.md so plugin hosts do not load contributor rules into every session (#224)');
  assert.match(readFileSync(join(REPO, 'CLAUDE.md'), 'utf8'), /^@CONTRIBUTING\.md/);
  assert.equal(pkg.name, '@colorado-startups/linken');
  assert.equal(pkg.mcpName, 'io.github.Colorado-Startups/linken');
  assert.equal(pkg.private, undefined, 'package.json must be publishable to npm');
  assert.equal(pkg.publishConfig?.access, 'public');
  assert.equal(pkg.version, '1.5.2');
  assert.equal(pkg.engines.node, '>=26');
  assert.equal(pkg.bin.linken, './dist/cli.js');
  assert.equal(plugin.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.equal(plugin.name, 'linken');
  assert.equal(plugin.version, pkg.version);
  assert.equal(mcp.$schema, 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json');
  assert.equal(mcp.mcpServers.linken.type, 'stdio');
  assert.equal(mcp.mcpServers.linken.command, './plugin/run.sh');
  assert.deepEqual(mcp.mcpServers.linken.args, ['${PLUGIN_ROOT}', '${PLUGIN_DATA}']);
  assert.equal(cursor.version, pkg.version);
  assert.equal(cursor.skills, './skills/');
  assert.deepEqual(cursor.mcpServers.linken.args, ['${CURSOR_PLUGIN_ROOT}/plugin/run.sh', '${CURSOR_PLUGIN_ROOT}']);
  assert.doesNotMatch(JSON.stringify(mcp), /AQ[A-Za-z0-9_-]{20,}/);
});

test('buildPluginBundle produces self-contained cross-host folder and valid .mcpb zip without AGENTS.md or CLAUDE.md', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'linken-bundle-'));
  const unpackDir = mkdtempSync(join(tmpdir(), 'linken-mcpb-'));
  try {
    const res = buildPluginBundle({ rootDir: REPO, outDir });
    assert.equal(existsSync(join(res.pluginDir, 'plugin.json')), true);
    assert.equal(existsSync(join(res.pluginDir, 'mcp.json')), true);
    assert.equal(existsSync(join(res.pluginDir, 'server.json')), true);
    assert.equal(existsSync(join(res.pluginDir, 'SKILL.md')), true);
    assert.equal(existsSync(join(res.pluginDir, '.claude-plugin/plugin.json')), true);
    assert.equal(existsSync(join(res.pluginDir, '.cursor-plugin/plugin.json')), true);
    assert.equal(existsSync(join(res.pluginDir, 'src/server.ts')), true);
    assert.equal(existsSync(join(res.pluginDir, 'rules/rater.default.json')), true);
    assert.equal(existsSync(join(res.pluginDir, 'NOTICE')), true);
    assert.equal(existsSync(join(res.pluginDir, 'skills/linken-play/SKILL.md')), true);
    assert.equal(existsSync(join(res.pluginDir, 'AGENTS.md')), false, 'contributor AGENTS.md must stay excluded');
    assert.equal(existsSync(join(res.pluginDir, 'CLAUDE.md')), false, 'contributor CLAUDE.md must stay excluded');
    if (process.platform !== 'win32') {
      assert.ok((statSync(join(res.pluginDir, 'plugin/run.sh')).mode & 0o111) !== 0);
    }

    const zip = readZip(res.mcpbPath);
    const names = new Set(zip.entries.map((e) => e.name));
    assert.equal(names.has('manifest.json'), true);
    assert.equal(names.has('icon.png'), true);
    assert.equal(names.has('rules/rater.default.json'), true);
    assert.equal(names.has('NOTICE'), true);
    assert.equal(names.has('AGENTS.md'), false);
    assert.equal(names.has('CLAUDE.md'), false);

    // Verify Unix executable attributes in central directory for launchers vs regular files.
    const rawZip = readFileSync(res.mcpbPath);
    const eocdOff = rawZip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    assert.ok(eocdOff >= 0);
    const entryCount = rawZip.readUInt16LE(eocdOff + 10);
    let cdPos = rawZip.readUInt32LE(eocdOff + 16);
    const modes = new Map<string, number>();
    for (let i = 0; i < entryCount; i += 1) {
      assert.equal(rawZip.readUInt32LE(cdPos), 0x02014b50);
      const nameLen = rawZip.readUInt16LE(cdPos + 28);
      const extraLen = rawZip.readUInt16LE(cdPos + 30);
      const commentLen = rawZip.readUInt16LE(cdPos + 32);
      const extAttr = rawZip.readUInt32LE(cdPos + 38);
      const name = rawZip.subarray(cdPos + 46, cdPos + 46 + nameLen).toString('utf8');
      modes.set(name, (extAttr >>> 16) & 0o777);
      cdPos += 46 + nameLen + extraLen + commentLen;
    }
    assert.equal(modes.get('plugin/run.sh'), 0o755);
    assert.equal(modes.get('manifest.json'), 0o644);

    unpackZip(zip, unpackDir);
    const mcpbManifest = JSON.parse(readFileSync(join(unpackDir, 'manifest.json'), 'utf8'));
    assert.equal(mcpbManifest.manifest_version, '0.3');
    assert.equal(mcpbManifest.name, 'linken');
    assert.equal(mcpbManifest.icon, 'icon.png');
    assert.equal(mcpbManifest.skills, undefined, 'MCPB v0.3 rejects top-level skills');
    assert.equal(mcpbManifest.server.type, 'node');
    assert.equal(mcpbManifest.server.mcp_config.env.LINKEN_MCP_SKILLS, undefined, 'MCPB delivers skills over MCP');
    assert.equal(existsSync(join(unpackDir, 'skills/linken-post/SKILL.md')), true);
    assert.equal(existsSync(join(unpackDir, 'rules/rater.default.json')), true);
    assert.equal(existsSync(join(unpackDir, 'NOTICE')), true);
    assert.equal(existsSync(join(unpackDir, 'icon.png')), true);
    assert.equal(existsSync(join(unpackDir, 'AGENTS.md')), false);

    execFileSync(
      process.execPath,
      ['-e', "import('./src/rater.ts').then((m) => { if (!Object.keys(m).length) process.exit(2); });"],
      { cwd: unpackDir, stdio: 'pipe' },
    );
  } finally {
    rmSync(outDir, { recursive: true, force: true });
    rmSync(unpackDir, { recursive: true, force: true });
  }
});

test('plugin/run.sh falls back cleanly when hosts leave PLUGIN_ROOT or PLUGIN_DATA unexpanded', { skip: process.platform === 'win32' }, () => {
  const fakeRoot = mkdtempSync(join(tmpdir(), 'linken-runsh-'));
  const fakeHome = mkdtempSync(join(tmpdir(), 'linken-home-'));
  const cacheDir = join(fakeHome, '.cache/linken-plugin');
  try {
    mkdirSync(join(fakeRoot, 'plugin'), { recursive: true });
    mkdirSync(join(fakeRoot, 'src'), { recursive: true });
    mkdirSync(join(cacheDir, 'node_modules'), { recursive: true });
    copyFileSync(join(REPO, 'plugin/run.sh'), join(fakeRoot, 'plugin/run.sh'));
    chmodSync(join(fakeRoot, 'plugin/run.sh'), 0o755);
    writeFileSync(join(fakeRoot, 'package-lock.json'), '{"lock":1}\n');
    writeFileSync(join(cacheDir, '.linken-installed-lock'), '{"lock":1}\n');
    writeFileSync(join(fakeRoot, 'plugin/deps.mjs'), '');
    writeFileSync(join(fakeRoot, 'src/server.ts'), 'console.log(JSON.stringify({ deps: process.env.LINKEN_DEPS ?? "", arg: process.argv[1] ?? "" }));');
    const out = execFileSync('/bin/sh', [join(fakeRoot, 'plugin/run.sh'), '${PLUGIN_ROOT}', '${PLUGIN_DATA}'], {
      env: { ...process.env, HOME: fakeHome, LINKEN_NODE: process.execPath },
      encoding: 'utf8',
    });
    const parsed = JSON.parse(out.trim());
    assert.equal(parsed.deps, cacheDir);
    assert.equal(parsed.arg.startsWith(fakeRoot), true);
  } finally {
    rmSync(fakeRoot, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('Official MCP Registry server.json and root SKILL.md match package.json and cover 13+ platforms', () => {
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as {
    name: string;
    mcpName: string;
    version: string;
  };
  const srv = JSON.parse(readFileSync(join(REPO, 'server.json'), 'utf8')) as {
    $schema: string;
    name: string;
    version: string;
    packages: Array<{ registryType: string; identifier: string; version: string; transport: { type: string } }>;
    remotes?: unknown;
  };

  assert.equal(srv.$schema, 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json');
  assert.equal(srv.name, pkg.mcpName);
  assert.equal(srv.version, pkg.version);
  assert.equal(srv.packages[0]?.registryType, 'npm');
  assert.equal(srv.packages[0]?.identifier, pkg.name);
  assert.equal(srv.packages[0]?.version, pkg.version);
  assert.equal(srv.packages[0]?.transport?.type, 'stdio');
  assert.equal(srv.remotes, undefined);

  const rootSkill = readFileSync(join(REPO, 'SKILL.md'), 'utf8');
  assert.match(rootSkill, /^---\nname: linken\ndescription: .{41,}\n---/s);
  assert.equal(rootSkill.includes('\u2014'), false, 'root SKILL.md must not contain em dashes');
  assert.equal(rootSkill.includes(' \u2013 '), false, 'root SKILL.md must not contain spaced en dashes');
  for (const host of ['Claude Desktop', 'OpenAI', 'xAI', 'Antigravity', 'Copilot', 'Devin', 'Cursor', 'Windsurf', 'Zed', 'OpenCode', 'Goose', 'Ollama', 'LM Studio']) {
    assert.ok(rootSkill.includes(host), `root SKILL.md missing ${host}`);
  }
});

test('tools/build-npm.ts output runs cleanly inside a simulated node_modules directory', async () => {
  const simRoot = mkdtempSync(join(tmpdir(), 'linken-npm-sim-'));
  const nm = join(simRoot, 'node_modules');
  const pkgDir = join(nm, '@colorado-startups', 'linken');
  try {
    mkdirSync(pkgDir, { recursive: true });
    symlinkSync(join(REPO, 'node_modules', '@modelcontextprotocol'), join(nm, '@modelcontextprotocol'), 'junction');
    symlinkSync(join(REPO, 'node_modules', 'zod'), join(nm, 'zod'), 'junction');
    symlinkSync(join(REPO, 'node_modules', '@colorado-startups', 'character-kit'), join(nm, '@colorado-startups', 'character-kit'), 'junction');
    copyFileSync(join(REPO, 'package.json'), join(pkgDir, 'package.json'));
    for (const dir of ['skills', 'templates', 'rules']) cpSync(join(REPO, dir), join(pkgDir, dir), { recursive: true });
    const built = buildNpm(join(REPO, 'src'), join(pkgDir, 'dist'));
    assert.ok(built.jsFiles >= 30 && existsSync(join(pkgDir, 'dist/cli.js')) && existsSync(join(pkgDir, 'dist/server.js')));
    assert.equal(readFileSync(join(pkgDir, 'dist/server.js'), 'utf8').includes(".ts'"), false);
    const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as { version: string };
    assert.equal(execFileSync(process.execPath, [join(pkgDir, 'dist/cli.js'), '--version'], { encoding: 'utf8' }).trim(), pkg.version);

    const child = spawn(process.execPath, [join(pkgDir, 'dist/server.js')], { env: { HOME: simRoot, LINKEN_HOME: join(simRoot, 'home'), PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'pipe'] });
    const responses: Record<string, unknown>[] = [];
    let buf = '';
    const done = new Promise<number | null>((resolve) => child.on('close', resolve));
    const gotTwo = new Promise<void>((resolve) => child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (buf + chunk).split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) responses.push(JSON.parse(line));
      if (responses.length >= 2) resolve();
    }));
    for (const msg of [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'npm-sim', version: '0.0.0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    ]) child.stdin.write(`${JSON.stringify(msg)}\n`);
    await gotTwo;
    child.stdin.end();
    assert.equal(await done, 0);
    assert.equal((responses[1] as { result: { tools: unknown[] } }).result.tools.length, 38);
  } finally {
    rmSync(simRoot, { recursive: true, force: true });
  }
});
