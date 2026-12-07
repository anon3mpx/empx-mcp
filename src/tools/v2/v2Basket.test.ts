import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import {
  handlePlanBasket,
  handleBeginBasket,
  handleCommitBasketLeg,
  handleBasketLegSteps,
  handleRequoteBasketLeg,
  handleCancelBasket,
  handleBasketProgress,
} from './v2Basket.js';
import { installV2Fetch } from './v2TestHarness.js';
import { samplePlan, SENDER, USDC_BASE, USDC_OP } from '../../v2/testFixtures.js';
import { toToolError } from '../../runtime/errors.js';
import { testConfig } from '../../test/testUtils.js';

let restore = () => {};
afterEach(() => restore());

const config = testConfig({ v2BaseUrl: 'https://v2.example', maxTier: 2, apiKey: 'k' });
const basket = (over: Record<string, unknown> = {}) => ({
  basketId: 'bk_1',
  version: 3,
  status: 'planned',
  legs: [{ legId: 'leg-a', state: 'planned', intentId: null, intentStatus: null, nextAction: 'commit' }],
  aggregate: { atomic: false, outcome: 'pending' },
  ...over,
});
const planArgs = (extra: Record<string, unknown> = {}) => ({
  sender: SENDER,
  idempotencyKey: 'basket-plan-0001',
  legs: [
    {
      legId: 'leg-a',
      from: { chainId: 8453, token: '0x833589fCd6eDb6E08f4C7C32D4f71b54bdA02913', amount: '1000000', decimals: 6 },
      to: { chainId: 10, token: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85' },
    },
  ],
  ...extra,
});

test('planBasket posts CAIP legs to /v2/baskets with the required Idempotency-Key, and says baskets are not atomic', async () => {
  const h = installV2Fetch({ 'POST /v2/baskets': { body: basket() } });
  restore = h.restore;
  const r = (await handlePlanBasket(config, planArgs())) as any;
  const c = h.calls[0]!;
  assert.equal(c.headers['Idempotency-Key'], 'basket-plan-0001');
  assert.equal(c.body.legs[0].from.asset, USDC_BASE);
  assert.equal(c.body.legs[0].toAsset, USDC_OP);
  assert.equal(c.body.maxTier, 2);
  assert.equal(c.body.recipient, SENDER);
  assert.equal('slippageBps' in c.body, false);
  assert.equal('slippageBps' in c.body.legs[0], false);
  assert.match(r.note, /not atomic/);
  assert.equal(r.aggregate.atomic, false);
});

test('planBasket needs an idempotency key', async () => {
  await assert.rejects(
    handlePlanBasket(config, planArgs({ idempotencyKey: '' })),
    (e) => toToolError(e, 'planBasket').code === 'INVALID_ARGUMENTS',
  );
});

test('beginBasket sends expectedVersion and its own key; a stale version surfaces as the API error', async () => {
  const h = installV2Fetch({
    'POST /v2/baskets/bk_1/begin': (c) =>
      c.body.expectedVersion === 3
        ? { body: basket({ status: 'running' }) }
        : { status: 409, body: { error: { code: 'BASKET_VERSION_CONFLICT', message: 'stale', retryable: false } } },
  });
  restore = h.restore;
  const ok = (await handleBeginBasket(config, {
    basketId: 'bk_1',
    expectedVersion: 3,
    idempotencyKey: 'basket-begin-0001',
  })) as any;
  assert.equal(ok.status, 'running');
  assert.equal(h.calls[0]!.headers['Idempotency-Key'], 'basket-begin-0001');
  assert.deepEqual(h.calls[0]!.body, { expectedVersion: 3, acknowledgeSkipped: [] });
  await assert.rejects(
    handleBeginBasket(config, { basketId: 'bk_1', expectedVersion: 2, idempotencyKey: 'basket-begin-0002' }),
    (e) => toToolError(e, 'beginBasket').code === 'BASKET_VERSION_CONFLICT',
  );
});

test('commitBasketLeg commits then returns the leg steps against the LEG intent, plan hash-checked', async () => {
  const plan = samplePlan({ id: 'leg-plan' });
  const h = installV2Fetch({
    'POST /v2/baskets/bk_1/legs/leg-a/commit': { body: { intentId: 'in_leg', replayed: false } },
    'GET /v2/baskets/bk_1/legs/leg-a/steps': {
      body: {
        basketId: 'bk_1',
        legId: 'leg-a',
        intentId: 'in_leg',
        execution: { plan },
        walletSteps: ['approve-1', 'sign-1'],
      },
    },
  });
  restore = h.restore;
  const r = (await handleCommitBasketLeg(config, { basketId: 'bk_1', legId: 'leg-a' })) as any;
  assert.deepEqual(
    h.calls.map((c) => `${c.method} ${c.path}`),
    ['POST /v2/baskets/bk_1/legs/leg-a/commit', 'GET /v2/baskets/bk_1/legs/leg-a/steps'],
  );
  assert.match(h.calls[0]!.headers['Idempotency-Key']!, /^commit-bk_1-leg-a/);
  assert.equal(r.intentId, 'in_leg');
  assert.equal(r.executionPlan.intentId, 'in_leg');
  assert.deepEqual(r.walletSteps, ['approve-1', 'sign-1']);
  assert.match(r.note, /not the basket id/);
});

test('a leg whose plan was altered in transit is refused', async () => {
  const plan = samplePlan({ id: 'leg-plan' });
  const h = installV2Fetch({
    'GET /v2/baskets/bk_1/legs/leg-a/steps': {
      body: {
        basketId: 'bk_1',
        legId: 'leg-a',
        intentId: 'in_leg',
        execution: { plan: { ...plan, expiresAt: plan.expiresAt + 1 } },
        walletSteps: [],
      },
    },
  });
  restore = h.restore;
  await assert.rejects(
    handleBasketLegSteps(config, { basketId: 'bk_1', legId: 'leg-a' }),
    (e) => toToolError(e, 'basketLegSteps').code === 'INVALID_PLAN',
  );
});

test('requote, cancel and progress hit the right routes', async () => {
  const h = installV2Fetch({
    'POST /v2/baskets/bk_1/legs/leg-a/requote': { body: basket() },
    'POST /v2/baskets/bk_1/cancel': { body: basket({ status: 'cancelled' }) },
    'GET /v2/baskets/bk_1': { body: basket({ aggregate: { atomic: false, outcome: 'partial' } }) },
  });
  restore = h.restore;
  await handleRequoteBasketLeg(config, { basketId: 'bk_1', legId: 'leg-a', expectedVersion: 3 });
  assert.deepEqual(h.calls[0]!.body, { expectedVersion: 3 });
  assert.equal(((await handleCancelBasket(config, { basketId: 'bk_1' })) as any).status, 'cancelled');
  const p = (await handleBasketProgress(config, { basketId: 'bk_1' })) as any;
  assert.equal(p.aggregate.outcome, 'partial');
  assert.match(p.note, /not atomic/);
});

test('autonomous mode: a basket leg without an explicit slippage is refused, and beginning or committing a basket is refused', async () => {
  const auto = testConfig({ v2BaseUrl: 'https://v2.example', maxTier: 2, executionMode: 'autonomous' });
  await assert.rejects(
    handlePlanBasket(auto, planArgs()),
    (e) => toToolError(e, 'planBasket').code === 'SLIPPAGE_REQUIRED',
  );
  await assert.rejects(
    handleBeginBasket(auto, { basketId: 'bk_1', expectedVersion: 3, idempotencyKey: 'basket-begin-0001' }),
    (e) => toToolError(e, 'beginBasket').code === 'AUTONOMOUS_CROSS_CHAIN_PENDING_D11',
  );
  await assert.rejects(
    handleCommitBasketLeg(auto, { basketId: 'bk_1', legId: 'leg-a' }),
    (e) => toToolError(e, 'commitBasketLeg').code === 'AUTONOMOUS_CROSS_CHAIN_PENDING_D11',
  );
});
