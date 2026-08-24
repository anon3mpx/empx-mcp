import assert from 'node:assert/strict';
import test from 'node:test';

import {
  handleBasketCapabilities,
  handleBasketLegRetry,
  handleBasketLegSubmitted,
  handleBasketStatus,
  handleExecuteBasket,
} from './executeBasket.js';
import { installFetchRecorder, testConfig } from '../testUtils.js';

test('executeBasket creates a plan through the basketId route without replacement basket payloads', async () => {
  const calls = installFetchRecorder();

  await handleExecuteBasket(testConfig({ agentId: 'agent-1' }), {
    basketId: 'bkt_123',
    expectedQuoteVersion: 2,
    idempotencyKey: 'idem-plan',
    mode: 'sequential',
    acknowledgeSkippedLegIds: ['leg-skip'],
    basket: { mode: 'multi-to-one' },
  });

  assert.equal(calls[0]?.url, 'https://partners.example/partner/v1/basket/bkt_123/plan');
  assert.equal((calls[0]?.init?.headers as Record<string, string>)['idempotency-key'], 'idem-plan');
  assert.deepEqual(calls[0]?.body, {
    basketId: 'bkt_123',
    expectedQuoteVersion: 2,
    acknowledgeSkippedLegIds: ['leg-skip'],
    mode: 'sequential',
    agentId: 'agent-1',
  });
});

test('basket lifecycle helpers target production Partner API routes', async () => {
  const calls = installFetchRecorder();
  const config = testConfig();

  await handleBasketCapabilities(config, {});
  await handleBasketStatus(config, { basketId: 'bkt_123' });
  await handleBasketLegSubmitted(config, {
    basketId: 'bkt_123',
    legId: 'leg_1',
    transactionId: 'tx-1',
    txHash: `0x${'1'.repeat(64)}`,
    chainId: 8453,
    sender: '0x3333333333333333333333333333333333333333',
    expectedPlanVersion: 3,
    idempotencyKey: 'idem-submit',
  });
  await handleBasketLegRetry(config, {
    basketId: 'bkt_123',
    legId: 'leg_1',
    expectedPlanVersion: 4,
    idempotencyKey: 'idem-retry',
  });

  assert.equal(calls[0]?.url, 'https://partners.example/partner/v1/basket/capabilities');
  assert.equal(calls[1]?.url, 'https://partners.example/partner/v1/basket/bkt_123/status');
  assert.equal(calls[2]?.url, 'https://partners.example/partner/v1/basket/bkt_123/legs/leg_1/submitted');
  assert.equal((calls[2]?.init?.headers as Record<string, string>)['idempotency-key'], 'idem-submit');
  assert.equal(calls[3]?.url, 'https://partners.example/partner/v1/basket/bkt_123/legs/leg_1/retry');
  assert.equal((calls[3]?.init?.headers as Record<string, string>)['idempotency-key'], 'idem-retry');
});
