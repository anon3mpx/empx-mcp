import assert from 'node:assert/strict';
import test from 'node:test';

import { handleFindTokens, handleListChains } from './discovery.js';
import { SOLANA_MAINNET_CAIP2 } from './curatedTokens.js';
import { testConfig } from '../../test/testUtils.js';
import { toToolError } from '../../runtime/errors.js';

const cfg = testConfig({ rpcMode: 'private', rpcUrl: 'http://127.0.0.1:1' });

test('listChains includes EVM chains with caip2, Ethereum mainnet, and Solana mainnet', async () => {
  const all = (await handleListChains(cfg, {})) as Array<{ chainId: number | null; caip2: string; name: string }>;
  assert.ok(all.some((c) => c.chainId === 8453 && c.caip2 === 'eip155:8453'));
  assert.ok(all.some((c) => c.chainId === 1 && c.caip2 === 'eip155:1'));
  assert.ok(all.some((c) => c.chainId === null && c.caip2 === SOLANA_MAINNET_CAIP2 && c.name === 'Solana'));

  const solOnly = (await handleListChains(cfg, { chain: 'solana' })) as Array<{ caip2: string }>;
  assert.equal(solOnly.length, 1);
  assert.equal(solOnly[0]!.caip2, SOLANA_MAINNET_CAIP2);

  const baseOnly = (await handleListChains(cfg, { chain: 'eip155:8453' })) as Array<{ chainId: number }>;
  assert.equal(baseOnly.length, 1);
  assert.equal(baseOnly[0]!.chainId, 8453);
});

test('findTokens resolves Base and Ethereum curated tokens statically without hitting RPC', async () => {
  // rpcUrl points to closed port 127.0.0.1:1; any RPC attempt would fail.
  const base = (await handleFindTokens(cfg, { chainId: 8453, query: 'USDC' })) as {
    caip2: string;
    matches: Array<{ symbol: string; decimals: number; caip19: string }>;
  };
  assert.equal(base.caip2, 'eip155:8453');
  const usdc = base.matches.find((m) => m.symbol === 'USDC');
  assert.ok(usdc);
  assert.equal(usdc.decimals, 6);
  assert.equal(usdc.caip19, 'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');

  const eth = (await handleFindTokens(cfg, { chain: 'eip155:1', query: 'WETH' })) as {
    chainId: number;
    matches: Array<{ symbol: string; decimals: number; caip19: string }>;
  };
  assert.equal(eth.chainId, 1);
  assert.equal(eth.matches[0]!.symbol, 'WETH');
  assert.equal(eth.matches[0]!.decimals, 18);
});

test('findTokens resolves Solana mainnet curated tokens by symbol, mint, and CAIP-2', async () => {
  const all = (await handleFindTokens(cfg, { chain: 'solana' })) as {
    caip2: string;
    tokens: Array<{ symbol: string; caip19: string; decimals: number }>;
  };
  assert.equal(all.caip2, SOLANA_MAINNET_CAIP2);
  assert.ok(all.tokens.some((t) => t.symbol === 'SOL' && t.decimals === 9 && t.caip19.endsWith('/slip44:501')));
  assert.ok(all.tokens.some((t) => t.symbol === 'USDC' && t.decimals === 6));

  const usdc = (await handleFindTokens(cfg, { chain: SOLANA_MAINNET_CAIP2, query: 'USDC' })) as {
    matches: Array<{ symbol: string; address: string; caip19: string }>;
  };
  assert.equal(usdc.matches.length, 1);
  assert.equal(usdc.matches[0]!.address, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');

  const uncurated = (await handleFindTokens(cfg, {
    chain: 'solana',
    query: '11111111111111111111111111111111',
  })) as { matches: Array<{ role: string; caip19: string }> };
  assert.equal(uncurated.matches[0]!.role, 'uncurated');
  assert.equal(uncurated.matches[0]!.caip19, `${SOLANA_MAINNET_CAIP2}/token:11111111111111111111111111111111`);
});

test('findTokens validates chain / chainId combinations cleanly', async () => {
  await assert.rejects(handleFindTokens(cfg, {}), (e) => toToolError(e).code === 'INVALID_ARGUMENTS');
  await assert.rejects(
    handleFindTokens(cfg, { chain: 'solana', chainId: 8453 }),
    (e) => toToolError(e).code === 'INVALID_ARGUMENTS',
  );
  await assert.rejects(
    handleFindTokens(cfg, { chain: 'eip155:10', chainId: 8453 }),
    (e) => toToolError(e).code === 'INVALID_ARGUMENTS',
  );
});
