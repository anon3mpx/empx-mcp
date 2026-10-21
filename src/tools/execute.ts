import type { EmpxMcpConfig } from '../config.js';
import { withAgentId } from '../auth.js';
import { partnerApiPost } from '../partnerApiClient.js';
import { EmpxToolError } from '../errors.js';
import { buildExecutionPlan, toWalletSendCalls } from '../executionPlan.js';

interface ExecuteArgs {
  from: { chainId: number; token: string; amount: string };
  to: { chainId: number; token: string; nativeAddress?: string };
  wallet: string;
  slippageBps?: number;
  urgency?: string;
  refundAddress?: string;
  nativeDstAddress?: string;
  routing?: string;
  maxSplits?: number;
  minSavingsBps?: number;
  idempotencyKey?: string;
}

/** execute -- composite Partner API flow.
 *  same-chain: POST /swap-single-chain so partner quota and AgentPolicyGuard
 *  apply before calldata is returned.
 *  cross-chain: POST /quote, then POST /quote/select. */
export async function handleExecute(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const key = (args as unknown as ExecuteArgs).idempotencyKey;
  if (key === undefined) return executeOnce(config, args);
  return dedupe(`${config.apiKey}:${key}`, args, () => executeOnce(config, args));
}

/** In-process replay for `execute`, keyed by the caller's idempotencyKey.
 *
 *  Why here and not in the backend: POST /quote/select only holds a 60s lease
 *  per (offerSetId, offerId) (PartnerAPI.ts, audit fix A32), and every execute
 *  fetches a FRESH /quote with a new offerSetId. So a host that retries execute
 *  after a timeout opens a second intent, and an Idempotency-Key header would
 *  be ignored. The server process lives for the whole MCP session, so a local
 *  map is enough to make a retry return the first result.
 *
 *  Failures are evicted so the retry actually runs. A key reused with
 *  DIFFERENT arguments is rejected rather than silently returning a result for
 *  another trade. */
const EXECUTE_REPLAY_TTL_MS = 10 * 60_000;
const replay = new Map<string, { fingerprint: string; result: Promise<unknown>; expiresAt: number }>();

function dedupe(key: string, args: Record<string, unknown>, run: () => Promise<unknown>): Promise<unknown> {
  const now = Date.now();
  for (const [k, v] of replay) if (v.expiresAt <= now) replay.delete(k);

  const fingerprint = JSON.stringify(args);
  const existing = replay.get(key);
  if (existing) {
    if (existing.fingerprint !== fingerprint) {
      return Promise.reject(new EmpxToolError(
        'IDEMPOTENCY_KEY_REUSED',
        'execute: idempotencyKey was already used with different arguments. Use a new key for a new trade.',
      ));
    }
    return existing.result;
  }

  const result = run();
  replay.set(key, { fingerprint, result, expiresAt: now + EXECUTE_REPLAY_TTL_MS });
  result.catch(() => {
    if (replay.get(key)?.result === result) replay.delete(key);
  });
  return result;
}

/** Adds `executionPlan` (approvals + transactions in send order) and, when the
 *  route is plain EVM transactions, `walletSendCalls` (an EIP-5792 batch), so a
 *  wallet or harness does not have to know every Partner API response shape.
 *  The raw response fields are kept unchanged alongside. */
async function executeOnce(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const a = args as unknown as ExecuteArgs;
  const result = await callPartnerApi(config, a);
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const plan = buildExecutionPlan(a, result);
  return {
    ...result,
    executionPlan: plan,
    ...(plan.autonomousSupported ? { walletSendCalls: toWalletSendCalls(plan, a.wallet) } : {}),
  };
}

async function callPartnerApi(config: EmpxMcpConfig, a: ExecuteArgs): Promise<unknown> {
  // v2 mode: cross-chain moves through the V2 API (quoteTransfer / commitTransfer). The V1 cross-chain
  // path stays untouched for v1 mode, where apiMode is undefined.
  if (config.apiMode === 'v2' && a.from.chainId !== a.to.chainId) {
    throw new EmpxToolError(
      'V1_CROSS_CHAIN_UNAVAILABLE',
      'execute is same-chain only in v2 mode: cross-chain goes through the V2 API.',
      false,
      'Use quoteTransfer, then commitTransfer.',
    );
  }

  if (a.from.chainId === a.to.chainId) {
    return partnerApiPost(config, '/swap-single-chain', withAgentId({
      chainId: a.from.chainId,
      tokenIn: a.from.token,
      tokenOut: a.to.token,
      amountIn: a.from.amount,
      recipient: a.wallet,
      slippageBps: a.slippageBps,
      routing: a.routing,
      maxSplits: a.maxSplits,
      minSavingsBps: a.minSavingsBps,
    }, config));
  }

  if (typeof a.slippageBps === 'number') {
    throw new Error(
      'execute: slippageBps is not supported for cross-chain quotes. ' +
      'Partner API /quote does not consume it, so the value would be silently ignored. ' +
      'Omit slippageBps, or use same-chain execute.',
    );
  }

  const quoteResult = await partnerApiPost(config, '/quote', {
    tokenIn: a.from.token,
    tokenOut: a.to.token,
    amountIn: a.from.amount,
    srcChainId: a.from.chainId,
    dstChainId: a.to.chainId,
    userAddress: a.wallet,
    refundAddress: a.refundAddress,
    nativeDstAddress: a.nativeDstAddress ?? a.to.nativeAddress,
    urgency: a.urgency,
  }) as { offerSet?: { offerSetId?: string; bestOfferId?: string; offers?: Array<{ offerId?: string }> } };

  const offerSetId = quoteResult.offerSet?.offerSetId;
  const offerId = quoteResult.offerSet?.bestOfferId ?? quoteResult.offerSet?.offers?.[0]?.offerId;
  if (!offerSetId || !offerId) {
    throw new Error('execute: /quote returned no offers for this cross-chain pair');
  }

  return partnerApiPost(config, '/quote/select', withAgentId({
    offerSetId,
    offerId,
    userAddress: a.wallet,
  }, config));
}
