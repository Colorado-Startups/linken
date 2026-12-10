// SPDX-License-Identifier: Apache-2.0
// src/zip.ts, the export reader that replaced /usr/bin/unzip: what it unpacks and every zip it refuses. The zips are
// written by tests/zip-writer.ts, so the same cases run on macOS, Windows and Linux.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LinkError } from '../src/core.ts';
import { readZip, safeParts, unpackZip } from '../src/zip.ts';
import { assertMode, tempDir } from './fake-linkedin.ts';
import { makeZip, type Item } from './zip-writer.ts';

const POSIX = process.platform !== 'win32';
const LONG = 'Ada,Example,https://www.linkedin.com/in/example-ada\n'.repeat(400);

/** Writes the zip of `items` to a temp file and returns its path. */
function zipFile(items: Item[], options: { zip64?: boolean } = {}): string {
  const path = join(tempDir(), 'export.zip');
  writeFileSync(path, makeZip(items, options));
  return path;
}

/** Unpacks the zip of `items` into a fresh folder and returns it. */
function unpacked(items: Item[], options: { zip64?: boolean } = {}): string {
  const dir = join(tempDir(), 'out');
  unpackZip(readZip(zipFile(items, options)), dir);
  return dir;
}

/** The message of the LinkError that `work` throws. */
function refusal(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    assert.ok(error instanceof LinkError, String(error));
    return error.message;
  }
  assert.fail('expected a LinkError');
}

test('it unpacks stored and deflated files in nested folders, with folders 700 and files 600', () => {
  for (const zip64 of [false, true]) {
    const dir = unpacked([
      { name: 'Export/' },
      { name: 'Export/Connections.csv', data: LONG, method: 8 },
      { name: 'Export/messages/', method: 0 },
      { name: 'Export/messages/messages.csv', data: 'a,b\n1,2\n', method: 0 },
      { name: 'Export/Empty.csv', data: '' },
    ], { zip64 });
    assert.equal(readFileSync(join(dir, 'Export', 'Connections.csv'), 'utf8'), LONG);
    assert.equal(readFileSync(join(dir, 'Export', 'messages', 'messages.csv'), 'utf8'), 'a,b\n1,2\n');
    assert.equal(readFileSync(join(dir, 'Export', 'Empty.csv'), 'utf8'), '');
    if (POSIX) {
      assertMode(join(dir, 'Export'), 0o700);
      assertMode(join(dir, 'Export', 'Connections.csv'), 0o600);
    }
  }
});

test('a file whose folder has no entry of its own still unpacks', () => {
  const dir = unpacked([{ name: 'a/b/c.csv', data: 'x' }]);
  assert.equal(readFileSync(join(dir, 'a', 'b', 'c.csv'), 'utf8'), 'x');
});

test('the listing marks a symbolic link, and unpacking refuses one before writing anything', () => {
  const path = zipFile([{ name: 'first.csv', data: 'x' }, { name: 'Connections.csv', data: '/etc/passwd', method: 0, mode: 0o120777 }]);
  const zip = readZip(path);
  assert.deepEqual(zip.entries.map((entry) => entry.link), [false, true]);
  const dir = join(tempDir(), 'out');
  assert.match(refusal(() => unpackZip(zip, dir)), /symbolic link/);
  assert.equal(existsSync(join(dir, 'first.csv')), false, 'nothing was written');
});

test('a path that leaves the folder is refused, before anything is written', () => {
  for (const name of ['../evil.csv', 'a/../../evil.csv', '/etc/evil.csv', '\\evil.csv', 'C:/evil.csv', 'c:evil.csv', 'a\\..\\..\\evil.csv', 'a/b:stream']) {
    const dir = join(tempDir(), 'out');
    assert.match(refusal(() => unpackZip(readZip(zipFile([{ name: 'ok.csv', data: 'x' }, { name, data: 'x' }])), dir)), /unsafe path/, name);
    assert.equal(existsSync(join(dir, 'ok.csv')), false, name);
  }
  assert.deepEqual(safeParts('./a//b/./c.csv'), ['a', 'b', 'c.csv']);
});

test('a bad checksum, an encrypted entry or another method is refused', () => {
  assert.match(refusal(() => unpacked([{ name: 'a.csv', data: 'hello', crc: 1 }])), /checksum/);
  assert.match(refusal(() => unpacked([{ name: 'a.csv', data: 'hello', flags: 0x801 }])), /encrypted/);
  assert.match(refusal(() => unpacked([{ name: 'a.csv', data: 'hello', method: 12 }])), /compression method 12/);
});

test('a file that is not a zip, or is cut short, is refused with the fix', () => {
  const notZip = join(tempDir(), 'export.zip');
  writeFileSync(notZip, 'Connections.csv is not in here at all, and this is not a zip file.');
  assert.match(refusal(() => readZip(notZip)), /not a zip file\. Request a fresh export from LinkedIn, or unpack it/);
  const whole = makeZip([{ name: 'a.csv', data: LONG }]);
  const cut = join(tempDir(), 'cut.zip');
  writeFileSync(cut, Buffer.concat([whole.subarray(0, 40), whole.subarray(whole.length - 120)]));
  assert.ok(refusal(() => unpackZip(readZip(cut), join(tempDir(), 'out'))).startsWith('Linken could not read the export zip'));
});

test('a file and a folder sharing a path is refused cleanly before writing anything (#209)', () => {
  for (const items of [
    [{ name: 'a', data: 'file-first' }, { name: 'a/b.csv', data: 'nested' }],
    [{ name: 'a/b.csv', data: 'nested-first' }, { name: 'a', data: 'file-second' }],
  ]) {
    const dir = join(tempDir(), 'out');
    assert.match(refusal(() => unpackZip(readZip(zipFile(items)), dir)), /share the path "a"/);
    assert.equal(existsSync(dir), false, 'collision refuses before creating output dir');
  }
});

test('ZIP64 central directory unpacks cleanly on its own path', () => {
  const dir = unpacked([{ name: 'Connections.csv', data: LONG, method: 8 }], { zip64: true });
  assert.equal(readFileSync(join(dir, 'Connections.csv'), 'utf8'), LONG);
});
