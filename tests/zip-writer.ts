// SPDX-License-Identifier: Apache-2.0
// Writes small zips for the tests, so archive_load and src/zip.ts are tested the same way on every OS, with no zip
// program. It writes what the zip spec (APPNOTE 6.3.10) describes, and can bend one field to make a bad zip.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

export interface Item {
  name: string;
  data?: string | Buffer;
  /** 0 stored, 8 deflated (default), or any other number for an unsupported method. */
  method?: number;
  /** Unix mode bits for the external attributes, default a regular file or a folder. */
  mode?: number;
  /** General purpose flags, default 0x800 (UTF-8 name). */
  flags?: number;
  /** A CRC-32 to write in place of the right one. */
  crc?: number;
}

const u16 = (value: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(value);
  return b;
};
const u32 = (value: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(value >>> 0);
  return b;
};
const u64 = (value: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(value));
  return b;
};

/** A zip of `items`. With `zip64`, every size and offset goes in ZIP64 fields and records. */
export function makeZip(items: Item[], options: { zip64?: boolean } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const item of items) {
    const name = Buffer.from(item.name, 'utf8');
    const data = Buffer.from(item.data ?? '');
    const method = item.method ?? (item.name.endsWith('/') ? 0 : 8);
    const body = method === 8 ? deflateRawSync(data) : data;
    const crc = item.crc ?? crc32(data);
    const flags = item.flags ?? 0x800;
    const mode = item.mode ?? (item.name.endsWith('/') ? 0o40755 : 0o100644);
    const local = Buffer.concat([u32(0x04034b50), u16(45), u16(flags), u16(method), u16(0), u16(0x21), u32(crc), u32(body.length), u32(data.length), u16(name.length), u16(0), name]);
    const big = options.zip64;
    const extra = big ? Buffer.concat([u16(0x0001), u16(24), u64(data.length), u64(body.length), u64(offset)]) : Buffer.alloc(0);
    const full = 0xffffffff;
    centrals.push(Buffer.concat([
      u32(0x02014b50), u16((3 << 8) | 45), u16(45), u16(flags), u16(method), u16(0), u16(0x21), u32(crc),
      u32(big ? full : body.length), u32(big ? full : data.length), u16(name.length), u16(extra.length), u16(0), u16(0), u16(0),
      u32(mode * 0x10000), u32(big ? full : offset), name, extra,
    ]));
    locals.push(local, body);
    offset += local.length + body.length;
  }
  const central = Buffer.concat(centrals);
  const tail: Buffer[] = [];
  if (options.zip64) {
    const end64At = offset + central.length;
    tail.push(Buffer.concat([u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(items.length), u64(items.length), u64(central.length), u64(offset)]));
    tail.push(Buffer.concat([u32(0x07064b50), u32(0), u64(end64At), u32(1)]));
    tail.push(Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(0xffff), u16(0xffff), u32(0xffffffff), u32(0xffffffff), u16(0)]));
  } else {
    tail.push(Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(items.length), u16(items.length), u32(central.length), u32(offset), u16(0)]));
  }
  return Buffer.concat([...locals, central, ...tail]);
}

/** Every file under `folder`, named by its path from `base` with `/` between folders, as zip items. */
export function folderItems(folder: string, base: string): Item[] {
  const items: Item[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = relative(base, path).split(sep).join('/');
      if (entry.isDirectory()) {
        items.push({ name: `${name}/` });
        walk(path);
      } else if (statSync(path).isFile()) items.push({ name, data: readFileSync(path) });
    }
  };
  walk(folder);
  return items;
}
