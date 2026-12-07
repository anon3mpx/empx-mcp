import assert from 'node:assert/strict';
import test from 'node:test';

import { fetchWithDeadline, runWithAbortSignal } from './httpTransport.js';

const URL_ = 'https://v2.example/v2/quote';
const json = (res: Response) => res.json();

test('fetchWithDeadline times out hanging backend calls', async () => {
  globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
  await assert.rejects(() => fetchWithDeadline(URL_, { method: 'POST' }, json, 20), /timed out after 20ms/);
});

test('fetchWithDeadline aborts when the MCP request is cancelled', async () => {
  globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
  const ctrl = new AbortController();
  const pending = runWithAbortSignal(ctrl.signal, () => fetchWithDeadline(URL_, { method: 'POST' }, json, 5_000));
  ctrl.abort();
  await assert.rejects(pending, /Request cancelled/);
});

function installHeadersThenStall(): { signal?: AbortSignal } {
  const seen: { signal?: AbortSignal } = {};
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    seen.signal = init?.signal ?? undefined;
    const stream = new ReadableStream({
      start(controller) {
        const fail = () => {
          try {
            controller.error(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          } catch {
            /* already closed */
          }
        };
        if (init?.signal?.aborted) fail();
        else init?.signal?.addEventListener('abort', fail, { once: true });
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return seen;
}

test('fetchWithDeadline times out when headers arrive but the body stalls', async () => {
  const seen = installHeadersThenStall();
  await assert.rejects(() => fetchWithDeadline(URL_, { method: 'POST' }, json, 20), /timed out after 20ms/);
  assert.equal(seen.signal?.aborted, true);
});

test('fetchWithDeadline cancels when headers arrive but the body stalls', async () => {
  const seen = installHeadersThenStall();
  const ctrl = new AbortController();
  const pending = runWithAbortSignal(ctrl.signal, () => fetchWithDeadline(URL_, { method: 'POST' }, json, 5_000));
  while (!seen.signal) await new Promise((resolve) => setImmediate(resolve));
  ctrl.abort();
  await assert.rejects(pending, /Request cancelled/);
  assert.equal(seen.signal?.aborted, true);
});
