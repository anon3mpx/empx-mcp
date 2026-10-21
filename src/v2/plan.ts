// src/v2/plan.ts
//
// The V2 plan as it travels: JSON, with every amount a decimal string. Plans are
// kept in that wire form and never edited, so what is committed is byte-for-byte
// what was quoted. The only check ported is the plan hash.
//
// Mirrors empx-core/server/packages/core-types/src/plan.ts (read 2026-10-21):
//   canonicalJson  -- sorted keys, bigint as decimal string (here amounts are already strings)
//   planHash       -- sha256 over the canonical JSON of every field except `hash`
//   validatePlan   -- only its schemaVersion and hash checks; the rest needs the verifier
// The @empx/verify step verifier is NOT ported: before a wallet signs, it (or the
// user) must still check each step against `verify.allowedTargets/allowedSpenders`.
import { createHash } from 'node:crypto';
import { EmpxToolError } from '../errors.js';

export const PLAN_SCHEMA_VERSION = 1;

export interface WireAmount { asset: string; amount: string; decimals: number }
export interface WireSlippage { version: number; toleranceBps: number; origin: 'caller' | 'default' }

interface StepBase {
  id: string;
  dependsOn: string[];
  walletMode: 'evm-signer' | 'external-wallet' | 'server';
  expiresAt: number;
  readiness: 'executable' | 'blocked' | 'informational';
}
export type WireStep = StepBase & (
  | { type: 'approve'; chain: string; token: string; spender: string; amount: string }
  | {
    type: 'typed_sign'; purpose: 'empx-order' | 'provider-intent';
    domain: Record<string, unknown>; types: Record<string, unknown>;
    primaryType: string; message: Record<string, unknown>;
  }
  | { type: 'tx'; chain: string; to: string; data: string; value: string }
  | { type: 'native_tx'; chain: string; format: string; payload: string }
  | { type: 'deposit'; chain: string; address: string; memo?: string; asset: string; amount: string }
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
  journey: { from: WireAmount; toAsset: string; recipient: string };
  compiled: { rail: string; shape: string; carrier?: string };
  amounts: { quoted: WireAmount; minimum: WireAmount | null; actual?: WireAmount };
  delivers: {
    asset: string; minAmount: string | null; isRequested: boolean;
    fallback?: { asset: string; minAmount: string };
  };
  guarantee: { tier: number; assumptions: string[]; settlementGuarantee: string; output: 'firm_minimum' | 'estimate_only' };
  steps: WireStep[];
  verify: {
    allowedTargets: string[]; allowedSpenders: string[]; expectedRecipient: string;
    hook?: { receiver: string; hookData: string };
  };
  fees: {
    maxTotalBps: number; feeRecipient?: string;
    breakdown: Array<{ kind: 'protocol' | 'relayer' | 'swap' | 'provider' | 'gas'; amount: WireAmount }>;
  };
  alternates?: string[];
  slippage?: WireSlippage;
  valueLegs?: Array<{
    leg: 'source_swap' | 'rail_transfer' | 'destination_swap';
    input: WireAmount; output: WireAmount; fees?: WireAmount[];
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
        Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => [k, norm(o[k])]),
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
