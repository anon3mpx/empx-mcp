import assert from 'node:assert/strict';
import test from 'node:test';

import {
  effectiveRate,
  computeImpactBps,
  buildHops,
} from './priceImpact.js';

test('effectiveRate converts to human units before dividing, and refuses to divide by zero', () => {
  const rate = effectiveRate('100000000', 6, '25000000000000000', 18);
  assert.ok(rate !== null && Math.abs(rate - 0.00025) < 1e-12);
  assert.equal(effectiveRate('0', 6, '1000', 6), null);
});

test('computeImpactBps returns bps, and null rather than a fabricated number', () => {
  assert.equal(computeImpactBps(0.9, 1.0), 1000);
  assert.equal(computeImpactBps(1.0, 1.0), 0);
  assert.equal(computeImpactBps(1.0, 0), null);
  assert.equal(computeImpactBps(1.0, null), null);
});

test('a better-than-reference rate is reported as negative impact, not clamped to zero', () => {
  assert.equal(computeImpactBps(1.1, 1.0), -1000);
});

test('buildHops chains the amounts array into per-hop legs with symbols and pools', () => {
  const path = ['0xAAA', '0xBBB', '0xCCC'];
  const amounts = ['100000000', '50000000000000000', '99000000'];
  const adapters = ['0xPool1', '0xPool2'];
  const meta = new Map([
    ['0xaaa', { symbol: 'USDC', decimals: 6 }],
    ['0xbbb', { symbol: 'WETH', decimals: 18 }],
    ['0xccc', { symbol: 'USDT', decimals: 6 }],
  ]);

  const hops = buildHops(path, amounts, adapters, meta);
  assert.equal(hops.length, 2);
  assert.equal(hops[0].tokenIn, '0xAAA');
  assert.equal(hops[0].tokenOut, '0xBBB');
  assert.equal(hops[0].symbolIn, 'USDC');
  assert.equal(hops[0].adapter, '0xPool1');
  assert.equal(hops[1].tokenIn, '0xBBB');
  assert.equal(hops[1].amountIn, '50000000000000000');
  assert.ok(hops[1].rate !== null && Math.abs((hops[1].rate as number) - 1980) <= 1);
});

test('missing token metadata degrades to null rather than fabricating a rate', () => {
  const path = ['0xAAA', '0xBBB', '0xCCC'];
  const amounts = ['100000000', '50000000000000000', '99000000'];
  const adapters = ['0xPool1', '0xPool2'];
  const bare = buildHops(path, amounts, adapters, new Map());
  assert.equal(bare.length, 2);
  assert.equal(bare[0].symbolIn, undefined);
  assert.equal(bare[0].rate, null);
});

test('buildHops rejects a route whose arrays disagree, rather than truncating it', () => {
  const path = ['0xAAA', '0xBBB', '0xCCC'];
  const amounts = ['100000000', '50000000000000000', '99000000'];
  const adapters = ['0xPool1', '0xPool2'];
  const meta = new Map();
  assert.throws(() => buildHops(path, ['1', '2'], adapters, meta));
  assert.throws(() => buildHops(path, amounts, ['0xOnlyOne'], meta));
});
