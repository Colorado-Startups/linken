// SPDX-License-Identifier: Apache-2.0
// Local Zelda 3D Visual HUD HTTP server (`127.0.0.1` loopback only, zero external network calls, zero token access).
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import { analyzeCommentRebuttal, analyzePostDraft, loadMissionProfile } from './analyze.ts';
import { connectionsSummary } from './connections.ts';
import { LinkError, type Config } from './core.ts';
import { peopleSuggest } from './grow.ts';
import { inboxNext } from './inbox.ts';
import { refuseToken } from './linkedin.ts';
import { repliesNext } from './replies.ts';

type Env = Record<string, string | undefined>;
const MAX_BODY = 32_768;
const UI_HTML = new URL('../ui/index.html', import.meta.url);
const BUNDLED_ASSETS = resolve(new URL('../ui/assets', import.meta.url).pathname);

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.glb': 'model/gltf-binary',
};

/** Sends a JSON response with an explicit HTTP status. */
function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** Reads at most MAX_BODY bytes of a JSON request body safely. */
async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > MAX_BODY) throw new LinkError('Request body exceeds 32 KB limit.', 413);
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('object expected');
    return parsed as Record<string, unknown>;
  } catch {
    throw new LinkError('Invalid JSON request body.', 400);
  }
}

/** Runs `work`, returning its value or `fallback` when the member has not loaded an export yet. */
function safeRead<T>(work: () => T, fallback: T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof LinkError && /No .* loaded yet/i.test(error.message)) return fallback;
    throw error;
  }
}

/** Lists allowed asset URLs under `roots` (`meshy/*.png`, `video/*.mp4`, optional `.glb`). */
function listAssets(roots: string[]): { png: string[]; video: string[]; glb: string[] } {
  const out = { png: [] as string[], video: [] as string[], glb: [] as string[] };
  const walk = (root: string, dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(root, full);
      else classifyAsset(out, relative(root, full).split(sep).join('/'));
    }
  };
  for (const r of roots) walk(r, r);
  return { png: [...new Set(out.png)], video: [...new Set(out.video)], glb: [...new Set(out.glb)] };
}

function classifyAsset(out: { png: string[]; video: string[]; glb: string[] }, rel: string): void {
  const ext = extname(rel).toLowerCase();
  if (ext === '.png' || ext === '.jpg' || ext === '.webp') out.png.push(`/assets/${rel}`);
  else if (ext === '.mp4' || ext === '.webm') out.video.push(`/assets/${rel}`);
  else if (ext === '.glb') out.glb.push(`/assets/${rel}`);
}

/** Safely resolves an asset subpath within allowed asset roots and serves its bytes. */
function serveAsset(subpath: string, roots: string[], res: ServerResponse): void {
  const decoded = decodeURIComponent(subpath).replace(/^\/+/, '');
  if (!decoded || decoded.includes('..') || decoded.includes('\0')) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  const mime = MIME[extname(decoded).toLowerCase()];
  if (!mime) {
    res.writeHead(404).end('Not found');
    return;
  }
  for (const root of roots) {
    const target = resolve(root, decoded);
    if (!target.startsWith(`${root}${sep}`) || !existsSync(target)) continue;
    res.writeHead(200, { 'content-type': mime, 'cache-control': 'public, max-age=300' });
    res.end(readFileSync(target));
    return;
  }
  res.writeHead(404).end('Not found');
}

/** Collects read-only HUD state from local Linken stores. */
function collectHudState(config: Config, env: Env, roots: string[]) {
  refuseToken(env);
  const summary = safeRead(() => ({ loaded: true, ...connectionsSummary(config, env) }), { loaded: false });
  const inbox = safeRead(() => inboxNext({ limit: 8 }, config), { waiting: 0, untrusted: '', threads: [] });
  const replies = safeRead(() => repliesNext({ limit: 8 }, config), { waiting: 0, items: [] });
  const allies = safeRead(() => peopleSuggest({ limit: 8 }, config, env), { totalEligible: 0, limit: 8, suggestions: [] });
  const mission = loadMissionProfile(config.home);
  return { summary, inbox, replies, allies, mission, assets: listAssets(roots) };
}

/** Handles POST /api/analyze-post and POST /api/analyze-comment requests. */
async function handlePostApi(pathname: string, req: IncomingMessage, res: ServerResponse, home: string): Promise<boolean> {
  if (pathname === '/api/analyze-post') {
    const body = await readJsonBody(req);
    const text = typeof body.text === 'string' ? body.text : '';
    if (!text.trim()) throw new LinkError('Draft post text is required.', 400);
    const goal = typeof body.goal === 'string' ? body.goal : undefined;
    sendJson(res, 200, analyzePostDraft({ text, goal, home }));
    return true;
  }
  if (pathname === '/api/analyze-comment') {
    const body = await readJsonBody(req);
    const comment = typeof body.comment === 'string' ? body.comment : '';
    if (!comment.trim()) throw new LinkError('Comment text is required.', 400);
    const postContext = typeof body.postContext === 'string' ? body.postContext : undefined;
    const rawFacts = body.knownFacts;
    const knownFacts = Array.isArray(rawFacts) ? rawFacts.filter((f): f is string => typeof f === 'string') : undefined;
    sendJson(res, 200, analyzeCommentRebuttal({ comment, postContext, knownFacts, home }));
    return true;
  }
  return false;
}

/** Handles one HTTP request for the local HUD server. */
async function handleRequest(req: IncomingMessage, res: ServerResponse, config: Config, env: Env, roots: string[]): Promise<void> {
  const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (req.method === 'GET') {
    if (pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(readFileSync(UI_HTML, 'utf8'));
      return;
    }
    if (pathname.startsWith('/assets/')) return serveAsset(pathname.slice('/assets/'.length), roots, res);
    if (pathname === '/api/state') return sendJson(res, 200, collectHudState(config, env, roots));
  }
  if (req.method === 'POST' && (await handlePostApi(pathname, req, res, config.home))) return;
  res.writeHead(404).end('Not found');
}

/** Starts the loopback-only Zelda 3D Visual HUD HTTP server and resolves its base URL and `close()` handle. */
export async function startUiServer(options: {
  config: Config;
  env?: Env;
  port?: number;
}): Promise<{ url: string; close: () => Promise<void> }> {
  const env = options.env ?? process.env;
  const extraAssets = env.LINKEN_ASSETS_DIR ? [resolve(env.LINKEN_ASSETS_DIR)] : [];
  const roots = [...extraAssets, BUNDLED_ASSETS];
  const server = createServer((req, res) => {
    void handleRequest(req, res, options.config, env, roots).catch((err) => {
      if (err instanceof LinkError) sendJson(res, err.status ?? 400, { error: err.message });
      else sendJson(res, 500, { error: 'Unexpected UI server error.' });
    });
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(options.port ?? 4173, '127.0.0.1', resolveListen);
  });
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : (options.port ?? 4173);
  return {
    url: `http://127.0.0.1:${actualPort}`,
    close: () => new Promise<void>((done, fail) => server.close((e) => (e ? fail(e) : done()))),
  };
}
