// src/tools/v2Transfer.ts
//
// V2 single-order transfers: quote, commit, report, sign, track. v2 mode only.
// This server never signs or broadcasts here: commitTransfer returns the wallet
// steps for the user's own wallet (src/v2/executionPlan.ts).
//
//   quoteTransfer  POST /v2/quote     -> checked offers; each stored under a planId
//   commitTransfer POST /v2/intents   -> sends {plan, journey, sender} exactly as stored
//   reportStep     POST /v2/intents/{id}/steps
//   submitOrder    POST /v2/intents/{id}/orders
//   attachReference, transferStatus, capabilities
import { createHash } from 'node:crypto';
import type { EmpxMcpConfig } from '../config.js';
import { EmpxToolError } from '../errors.js';
import { buildV2ExecutionPlan } from '../v2/executionPlan.js';
import { planStore } from '../v2/planStore.js';
import { refuseAutonomousCrossChain } from '../v2/autonomous.js';
import { makeClient, presentOffers, quoteRequestFrom, termsOf, type TransferArgs } from './v2Common.js';

export { setV2ClientFactoryForTests, termsOf, maxTierOf } from './v2Common.js';

export async function handleQuoteTransfer(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const a = args as unknown as TransferArgs;
  const r = await makeClient(config).quote(quoteRequestFrom(config, a, 'quoteTransfer'));
  return presentOffers(config, r, {
    sender: a.sender,
    next: 'Show the user journey.minimumOutput and journey.slippage (origin and tolerance), then commitTransfer with the planId.',
  });
}

export async function handleCommitTransfer(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseAutonomousCrossChain(config, 'commitTransfer');
  const planId = String(args.planId);
  const stored = planStore.get(planId);
  if (!stored) {
    throw new EmpxToolError('UNKNOWN_PLAN', 'No such plan, or it has expired.', false, 'Call quoteTransfer again.');
  }
  if (stored.journeyId) {
    throw new EmpxToolError(
      'WRONG_TOOL', 'This offer came from journeyRestartQuote; it is accepted with journeyAcceptNewTerms, not committed.', false,
      'Call journeyAcceptNewTerms with the journeyId and this planId.',
    );
  }
  const { plan, journey, sender } = stored;
  const key = typeof args.idempotencyKey === 'string' ? args.idempotencyKey : `commit-${plan.hash.slice(0, 32)}`;
  // The stored plan and journey go out untouched: the server refuses any journey that is not exactly what the plan determines.
  const c = await makeClient(config).commit(plan, journey, sender, { idempotencyKey: key });
  return {
    intentId: c.intentId,
    kind: c.kind,
    replayed: c.replayed,
    idempotencyKey: key,
    terms: termsOf(journey),
    executionPlan: buildV2ExecutionPlan(plan, { intentId: c.intentId, kind: c.kind, planId }),
  };
}

export async function handleTransferStatus(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return makeClient(config).status(String(args.intentId));
}

export async function handleReportStep(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return makeClient(config).reportStep(String(args.intentId), String(args.stepId), String(args.txHash));
}

export async function handleSubmitOrder(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const intentId = String(args.intentId);
  const key = typeof args.idempotencyKey === 'string'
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
