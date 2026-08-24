import assert from 'node:assert/strict';
import test from 'node:test';

import { partnerApiPost } from './partnerApiClient.js';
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
