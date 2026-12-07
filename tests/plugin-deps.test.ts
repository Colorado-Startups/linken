// SPDX-License-Identifier: Apache-2.0
// The Claude Code plugin route. A plugin install has no node_modules, so plugin/deps.sh installs the production
// dependencies in ${CLAUDE_PLUGIN_DATA} (code.claude.com/docs/en/plugins-reference, read 2026-11-26) and
// plugin/deps.mjs finds them there. These tests use a fake package and never run npm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const hook = pathToFileURL(join(repo, 'plugin/deps.mjs')).href;
/** deps.sh and run.sh are POSIX shell scripts for the Claude Code plugin on macOS and Linux. */
const NO_SH = process.platform === 'win32' ? 'the plugin scripts need a POSIX shell' : false;

function dataWithFakePackage(): string {
  const data = mkdtempSync(join(tmpdir(), 'linken-deps-'));
  const pkg = join(data, 'node_modules', 'linken-fake-dep');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'linken-fake-dep', type: 'module', exports: './index.js' }));
  writeFileSync(join(pkg, 'index.js'), 'export const ok = "found";\n');
  return data;
}

/** A PATH whose npm always fails, then the system folders for cmp, cp and mkdir. */
function failingNpm(): string {
  const bin = mkdtempSync(join(tmpdir(), 'linken-npm-'));
  writeFileSync(join(bin, 'npm'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  return `${bin}:/usr/bin:/bin`;
}

const script = 'const m = await import("linken-fake-dep"); console.log(m.ok);';

test('a package missing next to the server is found in LINKEN_DEPS', () => {
  const data = dataWithFakePackage();
  const out = execFileSync(process.execPath, ['--import', hook, '--input-type=module', '-e', script], {
    cwd: repo, env: { ...process.env, LINKEN_DEPS: data }, encoding: 'utf8',
  });
  assert.equal(out.trim(), 'found');
});

test('without LINKEN_DEPS the hook changes nothing: the package stays not found', () => {
  const env = { ...process.env };
  delete env.LINKEN_DEPS;
  const run = spawnSync(process.execPath, ['--import', hook, '--input-type=module', '-e', script], { cwd: repo, env, encoding: 'utf8' });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /ERR_MODULE_NOT_FOUND/);
});

test('deps.sh does nothing when the data folder already holds this lockfile and node_modules', { skip: NO_SH }, () => {
  const data = dataWithFakePackage();
  copyFileSync(join(repo, 'package-lock.json'), join(data, '.linken-installed-lock'));
  const run = spawnSync('/bin/sh', [join(repo, 'plugin/deps.sh'), repo, data], { env: { PATH: failingNpm() }, encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.equal(run.stderr, '');
});

test('deps.sh warns, writes no marker and still exits 0 when npm fails, so the next session tries again', { skip: NO_SH }, () => {
  const data = dataWithFakePackage();
  const run = spawnSync('/bin/sh', [join(repo, 'plugin/deps.sh'), repo, data], { env: { PATH: failingNpm() }, encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.match(run.stderr, /could not install its dependencies/);
  assert.equal(existsSync(join(data, '.linken-installed-lock')), false);
});

test('the plugin starts the server through plugin/run.sh so first-session deps and macOS GUI PATH resolve cleanly', () => {
  const plugin = JSON.parse(readFileSync(join(repo, '.claude-plugin/plugin.json'), 'utf8'));
  const server = plugin.mcpServers.linken;
  assert.equal(server.command, '/bin/sh');
  assert.deepEqual(server.args, ['${CLAUDE_PLUGIN_ROOT}/plugin/run.sh', '${CLAUDE_PLUGIN_ROOT}', '${CLAUDE_PLUGIN_DATA}']);
  const hooks = JSON.parse(readFileSync(join(repo, 'hooks/hooks.json'), 'utf8'));
  assert.match(hooks.hooks.SessionStart[0].hooks[0].command, /plugin\/deps\.sh/);
});

test('run.sh runs deps.sh when node_modules is missing and execs Node with deps.mjs and LINKEN_DEPS', { skip: NO_SH }, () => {
  const data = mkdtempSync(join(tmpdir(), 'linken-run-'));
  const bin = mkdtempSync(join(tmpdir(), 'linken-fake-node-'));
  const fakeNode = join(bin, 'node');
  writeFileSync(fakeNode, '#!/bin/sh\necho "$LINKEN_DEPS|$*"\n', { mode: 0o755 });
  const run = spawnSync('/bin/sh', [join(repo, 'plugin/run.sh'), repo, data], {
    env: { PATH: failingNpm(), LINKEN_NODE: fakeNode },
    encoding: 'utf8',
  });
  assert.equal(run.status, 0);
  assert.match(run.stderr, /could not install its dependencies/);
  assert.equal(run.stdout.trim(), `${data}|--import ${repo}/plugin/deps.mjs ${repo}/src/server.ts`);
});

test('run.sh puts dirname(NODE) on PATH before deps.sh so npm beside Node is found under launchd', { skip: NO_SH }, () => {
  const data = mkdtempSync(join(tmpdir(), 'linken-run-npm-'));
  const bin = mkdtempSync(join(tmpdir(), 'linken-node-dir-'));
  const fakeNode = join(bin, 'node');
  const fakeNpm = join(bin, 'npm');
  writeFileSync(fakeNode, '#!/bin/sh\necho "exec:$*"\n', { mode: 0o755 });
  writeFileSync(fakeNpm, '#!/bin/sh\nmkdir -p "$PWD/node_modules"\necho "used-bin-npm" > "$PWD/.npm-marker"\n', { mode: 0o755 });
  const run = spawnSync('/bin/sh', [join(repo, 'plugin/run.sh'), repo, data], {
    env: { PATH: '/usr/bin:/bin', LINKEN_NODE: fakeNode },
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(join(data, '.npm-marker'), 'utf8').trim(), 'used-bin-npm');
  assert.equal(existsSync(join(data, '.linken-installed-lock')), true);
});
