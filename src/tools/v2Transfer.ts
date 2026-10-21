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
import { toAssetId } from '../caip.js';
import { createV2Client, type V2Client } from '../v2/client.js';
import { buildV2ExecutionPlan } from '../v2/executionPlan.js';
import { planStore } from '../v2/planStore.js';
import type { V2RankedQuote, V2QuoteRequest } from '../v2/quoteWire.js';
import type { WireJourneyQuote } from '../v2/journeyQuote.js';
import type { MaxTier } from '../config.js';

interface TransferArgs {
  from: { chainId?: number; token: string; amount: string; decimals: number };
  to: { chainId?: number; token: string };
  sender: string;
  recipient?: string;
  slippageBps?: number;
  allowedRails?: string[];
  deniedRails?: string[];
}

/** Test seam: handlers build the client per call from config. */
export type ClientFactory = (config: EmpxMcpConfig) => V2Client;
let makeClient: ClientFactory = (config) => createV2Client(config);
export function setV2ClientFactoryForTests(f: ClientFactory | undefined): void {
  makeClient = f ?? ((config) => createV2Client(config));
}

const MAX_OFFERS = 5;

export function maxTierOf(config: EmpxMcpConfig): MaxTier {
  if (config.maxTier === undefined) {
    throw new EmpxToolError('V2_NOT_CONFIGURED', 'EMPX_MAX_TIER is not set. It is required in v2 mode.');
  }
  return config.maxTier;
}

/** The money terms the user must see before anything is committed. Always the same four facts. */
export function termsOf(j: WireJourneyQuote) {
  return {
    input: j.input,
    expectedOutput: j.expectedOutput,
    minimumOutput: j.minimumOutput,
    outputGuarantee: j.outputGuarantee,
    fallback: j.fallback,
    slippage: j.slippage,
    allInFeeBps: j.fees.allIn.bps,
    expiresAt: j.expiresAt,
  };
}

function slippageNote(j: WireJourneyQuote): string | undefined {
  if (j.slippage?.origin === 'default') {
    return `No slippage was set, so the server applied its default of ${j.slippage.toleranceBps} bps. ` +
      'Show this to the user, or quote again with an explicit slippageBps.';
  }
  return undefined;
}

function floorNote(j: WireJourneyQuote): string | undefined {
  return j.minimumOutput === null
    ? 'This route only estimates the output: there is NO enforced minimum' +
      (j.fallback ? ` (if the last step fails the recipient gets at least ${j.fallback.minAmount} of ${j.fallback.asset}).` : '.')
    : undefined;
}

export async function handleQuoteTransfer(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const a = args as unknown as TransferArgs;
  const maxTier = maxTierOf(config);
  const fromAsset = toAssetId(a.from.token, a.from.chainId);
  const toAsset = toAssetId(a.to.token, a.to.chainId);
  const req: V2QuoteRequest = {
    from: { asset: fromAsset, amount: a.from.amount, decimals: a.from.decimals },
    toAsset,
    sender: a.sender,
    recipient: a.recipient ?? a.sender,
    // Passed through only when the caller set it; never injected.
    ...(a.slippageBps !== undefined ? { slippageBps: a.slippageBps } : {}),
    maxTier,
    ...(config.v2ExplicitRails ? { explicitRails: config.v2ExplicitRails } : {}),
    ...(a.allowedRails ? { allowedRails: a.allowedRails } : {}),
    ...(a.deniedRails ? { deniedRails: a.deniedRails } : {}),
  };
  const r = await makeClient(config).quote(req);

  const within = r.plans.filter((o) => o.plan.guarantee.tier <= maxTier).slice(0, MAX_OFFERS);
  if (within.length === 0) {
    const subs = r.substitutes?.length
      ? ` ${r.substitutes.length} substitute asset(s) are offered (${r.substitutes.map((s) => s.asset).join(', ')}); ` +
        'none is committed for you: ask the user, then quote that asset explicitly.'
      : '';
    throw new EmpxToolError(
      r.plans.length > 0 ? 'TIER_ABOVE_MAX' : 'NO_ROUTE',
      (r.plans.length > 0
        ? `Every route found is above EMPX_MAX_TIER=${maxTier}.`
        : 'No route was found for this transfer.') + subs,
      false,
      r.plans.length > 0 ? 'Only the operator can raise EMPX_MAX_TIER.' : 'Try another pair, amount or chain; meshCoverage shows which pairs have a route.',
    );
  }

  const offers = within.map((o) => ({ offer: o, planId: planStore.put(o.plan, o.journey, a.sender) }));
  const [best, ...rest] = offers as [typeof offers[number], ...typeof offers];
  const j = best.offer.journey;
  const notes = [slippageNote(j), floorNote(j)].filter((n): n is string => n !== undefined);
  return {
    planId: best.planId,
    journey: j,
    terms: termsOf(j),
    rail: best.offer.plan.compiled.rail,
    tier: best.offer.plan.guarantee.tier,
    custodial: best.offer.plan.guarantee.assumptions.some((s) => s.startsWith('company-custody:')),
    steps: best.offer.plan.steps.filter((s) => s.walletMode !== 'server').map((s) => ({ id: s.id, type: s.type })),
    whyThisOne: j.ranking?.reasons ?? [],
    alternatives: rest.map(({ offer, planId }) => alternativeOf(offer, planId)),
    ...(notes.length ? { notes } : {}),
    ...(r.withheld?.length ? { withheld: r.withheld.length } : {}),
    ...(r.restricted?.length ? { restricted: r.restricted } : {}),
    ...(r.substitutes?.length ? { substitutes: r.substitutes.map((s) => ({ asset: s.asset, offers: s.plans.length })) } : {}),
    degraded: r.degraded === true,
    next: 'Show the user journey.minimumOutput and journey.slippage (origin and tolerance), then commitTransfer with the planId.',
  };
}

function alternativeOf(o: V2RankedQuote, planId: string) {
  const t = termsOf(o.journey);
  return {
    planId, rail: o.plan.compiled.rail, tier: o.plan.guarantee.tier, rank: o.rank,
    outputGuarantee: t.outputGuarantee, expectedOutput: t.expectedOutput, minimumOutput: t.minimumOutput, slippage: t.slippage,
  };
}

export async function handleCommitTransfer(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const planId = String(args.planId);
  const stored = planStore.get(planId);
  if (!stored) {
    throw new EmpxToolError('UNKNOWN_PLAN', 'No such plan, or it has expired.', false, 'Call quoteTransfer again.');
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
