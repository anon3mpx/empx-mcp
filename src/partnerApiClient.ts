import { AsyncLocalStorage } from 'node:async_hooks';
import type { EmpxMcpConfig } from './config.js';
import { authHeaders } from './auth.js';

export const DEFAULT_HTTP_TIMEOUT_MS = 30_000;

const requestAbort = new AsyncLocalStorage<AbortSignal>();

export function runWithAbortSignal<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  return requestAbort.run(signal, fn);
}

/** Non-2xx from an EmpX HTTP API. `retryAfterMs` comes from Retry-After when
 *  the backend sends one (429 / 503). errors.ts classifies these. */
export class HttpApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body: unknown,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export class PartnerApiError extends HttpApiError {
  constructor(status: number, body: unknown, retryAfterMs?: number) {
    super(`Partner API returned ${status}: ${JSON.stringify(body)}`, status, body, retryAfterMs);
  }
}

/** Public StatusAPI (/intent/:id/:action). Same shape, different service. */
export class StatusApiError extends HttpApiError {}

export class RequestTimeoutError extends Error {}
export class RequestCancelledError extends Error {}

/** Retry-After is either delta-seconds or an HTTP-date (RFC 9110 10.2.3). */
export function parseRetryAfter(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** Reads the response body WITHOUT assuming it is JSON.
 *
 *  The old code called `res.json()` unconditionally. When the Partner API is
 *  not mounted, Express answers with an HTML 404 page, so the agent received:
 *      Unexpected token '<', "<!DOCTYPE "... is not valid JSON
 *  which says nothing about what actually happened.
 *
 *  A NON-JSON 404 means no route matched at all, and from one response the
 *  client cannot tell which of two causes it is:
 *    - this endpoint is not deployed on this host yet. Observed 2026-09-24 on
 *      partners.crosschain.empx.io: /basket/{id}/status returned an HTML 404
 *      with an unregistered key and a JSON BASKET_NOT_FOUND with a valid one
 *      a few hours later, so an HTML 404 is not proof the route is missing;
 *    - the Partner API is off entirely (ENABLE_PARTNER_API defaults to false,
 *      so no /partner/* route is attached).
 *  The message names both rather than guessing. A JSON 404 is a real answer
 *  from a mounted route (e.g. {"error":"NOT_FOUND"} for an unknown intent) and
 *  passes through untouched. The URL is the one actually fetched. */
async function readBody(res: Response, url: string): Promise<unknown> {
  const raw = await res.text();
  let parsed: unknown = raw;
  try { parsed = JSON.parse(raw); } catch { /* keep the raw text */ }

  if (res.ok) {
    if (typeof parsed === 'string') {
      throw new Error(`Expected JSON from ${url} but got ${res.headers.get('content-type') ?? 'unknown content-type'}: ${raw.slice(0, 200)}`);
    }
    return parsed;
  }

  if (res.status === 404 && typeof parsed === 'string') {
    throw new PartnerApiError(
      404,
      `No EmpX API route answers at ${url}. This is not a problem with your request, and ` +
      'retrying will not help. Either this endpoint is not deployed on this host yet, or the ' +
      'Partner API is not enabled there at all (ENABLE_PARTNER_API=false). Tools backed by ' +
      'the local SDK are unaffected. Ask the operator which it is.',
    );
  }
  throw new PartnerApiError(res.status, parsed, parseRetryAfter(res.headers.get('retry-after')));
}

export async function fetchWithDeadline<T>(
  url: string,
  init: RequestInit,
  consume: (res: Response) => Promise<T>,
  timeoutMs: number = DEFAULT_HTTP_TIMEOUT_MS,
): Promise<T> {
  const parent = requestAbort.getStore();
  const ctrl = new AbortController();
  const listeners: Array<() => void> = [];
  const onParentAbort = () => ctrl.abort();
  if (parent) {
    if (parent.aborted) ctrl.abort();
    else {
      parent.addEventListener('abort', onParentAbort, { once: true });
      listeners.push(() => parent.removeEventListener('abort', onParentAbort));
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = fetch(url, { ...init, signal: ctrl.signal })
      .then((res) => consume(res))
      .catch((err: unknown) => {
        if (parent?.aborted) throw new RequestCancelledError(`Request cancelled: ${url}`);
        if (ctrl.signal.aborted) throw new RequestTimeoutError(`Request timed out after ${timeoutMs}ms: ${url}`);
        throw err;
      });
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ctrl.abort();
        reject(new RequestTimeoutError(`Request timed out after ${timeoutMs}ms: ${url}`));
      }, timeoutMs);
    });
    const cancelPromise = parent
      ? new Promise<never>((_, reject) => {
          const fail = () => reject(new RequestCancelledError(`Request cancelled: ${url}`));
          if (parent.aborted) fail();
          else {
            parent.addEventListener('abort', fail, { once: true });
            listeners.push(() => parent.removeEventListener('abort', fail));
          }
        })
      : undefined;
    return await Promise.race([
      work,
      timeoutPromise,
      ...(cancelPromise ? [cancelPromise] : []),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    for (const off of listeners) off();
  }
}

export async function partnerApiPost(
  config: EmpxMcpConfig,
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const url = partnerApiUrl(config, path);
  return fetchWithDeadline(
    url,
    {
      method: 'POST',
      headers: { ...authHeaders(config), ...headers },
      body: JSON.stringify(body),
    },
    (res) => readBody(res, url),
    config.httpTimeoutMs,
  );
}

export async function partnerApiGet(
  config: EmpxMcpConfig,
  path: string,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const url = partnerApiUrl(config, path);
  return fetchWithDeadline(
    url,
    {
      method: 'GET',
      headers: { ...authHeaders(config), ...headers },
    },
    (res) => readBody(res, url),
    config.httpTimeoutMs,
  );
}

function partnerApiUrl(config: EmpxMcpConfig, path: string): string {
  const base = config.apiBaseUrl.replace(/\/+$/, '');
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${base}/partner/v1${suffix}`;
}
