import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { handleScanBalances, handleQuoteLiquidation } from './v2Wallet.js';
import { installV2Fetch } from './v2TestHarness.js';
import { testConfig } from '../../test/testUtils.js';
import { SENDER, USDC_OP } from '../../v2/testFixtures.js';
import { toToolError } from '../../runtime/errors.js';
const config = testConfig({ v2BaseUrl: 'https://v2.example', maxTier: 2 });
const args = { wallet: SENDER, tokensByChain: { '8453': [SENDER] } };
const scan = { wallet: SENDER, chains: [{ chainId: 8453, error: 'rpc-unavailable', balances: [] }] };
let restore = () => {};
afterEach(() => restore());
test('scan limits are enforced locally', async () => {
  const h = installV2Fetch({});
  restore = h.restore;
  for (const tokensByChain of [
    Object.fromEntries(Array.from({ length: 11 }, (_, i) => [String(i + 1), []])),
    { '8453': Array(51).fill(SENDER) },
    Object.fromEntries(Array.from({ length: 5 }, (_, i) => [String(i + 1), Array(41).fill(SENDER)])),
  ]) {
    await assert.rejects(
      handleScanBalances(config, { ...args, tokensByChain }),
      (e) => toToolError(e).code === 'INVALID_ARGUMENTS',
    );
  }
  assert.equal(h.calls.length, 0);
});
test('RPC-unavailable is per-chain data, not a failed scan', async () => {
  const h = installV2Fetch({ 'POST /v2/wallet/scan': { body: scan } });
  restore = h.restore;
  const r = await handleScanBalances(config, args);
  assert.equal(r.chains[0]!.error, 'rpc-unavailable');
});
test('scanBalances expands chainIds into curated tokensByChain and defaults includeNative to true', async () => {
  const h = installV2Fetch({ 'POST /v2/wallet/scan': { body: scan } });
  restore = h.restore;
  await handleScanBalances(config, { wallet: SENDER, chainIds: [8453, 1] });
  const body = h.calls[0]!.body as { tokensByChain: Record<string, string[]>; includeNative: boolean };
  assert.equal(body.includeNative, true);
  assert.ok(body.tokensByChain['8453']!.some((a) => a.toLowerCase() === '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'));
  assert.ok(body.tokensByChain['1']!.some((a) => a.toLowerCase() === '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'));
  assert.equal('chainIds' in h.calls[0]!.body, false);

  await assert.rejects(
    handleScanBalances(config, { wallet: SENDER }),
    (e) => toToolError(e).code === 'INVALID_ARGUMENTS',
  );
  await assert.rejects(
    handleScanBalances(config, { ...args, chainIds: [8453] }),
    (e) => toToolError(e).code === 'INVALID_ARGUMENTS',
  );
});
test('liquidation uses the operator tier and omits unset slippage but preserves zero', async () => {
  const h = installV2Fetch({
    'POST /v2/wallet/liquidate/quote': {
      body: { scan, basket: null, skipped: [{ asset: USDC_OP, reason: 'unpriced' }] },
    },
  });
  restore = h.restore;
  const a = { ...args, target: USDC_OP, idempotencyKey: 'liquidation-1234' };
  const r = await handleQuoteLiquidation(config, a);
  assert.equal(r.basketId, null);
  assert.equal(r.skipped[0]!.reason, 'unpriced');
  assert.equal(h.calls[0]!.body.maxTier, 2);
  assert.equal('slippageBps' in h.calls[0]!.body, false);
  await handleQuoteLiquidation(config, { ...a, slippageBps: 0 });
  assert.equal(h.calls[1]!.body.slippageBps, 0);
  await assert.rejects(
    handleQuoteLiquidation(config, { ...a, maxTier: 3 }),
    (e) => toToolError(e).code === 'INVALID_ARGUMENTS',
  );
});
test('liquidation requires an idempotency key', async () => {
  const h = installV2Fetch({});
  restore = h.restore;
  await assert.rejects(
    handleQuoteLiquidation(config, { ...args, target: USDC_OP }),
    (e) => toToolError(e).code === 'INVALID_ARGUMENTS',
  );
  assert.equal(h.calls.length, 0);
});
test('planning is autonomous-safe with explicit slippage and returns a non-atomic basket next step', async () => {
  const h = installV2Fetch({
    'POST /v2/wallet/liquidate/quote': {
      body: { scan, basket: { basketId: 'b-1', version: 1, legs: [], aggregate: { atomic: false } }, skipped: [] },
    },
  });
  restore = h.restore;
  const a = { ...args, target: USDC_OP, idempotencyKey: 'liquidation-1234' };
  const autonomous = { ...config, executionMode: 'autonomous' as const };
  await assert.rejects(handleQuoteLiquidation(autonomous, a), (e) => toToolError(e).code === 'SLIPPAGE_REQUIRED');
  const r = await handleQuoteLiquidation(autonomous, { ...a, slippageBps: 0 });
  assert.equal(r.basketId, 'b-1');
  assert.match(r.next, /beginBasket/);
  assert.match(r.next, /not atomic/);
});
