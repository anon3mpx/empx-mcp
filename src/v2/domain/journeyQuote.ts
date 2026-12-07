// src/v2/journeyQuote.ts
//
// The QUOTE_MISMATCH pre-check. The server refuses POST /v2/intents (400
// QUOTE_MISMATCH) when the journey sent is not exactly what the plan determines.
// Doing the same derivation here, on arrival, means a tampered or mismatched
// quote is refused before anything is shown to a user or stored for commit.
//
// Ported from empx-core/server/packages/core-types/src/journeyQuote.ts (read
// 2026-11-15): deriveJourneyTerms, deriveTwoHopTerms, journeyTermsHash,
// verifyJourneyQuote, journeyFeeOptionsOf and the fee-category table. Same
// arithmetic, on wire plans (amounts are decimal strings; BigInt is used only for
// sums and the ceiling division). Keep this file in step with that source: a term
// added there must be added to TERM_KEYS and the derivation here.
import { createHash } from 'node:crypto';
import { EmpxToolError } from '../../runtime/errors.js';
import { chainOfAsset } from '../../runtime/caip.js';
import { canonicalJson, type WireAmount, type WirePlan } from './plan.js';

export const JOURNEY_QUOTE_VERSION = 1;
/** Placeholder EMPX cap per order (D06). A received quote states its own cap; see journeyFeeOptionsOf. */
export const EMPX_AGGREGATE_FEE_CAP_BPS = 100;
/** Hard all-in ceiling per order (MAX_PLAN_FEE_BPS in core-types/plan.ts). */
export const MAX_PLAN_FEE_BPS = 150;
/** `details.code` of the refusal an API-key or agent caller gets for the second signature of a two-order journey. */
export const D11_REFUSAL_CODE = 'two_hop_second_signature_pending_d11';

type FeeKind = 'protocol' | 'relayer' | 'swap' | 'provider' | 'gas';
type FeeCategory = 'empx' | 'provider_bridge' | 'relayer_gas';
const FEE_CATEGORY: Readonly<Record<FeeKind, FeeCategory>> = {
  protocol: 'empx',
  swap: 'provider_bridge',
  provider: 'provider_bridge',
  relayer: 'relayer_gas',
  gas: 'relayer_gas',
};

export interface JourneyLeg {
  index: number;
  order: 1 | 2;
  kind: 'source_swap' | 'rail_transfer' | 'destination_swap' | 'whole_journey';
  input: WireAmount;
  expectedOutput: WireAmount;
  fees: WireAmount[];
  fromChain: string;
  toChain: string;
}
interface FeeItem {
  order: 1 | 2;
  kind: FeeKind;
  category: FeeCategory;
  amount: WireAmount;
  bpsOfInput: number | null;
}
interface FeeBucket {
  amounts: WireAmount[];
  bps: number | null;
}
export interface JourneyTerms {
  version: number;
  mode: 'direct' | 'sequential_wallet';
  input: WireAmount;
  toAsset: string;
  recipient: string;
  expectedOutput: WireAmount;
  minimumOutput: WireAmount | null;
  outputGuarantee: 'firm_minimum' | 'estimate_only';
  fallback: { asset: string; minAmount: string } | null;
  minimumBasis: 'journey' | 'second_order_on_expected_receipt';
  legs: JourneyLeg[];
  fees: {
    items: FeeItem[];
    empx: FeeBucket & { capBps: number; withinCap: boolean | null };
    providerBridge: FeeBucket;
    relayerGas: FeeBucket;
    allIn: { bps: number | null; ceilingBps: number; hardCeilingBps: number; withinCeiling: boolean | null };
  };
  slippage: { toleranceBps: number; origin: 'caller' | 'default' } | null;
  tier: number;
  hops: Array<{ order: 1 | 2; planId: string; planHash: string; rail: string; expiresAt: number }>;
  expiresAt: number;
}
/** What the user is shown. Everything above `hash` is a term; the rest is server context outside the hash. */
export interface WireJourneyQuote extends JourneyTerms {
  hash: string;
  assessment: {
    status: 'acceptable' | 'warning' | 'blocked' | 'unpriced';
    label: string;
    reason: string;
    reasons: string[];
    policyVersion: string;
    policyApproved: boolean;
    executableByApiKey: boolean;
    waived: boolean;
  } | null;
  etaSec: number | null;
  choice: { selected: 'direct' | 'two_hop'; reason: string; directAvailable: boolean };
  ranking: { rank: number; basis: 'enforced-minimum' | 'haircut-estimate'; reasons: string[] } | null;
}

const TERM_KEYS: ReadonlyArray<keyof JourneyTerms> = [
  'version',
  'mode',
  'input',
  'toAsset',
  'recipient',
  'expectedOutput',
  'minimumOutput',
  'outputGuarantee',
  'fallback',
  'minimumBasis',
  'legs',
  'fees',
  'slippage',
  'tier',
  'hops',
  'expiresAt',
];

const mismatch = (m: string, hint?: string) =>
  new EmpxToolError(
    'QUOTE_MISMATCH',
    m,
    false,
    hint ?? 'Quote again and commit the planId it returns. Never edit a plan or a journey.',
  );

const big = (v: string): bigint => {
  if (typeof v !== 'string' || !/^(0|[1-9][0-9]*)$/.test(v)) {
    throw new EmpxToolError('INVALID_PLAN', `amount ${JSON.stringify(v)} is not a base-unit integer string`);
  }
  return BigInt(v);
};
const amt = (a: WireAmount): WireAmount => ({ asset: a.asset, amount: a.amount, decimals: a.decimals });
const ceilBps = (amount: bigint, of: bigint): number => (of > 0n ? Number((amount * 10_000n + of - 1n) / of) : 0);

function sumBy(xs: readonly WireAmount[]): WireAmount[] {
  const m = new Map<string, WireAmount>();
  for (const x of xs) {
    const k = `${x.asset}|${x.decimals}`;
    const cur = m.get(k);
    m.set(k, cur ? { ...cur, amount: (big(cur.amount) + big(x.amount)).toString() } : amt(x));
  }
  return [...m.values()];
}

export interface FeeOptions {
  empxCapBpsPerOrder?: number;
}
function empxCapOf(o: FeeOptions): number {
  const c = o.empxCapBpsPerOrder ?? EMPX_AGGREGATE_FEE_CAP_BPS;
  if (!Number.isInteger(c) || c < 1 || c > MAX_PLAN_FEE_BPS) {
    throw new EmpxToolError(
      'INVALID_MANIFEST',
      `journey quote: the EMPX cap must be an integer 1..${MAX_PLAN_FEE_BPS} bps`,
    );
  }
  return c;
}
/** The per-order EMPX cap a received quote states. Unreadable gives no option, so verification uses the placeholder and refuses a mismatch. */
export function journeyFeeOptionsOf(journey: unknown): FeeOptions {
  const j = journey as { fees?: { empx?: { capBps?: unknown } }; hops?: unknown } | null;
  const cap = j?.fees?.empx?.capBps;
  const orders = Array.isArray(j?.hops) ? j.hops.length : 0;
  return typeof cap === 'number' && orders > 0 && Number.isInteger(cap / orders)
    ? { empxCapBpsPerOrder: cap / orders }
    : {};
}

function legsOf(plan: WirePlan, order: 1 | 2, offset: number): JourneyLeg[] {
  const mk = (
    kind: JourneyLeg['kind'],
    input: WireAmount,
    output: WireAmount,
    fees: readonly WireAmount[],
  ): JourneyLeg => ({
    index: 0,
    order,
    kind,
    input: amt(input),
    expectedOutput: amt(output),
    fees: fees.map(amt),
    fromChain: chainOfAsset(input.asset),
    toChain: chainOfAsset(output.asset),
  });
  const legs = plan.valueLegs?.length
    ? plan.valueLegs.map((l) => mk(l.leg, l.input, l.output, l.fees ?? []))
    : [mk('whole_journey', plan.journey.from, plan.amounts.quoted, [])];
  return legs.map((l, i) => ({ ...l, index: offset + i }));
}
function feeItemsOf(plan: WirePlan, order: 1 | 2): FeeItem[] {
  return plan.fees.breakdown.map((b) => ({
    order,
    kind: b.kind,
    category: FEE_CATEGORY[b.kind],
    amount: amt(b.amount),
    bpsOfInput:
      b.amount.asset === plan.journey.from.asset ? ceilBps(big(b.amount.amount), big(plan.journey.from.amount)) : null,
  }));
}
function bucket(items: readonly FeeItem[], category: FeeCategory): FeeBucket {
  const mine = items.filter((i) => i.category === category);
  return {
    amounts: sumBy(mine.map((i) => i.amount)),
    bps: mine.some((i) => i.bpsOfInput === null) ? null : mine.reduce((a, i) => a + (i.bpsOfInput ?? 0), 0),
  };
}
function feesOf(items: FeeItem[], plans: readonly WirePlan[], opts: FeeOptions): JourneyTerms['fees'] {
  const empx = bucket(items, 'empx');
  const allBps = items.some((i) => i.bpsOfInput === null) ? null : items.reduce((a, i) => a + (i.bpsOfInput ?? 0), 0);
  const capBps = empxCapOf(opts) * plans.length;
  const ceilingBps = plans.reduce((a, p) => a + p.fees.maxTotalBps, 0);
  return {
    items,
    empx: { ...empx, capBps, withinCap: empx.bps === null ? null : empx.bps <= capBps },
    providerBridge: bucket(items, 'provider_bridge'),
    relayerGas: bucket(items, 'relayer_gas'),
    allIn: {
      bps: allBps,
      ceilingBps,
      hardCeilingBps: plans.reduce(
        (sum, p) =>
          sum +
          (p.steps.some((s) => s.type === 'typed_sign' && s.purpose === 'empx-order') ? 10_000 : MAX_PLAN_FEE_BPS),
        0,
      ),
      withinCeiling: allBps === null ? null : allBps <= ceilingBps,
    },
  };
}
const hopOf = (p: WirePlan, order: 1 | 2) => ({
  order,
  planId: p.id,
  planHash: p.hash,
  rail: p.compiled.rail,
  expiresAt: p.expiresAt,
});

/** Everything a sealed plan determines, for a one-order journey. */
export function deriveJourneyTerms(plan: WirePlan, fees: FeeOptions = {}): JourneyTerms {
  return {
    version: JOURNEY_QUOTE_VERSION,
    mode: 'direct',
    input: amt(plan.journey.from),
    toAsset: plan.journey.toAsset,
    recipient: plan.journey.recipient,
    expectedOutput: amt(plan.amounts.quoted),
    minimumOutput: plan.amounts.minimum ? amt(plan.amounts.minimum) : null,
    outputGuarantee: plan.guarantee.output,
    fallback: plan.delivers.fallback
      ? { asset: plan.delivers.fallback.asset, minAmount: plan.delivers.fallback.minAmount }
      : null,
    minimumBasis: 'journey',
    legs: legsOf(plan, 1, 0),
    fees: feesOf(feeItemsOf(plan, 1), [plan], fees),
    slippage: plan.slippage ? { toleranceBps: plan.slippage.toleranceBps, origin: plan.slippage.origin } : null,
    tier: plan.guarantee.tier,
    hops: [hopOf(plan, 1)],
    expiresAt: plan.expiresAt,
  };
}

/** Everything two sealed plans determine for a two-order journey (D04). */
export function deriveTwoHopTerms(hop1: WirePlan, hop2: WirePlan, fees: FeeOptions = {}): JourneyTerms {
  if (hop1.journey.toAsset !== hop2.journey.from.asset) {
    throw mismatch('the second order does not start from the asset the first delivers');
  }
  const legs1 = legsOf(hop1, 1, 0);
  return {
    version: JOURNEY_QUOTE_VERSION,
    mode: 'sequential_wallet',
    input: amt(hop1.journey.from),
    toAsset: hop2.journey.toAsset,
    recipient: hop2.journey.recipient,
    expectedOutput: amt(hop2.amounts.quoted),
    minimumOutput: hop2.amounts.minimum ? amt(hop2.amounts.minimum) : null,
    outputGuarantee: hop2.guarantee.output,
    fallback: hop2.delivers.fallback
      ? { asset: hop2.delivers.fallback.asset, minAmount: hop2.delivers.fallback.minAmount }
      : null,
    minimumBasis: 'second_order_on_expected_receipt',
    legs: [...legs1, ...legsOf(hop2, 2, legs1.length)],
    fees: feesOf([...feeItemsOf(hop1, 1), ...feeItemsOf(hop2, 2)], [hop1, hop2], fees),
    slippage: hop1.slippage ? { toleranceBps: hop1.slippage.toleranceBps, origin: hop1.slippage.origin } : null,
    tier: Math.max(hop1.guarantee.tier, hop2.guarantee.tier),
    hops: [hopOf(hop1, 1), hopOf(hop2, 2)],
    expiresAt: hop1.expiresAt,
  };
}

const pickTerms = (j: JourneyTerms): JourneyTerms =>
  Object.fromEntries(TERM_KEYS.map((k) => [k, j[k]])) as unknown as JourneyTerms;
export const journeyTermsHash = (t: JourneyTerms): string =>
  createHash('sha256')
    .update(canonicalJson(pickTerms(t)))
    .digest('hex');

/** Throws QUOTE_MISMATCH unless `journey` is exactly what the given plan(s) determine: the hash covers its terms, every term re-derives, and the hops name these plans. */
export function verifyJourneyQuote(
  journey: unknown,
  plans: readonly [WirePlan] | readonly [WirePlan, WirePlan],
  fees: FeeOptions = journeyFeeOptionsOf(journey),
): asserts journey is WireJourneyQuote {
  if (!journey || typeof journey !== 'object' || Array.isArray(journey))
    throw mismatch('the journey quote is not an object');
  const j = journey as WireJourneyQuote;
  if (j.version !== JOURNEY_QUOTE_VERSION) throw mismatch(`unsupported journey quote version ${String(j.version)}`);
  const want = plans.length === 1 ? deriveJourneyTerms(plans[0], fees) : deriveTwoHopTerms(plans[0], plans[1], fees);
  const got = pickTerms(j);
  if (j.hash !== journeyTermsHash(got)) throw mismatch('the journey quote hash does not match its content (tampered)');
  if (canonicalJson(got) !== canonicalJson(want)) {
    const differs = TERM_KEYS.filter((k) => canonicalJson(got[k]) !== canonicalJson(want[k]));
    throw mismatch(`the journey quote does not match the plan it names (differs in: ${differs.join(', ')})`);
  }
}
