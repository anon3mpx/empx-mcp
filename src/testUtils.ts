import type { EmpxMcpConfig } from './config.js';

export interface FetchCall {
  url: string;
  init?: RequestInit;
  body?: Record<string, unknown>;
}

export function testConfig(overrides: Partial<EmpxMcpConfig> = {}): EmpxMcpConfig {
  return {
    apiKey: 'cross-chain_test',
    apiBaseUrl: 'https://partners.example',
    rpcMode: 'public',
    httpTimeoutMs: 30_000,
    ...overrides,
  };
}

export function installFetchRecorder(responseBody: unknown = { ok: true }): FetchCall[] {
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string'
      ? JSON.parse(init.body) as Record<string, unknown>
      : undefined;
    calls.push({ url: String(input), init, body });
    return new Response(JSON.stringify(responseBody), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return calls;
}
