import assert from 'node:assert/strict';
import test from 'node:test';

import { buildV2ExecutionPlan, raisedApproval } from './executionPlan.js';
import { samplePlan, sealWirePlan, ROUTER, SENDER, USDC_BASE, NOW } from '../testFixtures.js';
import type { WirePlan, WireStep } from './plan.js';

const opts = { intentId: 'int_1', kind: 'contract', planId: 'pl_1' };

test('wallet steps keep plan order, dependsOn and readiness; server steps are listed apart', () => {
  const x = buildV2ExecutionPlan(samplePlan(), opts);
  assert.deepEqual(
    x.steps.map((s) => [s.id, s.type, s.dependsOn, s.readiness]),
    [
      ['approve-1', 'approve', [], 'executable'],
      ['sign-1', 'typed_sign', ['approve-1'], 'executable'],
    ],
  );
  assert.deepEqual(x.serverSteps, ['wait-1']);
  assert.deepEqual(x.verify.allowedTargets, [ROUTER]);
  assert.match(x.next, /reportStep/);
  assert.match(x.next, /submitOrder/);
});

test('approve: EVM chain id, token address, the plan amount, and the raise rule (never unlimited)', () => {
  const a = buildV2ExecutionPlan(samplePlan(), opts).steps[0]!;
  assert.equal(a.chainId, 8453);
  assert.equal(a.token, '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
  assert.equal(a.amount, '100000000');
  assert.equal(a.allowance?.approveToAmount, 'currentAllowance + amount');
  assert.match(a.allowance?.rule ?? '', /Never set an unlimited allowance/);
  assert.deepEqual(a.then, { tool: 'reportStep', with: 'the approve transaction hash' });
});

test('typed_sign with purpose empx-order is signed then sent to submitOrder', () => {
  const s = buildV2ExecutionPlan(samplePlan(), opts).steps[1]!;
  assert.equal(s.manual, false);
  assert.equal(s.signWith, 'eth_signTypedData_v4');
  assert.equal(s.typedData?.primaryType, 'Order');
  assert.deepEqual(s.then, { tool: 'submitOrder', with: 'the signature' });
});

function withSteps(steps: WireStep[]): WirePlan {
  const { hash: _h, ...rest } = samplePlan();
  return sealWirePlan({ ...rest, steps });
}
const base = { dependsOn: [] as string[], walletMode: 'external-wallet' as const, expiresAt: NOW + 600 };

test('a provider-intent signature is manual and never routed to submitOrder', () => {
  const x = buildV2ExecutionPlan(
    withSteps([
      {
        ...base,
        id: 'p',
        type: 'typed_sign',
        purpose: 'provider-intent',
        readiness: 'executable',
        domain: {},
        types: {},
        primaryType: 'X',
        message: {},
      },
    ]),
    opts,
  );
  assert.equal(x.steps[0]!.manual, true);
  assert.equal(x.steps[0]!.then, undefined);
});

test('deposit and native_tx steps are manual and carry their details', () => {
  const x = buildV2ExecutionPlan(
    withSteps([
      {
        ...base,
        id: 'd',
        type: 'deposit',
        readiness: 'executable',
        chain: 'bip122:000000000019d6689c085ae165831e93',
        address: 'bc1qexample',
        memo: 'm1',
        asset: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
        amount: '1000',
      },
      {
        ...base,
        id: 'n',
        type: 'native_tx',
        readiness: 'blocked',
        chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        format: 'solana-versioned-tx',
        payload: 'AAAA',
        submitVia: { kind: 'rpc' },
      },
    ]),
    opts,
  );
  const [d, n] = x.steps;
  assert.equal(d!.manual, true);
  assert.equal(d!.address, 'bc1qexample');
  assert.equal(d!.memo, 'm1');
  assert.equal(n!.manual, true);
  assert.equal(n!.readiness, 'blocked');
  assert.match(n!.note ?? '', /verified/);
});

test('a blocked tx is not executable yet', () => {
  const x = buildV2ExecutionPlan(
    withSteps([
      {
        ...base,
        id: 't',
        type: 'tx',
        readiness: 'blocked',
        chain: 'eip155:8453',
        to: ROUTER,
        data: '0x',
        value: '0',
      },
    ]),
    opts,
  );
  assert.equal(x.steps[0]!.manual, true);
  assert.match(x.steps[0]!.note ?? '', /not executable/);
  void SENDER;
  void USDC_BASE;
});

test('T8: an approval skips when covered, otherwise raises to current + amount (never a plain set)', () => {
  assert.deepEqual(raisedApproval(100n, 100n), []);
  assert.deepEqual(raisedApproval(0n, 100n), [100n]);
  assert.deepEqual(raisedApproval(40n, 100n), [140n]);
  assert.deepEqual(raisedApproval(150n, 100n, { pendingOthers: 100n }), [250n]);
  assert.deepEqual(raisedApproval(200n, 100n, { pendingOthers: 100n }), []);
});

test('T8: a reset-first token is zeroed when a stale allowance is left', () => {
  assert.deepEqual(raisedApproval(40n, 100n, { resetFirst: true }), [0n, 100n]);
  assert.deepEqual(raisedApproval(0n, 100n, { resetFirst: true }), [100n]);
  assert.throws(() => raisedApproval(0n, 0n), /positive/);
});

for (const kind of ['rpc', 'jupiter-execute'] as const) {
  // The API submits both: rpc through its Solana RPC, jupiter-execute through Jupiter's /execute (cross-chain
  // solanaSubmit.ts at 5a85662). The wallet's job is the same either way: sign only, then submitSolanaTransaction.
  test(`${kind} native_tx is signed by the wallet and submitted with submitSolanaTransaction`, () => {
    const step = buildV2ExecutionPlan(
      withSteps([
        {
          ...base,
          id: 'sol',
          type: 'native_tx',
          chain: 'solana:mainnet',
          walletMode: 'solana-signer',
          readiness: 'executable',
          format: 'solana-versioned-tx',
          payload: 'AQID',
          submitVia: kind === 'rpc' ? { kind } : { kind, requestId: 'req-1' },
        },
      ]),
      opts,
    ).steps[0]!;
    assert.equal(step.manual, true);
    assert.equal(step.submitVia, kind);
    assert.equal(step.signWith, 'solana_signTransaction');
    assert.equal(step.then?.tool, 'submitSolanaTransaction');
  });
}
