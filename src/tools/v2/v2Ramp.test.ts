import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import {
  handleRampPrepareAction,
  handleRampSubmitAction,
  handleRampDelegatedCall,
  handleRampCapabilities,
  handleRampLeg2Quote,
  rampActionStore,
} from './v2Ramp.js';
import { installV2Fetch } from './v2TestHarness.js';
import { testConfig } from '../../test/testUtils.js';
import { samplePlan, wireOffer, SENDER, USDC_BASE, USDC_OP } from '../../v2/testFixtures.js';
import { rampPayloadHash } from '../../v2/domain/rampAction.js';
import { toToolError } from '../../runtime/errors.js';
const config = testConfig({ v2BaseUrl: 'https://v2.example', maxTier: 2 });
const args = { operation: 'profile', wallet: SENDER, chainId: 8453, payload: {} };
let restore = () => {};
const realNow = Date.now;
afterEach(() => {
  restore();
  Date.now = realNow;
  rampActionStore.clear();
});
test('prepare and submit hash and send the exact body, suppress signatures, and prevent reuse', async () => {
  const signature = '0x' + 'ab'.repeat(65);
  const h = installV2Fetch({
    'POST /v2/ramp/profile': { body: { ok: true, signedAction: { signature }, nested: { signature } } },
  });
  restore = h.restore;
  const prepared = await handleRampPrepareAction(config, args);
  assert.equal(h.calls.length, 0);
  assert.equal(prepared.signWith, 'personal_sign');
  const r = await handleRampSubmitAction(config, {
    rampActionId: prepared.rampActionId,
    signature,
    idempotencyKey: 'x',
  });
  assert.equal(JSON.stringify(r).includes(signature), false);
  const sent = h.calls[0]!.body;
  assert.equal(sent.signedAction.payloadHash, rampPayloadHash({ wallet: SENDER, chainId: 8453 }));
  assert.equal(sent.signedAction.signature, signature);
  await assert.rejects(
    handleRampSubmitAction(config, { rampActionId: prepared.rampActionId, signature }),
    (e) => toToolError(e).code === 'RAMP_ACTION_USED',
  );
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0]!.headers['Idempotency-Key'], 'x');
});
test('resource ids are signed but not sent in the body, and GET grants use a JSON payload query', async () => {
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const h = installV2Fetch({
    [`POST /v2/ramp/transfers/${id}/status`]: { body: {} },
    'GET /v2/ramp/delegations': { body: {} },
  });
  restore = h.restore;
  const signature = '0xab';
  const p = await handleRampPrepareAction(config, { ...args, operation: 'transferStatus', resourceId: id });
  await handleRampSubmitAction(config, { rampActionId: p.rampActionId, signature });
  // rampd hashes the body plus the path id, and refuses any body field outside its allowlist (RAMP_INPUT_INVALID).
  assert.equal(
    h.calls[0]!.body.signedAction.payloadHash,
    rampPayloadHash({ wallet: SENDER, chainId: 8453, resourceId: id }),
  );
  assert.equal('resourceId' in h.calls[0]!.body, false);
  await assert.rejects(
    handleRampPrepareAction(config, { ...args, operation: 'transferStatus', resourceId: 't-1' }),
    (e) => toToolError(e).code === 'INVALID_ARGUMENTS',
  );
  const list = await handleRampPrepareAction(config, { ...args, operation: 'listDelegations' });
  await handleRampSubmitAction(config, { rampActionId: list.rampActionId, signature });
  const payload = JSON.parse(new URL(h.calls[1]!.url).searchParams.get('payload')!);
  assert.equal(payload.signedAction.action, 'LIST_RAMP_DELEGATIONS');
});
test('expired actions fail locally and recommend preparing again', async () => {
  const h = installV2Fetch({});
  restore = h.restore;
  const p = await handleRampPrepareAction(config, args);
  Date.now = () => p.expiresAt * 1000;
  await assert.rejects(
    handleRampSubmitAction(config, { rampActionId: p.rampActionId, signature: '0xab' }),
    (e) => toToolError(e).code === 'RAMP_ACTION_EXPIRED' && /prepare/i.test(toToolError(e).hint ?? ''),
  );
  assert.equal(h.calls.length, 0);
});
test('delegation excludes wallet-only operations before HTTP', async () => {
  const h = installV2Fetch({});
  restore = h.restore;
  for (const operation of [
    'cancelTransfer',
    'reportLeg2',
    'listDelegations',
    'createDelegation',
    'revokeDelegation',
    'listAgentGrants',
    'createAgentGrant',
    'revokeAgentGrant',
  ]) {
    await assert.rejects(
      handleRampDelegatedCall(config, { ...args, operation, resourceId: '0f8fad5b-d9cb-469f-a165-70867728950e' }),
      (e) => toToolError(e).code === 'RAMP_WALLET_REQUIRED',
    );
  }
  assert.equal(h.calls.length, 0);
});
test('ramp identity, rails, currency and grant expiry are locally validated', async () => {
  for (const override of [
    { wallet: 'bad' },
    { chainId: 1 },
    { operation: 'preview', payload: { fiatCurrency: 'EUR', fiatRail: 'ACH' } },
    { operation: 'preview', payload: { fiatCurrency: 'USD', fiatRail: 'SEPA' } },
    { operation: 'createDelegation', payload: { expiresAt: 'not-date' } },
    { operation: 'createDelegation', payload: { expiresAt: new Date(Date.now() + 91 * 86400000).toISOString() } },
  ]) {
    await assert.rejects(
      handleRampPrepareAction(config, { ...args, ...override }),
      (e) => toToolError(e).code === 'INVALID_ARGUMENTS',
    );
  }
});
test('creation operations require idempotency keys before consuming the action', async () => {
  const h = installV2Fetch({});
  restore = h.restore;
  for (const operation of ['registerWallet', 'kycLink', 'bankLink', 'createTransfer']) {
    const p = await handleRampPrepareAction(config, {
      ...args,
      operation,
      payload: { fiatCurrency: 'USD', fiatRail: 'ACH' },
    });
    await assert.rejects(
      handleRampSubmitAction(config, { rampActionId: p.rampActionId, signature: '0xab' }),
      (e) => toToolError(e).code === 'INVALID_ARGUMENTS',
    );
  }
  assert.equal(h.calls.length, 0);
});
test('autonomous mode permits capabilities and live delegated calls, never wallet signing', async () => {
  const c = { ...config, executionMode: 'autonomous' as const };
  const h = installV2Fetch({
    'GET /v2/ramp/capabilities': { body: { enabled: true } },
    'POST /v2/ramp/profile': { body: { ok: true } },
  });
  restore = h.restore;
  await assert.rejects(handleRampPrepareAction(c, args), (e) => toToolError(e).code === 'AUTONOMOUS_RAMP_SIGNING');
  await assert.rejects(
    handleRampSubmitAction(c, { rampActionId: 'x', signature: '0xab' }),
    (e) => toToolError(e).code === 'AUTONOMOUS_RAMP_SIGNING',
  );
  await handleRampCapabilities(c, {});
  await handleRampDelegatedCall(c, args);
  assert.equal(h.calls.length, 2);
});
test('leg two quotes the actual received base units with sender and recipient fixed', async () => {
  const h = installV2Fetch({ 'POST /v2/quote': { body: { plans: [wireOffer(samplePlan())] } } });
  restore = h.restore;
  await handleRampLeg2Quote(config, {
    suggestedQuote: { from: { asset: USDC_BASE, amount: '100000000', decimals: 6 }, recipient: SENDER },
    toAsset: USDC_OP,
    slippageBps: 0,
  });
  assert.equal(h.calls.length, 1);
  const body = h.calls[0]!.body;
  assert.deepEqual(body.from, { asset: USDC_BASE, amount: '100000000', decimals: 6 });
  assert.equal(body.sender, SENDER);
  assert.equal(body.recipient, SENDER);
});
