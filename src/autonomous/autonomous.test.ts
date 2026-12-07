import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { refuseAutonomousCrossChain, refuseAutonomousTwoOrder, requireExplicitSlippage } from './autonomous.js';
import { handleQuoteTransfer, handleCommitTransfer } from '../tools/v2/v2Transfer.js';
import {
  handleJourneyCommit,
  handleJourneyAdvance,
  handleJourneyRestartQuote,
  handleJourneyAcceptNewTerms,
} from '../tools/v2/v2Journey.js';
import { installV2Fetch } from '../tools/v2/v2TestHarness.js';
import { planStore } from '../v2/domain/planStore.js';
import { samplePlan, wireOffer, SENDER } from '../v2/testFixtures.js';
import { toToolError } from '../runtime/errors.js';
import { testConfig } from '../test/testUtils.js';

let restore = () => {};
afterEach(() => {
  restore();
  planStore.clear();
});

const base = { v2BaseUrl: 'https://v2.example', maxTier: 2 as const, apiKey: 'k' };
const wallet = testConfig(base);
const auto = testConfig({ ...base, executionMode: 'autonomous' });
const code = (e: unknown) => toToolError(e, 't').code;

test('the helpers do nothing in wallet mode', () => {
  refuseAutonomousCrossChain(wallet, 't');
  refuseAutonomousTwoOrder(wallet, 't');
  requireExplicitSlippage(wallet, undefined, 't');
});

test('autonomous: explicit slippage is required, 0 counts, nothing is defaulted', () => {
  assert.throws(
    () => requireExplicitSlippage(auto, undefined, 'quoteTransfer'),
    (e) => code(e) === 'SLIPPAGE_REQUIRED',
  );
  assert.throws(
    () => requireExplicitSlippage(auto, '50', 'quoteTransfer'),
    (e) => code(e) === 'SLIPPAGE_REQUIRED',
  );
  requireExplicitSlippage(auto, 0, 'quoteTransfer');
  requireExplicitSlippage(auto, 75, 'quoteTransfer');
});

const quoteArgs = (extra: Record<string, unknown> = {}) => ({
  from: { chainId: 8453, token: '0x833589fCd6eDb6E08f4C7C32D4f71b54bdA02913', amount: '100000000', decimals: 6 },
  to: { chainId: 10, token: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85' },
  sender: SENDER,
  ...extra,
});

test('autonomous quoteTransfer without slippageBps is refused BEFORE any API call', async () => {
  const h = installV2Fetch({});
  restore = h.restore;
  await assert.rejects(handleQuoteTransfer(auto, quoteArgs()), (e) => code(e) === 'SLIPPAGE_REQUIRED');
  assert.equal(h.calls.length, 0);
});

test('autonomous commitTransfer is refused with the typed code, and nothing is sent', async () => {
  const h = installV2Fetch({ 'POST /v2/quote': { body: { plans: [wireOffer(samplePlan())] } } });
  restore = h.restore;
  const offers = (await handleQuoteTransfer(auto, quoteArgs({ slippageBps: 50 }))) as any;
  await assert.rejects(
    handleCommitTransfer(auto, { planId: offers.planId }),
    (e) => code(e) === 'AUTONOMOUS_CROSS_CHAIN_PENDING_D11',
  );
  assert.equal(h.calls.filter((c) => c.path === '/v2/intents').length, 0);
});

test('two-order journeys are always refused in autonomous mode, whatever the key allows', async () => {
  const h = installV2Fetch({});
  restore = h.restore;
  for (const call of [
    () => handleJourneyCommit(auto, { journeyPlanId: 'x' }),
    () => handleJourneyAdvance(auto, { journeyId: 'x' }),
    () => handleJourneyRestartQuote(auto, { journeyId: 'x' }),
    () => handleJourneyAcceptNewTerms(auto, { journeyId: 'x', planId: 'y' }),
  ]) {
    await assert.rejects(call(), (e) => code(e) === 'two_hop_second_signature_pending_d11');
  }
  assert.equal(h.calls.length, 0);
});
