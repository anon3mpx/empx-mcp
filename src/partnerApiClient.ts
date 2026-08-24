import type { EmpxMcpConfig } from './config.js';
import { authHeaders } from './auth.js';

export class PartnerApiError extends Error {
  constructor(public readonly status: number, public readonly body: unknown) {
    super(`Partner API returned ${status}: ${JSON.stringify(body)}`);
  }
}

export async function partnerApiPost(
  config: EmpxMcpConfig,
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const res = await fetch(partnerApiUrl(config, path), {
    method: 'POST',
    headers: { ...authHeaders(config), ...headers },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new PartnerApiError(res.status, json);
  return json;
}

export async function partnerApiGet(
  config: EmpxMcpConfig,
  path: string,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const res = await fetch(partnerApiUrl(config, path), {
    method: 'GET',
    headers: { ...authHeaders(config), ...headers },
  });
  const json = await res.json();
  if (!res.ok) throw new PartnerApiError(res.status, json);
  return json;
}

function partnerApiUrl(config: EmpxMcpConfig, path: string): string {
  const base = config.apiBaseUrl.replace(/\/+$/, '');
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${base}/partner/v1${suffix}`;
}
