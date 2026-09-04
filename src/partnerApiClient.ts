import type { EmpxMcpConfig } from './config.js';
import { authHeaders } from './auth.js';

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

export async function partnerApiPost(
  config: EmpxMcpConfig,
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const url = partnerApiUrl(config, path);
  const res = await fetch(url, {
    method: 'POST',
    headers: { ...authHeaders(config), ...headers },
    body: JSON.stringify(body),
  });
  return readBody(res, url);
}

export async function partnerApiGet(
  config: EmpxMcpConfig,
  path: string,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const url = partnerApiUrl(config, path);
  const res = await fetch(url, {
    method: 'GET',
    headers: { ...authHeaders(config), ...headers },
  });
  return readBody(res, url);
}

function partnerApiUrl(config: EmpxMcpConfig, path: string): string {
  const base = config.apiBaseUrl.replace(/\/+$/, '');
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${base}/partner/v1${suffix}`;
}
