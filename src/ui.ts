// SPDX-License-Identifier: Apache-2.0
// Local Linken 3D Studio HUD HTTP server (`127.0.0.1` loopback only, zero external network calls, zero token access).
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeCommentRebuttal, analyzePostDraft, loadMissionProfile } from './analyze.ts';
import { commentCreate } from './comments.ts';
import { connectionsSummary } from './connections.ts';
import { LinkError, type Config, type Transport } from './core.ts';
import type { Desk } from './desk.ts';
import {
  claimDailyQuest, completeGuide, HERO_CLASSES, readGameState, readQuestBoard, recordGameEvent,
  recordProfileAudit, safeGameEvent, setHeroClass, type HeroClassId,
} from './game.ts';
import { peopleSuggest } from './grow.ts';
import { getGuide, listGuides } from './guides.ts';
import { buildHostRecipes } from './hosts.ts';
import { inboxNext } from './inbox.ts';
import { hostStoredAt } from './host.ts';
import { osStoredAt, refuseToken, tokenExpiry, type StoredAt } from './linkedin.ts';
import { publishPost } from './publish.ts';
import { repliesNext } from './replies.ts';
import { API_VERSION } from './session.ts';
import { filesOf, type Files } from './state.ts';
import { auditProfileCoherence, computeTopVoiceRadar } from './topvoice.ts';
import { appendOutcomeLedger, buildCompassPillars, buildTrollEncounter, extractHookshotUrls, readOutcomeLedger } from './ui-rpg.ts';

type Env = Record<string, string | undefined>;
const MAX_BODY = 32_768;
const UI_ROOT = fileURLToPath(new URL('../ui', import.meta.url));
const UI_HTML = new URL('../ui/index.html', import.meta.url);
const BUNDLED_ASSETS = fileURLToPath(new URL('../ui/assets', import.meta.url));
const UI_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'";
const STATIC_UI_FILES = new Map<string, string>([
  ['/game.css', 'game.css'],
  ['/dom.js', 'dom.js'],
  ['/map.js', 'map.js'],
  ['/audio.js', 'audio.js'],
  ['/game.js', 'game.js'],
]);

const MIME: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.glb': 'model/gltf-binary',
};

/** Sends a JSON response with an explicit HTTP status and hardened headers. */
function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(JSON.stringify(body));
}

/** Serves one top-level static UI file (`.css`/`.js`) strictly within `UI_ROOT`. */
function serveStaticUiFile(pathname: string, res: ServerResponse): boolean {
  const name = STATIC_UI_FILES.get(pathname);
  if (!name) return false;
  const target = resolve(UI_ROOT, name);
  const mime = MIME[extname(name).toLowerCase()];
  if (!target.startsWith(`${UI_ROOT}${sep}`) || !mime || !existsSync(target)) {
    res.writeHead(404).end('Not found');
    return true;
  }
  res.writeHead(200, {
    'content-type': mime,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(readFileSync(target));
  return true;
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
    res.writeHead(200, {
      'content-type': mime,
      'cache-control': 'public, max-age=300',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    res.end(readFileSync(target));
    return;
  }
  res.writeHead(404).end('Not found');
}

const DRY_TRANSPORT: Transport = async () => {
  throw new LinkError('UI rehearsal runs strictly in dry-run mode.', 400);
};
const NOOP_DESK: Desk = { copy: async () => {}, open: async () => {} };

/** Reads non-secret connection, voice.md, and dry-run readiness for the HUD. */
async function collectHealthStatus(config: Config, storedAt: StoredAt) {
  const stored = await storedAt();
  const voice = filesOf(config).read('voice.md');
  return {
    keychain: stored ? { status: 'configured', ...tokenExpiry(stored) } : { status: 'missing', token_expires: null, token_days_left: null },
    voice: { loaded: voice !== null, chars: voice ? voice.trim().length : 0 },
    dryRun: config.dryRun,
    apiVersion: API_VERSION,
  };
}

/** Runs a non-destructive dry-run rehearsal for post_publish or comment_create without network or desk side effects. */
async function runPracticeRehearsal(body: Record<string, unknown>, config: Config): Promise<Record<string, unknown>> {
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) throw new LinkError('Rehearsal text is required.', 400);
  const dryConfig: Config = { ...config, dryRun: true };
  const action = body.action === 'comment_create' ? 'comment_create' : 'post_publish';
  if (action === 'comment_create') {
    const post = typeof body.target === 'string' && body.target.trim() ? body.target.trim() : 'urn:li:share:1234567890';
    return commentCreate({ post, text }, dryConfig, DRY_TRANSPORT, NOOP_DESK);
  }
  return publishPost({ text, visibility: 'PUBLIC' }, dryConfig, DRY_TRANSPORT);
}

/** Collects read-only HUD state from local Linken stores. */
async function collectHudState(config: Config, env: Env, roots: string[], storedAt: StoredAt) {
  refuseToken(env);
  const summary = safeRead(() => ({ loaded: true, ...connectionsSummary(config, env) }), { loaded: false });
  const inbox = safeRead(() => inboxNext({ limit: 8 }, config), { waiting: 0, untrusted: '', threads: [] });
  const replies = safeRead(() => repliesNext({ limit: 8 }, config), { waiting: 0, items: [] });
  const allies = safeRead(() => peopleSuggest({ limit: 8 }, config, env), { totalEligible: 0, limit: 8, suggestions: [] });
  const mission = loadMissionProfile(filesOf(config));
  const health = await collectHealthStatus(config, storedAt);
  const compass = buildCompassPillars(mission);
  const postLog = readOutcomeLedger(config);
  return { summary, inbox, replies, allies, mission, health, compass, postLog, assets: listAssets(roots) };
}

/** Handles POST /api/analyze-post requests, awarding Influence XP when verdict is ready and not dry-run. */
function handleAnalyzePost(body: Record<string, unknown>, config: Config) {
  const text = typeof body.text === 'string' ? body.text : '';
  if (!text.trim()) throw new LinkError('Draft post text is required.', 400);
  const goal = typeof body.goal === 'string' ? body.goal : undefined;
  const result = analyzePostDraft({ text, goal, home: filesOf(config) });
  if (result.verdict === 'ready') {
    safeGameEvent(config, { kind: 'post_analyze_ready', score: result.score });
  }
  return result;
}

/** Handles POST /api/analyze-comment requests. */
function handleAnalyzeComment(body: Record<string, unknown>, home: Files) {
  const comment = typeof body.comment === 'string' ? body.comment : '';
  if (!comment.trim()) throw new LinkError('Comment text is required.', 400);
  const postContext = typeof body.postContext === 'string' ? body.postContext : undefined;
  const knownFacts = Array.isArray(body.knownFacts) ? body.knownFacts.filter((f): f is string => typeof f === 'string') : undefined;
  const analysis = analyzeCommentRebuttal({ comment, postContext, knownFacts, home });
  return { ...analysis, trollCombat: buildTrollEncounter(analysis, knownFacts) };
}

/** Handles POST /api/hookshot requests to move external URLs to a first comment. */
function handleHookshot(body: Record<string, unknown>) {
  const text = typeof body.text === 'string' ? body.text : '';
  if (!text.trim()) throw new LinkError('Draft text is required for Hookshot.', 400);
  return extractHookshotUrls(text);
}

/** Handles POST /api/post-log requests to append one local post outcome entry. */
function handlePostLog(body: Record<string, unknown>, config: Config) {
  return appendOutcomeLedger(config, {
    title: typeof body.title === 'string' ? body.title : undefined,
    pillar: typeof body.pillar === 'string' ? body.pillar : undefined,
    impressions: typeof body.impressions === 'number' ? body.impressions : Number(body.impressions),
    comments: typeof body.comments === 'number' ? body.comments : Number(body.comments),
    reactions: typeof body.reactions === 'number' ? body.reactions : Number(body.reactions),
  });
}

/** Applies one local Lightbringer game action requested by the HUD. */
function handleGameAct(body: Record<string, unknown>, config: Config): Record<string, unknown> {
  const action = typeof body.action === 'string' ? body.action : '';
  const detail = typeof body.detail === 'string' ? body.detail.slice(0, 400) : undefined;
  switch (action) {
    case 'set_class': {
      if (typeof body.heroClass !== 'string') throw new LinkError('heroClass is required.', 400);
      return { ...setHeroClass(config, body.heroClass as HeroClassId), heroClasses: HERO_CLASSES };
    }
    case 'complete_guide': {
      if (typeof body.guideId !== 'string') throw new LinkError('guideId is required.', 400);
      const guide = getGuide(body.guideId);
      return { ...completeGuide(config, body.guideId), guide };
    }
    case 'claim_quest': {
      if (typeof body.questId !== 'string') throw new LinkError('questId is required.', 400);
      return { ...claimDailyQuest(config, body.questId) };
    }
    case 'profile_audit': {
      const headline = typeof body.headline === 'string' ? body.headline : undefined;
      const summary = typeof body.summary === 'string' ? body.summary : undefined;
      const coherence = headline !== undefined || summary !== undefined
        ? auditProfileCoherence({ headline, summary }, filesOf(config))
        : undefined;
      const audit = recordProfileAudit(config, detail);
      return {
        ...audit,
        ...(coherence !== undefined ? { coherence } : {}),
      };
    }
    case 'log_outcome': {
      const ledger = handlePostLog(body, config);
      const outcome = ledger.entries[0];
      const event = recordGameEvent(config, {
        kind: 'outcome_logged',
        title: outcome.title,
        rareDrop: outcome.rareDrop,
        detail,
      });
      return { event, outcome, summary: ledger.summary };
    }
    case 'spar_win':
    case 'bait_trap': {
      return {
        ...recordGameEvent(config, {
          kind: action === 'spar_win' ? 'troll_spar_win' : 'troll_bait_trap',
          detail,
        }),
      };
    }
    default:
      throw new LinkError(`Unsupported game action "${action}".`, 400);
  }
}

const LOCAL_ORIGIN = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i;

/** Handles POST HUD API requests, enforcing loopback Origin + JSON Content-Type to prevent cross-site writes. */
async function handlePostApi(pathname: string, req: IncomingMessage, res: ServerResponse, config: Config): Promise<boolean> {
  if (!pathname.startsWith('/api/')) return false;
  const origin = req.headers.origin;
  if (origin !== undefined && !LOCAL_ORIGIN.test(origin)) {
    throw new LinkError('Forbidden cross-origin POST request.', 403);
  }
  const ctype = req.headers['content-type'] ?? '';
  if (!ctype.toLowerCase().startsWith('application/json')) {
    throw new LinkError('Content-Type must be application/json.', 415);
  }
  if (pathname === '/api/analyze-post') return sendJson(res, 200, handleAnalyzePost(await readJsonBody(req), config)), true;
  if (pathname === '/api/analyze-comment') return sendJson(res, 200, handleAnalyzeComment(await readJsonBody(req), filesOf(config))), true;
  if (pathname === '/api/hookshot') return sendJson(res, 200, handleHookshot(await readJsonBody(req))), true;
  if (pathname === '/api/post-log') return sendJson(res, 200, handlePostLog(await readJsonBody(req), config)), true;
  if (pathname === '/api/practice-dispatch') return sendJson(res, 200, await runPracticeRehearsal(await readJsonBody(req), config)), true;
  if (pathname === '/api/game/act') return sendJson(res, 200, handleGameAct(await readJsonBody(req), config)), true;
  return false;
}

/** Handles one HTTP request for the local HUD server. */
async function handleRequest(req: IncomingMessage, res: ServerResponse, config: Config, env: Env, roots: string[], storedAt: StoredAt): Promise<void> {
  const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (req.method === 'GET') {
    if (pathname === '/') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': UI_CSP,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      });
      res.end(readFileSync(UI_HTML, 'utf8'));
      return;
    }
    if (serveStaticUiFile(pathname, res)) return;
    if (pathname.startsWith('/assets/')) return serveAsset(pathname.slice('/assets/'.length), roots, res);
    if (pathname === '/api/state') return sendJson(res, 200, await collectHudState(config, env, roots, storedAt));
    if (pathname === '/api/post-log') return sendJson(res, 200, readOutcomeLedger(config));
    if (pathname === '/api/game/state') return sendJson(res, 200, { ...readGameState(config), heroClasses: HERO_CLASSES });
    if (pathname === '/api/game/quests') return sendJson(res, 200, readQuestBoard(config));
    if (pathname === '/api/game/guides') return sendJson(res, 200, { guides: listGuides(), hosts: buildHostRecipes() });
    if (pathname === '/api/game/radar') return sendJson(res, 200, computeTopVoiceRadar(config));
  }
  if (req.method === 'POST' && (await handlePostApi(pathname, req, res, config))) return;
  res.writeHead(404).end('Not found');
}

/** Starts the loopback-only Linken 3D Studio HUD HTTP server and resolves its base URL and `close()` handle. */
export async function startUiServer(options: {
  config: Config;
  env?: Env;
  port?: number;
  storedAt?: StoredAt;
}): Promise<{ url: string; close: () => Promise<void> }> {
  const env = options.env ?? process.env;
  const storedAt = options.storedAt ?? (options.config.host ? hostStoredAt(options.config.host) : osStoredAt(env));
  const extraAssets = env.LINKEN_ASSETS_DIR ? [resolve(env.LINKEN_ASSETS_DIR)] : [];
  const roots = [...extraAssets, BUNDLED_ASSETS];
  const server = createServer((req, res) => {
    void handleRequest(req, res, options.config, env, roots, storedAt).catch((err) => {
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
