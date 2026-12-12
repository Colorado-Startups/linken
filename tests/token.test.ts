// SPDX-License-Identifier: Apache-2.0
// trusted/linken-token: stores/reads tokens safely on macOS (Keychain) and Linux (secret-tool or XDG chmod 600 file).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './fake-linkedin.ts';

const SCRIPT = fileURLToPath(new URL('../trusted/linken-token', import.meta.url));
const NO_SH = process.platform === 'win32' ? 'linken-token needs a POSIX shell' : false;

function script(path: string, body: string) {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

function runDarwin(answer: string | null) {
  const dir = tempDir();
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  script(join(bin, 'uname'), 'echo Darwin');
  const osa = join(dir, 'osascript');
  const sec = join(dir, 'security');
  script(osa, answer === null ? 'exit 1' : `printf '%s\\n' '${answer}'`);
  script(sec, `echo "$@" > ${dir}/argv\ncat > ${dir}/stdin`);
  const r = spawnSync('/bin/sh', [SCRIPT], {
    env: { PATH: `${bin}:/usr/bin:/bin`, USER: 'member', LINKEN_OSASCRIPT: osa, LINKEN_SECURITY: sec },
    encoding: 'utf8',
  });
  const read = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null);
  return { status: r.status, argv: read('argv'), stdin: read('stdin') };
}

test('a good token goes to security on stdin, never in its arguments', { skip: NO_SH }, () => {
  const r = runDarwin('AQX-abc_123.def');
  assert.equal(r.status, 0);
  assert.equal(r.argv, '-i\n');
  assert.equal(r.stdin, 'add-generic-password -U -s linken-linkedin -a member -w AQX-abc_123.def\n');
});

test('a cancel, an empty answer or a bad character stores nothing', { skip: NO_SH }, () => {
  for (const [answer, code] of [[null, 1], ['', 4], ['a b', 4], ['tok;rm', 4]] as const) {
    const r = runDarwin(answer);
    assert.equal(r.status, code, String(answer));
    assert.equal(r.stdin, null, 'security never ran');
  }
});

test('Linux secret-tool receives token on stdin and --read returns it', { skip: NO_SH }, () => {
  const dir = tempDir();
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  script(join(bin, 'uname'), 'echo Linux');
  const zenity = join(dir, 'zenity');
  const st = join(dir, 'secret-tool');
  script(zenity, "printf '%s\\n' 'AQX-linux_secret.1'");
  script(st, `if [ "$1" = "lookup" ]; then cat ${dir}/stored; else echo "$@" > ${dir}/argv; cat > ${dir}/stored; fi`);
  const env = { PATH: `${bin}:/usr/bin:/bin`, DISPLAY: ':0', LINKEN_ZENITY: zenity, LINKEN_SECRET_TOOL: st };
  const store = spawnSync('/bin/sh', [SCRIPT], { env, encoding: 'utf8' });
  assert.equal(store.status, 0, store.stderr);
  assert.ok(!store.stdout.includes('AQX-linux_secret.1'));
  assert.equal(readFileSync(join(dir, 'argv'), 'utf8'), 'store --label=Linken service linken-linkedin\n');
  assert.equal(readFileSync(join(dir, 'stored'), 'utf8'), 'AQX-linux_secret.1');
  const read = spawnSync('/bin/sh', [SCRIPT, '--read'], { env, encoding: 'utf8' });
  assert.equal(read.status, 0);
  assert.equal(read.stdout, 'AQX-linux_secret.1\n');
});

test('Linux without secret-tool stores chmod 600 token in XDG config dir and refuses symlinks', { skip: NO_SH }, () => {
  const dir = tempDir(), bin = join(dir, 'bin'), xdg = join(dir, 'xdg'), tty = join(dir, 'tty');
  mkdirSync(bin); mkdirSync(xdg);
  script(join(bin, 'uname'), 'echo Linux');
  writeFileSync(tty, 'AQX-file_token.9\n');
  const env = { PATH: `${bin}:/usr/bin:/bin`, XDG_CONFIG_HOME: xdg, LINKEN_TTY: tty };
  const store = spawnSync('/bin/sh', [SCRIPT], { env, encoding: 'utf8' });
  assert.equal(store.status, 0, store.stderr);
  assert.ok(!store.stdout.includes('AQX-file_token.9'));
  const tokenDir = join(xdg, 'linken'), tokenFile = join(tokenDir, 'token');
  assert.equal(statSync(tokenDir).mode & 0o777, 0o700);
  assert.equal(statSync(tokenFile).mode & 0o777, 0o600);
  assert.equal(readFileSync(tokenFile, 'utf8'), 'AQX-file_token.9\n');
  const read = spawnSync('/bin/sh', [SCRIPT, '--read'], { env, encoding: 'utf8' });
  assert.equal(read.status, 0);
  assert.equal(read.stdout, 'AQX-file_token.9\n');

  const symDir = join(dir, 'xdg-sym'), target = join(dir, 'real');
  writeFileSync(target, 'AQX-symlink\n');
  mkdirSync(join(symDir, 'linken'), { recursive: true });
  symlinkSync(target, join(symDir, 'linken', 'token'));
  assert.equal(spawnSync('/bin/sh', [SCRIPT], { env: { ...env, XDG_CONFIG_HOME: symDir }, encoding: 'utf8' }).status, 1);
  assert.equal(spawnSync('/bin/sh', [SCRIPT, '--read'], { env: { ...env, XDG_CONFIG_HOME: symDir }, encoding: 'utf8' }).status, 4);
  const noHome = { PATH: `${bin}:/usr/bin:/bin`, LINKEN_TTY: tty };
  assert.equal(spawnSync('/bin/sh', [SCRIPT], { env: noHome, encoding: 'utf8' }).status, 1);
  assert.equal(spawnSync('/bin/sh', [SCRIPT, '--read'], { env: noHome, encoding: 'utf8' }).status, 4);
});
