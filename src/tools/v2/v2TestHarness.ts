// Shared fetch recorder for the V2 tool tests: routes by "METHOD /path", records every call.
import { NOW } from '../../v2/testFixtures.js';

export interface Call {
  url: string;
  path: string;
  method: string;
  headers: Record<string, string>;
  body?: any;
}
type Reply = { status?: number; body: unknown };

export function installV2Fetch(routes: Record<string, Reply | ((c: Call) => Reply)>) {
  const calls: Call[] = [];
  const realFetch = globalThis.fetch;
  const realNow = Date.now;
  Date.now = () => (NOW - 100) * 1000;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input));
    const c: Call = {
      url: String(input),
      path: u.pathname,
      method: String(init?.method ?? 'GET'),
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(c);
    const r = routes[`${c.method} ${c.path}`];
    if (!r)
      return new Response(
        JSON.stringify({ error: { code: 'NOT_FOUND', message: `no route ${c.method} ${c.path}`, retryable: false } }),
        { status: 404, headers: { 'content-type': 'application/json' } },
      );
    const reply = typeof r === 'function' ? r(c) : r;
    return new Response(JSON.stringify(reply.body), {
      status: reply.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = realFetch;
      Date.now = realNow;
    },
  };
}
