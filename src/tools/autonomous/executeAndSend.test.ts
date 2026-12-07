import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AbiCoder, Interface, Wallet, getAddress } from 'ethers';
import { empsealRouter } from '../../autonomous/empsealRouters.js';

import { handleExecuteAndSend, handleAgentWalletStatus, valuation } from './executeAndSend.js';
import type { AgentWallet, SentTx } from '../../autonomous/agentWallet.js';
import type { EmpxMcpConfig, Guardrails } from '../../config/config.js';
import type { PlanCall } from '../../autonomous/agentWallet.js';
import { EmpxToolError } from '../../runtime/errors.js';
import { testConfig } from '../../test/testUtils.js';
import { installV2Fetch, type Call } from '../v2/v2TestHarness.js';
import { empsealPlan, EMPSEAL_CHAIN, WETH_BASE, NOW } from '../../v2/testFixtures.js';
import type { WirePlan } from '../../v2/domain/plan.js';

const TOKEN = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'; // USDC on Base
const OUT = WETH_BASE;
const CHAIN = EMPSEAL_CHAIN;
const INTENT = 'in_test_1';
const BASKET = 'bk_test_1';
const LEG = `/v2/baskets/${BASKET}/legs/swap`;

class FakeWallet implements AgentWallet {
  readonly source = 'test';
  readonly key = Wallet.createRandom();
  readonly address = this.key.address;
  sent: Array<{ chainId: number; call: PlanCall }> = [];
  allowanceValue = 0n;
  simulateError?: Error;
  sendStatus: SentTx['status'] = 'confirmed';

  async simulate() {
    if (this.simulateError) throw this.simulateError;
  }
  async send(chainId: number, call: PlanCall): Promise<SentTx> {
    this.sent.push({ chainId, call });
    return { chainId, hash: `0x${String(this.sent.length).padStart(64, '0')}`, status: this.sendStatus };
  }
  async allowance() {
    return this.allowanceValue;
  }
  /** Only WNATIVE() is read: the router answers WETH on Base. */
  async read() {
    return AbiCoder.defaultAbiCoder().encode(['address'], [WETH_BASE]);
  }
  async nativeBalance() {
    return 10n ** 18n;
  }
  signMessage(m: string) {
    return this.key.signMessage(m);
  }
}

interface Setup {
  config: EmpxMcpConfig;
  wallet: FakeWallet;
  calls: Call[];
}

type Route = { status?: number; body: unknown } | ((c: Call) => { status?: number; body: unknown });

/** The empseal plan empx-core would build for this basket request's one leg. */
function planFor(c: Call, over: Parameters<typeof empsealPlan>[0] = {}): WirePlan {
  const leg = c.body.legs[0];
  return empsealPlan({
    wallet: c.body.sender,
    amountIn: leg.from.amount,
    toNative: String(leg.toAsset).includes('/slip44:'),
    ...over,
  });
}
const basketView = (state: string, status = 'quoted', reason: string | null = null) => ({
  basketId: BASKET,
  version: 1,
  status,
  legs: [{ legId: 'swap', state, intentId: null, intentStatus: null, nextAction: 'commit', reason }],
  aggregate: { atomic: false, outcome: 'not_started' },
});

let restore: (() => void) | undefined;
afterEach(() => restore?.());

function setup(
  opts: {
    guardrails?: Partial<Guardrails>;
    usdPerUnit?: number;
    plan?: (c: Call) => WirePlan;
    basket?: Route;
    legSteps?: (plan: WirePlan) => Route;
    steps?: Route;
  } = {},
): Setup {
  const stateDir = mkdtempSync(join(tmpdir(), 'agent-'));
  const wallet = new FakeWallet();
  const config = testConfig({
    v2BaseUrl: 'https://v2.example',
    maxTier: 2,
    executionMode: 'autonomous',
    agentWallet: wallet,
    autonomous: {
      signer: { kind: 'env', privateKey: '0x' },
      stateDir,
      rpcUrls: new Map(),
      confirmTimeoutMs: 1000,
      guardrails: {
        maxTxUsd: 100,
        maxDailyUsd: 150,
        maxSlippageBps: 100,
        pauseFile: join(stateDir, 'PAUSE'),
        ...opts.guardrails,
      },
    },
  });
  const usdPerUnit = opts.usdPerUnit ?? 0.01;
  valuation.valueUsd = async (_c, _chain, _token, raw) => Number(raw) * usdPerUnit;
  valuation.decimals = async () => 6;

  const plan = opts.plan ?? ((c: Call) => planFor(c));
  // The leg's plan is built from the basket request, as V2 builds it at plan time.
  let legPlan: WirePlan | undefined;
  const legSteps =
    opts.legSteps ??
    ((p: WirePlan) => ({
      body: {
        basketId: BASKET,
        legId: 'swap',
        intentId: INTENT,
        execution: { plan: p },
        walletSteps: ['source-approve', 'source-swap'],
      },
    }));
  const h = installV2Fetch({
    'POST /v2/baskets': (c) => {
      legPlan = plan(c);
      const r = opts.basket ?? { status: 201, body: basketView('planned') };
      return typeof r === 'function' ? r(c) : r;
    },
    [`POST /v2/baskets/${BASKET}/begin`]: { body: basketView('planned', 'active') },
    [`POST ${LEG}/commit`]: { body: { intentId: INTENT, replayed: false } },
    [`GET ${LEG}/steps`]: (c) => {
      const r = legSteps(legPlan!);
      return typeof r === 'function' ? r(c) : r;
    },
    [`POST /v2/baskets/${BASKET}/cancel`]: { body: basketView('cancelled', 'cancelled') },
    [`POST /v2/intents/${INTENT}/steps`]: opts.steps ?? { body: { accepted: true, remaining: [] } },
  });
  restore = h.restore;
  return { config, wallet, calls: h.calls };
}

const paths = (calls: Call[]) => calls.map((c) => `${c.method} ${c.path}`);

const sameChainArgs = (key = 'k1', amount = '5000') => ({
  from: { chainId: CHAIN, token: TOKEN, amount },
  to: { chainId: CHAIN, token: OUT },
  idempotencyKey: key,
  slippageBps: 50,
});

async function rejectsWith(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (err: unknown) => err instanceof EmpxToolError && err.code === code);
}

const SIGNING = ['POST /v2/baskets', `POST /v2/baskets/${BASKET}/begin`, `POST ${LEG}/commit`, `GET ${LEG}/steps`];
const REFUSED = [...SIGNING, `POST /v2/baskets/${BASKET}/cancel`];

test('swaps through V2: a one-leg basket, approve, swap, report against the leg intent', async () => {
  const { config, wallet, calls } = setup();
  const result = (await handleExecuteAndSend(config, sameChainArgs())) as Record<string, any>;

  assert.equal(result.status, 'completed');
  assert.equal(result.intentId, INTENT);
  assert.equal(result.usd, 50);
  assert.deepEqual(
    result.transactions.map((t: { step: string }) => t.step),
    ['approval', 'swap'],
  );
  assert.deepEqual(paths(calls), [...SIGNING, `POST /v2/intents/${INTENT}/steps`, `POST /v2/intents/${INTENT}/steps`]);
  const req = calls[0]!.body;
  assert.equal(req.sender, wallet.address);
  assert.equal(req.recipient, wallet.address);
  assert.equal(req.maxTier, 2);
  assert.deepEqual(req.legs, [
    {
      legId: 'swap',
      from: { asset: `eip155:${CHAIN}/erc20:${TOKEN}`, amount: '5000', decimals: 6 },
      toAsset: `eip155:${CHAIN}/erc20:${OUT.toLowerCase()}`,
      slippageBps: 50,
    },
  ]);
  assert.match(calls[0]!.headers['Idempotency-Key']!, /^eas_[0-9a-f]{40}$/);
  assert.equal(calls[1]!.body.expectedVersion, 1);
  assert.deepEqual(
    calls.slice(4).map((c) => c.body.stepId),
    ['source-approve', 'source-swap'],
  );
  const router = getAddress(empsealRouter(CHAIN)!);
  const approve = new Interface(['function approve(address,uint256)']);
  assert.equal(wallet.sent[0]!.call.to.toLowerCase(), TOKEN);
  assert.equal(approve.decodeFunctionData('approve', wallet.sent[0]!.call.data)[0], router);
  assert.equal(wallet.sent[1]!.call.to, router);
  assert.deepEqual(result.reported, { 'source-approve': true, 'source-swap': true });
});

test('an allowance that already covers the trade skips the approval', async () => {
  const { config, wallet } = setup();
  wallet.allowanceValue = 10n ** 30n;
  const result = (await handleExecuteAndSend(config, sameChainArgs())) as Record<string, any>;
  assert.deepEqual(
    result.transactions.map((t: { step: string }) => t.step),
    ['swap'],
  );
  assert.deepEqual(result.reported, { 'source-swap': true });
});

test('the same key returns the first result without trading again, even after a restart', async () => {
  const { config, wallet } = setup();
  const first = await handleExecuteAndSend(config, sameChainArgs());
  const again = await handleExecuteAndSend(config, sameChainArgs());
  assert.deepEqual(again, first);
  assert.equal(wallet.sent.length, 2);

  // New wallet object, same address and state dir: a fresh ledger read from disk.
  const restarted = Object.assign(Object.create(Object.getPrototypeOf(wallet)), wallet, { sent: [] }) as FakeWallet;
  const afterRestart = await handleExecuteAndSend({ ...config, agentWallet: restarted }, sameChainArgs());
  assert.deepEqual(afterRestart, first);
  assert.equal(restarted.sent.length, 0);

  await rejectsWith(handleExecuteAndSend(config, sameChainArgs('k1', '6000')), 'IDEMPOTENCY_KEY_REUSED');
});

test('per-trade and daily caps are checked before anything is quoted or sent', async () => {
  const { config, wallet, calls } = setup();
  await rejectsWith(handleExecuteAndSend(config, sameChainArgs('big', '20000')), 'GUARDRAIL_VIOLATION');
  assert.equal(calls.length, 0);

  await handleExecuteAndSend(config, sameChainArgs('a', '9000'));
  await rejectsWith(handleExecuteAndSend(config, sameChainArgs('b', '9000')), 'GUARDRAIL_VIOLATION');
  assert.equal(wallet.sent.length, 2);

  const status = await handleAgentWalletStatus(config, {});
  assert.equal(status.spentLast24hUsd, 90);
  assert.equal(status.remainingDailyUsd, 60);
});

test('pause file, allowlists and slippage cap all refuse before sending', async () => {
  const { config, wallet } = setup({
    guardrails: {
      allowedChains: new Set([CHAIN]),
      allowedTokens: new Set([`${CHAIN}:${TOKEN}`, `${CHAIN}:${OUT}`.toLowerCase()]),
      maxSlippageBps: 30,
    },
  });
  await rejectsWith(
    handleExecuteAndSend(config, {
      ...sameChainArgs('c'),
      from: { chainId: 10, token: TOKEN, amount: '5000' },
      to: { chainId: 10, token: OUT },
    }),
    'GUARDRAIL_VIOLATION',
  );
  await rejectsWith(
    handleExecuteAndSend(config, {
      ...sameChainArgs('t'),
      to: { chainId: CHAIN, token: '0x2222222222222222222222222222222222222222' },
    }),
    'GUARDRAIL_VIOLATION',
  );
  await rejectsWith(handleExecuteAndSend(config, { ...sameChainArgs('s'), slippageBps: 31 }), 'GUARDRAIL_VIOLATION');
  await rejectsWith(
    handleExecuteAndSend(config, { ...sameChainArgs('btc'), to: { chainId: CHAIN, token: 'BTC' } }),
    'GUARDRAIL_VIOLATION',
  );
  writeFileSync(config.autonomous!.guardrails.pauseFile, '');
  await rejectsWith(handleExecuteAndSend(config, sameChainArgs('p')), 'SIGNER_PAUSED');
  assert.equal(wallet.sent.length, 0);
});

test('a reverting simulation sends nothing, releases the budget, and frees the key', async () => {
  const { config, wallet } = setup();
  wallet.allowanceValue = 10n ** 30n;
  wallet.simulateError = new Error('execution reverted: MIN_OUT');
  await rejectsWith(handleExecuteAndSend(config, sameChainArgs()), 'SIMULATION_FAILED');
  assert.equal(wallet.sent.length, 0);
  assert.equal((await handleAgentWalletStatus(config, {})).spentLast24hUsd, 0);

  wallet.simulateError = undefined;
  const retried = (await handleExecuteAndSend(config, sameChainArgs())) as Record<string, any>;
  assert.equal(retried.status, 'completed');
});

test('a broadcast that does not confirm is reported as pending and still counts', async () => {
  const { config, wallet } = setup();
  wallet.allowanceValue = 10n ** 30n;
  wallet.sendStatus = 'pending';
  const result = (await handleExecuteAndSend(config, sameChainArgs())) as Record<string, any>;
  assert.equal(result.status, 'pending');
  assert.equal((await handleAgentWalletStatus(config, {})).spentLast24hUsd, 50);
});

test('refuses native input before any API call', async () => {
  const { config, wallet, calls } = setup();
  await rejectsWith(
    handleExecuteAndSend(config, { ...sameChainArgs('n'), from: { chainId: CHAIN, token: 'NATIVE', amount: '5000' } }),
    'NATIVE_INPUT_UNSUPPORTED',
  );
  assert.equal(calls.length, 0);
  assert.equal(wallet.sent.length, 0);
});

test('native output is swapped through swapNoSplitToETH', async () => {
  const { config } = setup();
  const r = (await handleExecuteAndSend(config, {
    ...sameChainArgs('eth'),
    to: { chainId: CHAIN, token: 'NATIVE' },
  })) as Record<string, any>;
  assert.equal(r.status, 'completed');
});

test('a skipped leg (no empseal route) is NO_AUTONOMOUS_ROUTE, and nothing is begun or sent', async () => {
  const { config, wallet, calls } = setup({
    basket: { status: 201, body: basketView('skipped', 'quoted', 'no route') },
  });
  await assert.rejects(
    handleExecuteAndSend(config, sameChainArgs()),
    (e) => e instanceof EmpxToolError && e.code === 'NO_AUTONOMOUS_ROUTE' && /no route/.test(e.message),
  );
  assert.deepEqual(paths(calls), ['POST /v2/baskets']);
  assert.equal(wallet.sent.length, 0);
});

test('a chain where V2 pins no empseal router is refused before any API call', async () => {
  const { config, calls } = setup();
  await rejectsWith(
    handleExecuteAndSend(config, {
      ...sameChainArgs('eth'),
      from: { chainId: 1, token: TOKEN, amount: '5000' },
      to: { chainId: 1, token: OUT },
    }),
    'NO_AUTONOMOUS_ROUTE',
  );
  assert.equal(calls.length, 0);
});

test('leg steps that name another intent are refused and the basket is cancelled', async () => {
  const { config, wallet, calls } = setup({
    legSteps: (p) => ({
      body: { basketId: BASKET, legId: 'swap', intentId: 'in_other', execution: { plan: p }, walletSteps: [] },
    }),
  });
  await rejectsWith(handleExecuteAndSend(config, sameChainArgs()), 'UNSAFE_PLAN');
  assert.deepEqual(paths(calls), REFUSED);
  assert.equal(wallet.sent.length, 0);
});

test('refuses an unsafe plan before signing', async () => {
  const { config, wallet, calls } = setup({
    plan: (c) => planFor(c, { to: '0x000000000000000000000000000000000000dEaD' }),
  });
  await assert.rejects(
    handleExecuteAndSend(config, sameChainArgs()),
    (e) => e instanceof EmpxToolError && e.code === 'UNSAFE_PLAN' && /calldata/.test(e.message),
  );
  assert.deepEqual(paths(calls), REFUSED);
  assert.equal(wallet.sent.length, 0);
});

test("refuses a leg plan on empx-swap-sdk's Base router, which V2 does not pin", async () => {
  const { config, wallet } = setup({
    plan: (c) => planFor(c, { router: '0xB12b7C117434B58B7623f994F4D0b4af7BC0Ac37' }),
  });
  await assert.rejects(
    handleExecuteAndSend(config, sameChainArgs()),
    (e) => e instanceof EmpxToolError && e.code === 'UNSAFE_PLAN' && /router/.test(e.message),
  );
  assert.equal(wallet.sent.length, 0);
});

test('refuses an expired plan before signing', async () => {
  const { config, wallet, calls } = setup({ plan: (c) => planFor(c, { expiresAt: NOW - 200 }) });
  await assert.rejects(
    handleExecuteAndSend(config, sameChainArgs()),
    (e) => e instanceof EmpxToolError && /expired/.test(e.message),
  );
  assert.deepEqual(paths(calls), REFUSED);
  assert.equal(wallet.sent.length, 0);
});

test('a failed reportStep after a confirmed swap still reports completed', async () => {
  const { config } = setup({
    steps: { status: 500, body: { error: { code: 'INTERNAL', message: 'down', retryable: true } } },
  });
  const r = (await handleExecuteAndSend(config, sameChainArgs())) as Record<string, any>;
  assert.equal(r.status, 'completed');
  assert.equal(r.reported['source-swap'], false);
  assert.match(r.nextStep, /reportStep/);
});

test('the same idempotencyKey twice commits once', async () => {
  const { config, calls } = setup();
  const first = await handleExecuteAndSend(config, sameChainArgs('once'));
  assert.deepEqual(await handleExecuteAndSend(config, sameChainArgs('once')), first);
  assert.equal(paths(calls).filter((p) => p === 'POST /v2/baskets').length, 1);
  assert.equal(paths(calls).filter((p) => p === `POST ${LEG}/commit`).length, 1);
});

test('routing, maxSplits and minSavingsBps are refused', async () => {
  const { config, calls } = setup();
  for (const [k, v] of [
    ['routing', 'split'],
    ['maxSplits', 2],
    ['minSavingsBps', 5],
  ] as const) {
    await assert.rejects(
      handleExecuteAndSend(config, { ...sameChainArgs(`x-${k}`), [k]: v }),
      (e) => e instanceof EmpxToolError && e.code === 'INVALID_ARGUMENTS' && e.message.includes(k),
    );
  }
  assert.equal(calls.length, 0);
});

test('without autonomous mode the agent tools refuse', async () => {
  await rejectsWith(handleExecuteAndSend(testConfig(), sameChainArgs()), 'TOOL_DISABLED');
});

test('concurrent trades on one wallet cannot jointly overshoot the daily cap', async () => {
  const { config, wallet } = setup();
  const results = await Promise.allSettled([
    handleExecuteAndSend(config, sameChainArgs('c1', '9000')),
    handleExecuteAndSend(config, sameChainArgs('c2', '9000')),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(wallet.sent.length, 2);
});

test('recipient-changing arguments are refused, not silently ignored', async () => {
  const { config, wallet } = setup();
  await rejectsWith(handleExecuteAndSend(config, { ...sameChainArgs('r'), refundAddress: OUT }), 'INVALID_ARGUMENTS');
  await rejectsWith(handleExecuteAndSend(config, { ...sameChainArgs('w'), wallet: OUT }), 'INVALID_ARGUMENTS');
  assert.equal(wallet.sent.length, 0);
});

test('a leftover partial allowance is reset to zero before approving (USDT-style tokens)', async () => {
  const { config, wallet } = setup();
  wallet.allowanceValue = 10n;
  const result = (await handleExecuteAndSend(config, sameChainArgs())) as Record<string, any>;
  assert.equal(result.status, 'completed');
  assert.deepEqual(
    result.transactions.map((t: { step: string }) => t.step),
    ['approval-reset', 'approval', 'swap'],
  );
  const approve = new Interface(['function approve(address,uint256)']);
  assert.equal(approve.decodeFunctionData('approve', wallet.sent[0].call.data)[1], 0n);
  assert.equal(approve.decodeFunctionData('approve', wallet.sent[1].call.data)[1], 5000n);
});

// ── Autonomous stays swap-only with an explicit slippage ────────────────────
test('cross-chain executeAndSend is refused with the typed code, before any network call', async () => {
  const { config, calls } = setup();
  await assert.rejects(
    handleExecuteAndSend(config, {
      from: { chainId: 8453, token: TOKEN, amount: '1000' },
      to: { chainId: 10, token: OUT },
      idempotencyKey: 'v2-cross-1',
      slippageBps: 50,
    }),
    (e) => e instanceof EmpxToolError && e.code === 'AUTONOMOUS_CROSS_CHAIN_PENDING_D11',
  );
  assert.equal(calls.length, 0);
});

test('a same-chain executeAndSend without slippageBps is refused, not defaulted', async () => {
  const { config, calls } = setup();
  await assert.rejects(
    handleExecuteAndSend(config, {
      from: { chainId: 8453, token: TOKEN, amount: '1000' },
      to: { chainId: 8453, token: OUT },
      idempotencyKey: 'v2-same-1',
    }),
    (e) => e instanceof EmpxToolError && e.code === 'SLIPPAGE_REQUIRED',
  );
  assert.equal(calls.length, 0);
});

// ── Review fixes ───────────────────────────────────────────────────────────
test('refuses a plan whose signed minimum is worth far less than the input, before signing', async () => {
  const { config, wallet, calls } = setup();
  // The input is worth $50; the plan's minimum output is valued at $1.
  valuation.valueUsd = async (_c, _chain, token, raw) => (token.toLowerCase() === TOKEN ? Number(raw) * 0.01 : 1);
  await assert.rejects(
    handleExecuteAndSend(config, sameChainArgs()),
    (e) => e instanceof EmpxToolError && e.code === 'UNSAFE_PLAN' && /worth/.test(e.message),
  );
  assert.deepEqual(paths(calls), REFUSED);
  assert.equal(wallet.sent.length, 0);
});

test('a retry after a failed simulation plans a new basket under a new key', async () => {
  let quotes = 0;
  // Like the API: every quote is a new plan with its own id and hash.
  const { config, wallet, calls } = setup({ plan: (c) => planFor(c, { id: `plan-empseal:${++quotes}` }) });
  wallet.allowanceValue = 10n ** 30n;
  wallet.simulateError = new Error('execution reverted');
  await rejectsWith(handleExecuteAndSend(config, sameChainArgs('sim')), 'SIMULATION_FAILED');
  wallet.simulateError = undefined;
  // A replayed basket would hand back the old, possibly expired leg: every attempt plans afresh.
  await handleExecuteAndSend(config, sameChainArgs('sim'));
  assert.equal(paths(calls).filter((p) => p === `POST /v2/baskets/${BASKET}/cancel`).length, 1);
  const keys = calls.filter((c) => c.path === '/v2/baskets').map((c) => c.headers['Idempotency-Key']);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
});

test('the swap is not sent once the plan expires while approvals confirm', async () => {
  const { config, wallet } = setup();
  const send = wallet.send.bind(wallet);
  wallet.send = async (chainId, call) => {
    const r = await send(chainId, call);
    Date.now = () => (NOW + 120) * 1000; // past the plan's 60s expiry
    return r;
  };
  const r = (await handleExecuteAndSend(config, sameChainArgs('late'))) as Record<string, any>;
  assert.equal(r.status, 'failed');
  assert.deepEqual(
    r.transactions.map((t: { step: string }) => t.step),
    ['approval'],
  );
  assert.match(r.nextStep, /expired/);
  assert.equal((await handleAgentWalletStatus(config, {})).spentLast24hUsd, 0);
});
