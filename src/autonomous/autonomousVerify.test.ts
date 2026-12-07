import assert from 'node:assert/strict';
import test from 'node:test';
import { getAddress } from 'ethers';
import { getChainConfig } from 'empx-swap-sdk';
import { empsealRouter } from './empsealRouters.js';

import { verifyAutonomousSwap, type AutonomousSwapWant } from './autonomousVerify.js';
import {
  empsealPlan,
  sealWirePlan,
  samplePlan,
  EMPSEAL_CHAIN,
  WETH_BASE,
  SENDER,
  ROUTER,
  NOW,
} from '../v2/testFixtures.js';
import type { WirePlan, WireStep } from '../v2/domain/plan.js';

const USDC = '0x833589fCd6eDb6E08f4C7C32D4f71b54bdA02913';
const want = (over: Partial<AutonomousSwapWant> = {}): AutonomousSwapWant => ({
  chainId: EMPSEAL_CHAIN,
  tokenIn: USDC,
  amountIn: '1000000',
  tokenOut: WETH_BASE,
  wallet: SENDER,
  now: NOW,
  slippageBps: 50,
  ...over,
});
/** Edits a sealed plan and seals it again, as a tampering server would. */
const reseal = (p: WirePlan, edit: (copy: WirePlan) => void): WirePlan => {
  const copy = structuredClone(p);
  edit(copy);
  const { hash: _hash, ...rest } = copy;
  return sealWirePlan(rest);
};
const step = (p: WirePlan, id: string) => p.steps.find((s) => s.id === id) as WireStep & Record<string, string>;

test('accepts the plan empx-core builds', () => {
  const v = verifyAutonomousSwap(empsealPlan(), want());
  assert.equal(v.router, getAddress(empsealRouter(EMPSEAL_CHAIN)!));
  assert.equal(v.approve.id, 'source-approve');
  assert.equal(v.swap.id, 'source-swap');
  assert.equal(v.minimumOut, '308450000000000');
});

test('refuses a plan on another rail', () => {
  assert.throws(() => verifyAutonomousSwap(samplePlan(), want()), /not an empseal/);
});

test('refuses an expired plan', () => {
  assert.throws(() => verifyAutonomousSwap(empsealPlan({ expiresAt: NOW - 1 }), want()), /expired/);
});

test('refuses a plan that pays someone else', () => {
  const other = '0x4444444444444444444444444444444444444444';
  assert.throws(() => verifyAutonomousSwap(empsealPlan({ wallet: other }), want()), /recipient/);
});

test('refuses a plan for a different trade', () => {
  assert.throws(() => verifyAutonomousSwap(empsealPlan(), want({ amountIn: '2000000' })), /trade/);
  assert.throws(
    () => verifyAutonomousSwap(empsealPlan(), want({ tokenOut: 'NATIVE', wrappedNative: WETH_BASE })),
    /trade/,
  );
});

test('refuses any extra or different step', () => {
  const extra = (s: WireStep) =>
    assert.throws(() => verifyAutonomousSwap(empsealPlan({ extraSteps: [s] }), want()), /step/);
  const base = {
    dependsOn: ['source-swap'],
    walletMode: 'evm-signer' as const,
    expiresAt: NOW + 60,
    readiness: 'executable' as const,
  };
  extra({
    ...base,
    id: 'sign',
    type: 'typed_sign',
    purpose: 'provider-intent',
    domain: {},
    types: {},
    primaryType: 'X',
    message: {},
  });
  extra({ ...base, id: 'dep', type: 'deposit', chain: 'eip155:8453', address: SENDER, asset: 'x', amount: '1' });
  const manual = reseal(empsealPlan(), (c) => {
    (c.steps[1] as { readiness: string }).readiness = 'blocked';
  });
  assert.throws(() => verifyAutonomousSwap(manual, want()), /step/);
});

test('refuses a chain V2 pins no empseal router on', () => {
  const p = empsealPlan({ chainId: 1, router: ROUTER });
  assert.throws(() => verifyAutonomousSwap(p, want({ chainId: 1 })), /router/);
});

test("refuses any router that is not V2's pin (including retired Base router), and matches empx-swap-sdk 2.7.1", () => {
  assert.throws(() => verifyAutonomousSwap(empsealPlan({ router: ROUTER }), want()), /router/);
  const retiredBase = '0xB12b7C117434B58B7623f994F4D0b4af7BC0Ac37';
  assert.throws(() => verifyAutonomousSwap(empsealPlan({ router: retiredBase }), want()), /router/);
  for (const chainId of [10, 8453, 42161]) {
    assert.equal(
      getChainConfig(chainId).ROUTER_ADDRESS.toLowerCase(),
      empsealRouter(chainId)!.toLowerCase(),
      `empx-swap-sdk matches V2 router on chain ${chainId}`,
    );
  }
});

test('refuses an approval for another token or amount', () => {
  const amount = reseal(empsealPlan(), (c) => {
    (c.steps[0] as { amount: string }).amount = '1000001';
  });
  assert.throws(() => verifyAutonomousSwap(amount, want()), /approval/);
  const token = reseal(empsealPlan(), (c) => {
    (c.steps[0] as { token: string }).token = `eip155:8453/erc20:${WETH_BASE.toLowerCase()}`;
  });
  assert.throws(() => verifyAutonomousSwap(token, want()), /approval/);
});

test('refuses a swap that sends native value', () => {
  const p = reseal(empsealPlan(), (c) => {
    (c.steps[1] as { value: string }).value = '1';
  });
  assert.throws(() => verifyAutonomousSwap(p, want()), /native value/);
});

test('refuses calldata that redirects output', () => {
  const p = empsealPlan({ to: '0x000000000000000000000000000000000000dEaD' });
  assert.throws(() => verifyAutonomousSwap(p, want()), /calldata/);
});

test('refuses undecodable calldata', () => {
  const p = reseal(empsealPlan(), (c) => {
    (c.steps[1] as { data: string }).data = '0xdeadbeef';
  });
  assert.throws(() => verifyAutonomousSwap(p, want()), /calldata/);
});

test('refuses calldata whose minimum differs from the plan', () => {
  const p = reseal(empsealPlan(), (c) => {
    c.delivers.minAmount = '1';
  });
  assert.throws(() => verifyAutonomousSwap(p, want()), /calldata/);
});

test('accepts native output via swapNoSplitToETH', () => {
  const v = verifyAutonomousSwap(
    empsealPlan({ toNative: true }),
    want({ tokenOut: 'NATIVE', wrappedNative: WETH_BASE }),
  );
  assert.equal(v.swap.id, 'source-swap');
  assert.equal(step(empsealPlan({ toNative: true }), 'source-swap').type, 'tx');
});

// ── Review fix: the signed minimum and fee are bounded by the agent's own request ──
test('refuses a minimum output below what the requested slippage allows', () => {
  assert.throws(() => verifyAutonomousSwap(empsealPlan({ minimumOut: '1' }), want()), /minimum/);
  assert.throws(() => verifyAutonomousSwap(empsealPlan({ minimumOut: '0' }), want()), /minimum/);
});

test('refuses a minimum output above the quoted amount', () => {
  assert.throws(() => verifyAutonomousSwap(empsealPlan({ minimumOut: '310000000000001' }), want()), /minimum/);
});

test('refuses a plan whose slippage tolerance exceeds the requested one', () => {
  assert.throws(() => verifyAutonomousSwap(empsealPlan({ toleranceBps: 100 }), want()), /slippage/);
});

test('refuses a swap fee above the local cap even when the plan allows it', () => {
  assert.throws(() => verifyAutonomousSwap(empsealPlan({ feeBps: 500 }), want()), /fee/);
});

test('refuses calldata whose adapters do not match its path', () => {
  const p = empsealPlan({ adapters: [] });
  assert.throws(() => verifyAutonomousSwap(p, want()), /calldata/);
});

test('a native output needs the wrapped-native token read from the pinned router, and must end in it', () => {
  const p = empsealPlan({ toNative: true });
  assert.throws(() => verifyAutonomousSwap(p, want({ tokenOut: 'NATIVE' })), /wrapped/);
  assert.throws(
    () =>
      verifyAutonomousSwap(
        p,
        want({ tokenOut: 'NATIVE', wrappedNative: '0x000000000000000000000000000000000000dEaD' }),
      ),
    /calldata/,
  );
});
