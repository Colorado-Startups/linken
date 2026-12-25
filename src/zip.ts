// SPDX-License-Identifier: Apache-2.0
// Reads the .zip LinkedIn sends as the data export, with Node built-ins only, so archive_load works the same on macOS,
// Windows and Linux with no unzip program. It reads stored and deflated entries, with ZIP64 sizes. It refuses what a
// fresh export never holds: a symbolic link, an encrypted entry, a path that leaves the folder, another compression
// method, a bad checksum, or more data than the limits below.
import { crc32, normalizeZipPath } from '@colorado-startups/character-kit/pack';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { LinkError } from './core.ts';

/** One file or folder in the zip's central directory. */
export interface ZipEntry {
  /** The path inside the zip, with `/` between folders. */
  name: string;
  /** 0 stored, 8 deflated. */
  method: number;
  /** General purpose flags; bit 0 is encryption. */
  flags: number;
  crc: number;
  compressed: number;
  size: number;
  /** Where the entry's local header starts. */
  offset: number;
  /** A symbolic link, as the Unix mode bits in its external attributes say. */
  link: boolean;
  directory: boolean;
}

/** A zip read into memory: its bytes and its entries. */
export interface Zip {
  bytes: Buffer;
  entries: ZipEntry[];
}

const SIG = { end: 0x06054b50, central: 0x02014b50, local: 0x04034b50, end64: 0x06064b50, locator64: 0x07064b50 };
/** The largest zip Linken reads: what one readFileSync returns (2 GiB less a byte). A LinkedIn export is far smaller. */
const MAX_ZIP = 2 ** 31 - 1;
/** The largest single file, and the most in all, that Linken unpacks: a guard against a zip bomb. */
const MAX_ENTRY = 2 ** 30;
const MAX_TOTAL = 2 ** 32;
const FULL32 = 0xffffffff;
const FULL16 = 0xffff;
/** Unix mode bits: the file type mask, and the type of a symbolic link. */
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;
/** Hosts in "version made by" whose external attributes carry Unix mode bits: 3 Unix, 19 OS X. */
const UNIX_HOSTS = [3, 19];

const bad = (why: string) => new LinkError(`Linken could not read the export zip: ${why}. Request a fresh export from LinkedIn, or unpack it and give Linken the folder.`);

/** Reads a little-endian 64-bit size as a number, refusing one past 2^53. */
function u64(bytes: Buffer, at: number): number {
  const value = bytes.readBigUInt64LE(at);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw bad('a size is too large');
  return Number(value);
}

/** Where the end-of-central-directory record starts: the last signature within the 64 KiB a comment may take. */
function findEnd(bytes: Buffer): number {
  const lowest = Math.max(0, bytes.length - 22 - FULL16);
  for (let at = bytes.length - 22; at >= lowest; at--) {
    if (bytes.readUInt32LE(at) === SIG.end) return at;
  }
  throw bad('it is not a zip file');
}

/** The central directory's entry count, size and offset, from the ZIP64 record when the classic one is full. */
function directory(bytes: Buffer): { count: number; size: number; offset: number } {
  const end = findEnd(bytes);
  let count = bytes.readUInt16LE(end + 10);
  let size = bytes.readUInt32LE(end + 12);
  let offset = bytes.readUInt32LE(end + 16);
  if (bytes.readUInt16LE(end + 4) !== 0 || bytes.readUInt16LE(end + 6) !== 0) throw bad('it spans more than one disk');
  if (count === FULL16 || size === FULL32 || offset === FULL32) {
    const locator = end - 20;
    if (locator < 0 || bytes.readUInt32LE(locator) !== SIG.locator64) throw bad('its ZIP64 locator is missing');
    const end64 = u64(bytes, locator + 8);
    if (end64 + 56 > bytes.length || bytes.readUInt32LE(end64) !== SIG.end64) throw bad('its ZIP64 record is missing');
    count = u64(bytes, end64 + 32);
    size = u64(bytes, end64 + 40);
    offset = u64(bytes, end64 + 48);
  }
  if (offset + size > bytes.length) throw bad('its directory runs past the end of the file');
  return { count, size, offset };
}

/** The ZIP64 extra field's values, in the order the zip spec gives, for the fields the header marks as full. */
function zip64Extra(extra: Buffer, wanted: { size: boolean; compressed: boolean; offset: boolean }) {
  for (let at = 0; at + 4 <= extra.length; ) {
    const id = extra.readUInt16LE(at);
    const length = extra.readUInt16LE(at + 2);
    if (id === 0x0001) {
      let field = at + 4;
      const next = () => {
        if (field + 8 > at + 4 + length) throw bad('its ZIP64 field is short');
        const value = u64(extra, field);
        field += 8;
        return value;
      };
      return {
        size: wanted.size ? next() : undefined,
        compressed: wanted.compressed ? next() : undefined,
        offset: wanted.offset ? next() : undefined,
      };
    }
    at += 4 + length;
  }
  throw bad('a ZIP64 entry has no ZIP64 field');
}

/** Every entry in the central directory. */
function entries(bytes: Buffer): ZipEntry[] {
  const { count, offset } = directory(bytes);
  const found: ZipEntry[] = [];
  let at = offset;
  for (let index = 0; index < count; index++) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== SIG.central) throw bad('its directory is damaged');
    const madeBy = bytes.readUInt16LE(at + 4);
    const flags = bytes.readUInt16LE(at + 8);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const external = bytes.readUInt32LE(at + 38);
    const nameStart = at + 46;
    if (nameStart + nameLength + extraLength > bytes.length) throw bad('its directory is damaged');
    // Bit 11 marks a UTF-8 name. Older zips use code page 437; an export's names are ASCII either way.
    const name = bytes.toString(flags & 0x800 ? 'utf8' : 'latin1', nameStart, nameStart + nameLength);
    let size = bytes.readUInt32LE(at + 24);
    let compressed = bytes.readUInt32LE(at + 20);
    let local = bytes.readUInt32LE(at + 42);
    if (size === FULL32 || compressed === FULL32 || local === FULL32) {
      const extra = bytes.subarray(nameStart + nameLength, nameStart + nameLength + extraLength);
      const big = zip64Extra(extra, { size: size === FULL32, compressed: compressed === FULL32, offset: local === FULL32 });
      size = big.size ?? size;
      compressed = big.compressed ?? compressed;
      local = big.offset ?? local;
    }
    const mode = UNIX_HOSTS.includes(madeBy >> 8) ? external >>> 16 : 0;
    found.push({
      name,
      method: bytes.readUInt16LE(at + 10),
      flags,
      crc: bytes.readUInt32LE(at + 16),
      compressed,
      size,
      offset: local,
      link: (mode & S_IFMT) === S_IFLNK,
      directory: name.endsWith('/') || name.endsWith('\\') || (external & 0x10) !== 0,
    });
    at = nameStart + nameLength + extraLength + commentLength;
  }
  return found;
}

/** Reads the zip at `path` and lists its entries. A file that is not a readable zip is a LinkError. */
export function readZip(path: string): Zip {
  if (statSync(path).size > MAX_ZIP) throw bad('it is over 2 GB');
  const bytes = readFileSync(path);
  if (bytes.length < 22) throw bad('it is not a zip file');
  return { bytes, entries: entries(bytes) };
}

/** The folders of an entry's path, made safe: no absolute path, drive, `..`, colon or NUL, or a LinkError. */
export function safeParts(name: string): string[] {
  if (/^[/\\]/.test(name) || /^[A-Za-z]:/.test(name) || name.includes('\0')) throw bad(`an entry has an unsafe path (${name.slice(0, 80)})`);
  const parts = name.split(/[/\\]/).filter((part) => part !== '' && part !== '.');
  if (parts.some((part) => part === '..' || part.includes(':'))) throw bad(`an entry has an unsafe path (${name.slice(0, 80)})`);
  if (parts.length === 0) return parts;
  try {
    return normalizeZipPath(parts.join('/')).split('/');
  } catch {
    throw bad(`an entry has an unsafe path (${name.slice(0, 80)})`);
  }
}

/** The bytes of one file entry, inflated and checked against its size and CRC-32. */
function contents(zip: Zip, entry: ZipEntry): Buffer {
  const { bytes } = zip;
  if (entry.flags & 0x1) throw bad('an entry is encrypted');
  if (entry.size > MAX_ENTRY) throw bad('an entry is over 1 GB');
  const at = entry.offset;
  if (at + 30 > bytes.length || bytes.readUInt32LE(at) !== SIG.local) throw bad('an entry header is damaged');
  const start = at + 30 + bytes.readUInt16LE(at + 26) + bytes.readUInt16LE(at + 28);
  if (start + entry.compressed > bytes.length) throw bad('an entry runs past the end of the file');
  const raw = bytes.subarray(start, start + entry.compressed);
  let data: Buffer;
  if (entry.method === 0) data = raw;
  else if (entry.method === 8) {
    try {
      data = inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.size) });
    } catch {
      throw bad('an entry does not inflate to its stated size');
    }
  } else throw bad(`an entry uses compression method ${entry.method}`);
  if (data.length !== entry.size || crc32(data) >>> 0 !== entry.crc) throw bad('an entry fails its checksum');
  return data;
}

/**
 * Unpacks every entry of `zip` under `dir`: folders 700, files 600. Checks every path and the total size before it
 * writes anything, and refuses a symbolic link.
 */
export function unpackZip(zip: Zip, dir: string): void {
  const root = resolve(dir);
  let total = 0;
  const files = new Set<string>();
  const dirs = new Set<string>();
  const plan = zip.entries.map((entry) => {
    if (entry.link) throw bad('it holds a symbolic link');
    const parts = safeParts(entry.name);
    const target = resolve(root, ...parts);
    if (target !== root && !target.startsWith(root + sep)) throw bad(`an entry has an unsafe path (${entry.name.slice(0, 80)})`);
    if (parts.length > 0) (entry.directory ? dirs : files).add(parts.join('/'));
    total += entry.size;
    if (total > MAX_TOTAL) throw bad('it unpacks to over 4 GB');
    return { entry, parts, target };
  });
  for (const file of files) {
    if (dirs.has(file)) throw bad(`a file and a folder share the path "${file}"`);
  }
  for (const { parts } of plan) {
    if (parts.length < 2) continue;
    let prefix = parts[0]!;
    for (let i = 1; i < parts.length; i++) {
      if (files.has(prefix)) throw bad(`a file and a folder share the path "${prefix}"`);
      prefix = `${prefix}/${parts[i]}`;
    }
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const { entry, parts, target } of plan) {
    if (parts.length === 0) continue;
    if (entry.directory) {
      mkdirSync(target, { recursive: true, mode: 0o700 });
      continue;
    }
    if (parts.length > 1) mkdirSync(join(root, ...parts.slice(0, -1)), { recursive: true, mode: 0o700 });
    writeFileSync(target, contents(zip, entry), { mode: 0o600 });
  }
}
