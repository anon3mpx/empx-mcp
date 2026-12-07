import assert from 'node:assert/strict';
import test from 'node:test';

import { canonicalJson, checkWirePlan, planHash } from './plan.js';
import { deriveJourneyTerms, journeyTermsHash, verifyJourneyQuote } from './journeyQuote.js';
import { samplePlan, sampleJourney, USDC_BASE } from '../testFixtures.js';
import { EmpxToolError } from '../../runtime/errors.js';

const code = (e: unknown) => e instanceof EmpxToolError && e.code;

test('canonical JSON sorts keys and drops undefined', () => {
  assert.equal(
    canonicalJson({ b: 1, a: { d: undefined, c: [2, { z: 1, y: 2 }] } }),
    '{"a":{"c":[2,{"y":2,"z":1}]},"b":1}',
  );
});

test('a sealed plan passes the hash check and is returned unchanged', () => {
  const p = samplePlan();
  assert.equal(checkWirePlan(p), p);
  assert.equal(p.hash, planHash(p));
});

test('an edited plan fails the hash check with INVALID_PLAN', () => {
  const p = samplePlan();
  const tampered = { ...p, journey: { ...p.journey, recipient: '0x9999999999999999999999999999999999999999' } };
  assert.throws(
    () => checkWirePlan(tampered),
    (e) => code(e) === 'INVALID_PLAN',
  );
});

test('an unknown plan schema version is refused', () => {
  const { hash: _h, ...rest } = samplePlan();
  const v2 = { ...rest, schemaVersion: 2 };
  assert.throws(
    () => checkWirePlan({ ...v2, hash: planHash(v2) }),
    (e) => code(e) === 'UNSUPPORTED_PLAN_VERSION',
  );
});

test('a journey derived from its plan verifies', () => {
  const p = samplePlan();
  assert.doesNotThrow(() => verifyJourneyQuote(sampleJourney(p), [p]));
});

test('journey terms carry the minimum output and the slippage origin', () => {
  const t = deriveJourneyTerms(samplePlan());
  assert.equal(t.minimumOutput?.amount, '99000000');
  assert.deepEqual(t.slippage, { toleranceBps: 50, origin: 'default' });
  assert.equal(t.fees.empx.bps, 30);
  assert.equal(t.fees.allIn.bps, 50);
});

test('QUOTE_MISMATCH: a tampered term with a recomputed hash is still refused', () => {
  const p = samplePlan();
  const j = sampleJourney(p);
  const forged = { ...j, minimumOutput: { ...j.minimumOutput!, amount: '1' } };
  forged.hash = journeyTermsHash(forged);
  assert.throws(
    () => verifyJourneyQuote(forged, [p]),
    (e) => code(e) === 'QUOTE_MISMATCH' && /differs in: minimumOutput/.test((e as Error).message),
  );
});

test('QUOTE_MISMATCH: a tampered term with the old hash is refused', () => {
  const p = samplePlan();
  const j = sampleJourney(p);
  assert.throws(
    () => verifyJourneyQuote({ ...j, recipient: 'someone-else' }, [p]),
    (e) => code(e) === 'QUOTE_MISMATCH',
  );
});

test('QUOTE_MISMATCH: a journey for another plan is refused', () => {
  const other = samplePlan({ id: 'plan-2', expiresAt: 1_800_000_999 });
  assert.throws(
    () => verifyJourneyQuote(sampleJourney(other), [samplePlan()]),
    (e) => code(e) === 'QUOTE_MISMATCH',
  );
});

test('a fee in another asset is shown, never converted, and its bps is null', () => {
  const p = samplePlan({
    fees: {
      maxTotalBps: 150,
      breakdown: [{ kind: 'gas', amount: { asset: USDC_BASE.replace('8453', '1'), amount: '5', decimals: 6 } }],
    },
  });
  const t = deriveJourneyTerms(p);
  assert.equal(t.fees.relayerGas.bps, null);
  assert.equal(t.fees.allIn.withinCeiling, null);
});
