import assert from 'node:assert/strict';
import test from 'node:test';

import { handleExecute } from './execute.js';
import { installFetchRecorder, testConfig } from '../testUtils.js';

test('same-chain execute uses cross-chain Partner API so quota and policy checks apply', async () => {
  const calls = installFetchRecorder();

  await handleExecute(testConfig({ agentId: 'agent-1' }), {
    from: { chainId: 8453, token: '0x1111111111111111111111111111111111111111', amount: '1000000' },
    to: { chainId: 8453, token: '0x2222222222222222222222222222222222222222' },
    wallet: '0x3333333333333333333333333333333333333333',
    slippageBps: 75,
    routing: 'auto',
  });

  assert.equal(calls[0]?.url, 'https://partners.example/partner/v1/swap-single-chain');
  assert.deepEqual(calls[0]?.body, {
    chainId: 8453,
    tokenIn: '0x1111111111111111111111111111111111111111',
    tokenOut: '0x2222222222222222222222222222222222222222',
    amountIn: '1000000',
    recipient: '0x3333333333333333333333333333333333333333',
    slippageBps: 75,
    routing: 'auto',
    agentId: 'agent-1',
  });
});
