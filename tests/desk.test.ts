// SPDX-License-Identifier: Apache-2.0
// The desk on each OS: which program puts text on the clipboard and which opens the browser, with the text as stdin
// and the URL as one argument, never through a shell. The commands are built, not run, except one fake on POSIX.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { copyCommand, onPath, openCommand, systemDesk } from '../src/desk.ts';
import { tempDir } from './fake-linkedin.ts';

const URL_ = 'https://www.linkedin.com/feed/update/urn:li:share:1/?a=1&b=2';

/** A folder holding empty executables named `names`, as a PATH. */
function fakeBin(names: string[]): string {
  const bin = join(tempDir(), 'bin');
  mkdirSync(bin, { recursive: true });
  for (const name of names) writeFileSync(join(bin, name), '#!/bin/sh\n', { mode: 0o755 });
  return bin;
}

test('macOS uses pbcopy and open, as before', () => {
  assert.deepEqual(copyCommand('héllo', {}, 'darwin'), { cmd: '/usr/bin/pbcopy', args: [], input: 'héllo' });
  assert.deepEqual(openCommand(URL_, {}, 'darwin'), { cmd: '/usr/bin/open', args: [URL_] });
});

test('Windows uses clip.exe with UTF-16 and the URL handler, from SystemRoot, with no shell', () => {
  const env = { SystemRoot: 'D:\\Win' };
  const copy = copyCommand('héllo ✓', env, 'win32')!;
  assert.match(copy.cmd, /D:\\Win[\\/]System32[\\/]clip\.exe$/);
  assert.deepEqual(copy.input, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('héllo ✓', 'utf16le')]));
  const open = openCommand(URL_, env, 'win32')!;
  assert.match(open.cmd, /D:\\Win[\\/]System32[\\/]rundll32\.exe$/);
  assert.deepEqual(open.args, ['url.dll,FileProtocolHandler', URL_]);
});

test('Linux takes wl-copy on Wayland, else xclip, else xsel, and xdg-open; none on PATH is null', { skip: process.platform === 'win32' }, () => {
  const all = fakeBin(['wl-copy', 'xclip', 'xsel', 'xdg-open']);
  assert.equal(copyCommand('x', { PATH: all, WAYLAND_DISPLAY: 'wayland-0' }, 'linux')!.cmd, join(all, 'wl-copy'));
  assert.deepEqual(copyCommand('x', { PATH: all }, 'linux'), { cmd: join(all, 'xclip'), args: ['-selection', 'clipboard'], input: 'x' });
  const xsel = fakeBin(['xsel']);
  assert.deepEqual(copyCommand('x', { PATH: xsel }, 'linux'), { cmd: join(xsel, 'xsel'), args: ['--clipboard', '--input'], input: 'x' });
  assert.deepEqual(openCommand(URL_, { PATH: all }, 'linux'), { cmd: join(all, 'xdg-open'), args: [URL_] });
  const empty = fakeBin([]);
  assert.equal(copyCommand('x', { PATH: empty }, 'linux'), null);
  assert.equal(openCommand(URL_, { PATH: empty }, 'linux'), null);
  assert.equal(onPath(['xclip'], undefined), null);
});

test('the desk opens www.linkedin.com pages only, and names the fix when Linux has no program', async () => {
  const desk = systemDesk({ PATH: '' }, 'linux');
  await assert.rejects(desk.open('https://example.com/'), /www\.linkedin\.com pages only/);
  await assert.rejects(desk.copy('x'), /No clipboard program found\. Install wl-clipboard, xclip or xsel/);
  await assert.rejects(desk.open(URL_), /No xdg-open found\. Open https:\/\/www\.linkedin\.com/);
});

test('a Linux clipboard program gets the text on stdin and the display, and no other variable', { skip: process.platform === 'win32' }, async () => {
  const dir = tempDir();
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'xclip'), `#!/bin/sh\ncat > "${join(dir, 'text')}"\nenv | cut -d= -f1 | sort > "${join(dir, 'names')}"\n`, { mode: 0o755 });
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, DISPLAY: ':0', LINKEN_SECRET_LIKE: 'x', NODE_OPTIONS: '--no-warnings' };
  await systemDesk(env, 'linux').copy('héllo');
  assert.equal(readFileSync(join(dir, 'text'), 'utf8'), 'héllo');
  const names = readFileSync(join(dir, 'names'), 'utf8').trim().split('\n');
  assert.ok(names.includes('DISPLAY'));
  for (const name of ['LINKEN_SECRET_LIKE', 'NODE_OPTIONS']) assert.ok(!names.includes(name), name);
});
