// src/tools/v2Basket.ts
//
// Baskets on the V2 API (/v2/baskets). v2 mode only; the V1 basket tools are
// hidden there. A basket is NOT atomic: each leg is an independent order with its
// own intent, committed and signed separately. Leg execution is the same as for a
// single order: commitBasketLeg returns the leg's wallet steps (from
// GET /v2/baskets/{id}/legs/{leg}/steps, plan hash-checked), the user performs them,
// and reportStep / submitOrder report them against the leg's intentId.
import type { EmpxMcpConfig } from '../../config/config.js';
import { EmpxToolError } from '../../runtime/errors.js';
import { toAssetId } from '../../runtime/caip.js';
import { assertIdempotencyKey } from '../../v2/clients/http.js';
import { buildV2ExecutionPlan } from '../../v2/domain/executionPlan.js';
import { refuseAutonomousCrossChain, requireExplicitSlippage } from '../../autonomous/autonomous.js';
import type { BasketPlanRequest } from '../../v2/clients/basketClient.js';
import { makeClient, maxTierOf } from './v2Common.js';

interface BasketLegArgs {
  legId?: string;
  from: { chainId?: number; token: string; amount: string; decimals: number };
  to: { chainId?: number; token: string };
  recipient?: string;
  slippageBps?: number;
  floor?: string;
}
interface PlanBasketArgs {
  sender: string;
  recipient?: string;
  legs: BasketLegArgs[];
  slippageBps?: number;
  objective?: 'best-output' | 'fastest';
  idempotencyKey: string;
}

const NOT_ATOMIC =
  'A basket is not atomic: every leg is its own order and can succeed or fail on its own. Check aggregate.outcome and each leg.';

export async function handlePlanBasket(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const a = args as unknown as PlanBasketArgs;
  const key = assertIdempotencyKey(a.idempotencyKey);
  // Autonomous: every leg needs an explicit tolerance, from the basket or its own.
  for (const [i, l] of a.legs.entries())
    requireExplicitSlippage(config, l.slippageBps ?? a.slippageBps, `planBasket leg ${i}`);
  const req: BasketPlanRequest = {
    sender: a.sender,
    recipient: a.recipient ?? a.sender,
    maxTier: maxTierOf(config),
    legs: a.legs.map((l) => ({
      ...(l.legId ? { legId: l.legId } : {}),
      from: { asset: toAssetId(l.from.token, l.from.chainId), amount: l.from.amount, decimals: l.from.decimals },
      toAsset: toAssetId(l.to.token, l.to.chainId),
      ...(l.recipient ? { recipient: l.recipient } : {}),
      // Passed through only when set; never injected.
      ...(l.slippageBps !== undefined ? { slippageBps: l.slippageBps } : {}),
      ...(l.floor !== undefined ? { floor: l.floor } : {}),
    })),
    ...(a.slippageBps !== undefined ? { slippageBps: a.slippageBps } : {}),
    ...(a.objective ? { objective: a.objective } : {}),
  };
  const basket = await makeClient(config).baskets.plan(req, { idempotencyKey: key });
  return {
    ...basket,
    note: NOT_ATOMIC,
    next: "Show the user each leg's terms, then beginBasket with basketId, the version you showed (expectedVersion) and a new idempotencyKey.",
  };
}

export async function handleBeginBasket(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseAutonomousCrossChain(config, 'beginBasket');
  const key = assertIdempotencyKey(String(args.idempotencyKey));
  const basket = await makeClient(config).baskets.begin(String(args.basketId), {
    expectedVersion: Number(args.expectedVersion),
    ...(Array.isArray(args.acknowledgeSkipped) ? { acknowledgeSkipped: args.acknowledgeSkipped as string[] } : {}),
    idempotencyKey: key,
  });
  return { ...basket, note: NOT_ATOMIC, next: 'Commit and perform each leg with commitBasketLeg.' };
}

/** Commits the leg if needed, then returns its wallet steps. Safe to repeat: committing a committed leg returns its intent. */
export async function handleCommitBasketLeg(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseAutonomousCrossChain(config, 'commitBasketLeg');
  const basketId = String(args.basketId);
  const legId = String(args.legId);
  const api = makeClient(config).baskets;
  await api.commitLeg(basketId, legId);
  return legSteps(await api.legExecution(basketId, legId));
}

export async function handleBasketLegSteps(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return legSteps(await makeClient(config).baskets.legExecution(String(args.basketId), String(args.legId)));
}

function legSteps(leg: {
  basketId: string;
  legId: string;
  intentId: string;
  plan: import('../../v2/domain/plan.js').WirePlan;
  walletSteps: string[];
}) {
  return {
    basketId: leg.basketId,
    legId: leg.legId,
    intentId: leg.intentId,
    walletSteps: leg.walletSteps,
    executionPlan: buildV2ExecutionPlan(leg.plan, { intentId: leg.intentId, kind: 'basket-leg', planId: leg.legId }),
    note: "Report this leg's steps against its own intentId (reportStep, submitOrder), not the basket id.",
  };
}

export async function handleRequoteBasketLeg(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const basket = await makeClient(config).baskets.requoteLeg(
    String(args.basketId),
    String(args.legId),
    Number(args.expectedVersion),
  );
  return { ...basket, note: NOT_ATOMIC };
}

export async function handleCancelBasket(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return makeClient(config).baskets.cancel(String(args.basketId));
}

export async function handleBasketProgress(config: EmpxMcpConfig, args: Record<string, unknown>) {
  if (typeof args.basketId !== 'string' || !args.basketId)
    throw new EmpxToolError('INVALID_ARGUMENTS', 'basketId is required');
  return { ...(await makeClient(config).baskets.status(args.basketId)), note: NOT_ATOMIC };
}
