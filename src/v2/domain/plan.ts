// src/v2/plan.ts
//
// The V2 plan as it travels: JSON, with every amount a decimal string. Plans are
// kept in that wire form and never edited, so what is committed is byte-for-byte
// what was quoted. The only check ported is the plan hash.
//
// Mirrors empx-core/server/packages/core-types/src/plan.ts (read 2026-11-15):
//   canonicalJson  -- sorted keys, bigint as decimal string (here amounts are already strings)
//   planHash       -- sha256 over the canonical JSON of every field except `hash`
//   validatePlan   -- only its schemaVersion and hash checks; the rest needs the verifier
// and depositBinding.ts (read 2026-12-07): checkBinding, as checkBoundPlan.
// The @empx/verify step verifier is NOT ported: before a wallet signs, it (or the
// user) must still check each step against `verify.allowedTargets/allowedSpenders`.
import { createHash } from 'node:crypto';
import { EmpxToolError } from '../../runtime/errors.js';

export const PLAN_SCHEMA_VERSION = 1;

export interface WireAmount {
  asset: string;
  amount: string;
  decimals: number;
}
export interface WireSlippage {
  version: number;
  toleranceBps: number;
  origin: 'caller' | 'default';
}

interface StepBase {
  id: string;
  dependsOn: string[];
  walletMode: 'evm-signer' | 'solana-signer' | 'external-wallet' | 'server';
  expiresAt: number;
  readiness: 'executable' | 'blocked' | 'informational';
}
export type WireStep = StepBase &
  (
    | { type: 'approve'; chain: string; token: string; spender: string; amount: string }
    | {
        type: 'typed_sign';
        purpose: 'empx-order' | 'provider-intent';
        domain: Record<string, unknown>;
        types: Record<string, unknown>;
        primaryType: string;
        message: Record<string, unknown>;
      }
    | { type: 'tx'; chain: string; to: string; data: string; value: string }
    | {
        type: 'native_tx';
        chain: string;
        format: 'solana-versioned-tx';
        payload: string;
        submitVia: { kind: 'rpc' } | { kind: 'jupiter-execute'; requestId: string };
      }
    | {
        type: 'deposit';
        chain: string;
        /** '' until the commit binds it when `addressAt` is 'commit'. */
        address: string;
        memo?: string;
        asset: string;
        amount: string;
        /** The provider makes this deposit address only at commit (a Bridge transfer, a Heleket invoice). */
        addressAt?: 'commit';
      }
    | { type: 'submit'; target: string; payloadRef: string }
    | { type: 'wait'; until: string }
    | { type: 'relay'; chain: string; intent: string }
    | { type: 'recovery'; chain: string; action: string; reference: string }
  );

export interface WirePlan {
  schemaVersion: number;
  version: number;
  id: string;
  hash: string;
  expiresAt: number;
  journey: { from: WireAmount; toAsset: string; recipient: string; sender?: string };
  compiled: { rail: string; shape: string; carrier?: string; trackingRef?: string };
  amounts: { quoted: WireAmount; minimum: WireAmount | null; actual?: WireAmount };
  delivers: {
    asset: string;
    minAmount: string | null;
    isRequested: boolean;
    fallback?: { asset: string; minAmount: string };
  };
  guarantee: {
    tier: number;
    assumptions: string[];
    settlementGuarantee: string;
    output: 'firm_minimum' | 'estimate_only';
  };
  steps: WireStep[];
  verify: {
    allowedTargets: string[];
    allowedSpenders: string[];
    expectedRecipient: string;
    hook?: { receiver: string; hookData: string };
  };
  fees: {
    maxTotalBps: number;
    feeRecipient?: string;
    breakdown: Array<{ kind: 'protocol' | 'relayer' | 'swap' | 'provider' | 'gas'; amount: WireAmount }>;
  };
  alternates?: string[];
  slippage?: WireSlippage;
  valueLegs?: Array<{
    leg: 'source_swap' | 'rail_transfer' | 'destination_swap';
    input: WireAmount;
    output: WireAmount;
    fees?: WireAmount[];
  }>;
}

const invalid = (m: string) =>
  new EmpxToolError('INVALID_PLAN', m, false, 'Quote again. A plan is never edited or repaired.');

/** Deterministic JSON: sorted keys, undefined dropped, bigint as decimal string. */
export function canonicalJson(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (typeof v === 'bigint') return v.toString();
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(o)
          .sort()
          .filter((k) => o[k] !== undefined)
          .map((k) => [k, norm(o[k])]),
      );
    }
    if (typeof v === 'number' && !Number.isFinite(v)) throw invalid('non-finite number in plan');
    return v;
  };
  return JSON.stringify(norm(value));
}

export function planHash(plan: object): string {
  const { hash: _ignored, ...rest } = plan as { hash?: unknown };
  return createHash('sha256').update(canonicalJson(rest)).digest('hex');
}

/** Checks the schema version and that the hash matches the content. Returns the same object, unchanged. */
export function checkWirePlan(raw: unknown): WirePlan {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('the plan is not an object');
  const p = raw as Partial<WirePlan>;
  if (p.schemaVersion !== PLAN_SCHEMA_VERSION) {
    throw new EmpxToolError(
      'UNSUPPORTED_PLAN_VERSION',
      `plan schema ${String(p.schemaVersion)} is not supported (this build reads ${PLAN_SCHEMA_VERSION})`,
      false,
      'Update empx-mcp, or ask the operator which API version this deployment runs.',
    );
  }
  if (typeof p.hash !== 'string' || p.hash !== planHash(p)) {
    throw invalid('plan hash does not match its content (tampered or stale)');
  }
  if (!p.journey || !p.amounts || !p.guarantee || !Array.isArray(p.steps) || !p.fees || !p.verify) {
    throw invalid('the plan is missing required sections');
  }
  return p as WirePlan;
}

type DepositStep = Extract<WireStep, { type: 'deposit' }>;

/**
 * The plan to execute after a commit: the quoted plan, or the re-sealed plan the commit returned when the quote's
 * deposit address was made at commit. The returned plan is checked to differ only by that binding.
 */
export function planAfterCommit(quoted: WirePlan, returned: unknown, intentId: string): WirePlan {
  const after = (m: string) =>
    new EmpxToolError(
      'INVALID_PLAN',
      `Intent ${intentId} was committed, but ${m}. Do not send funds to any address from this commit.`,
      false,
      'Call transferStatus for the intent and contact the operator.',
    );
  if (returned === undefined || returned === null) {
    if (lateDepositOf(quoted)) throw after('the API did not return the deposit address the commit creates');
    return quoted;
  }
  if ((returned as { hash?: unknown }).hash === quoted.hash) return quoted;
  try {
    return checkBoundPlan(quoted, returned);
  } catch (e) {
    throw after(`the plan it returned failed its check (${(e as Error).message})`);
  }
}

/** The deposit step whose address the commit fills in, or undefined when the plan has none. */
export function lateDepositOf(plan: Pick<WirePlan, 'steps'>): DepositStep | undefined {
  const late = plan.steps.filter((s): s is DepositStep => s.type === 'deposit' && s.addressAt === 'commit');
  if (late.length > 1) throw invalid('a plan binds at most one deposit at commit');
  return late[0];
}

/**
 * Checks that `bound` (the plan a commit returned) is `quoted` with only its commit-bound deposit filled in:
 * the address, an optional memo, the provider's tracking reference and possibly an earlier expiry. Anything else
 * changed is refused. Returns `bound`. Port of V2's checkBinding, which recomputes the binding and compares hashes.
 */
export function checkBoundPlan(quoted: WirePlan, boundRaw: unknown): WirePlan {
  const bound = checkWirePlan(boundRaw);
  const late = lateDepositOf(quoted);
  const dep = late && bound.steps.find((s) => s.id === late.id);
  const ref = bound.compiled.trackingRef;
  if (!dep || dep.type !== 'deposit' || !ref) throw invalid('the committed plan does not bind the quoted deposit');
  if (!dep.address || quoted.compiled.trackingRef !== undefined)
    throw invalid('a deposit binding needs an address and a tracking reference');
  const exp = bound.expiresAt;
  if (!Number.isInteger(exp) || exp > quoted.expiresAt) throw invalid('a deposit binding can only shorten the plan');
  const steps = quoted.steps.map((s): WireStep => {
    const expiresAt = Math.min(s.expiresAt, exp);
    if (s.type !== 'deposit' || s.addressAt !== 'commit') return { ...s, expiresAt };
    const { addressAt: _bound, ...rest } = s;
    return {
      ...rest,
      expiresAt,
      address: dep.address,
      ...(dep.memo ? { memo: dep.memo } : {}),
      readiness: 'executable',
    };
  });
  const { hash: _old, ...rest } = quoted;
  const expected = planHash({
    ...rest,
    expiresAt: exp,
    compiled: { ...quoted.compiled, trackingRef: ref },
    steps,
    verify: { ...quoted.verify, allowedTargets: [...quoted.verify.allowedTargets, dep.address] },
  });
  if (expected !== bound.hash) throw invalid('the committed plan changes more than the deposit address');
  return bound;
}
