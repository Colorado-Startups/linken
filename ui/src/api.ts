// SPDX-License-Identifier: Apache-2.0
// Typed HUD /api/* client with CSRF token header and Worker 202 queued-write support.
export interface QueuedWriteResponse { queued: true; id?: string; status?: string; message?: string; [key: string]: unknown }
export type HudWriteResult<T = Record<string, unknown>> = T | QueuedWriteResponse;
export class ApiError extends Error {
  status: number; code: string | undefined;
  constructor(message: string, status: number, code?: string) { super(message); this.status = status; this.code = code; }
}
export const getCsrfToken = (): string => typeof document === 'undefined' ? '' : (document.querySelector('meta[name="linken-csrf"]')?.getAttribute('content')?.trim() ?? '');
export const isQueuedWrite = (v: unknown): v is QueuedWriteResponse => Boolean(v && typeof v === 'object' && (v as Record<string, unknown>).queued === true);

export async function requestJson<T = Record<string, unknown>>(url: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (!headers.has('accept')) headers.set('accept', 'application/json');
  if (method !== 'GET' && method !== 'HEAD') {
    if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    const csrf = getCsrfToken();
    if (csrf && !headers.has('x-linken-csrf')) headers.set('x-linken-csrf', csrf);
  }
  const desktopApi = typeof window !== 'undefined'
    ? (window as unknown as { __LINKEN_DESKTOP_API__?: (u: string, i: { method: string; body?: string }) => Promise<{ status: number; data: unknown }> }).__LINKEN_DESKTOP_API__
    : undefined;
  if (desktopApi && url.startsWith('/api/')) {
    const out = await desktopApi(url, { method, body: typeof init.body === 'string' ? init.body : undefined });
    const data = (out?.data && typeof out.data === 'object' ? out.data : {}) as Record<string, unknown>;
    if (out.status >= 400) throw new ApiError(typeof data.error === 'string' ? data.error : `Request failed (${out.status})`, out.status, typeof data.code === 'string' ? data.code : undefined);
    return data as T;
  }
  const res = await fetch(url, { ...init, method, headers });
  const raw = await res.text();
  let data: Record<string, unknown> = {};
  if (raw) { try { data = JSON.parse(raw) as Record<string, unknown>; } catch { data = {}; } }
  if (!res.ok) throw new ApiError(typeof data.error === 'string' ? data.error : `Request failed (${res.status})`, res.status, typeof data.code === 'string' ? data.code : undefined);
  return data as T;
}

export const getJson = <T = Record<string, unknown>>(url: string): Promise<T> => requestJson<T>(url);
export const postJson = <T = Record<string, unknown>>(url: string, body: unknown = {}): Promise<T> => requestJson<T>(url, { method: 'POST', body: JSON.stringify(body) });
