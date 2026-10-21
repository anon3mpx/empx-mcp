import assert from 'node:assert/strict';
import test, { beforeEach, afterEach } from 'node:test';

import { handleQuoteTransfer, handleCommitTransfer, handleSubmitOrder, handleReportStep } from './v2Transfer.js';
import { planStore } from '../v2/planStore.js';
import { sampleJourney, samplePlan, wireOffer, SENDER, USDC_BASE, USDC_OP, NOW } from '../v2/testFixtures.js';
import { toToolError } from '../errors.js';
import { testConfig } from '../testUtils.js';

interface Call { url: string; method: string; headers: Record<string, string>; body?: any }
let calls: Call[];
let respond: (c: Call) => { status?: number; body: unknown; headers?: Record<string, string> };
const realFetch = globalThis.fetch;
const realNow = Date.now;

beforeEach(() => {
  calls = [];
  planStore.clear();
  Date.now = () => (NOW - 100) * 1000;
  respond = () => ({ body: {} });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const c: Call = {
      url: String(input), method: String(init?.method), headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(c);
    const r = respond(c);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...r.headers } });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; Date.now = realNow; });

const config = testConfig({ apiMode: 'v2', v2BaseUrl: 'https://v2.example/', maxTier: 2, apiKey: 'key_test' });
const args = (extra: Record<string, unknown> = {}) => ({
  from: { chainId: 8453, token: '0x833589fCd6eDb6E08f4C7C32D4f71b54bdA02913', amount: '100000000', decimals: 6 },
  to: { chainId: 10, token: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85' },
  sender: SENDER,
  ...extra,
});
const quoteBody = (...plans: ReturnType<typeof samplePlan>[]) => ({
  plans: plans.map((p, i) => wireOffer(p, i + 1)), alternatives: [], degraded: false,
});

test('quote request: no /partner/v1 prefix, V2 headers, CAIP ids, policy from config', async () => {
  respond = () => ({ body: quoteBody(samplePlan()) });
  await handleQuoteTransfer(config, args());
  const c = calls[0]!;
  assert.equal(c.url, 'https://v2.example/v2/quote');
  assert.equal(c.method, 'POST');
  assert.equal(c.headers['x-api-key'], 'key_test');
  assert.match(c.headers['x-request-id']!, /^[A-Za-z0-9_.:-]{8,64}$/);
  assert.equal(c.headers['Idempotency-Key'], undefined);
  assert.equal(c.body.from.asset, USDC_BASE);
  assert.equal(c.body.toAsset, USDC_OP);
  assert.equal(c.body.recipient, SENDER);
  assert.deepEqual(c.body.policy, { maxTier: 2 });
});

test('an omitted slippageBps is ABSENT from the request body', async () => {
  respond = () => ({ body: quoteBody(samplePlan()) });
  await handleQuoteTransfer(config, args());
  assert.equal('slippageBps' in calls[0]!.body, false);
});

test('a caller-set slippageBps is passed through unchanged, including 0', async () => {
  respond = () => ({ body: quoteBody(samplePlan()) });
  await handleQuoteTransfer(config, args({ slippageBps: 0 }));
  assert.equal(calls[0]!.body.slippageBps, 0);
  await handleQuoteTransfer(config, args({ slippageBps: 75 }));
  assert.equal(calls[1]!.body.slippageBps, 75);
});

test('the result always shows minimumOutput and slippage.origin, and flags a server default', async () => {
  respond = () => ({ body: quoteBody(samplePlan()) });
  const r = await handleQuoteTransfer(config, args()) as any;
  assert.equal(r.terms.minimumOutput.amount, '99000000');
  assert.deepEqual(r.terms.slippage, { toleranceBps: 50, origin: 'default' });
  assert.equal(r.journey.slippage.origin, 'default');
  assert.match(r.notes[0], /default of 50 bps/);
  assert.match(r.planId, /^pl_/);
});

test('an estimate-only route says there is no enforced minimum', async () => {
  const p = samplePlan({
    amounts: { quoted: { asset: USDC_OP, amount: '99500000', decimals: 6 }, minimum: null },
    delivers: { asset: USDC_OP, minAmount: null, isRequested: true },
    guarantee: { tier: 1, assumptions: ['x'], settlementGuarantee: 'contract', output: 'estimate_only' },
  });
  respond = () => ({ body: quoteBody(p) });
  const r = await handleQuoteTransfer(config, args()) as any;
  assert.equal(r.terms.minimumOutput, null);
  assert.match(r.notes.join(' '), /NO enforced minimum/);
});

test('alternatives each get their own stored planId; tier above EMPX_MAX_TIER is dropped', async () => {
  const a = samplePlan();
  const b = samplePlan({ id: 'plan-b', compiled: { rail: 'ccip', shape: 'A' } });
  const c = samplePlan({ id: 'plan-c', guarantee: { tier: 3, assumptions: ['y'], settlementGuarantee: 'custody', output: 'firm_minimum' } });
  respond = () => ({ body: quoteBody(a, b, c) });
  const r = await handleQuoteTransfer(config, args()) as any;
  assert.equal(r.alternatives.length, 1);
  assert.equal(r.alternatives[0].rail, 'ccip');
  assert.ok(planStore.get(r.planId));
  assert.ok(planStore.get(r.alternatives[0].planId));
});

test('every route above EMPX_MAX_TIER is a typed refusal', async () => {
  const c = samplePlan({ guarantee: { tier: 3, assumptions: ['y'], settlementGuarantee: 'custody', output: 'firm_minimum' } });
  respond = () => ({ body: quoteBody(c) });
  await assert.rejects(handleQuoteTransfer(config, args()), (e) => toToolError(e).code === 'TIER_ABOVE_MAX');
});

test('no offers is NO_ROUTE and names substitutes without committing one', async () => {
  respond = () => ({ body: { plans: [], substitutes: [{ asset: USDC_BASE, plans: [wireOffer(samplePlan())] }] } });
  await assert.rejects(handleQuoteTransfer(config, args()), (e) => {
    const t = toToolError(e);
    return t.code === 'NO_ROUTE' && /substitute/.test(t.message);
  });
  assert.equal(calls.length, 1);
});

test('a journey that is not what its plan determines is refused at quote time (QUOTE_MISMATCH)', async () => {
  const p = samplePlan();
  const offer = wireOffer(p);
  offer.journey = { ...offer.journey, expectedOutput: { ...offer.journey.expectedOutput, amount: '999999999' } };
  respond = () => ({ body: { plans: [offer] } });
  await assert.rejects(handleQuoteTransfer(config, args()), (e) => toToolError(e).code === 'QUOTE_MISMATCH');
  assert.equal(planStore.get(`pl_${p.hash.slice(0, 24)}`), undefined);
});

test('a plan whose hash does not match is refused at quote time (INVALID_PLAN)', async () => {
  const p = samplePlan();
  const offer = wireOffer({ ...p, expiresAt: p.expiresAt + 1 });
  respond = () => ({ body: { plans: [offer] } });
  await assert.rejects(handleQuoteTransfer(config, args()), (e) => toToolError(e).code === 'INVALID_PLAN');
});

test('commit sends {plan, journey, sender} to POST /v2/intents exactly as quoted', async () => {
  const p = samplePlan();
  respond = (c) => c.url.endsWith('/v2/quote')
    ? { body: quoteBody(p) }
    : { status: 201, body: { intentId: 'int_123', kind: 'contract', replayed: false } };
  const q = await handleQuoteTransfer(config, args()) as any;
  const c = await handleCommitTransfer(config, { planId: q.planId }) as any;

  const post = calls[1]!;
  assert.equal(post.url, 'https://v2.example/v2/intents');
  assert.deepEqual(post.body, { plan: p, journey: sampleJourney(p), sender: SENDER });
  assert.match(post.headers['Idempotency-Key']!, /^commit-[0-9a-f]{32}$/);
  assert.equal(c.intentId, 'int_123');
  assert.equal(c.terms.minimumOutput.amount, '99000000');
  assert.equal(c.executionPlan.steps[0].type, 'approve');
  assert.equal(c.executionPlan.intentId, 'int_123');
});

test('commit honours a caller idempotencyKey and rejects a malformed one before any call', async () => {
  const p = samplePlan();
  respond = (c) => c.url.endsWith('/v2/quote') ? { body: quoteBody(p) } : { body: { intentId: 'i', kind: 'contract', replayed: true } };
  const q = await handleQuoteTransfer(config, args()) as any;
  await handleCommitTransfer(config, { planId: q.planId, idempotencyKey: 'my-key-12345' });
  assert.equal(calls[1]!.headers['Idempotency-Key'], 'my-key-12345');
  const before = calls.length;
  await assert.rejects(handleCommitTransfer(config, { planId: q.planId, idempotencyKey: 'bad key' }), /idempotencyKey/);
  assert.equal(calls.length, before);
});

test('commit refuses an unknown or expired plan without calling the API', async () => {
  await assert.rejects(handleCommitTransfer(config, { planId: 'pl_nope' }), (e) => toToolError(e).code === 'UNKNOWN_PLAN');
  const p = samplePlan();
  respond = () => ({ body: quoteBody(p) });
  const q = await handleQuoteTransfer(config, args()) as any;
  Date.now = () => (NOW + 700) * 1000;
  await assert.rejects(handleCommitTransfer(config, { planId: q.planId }), (e) => toToolError(e).code === 'UNKNOWN_PLAN');
  assert.equal(calls.length, 1);
});

test('a server QUOTE_MISMATCH on commit is non-retryable and tells the agent to requote', async () => {
  const p = samplePlan();
  respond = (c) => c.url.endsWith('/v2/quote')
    ? { body: quoteBody(p) }
    : { status: 400, body: { error: { code: 'QUOTE_MISMATCH', message: 'journey differs', retryable: true } }, headers: { 'x-request-id': 'srv-req-0001' } };
  const q = await handleQuoteTransfer(config, args()) as any;
  await assert.rejects(handleCommitTransfer(config, { planId: q.planId }), (e) => {
    const t = toToolError(e, 'commitTransfer');
    return t.code === 'QUOTE_MISMATCH' && !t.retryable && /Quote again/.test(t.hint ?? '') && t.requestId === 'srv-req-0001';
  });
});

test('submitOrder sends only the signature with a required Idempotency-Key; reportStep hits /steps', async () => {
  respond = () => ({ status: 202, body: { state: 'accepted' } });
  await handleSubmitOrder(config, { intentId: 'int_9', signature: '0xabcd' });
  assert.equal(calls[0]!.url, 'https://v2.example/v2/intents/int_9/orders');
  assert.deepEqual(calls[0]!.body, { signature: '0xabcd' });
  assert.match(calls[0]!.headers['Idempotency-Key']!, /^order-[0-9a-f]{32}$/);

  respond = () => ({ body: { accepted: true, remaining: [] } });
  await handleReportStep(config, { intentId: 'int_9', stepId: 'approve-1', txHash: `0x${'ab'.repeat(32)}` });
  assert.equal(calls[1]!.url, 'https://v2.example/v2/intents/int_9/steps');
  assert.deepEqual(calls[1]!.body, { stepId: 'approve-1', txHash: `0x${'ab'.repeat(32)}` });
});

test('a non-JSON 404 is ENDPOINT_NOT_AVAILABLE, not a crash', async () => {
  globalThis.fetch = (async () => new Response('<html>nope</html>', { status: 404 })) as typeof fetch;
  await assert.rejects(handleSubmitOrder(config, { intentId: 'i', signature: '0x01' }), (e) => toToolError(e).code === 'ENDPOINT_NOT_AVAILABLE');
});

test('without EMPX_V2_API_URL the V2 client refuses to build a URL (no hardcoded host)', async () => {
  await assert.rejects(handleQuoteTransfer(testConfig({ apiMode: 'v2', maxTier: 1 }), args()), (e) => toToolError(e).code === 'V2_NOT_CONFIGURED');
  assert.equal(calls.length, 0);
});
