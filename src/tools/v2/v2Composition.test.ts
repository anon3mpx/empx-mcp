import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { createHash } from 'node:crypto';
import { handleCommitTransferWithGas, handleCompositionStatus } from './v2Composition.js';
import { installV2Fetch } from './v2TestHarness.js';
import { samplePlan, sampleJourney, SENDER } from '../../v2/testFixtures.js';
import { planStore } from '../../v2/domain/planStore.js';
import { testConfig } from '../../test/testUtils.js';
import { toToolError } from '../../runtime/errors.js';
const config = testConfig({ v2BaseUrl: 'https://v2.example', maxTier: 2 });
let restore = () => {};
afterEach(() => {
  restore();
  planStore.clear();
});
function pair(batch = 'batch-1', gasRole: 'primary' | 'gasTopUp' = 'gasTopUp', journeyId?: string) {
  const primary = samplePlan(),
    gas = samplePlan({ id: 'gas', compiled: { rail: 'gaszip', shape: 'A' } });
  return {
    primary,
    gas,
    planId: planStore.put(primary, sampleJourney(primary), SENDER, journeyId, {
      role: 'primary',
      quoteBatch: 'batch-1',
    }),
    gasPlanId: planStore.put(gas, sampleJourney(gas), SENDER, undefined, { role: gasRole, quoteBatch: batch }),
  };
}
test('commits independent legs unchanged using one derived idempotency key', async () => {
  const p = pair();
  const h = installV2Fetch({
    'POST /v2/compositions': {
      status: 201,
      body: {
        compositionId: 'c-1',
        replayed: false,
        primary: { intentId: 'p', kind: 'contract' },
        gas: { intentId: 'g', kind: 'provider-direct' },
      },
    },
  });
  restore = h.restore;
  const r = await handleCommitTransferWithGas(config, p);
  assert.deepEqual(h.calls[0]!.body, {
    sender: SENDER,
    primary: { plan: p.primary, journey: sampleJourney(p.primary) },
    gasTopUp: { plan: p.gas, journey: sampleJourney(p.gas) },
  });
  assert.equal(
    h.calls[0]!.headers['Idempotency-Key'],
    `comp-${createHash('sha256')
      .update(p.primary.hash + p.gas.hash)
      .digest('hex')
      .slice(0, 32)}`,
  );
  assert.equal(r.primary.executionPlan.intentId, 'p');
  assert.equal(r.gas?.executionPlan.intentId, 'g');
});
for (const [batch, role] of [
  ['batch-1', 'primary'],
  ['batch-2', 'gasTopUp'],
] as const) {
  test(`mismatched gas ${batch}/${role} is refused before HTTP`, async () => {
    const p = pair(batch, role);
    const h = installV2Fetch({});
    restore = h.restore;
    await assert.rejects(handleCommitTransferWithGas(config, p), (e) => toToolError(e).code === 'COMPOSITION_MISMATCH');
    assert.equal(h.calls.length, 0);
  });
}
test('journey restarts and two-order primaries cannot be composed', async () => {
  const h = installV2Fetch({});
  restore = h.restore;
  const p = pair('batch-1', 'gasTopUp', 'journey-1');
  await assert.rejects(
    handleCommitTransferWithGas(config, p),
    (e) => toToolError(e).code === 'COMPOSITION_PRIMARY_NOT_ALLOWED',
  );
  const stored = planStore.get(p.planId)!;
  delete stored.journeyId;
  stored.journey = { ...stored.journey, mode: 'sequential_wallet' };
  await assert.rejects(
    handleCommitTransferWithGas(config, p),
    (e) => toToolError(e).code === 'COMPOSITION_PRIMARY_NOT_ALLOWED',
  );
  assert.equal(h.calls.length, 0);
});
test('gas failure preserves the primary; requote requires fresh gas consent', async () => {
  const p = pair();
  const h = installV2Fetch({
    'POST /v2/compositions': {
      status: 201,
      body: {
        compositionId: 'c',
        replayed: false,
        primary: { intentId: 'p', kind: 'contract' },
        gasError: 'unavailable',
      },
    },
    'GET /v2/compositions/c': {
      body: { compositionId: 'c', state: 'in_progress', primary: {}, gas: 'requote-required' },
    },
  });
  restore = h.restore;
  const r = await handleCommitTransferWithGas(config, p);
  assert.equal(r.primary.intentId, 'p');
  assert.equal(r.gasError, 'unavailable');
  assert.match(r.note ?? '', /not rolled back/);
  const status = await handleCompositionStatus(config, { compositionId: 'c' });
  assert.equal(status.gas, 'requote-required');
  assert.match(status.hint ?? '', /consent/);
});
test('autonomous composition is refused locally', async () => {
  const h = installV2Fetch({});
  restore = h.restore;
  await assert.rejects(
    handleCommitTransferWithGas({ ...config, executionMode: 'autonomous' }, pair()),
    (e) => toToolError(e).code === 'AUTONOMOUS_CROSS_CHAIN_PENDING_D11',
  );
  assert.equal(h.calls.length, 0);
});
