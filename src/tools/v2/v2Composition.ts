import { createHash } from 'node:crypto';
import type { EmpxMcpConfig } from '../../config/config.js';
import { EmpxToolError } from '../../runtime/errors.js';
import { chainOfAsset, parseCaip19 } from '../../runtime/caip.js';
import { activePlanStore } from '../../v2/domain/planStore.js';
import { humanAcceptanceFor } from '../../v2/domain/economicConsent.js';
import { refuseAutonomousCrossChain } from '../../autonomous/autonomous.js';
import { buildV2ExecutionPlan } from '../../v2/domain/executionPlan.js';
import { planAfterCommit } from '../../v2/domain/plan.js';
import { makeClient } from './v2Common.js';
import type { V2CommitResult } from '../../v2/clients/client.js';
import type { StoredPlan } from '../../v2/domain/planStore.js';

export async function handleCommitTransferWithGas(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseAutonomousCrossChain(config, 'commitTransferWithGas');
  const p = activePlanStore().get(String(args.planId)),
    g = activePlanStore().get(String(args.gasPlanId));
  if (!p || !g)
    throw new EmpxToolError(
      'UNKNOWN_PLAN',
      'A composition plan is unknown or expired.',
      false,
      'Quote again and review both offers.',
    );
  if (
    p.journeyId ||
    p.journey.mode !== 'direct' ||
    p.journey.hops.length !== 1 ||
    p.plan.compiled.rail === 'gaszip' ||
    (p.plan.compiled.rail === 'garden' && parseCaip19(p.plan.journey.from.asset).namespace === 'slip44')
  ) {
    throw new EmpxToolError(
      'COMPOSITION_PRIMARY_NOT_ALLOWED',
      'A composition requires a single-order non-Gas.zip primary, not Garden native-source or a journey restart.',
    );
  }
  const sameAddress = (a: string, b: string) =>
    /^0x[0-9a-f]{40}$/i.test(a) && /^0x[0-9a-f]{40}$/i.test(b) ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (
    p.role !== 'primary' ||
    g.role !== 'gasTopUp' ||
    !p.quoteBatch ||
    p.quoteBatch !== g.quoteBatch ||
    !sameAddress(p.sender, g.sender) ||
    g.journeyId ||
    g.plan.compiled.rail !== 'gaszip' ||
    chainOfAsset(p.plan.journey.toAsset) !== chainOfAsset(g.plan.journey.toAsset) ||
    chainOfAsset(p.plan.delivers.asset) !== chainOfAsset(g.plan.delivers.asset) ||
    !sameAddress(p.plan.journey.recipient, g.plan.journey.recipient) ||
    !sameAddress(p.plan.verify.expectedRecipient, g.plan.verify.expectedRecipient)
  ) {
    throw new EmpxToolError(
      'COMPOSITION_MISMATCH',
      'Select a primary and gas top-up from the same quote batch for the same sender and destination.',
    );
  }
  const primaryConsent = humanAcceptanceFor(
    config,
    p.journey,
    args.acceptEconomicStatus,
    'commitTransferWithGas primary',
    { restrictedCaller: p.restrictedCaller },
  );
  const gasConsent = humanAcceptanceFor(config, g.journey, args.acceptGasEconomicStatus, 'commitTransferWithGas gas', {
    restrictedCaller: g.restrictedCaller,
  });
  const key =
    typeof args.idempotencyKey === 'string'
      ? args.idempotencyKey
      : `comp-${createHash('sha256')
          .update(p.plan.hash + g.plan.hash + (primaryConsent?.status ?? '') + (gasConsent?.status ?? ''))
          .digest('hex')
          .slice(0, 32)}`;
  const leg = (s: StoredPlan, humanAcceptance: typeof primaryConsent) => ({
    plan: s.plan,
    journey: s.journey,
    ...(humanAcceptance ? { humanAcceptance } : {}),
  });
  const result = await makeClient(config).compositions.commit(
    { sender: p.sender, primary: leg(p, primaryConsent), gasTopUp: leg(g, gasConsent) },
    { idempotencyKey: key },
  );
  const execution = (s: StoredPlan, c: V2CommitResult, planId: string) => ({
    intentId: c.intentId,
    executionPlan: buildV2ExecutionPlan(planAfterCommit(s.plan, c.plan, c.intentId), {
      intentId: c.intentId,
      kind: c.kind,
      planId,
    }),
  });
  return {
    compositionId: result.compositionId,
    replayed: result.replayed,
    primary: execution(p, result.primary, String(args.planId)),
    ...(result.gas ? { gas: execution(g, result.gas, String(args.gasPlanId)) } : {}),
    ...(result.gasError
      ? {
          gasError: result.gasError,
          note: 'Gas failed; the primary is not rolled back. Track the primary independently.',
        }
      : {}),
  };
}
export async function handleCompositionStatus(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const r = await makeClient(config).compositions.status(String(args.compositionId));
  return {
    ...r,
    ...(r.gas === 'requote-required' ? { hint: 'Quote again and get fresh, separate consent to the gas top-up.' } : {}),
  };
}
