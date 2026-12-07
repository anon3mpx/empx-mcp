// src/httpTransport.ts
//
// HTTP plumbing shared by every EmpX API call: a deadline per request, MCP
// cancellation, Retry-After parsing and the error types errors.ts classifies.
// Used by the V2 client (src/v2/http.ts), the server (cancellation) and errors.ts.
import { AsyncLocalStorage } from 'node:async_hooks';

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
    return await Promise.race([work, timeoutPromise, ...(cancelPromise ? [cancelPromise] : [])]);
  } finally {
    if (timer) clearTimeout(timer);
    for (const off of listeners) off();
  }
}
