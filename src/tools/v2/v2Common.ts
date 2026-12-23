// src/tools/v2/v2Common.ts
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
import { activePlanStore } from '../../v2/domain/planStore.js';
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
  settlementAssets?: Record<string, string[]>;
  objective?: 'best-output' | 'fastest';
}

export type ClientFactory = (config: EmpxMcpConfig) => V2Client;
let makeClientImpl: ClientFactory = (config) => createV2Client(config);
export const makeClient: ClientFactory = (config) => makeClientImpl(config);
export function setV2ClientFactoryForTests(f: ClientFactory | undefined): void {
  makeClientImpl = f ?? ((config) => createV2Client(config));
}

export const MAX_OFFERS = 5;
export const SAME_CHAIN_RECIPIENT_HINT =
  'A same-chain EVM swap pays the signing wallet: omit recipient or set it equal to sender.';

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

/** Formats a raw base-unit integer string as a clean human-readable decimal string (e.g. "100000000" / 6 -> "100"). */
export function formatDecimalAmount(amount: string, decimals: number): string {
  const formatted = formatUnits(amount, decimals);
  return formatted.includes('.') ? formatted.replace(/\.?0+$/, '') || '0' : formatted;
}

/** The money terms the user must see before anything is committed. Always the same facts. */
export function termsOf(j: WireJourneyQuote) {
  return {
    mode: j.mode,
    input: j.input,
    expectedOutput: j.expectedOutput,
    minimumOutput: j.minimumOutput,
    display: {
      input: formatDecimalAmount(j.input.amount, j.input.decimals),
      expectedOutput: formatDecimalAmount(j.expectedOutput.amount, j.expectedOutput.decimals),
      minimumOutput: j.minimumOutput ? formatDecimalAmount(j.minimumOutput.amount, j.minimumOutput.decimals) : null,
    },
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
  return {
    from: { asset: fromAsset, amount: a.from.amount, decimals: a.from.decimals },
    toAsset,
    sender: a.sender,
    recipient: a.recipient ?? a.sender,
    ...(a.slippageBps !== undefined ? { slippageBps: a.slippageBps } : {}),
    maxTier: maxTierOf(config),
    ...(config.v2ExplicitRails ? { explicitRails: config.v2ExplicitRails } : {}),
    ...(a.allowedRails ? { allowedRails: a.allowedRails } : {}),
    ...(a.deniedRails ? { deniedRails: a.deniedRails } : {}),
    ...(a.settlementAssets ? { settlementAssets: a.settlementAssets } : {}),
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
    display: t.display,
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
  // The API adds `restricted` (possibly empty) for keys without crosschain:wallet, and also when a wallet key
  // with a spend cap has an offer refused by its cap (in which case a withheld `blocked` offer stays executable).
  const hasExecutableBlocked = (r.withheld ?? []).some(
    (x) => x.journey.assessment?.status === 'blocked' && x.executableByApiKey,
  );
  const restrictedCaller = r.restricted !== undefined && !hasExecutableBlocked;
  const withheld = (r.withheld ?? [])
    .filter((x) => (x.plan?.guarantee.tier ?? x.journey.tier) <= maxTier)
    .map((x) => ({
      planId: x.plan
        ? activePlanStore().put(x.plan, x.journey, o.sender, o.journeyId, {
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
    const restrictedNote = r.restricted?.length
      ? ` ${r.restricted.length} route(s) were restricted: ${r.restricted
          .map((x) => {
            const entry = x as { rail?: unknown; code?: unknown; reason?: unknown };
            const head = [entry.rail, entry.code]
              .filter((v): v is string => typeof v === 'string' && v.length > 0)
              .join('/');
            return head ? `${head}${typeof entry.reason === 'string' ? ` (${entry.reason})` : ''}` : JSON.stringify(x);
          })
          .join('; ')}.`
      : '';
    const capRestricted =
      r.plans.length === 0 &&
      (r.restricted ?? []).some((x) => {
        const code = (x as { code?: unknown }).code;
        return typeof code === 'string' && code.startsWith('api_key_');
      });
    throw new EmpxToolError(
      r.plans.length > 0 ? 'TIER_ABOVE_MAX' : 'NO_ROUTE',
      (r.plans.length > 0
        ? `Every route found is above EMPX_MAX_TIER=${maxTier}.`
        : 'No route was found for this transfer.') +
        restrictedNote +
        subs,
      false,
      r.plans.length > 0
        ? 'Only the operator can raise EMPX_MAX_TIER.'
        : capRestricted
          ? "Check this API key's USD spend cap or try a smaller amount."
          : 'Try another pair, amount or chain; meshCoverage shows which pairs have a route.',
    );
  }
  const offers = within.map((x) => ({
    offer: x,
    planId: activePlanStore().put(x.plan, x.journey, o.sender, o.journeyId, {
      role: 'primary',
      quoteBatch,
      restrictedCaller,
    }),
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
        planId: activePlanStore().put(gas.offer.plan, gas.offer.journey, o.sender, o.journeyId, {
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
