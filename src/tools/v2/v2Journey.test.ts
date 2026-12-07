import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import {
  handleJourneyPlan,
  handleJourneyCommit,
  handleJourneyStatus,
  handleJourneyAdvance,
  handleJourneyRestartQuote,
  handleJourneyAcceptNewTerms,
  handleMeshCoverage,
} from './v2Journey.js';
import { handleCommitTransfer } from './v2Transfer.js';
import { installV2Fetch } from './v2TestHarness.js';
import { planStore, twoHopStore } from '../../v2/domain/planStore.js';
import { sampleTwoHop, samplePlan, wireOffer, SENDER } from '../../v2/testFixtures.js';
import { planHash } from '../../v2/domain/plan.js';
import { toToolError } from '../../runtime/errors.js';
import { testConfig } from '../../test/testUtils.js';

let restore = () => {};
afterEach(() => {
  restore();
  planStore.clear();
  twoHopStore.clear();
});

const config = testConfig({ v2BaseUrl: 'https://v2.example', maxTier: 2, apiKey: 'k' });
const args = (extra: Record<string, unknown> = {}) => ({
  from: { chainId: 8453, token: '0x833589fCd6eDb6E08f4C7C32D4f71b54bdA02913', amount: '100000000', decimals: 6 },
  to: { chainId: 42161, token: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831' },
  sender: SENDER,
  ...extra,
});
const twoHopBody = () => {
  const t = sampleTwoHop();
  return {
    t,
    body: {
      kind: 'two_hop',
      journey: t.journey,
      via: { chain: 'eip155:10', asset: t.hop1.journey.toAsset },
      execution: { hop1: { plan: t.hop1 }, hop2Preview: { plan: t.hop2 } },
    },
  };
};

test('journeyPlan two_hop: states two orders, two signatures, and the journey terms', async () => {
  const { body } = twoHopBody();
  const h = installV2Fetch({ 'POST /v2/journeys/quote': { body } });
  restore = h.restore;
  const r = (await handleJourneyPlan(config, args())) as any;
  assert.equal(r.kind, 'two_hop');
  assert.match(r.journeyPlanId, /^jp_|^[a-z]+_/);
  assert.equal(r.hops.length, 2);
  assert.equal(r.terms.minimumOutput.amount, '98000000');
  assert.match(r.notes[0], /Two separate orders, each with its own signature/);
  assert.equal(h.calls[0]!.path, '/v2/journeys/quote');
  assert.equal('slippageBps' in h.calls[0]!.body, false);
});

test('journeyPlan refuses a two_hop whose journey does not match its plans (QUOTE_MISMATCH)', async () => {
  const { body } = twoHopBody();
  (body.journey as any).minimumOutput = { ...(body.journey as any).minimumOutput, amount: '99999999' };
  const h = installV2Fetch({ 'POST /v2/journeys/quote': { body } });
  restore = h.restore;
  await assert.rejects(
    handleJourneyPlan(config, args()),
    (e) => toToolError(e, 'journeyPlan').code === 'QUOTE_MISMATCH',
  );
});

test('journeyPlan refuses a tampered hop plan before anything is stored', async () => {
  const { body, t } = twoHopBody();
  const bad = { ...t.hop2, amounts: { ...t.hop2.amounts, minimum: { ...t.hop2.amounts.minimum!, amount: '1' } } };
  (body.execution.hop2Preview as any).plan = bad;
  const h = installV2Fetch({ 'POST /v2/journeys/quote': { body } });
  restore = h.restore;
  await assert.rejects(handleJourneyPlan(config, args()), (e) => toToolError(e, 'journeyPlan').code === 'INVALID_PLAN');
});

test('journeyPlan none carries the typed D11 code, and says only direct routes are available', async () => {
  const h = installV2Fetch({
    'POST /v2/journeys/quote': {
      body: {
        kind: 'none',
        code: 'two_hop_second_signature_pending_d11',
        reason: 'needs crosschain:wallet',
        quote: { plans: [] },
      },
    },
  });
  restore = h.restore;
  const r = (await handleJourneyPlan(config, args())) as any;
  assert.equal(r.kind, 'none');
  assert.equal(r.code, 'two_hop_second_signature_pending_d11');
  assert.match(r.note, /wallet-facing integrator/);
});

test('journeyPlan direct stores offers under planIds for commitTransfer', async () => {
  const h = installV2Fetch({
    'POST /v2/journeys/quote': { body: { kind: 'direct', quote: { plans: [wireOffer(samplePlan())] } } },
  });
  restore = h.restore;
  const r = (await handleJourneyPlan(config, args())) as any;
  assert.equal(r.kind, 'direct');
  assert.match(r.planId, /^pl_/);
});

test('journeyCommit sends hop1, hop2Preview and the journey exactly as quoted, with an Idempotency-Key', async () => {
  const { body, t } = twoHopBody();
  const h = installV2Fetch({
    'POST /v2/journeys/quote': { body },
    'POST /v2/journeys': { body: { journeyId: 'jr_1', hop1IntentId: 'in_1', replayed: false } },
  });
  restore = h.restore;
  const planned = (await handleJourneyPlan(config, args())) as any;
  const r = (await handleJourneyCommit(config, { journeyPlanId: planned.journeyPlanId })) as any;
  const sent = h.calls[1]!;
  assert.equal(sent.path, '/v2/journeys');
  assert.match(sent.headers['Idempotency-Key']!, /^journey-/);
  assert.equal(sent.body.hop1.hash, t.hop1.hash);
  assert.equal(sent.body.hop2Preview.hash, t.hop2.hash);
  assert.equal(sent.body.journey.hash, t.journey.hash);
  assert.equal(sent.body.sender, SENDER);
  assert.equal(r.journeyId, 'jr_1');
  assert.equal(r.executionPlan.intentId, 'in_1');
});

test('journeyCommit: unknown journeyPlanId', async () => {
  await assert.rejects(
    handleJourneyCommit(config, { journeyPlanId: 'nope' }),
    (e) => toToolError(e, 'journeyCommit').code === 'UNKNOWN_PLAN',
  );
});

test('journeyStatus returns nextAction guidance and the checked next plan; a tampered next plan is refused', async () => {
  const t = sampleTwoHop();
  const detail = (plan: unknown) => ({
    view: { journeyId: 'jr_1', state: 'hop2_pending', funds: 'user', nextAction: 'sign_hop2', hop1: null, hop2: null },
    journey: t.journey,
    next: { intentId: 'in_2', execution: { plan } },
  });
  let h = installV2Fetch({ 'GET /v2/journeys/jr_1': { body: detail(t.hop2) } });
  restore = h.restore;
  const r = (await handleJourneyStatus(config, { journeyId: 'jr_1' })) as any;
  assert.match(r.action, /NEW signature/);
  assert.equal(r.next.intentId, 'in_2');
  h.restore();
  h = installV2Fetch({ 'GET /v2/journeys/jr_1': { body: detail({ ...t.hop2, id: 'other' }) } });
  restore = h.restore;
  await assert.rejects(
    handleJourneyStatus(config, { journeyId: 'jr_1' }),
    (e) => toToolError(e, 'journeyStatus').code === 'INVALID_PLAN',
  );
});

test('journeyAdvance posts to /advance and returns the outcome', async () => {
  const h = installV2Fetch({
    'POST /v2/journeys/jr_1/advance': {
      body: {
        view: { journeyId: 'jr_1', state: 's', funds: 'user', nextAction: 'wait', hop1: null, hop2: null },
        journey: null,
        next: null,
        advance: { busy: false, outcome: { status: 'built', detail: null } },
      },
    },
  });
  restore = h.restore;
  const r = (await handleJourneyAdvance(config, { journeyId: 'jr_1' })) as any;
  assert.equal(r.advance.outcome.status, 'built');
  assert.equal(r.next, null);
});

test('restart then accept: offers are stored for that journey only, and accept sends plan + journey unchanged', async () => {
  const plan = samplePlan({ id: 'restart-1' });
  const h = installV2Fetch({
    'POST /v2/journeys/jr_1/restart-quote': { body: { plans: [wireOffer(plan)] } },
    'POST /v2/journeys/jr_1/accept-new-terms': {
      body: {
        view: { journeyId: 'jr_1', state: 's', funds: 'user', nextAction: 'sign_hop2', hop1: null, hop2: null },
        journey: null,
        next: null,
      },
    },
  });
  restore = h.restore;
  const offers = (await handleJourneyRestartQuote(config, { journeyId: 'jr_1' })) as any;
  assert.deepEqual(h.calls[0]!.body, { policy: { maxTier: 2 } });
  const planId = offers.planId as string;
  // committing a restart offer as a fresh transfer is the wrong tool
  await assert.rejects(
    handleCommitTransfer(config, { planId }),
    (e) => toToolError(e, 'commitTransfer').code === 'WRONG_TOOL',
  );
  // another journey cannot accept it
  await assert.rejects(
    handleJourneyAcceptNewTerms(config, { journeyId: 'jr_2', planId }),
    (e) => toToolError(e, 'x').code === 'UNKNOWN_PLAN',
  );
  await handleJourneyAcceptNewTerms(config, { journeyId: 'jr_1', planId });
  const sent = h.calls[1]!.body;
  assert.equal(sent.plan.hash, plan.hash);
  assert.equal(planHash(sent.plan), plan.hash);
});

test('meshCoverage derives its statement from the pairs, filters by chain, and refuses a lying view', async () => {
  const pairs = [
    {
      source: 'eip155:8453',
      destination: 'eip155:10',
      route: 'direct',
      selectable: true,
      rail: 'cctp',
      provenRails: ['cctp'],
      reasons: [],
    },
    {
      source: 'eip155:8453',
      destination: 'eip155:42161',
      route: 'none',
      selectable: false,
      rail: null,
      provenRails: [],
      reasons: ['no_edge'],
    },
  ];
  const view = {
    status: 'reported',
    reason: null,
    mode: 'enforced',
    claim: 'partial',
    membershipRevision: 'r',
    generatedAt: 1,
    counts: { total: 2, direct: 1, reachable: 0, journey: 0, blocked: 1, candidate: 0 },
    blockedByReason: { no_edge: 1 },
    fullDirectComplete: false,
    fullJourneyComplete: false,
    releaseSlice: null,
    pairs,
  };
  let h = installV2Fetch({ 'GET /v2/capabilities/mesh': { body: view } });
  restore = h.restore;
  const r = (await handleMeshCoverage(config, { destination: 'eip155:10' })) as any;
  assert.equal(r.anyToAny, false);
  assert.match(r.statement, /NOT any-to-any/);
  assert.equal(r.pairs.length, 1);
  assert.deepEqual(r.filtered, { source: null, destination: 'eip155:10', of: 2 });
  assert.equal(r.blockedByReason[0].reason, 'no_edge');
  h.restore();
  h = installV2Fetch({ 'GET /v2/capabilities/mesh': { body: { ...view, claim: 'any-to-any' } } });
  restore = h.restore;
  await assert.rejects(handleMeshCoverage(config, {}), (e) => toToolError(e, 'meshCoverage').code === 'INCONSISTENT');
});
