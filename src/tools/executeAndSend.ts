// src/tools/executeAndSend.ts
//
// Autonomous execution (EMPX_EXECUTION_MODE=autonomous only). executeAndSend
// runs the same policy-aware Partner API flow as `execute`, then signs and
// broadcasts the result with the agent wallet:
//
//   guardrails -> execute -> plan checks -> approvals -> simulate -> send
//   -> (cross-chain) signed 'submitted' acknowledgement
//
// Two rules shape everything below:
//   1. Before anything is broadcast, failures THROW, so the agent can fix the
//      request and try again.
//   2. After anything is broadcast, failures RETURN a result that says what
//      happened on-chain. A thrown error invites a retry, and a retry could
//      send the trade twice.
//
// Funds only ever go to the agent wallet: `wallet` is the agent's own address,
// and fields that route output or refunds elsewhere (refundAddress,
// nativeAddress, non-EVM destinations) are refused, so a prompt-injected agent
// cannot send the proceeds to someone else.
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { getChainConfig } from 'empx-swap-sdk';
import type { EmpxMcpConfig } from '../config.js';
import type { AgentWallet, SentTx } from '../agentWallet.js';
import { EmpxToolError } from '../errors.js';
import { SpendLedger } from '../spendLedger.js';
import {
  approvalCall, assertPlanSafe, isNativeToken, planNativeValue, type ExecutionPlan,
} from '../executionPlan.js';
import { handleExecute } from './execute.js';
import { handleGetQuoteUSD } from './swapTools.js';
import { buildIntentActionMessage, handleSubmitIntentAction } from './intentActions.js';
import { withDeadline } from '../deadline.js';
import { DEFAULT_TOOL_TIMEOUT_MS } from '../config.js';
import { refuseAutonomousCrossChain, requireExplicitSlippage } from '../v2/autonomous.js';

interface SendArgs {
  from: { chainId: number; token: string; amount: string };
  to: { chainId: number; token: string };
  idempotencyKey: string;
  slippageBps?: number;
  urgency?: string;
  routing?: string;
  maxSplits?: number;
  minSavingsBps?: number;
}

interface TxStep extends SentTx { step: 'approval-reset' | 'approval' | 'swap' | 'fund' }

/** Swappable in tests; the real one routes through the swap SDK and an RPC. */
export const valuation = {
  async valueUsd(config: EmpxMcpConfig, chainId: number, token: string, rawAmount: bigint): Promise<number> {
    if (rawAmount === 0n) return 0;
    let tokenAddress = token;
    if (isNativeToken(token)) {
      const wrapped = (getChainConfig(chainId) as { WRAPPED_NATIVE?: string } | undefined)?.WRAPPED_NATIVE;
      if (!wrapped) throw new Error(`no wrapped native token configured for chain ${chainId}`);
      tokenAddress = wrapped;
    }
    const r = await handleGetQuoteUSD(config, { chainId, tokenAddress, rawAmount: rawAmount.toString() });
    return r.usd;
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
    throw new EmpxToolError('TOOL_DISABLED', 'This tool needs EMPX_EXECUTION_MODE=autonomous and a loaded agent wallet.');
  }
  let ledger = ledgers.get(wallet);
  if (!ledger) {
    ledger = new SpendLedger(config.autonomous.stateDir, wallet.address);
    ledgers.set(wallet, ledger);
  }
  return { wallet, ledger };
}

const SEND_ARGS = new Set([
  'from', 'to', 'idempotencyKey', 'slippageBps', 'urgency', 'routing', 'maxSplits', 'minSavingsBps',
]);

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
  const run = prev.catch(() => undefined).then(() => {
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
  const crossChain = a.from.chainId !== a.to.chainId;

  // v2 mode only (apiMode is undefined in v1, so this is a no-op there).
  if (config.apiMode === 'v2') {
    if (crossChain) refuseAutonomousCrossChain(config, 'executeAndSend');
    requireExplicitSlippage(config, a.slippageBps, 'executeAndSend');
  }

  // ── Guardrails that need no network ──────────────────────────────────────
  if (existsSync(g.pauseFile)) {
    throw new EmpxToolError('SIGNER_PAUSED', `Autonomous trading is paused: ${g.pauseFile} exists. Remove it to resume.`);
  }
  if (['BTC', 'SOL', 'DOGE'].includes(a.to.token)) {
    throw new EmpxToolError(
      'GUARDRAIL_VIOLATION',
      'executeAndSend only trades to EVM tokens received by the agent wallet. Non-EVM destinations need a recipient address outside it.',
    );
  }
  for (const chainId of [a.from.chainId, a.to.chainId]) {
    if (g.allowedChains && !g.allowedChains.has(chainId)) {
      throw new EmpxToolError('GUARDRAIL_VIOLATION', `Chain ${chainId} is not in EMPX_SIGNER_ALLOWED_CHAINS.`);
    }
  }
  for (const [chainId, token] of [[a.from.chainId, a.from.token], [a.to.chainId, a.to.token]] as const) {
    if (g.allowedTokens && !g.allowedTokens.has(`${chainId}:${token}`.toLowerCase())) {
      throw new EmpxToolError('GUARDRAIL_VIOLATION', `Token ${chainId}:${token} is not in EMPX_SIGNER_ALLOWED_TOKENS.`);
    }
  }
  let slippageBps: number | undefined;
  if (!crossChain) {
    slippageBps = a.slippageBps ?? Math.min(50, g.maxSlippageBps);
    if (slippageBps > g.maxSlippageBps) {
      throw new EmpxToolError(
        'GUARDRAIL_VIOLATION',
        `slippageBps ${slippageBps} exceeds EMPX_SIGNER_MAX_SLIPPAGE_BPS (${g.maxSlippageBps}).`,
      );
    }
  }

  // ── Value the trade before opening anything ──────────────────────────────
  const inputUsd = await value(config, a.from.chainId, a.from.token, BigInt(a.from.amount));
  checkCaps(inputUsd, ledger.spentToday(), g.maxTxUsd, g.maxDailyUsd);

  // ── Policy-aware Partner API flow, recipient pinned to the agent wallet ──
  const result = await handleExecute(config, {
    from: a.from,
    to: a.to,
    wallet: wallet.address,
    ...(slippageBps !== undefined ? { slippageBps } : {}),
    ...(a.urgency ? { urgency: a.urgency } : {}),
    ...(a.routing ? { routing: a.routing } : {}),
    ...(a.maxSplits !== undefined ? { maxSplits: a.maxSplits } : {}),
    ...(a.minSavingsBps !== undefined ? { minSavingsBps: a.minSavingsBps } : {}),
  }) as Record<string, unknown> & { executionPlan?: ExecutionPlan };

  const plan = result.executionPlan;
  if (!plan || !plan.autonomousSupported) {
    const intent = typeof result.intentId === 'string' ? ` Intent ${result.intentId} was quoted but not funded; it expires on its own.` : '';
    throw new EmpxToolError(
      'UNSUPPORTED_ROUTE',
      `The selected route cannot be sent autonomously: ${plan?.unsupportedReason ?? 'no execution plan'}.${intent} ` +
        'Try a different pair or amount, or use wallet mode.',
    );
  }
  try {
    assertPlanSafe(plan);
  } catch (err) {
    throw new EmpxToolError('UNSAFE_PLAN', `Refusing to sign: ${(err as Error).message}`);
  }

  // Everything that leaves the wallet, gas aside: the input token plus any
  // native value the transactions carry (bridge fees, native input).
  const nativeValue = planNativeValue(plan);
  const totalUsd = plan.nativeIn
    ? await value(config, plan.chainId, 'NATIVE', nativeValue > BigInt(plan.amountIn) ? nativeValue : BigInt(plan.amountIn))
    : inputUsd + await value(config, plan.chainId, 'NATIVE', nativeValue);
  checkCaps(totalUsd, ledger.spentToday(), g.maxTxUsd, g.maxDailyUsd);

  const balance = await wallet.nativeBalance(plan.chainId);
  if (balance < nativeValue) {
    throw new EmpxToolError('INSUFFICIENT_FUNDS', `Agent wallet holds ${balance} wei on chain ${plan.chainId}; the plan sends ${nativeValue} wei plus gas.`);
  }

  // ── Broadcast. From the first send on, report instead of throwing. ───────
  const reservation = `${a.idempotencyKey}:${randomBytes(4).toString('hex')}`;
  ledger.reserve(reservation, totalUsd);
  ledger.recordIdempotent(a.idempotencyKey, fingerprint, {
    status: 'in-progress',
    message: 'A previous attempt with this idempotencyKey started broadcasting and did not finish. ' +
      'Check the agent wallet history before trading again with a new key.',
  });
  const steps: TxStep[] = [];
  const finish = (status: string, extra: Record<string, unknown>, spent: boolean) => {
    if (!spent) ledger.release(reservation);
    const out = {
      status,
      mode: crossChain ? 'cross-chain' : 'same-chain',
      wallet: wallet.address,
      usd: totalUsd,
      transactions: steps,
      ...(plan.intentId ? { intentId: plan.intentId } : {}),
      ...(result.tradeInfo ? { tradeInfo: result.tradeInfo } : {}),
      ...(result.quote ? { quote: result.quote } : {}),
      ...extra,
    };
    ledger.recordIdempotent(a.idempotencyKey, fingerprint, out);
    return out;
  };

  try {
    for (const approval of plan.approvals) {
      const current = await wallet.allowance(plan.chainId, approval.token, approval.spender);
      if (current >= BigInt(approval.amount)) continue;
      // USDT and similar tokens revert when an allowance is changed from one
      // non-zero value to another, so a leftover partial allowance is reset
      // to zero first. Harmless for standard ERC-20s.
      const sends = current > 0n
        ? [{ step: 'approval-reset' as const, call: approvalCall({ ...approval, amount: '0' }) },
          { step: 'approval' as const, call: approvalCall(approval) }]
        : [{ step: 'approval' as const, call: approvalCall(approval) }];
      for (const { step, call } of sends) {
        const sent = await wallet.send(plan.chainId, call);
        steps.push({ step, ...sent });
        if (sent.status !== 'confirmed') {
          return finish(sent.status === 'pending' ? 'pending' : 'failed', {
            nextStep: sent.status === 'pending'
              ? 'The approval is not confirmed yet. Wait for it, then run the trade again with a NEW idempotencyKey.'
              : 'The approval reverted. No input tokens moved.',
          }, false);
        }
      }
    }

    if (plan.kind !== 'same-chain' && plan.expiresAt !== undefined && plan.expiresAt <= Math.floor(Date.now() / 1000)) {
      return finish('failed', { nextStep: 'The route expired while approving. Run the trade again with a NEW idempotencyKey.' }, false);
    }

    const main = plan.txs[0];
    try {
      await wallet.simulate(plan.chainId, main);
    } catch (err) {
      const reason = (err as Error).message;
      if (steps.length === 0) {
        ledger.release(reservation);
        ledger.forgetIdempotent(a.idempotencyKey);
        throw new EmpxToolError('SIMULATION_FAILED', `The transaction would revert, so nothing was sent: ${reason}`);
      }
      return finish('failed', { simulationError: reason, nextStep: 'The swap would revert, so it was not sent. The approval stays in place.' }, false);
    }

    const sent = await wallet.send(plan.chainId, main);
    steps.push({ step: crossChain ? 'fund' : 'swap', ...sent });
    if (sent.status === 'reverted') {
      return finish('failed', { nextStep: 'The transaction reverted on-chain. No input tokens moved; gas was spent.' }, false);
    }
    if (sent.status === 'pending') {
      return finish('pending', {
        nextStep: crossChain
          ? `Not confirmed yet. Once it confirms, call confirmSubmitted with intentId and srcTxHash ${sent.hash}.`
          : 'Not confirmed yet. Check the transaction hash before trading again.',
      }, true);
    }

    if (!crossChain) return finish('completed', {}, true);

    const ack = await acknowledge(config, wallet, plan.intentId!, sent.hash);
    return ack.ok
      ? finish('settling', { acknowledged: true, nextStep: 'Poll status with intentId until settled or failed.' }, true)
      : finish('funded-unacknowledged', {
        acknowledged: false,
        ackError: ack.error,
        nextStep: `Call confirmSubmitted with intentId and srcTxHash ${sent.hash}. Until then EmpX does not know the intent was funded.`,
      }, true);
  } catch (err) {
    if (err instanceof EmpxToolError && err.code === 'SIMULATION_FAILED') throw err;
    // Anything else after the first broadcast attempt: report what is known.
    return finish(steps.length ? 'unknown' : 'failed', {
      error: (err as Error).message,
      nextStep: steps.length
        ? 'An error occurred after broadcasting. Check the transaction hashes before trading again.'
        : 'Nothing was confirmed as sent, but the agent wallet may have a pending transaction. ' +
          'Check it, then retry with a NEW idempotencyKey.',
    }, steps.length > 0);
  }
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
    throw new EmpxToolError('GUARDRAIL_VIOLATION', `Trade is worth $${usd.toFixed(2)}, above EMPX_SIGNER_MAX_TX_USD ($${maxTx}).`);
  }
  if (spentToday + usd > maxDaily) {
    throw new EmpxToolError(
      'GUARDRAIL_VIOLATION',
      `Trade of $${usd.toFixed(2)} would take the last 24h to $${(spentToday + usd).toFixed(2)}, above EMPX_SIGNER_MAX_DAILY_USD ($${maxDaily}).`,
    );
  }
}

async function acknowledge(config: EmpxMcpConfig, wallet: AgentWallet, intentId: string, srcTxHash: string) {
  try {
    const nonce = '0x' + randomBytes(16).toString('hex');
    const timestamp = Date.now();
    const message = buildIntentActionMessage('submitted', { intentId, userAddress: wallet.address, timestamp, nonce, srcTxHash });
    const signature = await wallet.signMessage(message);
    const response = await handleSubmitIntentAction(config, {
      action: 'submitted', intentId, userAddress: wallet.address, signature, timestamp, nonce, srcTxHash,
    });
    return { ok: true as const, response };
  } catch (err) {
    return { ok: false as const, error: (err as Error).message };
  }
}

/** Re-sends the signed 'submitted' acknowledgement for an intent the agent
 *  wallet funded, e.g. after executeAndSend returned funded-unacknowledged. */
export async function handleConfirmSubmitted(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const { wallet } = requireAutonomous(config);
  const intentId = args.intentId as string;
  const srcTxHash = args.srcTxHash as string;
  const ack = await acknowledge(config, wallet, intentId, srcTxHash);
  if (!ack.ok) throw new EmpxToolError('ACK_FAILED', `Acknowledgement failed: ${ack.error}`, true);
  return { acknowledged: true, intentId, srcTxHash, response: ack.response };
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
    ...(chainId !== undefined
      ? { chainId, nativeBalance: (await wallet.nativeBalance(chainId)).toString() }
      : {}),
  };
}
