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

test('cross-chain execute rejects slippageBps instead of dropping it', async () => {
  await assert.rejects(
    () => handleExecute(testConfig(), {
      from: { chainId: 8453, token: '0x1111111111111111111111111111111111111111', amount: '1000000' },
      to: { chainId: 42161, token: '0x2222222222222222222222222222222222222222' },
      wallet: '0x3333333333333333333333333333333333333333',
      slippageBps: 75,
    }),
    /slippageBps is not supported for cross-chain/,
  );
});

test('cross-chain execute quotes without slippageBps', async () => {
  const calls = installFetchRecorder({
    offerSet: { offerSetId: 'os_1', bestOfferId: 'of_1' },
  });

  await handleExecute(testConfig(), {
    from: { chainId: 8453, token: '0x1111111111111111111111111111111111111111', amount: '1000000' },
    to: { chainId: 42161, token: '0x2222222222222222222222222222222222222222' },
    wallet: '0x3333333333333333333333333333333333333333',
  });

  assert.equal(calls[0]?.url, 'https://partners.example/partner/v1/quote');
  assert.equal(Object.prototype.hasOwnProperty.call(calls[0]?.body, 'slippageBps'), false);
  assert.equal(calls[1]?.url, 'https://partners.example/partner/v1/quote/select');
});

const sameChainArgs = (key: string, amount = '1000000') => ({
  from: { chainId: 8453, token: '0x1111111111111111111111111111111111111111', amount },
  to: { chainId: 8453, token: '0x2222222222222222222222222222222222222222' },
  wallet: '0x3333333333333333333333333333333333333333',
  idempotencyKey: key,
});

test('execute with a repeated idempotencyKey returns the first result without calling the API again', async () => {
  const calls = installFetchRecorder({ intentId: '0xabc' });
  const first = await handleExecute(testConfig(), sameChainArgs('replay-1'));
  const second = await handleExecute(testConfig(), sameChainArgs('replay-1'));
  assert.equal(calls.length, 1);
  assert.deepEqual(second, first);
  assert.equal('idempotencyKey' in (calls[0]?.body ?? {}), false, 'key is local, not sent to the backend');
});

test('execute rejects an idempotencyKey reused with different arguments', async () => {
  installFetchRecorder();
  await handleExecute(testConfig(), sameChainArgs('replay-2'));
  await assert.rejects(
    handleExecute(testConfig(), sameChainArgs('replay-2', '999')),
    /already used with different arguments/,
  );
});

test('a failed execute is not replayed, so the retry really runs', async () => {
  globalThis.fetch = (async () => new Response('{"error":"INTERNAL"}', { status: 500 })) as typeof fetch;
  await assert.rejects(handleExecute(testConfig(), sameChainArgs('replay-3')));
  const calls = installFetchRecorder({ ok: true });
  await handleExecute(testConfig(), sameChainArgs('replay-3'));
  assert.equal(calls.length, 1);
});
