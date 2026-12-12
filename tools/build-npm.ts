// SPDX-License-Identifier: Apache-2.0
// Compiles src/**/*.ts -> dist/**/*.js using Node 26 stripTypeScriptTypes for npm publishing (node_modules forbids .ts).
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC_DIR = join(ROOT, 'src');
const OUT_DIR = join(ROOT, 'dist');

function rewriteTsImports(code: string): string {
  return code
    .replace(/(from\s+['"]\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1.js$2')
    .replace(/(import\s*\(\s*['"]\.{1,2}\/[^'"]+)\.ts(['"]\s*\))/g, '$1.js$2')
    .replace(/(import\s+['"]\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1.js$2');
}

export function buildNpm(srcDir: string = SRC_DIR, outDir: string = OUT_DIR): { jsFiles: number; staticFiles: number } {
  let jsFiles = 0;
  let staticFiles = 0;
  const walk = (dir: string, rel: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const nextRel = rel ? join(rel, ent.name) : ent.name;
      const abs = join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(abs, nextRel);
        continue;
      }
      const target = join(outDir, ent.name.endsWith('.ts') ? `${nextRel.slice(0, -3)}.js` : nextRel);
      mkdirSync(dirname(target), { recursive: true });
      if (ent.name.endsWith('.ts')) {
        const raw = readFileSync(abs, 'utf8');
        writeFileSync(target, rewriteTsImports(stripTypeScriptTypes(raw, { mode: 'strip' })));
        if (raw.startsWith('#!')) chmodSync(target, 0o755);
        jsFiles += 1;
      } else {
        copyFileSync(abs, target);
        staticFiles += 1;
      }
    }
  };
  if (existsSync(outDir)) {
    for (const ent of readdirSync(outDir)) {
      if (ent !== 'linken-plugin' && !ent.endsWith('.mcpb')) rmSync(join(outDir, ent), { recursive: true, force: true });
    }
  }
  mkdirSync(outDir, { recursive: true });
  walk(srcDir, '');
  return { jsFiles, staticFiles };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(buildNpm()));
}
