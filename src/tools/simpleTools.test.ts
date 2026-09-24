import assert from 'node:assert/strict';
import test from 'node:test';

import { handleBasket, handleSimulate, withBasketConstraints } from './simpleTools.js';
import { installFetchRecorder, testConfig } from '../testUtils.js';

test('simulate forwards EMPX_AGENT_ID in the Partner API body for read-only policy checks', async () => {
  const calls = installFetchRecorder();

  await handleSimulate(testConfig({ agentId: 'agent-1' }), {
    from: { chainId: 8453, token: '0x1111111111111111111111111111111111111111', amount: '1000000' },
    to: { chainId: 42161, token: '0x2222222222222222222222222222222222222222' },
    wallet: '0x3333333333333333333333333333333333333333',
  });

  assert.equal(calls[0]?.url, 'https://partners.example/partner/v1/simulate');
  assert.equal(calls[0]?.body?.agentId, 'agent-1');
});

test('withBasketConstraints substitutes empty object when constraints is omitted', () => {
  const body = { mode: 'multi-to-one', inputs: [] };
  assert.deepEqual(withBasketConstraints(body), { ...body, constraints: {} });
});

test('withBasketConstraints leaves provided constraints unchanged', () => {
  const body = { mode: 'multi-to-one', constraints: { slippageBps: 50 } };
  assert.equal(withBasketConstraints(body), body);
});

test('basket posts empty constraints when the agent omits them', async () => {
  const calls = installFetchRecorder();

  await handleBasket(testConfig({ agentId: 'agent-1' }), {
    mode: 'multi-to-one',
    inputs: [{ chainId: 8453, token: '0x1111111111111111111111111111111111111111', amount: '1', wallet: '0x3333333333333333333333333333333333333333' }],
    outputs: [{ chainId: 8453, token: '0x2222222222222222222222222222222222222222' }],
  });

  assert.deepEqual(calls[0]?.body?.constraints, {});
  assert.equal(calls[0]?.body?.agentId, 'agent-1');
});
