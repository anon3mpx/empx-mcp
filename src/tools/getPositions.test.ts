import assert from 'node:assert/strict';
import test from 'node:test';

import { handleGetPositions, toJsonSafe } from './getPositions.js';
import { testConfig } from '../testUtils.js';

const WALLET = '0x3333333333333333333333333333333333333333';

test('unsupported chainId throws', async () => {
  await assert.rejects(
    () => handleGetPositions(testConfig(), { wallet: WALLET, chainIds: [369] }),
    /does not support chain 369/,
  );
});

test('private rpc mode rejects more than one chainId', async () => {
  await assert.rejects(
    () => handleGetPositions(
      testConfig({ rpcMode: 'private', rpcUrl: 'https://rpc.example' }),
      { wallet: WALLET, chainIds: [8453, 42161] },
    ),
    /pass exactly one chainId/,
  );
});

test('public Ethereum (1) throws without a guessed RPC', async () => {
  await assert.rejects(
    () => handleGetPositions(testConfig(), { wallet: WALLET, chainIds: [1] }),
    /has no SDK public RPC/,
  );
});

test('bigint serializer turns 1n into "1"', () => {
  assert.deepEqual(toJsonSafe({ balanceRaw: 1n, nested: { tokenId: 2n } }), {
    balanceRaw: '1',
    nested: { tokenId: '2' },
  });
});

test('forwards wallet and one provider per chain to the SDK', async () => {
  const calls: Array<{ walletAddress: string; chains: Array<{ chainId: number; provider: unknown }> }> = [];
  const result = await handleGetPositions(
    testConfig(),
    { wallet: WALLET, chainIds: [8453] },
    async (options) => {
      calls.push(options);
      return {
        walletAddress: options.walletAddress,
        positions: [{ balanceRaw: 1n }] as never,
        results: [],
        failures: [],
        complete: true,
      };
    },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.walletAddress, WALLET);
  assert.equal(calls[0]?.chains.length, 1);
  assert.equal(calls[0]?.chains[0]?.chainId, 8453);
  assert.equal(calls[0]?.chains[0]?.provider == null, false);
  assert.deepEqual(result, {
    walletAddress: WALLET,
    positions: [{ balanceRaw: '1' }],
    results: [],
    failures: [],
    complete: true,
  });
});
