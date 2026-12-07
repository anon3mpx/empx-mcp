import assert from 'node:assert/strict';
import test from 'node:test';
import { humanAcceptanceFor } from './economicConsent.js';
import { sampleJourney, samplePlan } from '../testFixtures.js';
import { testConfig } from '../../test/testUtils.js';
import { toToolError } from '../../runtime/errors.js';
import type { WireAssessment } from './quoteWire.js';
const wallet = testConfig({ executionMode: 'wallet' });
const autonomous = testConfig({ executionMode: 'autonomous' });
const journey = (status: WireAssessment['status'] | null) => ({
  ...sampleJourney(samplePlan()),
  assessment: status
    ? {
        status,
        label: 'Review this offer',
        reason: 'Value loss',
        reasons: ['value_loss'],
        policyVersion: 'p-2026-11',
        policyApproved: false,
        executableByApiKey: false,
        waived: false,
      }
    : null,
});
for (const status of [null, 'acceptable'] as const) {
  test(`${status}: consent is neither needed nor silently accepted`, () => {
    assert.equal(humanAcceptanceFor(wallet, journey(status), undefined, 'commitTransfer'), undefined);
    assert.throws(
      () => humanAcceptanceFor(wallet, journey(status), 'warning', 'commitTransfer'),
      (e) => toToolError(e).code === 'ECONOMIC_ACCEPTANCE_NOT_NEEDED',
    );
  });
}
for (const status of ['warning', 'unpriced'] as const) {
  test(`${status}: explicit matching wallet consent uses the stored policy version`, () => {
    assert.deepEqual(humanAcceptanceFor(wallet, journey(status), status, 'commitTransfer'), {
      status,
      policyVersion: 'p-2026-11',
    });
    for (const [accepted, code] of [
      [undefined, 'ECONOMIC_ACCEPTANCE_REQUIRED'],
      ['blocked', 'ECONOMIC_ACCEPTANCE_MISMATCH'],
    ] as const) {
      assert.throws(
        () => humanAcceptanceFor(wallet, journey(status), accepted, 'commitTransfer'),
        (e) => toToolError(e).code === code,
      );
    }
    for (const accepted of [undefined, status, 'blocked'])
      assert.throws(
        () => humanAcceptanceFor(autonomous, journey(status), accepted, 'commitTransfer'),
        (e) => toToolError(e).code === 'AUTONOMOUS_ECONOMIC_ACCEPTANCE',
      );
  });
}
test('blocked economics: a wallet user may accept them explicitly, an agent never', () => {
  assert.deepEqual(humanAcceptanceFor(wallet, journey('blocked'), 'blocked', 'commitTransfer'), {
    status: 'blocked',
    policyVersion: 'p-2026-11',
  });
  assert.throws(
    () => humanAcceptanceFor(wallet, journey('blocked'), undefined, 'commitTransfer'),
    (e) => toToolError(e).code === 'ECONOMIC_ACCEPTANCE_REQUIRED',
  );
  assert.throws(
    () => humanAcceptanceFor(autonomous, journey('blocked'), 'blocked', 'commitTransfer'),
    (e) => toToolError(e).code === 'ECONOMIC_BLOCKED',
  );
});

// A key without crosschain:wallet ("restricted"): the API refuses any humanAcceptance from it (POLICY_DENIED).
const restricted = { restrictedCaller: true };
const withOptIn = (status: 'warning' | 'unpriced', executableByApiKey: boolean) => {
  const j = journey(status);
  return { ...j, assessment: { ...j.assessment!, executableByApiKey } };
};
test("restricted key: an offer the owner's opt-in covers commits with no humanAcceptance", () => {
  for (const status of ['warning', 'unpriced'] as const)
    assert.equal(
      humanAcceptanceFor(wallet, withOptIn(status, true), undefined, 'commitTransfer', restricted),
      undefined,
    );
});
test('restricted key: never sends consent, and says why an offer cannot be committed', () => {
  for (const status of ['warning', 'unpriced'] as const) {
    assert.throws(
      () => humanAcceptanceFor(wallet, withOptIn(status, true), status, 'commitTransfer', restricted),
      (e) => toToolError(e).code === 'ECONOMIC_ACCEPTANCE_NOT_ALLOWED',
    );
    assert.throws(
      () => humanAcceptanceFor(wallet, withOptIn(status, false), undefined, 'commitTransfer', restricted),
      (e) => toToolError(e).code === 'ECONOMIC_OWNER_OPT_IN_REQUIRED',
    );
  }
  assert.throws(
    () => humanAcceptanceFor(wallet, journey('blocked'), 'blocked', 'commitTransfer', restricted),
    (e) => toToolError(e).code === 'ECONOMIC_BLOCKED',
  );
});
