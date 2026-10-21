// src/v2/http.ts
//
// Transport for the V2 API. Differences from the V1 Partner client, all from
// empx-core/docs/integrators/openapi.yaml: no /partner/v1 prefix (paths are
// /v2/...), an `x-api-key` header, an `Idempotency-Key` header on money-moving
// calls and an `x-request-id` header on every call (echoed back; quote it to
// support). Mirrors the headers of empx-core/server/packages/sdk/src/http.ts.
//
// No retries here: a failure is reported with `retryable` and `retryAfterMs` and
// the agent decides. Writes carry an Idempotency-Key, so repeating one is safe.
import { randomUUID } from 'node:crypto';
import type { EmpxMcpConfig } from '../config.js';
import { EmpxToolError } from '../errors.js';
import { fetchWithDeadline, parseRetryAfter } from '../partnerApiClient.js';
import { V2ApiError } from './apiError.js';

export interface V2Request {
  body?: unknown;
  /** Required by the API on commit, order, basket plan and begin. Pattern ^[A-Za-z0-9_.:-]{8,128}$. */
  idempotencyKey?: string;
  requestId?: string;
}

export interface V2Http {
  request<T>(method: 'GET' | 'POST', path: string, opts?: V2Request): Promise<T>;
}

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;

export function assertIdempotencyKey(key: string): string {
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new EmpxToolError(
      'INVALID_ARGUMENTS',
      'idempotencyKey must be 8-128 characters from A-Z a-z 0-9 _ . : -',
    );
  }
  return key;
}

export function v2Url(config: EmpxMcpConfig, path: string): string {
  if (!config.v2BaseUrl) {
    throw new EmpxToolError(
      'V2_NOT_CONFIGURED',
      'The V2 API is not configured: set EMPX_API_MODE=v2 and EMPX_V2_API_URL.',
    );
  }
  return `${config.v2BaseUrl.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
}

export function createV2Http(config: EmpxMcpConfig): V2Http {
  return {
    async request<T>(method: 'GET' | 'POST', path: string, opts: V2Request = {}): Promise<T> {
      const url = v2Url(config, path);
      const headers: Record<string, string> = {
        accept: 'application/json',
        'x-api-key': config.apiKey,
        'x-request-id': opts.requestId ?? randomUUID(),
      };
      if (opts.body !== undefined) headers['content-type'] = 'application/json';
      if (opts.idempotencyKey) headers['Idempotency-Key'] = assertIdempotencyKey(opts.idempotencyKey);
      return fetchWithDeadline(
        url,
        { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) },
        (res) => readV2Body<T>(res, url),
        config.httpTimeoutMs,
      );
    },
  };
}

async function readV2Body<T>(res: Response, url: string): Promise<T> {
  const raw = await res.text();
  let parsed: unknown;
  let isJson = true;
  try { parsed = raw ? JSON.parse(raw) : undefined; } catch { isJson = false; parsed = raw; }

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
      false, undefined, retryAfterMs, requestId,
    );
  }
  const e = (parsed as { error?: { code?: unknown; message?: unknown; retryable?: unknown; details?: unknown } } | undefined)?.error;
  const details = e?.details && typeof e.details === 'object' && !Array.isArray(e.details)
    ? e.details as Record<string, unknown>
    : undefined;
  throw new V2ApiError(
    res.status,
    typeof e?.code === 'string' ? e.code : `HTTP_${res.status}`,
    typeof e?.message === 'string' ? e.message : `HTTP ${res.status}`,
    e?.retryable === true,
    details, retryAfterMs, requestId,
  );
}
