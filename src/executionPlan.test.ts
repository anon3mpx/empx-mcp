import assert from 'node:assert/strict';
import test from 'node:test';
import { Interface } from 'ethers';

import { buildExecutionPlan, assertPlanSafe, toWalletSendCalls, planNativeValue } from './executionPlan.js';

const TOKEN = '0x1111111111111111111111111111111111111111';
const ROUTER = '0x2222222222222222222222222222222222222222';
const SPLIT = '0x3333333333333333333333333333333333333333';
const WALLET = '0x4444444444444444444444444444444444444444';
const future = () => Math.floor(Date.now() / 1000) + 600;

const sameChain = { from: { chainId: 1, token: TOKEN, amount: '1000' }, to: { chainId: 1 } };
const crossChain = { from: { chainId: 1, token: TOKEN, amount: '1000' }, to: { chainId: 10 } };

test('same-chain ERC-20: exact approval to the router, then the swap', () => {
  const plan = buildExecutionPlan(sameChain, {
    calldata: { to: ROUTER, data: '0xabcd', value: '0' }, swapType: 'ERC20ToERC20', tradeInfo: {},
  });
  assert.equal(plan.kind, 'same-chain');
  assert.deepEqual(plan.approvals, [{ token: TOKEN, spender: ROUTER, amount: '1000' }]);
  assert.deepEqual(plan.txs, [{ to: ROUTER, data: '0xabcd', value: '0' }]);
  assert.equal(plan.autonomousSupported, true);
});

test('same-chain split route approves approvalTarget, not calldata.to', () => {
  const plan = buildExecutionPlan(sameChain, {
    calldata: { to: ROUTER, data: '0x', value: '0' }, swapType: 'ERC20ToERC20', approvalTarget: SPLIT,
  });
  assert.equal(plan.approvals[0].spender, SPLIT);
});

test('native input needs no approval', () => {
  const plan = buildExecutionPlan(
    { from: { chainId: 1, token: 'NATIVE', amount: '5' }, to: { chainId: 1 } },
    { calldata: { to: ROUTER, data: '0x', value: '5' }, swapType: 'NativeToERC20' },
  );
  assert.deepEqual(plan.approvals, []);
  assert.equal(plan.nativeIn, true);
  assert.equal(planNativeValue(plan), 5n);
});

test('router intent: approval to the router contract, then the funding call', () => {
  const plan = buildExecutionPlan(crossChain, {
    intentId: '0xid',
    integration: { contractAddress: ROUTER, calldata: '0xfeed', value: '7', expiresAt: 123 },
  });
  assert.equal(plan.kind, 'router-intent');
  assert.equal(plan.intentId, '0xid');
  assert.deepEqual(plan.approvals, [{ token: TOKEN, spender: ROUTER, amount: '1000' }]);
  assert.deepEqual(plan.txs, [{ to: ROUTER, data: '0xfeed', value: '7' }]);
  assert.equal(plan.expiresAt, 123);
});

test('provider-direct with an EVM tx uses the backend approvals', () => {
  const plan = buildExecutionPlan(crossChain, {
    intentId: '0xid',
    integration: {
      mode: 'provider_direct',
      action: { kind: 'debridge_dln_order', expiresAt: 99 },
      approvals: [{ token: TOKEN, spender: SPLIT, amount: '1000' }],
      tx: { to: SPLIT, data: '0x01', value: '0', chainId: 1 },
    },
  });
  assert.equal(plan.autonomousSupported, true);
  assert.deepEqual(plan.approvals, [{ token: TOKEN, spender: SPLIT, amount: '1000' }]);
});

test('routes that are not plain source-chain EVM txs are flagged, not guessed at', () => {
  const cases: Array<[unknown, RegExp]> = [
    [{ mode: 'sequential_wallet', tx: {}, approvals: [] }, /sequential/],
    [{ mode: 'provider_direct', action: { kind: 'garden_htlc_order' }, nativeFunding: {} }, /non-EVM/],
    [{ mode: 'provider_direct', action: { kind: 'layerzero_value_transfer_api' } }, /no EVM transaction/],
    [{ mode: 'provider_direct', action: { kind: 'x' }, tx: { to: SPLIT, data: '0x', value: '0', chainId: 10 } }, /chain 10/],
    [{ mode: 'mystery' }, /unrecognised/],
  ];
  for (const [integration, reason] of cases) {
    const plan = buildExecutionPlan(crossChain, { intentId: '0xid', integration });
    assert.equal(plan.autonomousSupported, false);
    assert.match(plan.unsupportedReason ?? '', reason);
    assert.deepEqual(plan.txs, []);
  }
});

test('assertPlanSafe refuses approvals for another token or above the trade amount', () => {
  const base = buildExecutionPlan(crossChain, {
    integration: { mode: 'provider_direct', action: { kind: 'x', expiresAt: future() }, tx: { to: SPLIT, data: '0x', value: '0' } },
  });
  assert.throws(() => assertPlanSafe({ ...base, approvals: [{ token: SPLIT, spender: ROUTER, amount: '1' }] }), /not the input token/);
  assert.throws(() => assertPlanSafe({ ...base, approvals: [{ token: TOKEN, spender: ROUTER, amount: '1001' }] }), /more than the trade/);
  assert.throws(() => assertPlanSafe({ ...base, expiresAt: 1 }), /expired/);
  assert.throws(() => assertPlanSafe({ ...base, txs: [{ to: '0x0000000000000000000000000000000000000000', data: '0x', value: '0' }] }), /invalid target/);
  assertPlanSafe(base);
});

test('walletSendCalls encodes approve() first, with hex values', () => {
  const plan = buildExecutionPlan(sameChain, { calldata: { to: ROUTER, data: '0xabcd', value: '16' }, swapType: 'ERC20ToERC20' });
  const params = toWalletSendCalls(plan, WALLET);
  assert.equal(params.chainId, '0x1');
  assert.equal(params.calls.length, 2);
  const [spender, amount] = new Interface(['function approve(address,uint256)']).decodeFunctionData('approve', params.calls[0].data);
  assert.equal(spender, ROUTER);
  assert.equal(amount, 1000n);
  assert.deepEqual(params.calls[1], { to: ROUTER, data: '0xabcd', value: '0x10' });
});
