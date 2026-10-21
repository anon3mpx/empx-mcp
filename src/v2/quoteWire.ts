// src/v2/quoteWire.ts
//
// The wire form of a V2 quote request and response. Mirrors
// empx-core/server/packages/sdk/src/quoteWire.ts (read 2026-10-21): the request
// body is built here, and every offer is checked on arrival (plan hash, then the
// journey against the plan it names), so a journey that is not what its plan
// determines is never returned, shown or stored.
import { checkWirePlan, type WirePlan } from './plan.js';
import { verifyJourneyQuote, type WireJourneyQuote } from './journeyQuote.js';

export interface V2QuoteRequest {
  from: { asset: string; amount: string; decimals: number };
  toAsset: string;
  sender: string;
  recipient: string;
  /** Integer basis points 0..1000. Left out unless the caller set it: the server applies its own default and records origin "default". */
  slippageBps?: number;
  /** The worst trust tier accepted. Required, no default. */
  maxTier: 1 | 2 | 3;
  explicitRails?: readonly string[];
  allowedRails?: readonly string[];
  deniedRails?: readonly string[];
}

export interface V2RankedQuote { rank: number; journey: WireJourneyQuote; plan: WirePlan }

export interface V2QuoteResponse {
  plans: V2RankedQuote[];
  withheld?: V2RankedQuote[];
  restricted?: unknown[];
  alternatives?: unknown[];
  degraded?: boolean;
  diagnostics?: unknown;
  requestedAsset?: string;
  substitutes?: Array<{ asset: string; plans: V2RankedQuote[] }>;
}

interface WireOffer { rank: number; journey: unknown; execution: { plan: unknown } }
export interface WireQuoteResponse {
  plans: WireOffer[];
  withheld?: WireOffer[];
  substitutes?: Array<{ asset: string; plans: WireOffer[] }>;
  [k: string]: unknown;
}

export function policyBody(r: Pick<V2QuoteRequest, 'maxTier' | 'explicitRails' | 'allowedRails' | 'deniedRails'>) {
  return {
    maxTier: r.maxTier,
    ...(r.explicitRails?.length ? { explicitRails: [...r.explicitRails] } : {}),
    ...(r.allowedRails?.length ? { allowedRails: [...r.allowedRails] } : {}),
    ...(r.deniedRails?.length ? { deniedRails: [...r.deniedRails] } : {}),
  };
}

/** `slippageBps` is present only when the caller set it. This client never invents a tolerance. */
export function quoteRequestBody(r: V2QuoteRequest) {
  return {
    from: { asset: r.from.asset, amount: r.from.amount, decimals: r.from.decimals },
    toAsset: r.toAsset,
    sender: r.sender,
    recipient: r.recipient,
    ...(r.slippageBps !== undefined ? { slippageBps: r.slippageBps } : {}),
    policy: policyBody(r),
  };
}

export function parseOffer(o: WireOffer): V2RankedQuote {
  const plan = checkWirePlan(o.execution?.plan);
  verifyJourneyQuote(o.journey, [plan]);
  return { rank: o.rank, journey: o.journey, plan };
}

/** Throws (QUOTE_MISMATCH / INVALID_PLAN) on any offer whose plan or journey does not verify. */
export function parseQuoteResponse(raw: WireQuoteResponse): V2QuoteResponse {
  if (!raw || !Array.isArray(raw.plans)) throw new Error('quote response has no plans list');
  return {
    ...raw,
    plans: raw.plans.map(parseOffer),
    ...(raw.withheld ? { withheld: raw.withheld.map(parseOffer) } : {}),
    ...(raw.substitutes ? { substitutes: raw.substitutes.map((s) => ({ asset: s.asset, plans: s.plans.map(parseOffer) })) } : {}),
  } as V2QuoteResponse;
}
