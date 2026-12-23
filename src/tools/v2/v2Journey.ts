// src/tools/v2/v2Journey.ts
//
// Two-order journeys (D04) and mesh coverage on the V2 API. v2 mode only.
// A journey is a direct order when the economic policy accepts one, otherwise two
// SEPARATE orders through an intermediate chain, each signed by the user. The
// second order exists only after the first leg's net-verified delivery and needs a
// new signature. This server signs nothing: it returns steps for the user's wallet.
//
// Autonomous mode: journeyPlan and journeyStatus work for information; commit,
// advance, restart and accept-new-terms are refused locally, before any API call,
// whatever the API key allows (src/v2/autonomous.ts).
import type { EmpxMcpConfig } from '../../config/config.js';
import { EmpxToolError } from '../../runtime/errors.js';
import { buildV2ExecutionPlan } from '../../v2/domain/executionPlan.js';
import { planAfterCommit } from '../../v2/domain/plan.js';
import { humanAcceptanceFor } from '../../v2/domain/economicConsent.js';
import { activePlanStore, activeTwoHopStore } from '../../v2/domain/planStore.js';
import { refuseAutonomousTwoOrder } from '../../autonomous/autonomous.js';
import { blockedReasonGuide, describeMesh } from '../../v2/domain/meshView.js';
import type { JourneyDetail } from '../../v2/clients/journeyClient.js';
import {
  makeClient,
  maxTierOf,
  notesOf,
  presentOffers,
  quoteRequestFrom,
  termsOf,
  type TransferArgs,
} from './v2Common.js';

const TWO_ORDER_NOTE =
  'Two separate orders, each with its own signature. The second order does not exist yet: it is built from the ' +
  "first leg's final delivery (journeyAdvance) and needs a new signature. Only a wallet-facing integrator (a key " +
  'holding crosschain:wallet) can start one; an API-key or agent caller is refused (D11).';

const SWAP_TAIL_NOTE =
  'The second order is a swap on the destination chain, from the asset the first order delivers there. The ' +
  'recipient signs it there, from their own wallet.';

export async function handleJourneyPlan(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const a = args as unknown as TransferArgs & { connectedEvmAddress?: string; recipientIsOwnWallet?: boolean };
  const r = await makeClient(config).journeys.plan({
    ...quoteRequestFrom(config, a, 'journeyPlan'),
    ...(a.connectedEvmAddress ? { connectedEvmAddress: a.connectedEvmAddress } : {}),
    ...(a.recipientIsOwnWallet !== undefined ? { recipientIsOwnWallet: a.recipientIsOwnWallet } : {}),
  });
  if (r.kind === 'direct') {
    return {
      kind: 'direct',
      ...presentOffers(config, r.quote, {
        sender: a.sender,
        next: 'A direct route exists. Show the user journey.minimumOutput and journey.slippage, then commitTransfer with the planId.',
      }),
    };
  }
  if (r.kind === 'none') {
    return {
      kind: 'none',
      code: r.code,
      reason: r.reason,
      ...(r.restricted?.length ? { restricted: r.restricted } : {}),
      note:
        r.code === 'two_hop_second_signature_pending_d11'
          ? 'Only direct routes are available to this key: an indirect journey needs a wallet-facing integrator (crosschain:wallet).'
          : 'No eligible route. meshCoverage shows which pairs have one.',
    };
  }
  const journeyPlanId = activeTwoHopStore().put({
    hop1: r.hop1,
    hop2Preview: r.hop2Preview,
    journey: r.journey,
    sender: a.sender,
  });
  const notes = [TWO_ORDER_NOTE, ...(r.tail === 'swap' ? [SWAP_TAIL_NOTE] : []), ...notesOf(r.journey)];
  return {
    kind: 'two_hop',
    journeyPlanId,
    journey: r.journey,
    terms: termsOf(r.journey),
    via: r.via,
    ...(r.tail ? { tail: r.tail } : {}),
    hops: r.journey.hops.map((h) => ({ order: h.order, rail: h.rail, expiresAt: h.expiresAt })),
    notes,
    next: 'Show the user the whole journey (minimumOutput, slippage, both orders). To start it: journeyCommit with the journeyPlanId.',
  };
}

export async function handleJourneyCommit(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseAutonomousTwoOrder(config, 'journeyCommit');
  const stored = activeTwoHopStore().get(String(args.journeyPlanId));
  if (!stored)
    throw new EmpxToolError(
      'UNKNOWN_PLAN',
      'No such journey plan, or it has expired.',
      false,
      'Call journeyPlan again.',
    );
  const humanAcceptance = humanAcceptanceFor(config, stored.journey, args.acceptEconomicStatus, 'journeyCommit');
  const key =
    typeof args.idempotencyKey === 'string'
      ? args.idempotencyKey
      : `journey-${stored.hop1.hash.slice(0, 32)}${humanAcceptance ? `-${humanAcceptance.status}` : ''}`;
  // hop1, hop2Preview and the journey go out exactly as the API returned them.
  const c = await makeClient(config).journeys.commit(
    { hop1: stored.hop1, hop2Preview: stored.hop2Preview, journey: stored.journey },
    stored.sender,
    { idempotencyKey: key, humanAcceptance },
  );
  const hop1 = planAfterCommit(stored.hop1, c.hop1Plan, c.hop1IntentId);
  return {
    journeyId: c.journeyId,
    hop1IntentId: c.hop1IntentId,
    replayed: c.replayed,
    idempotencyKey: key,
    terms: termsOf(stored.journey),
    executionPlan: buildV2ExecutionPlan(hop1, {
      intentId: c.hop1IntentId,
      kind: 'journey-hop1',
      planId: String(args.journeyPlanId),
    }),
    next: 'The user signs and sends the first order. Then poll journeyStatus; when nextAction is "advance", call journeyAdvance.',
  };
}

function detailResult(d: JourneyDetail) {
  return {
    view: d.view,
    journey: d.journey,
    ...(d.journey ? { terms: termsOf(d.journey) } : {}),
    next: d.next
      ? {
          intentId: d.next.intentId,
          executionPlan: buildV2ExecutionPlan(d.next.plan, {
            intentId: d.next.intentId,
            kind: 'journey-order',
            planId: d.next.plan.id,
          }),
        }
      : null,
    action: ACTIONS[d.view.nextAction] ?? `nextAction ${d.view.nextAction}`,
  };
}

/** Branch on view.nextAction, never on prose. */
const ACTIONS: Readonly<Record<string, string>> = {
  commit_hop1: 'Commit the first order (journeyCommit).',
  sign_hop1: 'The user signs and sends the first order (next.executionPlan).',
  wait: 'Nothing to do yet. Poll journeyStatus.',
  advance: 'Call journeyAdvance to build the second order.',
  sign_hop2: 'The user signs the second order (next.executionPlan). It needs a NEW signature.',
  restart_hop2: 'The second order did not happen and the funds are with the user. Call journeyRestartQuote.',
  review: 'Needs review: tell the user and do not act. view.reason says why.',
  none: 'Nothing left to do.',
};

export async function handleJourneyStatus(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return detailResult(await makeClient(config).journeys.status(String(args.journeyId)));
}

export async function handleJourneyAdvance(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseAutonomousTwoOrder(config, 'journeyAdvance');
  const d = await makeClient(config).journeys.advance(String(args.journeyId));
  return { ...detailResult(d), advance: d.advance };
}

export async function handleJourneyRestartQuote(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseAutonomousTwoOrder(config, 'journeyRestartQuote');
  const journeyId = String(args.journeyId);
  const r = await makeClient(config).journeys.restartQuote(journeyId, {
    maxTier: maxTierOf(config),
    ...(config.v2ExplicitRails ? { explicitRails: config.v2ExplicitRails } : {}),
    ...(args.slippageBps !== undefined ? { slippageBps: args.slippageBps as number } : {}),
  });
  return presentOffers(config, r, {
    sender: '',
    journeyId,
    next: 'Nothing changes until the user accepts one offer: show journey.minimumOutput and journey.slippage, then journeyAcceptNewTerms with the planId.',
  });
}

export async function handleJourneyAcceptNewTerms(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseAutonomousTwoOrder(config, 'journeyAcceptNewTerms');
  const journeyId = String(args.journeyId);
  const stored = activePlanStore().get(String(args.planId));
  if (!stored || stored.journeyId !== journeyId) {
    throw new EmpxToolError(
      'UNKNOWN_PLAN',
      'No such offer for this journey, or it has expired. Offers come from journeyRestartQuote for the same journeyId.',
      false,
      'Call journeyRestartQuote again.',
    );
  }
  const humanAcceptance = humanAcceptanceFor(
    config,
    stored.journey,
    args.acceptEconomicStatus,
    'journeyAcceptNewTerms',
    { restrictedCaller: stored.restrictedCaller },
  );
  const d = await makeClient(config).journeys.acceptNewTerms(journeyId, stored.plan, stored.journey, humanAcceptance);
  return {
    ...detailResult(d),
    next_note: 'A new second-order attempt started. It needs a new signature: call journeyAdvance.',
  };
}

interface MeshArgs {
  source?: string;
  destination?: string;
}

export async function handleMeshCoverage(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const a = args as MeshArgs;
  const view = await makeClient(config).mesh();
  const { statement, anyToAny } = describeMesh(view);
  const pairs = view.pairs.filter(
    (p) => (!a.source || p.source === a.source) && (!a.destination || p.destination === a.destination),
  );
  return {
    status: view.status,
    claim: view.claim,
    anyToAny,
    statement,
    mode: view.mode,
    ...(view.reason ? { reason: view.reason } : {}),
    counts: view.counts,
    fullDirectComplete: view.fullDirectComplete,
    fullJourneyComplete: view.fullJourneyComplete,
    membershipRevision: view.membershipRevision,
    generatedAt: view.generatedAt,
    releaseSlice: view.releaseSlice,
    blockedByReason: blockedReasonGuide(view),
    pairs,
    ...(a.source || a.destination
      ? { filtered: { source: a.source ?? null, destination: a.destination ?? null, of: view.pairs.length } }
      : {}),
  };
}
