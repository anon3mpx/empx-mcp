import { AsyncLocalStorage } from 'node:async_hooks';
import type { EmpxMcpConfig } from './config.js';
import { authHeaders } from './auth.js';

export const DEFAULT_HTTP_TIMEOUT_MS = 30_000;

const requestAbort = new AsyncLocalStorage<AbortSignal>();

export function runWithAbortSignal<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  return requestAbort.run(signal, fn);
}

export class PartnerApiError extends Error {
  constructor(public readonly status: number, public readonly body: unknown) {
    super(`Partner API returned ${status}: ${JSON.stringify(body)}`);
  }
}

/** Reads the response body WITHOUT assuming it is JSON.
 *
 *  The old code called `res.json()` unconditionally. When the Partner API is
 *  not mounted, Express answers with an HTML 404 page, so the agent received:
 *      Unexpected token '<', "<!DOCTYPE "... is not valid JSON
 *  which says nothing about what actually happened.
 *
 *  A 404 specifically gets an actionable message, because it has exactly one
 *  cause worth naming: ENABLE_PARTNER_API defaults to false
 *  (empx-cross-bridge runtime.ts:146) and the router is never attached. The
 *  URL in that message is the `/partner/v1` URL that was actually fetched. */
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

  if (res.status === 404) {
    throw new PartnerApiError(
      404,
      `The EmpX Partner API is not mounted at ${url}. This is a server configuration state, ` +
      'not a problem with your request: ENABLE_PARTNER_API defaults to false, so /partner/* ' +
      'routes are never attached. Single-chain tools and the public quote endpoint are ' +
      'unaffected. Ask the operator to enable it.',
    );
  }
  throw new PartnerApiError(res.status, parsed);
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
        if (parent?.aborted) throw new Error(`Request cancelled: ${url}`);
        if (ctrl.signal.aborted) throw new Error(`Request timed out after ${timeoutMs}ms: ${url}`);
        throw err;
      });
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ctrl.abort();
        reject(new Error(`Request timed out after ${timeoutMs}ms: ${url}`));
      }, timeoutMs);
    });
    const cancelPromise = parent
      ? new Promise<never>((_, reject) => {
          const fail = () => reject(new Error(`Request cancelled: ${url}`));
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
