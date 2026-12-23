// src/tools/v2/v2Transfer.ts
//
// V2 single-order transfers: quote, commit, report, sign, track. v2 mode only.
// This server never signs here: commitTransfer returns steps for the user's wallet.
// Solana RPC submission forwards wallet-signed bytes to the API for broadcast.
//
//   quoteTransfer  POST /v2/quote     -> checked offers; each stored under a planId
//   commitTransfer POST /v2/intents   -> sends {plan, journey, sender} exactly as stored
//   reportStep     POST /v2/intents/{id}/steps
//   submitOrder    POST /v2/intents/{id}/orders
//   attachReference, transferStatus, capabilities
import { createHash } from 'node:crypto';
import type { EmpxMcpConfig } from '../../config/config.js';
import { EmpxToolError } from '../../runtime/errors.js';
import { buildV2ExecutionPlan } from '../../v2/domain/executionPlan.js';
import { planAfterCommit } from '../../v2/domain/plan.js';
import { V2ApiError } from '../../v2/domain/apiError.js';
import { activePlanStore } from '../../v2/domain/planStore.js';
import { refuseAutonomousCrossChain, refuseAutonomousSolana } from '../../autonomous/autonomous.js';
import {
  SAME_CHAIN_RECIPIENT_HINT,
  isEvmSameChainSwap,
  makeClient,
  notesOf,
  presentOffers,
  quoteRequestFrom,
  termsOf,
  type TransferArgs,
} from './v2Common.js';
import { humanAcceptanceFor } from '../../v2/domain/economicConsent.js';
import { claimCall } from '../../v2/domain/claim.js';

export { setV2ClientFactoryForTests, termsOf, maxTierOf } from './v2Common.js';

export async function handleQuoteTransfer(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const a = args as unknown as TransferArgs;
  const r = await makeClient(config).quote(quoteRequestFrom(config, a, 'quoteTransfer'));
  try {
    return presentOffers(config, r, {
      sender: a.sender,
      next: 'Show the user journey.minimumOutput and journey.slippage (origin and tolerance), then commitTransfer with the planId.',
    });
  } catch (e) {
    if (
      e instanceof EmpxToolError &&
      e.code === 'NO_ROUTE' &&
      isEvmSameChainSwap(a) &&
      a.recipient &&
      a.recipient.toLowerCase() !== a.sender.toLowerCase()
    ) {
      throw new EmpxToolError(e.code, e.message, e.retryable, SAME_CHAIN_RECIPIENT_HINT);
    }
    throw e;
  }
}

/** Terms only: no sender or recipient is sent, so V2 returns no plan and nothing can be committed. */
export async function handlePriceTransfer(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const a = args as unknown as Omit<TransferArgs, 'sender' | 'recipient'>;
  const { sender: _s, recipient: _r, ...req } = quoteRequestFrom(config, { ...a, sender: '' }, 'priceTransfer');
  const offers = await makeClient(config).price(req);
  if (offers.length === 0)
    throw new EmpxToolError(
      'NO_ROUTE',
      'No route was found for this transfer.',
      false,
      'Try another pair, amount or chain; meshCoverage shows which pairs have a route.',
    );
  const [best, ...rest] = [...offers].sort((x, y) => x.rank - y.rank);
  const view = (o: (typeof offers)[number]) => ({
    rank: o.rank,
    rails: o.journey.hops.map((h) => h.rail),
    tier: o.journey.tier,
    terms: termsOf(o.journey),
    economic: o.journey.assessment,
  });
  return {
    priceOnly: true,
    ...view(best!),
    notes: notesOf(best!.journey),
    alternatives: rest.map(view),
    next: 'This is a price only: nothing can be committed. To trade, call quoteTransfer with the sender (and recipient).',
  };
}

export async function handleCommitTransfer(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseAutonomousCrossChain(config, 'commitTransfer');
  const planId = String(args.planId);
  const stored = activePlanStore().get(planId);
  if (!stored) {
    throw new EmpxToolError('UNKNOWN_PLAN', 'No such plan, or it has expired.', false, 'Call quoteTransfer again.');
  }
  if (stored.journeyId) {
    throw new EmpxToolError(
      'WRONG_TOOL',
      'This offer came from journeyRestartQuote; it is accepted with journeyAcceptNewTerms, not committed.',
      false,
      'Call journeyAcceptNewTerms with the journeyId and this planId.',
    );
  }
  const { plan, journey, sender } = stored;
  const humanAcceptance = humanAcceptanceFor(config, journey, args.acceptEconomicStatus, 'commitTransfer', {
    restrictedCaller: stored.restrictedCaller,
  });
  const key =
    typeof args.idempotencyKey === 'string'
      ? args.idempotencyKey
      : `commit-${createHash('sha256')
          .update(plan.hash + (humanAcceptance?.status ?? ''))
          .digest('hex')
          .slice(0, 32)}`;
  // The stored plan and journey go out untouched: the server refuses any journey that is not exactly what the plan determines.
  const c = await makeClient(config).commit(plan, journey, sender, { idempotencyKey: key, humanAcceptance });
  const toExecute = planAfterCommit(plan, c.plan, c.intentId);
  return {
    intentId: c.intentId,
    kind: c.kind,
    replayed: c.replayed,
    idempotencyKey: key,
    terms: termsOf(journey),
    executionPlan: buildV2ExecutionPlan(toExecute, { intentId: c.intentId, kind: c.kind, planId }),
  };
}

export async function handleTransferStatus(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const wait = args.wait === true;
  const status = await makeClient(config).status(String(args.intentId), wait ? { wait: true } : undefined);
  return {
    ...status,
    ...(status.claim ? { claimTx: claimCall(status.claim) } : {}),
    ...(status.recovery
      ? {
          notes: [
            `Stuck since ${status.recovery.stuckSinceSec}; holder: ${status.recovery.holder}. ${status.recovery.guidance}`,
          ],
        }
      : {}),
  };
}

export async function handleReportStep(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return makeClient(config).reportStep(String(args.intentId), String(args.stepId), String(args.txHash));
}

export async function handleSubmitOrder(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const intentId = String(args.intentId);
  const key =
    typeof args.idempotencyKey === 'string'
      ? args.idempotencyKey
      : `order-${createHash('sha256').update(intentId).digest('hex').slice(0, 32)}`;
  return makeClient(config).submitOrder(intentId, String(args.signature), { idempotencyKey: key });
}

export async function handleAttachReference(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return makeClient(config).attachReference(String(args.intentId), String(args.reference));
}

export async function handleCapabilities(config: EmpxMcpConfig, _args: Record<string, unknown>) {
  return makeClient(config).capabilities();
}

export const SOLANA_SIGNED_TX_MAX = 1644;
export async function handleSubmitSolanaTransaction(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseAutonomousSolana(config, 'submitSolanaTransaction');
  const tx = args.signedTransaction;
  if (
    typeof tx !== 'string' ||
    tx.length === 0 ||
    tx.length > SOLANA_SIGNED_TX_MAX ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(tx)
  ) {
    throw new EmpxToolError('INVALID_SIGNED_TRANSACTION', 'signedTransaction must be base64, at most 1644 characters.');
  }
  try {
    return await makeClient(config).submitSolana(String(args.intentId), tx);
  } catch (error) {
    if (error instanceof V2ApiError && error.status === 501) {
      throw new V2ApiError(
        501,
        'ENDPOINT_NOT_AVAILABLE',
        'Solana submission is unavailable on this deployment; requote using another rail.',
        false,
        error.details,
        undefined,
        error.requestId,
      );
    }
    throw error;
  }
}
