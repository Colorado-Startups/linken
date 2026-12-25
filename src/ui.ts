// SPDX-License-Identifier: Apache-2.0
// Local Linken 3D Studio HUD HTTP server (`127.0.0.1` loopback only, zero external network calls, zero token access).
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyticsSync, POST_METRICS, type PostMetric } from './analytics.ts';
import { analyzeCommentRebuttal, analyzePostDraft, loadMissionProfile } from './analyze.ts';
import { commentCreate } from './comments.ts';
import { companyAnalyticsSync, companyCommentsNext, companyDraftAnalyze, companyList, companyPostPublish, type CompanyMode } from './company.ts';
import { connectionsList, connectionsMark, connectionsSummary, isHalted, refuseWhileHalted } from './connections.ts';
import { LinkError, type Config, type Transport } from './core.ts';
import type { Desk } from './desk.ts';
import {
  claimDailyQuest, completeGuide, HERO_CLASSES, readGameState, readQuestBoard, recordGameEvent,
  recordProfileAudit, safeGameEvent, setHeroClass, type HeroClassId,
} from './game.ts';
import { runGates } from './gates.ts';
import { groupsCheck, groupsList, groupsMark } from './groups.ts';
import { peopleSuggest } from './grow.ts';
import { getGuide, listGuides } from './guides.ts';
import { buildHostRecipes } from './hosts.ts';
import { inboxMark, inboxNext } from './inbox.ts';
import { hostStoredAt, hostTransport } from './host.ts';
import { helperTransport, osStoredAt, refuseToken, tokenExpiry, type StoredAt } from './linkedin.ts';
import { publishPost } from './publish.ts';
import { NOTIFICATION_KINDS, NOTIFICATION_STATUSES, notificationsAdd, notificationsMark, notificationsNext } from './notifications.ts';
import { repliesMark, repliesNext } from './replies.ts';
import { API_VERSION } from './session.ts';
import { filesOf, readDoc, type Files } from './state.ts';
import { auditProfileCoherence, computeTopVoiceRadar } from './topvoice.ts';
import { appendOutcomeLedger, buildCompassPillars, buildTrollEncounter, extractHookshotUrls, readOutcomeLedger } from './ui-rpg.ts';

type Env = Record<string, string | undefined>;
interface UiContext { config: Config; env: Env; roots: string[]; storedAt: StoredAt; transport: Transport; csrfToken: string }
const MAX_BODY = 32_768;
const UI_ROOT = fileURLToPath(new URL('../ui', import.meta.url));
const UI_HTML = new URL('../ui/index.html', import.meta.url);
const BUNDLED_ASSETS = fileURLToPath(new URL('../ui/assets', import.meta.url));
const UI_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'";
const STATIC_UI_FILES = new Map<string, string>([
  ['/game.css', 'game.css'],
  ['/api.js', 'api.js'],
  ['/dom.js', 'dom.js'],
  ['/map.js', 'map.js'],
  ['/character-kit-audio.js', 'character-kit-audio.js'],
  ['/audio.js', 'audio.js'],
  ['/adventure1.js', 'adventure1.js'],
  ['/adventures23.js', 'adventures23.js'],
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

/** Lists allowed asset URLs under `roots` (`art/*.webp`, `meshy/*.webp`, `video/*.mp4`, optional `.glb`). */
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
  const halted = isHalted(env, config);
  const summary = safeRead(() => ({ loaded: true, ...connectionsSummary(config, env) }), { loaded: false, halted });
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
const LOCAL_HOST = /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i;
const SNAP_INT = new Set(['followers', 'impressions', 'clicks', 'reactions', 'comments', 'shares']);
const SNAP_STR: Record<string, number> = { period: 80, note: 400 };

const reqStr = (b: Record<string, unknown>, k: string, msg?: string): string => { if (typeof b[k] !== 'string' || !b[k].trim()) throw new LinkError(msg ?? `${k} is required.`, 400); return b[k].trim(); };
const optStr = (b: Record<string, unknown>, k: string): string | undefined => typeof b[k] === 'string' && b[k].trim() ? b[k].trim() : undefined;
const optBool = (b: Record<string, unknown>, k: string): boolean | undefined => typeof b[k] === 'boolean' ? b[k] : undefined;
const reqEnum = <T extends string>(val: unknown, allowed: readonly T[], label: string): T => { if (typeof val !== 'string' || !(allowed as readonly string[]).includes(val)) throw new LinkError(`${label} must be one of: ${allowed.join(', ')}.`, 400); return val as T; };
const optMode = (b: Record<string, unknown>): CompanyMode | undefined => b.mode !== undefined ? reqEnum(b.mode, ['guided', 'api'], 'mode') : undefined;
const clampInt = (raw: unknown, min: number, max: number, fallback: number): number => { if (raw === null || raw === undefined || raw === '') return fallback; const n = Number(raw); return Number.isInteger(n) ? Math.max(min, Math.min(max, n)) : fallback; };
const validCsrf = (header: string | string[] | undefined, expected: string): boolean => { if (typeof header !== 'string') return false; const [a, b] = [Buffer.from(header), Buffer.from(expected)]; return a.length === b.length && timingSafeEqual(a, b); };
const parseSnapshot = (raw: unknown): Parameters<typeof companyAnalyticsSync>[0]['snapshot'] => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new LinkError('snapshot must be an object.', 400);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (SNAP_INT.has(k)) { if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new LinkError(`snapshot.${k} must be a non-negative integer.`, 400); }
    else if (k === 'engagement_rate') { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) throw new LinkError('snapshot.engagement_rate must be 0 to 100.', 400); }
    else if (Object.hasOwn(SNAP_STR, k)) { if (typeof v !== 'string' || v.length > SNAP_STR[k]) throw new LinkError(`snapshot.${k} must be a string up to ${SNAP_STR[k]} chars.`, 400); }
    else throw new LinkError(`Unknown snapshot field "${k}".`, 400);
    out[k] = v;
  }
  return out as Parameters<typeof companyAnalyticsSync>[0]['snapshot'];
};

/** Handles POST HUD API requests, enforcing loopback Origin, Sec-Fetch-Site, CSRF token, and JSON Content-Type. */
async function handlePostApi(pathname: string, req: IncomingMessage, res: ServerResponse, ctx: UiContext): Promise<boolean> {
  if (!pathname.startsWith('/api/')) return false;
  const { config, env, transport, csrfToken } = ctx;
  if (req.headers.origin !== undefined && !LOCAL_ORIGIN.test(req.headers.origin)) throw new LinkError('Forbidden cross-origin POST request.', 403);
  if (req.headers['sec-fetch-site'] !== undefined && req.headers['sec-fetch-site'] !== 'same-origin') throw new LinkError('Forbidden cross-site POST request.', 403);
  if (!validCsrf(req.headers['x-linken-csrf'], csrfToken)) throw new LinkError('Forbidden: missing or invalid CSRF token.', 403);
  if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) throw new LinkError('Content-Type must be application/json.', 415);
  const b = await readJsonBody(req);
  const routes: Record<string, () => unknown | Promise<unknown>> = {
    '/api/analyze-post': () => handleAnalyzePost(b, config),
    '/api/analyze-comment': () => handleAnalyzeComment(b, filesOf(config)),
    '/api/hookshot': () => handleHookshot(b),
    '/api/post-log': () => handlePostLog(b, config),
    '/api/practice-dispatch': () => runPracticeRehearsal(b, config),
    '/api/game/act': () => handleGameAct(b, config),
    '/api/replies/mark': () => repliesMark({ id: reqStr(b, 'id'), action: reqEnum(b.action, ['done', 'skip', 'hide'], 'action') }, config),
    '/api/notifications/add': () => {
      const rawItems = Array.isArray(b.items) ? b.items : b.text !== undefined ? [b] : null;
      if (!rawItems || rawItems.length === 0) throw new LinkError('Provide 1 to 25 notifications in items.', 400);
      const items = rawItems.map((x) => {
        if (!x || typeof x !== 'object' || Array.isArray(x)) throw new LinkError('Each notification item must be an object.', 400);
        const row = x as Record<string, unknown>;
        return { kind: row.kind !== undefined ? reqEnum(row.kind, NOTIFICATION_KINDS, 'kind') : 'other', actor: optStr(row, 'actor'), text: reqStr(row, 'text', 'Notification text is required.'), url: optStr(row, 'url'), date: optStr(row, 'date') };
      });
      return notificationsAdd({ items }, config);
    },
    '/api/notifications/mark': () => notificationsMark({ id: reqStr(b, 'id'), action: reqEnum(b.action ?? b.status, ['done', 'skipped', 'snoozed'], 'action'), note: optStr(b, 'note') }, config),
    '/api/inbox/mark': () => inboxMark({ thread: reqStr(b, 'thread'), action: reqEnum(b.action, ['done', 'skip', 'spam'], 'action') }, config),
    '/api/connections/rate': () => {
      const action = reqEnum(b.action, ['keep', 'remove', 'removed', 'skipped', 'warning'], 'action');
      const url = optStr(b, 'url') ?? '';
      if (!url && action !== 'warning') throw new LinkError('url is required.', 400);
      return connectionsMark({ url, action, note: optStr(b, 'note') }, config, env);
    },
    '/api/company/analyze': () => companyDraftAnalyze({ text: reqStr(b, 'text', 'Draft text is required.'), company: optStr(b, 'company'), goal: optStr(b, 'goal'), pillars: Array.isArray(b.pillars) ? b.pillars.filter((p): p is string => typeof p === 'string') : undefined, hasMedia: optBool(b, 'hasMedia'), mode: optMode(b) }, config, env),
    '/api/company/comments': () => {
      refuseToken(env);
      const add = Array.isArray(b.add) ? b.add.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')).map((x) => ({ id: optStr(x, 'id'), post: optStr(x, 'post'), author_name: optStr(x, 'author_name'), text: reqStr(x, 'text', 'Comment text is required.'), link: optStr(x, 'link'), created_at: optStr(x, 'created_at') })) : undefined;
      return companyCommentsNext({ company: optStr(b, 'company'), post: optStr(b, 'post'), limit: b.limit !== undefined ? clampInt(b.limit, 1, 50, 10) : undefined, mode: optMode(b), add, mark_id: optStr(b, 'mark_id'), mark_action: b.mark_action !== undefined ? reqEnum(b.mark_action, ['done', 'skip', 'hide'], 'mark_action') : undefined }, config, transport, env);
    },
    '/api/groups/check': () => groupsCheck({ group: optStr(b, 'group'), mode: reqEnum(b.mode, ['request', 'member'], 'mode'), name: optStr(b, 'name'), headline: reqStr(b, 'headline'), company: optStr(b, 'company'), location: optStr(b, 'location'), note: optStr(b, 'note'), url: optStr(b, 'url'), mutuals: typeof b.mutuals === 'number' && Number.isInteger(b.mutuals) && b.mutuals >= 0 ? b.mutuals : undefined }, config, env),
    '/api/groups/mark': () => groupsMark({ group: reqStr(b, 'group'), mode: reqEnum(b.mode, ['request', 'member'], 'mode'), url: optStr(b, 'url'), action: reqEnum(b.action, ['approved', 'declined', 'removed', 'kept', 'skipped', 'warning'], 'action'), note: optStr(b, 'note') }, config, env),
    '/api/analytics/sync': () => {
      refuseToken(env);
      if (b.company !== undefined || b.urn !== undefined || b.snapshot !== undefined || b.mode !== undefined) {
        return companyAnalyticsSync({ company: optStr(b, 'company'), urn: optStr(b, 'urn'), post: optStr(b, 'post'), start: optStr(b, 'start'), end: optStr(b, 'end'), mode: optMode(b), snapshot: b.snapshot !== undefined ? parseSnapshot(b.snapshot) : undefined }, config, transport, env);
      }
      const metrics = Array.isArray(b.metrics) ? b.metrics.filter((m): m is PostMetric => typeof m === 'string' && (POST_METRICS as readonly string[]).includes(m)) : undefined;
      return analyticsSync({ post: optStr(b, 'post'), metrics, aggregation: b.aggregation !== undefined ? reqEnum(b.aggregation, ['TOTAL', 'DAILY'], 'aggregation') : undefined, start: optStr(b, 'start'), end: optStr(b, 'end'), title: optStr(b, 'title'), pillar: optStr(b, 'pillar'), includeFollowers: optBool(b, 'includeFollowers'), includeConnections: optBool(b, 'includeConnections'), recordOutcome: optBool(b, 'recordOutcome') }, config, transport);
    },
    '/api/publish': async () => {
      refuseToken(env); refuseWhileHalted(env, config);
      const input = { text: reqStr(b, 'text', 'Post text is required.'), media: optStr(b, 'media'), title: optStr(b, 'title'), visibility: b.visibility !== undefined ? reqEnum(b.visibility, ['PUBLIC', 'CONNECTIONS'], 'visibility') : 'PUBLIC' };
      const notes = await runGates(config.gates, `${config.gatePrefix}post_publish`, input, env);
      return { ...(await publishPost(input, config, transport)), ...notes };
    },
    '/api/company/publish': () => {
      refuseToken(env);
      const input = { text: reqStr(b, 'text', 'Post text is required.'), company: optStr(b, 'company'), urn: optStr(b, 'urn'), media: optStr(b, 'media'), mediaUrn: optStr(b, 'mediaUrn'), title: optStr(b, 'title'), mode: optMode(b) };
      const mediaStat = config.mediaStat ?? ((p: string) => stat(p).then((s) => (s.isFile() ? { size: s.size } : null), () => null));
      return companyPostPublish(input, config, transport, env, { mediaStat, beforePublish: async (inp) => { refuseWhileHalted(env, config); return runGates(config.gates, `${config.gatePrefix}company_post_publish`, inp, env); } });
    },
  };
  const handler = Object.hasOwn(routes, pathname) ? routes[pathname] : undefined;
  if (!handler) return false;
  sendJson(res, 200, await handler());
  return true;
}

/** Handles one HTTP request for the local HUD server. */
async function handleRequest(req: IncomingMessage, res: ServerResponse, ctx: UiContext): Promise<void> {
  if (!req.headers.host || !LOCAL_HOST.test(req.headers.host)) throw new LinkError('Forbidden invalid Host header.', 403);
  const { config, env, roots, storedAt, csrfToken } = ctx;
  const { pathname, searchParams } = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (req.method === 'GET') {
    if (pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': UI_CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
      res.end(readFileSync(UI_HTML, 'utf8').replace('</head>', `<meta name="linken-csrf" content="${csrfToken}">\n</head>`));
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
    if (pathname === '/api/replies') return sendJson(res, 200, safeRead(() => repliesNext({ limit: clampInt(searchParams.get('limit'), 1, 100, 20) }, config), { waiting: 0, untrusted: '', items: [] }));
    if (pathname === '/api/notifications') {
      const kind = searchParams.get('kind') ? reqEnum(searchParams.get('kind'), NOTIFICATION_KINDS, 'kind') : undefined;
      const status = searchParams.get('status') ? reqEnum(searchParams.get('status'), NOTIFICATION_STATUSES, 'status') : 'pending';
      return sendJson(res, 200, notificationsNext({ kind, status, limit: clampInt(searchParams.get('limit'), 1, 100, 20), offset: clampInt(searchParams.get('offset'), 0, 100_000, 0) }, config));
    }
    if (pathname === '/api/inbox') return sendJson(res, 200, safeRead(() => inboxNext({ limit: clampInt(searchParams.get('limit'), 1, 100, 20) }, config), { waiting: 0, untrusted: '', threads: [] }));
    if (pathname === '/api/connections') {
      const halted = isHalted(env, config);
      return sendJson(res, 200, safeRead(() => ({ loaded: true, halted, summary: connectionsSummary(config, env), ...connectionsList({ tier: searchParams.get('tier') || undefined, reason: searchParams.get('reason') || undefined, limit: clampInt(searchParams.get('limit'), 1, 100, 20), offset: clampInt(searchParams.get('offset'), 0, 100_000, 0) }, config) }), { loaded: false, halted, total: 0, rows: [] }));
    }
    if (pathname === '/api/company') return sendJson(res, 200, companyList(config, env));
    if (pathname === '/api/groups') return sendJson(res, 200, groupsList(config, env));
    if (pathname === '/api/analytics') return sendJson(res, 200, { snapshot: readDoc<Record<string, unknown>>(config, 'analytics-snapshot', () => ({})), outcomes: readOutcomeLedger(config), companyAnalytics: readDoc<Record<string, unknown>>(config, 'company-analytics', () => ({})) });
  }
  if (req.method === 'POST' && (await handlePostApi(pathname, req, res, ctx))) return;
  res.writeHead(404).end('Not found');
}

/** Starts the loopback-only Linken 3D Studio HUD HTTP server and resolves its base URL and `close()` handle. */
export async function startUiServer(options: {
  config: Config;
  env?: Env;
  port?: number;
  storedAt?: StoredAt;
  transport?: Transport;
}): Promise<{ url: string; close: () => Promise<void> }> {
  const env = options.env ?? process.env;
  const transport = options.transport ?? (options.config.host ? hostTransport(options.config.host, env) : helperTransport(options.config.helper, env));
  const storedAt = options.storedAt ?? (options.config.host ? hostStoredAt(options.config.host) : osStoredAt(env));
  const extraAssets = env.LINKEN_ASSETS_DIR ? [resolve(env.LINKEN_ASSETS_DIR)] : [];
  const roots = [...extraAssets, BUNDLED_ASSETS];
  const ctx: UiContext = { config: options.config, env, roots, storedAt, transport, csrfToken: randomBytes(24).toString('hex') };
  const server = createServer((req, res) => {
    void handleRequest(req, res, ctx).catch((err) => {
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
