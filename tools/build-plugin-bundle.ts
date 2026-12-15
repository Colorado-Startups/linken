// SPDX-License-Identifier: Apache-2.0
// Builds a self-contained universal cross-host Linken plugin folder (Agent Plugins 1.0.0 + Claude/Cursor)
// and an Anthropic Desktop Extensions (.mcpb) archive, strictly excluding AGENTS.md and CLAUDE.md (#224).
import { crc32, normalizeZipPath } from '@colorado-startups/character-kit/pack';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXCLUDED_BASENAMES = new Set(['AGENTS.md', 'CLAUDE.md', 'node_modules', '.git', '.DS_Store']);
const COPY_ITEMS = [
  'plugin.json', 'mcp.json', 'server.json', 'SKILL.md', '.claude-plugin', '.cursor-plugin',
  'skills', 'plugin', 'rules', 'src', 'trusted', 'templates', 'ui', 'hooks',
  'package.json', 'package-lock.json', 'LICENSE', 'NOTICE', 'README.md',
];

interface ZipFileEntry {
  rel: string;
  data: Buffer | string;
  mode?: number;
}

export interface BuildPluginBundleOptions {
  rootDir?: string;
  outDir?: string;
}

export interface BuildPluginBundleResult {
  pluginDir: string;
  mcpbPath: string;
  version: string;
  fileCount: number;
}

function stripExcluded(dir: string): void {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (EXCLUDED_BASENAMES.has(ent.name)) rmSync(p, { recursive: true, force: true });
    else if (ent.isDirectory()) stripExcluded(p);
  }
}

function collectFiles(root: string, base: string = root, out: ZipFileEntry[] = []): ZipFileEntry[] {
  for (const name of readdirSync(root).sort()) {
    if (EXCLUDED_BASENAMES.has(name)) continue;
    const abs = join(root, name);
    const st = statSync(abs);
    if (st.isDirectory()) collectFiles(abs, base, out);
    else if (st.isFile()) {
      const rel = relative(base, abs).replace(/\\/g, '/');
      out.push({ rel, data: readFileSync(abs), mode: rel.endsWith('.sh') ? 0o755 : (st.mode & 0o777) });
    }
  }
  return out;
}

function writeZipFile(outPath: string, files: ZipFileEntry[]): void {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  const seen = new Set<string>();
  let offset = 0;

  for (const file of files) {
    const cleanRel = normalizeZipPath(file.rel);
    if (seen.has(cleanRel)) {
      throw new TypeError(`Duplicate ZIP entry path: ${cleanRel}`);
    }
    seen.add(cleanRel);
    const name = Buffer.from(cleanRel, 'utf8');
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8');
    const crc = crc32(data);
    const mode = (file.mode ?? 0o644) & 0o777;
    const extAttr = ((0o100000 | mode) << 16) >>> 0;

    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    localParts.push(local, data);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(extAttr, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centralParts.push(central);
    offset += local.length + data.length;
  }

  const centralSize = centralParts.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  writeFileSync(outPath, Buffer.concat([...localParts, ...centralParts, end]));
}

export function buildPluginBundle(
  { rootDir = DEFAULT_ROOT, outDir = join(DEFAULT_ROOT, 'dist') }: BuildPluginBundleOptions = {},
): BuildPluginBundleResult {
  const root = resolve(rootDir);
  const out = resolve(outDir);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
  const pluginDir = join(out, 'linken-plugin');
  const mcpbPath = join(out, `linken-v${pkg.version}.mcpb`);

  rmSync(pluginDir, { recursive: true, force: true });
  mkdirSync(pluginDir, { recursive: true });
  for (const item of COPY_ITEMS) {
    const src = join(root, item);
    if (existsSync(src)) cpSync(src, join(pluginDir, item), { recursive: true });
  }
  stripExcluded(pluginDir);
  if (existsSync(join(pluginDir, 'plugin/run.sh'))) chmodSync(join(pluginDir, 'plugin/run.sh'), 0o755);
  if (existsSync(join(pluginDir, 'plugin/deps.sh'))) chmodSync(join(pluginDir, 'plugin/deps.sh'), 0o755);

  const manifest = {
    manifest_version: '0.3',
    name: 'linken',
    display_name: 'Linken',
    version: pkg.version,
    description: 'LinkedIn MCP server, 8 workflow skills, and Lightbringer HUD behind your approval gate.',
    author: { name: 'Colorado Startups', url: 'https://github.com/Colorado-Startups' },
    repository: { type: 'git', url: 'https://github.com/Colorado-Startups/linken' },
    homepage: 'https://github.com/Colorado-Startups/linken',
    license: 'Apache-2.0',
    icon: 'icon.png',
    server: {
      type: 'node',
      entry_point: 'src/server.ts',
      mcp_config: {
        command: '/bin/sh',
        args: ['${__dirname}/plugin/run.sh', '${__dirname}', '${__dirname}/.data'],
        env: {
          LINKEN_HELPER_CMD: '["/bin/sh","-c","LINKEDIN_ACCESS_TOKEN=\\"$(/usr/bin/security find-generic-password -s linken-linkedin -w)\\" exec \\"$([ -x /usr/local/bin/linken-linkedin ] && printf %s /usr/local/bin/linken-linkedin || ([ -x \\"$HOME/.local/bin/linken-linkedin\\" ] && printf %s \\"$HOME/.local/bin/linken-linkedin\\") || command -v linken-linkedin || printf %s /usr/local/bin/linken-linkedin)\\""]',
        },
      },
    },
  };

  const files = collectFiles(pluginDir);
  const iconSrc = join(root, 'ui/assets/art/hero-linken.png');
  if (existsSync(iconSrc)) files.push({ rel: 'icon.png', data: readFileSync(iconSrc), mode: 0o644 });
  files.push({ rel: 'manifest.json', data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'), mode: 0o644 });
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  writeZipFile(mcpbPath, files);
  return { pluginDir, mcpbPath, version: pkg.version, fileCount: files.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outArg = process.argv[2] || join(DEFAULT_ROOT, 'dist');
  const res = buildPluginBundle({ rootDir: DEFAULT_ROOT, outDir: outArg });
  console.log(JSON.stringify(res, null, 2));
}
