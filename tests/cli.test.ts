// SPDX-License-Identifier: Apache-2.0
// Host-agnostic CLI (--version, --help, unknown commands) and .agents/skills/ parity with skills/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPackageVersion, runCli } from '../src/cli.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('CLI supports --version and --help and rejects unknown subcommands', async () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string; bin: Record<string, string> };
  assert.equal(pkg.bin.linken, './dist/cli.js');
  assert.equal(readPackageVersion(), pkg.version);

  const out: string[] = [];
  const err: string[] = [];
  assert.equal(await runCli(['--version'], { out: (s) => out.push(s), err: (s) => err.push(s) }), 0);
  assert.equal(out[0], pkg.version);

  assert.equal(await runCli(['--help'], { out: (s) => out.push(s), err: (s) => err.push(s) }), 0);
  assert.match(out[1], /host-agnostic/i);

  assert.equal(await runCli(['wat'], { out: (s) => out.push(s), err: (s) => err.push(s) }), 1);
  assert.match(err[0], /Unknown command/);

  // macOS and Linux run the file by its shebang; Windows has none, so npm's shim runs it with Node, as here.
  const cli = join(ROOT, 'src/cli.ts');
  const [cmd, args] = process.platform === 'win32' ? [process.execPath, [cli, '--version']] : [cli, ['--version']];
  const spawned = execFileSync(cmd, args, { encoding: 'utf8' }).trim();
  assert.equal(spawned, pkg.version);
});

test('.agents/skills/ stays in byte-for-byte parity with skills/', () => {
  const skillDirs = readdirSync(join(ROOT, 'skills')).filter((n) => n.startsWith('linken-')).sort();
  const agentDirs = readdirSync(join(ROOT, '.agents/skills')).filter((n) => n.startsWith('linken-')).sort();
  assert.ok(skillDirs.length >= 8, `expected at least 8 core skills, got ${skillDirs.length}`);
  for (const core of ['linken-cleanup', 'linken-company', 'linken-groups', 'linken-grow', 'linken-inbox', 'linken-play', 'linken-post', 'linken-replies']) {
    assert.equal(skillDirs.includes(core), true, `missing core skill: ${core}`);
  }
  assert.deepEqual(agentDirs, skillDirs);
  for (const name of skillDirs) {
    const srcSkill = readFileSync(join(ROOT, 'skills', name, 'SKILL.md'), 'utf8');
    const agentPath = join(ROOT, '.agents/skills', name, 'SKILL.md');
    assert.equal(existsSync(agentPath), true, `missing ${agentPath}`);
    assert.equal(readFileSync(agentPath, 'utf8'), srcSkill, `out of sync: ${name}`);
  }
});
