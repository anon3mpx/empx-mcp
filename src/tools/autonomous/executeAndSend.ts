// src/tools/executeAndSend.ts
//
// Autonomous execution (EMPX_EXECUTION_MODE=autonomous only). executeAndSend
// swaps on one chain through the V2 API's empseal rail and signs with the agent
// wallet. The public /v2/quote never offers empseal (V2 strips it from allowedRails);
// V2 routes a same-chain ERC-20 basket leg paying its own sender through empseal
// itself, so the swap is a basket of one leg:
//
//   guardrails -> plan basket -> begin -> commit leg -> leg plan -> verify
//     -> approvals -> simulate -> send -> reportStep (against the leg's intent)
//
// Cross-chain sends are refused (AUTONOMOUS_CROSS_CHAIN_PENDING_D11), and so is
// native input: the empseal rail takes ERC-20 input only.
//
// Two rules shape everything below:
//   1. Before anything is broadcast, failures THROW, so the agent can fix the
//      request and try again.
//   2. After anything is broadcast, failures RETURN a result that says what
//      happened on-chain. A thrown error invites a retry, and a retry could
//      send the trade twice.
//
// Funds only ever go to the agent wallet: the quote's sender and recipient are
// the agent's own address, the plan is checked step by step against that and
// against the router V2 pins (src/v2/empsealRouters.ts, src/v2/autonomousVerify.ts), and
// arguments that could route funds elsewhere are refused.
import { existsSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { Interface } from 'ethers';
import { createRouter, getChainConfig } from 'empx-swap-sdk';
import type { EmpxMcpConfig } from '../../config/config.js';
import type { AgentWallet, SentTx } from '../../autonomous/agentWallet.js';
import { EmpxToolError } from '../../runtime/errors.js';
import { SpendLedger } from '../../autonomous/spendLedger.js';
import { handleGetQuoteUSD } from '../local/swapTools.js';
import { withDeadline } from '../../runtime/deadline.js';
import { DEFAULT_TOOL_TIMEOUT_MS } from '../../config/config.js';
import { resolveRpcProvider } from '../../runtime/rpc.js';
import { withRpcRetry } from '../../runtime/rpcRetry.js';
import { refuseAutonomousCrossChain, requireExplicitSlippage } from '../../autonomous/autonomous.js';
import { raisedApproval } from '../../v2/domain/executionPlan.js';
import { verifyAutonomousSwap } from '../../autonomous/autonomousVerify.js';
import { empsealRouter } from '../../autonomous/empsealRouters.js';
import { toAssetId } from '../../runtime/caip.js';
import type { V2Client } from '../../v2/clients/client.js';
import { makeClient, maxTierOf } from '../v2/v2Common.js';

interface SendArgs {
  from: { chainId: number; token: string; amount: string };
  to: { chainId: number; token: string };
  idempotencyKey: string;
  slippageBps?: number;
}

/** How far below the input's USD value the signed minimum may be valued, beyond the slippage itself:
 *  room for the aggregator fee and for two independent USD valuations disagreeing. */
const VALUE_MARGIN_BPS = 300;
const ERC20 = new Interface(['function approve(address spender, uint256 amount) returns (bool)']);
const WNATIVE = new Interface(['function WNATIVE() view returns (address)']);
const LEG = 'swap';
const isNative = (token: string) => token.toUpperCase() === 'NATIVE';

interface TxStep extends SentTx {
  step: 'approval-reset' | 'approval' | 'swap';
}

/** Swappable in tests; the real one routes through the swap SDK and an RPC. */
export const valuation = {
  async valueUsd(config: EmpxMcpConfig, chainId: number, token: string, rawAmount: bigint): Promise<number> {
    if (rawAmount === 0n) return 0;
    let tokenAddress = token;
    if (isNative(token)) {
      const wrapped = (getChainConfig(chainId) as { WRAPPED_NATIVE?: string } | undefined)?.WRAPPED_NATIVE;
      if (!wrapped) throw new Error(`no wrapped native token configured for chain ${chainId}`);
      tokenAddress = wrapped;
    }
    const r = await handleGetQuoteUSD(config, { chainId, tokenAddress, rawAmount: rawAmount.toString() });
    return r.usd;
  },
  /** ERC-20 decimals, read on-chain: the V2 quote needs them. */
  async decimals(config: EmpxMcpConfig, chainId: number, token: string): Promise<number> {
    const router = createRouter(chainId, resolveRpcProvider(config) as never);
    return Number(await withRpcRetry(() => router.getTokenDecimals(token)));
  },
};

const ledgers = new WeakMap<AgentWallet, SpendLedger>();
/** One trade at a time per wallet. Concurrent trades would each pass the
 *  daily-cap check before either reserved its spend. */
const tradeQueues = new WeakMap<AgentWallet, Promise<unknown>>();
const inFlight = new Map<string, { fingerprint: string; run: Promise<unknown> }>();

function requireAutonomous(config: EmpxMcpConfig): { wallet: AgentWallet; ledger: SpendLedger } {
  const wallet = config.agentWallet;
  if (config.executionMode !== 'autonomous' || !config.autonomous || !wallet) {
    throw new EmpxToolError(
      'TOOL_DISABLED',
      'This tool needs EMPX_EXECUTION_MODE=autonomous and a loaded agent wallet.',
    );
  }
  let ledger = ledgers.get(wallet);
  if (!ledger) {
    ledger = new SpendLedger(config.autonomous.stateDir, wallet.address);
    ledgers.set(wallet, ledger);
  }
  return { wallet, ledger };
}

const SEND_ARGS = new Set(['from', 'to', 'idempotencyKey', 'slippageBps']);

export async function handleExecuteAndSend(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const { wallet, ledger } = requireAutonomous(config);
  // Refused rather than ignored: an agent passing refundAddress or wallet must
  // not believe it took effect. Funds always go to the agent wallet.
  const unknown = Object.keys(args).filter((k) => !SEND_ARGS.has(k));
  if (unknown.length > 0) {
    throw new EmpxToolError(
      'INVALID_ARGUMENTS',
      `executeAndSend does not accept ${unknown.join(', ')}. Output and refunds always go to the agent wallet.`,
    );
  }
  const a = args as unknown as SendArgs;
  const fingerprint = JSON.stringify(args);

  const running = inFlight.get(a.idempotencyKey);
  if (running) {
    if (running.fingerprint !== fingerprint) throw keyReused();
    return running.run;
  }

  const recorded = ledger.getIdempotent(a.idempotencyKey);
  if (recorded) {
    if (recorded.fingerprint !== fingerprint) throw keyReused();
    return recorded.result;
  }

  const prev = tradeQueues.get(wallet) ?? Promise.resolve();
  const run = prev
    .catch(() => undefined)
    .then(() => {
      // A queued duplicate may have been recorded while it waited.
      const done = ledger.getIdempotent(a.idempotencyKey);
      if (done) {
        if (done.fingerprint !== fingerprint) throw keyReused();
        return done.result;
      }
      return sendOnce(config, wallet, ledger, a, fingerprint);
    });
  tradeQueues.set(wallet, run);
  inFlight.set(a.idempotencyKey, { fingerprint, run });
  try {
    return await run;
  } finally {
    inFlight.delete(a.idempotencyKey);
  }
}

function keyReused() {
  return new EmpxToolError(
    'IDEMPOTENCY_KEY_REUSED',
    'executeAndSend: idempotencyKey was already used with different arguments. Use a new key for a new trade.',
  );
}

async function sendOnce(
  config: EmpxMcpConfig,
  wallet: AgentWallet,
  ledger: SpendLedger,
  a: SendArgs,
  fingerprint: string,
) {
  const g = config.autonomous!.guardrails;
  if (a.from.chainId !== a.to.chainId) refuseAutonomousCrossChain(config, 'executeAndSend');
  requireExplicitSlippage(config, a.slippageBps, 'executeAndSend');

  // ── Guardrails that need no network ──────────────────────────────────────
  if (existsSync(g.pauseFile)) {
    throw new EmpxToolError(
      'SIGNER_PAUSED',
      `Autonomous trading is paused: ${g.pauseFile} exists. Remove it to resume.`,
    );
  }
  if (isNative(a.from.token)) {
    throw new EmpxToolError(
      'NATIVE_INPUT_UNSUPPORTED',
      'executeAndSend swaps from an ERC-20 only: the V2 same-chain rail (empseal) takes no native input.',
      false,
      'Swap from an ERC-20. To trade native value, wrap it first in wallet mode.',
    );
  }
  for (const chainId of [a.from.chainId, a.to.chainId]) {
    if (g.allowedChains && !g.allowedChains.has(chainId)) {
      throw new EmpxToolError('GUARDRAIL_VIOLATION', `Chain ${chainId} is not in EMPX_SIGNER_ALLOWED_CHAINS.`);
    }
  }
  for (const [chainId, token] of [
    [a.from.chainId, a.from.token],
    [a.to.chainId, a.to.token],
  ] as const) {
    if (g.allowedTokens && !g.allowedTokens.has(`${chainId}:${token}`.toLowerCase())) {
      throw new EmpxToolError('GUARDRAIL_VIOLATION', `Token ${chainId}:${token} is not in EMPX_SIGNER_ALLOWED_TOKENS.`);
    }
  }
  const slippageBps = a.slippageBps as number;
  if (slippageBps > g.maxSlippageBps) {
    throw new EmpxToolError(
      'GUARDRAIL_VIOLATION',
      `slippageBps ${slippageBps} exceeds EMPX_SIGNER_MAX_SLIPPAGE_BPS (${g.maxSlippageBps}).`,
    );
  }
  const chainId = a.from.chainId;
  const pinnedRouter = empsealRouter(chainId);
  if (!pinnedRouter) {
    throw new EmpxToolError(
      'NO_AUTONOMOUS_ROUTE',
      `V2 has no empseal router on chain ${chainId}, so there is no same-chain swap an agent may sign there.`,
      false,
      'Use a chain with an EMPX aggregator, or swap in wallet mode.',
    );
  }

  // ── Value the trade before opening anything ──────────────────────────────
  const inputUsd = await value(config, a.from.chainId, a.from.token, BigInt(a.from.amount));
  checkCaps(inputUsd, ledger.spentToday(), g.maxTxUsd, g.maxDailyUsd);

  // ── A basket of one leg, sender and recipient pinned to the agent wallet ──
  // A fresh basket per attempt: a retry after a refusal before signing must quote again, not replay a stale leg.
  const client = makeClient(config);
  const decimals = await valuation.decimals(config, chainId, a.from.token);
  const basketKey = `eas_${createHash('sha256')
    .update(`${wallet.address}:${a.idempotencyKey}:${randomBytes(8).toString('hex')}`)
    .digest('hex')
    .slice(0, 40)}`;
  const basket = await client.baskets.plan(
    {
      sender: wallet.address,
      recipient: wallet.address,
      maxTier: maxTierOf(config),
      legs: [
        {
          legId: LEG,
          from: { asset: toAssetId(a.from.token, chainId), amount: a.from.amount, decimals },
          toAsset: toAssetId(a.to.token, chainId),
          slippageBps,
        },
      ],
    },
    { idempotencyKey: basketKey },
  );
  const leg = basket.legs.find((l) => l.legId === LEG);
  if (!leg || leg.state !== 'planned') {
    const why = leg?.reason ? ` (${String(leg.reason)})` : '';
    throw new EmpxToolError(
      'NO_AUTONOMOUS_ROUTE',
      `The V2 API found no empseal swap for this pair and amount${why}, so nothing was committed or sent.`,
      true,
      'Try a different pair or amount.',
    );
  }
  let begun = false;
  const refuse = async (e: unknown): Promise<never> => {
    if (begun) await cancelQuietly(client, basket.basketId);
    throw e;
  };
  let intentId = '';
  let plan;
  try {
    await client.baskets.begin(basket.basketId, {
      expectedVersion: basket.version,
      idempotencyKey: `${basketKey}:begin`,
    });
    begun = true;
    intentId = (await client.baskets.commitLeg(basket.basketId, LEG)).intentId;
    const exec = await client.baskets.legExecution(basket.basketId, LEG);
    if (exec.intentId !== intentId)
      throw new EmpxToolError(
        'UNSAFE_PLAN',
        'Refusing to sign: the leg steps name a different intent than its commit.',
      );
    plan = exec.plan;
  } catch (e) {
    return refuse(e);
  }

  let checked;
  try {
    const wrappedNative = isNative(a.to.token) ? await wrappedNativeOf(wallet, chainId, pinnedRouter) : undefined;
    checked = verifyAutonomousSwap(plan, {
      chainId,
      tokenIn: a.from.token,
      amountIn: a.from.amount,
      tokenOut: a.to.token,
      wallet: wallet.address,
      now: Math.floor(Date.now() / 1000),
      slippageBps,
      ...(wrappedNative ? { wrappedNative } : {}),
    });
  } catch (err) {
    return refuse(new EmpxToolError('UNSAFE_PLAN', `Refusing to sign: ${(err as Error).message}`));
  }
  const { router, swap } = checked;
  const totalUsd = inputUsd; // An ERC-20 swap carries no native value (checked above).
  // The plan's own quote cannot vouch for itself: value the signed minimum independently.
  let minimumUsd: number;
  try {
    minimumUsd = await value(config, chainId, a.to.token, BigInt(checked.minimumOut));
  } catch (e) {
    return refuse(e);
  }
  const floorUsd = (inputUsd * (10_000 - slippageBps - VALUE_MARGIN_BPS)) / 10_000;
  if (minimumUsd < floorUsd) {
    return refuse(
      new EmpxToolError(
        'UNSAFE_PLAN',
        `Refusing to sign: the swap's minimum output is worth $${minimumUsd.toFixed(2)}, below $${floorUsd.toFixed(2)} ` +
          `for an input worth $${inputUsd.toFixed(2)} at ${slippageBps} bps slippage.`,
      ),
    );
  }

  // ── Broadcast. From the first send on, report instead of throwing. ───────
  const reservation = `${a.idempotencyKey}:${randomBytes(4).toString('hex')}`;
  ledger.reserve(reservation, totalUsd);
  ledger.recordIdempotent(a.idempotencyKey, fingerprint, {
    status: 'in-progress',
    intentId,
    message:
      'A previous attempt with this idempotencyKey started broadcasting and did not finish. ' +
      'Check the agent wallet history before trading again with a new key.',
  });
  const steps: TxStep[] = [];
  const reported: Record<string, boolean> = {};
  const report = async (stepId: string, hash: string) => {
    try {
      reported[stepId] = (await client.reportStep(intentId, stepId, hash)).accepted !== false;
    } catch {
      reported[stepId] = false;
    }
  };
  const finish = (status: string, extra: Record<string, unknown>, spent: boolean) => {
    if (!spent) ledger.release(reservation);
    const unreported = Object.entries(reported).filter(([, ok]) => !ok);
    const reportNote = unreported.length
      ? ` Call reportStep with intentId ${intentId}, stepId (${unreported.map(([id]) => id).join(', ')}) and txHash so the V2 API records it.`
      : '';
    const nextStep = [extra.nextStep, reportNote.trim()].filter(Boolean).join(' ');
    const out = {
      status,
      mode: 'same-chain',
      wallet: wallet.address,
      usd: totalUsd,
      intentId,
      planId: plan.id,
      minimumOut: checked.minimumOut,
      transactions: steps,
      reported,
      ...extra,
      ...(nextStep ? { nextStep } : {}),
    };
    ledger.recordIdempotent(a.idempotencyKey, fingerprint, out);
    return out;
  };

  try {
    const current = await wallet.allowance(chainId, a.from.token, router);
    const amounts = raisedApproval(current, BigInt(a.from.amount), { resetFirst: true });
    let approvalHash: string | undefined;
    for (const [i, amount] of amounts.entries()) {
      const step = amount === 0n && i < amounts.length - 1 ? ('approval-reset' as const) : ('approval' as const);
      const sent = await wallet.send(chainId, {
        to: a.from.token,
        data: ERC20.encodeFunctionData('approve', [router, amount]),
        value: '0',
      });
      steps.push({ step, ...sent });
      if (sent.status !== 'confirmed') {
        return finish(
          sent.status === 'pending' ? 'pending' : 'failed',
          {
            nextStep:
              sent.status === 'pending'
                ? 'The approval is not confirmed yet. Wait for it, then run the trade again with a NEW idempotencyKey.'
                : 'The approval reverted. No input tokens moved.',
          },
          false,
        );
      }
      approvalHash = sent.hash;
    }
    if (approvalHash) await report(checked.approve.id, approvalHash);
    if (Math.floor(Date.now() / 1000) >= plan.expiresAt) {
      return finish(
        'failed',
        {
          nextStep:
            'The plan expired while the approval confirmed, so the swap was not sent. The approval stays in place. ' +
            'Run the trade again with a NEW idempotencyKey.',
        },
        false,
      );
    }

    const call = { to: swap.to, data: swap.data, value: swap.value || '0' };
    try {
      await wallet.simulate(chainId, call);
    } catch (err) {
      const reason = (err as Error).message;
      if (steps.length === 0) {
        ledger.release(reservation);
        ledger.forgetIdempotent(a.idempotencyKey);
        await cancelQuietly(client, basket.basketId);
        throw new EmpxToolError('SIMULATION_FAILED', `The transaction would revert, so nothing was sent: ${reason}`);
      }
      return finish(
        'failed',
        {
          simulationError: reason,
          nextStep: 'The swap would revert, so it was not sent. The approval stays in place.',
        },
        false,
      );
    }

    const sent = await wallet.send(chainId, call);
    steps.push({ step: 'swap', ...sent });
    if (sent.status === 'reverted') {
      return finish(
        'failed',
        { nextStep: 'The transaction reverted on-chain. No input tokens moved; gas was spent.' },
        false,
      );
    }
    if (sent.status === 'pending') {
      return finish(
        'pending',
        { nextStep: 'Not confirmed yet. Check the transaction hash before trading again.' },
        true,
      );
    }
    await report(swap.id, sent.hash);
    return finish('completed', {}, true);
  } catch (err) {
    if (err instanceof EmpxToolError && err.code === 'SIMULATION_FAILED') throw err;
    // Anything else after the first broadcast attempt: report what is known.
    return finish(
      steps.length ? 'unknown' : 'failed',
      {
        error: (err as Error).message,
        nextStep: steps.length
          ? 'An error occurred after broadcasting. Check the transaction hashes before trading again.'
          : 'Nothing was confirmed as sent, but the agent wallet may have a pending transaction. ' +
            'Check it, then retry with a NEW idempotencyKey.',
      },
      steps.length > 0,
    );
  }
}

/** Best effort: releases the basket's reservation when nothing will be signed. A committed, unsigned leg just expires. */
async function cancelQuietly(client: V2Client, basketId: string): Promise<void> {
  try {
    await client.baskets.cancel(basketId);
  } catch {
    // The basket expires on its own.
  }
}

/** The pinned router's WNATIVE(), read on-chain as V2's verifier reads it. */
async function wrappedNativeOf(wallet: AgentWallet, chainId: number, router: string): Promise<string> {
  const raw = await wallet.read(chainId, { to: router, data: WNATIVE.encodeFunctionData('WNATIVE') });
  return String(WNATIVE.decodeFunctionResult('WNATIVE', raw)[0]);
}

async function value(config: EmpxMcpConfig, chainId: number, token: string, raw: bigint): Promise<number> {
  try {
    const usd = await withDeadline(
      valuation.valueUsd(config, chainId, token, raw),
      config.toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
      'executeAndSend valuation',
    );
    if (!Number.isFinite(usd) || usd < 0) throw new Error(`got ${usd}`);
    return usd;
  } catch (err) {
    throw new EmpxToolError(
      'VALUATION_FAILED',
      `Could not value ${token} on chain ${chainId} in USD, so the spend caps cannot be checked and nothing was sent: ${(err as Error).message}`,
      true,
    );
  }
}

function checkCaps(usd: number, spentToday: number, maxTx: number, maxDaily: number) {
  if (usd > maxTx) {
    throw new EmpxToolError(
      'GUARDRAIL_VIOLATION',
      `Trade is worth $${usd.toFixed(2)}, above EMPX_SIGNER_MAX_TX_USD ($${maxTx}).`,
    );
  }
  if (spentToday + usd > maxDaily) {
    throw new EmpxToolError(
      'GUARDRAIL_VIOLATION',
      `Trade of $${usd.toFixed(2)} would take the last 24h to $${(spentToday + usd).toFixed(2)}, above EMPX_SIGNER_MAX_DAILY_USD ($${maxDaily}).`,
    );
  }
}

export async function handleAgentWalletStatus(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const { wallet, ledger } = requireAutonomous(config);
  const g = config.autonomous!.guardrails;
  const spent = ledger.spentToday();
  const chainId = typeof args.chainId === 'number' ? args.chainId : undefined;
  return {
    address: wallet.address,
    keySource: wallet.source,
    paused: existsSync(g.pauseFile),
    pauseFile: g.pauseFile,
    spentLast24hUsd: spent,
    remainingDailyUsd: Math.max(0, g.maxDailyUsd - spent),
    guardrails: {
      maxTxUsd: g.maxTxUsd,
      maxDailyUsd: g.maxDailyUsd,
      maxSlippageBps: g.maxSlippageBps,
      allowedChains: g.allowedChains ? [...g.allowedChains] : 'any',
      allowedTokens: g.allowedTokens ? [...g.allowedTokens] : 'any',
    },
    ...(chainId !== undefined ? { chainId, nativeBalance: (await wallet.nativeBalance(chainId)).toString() } : {}),
  };
}
