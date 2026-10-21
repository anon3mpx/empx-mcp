// src/tools/v2Common.ts
//
// Pieces shared by the V2 tools: the client factory (a test seam), the operator's
// trust ceiling, the user-facing terms of a journey, and how a checked quote
// response is turned into stored plans and a result. v2 mode only.
import type { EmpxMcpConfig, MaxTier } from '../config.js';
import { EmpxToolError } from '../errors.js';
import { toAssetId } from '../caip.js';
import { createV2Client, type V2Client } from '../v2/client.js';
import { planStore } from '../v2/planStore.js';
import type { V2QuoteRequest, V2QuoteResponse, V2RankedQuote } from '../v2/quoteWire.js';
import type { WireJourneyQuote } from '../v2/journeyQuote.js';
import { requireExplicitSlippage } from '../v2/autonomous.js';

export interface TransferArgs {
  from: { chainId?: number; token: string; amount: string; decimals: number };
  to: { chainId?: number; token: string };
  sender: string;
  recipient?: string;
  slippageBps?: number;
  allowedRails?: string[];
  deniedRails?: string[];
}

export type ClientFactory = (config: EmpxMcpConfig) => V2Client;
let makeClientImpl: ClientFactory = (config) => createV2Client(config);
export const makeClient: ClientFactory = (config) => makeClientImpl(config);
export function setV2ClientFactoryForTests(f: ClientFactory | undefined): void {
  makeClientImpl = f ?? ((config) => createV2Client(config));
}

export const MAX_OFFERS = 5;

export function maxTierOf(config: EmpxMcpConfig): MaxTier {
  if (config.maxTier === undefined) {
    throw new EmpxToolError('V2_NOT_CONFIGURED', 'EMPX_MAX_TIER is not set. It is required in v2 mode.');
  }
  return config.maxTier;
}

/** The money terms the user must see before anything is committed. Always the same facts. */
export function termsOf(j: WireJourneyQuote) {
  return {
    mode: j.mode,
    input: j.input,
    expectedOutput: j.expectedOutput,
    minimumOutput: j.minimumOutput,
    outputGuarantee: j.outputGuarantee,
    minimumBasis: j.minimumBasis,
    fallback: j.fallback,
    slippage: j.slippage,
    allInFeeBps: j.fees.allIn.bps,
    expiresAt: j.expiresAt,
  };
}

export function notesOf(j: WireJourneyQuote): string[] {
  const notes: string[] = [];
  if (j.slippage?.origin === 'default') {
    notes.push(
      `No slippage was set, so the server applied its default of ${j.slippage.toleranceBps} bps. ` +
      'Show this to the user, or quote again with an explicit slippageBps.',
    );
  }
  if (j.minimumOutput === null) {
    notes.push(
      'This route only estimates the output: there is NO enforced minimum' +
      (j.fallback ? ` (if the last step fails the recipient gets at least ${j.fallback.minAmount} of ${j.fallback.asset}).` : '.'),
    );
  }
  if (j.minimumBasis === 'second_order_on_expected_receipt') {
    notes.push('The minimum covers the second order only, sized on the first order\'s expected delivery; it is fixed again from the actual receipt before the second signature.');
  }
  return notes;
}

/** Builds the V2 quote request from tool arguments. slippageBps is passed through only when the caller set it. */
export function quoteRequestFrom(config: EmpxMcpConfig, a: TransferArgs, tool: string): V2QuoteRequest {
  requireExplicitSlippage(config, a.slippageBps, tool);
  return {
    from: { asset: toAssetId(a.from.token, a.from.chainId), amount: a.from.amount, decimals: a.from.decimals },
    toAsset: toAssetId(a.to.token, a.to.chainId),
    sender: a.sender,
    recipient: a.recipient ?? a.sender,
    ...(a.slippageBps !== undefined ? { slippageBps: a.slippageBps } : {}),
    maxTier: maxTierOf(config),
    ...(config.v2ExplicitRails ? { explicitRails: config.v2ExplicitRails } : {}),
    ...(a.allowedRails ? { allowedRails: a.allowedRails } : {}),
    ...(a.deniedRails ? { deniedRails: a.deniedRails } : {}),
  };
}

function alternativeOf(o: V2RankedQuote, planId: string) {
  const t = termsOf(o.journey);
  return {
    planId, rail: o.plan.compiled.rail, tier: o.plan.guarantee.tier, rank: o.rank,
    outputGuarantee: t.outputGuarantee, expectedOutput: t.expectedOutput, minimumOutput: t.minimumOutput, slippage: t.slippage,
  };
}

/** Stores each acceptable offer under a planId and returns the best one plus alternatives. Throws a typed error when none is usable. */
export function presentOffers(
  config: EmpxMcpConfig,
  r: V2QuoteResponse,
  o: { sender: string; journeyId?: string; next: string },
) {
  const maxTier = maxTierOf(config);
  const within = r.plans.filter((p) => p.plan.guarantee.tier <= maxTier).slice(0, MAX_OFFERS);
  if (within.length === 0) {
    const subs = r.substitutes?.length
      ? ` ${r.substitutes.length} substitute asset(s) are offered (${r.substitutes.map((s) => s.asset).join(', ')}); ` +
        'none is committed for you: ask the user, then quote that asset explicitly.'
      : '';
    throw new EmpxToolError(
      r.plans.length > 0 ? 'TIER_ABOVE_MAX' : 'NO_ROUTE',
      (r.plans.length > 0 ? `Every route found is above EMPX_MAX_TIER=${maxTier}.` : 'No route was found for this transfer.') + subs,
      false,
      r.plans.length > 0 ? 'Only the operator can raise EMPX_MAX_TIER.' : 'Try another pair, amount or chain; meshCoverage shows which pairs have a route.',
    );
  }
  const offers = within.map((x) => ({ offer: x, planId: planStore.put(x.plan, x.journey, o.sender, o.journeyId) }));
  const [best, ...rest] = offers as [(typeof offers)[number], ...typeof offers];
  const j = best.offer.journey;
  const notes = notesOf(j);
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
    next: o.next,
  };
}
