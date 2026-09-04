import assert from 'node:assert/strict';
import test from 'node:test';

import { PartnerApiError, partnerApiPost } from './partnerApiClient.js';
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
