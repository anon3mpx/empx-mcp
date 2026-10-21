import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Interface, Wallet, verifyMessage } from 'ethers';

import { handleExecuteAndSend, handleConfirmSubmitted, handleAgentWalletStatus, valuation } from './executeAndSend.js';
import { buildIntentActionMessage } from './intentActions.js';
import type { AgentWallet, SentTx } from '../agentWallet.js';
import type { EmpxMcpConfig, Guardrails } from '../config.js';
import type { PlanCall } from '../executionPlan.js';
import { EmpxToolError } from '../errors.js';
import { testConfig } from '../testUtils.js';

const TOKEN = '0x1111111111111111111111111111111111111111';
const OUT = '0x5555555555555555555555555555555555555555';
const ROUTER = '0x2222222222222222222222222222222222222222';
const INTENT_ID = `0x${'ab'.repeat(32)}`;

class FakeWallet implements AgentWallet {
  readonly source = 'test';
  readonly key = Wallet.createRandom();
  readonly address = this.key.address;
  sent: Array<{ chainId: number; call: PlanCall }> = [];
  allowanceValue = 0n;
  simulateError?: Error;
  sendStatus: SentTx['status'] = 'confirmed';

  async simulate() { if (this.simulateError) throw this.simulateError; }
  async send(chainId: number, call: PlanCall): Promise<SentTx> {
    this.sent.push({ chainId, call });
    return { chainId, hash: `0x${String(this.sent.length).padStart(64, '0')}`, status: this.sendStatus };
  }
  async allowance() { return this.allowanceValue; }
  async nativeBalance() { return 10n ** 18n; }
  signMessage(m: string) { return this.key.signMessage(m); }
}

interface Setup {
  config: EmpxMcpConfig;
  wallet: FakeWallet;
  requests: Array<{ url: string; body: Record<string, unknown> }>;
}

function setup(opts: {
  guardrails?: Partial<Guardrails>;
  responses?: Record<string, unknown>;
  ackStatus?: number;
  usdPerUnit?: number;
} = {}): Setup {
  const stateDir = mkdtempSync(join(tmpdir(), 'agent-'));
  const wallet = new FakeWallet();
  const config = testConfig({
    agentId: 'bot',
    executionMode: 'autonomous',
    agentWallet: wallet,
    autonomous: {
      signer: { kind: 'env', privateKey: '0x' },
      stateDir,
      rpcUrls: new Map(),
      confirmTimeoutMs: 1000,
      guardrails: {
        maxTxUsd: 100, maxDailyUsd: 150, maxSlippageBps: 100, pauseFile: join(stateDir, 'PAUSE'),
        ...opts.guardrails,
      },
    },
  });
  const usdPerUnit = opts.usdPerUnit ?? 0.01;
  valuation.valueUsd = async (_c, _chain, _token, raw) => Number(raw) * usdPerUnit;

  const requests: Setup['requests'] = [];
  const responses: Record<string, unknown> = {
    '/partner/v1/swap-single-chain': {
      tradeInfo: { amountOut: '9' }, calldata: { to: ROUTER, data: '0xabcd', value: '0' }, swapType: 'ERC20ToERC20',
    },
    '/partner/v1/quote': { offerSet: { offerSetId: 'os', bestOfferId: 'o1' } },
    '/partner/v1/quote/select': {
      intentId: INTENT_ID,
      quote: { rail: 'across' },
      integration: { contractAddress: ROUTER, calldata: '0xfeed', value: '0', expiresAt: Math.floor(Date.now() / 1000) + 600 },
    },
    ...opts.responses,
  };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
    requests.push({ url: url.pathname, body });
    if (url.pathname.endsWith('/submitted')) {
      const status = opts.ackStatus ?? 200;
      return new Response(JSON.stringify(status === 200 ? { ok: true } : { error: 'BAD' }), { status });
    }
    const r = responses[url.pathname];
    if (!r) return new Response('no route', { status: 404 });
    return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { config, wallet, requests };
}

const sameChainArgs = (key = 'k1', amount = '5000') => ({
  from: { chainId: 1, token: TOKEN, amount }, to: { chainId: 1, token: OUT }, idempotencyKey: key,
});
const crossChainArgs = (key = 'x1') => ({
  from: { chainId: 1, token: TOKEN, amount: '5000' }, to: { chainId: 10, token: OUT }, idempotencyKey: key,
});

async function rejectsWith(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (err: unknown) => err instanceof EmpxToolError && err.code === code);
}

test('same-chain: approves exactly, swaps, pins the recipient to the agent wallet', async () => {
  const { config, wallet, requests } = setup();
  const result = await handleExecuteAndSend(config, sameChainArgs()) as Record<string, any>;

  assert.equal(result.status, 'completed');
  assert.deepEqual(result.transactions.map((t: { step: string }) => t.step), ['approval', 'swap']);
  assert.equal(wallet.sent[1].call.data, '0xabcd');
  const swapReq = requests.find((r) => r.url.endsWith('/swap-single-chain'))!;
  assert.equal(swapReq.body.recipient, wallet.address);
  assert.equal(swapReq.body.agentId, 'bot');
  assert.equal(swapReq.body.slippageBps, 50);
  assert.equal(result.usd, 50);
});

test('an allowance that already covers the trade skips the approval', async () => {
  const { config, wallet } = setup();
  wallet.allowanceValue = 10n ** 30n;
  const result = await handleExecuteAndSend(config, sameChainArgs()) as Record<string, any>;
  assert.deepEqual(result.transactions.map((t: { step: string }) => t.step), ['swap']);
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
  const { config, wallet, requests } = setup();
  await rejectsWith(handleExecuteAndSend(config, sameChainArgs('big', '20000')), 'GUARDRAIL_VIOLATION');
  assert.equal(requests.length, 0);

  await handleExecuteAndSend(config, sameChainArgs('a', '9000'));
  await rejectsWith(handleExecuteAndSend(config, sameChainArgs('b', '9000')), 'GUARDRAIL_VIOLATION');
  assert.equal(wallet.sent.length, 2);

  const status = await handleAgentWalletStatus(config, {});
  assert.equal(status.spentLast24hUsd, 90);
  assert.equal(status.remainingDailyUsd, 60);
});

test('pause file, allowlists and slippage cap all refuse before sending', async () => {
  const { config, wallet } = setup({
    guardrails: { allowedChains: new Set([1]), allowedTokens: new Set([`1:${TOKEN}`, `1:${OUT}`]), maxSlippageBps: 30 },
  });
  await rejectsWith(handleExecuteAndSend(config, crossChainArgs()), 'GUARDRAIL_VIOLATION');
  await rejectsWith(
    handleExecuteAndSend(config, { ...sameChainArgs('t'), to: { chainId: 1, token: ROUTER } }),
    'GUARDRAIL_VIOLATION',
  );
  await rejectsWith(handleExecuteAndSend(config, { ...sameChainArgs('s'), slippageBps: 31 }), 'GUARDRAIL_VIOLATION');
  await rejectsWith(
    handleExecuteAndSend(config, { ...sameChainArgs('btc'), to: { chainId: 1, token: 'BTC' } }),
    'GUARDRAIL_VIOLATION',
  );
  writeFileSync(config.autonomous!.guardrails.pauseFile, '');
  await rejectsWith(handleExecuteAndSend(config, sameChainArgs('p')), 'SIGNER_PAUSED');
  assert.equal(wallet.sent.length, 0);
});

test('cross-chain: funds the intent and sends a signed submitted acknowledgement', async () => {
  const { config, wallet, requests } = setup();
  const result = await handleExecuteAndSend(config, crossChainArgs()) as Record<string, any>;

  assert.equal(result.status, 'settling');
  assert.equal(result.intentId, INTENT_ID);
  assert.deepEqual(result.transactions.map((t: { step: string }) => t.step), ['approval', 'fund']);

  const select = requests.find((r) => r.url.endsWith('/quote/select'))!;
  assert.equal(select.body.userAddress, wallet.address);
  const ack = requests.find((r) => r.url.endsWith('/submitted'))!;
  assert.equal(ack.url, `/intent/${INTENT_ID}/submitted`);
  const b = ack.body as { signature: string; timestamp: number; nonce: string; srcTxHash: string };
  const message = buildIntentActionMessage('submitted', {
    intentId: INTENT_ID, userAddress: wallet.address, timestamp: b.timestamp, nonce: b.nonce, srcTxHash: b.srcTxHash,
  });
  assert.equal(verifyMessage(message, b.signature), wallet.address);
  assert.equal(b.srcTxHash, result.transactions[1].hash);
});

test('a failed acknowledgement is reported, not thrown, and confirmSubmitted retries it', async () => {
  const { config } = setup({ ackStatus: 400 });
  const result = await handleExecuteAndSend(config, crossChainArgs()) as Record<string, any>;
  assert.equal(result.status, 'funded-unacknowledged');
  assert.match(result.nextStep, /confirmSubmitted/);

  const retry = setup();
  const ok = await handleConfirmSubmitted(retry.config, { intentId: INTENT_ID, srcTxHash: `0x${'1'.repeat(64)}` });
  assert.equal(ok.acknowledged, true);
});

test('a reverting simulation sends nothing, releases the budget, and frees the key', async () => {
  const { config, wallet } = setup();
  wallet.allowanceValue = 10n ** 30n;
  wallet.simulateError = new Error('execution reverted: MIN_OUT');
  await rejectsWith(handleExecuteAndSend(config, sameChainArgs()), 'SIMULATION_FAILED');
  assert.equal(wallet.sent.length, 0);
  assert.equal((await handleAgentWalletStatus(config, {})).spentLast24hUsd, 0);

  wallet.simulateError = undefined;
  const retried = await handleExecuteAndSend(config, sameChainArgs()) as Record<string, any>;
  assert.equal(retried.status, 'completed');
});

test('a broadcast that does not confirm is reported as pending and still counts', async () => {
  const { config, wallet } = setup();
  wallet.allowanceValue = 10n ** 30n;
  wallet.sendStatus = 'pending';
  const result = await handleExecuteAndSend(config, sameChainArgs()) as Record<string, any>;
  assert.equal(result.status, 'pending');
  assert.equal((await handleAgentWalletStatus(config, {})).spentLast24hUsd, 50);
});

test('a plan that approves a different token is refused before signing', async () => {
  const { config, wallet } = setup({
    responses: {
      '/partner/v1/quote/select': {
        intentId: INTENT_ID,
        integration: {
          mode: 'provider_direct',
          action: { kind: 'debridge_dln_order' },
          approvals: [{ token: OUT, spender: ROUTER, amount: '1' }],
          tx: { to: ROUTER, data: '0x', value: '0', chainId: 1 },
        },
      },
    },
  });
  await rejectsWith(handleExecuteAndSend(config, crossChainArgs()), 'UNSAFE_PLAN');
  assert.equal(wallet.sent.length, 0);
});

test('routes that need non-EVM funding are refused with UNSUPPORTED_ROUTE', async () => {
  const { config, wallet } = setup({
    responses: {
      '/partner/v1/quote/select': {
        intentId: INTENT_ID,
        integration: { mode: 'provider_direct', action: { kind: 'garden_htlc_order' }, nativeFunding: {} },
      },
    },
  });
  await rejectsWith(handleExecuteAndSend(config, crossChainArgs()), 'UNSUPPORTED_ROUTE');
  assert.equal(wallet.sent.length, 0);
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
  await rejectsWith(
    handleExecuteAndSend(config, { ...sameChainArgs('r'), refundAddress: OUT }),
    'INVALID_ARGUMENTS',
  );
  await rejectsWith(handleExecuteAndSend(config, { ...sameChainArgs('w'), wallet: OUT }), 'INVALID_ARGUMENTS');
  assert.equal(wallet.sent.length, 0);
});

test('a leftover partial allowance is reset to zero before approving (USDT-style tokens)', async () => {
  const { config, wallet } = setup();
  wallet.allowanceValue = 10n;
  const result = await handleExecuteAndSend(config, sameChainArgs()) as Record<string, any>;
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.transactions.map((t: { step: string }) => t.step), ['approval-reset', 'approval', 'swap']);
  const approve = new Interface(['function approve(address,uint256)']);
  assert.equal(approve.decodeFunctionData('approve', wallet.sent[0].call.data)[1], 0n);
  assert.equal(approve.decodeFunctionData('approve', wallet.sent[1].call.data)[1], 5000n);
});

// ── V2 mode: autonomous stays swap-only with an explicit slippage ───────────
test('v2: cross-chain executeAndSend is refused with the typed code, before any network call', async () => {
  const { config, requests } = setup();
  const v2 = { ...config, apiMode: 'v2' as const, v2BaseUrl: 'https://v2.example', maxTier: 2 as const };
  await assert.rejects(
    handleExecuteAndSend(v2, {
      from: { chainId: 8453, token: TOKEN, amount: '1000' }, to: { chainId: 1, token: OUT },
      idempotencyKey: 'v2-cross-1', slippageBps: 50,
    }),
    (e) => e instanceof EmpxToolError && e.code === 'AUTONOMOUS_CROSS_CHAIN_PENDING_D11',
  );
  assert.equal(requests.length, 0);
});

test('v2: a same-chain executeAndSend without slippageBps is refused, not defaulted', async () => {
  const { config, requests } = setup();
  const v2 = { ...config, apiMode: 'v2' as const, v2BaseUrl: 'https://v2.example', maxTier: 2 as const };
  await assert.rejects(
    handleExecuteAndSend(v2, {
      from: { chainId: 8453, token: TOKEN, amount: '1000' }, to: { chainId: 8453, token: OUT }, idempotencyKey: 'v2-same-1',
    }),
    (e) => e instanceof EmpxToolError && e.code === 'SLIPPAGE_REQUIRED',
  );
  assert.equal(requests.length, 0);
});
