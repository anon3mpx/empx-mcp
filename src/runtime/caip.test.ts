import assert from 'node:assert/strict';
import test from 'node:test';

import { evmChain, evmChainId, nativeAsset, parseCaip19, toAssetId } from './caip.js';

const USDC = '0x833589fCd6eDb6E08f4C7C32D4f71b54bdA02913';

test('an address becomes a lower-cased erc20 CAIP-19 id', () => {
  assert.equal(toAssetId(USDC, 8453), `eip155:8453/erc20:${USDC.toLowerCase()}`);
});

test('NATIVE maps to the chain gas coin; an unknown chain is refused, not guessed', () => {
  assert.equal(toAssetId('NATIVE', 8453), 'eip155:8453/slip44:60');
  assert.equal(nativeAsset(56), 'eip155:56/slip44:714');
  assert.throws(() => nativeAsset(99999), /CAIP-19/);
});

test('a CAIP-19 id passes through, and must match chainId when both are given', () => {
  const id = `eip155:10/erc20:${USDC.toLowerCase()}`;
  assert.equal(toAssetId(id), id);
  assert.equal(toAssetId(id, 10), id);
  assert.throws(() => toAssetId(id, 8453), /not on chain/);
});

test('an address with no chainId is an argument error', () => {
  assert.throws(() => toAssetId(USDC), /chainId is required/);
});

test('malformed ids are rejected', () => {
  assert.throws(() => parseCaip19('eip155:8453'), /CAIP-19/);
  assert.throws(() => parseCaip19('eip155:8453/erc20:0x12'), /erc20/);
  assert.throws(() => evmChain(0), /EVM chain id/);
  assert.throws(() => evmChainId('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'), /not an EVM chain/);
});

test('a Solana mint parses on a solana chain only', () => {
  const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  assert.equal(parseCaip19(`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:${mint}`).reference, mint);
  assert.throws(() => parseCaip19(`eip155:1/token:${mint}`), /token asset/);
});
