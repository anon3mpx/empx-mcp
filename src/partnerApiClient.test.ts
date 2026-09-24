import assert from 'node:assert/strict';
import test from 'node:test';

import { PartnerApiError, partnerApiPost, runWithAbortSignal } from './partnerApiClient.js';
import { installFetchRecorder, testConfig } from './testUtils.js';

test('partnerApiPost targets the versioned cross-chain Partner API and forwards extra headers', async () => {
  const calls = installFetchRecorder();

  await partnerApiPost(
    testConfig(),
    '/basket/bkt_123/plan',
    { basketId: 'bkt_123' },
    { 'idempotency-key': 'idem-1' },
  );

  assert.equal(calls[0]?.url, 'https://partners.example/partner/v1/basket/bkt_123/plan');
  assert.equal(calls[0]?.init?.method, 'POST');
  assert.equal((calls[0]?.init?.headers as Record<string, string>)['idempotency-key'], 'idem-1');
});

test('partnerApiPost does not crash on HTML 404 and names the fetched /partner/v1 URL', async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    return new Response('<!DOCTYPE html><html>Not Found</html>', {
      status: 404,
      headers: { 'content-type': 'text/html' },
    });
  }) as typeof fetch;

  await assert.rejects(
    () => partnerApiPost(testConfig(), '/quote', { tokenIn: '0x1' }),
    (err: unknown) => {
      assert.ok(err instanceof PartnerApiError);
      assert.equal(err.status, 404);
      assert.match(String(err.body), /https:\/\/partners\.example\/partner\/v1\/quote/);
      return true;
    },
  );
});

test('partnerApiPost times out hanging backend calls', async () => {
  globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;

  await assert.rejects(
    () => partnerApiPost(testConfig({ httpTimeoutMs: 20 }), '/quote', { tokenIn: '0x1' }),
    /timed out after 20ms/,
  );
});

test('partnerApiPost aborts when the MCP request is cancelled', async () => {
  globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
  const ctrl = new AbortController();

  const pending = runWithAbortSignal(ctrl.signal, () =>
    partnerApiPost(testConfig({ httpTimeoutMs: 5_000 }), '/quote', { tokenIn: '0x1' }),
  );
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
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return seen;
}

test('partnerApiPost times out when headers arrive but the body stalls', async () => {
  const seen = installHeadersThenStall();

  await assert.rejects(
    () => partnerApiPost(testConfig({ httpTimeoutMs: 20 }), '/quote', { tokenIn: '0x1' }),
    /timed out after 20ms/,
  );
  assert.equal(seen.signal?.aborted, true);
});

test('partnerApiPost cancels when headers arrive but the body stalls', async () => {
  const seen = installHeadersThenStall();
  const ctrl = new AbortController();

  const pending = runWithAbortSignal(ctrl.signal, () =>
    partnerApiPost(testConfig({ httpTimeoutMs: 5_000 }), '/quote', { tokenIn: '0x1' }),
  );
  while (!seen.signal) await new Promise((resolve) => setImmediate(resolve));
  ctrl.abort();

  await assert.rejects(pending, /Request cancelled/);
  assert.equal(seen.signal?.aborted, true);
});

test('a JSON 404 from a mounted route passes through as a real not-found', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'NOT_FOUND' }), {
    status: 404,
    headers: { 'content-type': 'application/json' },
  })) as typeof fetch;

  await assert.rejects(
    () => partnerApiPost(testConfig(), '/intent/0xabc', {}),
    (err: unknown) => {
      assert.ok(err instanceof PartnerApiError);
      assert.deepEqual(err.body, { error: 'NOT_FOUND' });
      return true;
    },
  );
});

test('an HTML 404 names both possible causes instead of guessing', async () => {
  globalThis.fetch = (async () => new Response('<!DOCTYPE html>', { status: 404 })) as typeof fetch;
  await assert.rejects(
    () => partnerApiPost(testConfig(), '/basket/x/status', {}),
    (err: unknown) => {
      assert.ok(err instanceof PartnerApiError);
      assert.match(String(err.body), /not deployed on this host yet/);
      assert.match(String(err.body), /ENABLE_PARTNER_API=false/);
      return true;
    },
  );
});
