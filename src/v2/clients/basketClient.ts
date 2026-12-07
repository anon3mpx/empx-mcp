// src/v2/basketClient.ts
//
// Baskets of independent orders on the V2 API (/v2/baskets). Mirrors
// empx-core/server/packages/sdk/src/baskets.ts (read 2026-10-21). A basket is NOT
// atomic: each leg is its own order with its own intent. Money-moving calls carry
// an Idempotency-Key. A committed leg's plan comes from
// GET /v2/baskets/{id}/legs/{leg}/steps and is hash-checked on arrival.
import type { V2Http } from './http.js';
import { checkWirePlan, type WirePlan } from '../domain/plan.js';

export interface BasketLegView {
  legId: string;
  state: string;
  intentId: string | null;
  intentStatus: string | null;
  nextAction: string;
  [k: string]: unknown;
}
export interface BasketView {
  basketId: string;
  version: number;
  status: string;
  legs: BasketLegView[];
  aggregate: { atomic: false; outcome: string; [k: string]: unknown };
  [k: string]: unknown;
}
export interface BasketPlanRequest {
  sender: string;
  recipient: string;
  maxTier: 1 | 2 | 3;
  legs: Array<{
    legId?: string;
    from: { asset: string; amount: string; decimals: number };
    toAsset: string;
    recipient?: string;
    slippageBps?: number;
    floor?: string;
  }>;
  slippageBps?: number;
  objective?: 'best-output' | 'fastest';
}
/** A committed leg: the intent to report steps and the order to, and the plan it was committed with (hash-checked). */
export interface LegExecution {
  basketId: string;
  legId: string;
  intentId: string;
  plan: WirePlan;
  walletSteps: string[];
}

export interface V2BasketApi {
  plan(r: BasketPlanRequest, o: { idempotencyKey: string }): Promise<BasketView>;
  status(basketId: string): Promise<BasketView>;
  begin(
    basketId: string,
    o: { expectedVersion: number; acknowledgeSkipped?: string[]; idempotencyKey: string },
  ): Promise<BasketView>;
  cancel(basketId: string): Promise<BasketView>;
  requoteLeg(basketId: string, legId: string, expectedVersion: number): Promise<BasketView>;
  /** Idempotent: committing a committed leg returns its intent. */
  commitLeg(basketId: string, legId: string): Promise<{ intentId: string; replayed: boolean }>;
  legExecution(basketId: string, legId: string): Promise<LegExecution>;
}

const enc = encodeURIComponent;
/** Deterministic keys, as the SDK uses: the same call repeated replays instead of acting twice. */
const keyFor = (...parts: Array<string | number>) =>
  parts
    .join('-')
    .replace(/[^A-Za-z0-9_.:-]/g, '_')
    .slice(0, 128)
    .padEnd(8, '_');

export function createBasketApi(http: V2Http): V2BasketApi {
  return {
    plan: (r, o) => http.request('POST', '/v2/baskets', { body: r, idempotencyKey: o.idempotencyKey }),
    status: (id) => http.request('GET', `/v2/baskets/${enc(id)}`),
    begin: (id, o) =>
      http.request('POST', `/v2/baskets/${enc(id)}/begin`, {
        body: { expectedVersion: o.expectedVersion, acknowledgeSkipped: o.acknowledgeSkipped ?? [] },
        idempotencyKey: o.idempotencyKey,
      }),
    cancel: (id) =>
      http.request('POST', `/v2/baskets/${enc(id)}/cancel`, { body: {}, idempotencyKey: keyFor('cancel', id) }),
    requoteLeg: (id, leg, v) =>
      http.request('POST', `/v2/baskets/${enc(id)}/legs/${enc(leg)}/requote`, {
        body: { expectedVersion: v },
        idempotencyKey: keyFor('requote', id, leg, v),
      }),
    commitLeg: (id, leg) =>
      http.request('POST', `/v2/baskets/${enc(id)}/legs/${enc(leg)}/commit`, {
        body: {},
        idempotencyKey: keyFor('commit', id, leg),
      }),
    async legExecution(id, leg) {
      const w = await http.request<{
        basketId: string;
        legId: string;
        intentId: string;
        execution: { plan: unknown };
        walletSteps: string[];
      }>('GET', `/v2/baskets/${enc(id)}/legs/${enc(leg)}/steps`);
      return {
        basketId: w.basketId,
        legId: w.legId,
        intentId: w.intentId,
        plan: checkWirePlan(w.execution.plan),
        walletSteps: w.walletSteps,
      };
    },
  };
}
