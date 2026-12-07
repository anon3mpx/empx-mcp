// src/v2/http.ts
//
// Transport for the V2 API, per empx-core/docs/integrators/openapi.yaml: paths
// are /v2/..., with an `x-api-key` header, an `Idempotency-Key` header on
// money-moving calls and an `x-request-id` header on every call (echoed back;
// quote it to support). Mirrors the headers of empx-core/server/packages/sdk/src/http.ts.
//
// No retries here: a failure is reported with `retryable` and `retryAfterMs` and
// the agent decides. Writes carry an Idempotency-Key, so repeating one is safe.
import { randomUUID } from 'node:crypto';
import type { EmpxMcpConfig } from '../../config/config.js';
import { EmpxToolError } from '../../runtime/errors.js';
import { fetchWithDeadline, parseRetryAfter } from '../../runtime/httpTransport.js';
import { V2ApiError } from '../domain/apiError.js';
import { X402_HEADERS, buildX402PaymentSignature } from './x402Auth.js';

export interface V2StreamOptions {
  /** Called for intermediate SSE events (`partial`, `status`, etc.). Heartbeat `ping` events are ignored. */
  onEvent?: (event: Record<string, unknown>) => void;
  /** Optional override for long-running streams (defaults to config.httpTimeoutMs). */
  timeoutMs?: number;
}

export interface V2Request {
  body?: unknown;
  /** Required by the API on commit, order, basket plan and begin. Pattern ^[A-Za-z0-9_.:-]{8,128}$. */
  idempotencyKey?: string;
  requestId?: string;
  /** When set, sends Accept: text/event-stream and reads SSE frames until `{ type: 'result' }` or `{ type: 'error' }`. Falls back to JSON when the server answers application/json. */
  stream?: V2StreamOptions;
}

export interface V2Http {
  request<T>(method: 'GET' | 'POST' | 'DELETE', path: string, opts?: V2Request): Promise<T>;
}

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;

export function assertIdempotencyKey(key: string): string {
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new EmpxToolError('INVALID_ARGUMENTS', 'idempotencyKey must be 8-128 characters from A-Z a-z 0-9 _ . : -');
  }
  return key;
}

export function v2Url(config: EmpxMcpConfig, path: string): string {
  if (!config.v2BaseUrl) {
    throw new EmpxToolError('V2_NOT_CONFIGURED', 'The V2 API is not configured: set EMPX_V2_API_URL.');
  }
  return `${config.v2BaseUrl.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
}

export function createV2Http(config: EmpxMcpConfig): V2Http {
  return {
    async request<T>(method: 'GET' | 'POST' | 'DELETE', path: string, opts: V2Request = {}): Promise<T> {
      const url = v2Url(config, path);
      const headers: Record<string, string> = {
        accept: opts.stream ? 'text/event-stream, application/json' : 'application/json',
        ...(config.apiKey ? { 'x-api-key': config.apiKey } : {}),
        'x-request-id': opts.requestId ?? randomUUID(),
      };
      if (opts.body !== undefined) headers['content-type'] = 'application/json';
      if (opts.idempotencyKey !== undefined) {
        if (path.startsWith('/v2/ramp/')) {
          if (opts.idempotencyKey.length < 1 || opts.idempotencyKey.length > 128)
            throw new EmpxToolError('INVALID_ARGUMENTS', 'Ramp idempotencyKey must be 1-128 characters.');
          headers['Idempotency-Key'] = opts.idempotencyKey;
        } else headers['Idempotency-Key'] = assertIdempotencyKey(opts.idempotencyKey);
      }
      const bodyStr = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
      const timeoutMs = opts.stream?.timeoutMs ?? config.httpTimeoutMs;
      const consume = (res: Response) =>
        opts.stream ? readV2StreamOrJson<T>(res, url, opts.stream) : readV2Body<T>(res, url);

      if (config.x402Api && !config.apiKey) {
        const first = await fetchWithDeadline<{ kind: 'ok'; result: T } | { kind: 'pay'; required: string }>(
          url,
          { method, headers, redirect: 'manual', ...(bodyStr !== undefined ? { body: bodyStr } : {}) },
          async (res) => {
            if (res.status >= 300 && res.status < 400) {
              throw new EmpxToolError('X402_PAYMENT_REFUSED', 'Redirects are never followed for x402 API calls.');
            }
            if (res.status === 402) {
              const required = res.headers.get(X402_HEADERS.required);
              if (required) return { kind: 'pay', required };
            }
            return { kind: 'ok', result: await consume(res) };
          },
          timeoutMs,
        );
        if (first.kind === 'ok') return first.result;
        const paymentSignature = await buildX402PaymentSignature(config.x402Api, url, first.required);
        return fetchWithDeadline(
          url,
          {
            method,
            redirect: 'manual',
            headers: { ...headers, [X402_HEADERS.signature]: paymentSignature },
            ...(bodyStr !== undefined ? { body: bodyStr } : {}),
          },
          (res) => {
            if (res.status >= 300 && res.status < 400) {
              throw new EmpxToolError('X402_PAYMENT_REFUSED', 'Redirects are never followed for x402 API calls.');
            }
            return consume(res);
          },
          timeoutMs,
        );
      }

      return fetchWithDeadline(
        url,
        { method, headers, ...(bodyStr !== undefined ? { body: bodyStr } : {}) },
        consume,
        timeoutMs,
      );
    },
  };
}

async function readV2Body<T>(res: Response, url: string): Promise<T> {
  const raw = await res.text();
  let parsed: unknown;
  let isJson = true;
  try {
    parsed = raw ? JSON.parse(raw) : undefined;
  } catch {
    isJson = false;
    parsed = raw;
  }

  if (res.ok) {
    if (!isJson) {
      throw new EmpxToolError(
        'INVALID_RESPONSE',
        `Expected JSON from ${url} but got ${res.headers.get('content-type') ?? 'unknown content-type'}: ${raw.slice(0, 200)}`,
      );
    }
    return parsed as T;
  }

  const requestId = res.headers.get('x-request-id') ?? undefined;
  const retryAfterMs = parseRetryAfter(res.headers.get('retry-after'));
  if (!isJson) {
    const missing = res.status === 404;
    throw new V2ApiError(
      res.status,
      missing ? 'ENDPOINT_NOT_AVAILABLE' : `HTTP_${res.status}`,
      missing
        ? `No V2 API route answers at ${url}. Check EMPX_V2_API_URL; retrying will not help.`
        : raw.slice(0, 200) || `HTTP ${res.status}`,
      false,
      undefined,
      retryAfterMs,
      requestId,
    );
  }
  const e = (
    parsed as { error?: { code?: unknown; message?: unknown; retryable?: unknown; details?: unknown } } | undefined
  )?.error;
  const details =
    e?.details && typeof e.details === 'object' && !Array.isArray(e.details)
      ? (e.details as Record<string, unknown>)
      : undefined;
  throw new V2ApiError(
    res.status,
    typeof e?.code === 'string' ? e.code : `HTTP_${res.status}`,
    typeof e?.message === 'string' ? e.message : `HTTP ${res.status}`,
    e?.retryable === true,
    details,
    retryAfterMs,
    requestId,
  );
}

async function readV2StreamOrJson<T>(res: Response, url: string, stream: V2StreamOptions): Promise<T> {
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!res.ok || !ct.includes('text/event-stream')) {
    return readV2Body<T>(res, url);
  }
  const requestId = res.headers.get('x-request-id') ?? undefined;
  const reader = res.body?.getReader();
  if (!reader) {
    throw new EmpxToolError('INVALID_RESPONSE', `Empty SSE stream from ${url}.`);
  }
  const decoder = new TextDecoder();
  let buf = '';

  const processFrame = (frame: string): { done: true; value: T } | { done: false } => {
    const dataLines = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart());
    if (dataLines.length === 0) return { done: false };
    const raw = dataLines.join('\n').trim();
    if (!raw) return { done: false };
    let ev: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { done: false };
      ev = parsed as Record<string, unknown>;
    } catch {
      throw new EmpxToolError('INVALID_RESPONSE', `Malformed SSE JSON event from ${url}: ${raw.slice(0, 200)}`);
    }
    if (ev.type === 'ping') return { done: false };
    if (ev.type === 'result') {
      const { type: _type, ...rest } = ev;
      return { done: true, value: rest as T };
    }
    if (ev.type === 'error') {
      const status = typeof ev.status === 'number' ? ev.status : 500;
      const err = (ev.error && typeof ev.error === 'object' ? ev.error : {}) as {
        code?: unknown;
        message?: unknown;
        retryable?: unknown;
        details?: unknown;
      };
      const details =
        err.details && typeof err.details === 'object' && !Array.isArray(err.details)
          ? (err.details as Record<string, unknown>)
          : undefined;
      throw new V2ApiError(
        status,
        typeof err.code === 'string' ? err.code : `HTTP_${status}`,
        typeof err.message === 'string' ? err.message : `HTTP ${status}`,
        err.retryable === true,
        details,
        undefined,
        requestId,
      );
    }
    stream.onEvent?.(ev);
    return { done: false };
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value) buf += decoder.decode(value, { stream: !done });
      let sep: number;
      while ((sep = buf.search(/\r?\n\r?\n/)) !== -1) {
        const frame = buf.slice(0, sep);
        buf = buf.slice(sep + (buf[sep] === '\r' ? 4 : 2));
        const resFrame = processFrame(frame);
        if (resFrame.done) {
          await reader.cancel().catch(() => undefined);
          return resFrame.value;
        }
      }
      if (done) {
        if (buf.trim()) {
          const resFrame = processFrame(buf);
          if (resFrame.done) return resFrame.value;
        }
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  throw new EmpxToolError('INVALID_RESPONSE', `SSE stream from ${url} closed without a result event.`);
}
