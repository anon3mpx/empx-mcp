// src/v2/quoteWire.ts
//
// The wire form of a V2 quote request and response. Mirrors
// empx-core/server/packages/sdk/src/quoteWire.ts (read 2026-10-21): the request
// body is built here, and every offer is checked on arrival (plan hash, then the
// journey against the plan it names), so a journey that is not what its plan
// determines is never returned, shown or stored.
import { checkWirePlan } from './plan.js';
import type { WireAmount, WirePlan } from './plan.js';
import { journeyTermsHash, verifyJourneyQuote, type WireJourneyQuote } from './journeyQuote.js';
import { EmpxToolError } from '../../runtime/errors.js';

export interface V2QuoteRequest {
  from: { asset: string; amount: string; decimals: number };
  toAsset: string;
  /** Both omitted: a price-only quote (V2 returns no execution payloads; nothing can be committed). */
  sender?: string;
  recipient?: string;
  /** Integer basis points 0..1000. Left out unless the caller set it: the server applies its own default and records origin "default". */
  slippageBps?: number;
  /** The worst trust tier accepted. Required, no default. */
  maxTier: 1 | 2 | 3;
  explicitRails?: readonly string[];
  allowedRails?: readonly string[];
  deniedRails?: readonly string[];
  /** Per destination CAIP-2 chain, CAIP-19 substitute assets accepted when nothing reaches the requested asset. */
  settlementAssets?: Record<string, readonly string[]>;
  /** How V2 ranks plans; left out unless the caller set it (the server default is best-output). */
  objective?: 'best-output' | 'fastest';
  /** /v2/journeys/quote only: offer a destination swap to the user's own connected EVM wallet. */
  connectedEvmAddress?: string;
  recipientIsOwnWallet?: boolean;
}

export type WireAssessment = NonNullable<WireJourneyQuote['assessment']>;
export interface WireBelowMinimum {
  rail: string;
  cap: 'relayer' | 'swap' | 'total';
  feeBps: number;
  capBps: number;
  fee: WireAmount;
  minimumInput: WireAmount;
}
export interface WireBindFailure {
  rail: string;
  variant?: string;
  code: string;
  message?: string;
  findings?: string[];
}
export interface V2RankedQuote {
  rank: number;
  journey: WireJourneyQuote;
  plan: WirePlan;
  assessment?: WireAssessment;
}
export interface V2WithheldOffer {
  rank: number;
  journey: WireJourneyQuote;
  plan: WirePlan | null;
  executableByApiKey: boolean;
  label?: string;
}
export interface V2QuoteResponse {
  plans: V2RankedQuote[];
  withheld?: V2WithheldOffer[];
  belowMinimum: WireBelowMinimum[];
  gasTopUp?: { reason: string; offer: V2RankedQuote };
  restricted?: unknown[];
  alternatives?: unknown[];
  degraded?: boolean;
  diagnostics?: { notes?: string[]; elapsedMs?: number; bindFailures?: WireBindFailure[] };
  requestedAsset?: string;
  substitutes?: Array<{ asset: string; plans: V2RankedQuote[] }>;
}

interface WireOffer {
  rank: number;
  journey: unknown;
  execution: { plan: unknown };
}
export interface WireQuoteResponse {
  plans: WireOffer[];
  withheld?: Array<
    Omit<WireOffer, 'execution'> & { execution?: WireOffer['execution']; executableByApiKey: boolean; label?: string }
  >;
  belowMinimum?: WireBelowMinimum[];
  gasTopUp?: { reason: string; plan: WireOffer };
  substitutes?: Array<{ asset: string; plans: WireOffer[] }>;
  [k: string]: unknown;
}

export function policyBody(
  r: Pick<V2QuoteRequest, 'maxTier' | 'explicitRails' | 'allowedRails' | 'deniedRails' | 'settlementAssets'>,
) {
  return {
    maxTier: r.maxTier,
    ...(r.explicitRails?.length ? { explicitRails: [...r.explicitRails] } : {}),
    ...(r.allowedRails?.length ? { allowedRails: [...r.allowedRails] } : {}),
    ...(r.deniedRails?.length ? { deniedRails: [...r.deniedRails] } : {}),
    ...(r.settlementAssets && Object.keys(r.settlementAssets).length > 0
      ? {
          settlementAssets: Object.fromEntries(
            Object.entries(r.settlementAssets).map(([chain, assets]) => [chain, [...assets]]),
          ),
        }
      : {}),
  };
}

/** `slippageBps` is present only when the caller set it. This client never invents a tolerance. */
export function quoteRequestBody(r: V2QuoteRequest) {
  return {
    from: { asset: r.from.asset, amount: r.from.amount, decimals: r.from.decimals },
    toAsset: r.toAsset,
    ...(r.sender !== undefined && r.recipient !== undefined ? { sender: r.sender, recipient: r.recipient } : {}),
    ...(r.slippageBps !== undefined ? { slippageBps: r.slippageBps } : {}),
    ...(r.objective ? { objective: r.objective } : {}),
    ...(r.connectedEvmAddress ? { connectedEvmAddress: r.connectedEvmAddress } : {}),
    ...(r.recipientIsOwnWallet !== undefined ? { recipientIsOwnWallet: r.recipientIsOwnWallet } : {}),
    policy: policyBody(r),
  };
}

export function parseOffer(o: WireOffer): V2RankedQuote {
  const plan = checkWirePlan(o.execution?.plan);
  verifyJourneyQuote(o.journey, [plan]);
  return { rank: o.rank, journey: o.journey, plan };
}

function parseWithheld(o: NonNullable<WireQuoteResponse['withheld']>[number]): V2WithheldOffer {
  const plan = o.execution === undefined ? null : checkWirePlan(o.execution.plan);
  if (plan) verifyJourneyQuote(o.journey, [plan]);
  return {
    rank: o.rank,
    journey: o.journey as WireJourneyQuote,
    plan,
    executableByApiKey: o.executableByApiKey,
    ...(o.label !== undefined ? { label: o.label } : {}),
  };
}

/** A price-only offer: the journey terms with no plan behind them. Only the journey's own hash can be checked. */
export interface V2PriceOffer {
  rank: number;
  journey: WireJourneyQuote;
}
/** A price-only quote response (`priceOnly: true`). Throws when the API sent an execution payload or a journey whose
 *  hash does not match its terms. */
export function parsePriceOnly(raw: WireQuoteResponse): V2PriceOffer[] {
  if (!raw || raw.priceOnly !== true || !Array.isArray(raw.plans))
    throw new EmpxToolError('QUOTE_MISMATCH', 'the API did not answer with a price-only quote');
  return raw.plans.map((o) => {
    if ((o as { execution?: unknown }).execution !== undefined)
      throw new EmpxToolError('QUOTE_MISMATCH', 'a price-only quote carried an execution payload');
    const j = o.journey as WireJourneyQuote;
    if (!j || typeof j !== 'object' || j.hash !== journeyTermsHash(j))
      throw new EmpxToolError('QUOTE_MISMATCH', 'the journey quote hash does not match its content (tampered)');
    return { rank: o.rank, journey: j };
  });
}

/** Throws (QUOTE_MISMATCH / INVALID_PLAN) on any offer whose plan or journey does not verify. */
export function parseQuoteResponse(raw: WireQuoteResponse): V2QuoteResponse {
  if (!raw || !Array.isArray(raw.plans)) throw new Error('quote response has no plans list');
  return {
    ...raw,
    plans: raw.plans.map(parseOffer),
    belowMinimum: raw.belowMinimum ?? [],
    ...(raw.withheld ? { withheld: raw.withheld.map(parseWithheld) } : {}),
    ...(raw.gasTopUp ? { gasTopUp: { reason: raw.gasTopUp.reason, offer: parseOffer(raw.gasTopUp.plan) } } : {}),
    ...(raw.substitutes
      ? { substitutes: raw.substitutes.map((s) => ({ asset: s.asset, plans: s.plans.map(parseOffer) })) }
      : {}),
  } as V2QuoteResponse;
}
