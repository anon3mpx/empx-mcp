// Contract tests against the vendored copy of empx-core's openapi.yaml (see fixtures/openapi.source.json for its
// commit). Nothing here reads the cross-chain repository. Every request a V2 tool builds is matched to an operation in the spec
// (path, method, required headers, body schema), every response the tests feed in is validated against the spec's
// own schema before the parser sees it, and the vocabularies the client carries are compared with the spec's enums.
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv from 'ajv';

import { installV2Fetch, type Call } from '../tools/v2/v2TestHarness.js';
import {
  handleQuoteTransfer,
  handlePriceTransfer,
  handleCommitTransfer,
  handleTransferStatus,
  handleReportStep,
  handleSubmitOrder,
  handleAttachReference,
  handleCapabilities,
} from '../tools/v2/v2Transfer.js';
import { handleSubmitSolanaTransaction } from '../tools/v2/v2Transfer.js';
import { handleCommitTransferWithGas, handleCompositionStatus } from '../tools/v2/v2Composition.js';
import { samplePlan, sampleJourney } from './testFixtures.js';
import { handleScanBalances, handleQuoteLiquidation, handleSolanaBalance } from '../tools/v2/v2Wallet.js';
import {
  handleRampPrepareAction,
  handleRampSubmitAction,
  handleRampCapabilities,
  rampActionStore,
} from '../tools/v2/v2Ramp.js';
import { RAMP_OPERATIONS } from './clients/rampClient.js';
import type { RampOperation } from './clients/rampClient.js';
import { handleAnalyticsOverview, handleDashboardSummary, handleCorridors } from '../tools/v2/v2Ops.js';
import {
  handleRegisterWebhook,
  handleListWebhooks,
  handleDisableWebhook,
  handleRotateWebhookSecret,
  handleRetireWebhookSecret,
} from '../tools/v2/v2Ops.js';
import {
  handleJourneyPlan,
  handleJourneyCommit,
  handleJourneyStatus,
  handleJourneyAdvance,
  handleJourneyRestartQuote,
  handleJourneyAcceptNewTerms,
  handleMeshCoverage,
} from '../tools/v2/v2Journey.js';
import {
  handlePlanBasket,
  handleBeginBasket,
  handleCommitBasketLeg,
  handleBasketLegSteps,
  handleRequoteBasketLeg,
  handleCancelBasket,
  handleBasketProgress,
} from '../tools/v2/v2Basket.js';
import { classifyV2 } from './domain/errorMap.js';
import { V2ApiError } from './domain/apiError.js';
import { MESH_BLOCKED_REASONS, MESH_RAILS } from './domain/meshView.js';
import { planStore, twoHopStore } from './domain/planStore.js';
import { SENDER } from './testFixtures.js';
import { testConfig } from '../test/testUtils.js';

const dir = join(__dirname, 'fixtures');
const spec = JSON.parse(readFileSync(join(dir, 'openapi.json'), 'utf8')) as any;
const V = JSON.parse(readFileSync(join(dir, 'golden-vectors.json'), 'utf8')) as any;
const ajv = new Ajv({ allErrors: true, strict: false });
const validators = new Map<string, ReturnType<typeof ajv.compile>>();
const schemaCheck = (name: string, value: unknown, what: string) => {
  let v = validators.get(name);
  if (!v) {
    v = ajv.compile({ components: spec.components, $ref: `#/components/schemas/${name}` });
    validators.set(name, v);
  }
  assert.ok(v(value), `${what} does not match schema ${name}: ${JSON.stringify(v.errors?.slice(0, 3))}`);
};

// ── matching a call to a spec operation ─────────────────────────────────────
const templates = Object.keys(spec.paths).map((t) => ({ t, re: new RegExp(`^${t.replace(/\{[^}]+\}/g, '[^/]+')}$`) }));
const operationOf = (c: Call) => {
  const hit = templates.find((x) => x.re.test(c.path));
  assert.ok(hit, `${c.method} ${c.path} is not a path in the spec`);
  const op = spec.paths[hit.t][c.method.toLowerCase()];
  assert.ok(op, `${c.method} ${hit.t} is not an operation in the spec`);
  return { template: hit.t, op, key: `${c.method} ${hit.t}` };
};
const resolve = (o: any): any =>
  o?.$ref
    ? o.$ref
        .replace('#/', '')
        .split('/')
        .reduce((a: any, k: string) => a[k], spec)
    : o;
const header = (c: Call, name: string) => Object.entries(c.headers).find(([k]) => k.toLowerCase() === name)?.[1];
const seen = new Set<string>();

function assertMatchesSpec(c: Call) {
  const { op, key } = operationOf(c);
  seen.add(key);
  assert.equal(c.path.includes('/partner/v1'), false, `${key}: V2 has no /partner/v1 prefix`);
  if (!Array.isArray(op.security) || op.security.length > 0) assert.ok(header(c, 'x-api-key'), `${key}: x-api-key`);
  for (const p of (op.parameters ?? []).map(resolve).filter((p: any) => p.in === 'header')) {
    const v = header(c, p.name.toLowerCase());
    if (p.required) assert.ok(v, `${key}: required header ${p.name}`);
    if (v && p.schema?.pattern) assert.match(v, new RegExp(p.schema.pattern), `${key}: header ${p.name}`);
  }
  assert.match(header(c, 'x-request-id') ?? '', /^[A-Za-z0-9_.:-]{8,64}$/, `${key}: x-request-id`);
  const rb = op.requestBody?.content?.['application/json']?.schema;
  if (rb) {
    assert.ok(c.body !== undefined, `${key}: the spec requires a body`);
    const ref = rb.$ref?.match(/schemas\/(\w+)$/)?.[1];
    if (ref) schemaCheck(ref, c.body, `${key} body`);
    else {
      const v = ajv.compile({ components: spec.components, ...rb });
      assert.ok(v(c.body), `${key} body does not match the spec: ${JSON.stringify(v.errors?.slice(0, 3))}`);
    }
  }
}

/** A route whose reply is validated against the spec's response schema before it is served. */
function route(key: string, body: unknown, status = 200) {
  const [method, path] = key.split(' ') as [string, string];
  const tmpl = templates.find((x) => x.re.test(path))!.t;
  const resp = spec.paths[tmpl][method.toLowerCase()].responses;
  const schema = (resp[String(status)] ?? resp['200'])?.content?.['application/json']?.schema;
  const ref = schema?.$ref?.match(/schemas\/(\w+)$/)?.[1];
  if (ref) schemaCheck(ref, body, `the ${key} test response`);
  else if (schema) {
    const v = ajv.compile({ components: spec.components, ...schema });
    assert.ok(v(body), `${key} response does not match spec: ${JSON.stringify(v.errors)}`);
  }
  return { status, body };
}

// ── golden responses (V2's own plans and journey quotes, wrapped as the spec says) ─────
const plan = (n: string) => V.plans[n].plan;
const offer = { rank: 1, journey: V.journeys.single.quote, execution: { plan: plan('single_firm') } };
const twoHop = {
  kind: 'two_hop',
  journey: V.journeys.two_hop.quote,
  via: { chain: 'eip155:10', asset: plan('hop1').journey.toAsset },
  execution: { hop1: { plan: plan('hop1') }, hop2Preview: { plan: plan('hop2') } },
};
const view = (nextAction: string, over: Record<string, unknown> = {}) => ({
  journeyId: 'jr_1',
  state: 'ready_to_advance',
  funds: 'with_user_at_intermediate',
  nextAction,
  hop1: { intentId: 'in_1', kind: 'transfer', status: 'settled' },
  hop2: null,
  ...over,
});
const detail = (nextAction: string, next: unknown = null) => ({
  view: view(nextAction),
  journey: V.journeys.two_hop.quote,
  next,
});
const mesh = (() => {
  const p = (source: string, destination: string, route: string, extra: Record<string, unknown> = {}) => ({
    source,
    destination,
    route,
    selectable: route !== 'none',
    rail: route === 'direct' ? 'cctp' : null,
    provenRails: route === 'direct' ? ['cctp'] : [],
    reasons: route === 'journey' ? ['indirect_only'] : route === 'none' ? ['no_edge'] : [],
    ...extra,
  });
  const pairs = [
    p('eip155:8453', 'eip155:10', 'direct'),
    p('eip155:8453', 'eip155:42161', 'journey', { via: 'eip155:1' }),
    p('eip155:10', 'eip155:8453', 'none'),
  ];
  return {
    status: 'reported',
    reason: null,
    mode: 'enforced',
    claim: 'partial',
    membershipRevision: 'rev-1',
    generatedAt: 1_800_000_000,
    counts: { total: 3, direct: 1, reachable: 0, journey: 1, blocked: 1, candidate: 0 },
    blockedByReason: { no_edge: 1 },
    fullDirectComplete: false,
    fullJourneyComplete: false,
    releaseSlice: null,
    pairs,
  };
})();
const basket = {
  basketId: 'bk_1',
  version: 1,
  status: 'planned',
  legs: [{ legId: 'leg-a', state: 'planned', intentId: null, intentStatus: null, nextAction: 'commit' }],
  aggregate: { atomic: false, outcome: 'pending' },
};

let restore = () => {};
afterEach(() => {
  restore();
  planStore.clear();
  twoHopStore.clear();
});
const config = testConfig({ v2BaseUrl: 'https://v2.example', maxTier: 2, apiKey: 'key_test' });
const quoteArgs = (extra: Record<string, unknown> = {}) => ({
  from: { chainId: 8453, token: '0x833589fCd6eDb6E08f4C7C32D4f71b54bdA02913', amount: '100000000', decimals: 6 },
  to: { chainId: 10, token: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85' },
  sender: SENDER,
  ...extra,
});
const hopArgs = () => ({ ...quoteArgs(), to: { chainId: 42161, token: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831' } });

test('single order: quote, commit, report, sign, attach, status all match the spec', async () => {
  const h = installV2Fetch({
    'POST /v2/quote': route('POST /v2/quote', { plans: [offer], alternatives: [], degraded: false }),
    'POST /v2/intents': route('POST /v2/intents', { intentId: 'in_1', kind: 'contract', replayed: false }, 201),
    'POST /v2/intents/in_1/steps': { body: { accepted: true, remaining: [] } },
    'POST /v2/intents/in_1/orders': { status: 202, body: { accepted: true } },
    'POST /v2/intents/in_1/reference': { body: { attached: true } },
    'GET /v2/intents/in_1': { body: { intentId: 'in_1', status: 'created' } },
    'GET /v2/capabilities': { body: {} },
  });
  restore = h.restore;
  const q = (await handleQuoteTransfer(config, quoteArgs())) as any;
  await handleCommitTransfer(config, { planId: q.planId });
  await handleReportStep(config, { intentId: 'in_1', stepId: 'approve-1', txHash: `0x${'ab'.repeat(32)}` });
  await handleSubmitOrder(config, { intentId: 'in_1', signature: '0xabcdef' });
  await handleAttachReference(config, { intentId: 'in_1', reference: 'ref-1' });
  await handleTransferStatus(config, { intentId: 'in_1' });
  await handleCapabilities(config, {});
  h.calls.forEach(assertMatchesSpec);
  assert.equal(h.calls.length, 7);
  // what went out is what the plan and journey were, unchanged
  const commit = h.calls.find((c) => c.path === '/v2/intents')!;
  assert.equal(commit.body.plan.hash, plan('single_firm').hash);
  assert.equal(commit.body.journey.hash, V.journeys.single.quote.hash);
});

test('a quote request carries policy.maxTier and never slippageBps unless the caller set it', async () => {
  const h = installV2Fetch({ 'POST /v2/quote': route('POST /v2/quote', { plans: [offer] }) });
  restore = h.restore;
  await handleQuoteTransfer(config, quoteArgs());
  await handleQuoteTransfer(config, quoteArgs({ slippageBps: 0 }));
  h.calls.forEach(assertMatchesSpec);
  assert.equal('slippageBps' in h.calls[0]!.body, false);
  assert.equal(h.calls[1]!.body.slippageBps, 0);
  const required: string[] = spec.components.schemas.QuoteRequest.required;
  for (const k of required) assert.ok(k in h.calls[0]!.body, `QuoteRequest.${k}`);
});

test('a price-only quote sends no sender or recipient, accepts offers without execution, stores nothing', async () => {
  const priceOffer = { rank: 1, journey: V.journeys.single.quote };
  const h = installV2Fetch({ 'POST /v2/quote': route('POST /v2/quote', { priceOnly: true, plans: [priceOffer] }) });
  restore = h.restore;
  const { sender: _s, recipient: _r, ...priceArgs } = quoteArgs() as Record<string, unknown>;
  const r = (await handlePriceTransfer(config, priceArgs)) as any;
  h.calls.forEach(assertMatchesSpec);
  assert.equal('sender' in h.calls[0]!.body, false);
  assert.equal('recipient' in h.calls[0]!.body, false);
  assert.equal(r.priceOnly, true);
  assert.equal(r.planId, undefined);
  assert.deepEqual(r.terms.minimumOutput, V.journeys.single.quote.minimumOutput);
});

test('a price-only answer with an execution payload or a tampered journey is refused', async () => {
  const { sender: _s, recipient: _r, ...priceArgs } = quoteArgs() as Record<string, unknown>;
  for (const body of [
    { priceOnly: true, plans: [offer] },
    {
      priceOnly: true,
      plans: [
        { rank: 1, journey: { ...V.journeys.single.quote, recipient: '0x2222222222222222222222222222222222222222' } },
      ],
    },
    { plans: [{ rank: 1, journey: V.journeys.single.quote }] },
  ]) {
    const h = installV2Fetch({ 'POST /v2/quote': { body } });
    await assert.rejects(handlePriceTransfer(config, priceArgs), (e: any) => e.code === 'QUOTE_MISMATCH');
    h.restore();
  }
});

test('objective and the journey wallet-swap fields are sent only when set, in the spec shape', async () => {
  const h = installV2Fetch({
    'POST /v2/quote': route('POST /v2/quote', { plans: [offer] }),
    'POST /v2/journeys/quote': route('POST /v2/journeys/quote', { ...twoHop, tail: 'swap' }),
  });
  restore = h.restore;
  await handleQuoteTransfer(config, quoteArgs({ objective: 'fastest' }));
  const j = (await handleJourneyPlan(config, {
    ...hopArgs(),
    connectedEvmAddress: SENDER,
    recipientIsOwnWallet: true,
  })) as any;
  h.calls.forEach(assertMatchesSpec);
  assert.equal(h.calls[0]!.body.objective, 'fastest');
  assert.equal(h.calls[1]!.body.connectedEvmAddress, SENDER);
  assert.equal(h.calls[1]!.body.recipientIsOwnWallet, true);
  assert.equal(j.tail, 'swap');
  assert.ok(j.notes.some((n: string) => /destination chain/.test(n)));
  const plain = installV2Fetch({ 'POST /v2/quote': route('POST /v2/quote', { plans: [offer] }) });
  await handleQuoteTransfer(config, quoteArgs());
  plain.restore();
  assert.equal('objective' in plain.calls[0]!.body, false);
});

test('two-order journey: plan, commit, status, advance, restart, accept match the spec', async () => {
  const h = installV2Fetch({
    'POST /v2/journeys/quote': route('POST /v2/journeys/quote', twoHop),
    'POST /v2/journeys': route('POST /v2/journeys', { journeyId: 'jr_1', hop1IntentId: 'in_1', replayed: false }, 201),
    'GET /v2/journeys/jr_1': route(
      'GET /v2/journeys/jr_1',
      detail('sign_hop2', { intentId: 'in_2', execution: { plan: plan('hop2') } }),
    ),
    'POST /v2/journeys/jr_1/advance': route('POST /v2/journeys/jr_1/advance', {
      ...detail('wait'),
      advance: { busy: false, outcome: { status: 'waiting', detail: null } },
    }),
    'POST /v2/journeys/jr_1/restart-quote': route('POST /v2/journeys/jr_1/restart-quote', { plans: [offer] }),
    'POST /v2/journeys/jr_1/accept-new-terms': route('POST /v2/journeys/jr_1/accept-new-terms', detail('advance')),
  });
  restore = h.restore;
  const p = (await handleJourneyPlan(config, hopArgs())) as any;
  assert.equal(p.kind, 'two_hop');
  await handleJourneyCommit(config, { journeyPlanId: p.journeyPlanId });
  await handleJourneyStatus(config, { journeyId: 'jr_1' });
  await handleJourneyAdvance(config, { journeyId: 'jr_1' });
  const r = (await handleJourneyRestartQuote(config, { journeyId: 'jr_1', slippageBps: 25 })) as any;
  await handleJourneyAcceptNewTerms(config, { journeyId: 'jr_1', planId: r.planId });
  h.calls.forEach(assertMatchesSpec);
  const commit = h.calls.find((c) => c.path === '/v2/journeys')!;
  assert.deepEqual(Object.keys(commit.body).sort(), ['hop1', 'hop2Preview', 'journey', 'sender']);
  assert.equal(commit.body.journey.hash, V.journeys.two_hop.quote.hash);
  const restart = h.calls.find((c) => c.path.endsWith('/restart-quote'))!;
  assert.deepEqual(restart.body, { slippageBps: 25, policy: { maxTier: 2 } });
});

test("journeyPlan understands the spec's direct and none variants", async () => {
  let h = installV2Fetch({
    'POST /v2/journeys/quote': route('POST /v2/journeys/quote', { kind: 'direct', quote: { plans: [offer] } }),
  });
  restore = h.restore;
  assert.equal(((await handleJourneyPlan(config, quoteArgs())) as any).kind, 'direct');
  h.restore();
  for (const code of ['two_hop_second_signature_pending_d11', 'no_eligible_route']) {
    h = installV2Fetch({
      'POST /v2/journeys/quote': route('POST /v2/journeys/quote', {
        kind: 'none',
        code,
        reason: 'r',
        quote: { plans: [] },
      }),
    });
    restore = h.restore;
    const r = (await handleJourneyPlan(config, quoteArgs())) as any;
    assert.equal(r.kind, 'none');
    assert.equal(r.code, code);
    h.restore();
  }
});

test('every nextAction in the spec has guidance for the agent', async () => {
  for (const nextAction of spec.components.schemas.JourneyView.properties.nextAction.enum as string[]) {
    const h = installV2Fetch({ 'GET /v2/journeys/jr_1': route('GET /v2/journeys/jr_1', detail(nextAction)) });
    restore = h.restore;
    const r = (await handleJourneyStatus(config, { journeyId: 'jr_1' })) as any;
    assert.doesNotMatch(r.action, /^nextAction /, `${nextAction} has guidance`);
    h.restore();
  }
});

test('basket: plan, begin, commit, steps, requote, cancel, progress match the spec', async () => {
  const h = installV2Fetch({
    'POST /v2/baskets': { status: 201, body: basket },
    'GET /v2/baskets/bk_1': { body: basket },
    'POST /v2/baskets/bk_1/begin': { body: basket },
    'POST /v2/baskets/bk_1/cancel': { body: basket },
    'POST /v2/baskets/bk_1/legs/leg-a/commit': { body: { intentId: 'in_leg', replayed: false } },
    'GET /v2/baskets/bk_1/legs/leg-a/steps': {
      body: {
        basketId: 'bk_1',
        legId: 'leg-a',
        intentId: 'in_leg',
        execution: { plan: plan('single_firm') },
        walletSteps: ['approve-1'],
      },
    },
    'POST /v2/baskets/bk_1/legs/leg-a/requote': { body: basket },
  });
  restore = h.restore;
  await handlePlanBasket(config, {
    sender: SENDER,
    idempotencyKey: 'basket-plan-0001',
    legs: [{ legId: 'leg-a', from: quoteArgs().from, to: quoteArgs().to }],
  });
  await handleBeginBasket(config, { basketId: 'bk_1', expectedVersion: 1, idempotencyKey: 'basket-begin-0001' });
  await handleCommitBasketLeg(config, { basketId: 'bk_1', legId: 'leg-a' });
  await handleBasketLegSteps(config, { basketId: 'bk_1', legId: 'leg-a' });
  await handleRequoteBasketLeg(config, { basketId: 'bk_1', legId: 'leg-a', expectedVersion: 1 });
  await handleCancelBasket(config, { basketId: 'bk_1' });
  await handleBasketProgress(config, { basketId: 'bk_1' });
  h.calls.forEach(assertMatchesSpec);
});

test("mesh: a spec-shaped view is accepted; the vocabularies equal the spec's", async () => {
  const h = installV2Fetch({ 'GET /v2/capabilities/mesh': route('GET /v2/capabilities/mesh', mesh) });
  restore = h.restore;
  const r = (await handleMeshCoverage(config, {})) as any;
  assert.equal(r.claim, 'partial');
  assert.equal(r.anyToAny, false);
  h.calls.forEach(assertMatchesSpec);
  const pair = spec.components.schemas.MeshView.properties.pairs.items.properties;
  assert.deepEqual([...MESH_BLOCKED_REASONS].sort(), [...pair.reasons.items.enum].sort());
  assert.deepEqual([...MESH_RAILS].sort(), [...pair.provenRails.items.enum].sort());
});

test('golden journey quotes and plans satisfy the spec schemas', () => {
  for (const [name, v] of Object.entries<any>(V.journeys)) schemaCheck('JourneyQuote', v.quote, `journey ${name}`);
  schemaCheck('MeshView', mesh, 'mesh');
});

test('quote responses preserve withheld, minimum-input, gas and diagnostic fields', async () => {
  const amount = { asset: plan('single_firm').journey.from.asset, amount: '5250000', decimals: 6 };
  const body = {
    plans: [offer],
    withheld: [
      { rank: 2, journey: offer.journey, executableByApiKey: false, label: 'warning' },
      { ...offer, executableByApiKey: false },
    ],
    belowMinimum: [{ rail: 'cctp', cap: 'relayer', feeBps: 210, capBps: 150, fee: amount, minimumInput: amount }],
    gasTopUp: { reason: 'destination gas', plan: offer },
    diagnostics: { bindFailures: [{ rail: 'cctp', code: 'NO_BIND' }] },
  };
  const h = installV2Fetch({ 'POST /v2/quote': route('POST /v2/quote', body) });
  restore = h.restore;
  const result = await handleQuoteTransfer(config, quoteArgs());
  assert.equal(result.withheld[0]!.planId, null);
  assert.deepEqual(result.belowMinimum[0]!.minimumInput, amount);
  h.calls.forEach(assertMatchesSpec);
});

test('economic consent matches the intents contract and leaves the quote untouched', async () => {
  const p = plan('single_firm');
  const j = {
    ...offer.journey,
    assessment: {
      ...offer.journey.assessment,
      status: 'warning',
      label: 'Review',
      reason: 'Value loss',
      reasons: [],
      policyVersion: 'p-2026-11',
      policyApproved: false,
      executableByApiKey: false,
      waived: false,
    },
  };
  const id = planStore.put(p, j, SENDER);
  const h = installV2Fetch({
    'POST /v2/intents': route('POST /v2/intents', { intentId: 'in_1', kind: 'contract', replayed: false }, 201),
  });
  restore = h.restore;
  await handleCommitTransfer(config, { planId: id, acceptEconomicStatus: 'warning' });
  h.calls.forEach(assertMatchesSpec);
  assert.deepEqual(h.calls[0]!.body.humanAcceptance, { status: 'warning', policyVersion: 'p-2026-11' });
});

test('every error code in the spec is carried through; the never-retry codes stay non-retryable', () => {
  const codes: string[] = spec.components.schemas.Error.properties.error.properties.code.enum;
  const never = new Set([
    'QUOTE_MISMATCH',
    'INVALID_SLIPPAGE',
    'REQUOTE_REQUIRED',
    'POLICY_DENIED',
    'UNKNOWN_MODULE',
    'UNKNOWN_VERSION',
    'UNKNOWN_ACTION',
    'SCOPE_MISSING',
    'MODULE_NOT_ENABLED',
    'KILL_SWITCH_OFF',
  ]);
  for (const c of [
    'SOLANA_TX_MODIFIED',
    'SOLANA_INSUFFICIENT_BALANCE',
    'COMPOSITION_MISMATCH',
    'COMPOSITION_PRIMARY_NOT_ALLOWED',
    'BRIDGE_WEBHOOK_SIGNATURE_INVALID',
    'RAMP_BODY_TOO_LARGE',
    'RAMP_SIGNATURE_INVALID',
    'RAMP_ACTION_MISMATCH',
    'RAMP_PAYLOAD_MISMATCH',
    'RAMP_ACTION_EXPIRED',
    'RAMP_NONCE_REUSED',
    'RAMP_GRANT_REQUIRED',
    'RAMP_GRANT_LIMIT',
    'RAMP_LEG2_INTENT_INVALID',
    'RAMP_AGENT_AUTHORITY_INVALID',
  ])
    never.add(c);
  for (const code of codes) {
    const e = classifyV2(new V2ApiError(400, code, 'm', true));
    assert.equal(e.code, code);
    assert.equal(e.retryable, !never.has(code), `${code} retryable`);
  }
  for (const c of [
    'SOLANA_TX_MODIFIED',
    'SOLANA_INSUFFICIENT_BALANCE',
    'SOLANA_SUBMIT_FAILED',
    'COMPOSITION_MISMATCH',
    'COMPOSITION_PRIMARY_NOT_ALLOWED',
    'BRIDGE_WEBHOOK_SIGNATURE_INVALID',
    'RAMP_BODY_TOO_LARGE',
  ])
    assert.ok(codes.includes(c), `${c} is a code the spec knows`);
});

test('every POLICY_DENIED details.code the spec lists gets specific recovery text', () => {
  const desc: string = spec.components.schemas.Error.properties.error.properties.details.description;
  const subs = [...desc.matchAll(/`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`/g)]
    .map((m) => m[1]!)
    .filter((s) => /^(agent_opt_in_|two_hop_|first_hop_|legs_|not_a_|preview_|terms_)/.test(s));
  assert.ok(subs.length >= 12, `found ${subs.length} detail codes in the spec`);
  const generic = classifyV2(new V2ApiError(403, 'POLICY_DENIED', 'm', false, { code: 'something_new' })).hint;
  for (const s of new Set(subs)) {
    const hint = classifyV2(new V2ApiError(403, 'POLICY_DENIED', 'm', false, { code: s })).hint;
    assert.ok(hint && hint !== generic, `${s} has its own recovery text`);
  }
});

test('Solana submission matches the contract', async () => {
  const h = installV2Fetch({
    'POST /v2/intents/in_1/solana': route('POST /v2/intents/in_1/solana', { signature: 'sig-1', replayed: false }),
  });
  restore = h.restore;
  await handleSubmitSolanaTransaction(config, { intentId: 'in_1', signedTransaction: 'AQID' });
  h.calls.forEach(assertMatchesSpec);
});

test('composition commit and status match the external contract', async () => {
  const p = samplePlan(),
    g = samplePlan({ id: 'gas', compiled: { rail: 'gaszip', shape: 'A' } });
  const planId = planStore.put(p, sampleJourney(p), SENDER, undefined, { role: 'primary', quoteBatch: 'contract' });
  const gasPlanId = planStore.put(g, sampleJourney(g), SENDER, undefined, { role: 'gasTopUp', quoteBatch: 'contract' });
  const h = installV2Fetch({
    'POST /v2/compositions': route(
      'POST /v2/compositions',
      { compositionId: 'c-1', replayed: false, primary: { intentId: 'i', kind: 'contract', replayed: false } },
      201,
    ),
    'GET /v2/compositions/c-1': route('GET /v2/compositions/c-1', {
      compositionId: 'c-1',
      state: 'in_progress',
      primary: {},
      gas: 'requote-required',
    }),
  });
  restore = h.restore;
  await handleCommitTransferWithGas(config, { planId, gasPlanId });
  await handleCompositionStatus(config, { compositionId: 'c-1' });
  h.calls.forEach(assertMatchesSpec);
});

test('wallet scan and liquidation use spec operations and response schemas', async () => {
  const scan = { wallet: SENDER, chains: [{ chainId: 8453, error: 'rpc-unavailable', balances: [] }] };
  const h = installV2Fetch({
    'POST /v2/wallet/scan': route('POST /v2/wallet/scan', scan),
    'POST /v2/wallet/liquidate/quote': route('POST /v2/wallet/liquidate/quote', {
      scan,
      basket: null,
      skipped: [{ asset: 'a', reason: 'dust' }],
    }),
  });
  restore = h.restore;
  const a = { wallet: SENDER, tokensByChain: { '8453': [SENDER] } };
  await handleScanBalances(config, a);
  await handleQuoteLiquidation(config, { ...a, target: SENDER, idempotencyKey: 'liquidation-1234' });
  h.calls.forEach(assertMatchesSpec);
});

test('the Solana balance read uses its spec operation and response schema', async () => {
  const asset = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501';
  const h = installV2Fetch({
    'POST /v2/wallet/solana-balance': route('POST /v2/wallet/solana-balance', {
      asset,
      amount: '1500000',
      decimals: 9,
    }),
  });
  restore = h.restore;
  const r = await handleSolanaBalance(config, { wallet: 'So11111111111111111111111111111111111111112', asset });
  assert.deepEqual(r, { asset, amount: '1500000', decimals: 9 });
  await assert.rejects(handleSolanaBalance(config, { wallet: SENDER, asset }), /INVALID_ARGUMENTS|pattern/);
  h.calls.forEach(assertMatchesSpec);
});

const RAMP_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
test('every ramp operation matches its path and signed request contract', async () => {
  const routes = Object.fromEntries(
    Object.values(RAMP_OPERATIONS).map((op) => {
      const key = `${op.method} ${op.path(RAMP_ID)}`;
      return [key, route(key, { ok: true })];
    }),
  );
  const h = installV2Fetch({
    ...routes,
    'GET /v2/ramp/capabilities': route('GET /v2/ramp/capabilities', { enabled: true }),
  });
  restore = h.restore;
  await handleRampCapabilities(config, {});
  for (const operation of Object.keys(RAMP_OPERATIONS) as RampOperation[]) {
    const p = await handleRampPrepareAction(config, {
      operation,
      wallet: SENDER,
      chainId: 8453,
      payload: { fiatCurrency: 'USD', fiatRail: 'ACH', expiresAt: new Date(Date.now() + 86400000).toISOString() },
      resourceId: RAMP_ID,
    });
    await handleRampSubmitAction(config, {
      rampActionId: p.rampActionId,
      signature: '0xab',
      idempotencyKey: 'ramp-contract-1234',
    });
  }
  const signed = spec.paths['/v2/ramp/profile'].post.requestBody.content['application/json'].schema;
  const validate = ajv.compile({ components: spec.components, ...signed });
  for (const c of h.calls) {
    assertMatchesSpec(c);
    if (c.method === 'GET' && c.path !== '/v2/ramp/capabilities') {
      const payload: unknown = JSON.parse(new URL(c.url).searchParams.get('payload')!);
      assert.ok(validate(payload), JSON.stringify(validate.errors));
    }
  }
  rampActionStore.clear();
});

test('operational reads match tenant-scoped contract paths', async () => {
  const h = installV2Fetch({
    'GET /v2/analytics/overview': route('GET /v2/analytics/overview', {}),
    'GET /v2/dashboard/summary': route('GET /v2/dashboard/summary', {}),
    'GET /v2/capabilities/corridors': route('GET /v2/capabilities/corridors', {}),
  });
  restore = h.restore;
  await handleAnalyticsOverview(config, { sinceSec: 0 });
  await handleDashboardSummary(config, { untilSec: 100 });
  await handleCorridors(config, {});
  h.calls.forEach(assertMatchesSpec);
});

test('all webhook management paths match the contract without returning secrets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'empx-contract-secret-'));
  const h = installV2Fetch({
    'POST /v2/webhooks': route('POST /v2/webhooks', { id: 'hook-1', secret: 'whsec-contract' }, 201),
    'GET /v2/webhooks': route('GET /v2/webhooks', { webhooks: [] }),
    'DELETE /v2/webhooks/hook-1': route('DELETE /v2/webhooks/hook-1', { disabled: true }),
    'POST /v2/webhooks/hook-1/rotate': route('POST /v2/webhooks/hook-1/rotate', { secret: 'whsec-rotated' }),
    'POST /v2/webhooks/hook-1/retire': route('POST /v2/webhooks/hook-1/retire', { retired: true }),
  });
  restore = h.restore;
  try {
    const c = { ...config, secretsDir: dir };
    await handleRegisterWebhook(c, { url: 'https://hooks.example/status' });
    await handleListWebhooks(c, {});
    await handleRotateWebhookSecret(c, { webhookId: 'hook-1' });
    await handleRetireWebhookSecret(c, { webhookId: 'hook-1' });
    await handleDisableWebhook(c, { webhookId: 'hook-1' });
    h.calls.forEach(assertMatchesSpec);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the spec's V2 operations are either covered by a tool or on the known not-exposed list", () => {
  const all = Object.entries<any>(spec.paths).flatMap(([t, ops]) =>
    Object.keys(ops)
      .filter((m) => /^(get|post|delete|put|patch)$/.test(m))
      .map((m) => `${m.toUpperCase()} ${t}`),
  );
  const notExposed = new Set(['GET /health', 'POST /v2/ramp/webhooks/bridge']);
  const uncovered = all.filter((k) => !seen.has(k));
  assert.deepEqual(uncovered.sort(), [...notExposed].sort());
});

test('the contract checks themselves bite', () => {
  assert.throws(() => schemaCheck('JourneyQuote', { ...V.journeys.single.quote, version: 2 }, 'x'), /JourneyQuote/);
  assert.throws(
    () =>
      schemaCheck(
        'QuoteRequest',
        { from: { asset: 'a', amount: '1', decimals: 6 }, toAsset: 'b', sender: 's', recipient: 'r' },
        'x',
      ),
    /QuoteRequest/,
  );
  const call = (headers: Record<string, string>, path = '/v2/intents'): Call => ({
    url: `https://v2.example${path}`,
    path,
    method: 'POST',
    headers: { 'x-api-key': 'k', 'x-request-id': 'req-12345678', ...headers },
    body: { plan: {}, journey: V.journeys.single.quote, sender: SENDER },
  });
  assert.throws(() => assertMatchesSpec(call({})), /required header idempotency-key/);
  assert.throws(() => assertMatchesSpec(call({ 'Idempotency-Key': 'short' })), /idempotency-key/);
  assert.throws(
    () => assertMatchesSpec(call({ 'Idempotency-Key': 'commit-0000001' }, '/partner/v1/quote')),
    /not a path in the spec/,
  );
  assert.doesNotThrow(() => assertMatchesSpec(call({ 'Idempotency-Key': 'commit-0000001' })));
});
