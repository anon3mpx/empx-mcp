// src/tools/v2Common.ts
//
// Pieces shared by the V2 tools: the client factory (a test seam), the operator's
// trust ceiling, the user-facing terms of a journey, and how a checked quote
// response is turned into stored plans and a result. v2 mode only.
import { randomUUID } from 'node:crypto';
import { formatUnits } from 'ethers';
import type { EmpxMcpConfig, MaxTier } from '../../config/config.js';
import { EmpxToolError } from '../../runtime/errors.js';
import { toAssetId } from '../../runtime/caip.js';
import { createV2Client, type V2Client } from '../../v2/clients/client.js';
import { planStore } from '../../v2/domain/planStore.js';
import type { V2QuoteRequest, V2QuoteResponse, V2RankedQuote } from '../../v2/domain/quoteWire.js';
import type { WireJourneyQuote } from '../../v2/domain/journeyQuote.js';
import { requireExplicitSlippage } from '../../autonomous/autonomous.js';

export interface TransferArgs {
  from: { chainId?: number; token: string; amount: string; decimals: number };
  to: { chainId?: number; token: string };
  /** Omitted only by priceTransfer. */
  sender: string;
  recipient?: string;
  slippageBps?: number;
  allowedRails?: string[];
  deniedRails?: string[];
  objective?: 'best-output' | 'fastest';
}

export type ClientFactory = (config: EmpxMcpConfig) => V2Client;
let makeClientImpl: ClientFactory = (config) => createV2Client(config);
export const makeClient: ClientFactory = (config) => makeClientImpl(config);
export function setV2ClientFactoryForTests(f: ClientFactory | undefined): void {
  makeClientImpl = f ?? ((config) => createV2Client(config));
}

export const MAX_OFFERS = 5;
/** The same-chain EVM rail the public /v2/quote serves. V2 removes `empseal` from a caller's allowedRails
 *  (only its own basket legs and journey stages may use it), and enumerates a same-chain EVM swap only when every
 *  allowed rail is an internal swap rail (empx-core quoteRoute.ts, QuoteEnumeration.ts). By default V2 runs
 *  direct-dex only on chains without an EMPX aggregator (Ethereum, Unichain). */
export const SAME_CHAIN_RAIL = 'direct-dex';
/** Where an EVM same-chain swap goes when /v2/quote has none: V2 routes it through empseal itself. */
export const SAME_CHAIN_BASKET_HINT =
  'On a chain with an EMPX aggregator, swap with planBasket: one leg, recipient the sender, ERC-20 input. ' +
  'V2 routes that leg through its empseal aggregator.';

const isEvmSameChain = (fromAsset: string, toAsset: string) =>
  fromAsset.startsWith('eip155:') && fromAsset.split('/')[0] === toAsset.split('/')[0];
export const isEvmSameChainSwap = (a: TransferArgs) =>
  isEvmSameChain(toAssetId(a.from.token, a.from.chainId), toAssetId(a.to.token, a.to.chainId));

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
        (j.fallback
          ? ` (if the last step fails the recipient gets at least ${j.fallback.minAmount} of ${j.fallback.asset}).`
          : '.'),
    );
  } else if (j.fallback) {
    notes.push(
      `If the last step cannot complete, the recipient receives at least ${j.fallback.minAmount} of ` +
        `${j.fallback.asset} instead of ${j.minimumOutput.asset}. Tell the user before they commit.`,
    );
  }
  if (j.minimumBasis === 'second_order_on_expected_receipt') {
    notes.push(
      "The minimum covers the second order only, sized on the first order's expected delivery; it is fixed again from the actual receipt before the second signature.",
    );
  }
  return notes;
}

/** Builds the V2 quote request from tool arguments. slippageBps is passed through only when the caller set it. */
export function quoteRequestFrom(config: EmpxMcpConfig, a: TransferArgs, tool: string): V2QuoteRequest {
  requireExplicitSlippage(config, a.slippageBps, tool);
  const fromAsset = toAssetId(a.from.token, a.from.chainId);
  const toAsset = toAssetId(a.to.token, a.to.chainId);
  let allowedRails = a.allowedRails;
  if (isEvmSameChain(fromAsset, toAsset)) {
    if (allowedRails && !(allowedRails.length === 1 && allowedRails[0] === SAME_CHAIN_RAIL)) {
      throw new EmpxToolError(
        'INVALID_ARGUMENTS',
        `${tool}: a same-chain EVM swap on /v2/quote can only use the ${SAME_CHAIN_RAIL} rail. ${SAME_CHAIN_BASKET_HINT}`,
      );
    }
    allowedRails = [SAME_CHAIN_RAIL];
  }
  return {
    from: { asset: fromAsset, amount: a.from.amount, decimals: a.from.decimals },
    toAsset,
    sender: a.sender,
    recipient: a.recipient ?? a.sender,
    ...(a.slippageBps !== undefined ? { slippageBps: a.slippageBps } : {}),
    maxTier: maxTierOf(config),
    ...(config.v2ExplicitRails ? { explicitRails: config.v2ExplicitRails } : {}),
    ...(allowedRails ? { allowedRails } : {}),
    ...(a.deniedRails ? { deniedRails: a.deniedRails } : {}),
    ...(a.objective ? { objective: a.objective } : {}),
  };
}

function alternativeOf(o: V2RankedQuote, planId: string) {
  const t = termsOf(o.journey);
  return {
    planId,
    rail: o.plan.compiled.rail,
    tier: o.plan.guarantee.tier,
    rank: o.rank,
    outputGuarantee: t.outputGuarantee,
    expectedOutput: t.expectedOutput,
    minimumOutput: t.minimumOutput,
    slippage: t.slippage,
    economic: o.journey.assessment,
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
  const quoteBatch = randomUUID();
  // The API adds `restricted` (possibly empty) only for a key without crosschain:wallet.
  const restrictedCaller = r.restricted !== undefined;
  const withheld = (r.withheld ?? [])
    .filter((x) => (x.plan?.guarantee.tier ?? x.journey.tier) <= maxTier)
    .map((x) => ({
      planId: x.plan
        ? planStore.put(x.plan, x.journey, o.sender, o.journeyId, {
            role: 'primary',
            quoteBatch,
            withheld: true,
            restrictedCaller,
          })
        : null,
      rail: x.plan?.compiled.rail ?? null,
      label: x.label,
      status: x.journey.assessment?.status ?? 'unknown',
      executableByApiKey: x.executableByApiKey,
      minimumOutput: x.journey.minimumOutput?.amount ?? null,
    }));
  if (within.length === 0) {
    if (withheld.some((x) => x.planId)) {
      throw new EmpxToolError(
        'ECONOMIC_REVIEW_REQUIRED',
        `${withheld.length} withheld offer(s) need review: ${JSON.stringify(withheld)}.`,
        false,
        'In wallet mode, show the economic label and reason, then call commitTransfer with the planId and acceptEconomicStatus.',
      );
    }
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
      r.plans.length > 0
        ? 'Only the operator can raise EMPX_MAX_TIER.'
        : 'Try another pair, amount or chain; meshCoverage shows which pairs have a route.',
    );
  }
  const offers = within.map((x) => ({
    offer: x,
    planId: planStore.put(x.plan, x.journey, o.sender, o.journeyId, { role: 'primary', quoteBatch, restrictedCaller }),
  }));
  const [best, ...rest] = offers as [(typeof offers)[number], ...typeof offers];
  const j = best.offer.journey;
  const notes = notesOf(j);
  notes.push(...(r.diagnostics?.notes ?? []));
  const belowMinimum = (r.belowMinimum ?? []).map(({ fee: _fee, ...b }) => b);
  for (const b of belowMinimum)
    notes.push(
      `${b.rail} needs at least ${formatUnits(b.minimumInput.amount, b.minimumInput.decimals)} of the input asset (${b.cap} cap)`,
    );
  const gas = r.gasTopUp && r.gasTopUp.offer.plan.guarantee.tier <= maxTier ? r.gasTopUp : undefined;
  const gasTopUp = gas
    ? {
        planId: planStore.put(gas.offer.plan, gas.offer.journey, o.sender, o.journeyId, {
          role: 'gasTopUp',
          quoteBatch,
          restrictedCaller,
        }),
        reason: gas.reason,
        terms: termsOf(gas.offer.journey),
      }
    : undefined;
  return {
    planId: best.planId,
    journey: j,
    terms: termsOf(j),
    economic: j.assessment,
    rail: best.offer.plan.compiled.rail,
    tier: best.offer.plan.guarantee.tier,
    custodial: best.offer.plan.guarantee.assumptions.some((s) => s.startsWith('company-custody:')),
    steps: best.offer.plan.steps.filter((s) => s.walletMode !== 'server').map((s) => ({ id: s.id, type: s.type })),
    whyThisOne: j.ranking?.reasons ?? [],
    alternatives: rest.map(({ offer, planId }) => alternativeOf(offer, planId)),
    ...(notes.length ? { notes } : {}),
    withheld,
    belowMinimum,
    ...(gasTopUp ? { gasTopUp } : {}),
    ...(r.diagnostics?.bindFailures ? { bindFailures: r.diagnostics.bindFailures } : {}),
    ...(r.restricted?.length ? { restricted: r.restricted } : {}),
    ...(r.substitutes?.length
      ? { substitutes: r.substitutes.map((s) => ({ asset: s.asset, offers: s.plans.length })) }
      : {}),
    degraded: r.degraded === true,
    next: o.next,
  };
}
