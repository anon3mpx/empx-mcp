import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { beforeEach, afterEach } from 'node:test';

import {
  handleQuoteTransfer,
  handleCommitTransfer,
  handleSubmitOrder,
  handleReportStep,
  handleSubmitSolanaTransaction,
} from './v2Transfer.js';
import { planStore } from '../../v2/domain/planStore.js';
import { sampleJourney, samplePlan, wireOffer, SENDER, USDC_BASE, USDC_OP, NOW } from '../../v2/testFixtures.js';
import { toToolError } from '../../runtime/errors.js';
import { testConfig } from '../../test/testUtils.js';
import { handleTransferStatus } from './v2Transfer.js';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: any;
}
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
      url: String(input),
      method: String(init?.method),
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(c);
    const r = respond(c);
    return new Response(JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: { 'content-type': 'application/json', ...r.headers },
    });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  Date.now = realNow;
});

const config = testConfig({ v2BaseUrl: 'https://v2.example/', maxTier: 2, apiKey: 'key_test' });
const args = (extra: Record<string, unknown> = {}) => ({
  from: { chainId: 8453, token: '0x833589fCd6eDb6E08f4C7C32D4f71b54bdA02913', amount: '100000000', decimals: 6 },
  to: { chainId: 10, token: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85' },
  sender: SENDER,
  ...extra,
});
const quoteBody = (...plans: ReturnType<typeof samplePlan>[]) => ({
  plans: plans.map((p, i) => wireOffer(p, i + 1)),
  alternatives: [],
  degraded: false,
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
  const r = (await handleQuoteTransfer(config, args())) as any;
  assert.equal(r.terms.minimumOutput.amount, '99000000');
  assert.deepEqual(r.terms.display, { input: '100', expectedOutput: '99.5', minimumOutput: '99' });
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
  const r = (await handleQuoteTransfer(config, args())) as any;
  assert.equal(r.terms.minimumOutput, null);
  assert.match(r.notes.join(' '), /NO enforced minimum/);
});

test('a firm-minimum route with a fallback says what the recipient gets if the last step fails', async () => {
  const fallback = { asset: USDC_BASE, minAmount: '50000000' };
  const p = samplePlan({ delivers: { asset: USDC_OP, minAmount: '99000000', isRequested: true, fallback } });
  respond = () => ({ body: quoteBody(p) });
  const r = (await handleQuoteTransfer(config, args())) as any;
  assert.notEqual(r.terms.minimumOutput, null);
  const note = r.notes.find((n: string) => n.includes('50000000'));
  assert.ok(note, 'a fallback note is shown');
  assert.match(note, new RegExp(USDC_BASE));
  assert.doesNotMatch(r.notes.join(' '), /NO enforced minimum/);
});

test('alternatives each get their own stored planId; tier above EMPX_MAX_TIER is dropped', async () => {
  const a = samplePlan();
  const b = samplePlan({ id: 'plan-b', compiled: { rail: 'ccip', shape: 'A' } });
  const c = samplePlan({
    id: 'plan-c',
    guarantee: { tier: 3, assumptions: ['y'], settlementGuarantee: 'custody', output: 'firm_minimum' },
  });
  respond = () => ({ body: quoteBody(a, b, c) });
  const r = (await handleQuoteTransfer(config, args())) as any;
  assert.equal(r.alternatives.length, 1);
  assert.equal(r.alternatives[0].rail, 'ccip');
  assert.ok(planStore.get(r.planId));
  assert.ok(planStore.get(r.alternatives[0].planId));
});

test('every route above EMPX_MAX_TIER is a typed refusal', async () => {
  const c = samplePlan({
    guarantee: { tier: 3, assumptions: ['y'], settlementGuarantee: 'custody', output: 'firm_minimum' },
  });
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
  respond = (c) =>
    c.url.endsWith('/v2/quote')
      ? { body: quoteBody(p) }
      : { status: 201, body: { intentId: 'int_123', kind: 'contract', replayed: false } };
  const q = (await handleQuoteTransfer(config, args())) as any;
  const c = (await handleCommitTransfer(config, { planId: q.planId })) as any;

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
  respond = (c) =>
    c.url.endsWith('/v2/quote')
      ? { body: quoteBody(p) }
      : { body: { intentId: 'i', kind: 'contract', replayed: true } };
  const q = (await handleQuoteTransfer(config, args())) as any;
  await handleCommitTransfer(config, { planId: q.planId, idempotencyKey: 'my-key-12345' });
  assert.equal(calls[1]!.headers['Idempotency-Key'], 'my-key-12345');
  const before = calls.length;
  await assert.rejects(handleCommitTransfer(config, { planId: q.planId, idempotencyKey: 'bad key' }), /idempotencyKey/);
  assert.equal(calls.length, before);
});

test('commit refuses an unknown or expired plan without calling the API', async () => {
  await assert.rejects(
    handleCommitTransfer(config, { planId: 'pl_nope' }),
    (e) => toToolError(e).code === 'UNKNOWN_PLAN',
  );
  const p = samplePlan();
  respond = () => ({ body: quoteBody(p) });
  const q = (await handleQuoteTransfer(config, args())) as any;
  Date.now = () => (NOW + 700) * 1000;
  await assert.rejects(
    handleCommitTransfer(config, { planId: q.planId }),
    (e) => toToolError(e).code === 'UNKNOWN_PLAN',
  );
  assert.equal(calls.length, 1);
});

test('a server QUOTE_MISMATCH on commit is non-retryable and tells the agent to requote', async () => {
  const p = samplePlan();
  respond = (c) =>
    c.url.endsWith('/v2/quote')
      ? { body: quoteBody(p) }
      : {
          status: 400,
          body: { error: { code: 'QUOTE_MISMATCH', message: 'journey differs', retryable: true } },
          headers: { 'x-request-id': 'srv-req-0001' },
        };
  const q = (await handleQuoteTransfer(config, args())) as any;
  await assert.rejects(handleCommitTransfer(config, { planId: q.planId }), (e) => {
    const t = toToolError(e, 'commitTransfer');
    return (
      t.code === 'QUOTE_MISMATCH' && !t.retryable && /Quote again/.test(t.hint ?? '') && t.requestId === 'srv-req-0001'
    );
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
  await assert.rejects(
    handleSubmitOrder(config, { intentId: 'i', signature: '0x01' }),
    (e) => toToolError(e).code === 'ENDPOINT_NOT_AVAILABLE',
  );
});

test('without EMPX_V2_API_URL the V2 client refuses to build a URL (no hardcoded host)', async () => {
  await assert.rejects(
    handleQuoteTransfer(testConfig({ maxTier: 1 }), args()),
    (e) => toToolError(e).code === 'V2_NOT_CONFIGURED',
  );
  assert.equal(calls.length, 0);
});

test('withheld offers without execution are listed and not stored', async () => {
  respond = () => ({
    body: {
      ...quoteBody(samplePlan()),
      withheld: [{ rank: 2, journey: sampleJourney(samplePlan()), executableByApiKey: false, label: 'warning' }],
    },
  });
  const r = await handleQuoteTransfer(config, args());
  assert.equal(r.withheld[0]!.planId, null);
  assert.equal(r.withheld[0]!.label, 'warning');
});
test('withheld plans are stored even when they are the only offers', async () => {
  const withheld = [{ ...wireOffer(samplePlan()), executableByApiKey: false, label: 'warning' }];
  respond = () => ({ body: { ...quoteBody(samplePlan()), withheld } });
  const r = await handleQuoteTransfer(config, args());
  assert.equal(planStore.get(r.withheld[0]!.planId!)?.withheld, true);
  respond = () => ({ body: { plans: [], withheld } });
  await assert.rejects(handleQuoteTransfer(config, args()), (e) => {
    const t = toToolError(e);
    return (
      t.code === 'ECONOMIC_REVIEW_REQUIRED' &&
      /1/.test(t.message) &&
      /acceptEconomicStatus/.test(t.hint ?? '') &&
      /pl_/.test(t.message)
    );
  });
});
test('belowMinimum and bind failures are surfaced', async () => {
  const minimumInput = { asset: USDC_BASE, amount: '5250000', decimals: 6 };
  const belowMinimum = [{ rail: 'cctp', cap: 'relayer', feeBps: 210, capBps: 150, fee: minimumInput, minimumInput }];
  const bindFailures = [{ rail: 'cctp', code: 'NO_BIND', findings: ['unavailable'] }];
  respond = () => ({ body: { ...quoteBody(samplePlan()), belowMinimum, diagnostics: { bindFailures } } });
  const r = await handleQuoteTransfer(config, args());
  assert.deepEqual(r.belowMinimum[0]!.minimumInput, minimumInput);
  assert.match(r.notes!.join(' '), /at least 5.25/);
  assert.deepEqual(r.bindFailures, bindFailures);
});
test('gas top-up is checked and stored separately in the same quote batch', async () => {
  const p = samplePlan({ id: 'gas', compiled: { rail: 'gaszip', shape: 'A' } });
  respond = () => ({
    body: { ...quoteBody(samplePlan()), gasTopUp: { reason: 'destination gas', plan: wireOffer(p) } },
  });
  const r = await handleQuoteTransfer(config, args());
  assert.equal(planStore.get(r.gasTopUp!.planId)?.role, 'gasTopUp');
  assert.equal(planStore.get(r.gasTopUp!.planId)?.quoteBatch, planStore.get(r.planId)?.quoteBatch);
  const firstId = r.planId;
  const next = await handleQuoteTransfer(config, args());
  assert.notEqual(planStore.get(firstId)?.quoteBatch, planStore.get(next.planId)?.quoteBatch);
  respond = () => ({
    body: { ...quoteBody(samplePlan()), gasTopUp: { reason: 'gas', plan: wireOffer({ ...p, hash: 'tampered' }) } },
  });
  await assert.rejects(handleQuoteTransfer(config, args()), (e) => toToolError(e).code === 'INVALID_PLAN');
});

test('commit consent sends the stored policy version without changing plans or journeys', async () => {
  const p = samplePlan();
  const j = {
    ...sampleJourney(p),
    assessment: {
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
  respond = (c) =>
    c.url.endsWith('/quote')
      ? { body: { plans: [{ rank: 1, journey: j, execution: { plan: p } }] } }
      : { status: 201, body: { intentId: 'i', kind: 'contract', replayed: false } };
  const q = await handleQuoteTransfer(config, args());
  await assert.rejects(
    handleCommitTransfer(config, { planId: q.planId }),
    (e) => toToolError(e).code === 'ECONOMIC_ACCEPTANCE_REQUIRED',
  );
  assert.equal(calls.length, 1);
  await handleCommitTransfer(config, { planId: q.planId, acceptEconomicStatus: 'warning' });
  assert.deepEqual(calls[1]!.body, {
    plan: p,
    journey: j,
    sender: SENDER,
    humanAcceptance: { status: 'warning', policyVersion: 'p-2026-11' },
  });
});

test('Solana submission sends only the signed transaction and preserves replay status', async () => {
  respond = () => ({ body: { signature: 'sig-1', replayed: true } });
  const result = await handleSubmitSolanaTransaction(config, { intentId: 'i-1', signedTransaction: 'AQID' });
  assert.deepEqual(calls[0]!.body, { signedTransaction: 'AQID' });
  assert.equal(calls[0]!.url, 'https://v2.example/v2/intents/i-1/solana');
  assert.deepEqual(result, { signature: 'sig-1', replayed: true });
});
test('invalid and autonomous Solana submissions are refused without HTTP', async () => {
  for (const signedTransaction of ['not base64!', 'A', 'AQID=', 'AA===', 'A'.repeat(1645), '']) {
    await assert.rejects(
      handleSubmitSolanaTransaction(config, { intentId: 'i', signedTransaction }),
      (e) => toToolError(e).code === 'INVALID_SIGNED_TRANSACTION',
    );
  }
  await assert.rejects(
    handleSubmitSolanaTransaction(
      { ...config, executionMode: 'autonomous' },
      { intentId: 'i', signedTransaction: 'AQID' },
    ),
    (e) => toToolError(e).code === 'AUTONOMOUS_NO_SOLANA_SIGNER',
  );
  assert.equal(calls.length, 0);
});
for (const [status, code] of [
  [422, 'SOLANA_TX_MODIFIED'],
  [409, 'REQUOTE_REQUIRED'],
  [501, 'ENDPOINT_NOT_AVAILABLE'],
] as const) {
  test(`Solana ${status} ${code} is not silently retried`, async () => {
    respond = () => ({
      status,
      body: { error: { code: status === 501 ? 'UNSUPPORTED' : code, message: 'refused', retryable: false } },
    });
    await assert.rejects(
      handleSubmitSolanaTransaction(config, { intentId: 'i', signedTransaction: 'AQID' }),
      (e) => toToolError(e).code === code,
    );
    assert.equal(calls.length, 1);
  });
}

test('parked funds carry claim calldata and stuck funds preserve recovery evidence', async () => {
  const claim = {
    chain: 'eip155:8453',
    settler: SENDER,
    key: `0x${'ab'.repeat(32)}`,
    recipient: SENDER,
    token: SENDER,
    amount: '123',
  };
  const recovery = {
    stuckSinceSec: NOW - 200,
    holder: 'provider',
    guidance: 'Contact the provider with the source hash.',
  };
  respond = () => ({
    body: {
      intentId: 'i',
      status: 'parked',
      claim,
      transactions: [{ kind: 'source', chain: claim.chain, txHash: 'tx-1' }],
      recovery,
    },
  });
  const r = await handleTransferStatus(config, { intentId: 'i' });
  assert.equal(r.claimTx?.to, claim.settler);
  assert.equal(r.transactions[0]!.txHash, 'tx-1');
  assert.match(r.notes!.join(' '), new RegExp(String(recovery.stuckSinceSec)));
  assert.match(r.notes!.join(' '), /Contact the provider/);
  assert.equal(calls.length, 1);
});

// ── Same-chain quotes ──────────────────────────────────────────────────────
import { quoteRequestFrom } from './v2Common.js';

const sameChainArgs = () => ({
  from: { chainId: 8453, token: '0x833589fCD6eDb6E08f4C7C32D4f71b54bdA02913', amount: '1000000', decimals: 6 },
  to: { chainId: 8453, token: '0x4200000000000000000000000000000000000006' },
  sender: SENDER,
});
const crossChainArgs = () => ({
  from: { chainId: 8453, token: '0x833589fCD6eDb6E08f4C7C32D4f71b54bdA02913', amount: '1000000', decimals: 6 },
  to: { chainId: 10, token: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85' },
  sender: SENDER,
});

test('a same-chain EVM quote leaves allowedRails open for V2 to choose', () => {
  const r = quoteRequestFrom(testConfig({ maxTier: 2 }), sameChainArgs(), 'quoteTransfer');
  assert.equal(r.allowedRails, undefined);
  const pinned = quoteRequestFrom(
    testConfig({ maxTier: 2 }),
    { ...sameChainArgs(), allowedRails: ['empseal'] },
    'quoteTransfer',
  );
  assert.deepEqual(pinned.allowedRails, ['empseal']);
});

test('settlementAssets passes through on quoteRequestFrom', () => {
  const sa = { 'eip155:10': ['eip155:10/erc20:0x0b2c639c533813f4aa9d7837caf62653d097ff85'] };
  const r = quoteRequestFrom(
    testConfig({ maxTier: 2 }),
    { ...crossChainArgs(), settlementAssets: sa },
    'quoteTransfer',
  );
  assert.deepEqual(r.settlementAssets, sa);
});

test('a same-chain Solana quote is left to V2 (Jupiter), rails untouched', () => {
  const sol = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
  const r = quoteRequestFrom(
    testConfig({ maxTier: 2 }),
    {
      from: { token: `${sol}/slip44:501`, amount: '1000', decimals: 9 },
      to: { token: `${sol}/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` },
      sender: 'So11111111111111111111111111111111111111112',
    },
    'quoteTransfer',
  );
  assert.equal(r.allowedRails, undefined);
});

test('no same-chain route with a different recipient hints that same-chain swaps pay sender', async () => {
  respond = () => ({ body: { plans: [] } });
  await assert.rejects(
    handleQuoteTransfer(config, {
      from: { chainId: 8453, token: USDC_BASE, amount: '1000000', decimals: 6 },
      to: { chainId: 8453, token: '0x4200000000000000000000000000000000000006' },
      sender: SENDER,
      recipient: '0x2222222222222222222222222222222222222222',
    }),
    (e) => toToolError(e).code === 'NO_ROUTE' && /equal to sender/.test(toToolError(e).hint ?? ''),
  );
});

test('a cross-chain quote keeps the caller rails untouched', () => {
  const r = quoteRequestFrom(
    testConfig({ maxTier: 2 }),
    { ...crossChainArgs(), allowedRails: ['cctp'] },
    'quoteTransfer',
  );
  assert.deepEqual(r.allowedRails, ['cctp']);
});

// ── a deposit address made at commit (Bridge, Heleket): golden plans from V2's own depositBinding.ts ──
const GOLD = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'v2', 'fixtures', 'golden-vectors.json'), 'utf8'),
) as any;
const lateQuoted = GOLD.plans.deposit_bound_quoted.plan;
const lateBound = GOLD.plans.deposit_bound_committed.plan;
const custodyConfig = testConfig({ v2BaseUrl: 'https://v2.example/', maxTier: 3, apiKey: 'key_test' });
const lateArgs = () => ({
  from: {
    token: lateQuoted.journey.from.asset,
    amount: lateQuoted.journey.from.amount,
    decimals: lateQuoted.journey.from.decimals,
  },
  to: { token: lateQuoted.journey.toAsset },
  sender: lateQuoted.journey.sender,
  recipient: lateQuoted.journey.recipient,
});
const commitLate = async (returned: unknown) => {
  Date.now = () => (lateQuoted.expiresAt - 120) * 1000;
  respond = (c) =>
    c.url.endsWith('/v2/quote')
      ? { body: quoteBody(lateQuoted) }
      : {
          status: 201,
          body: {
            intentId: 'int_late',
            kind: 'provider-direct',
            replayed: false,
            ...(returned ? { plan: returned } : {}),
          },
        };
  const q = (await handleQuoteTransfer(custodyConfig, lateArgs())) as any;
  return handleCommitTransfer(custodyConfig, { planId: q.planId }) as Promise<any>;
};
const depositOf = (r: any) => r.executionPlan.steps.find((s: any) => s.type === 'deposit');

test('a deposit made at commit: the bound plan the API returns is what the user executes', async () => {
  const c = await commitLate(lateBound);
  const dep = lateBound.steps.find((s: any) => s.type === 'deposit');
  assert.ok(dep.address);
  assert.equal(depositOf(c).address, dep.address);
  assert.equal(c.executionPlan.intentId, 'int_late');
});

test('a bound plan that changes more than the deposit, or a missing one, is refused and no address is shown', async () => {
  for (const [name, r] of Object.entries<any>(GOLD.bindings.refusals)) {
    await assert.rejects(
      commitLate(r.plan),
      (e) => {
        const t = toToolError(e);
        return t.code === 'INVALID_PLAN' && /int_late/.test(t.message);
      },
      name,
    );
  }
  await assert.rejects(commitLate(undefined), (e) => /did not return the deposit address/.test(toToolError(e).message));
});

test('NO_ROUTE surfaces api_key spend-cap restrictions and hints at a smaller amount', async () => {
  respond = () => ({
    body: {
      plans: [],
      restricted: [
        {
          planId: 'p1',
          rail: 'empseal',
          tier: 1,
          output: 'firm_minimum',
          code: 'api_key_order_limit',
          reason: "the order is above this API key's per-order cap of 100 USD",
        },
      ],
    },
  });
  await assert.rejects(handleQuoteTransfer(config, args()), (e) => {
    const t = toToolError(e);
    return (
      t.code === 'NO_ROUTE' &&
      /api_key_order_limit/.test(t.message) &&
      /per-order cap of 100 USD/.test(t.message) &&
      /spend cap/.test(t.hint ?? '')
    );
  });
});
