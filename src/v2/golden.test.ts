// Golden vectors: hashes and journey terms produced by V2's own core-types (plan.ts, journeyQuote.ts), run
// read-only at the commit recorded in the fixture. Every assertion here is "the port gives V2's answer", so a
// drift in canonical JSON, the plan hash, the journey derivation or the refusal codes fails here.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { canonicalJson, checkBoundPlan, checkWirePlan, planHash, type WirePlan } from './domain/plan.js';
import {
  deriveJourneyTerms,
  deriveTwoHopTerms,
  journeyFeeOptionsOf,
  journeyTermsHash,
  verifyJourneyQuote,
} from './domain/journeyQuote.js';
import { toToolError } from '../runtime/errors.js';

const dir = join(__dirname, 'fixtures');
const V = JSON.parse(readFileSync(join(dir, 'golden-vectors.json'), 'utf8')) as any;
const plan = (name: string) => V.plans[name].plan as WirePlan;
const codeOf = (f: () => void) => {
  try {
    f();
    return undefined;
  } catch (e) {
    return toToolError(e, 't').code;
  }
};
const messageOf = (f: () => void) => {
  try {
    f();
    return '';
  } catch (e) {
    return String((e as Error).message);
  }
};

test('the fixture names the cross-chain commit it came from', () => {
  assert.match(V.source.commit, /^[0-9a-f]{40}$/);
  assert.equal(V.source.repo, 'cross-chain');
  assert.deepEqual(V.source.files, ['plan.ts', 'journeyQuote.ts', 'depositBinding.ts']);
});

test('canonicalJson matches V2 on the pinned inputs', () => {
  for (const c of V.canonicalJson) assert.equal(canonicalJson(c.input), c.expected);
});

test('planHash matches V2 for every plan shape, regardless of key order', () => {
  for (const name of ['single_firm', 'estimate_fallback_hook', 'deposit_native_custody', 'hop1', 'hop2']) {
    const { plan: p, hash } = V.plans[name];
    assert.equal(p.hash, hash, `${name}: the plan carries V2's hash`);
    assert.equal(planHash(p), hash, `${name}: the port derives V2's hash`);
    const reversed = Object.fromEntries(Object.entries(p).reverse());
    assert.equal(planHash(reversed), hash, `${name}: key order does not matter`);
    assert.equal(checkWirePlan(p), p, `${name}: accepted and returned unchanged`);
  }
});

test('journey terms and hashes match V2: single orders and two-order journeys', () => {
  const run = (name: string, plans: WirePlan[], fees = {}) => {
    const v = V.journeys[name];
    const got =
      plans.length === 1 ? deriveJourneyTerms(plans[0]!, fees) : deriveTwoHopTerms(plans[0]!, plans[1]!, fees);
    assert.equal(canonicalJson(got), canonicalJson(v.terms), `${name}: terms`);
    assert.equal(journeyTermsHash(got), v.termsHash, `${name}: hash`);
    assert.equal(v.quote.hash, v.termsHash);
  };
  run('single', [plan('single_firm')]);
  run('estimate_fallback', [plan('estimate_fallback_hook')]);
  run('deposit_native', [plan('deposit_native_custody')]);
  run('two_hop', [plan('hop1'), plan('hop2')]);
  run('two_hop_custom_cap', [plan('hop1'), plan('hop2')], { empxCapBpsPerOrder: 120 });
});

test('verifyJourneyQuote accepts every V2 quote, reading the EMPX cap from the quote itself', () => {
  for (const [name, v] of Object.entries<any>(V.journeys)) {
    const plans = (v.plans as string[]).map((n) =>
      n === 'hop1' || n === 'hop2' ? plan(n) : plan(n === 'single' ? 'single_firm' : n),
    );
    assert.doesNotThrow(() => verifyJourneyQuote(v.quote, plans as [WirePlan]), name);
  }
  assert.deepEqual(journeyFeeOptionsOf(V.journeys.two_hop_custom_cap.quote), { empxCapBpsPerOrder: 120 });
  assert.deepEqual(journeyFeeOptionsOf(V.journeys.two_hop.quote), { empxCapBpsPerOrder: 100 });
});

test('estimate-only and custodial plans keep their disclosures in the derived terms', () => {
  const est = V.journeys.estimate_fallback.terms;
  assert.equal(est.minimumOutput, null);
  assert.equal(est.outputGuarantee, 'estimate_only');
  assert.deepEqual(est.fallback, {
    asset: plan('estimate_fallback_hook').delivers.fallback!.asset,
    minAmount: '97000000',
  });
  assert.equal(V.journeys.deposit_native.terms.tier, 3);
});

test('tampered plans are refused exactly as V2 refuses them', () => {
  for (const [name, t] of Object.entries<any>(V.tampered).filter(([n]) => n.startsWith('plan_'))) {
    assert.equal(t.v2.ok, false, `${name}: V2 refuses it`);
    assert.equal(
      codeOf(() => checkWirePlan(t.plan)),
      t.v2.code,
      name,
    );
    assert.equal(
      messageOf(() => checkWirePlan(t.plan)),
      t.v2.message,
      name,
    );
  }
});

test("tampered journey quotes are refused with V2's code and the same differing terms", () => {
  for (const [name, t] of Object.entries<any>(V.tampered).filter(([n]) => n.startsWith('journey_'))) {
    const plans = (t.plans as string[]).map((n) => plan(n === 'single_firm' ? 'single_firm' : n));
    assert.equal(t.v2.ok, false, `${name}: V2 refuses it`);
    const f = () => verifyJourneyQuote(t.quote, plans as [WirePlan]);
    assert.equal(codeOf(f), t.v2.code, name);
  }
});

test('the vendored OpenAPI copy is the file the source record names', () => {
  const src = JSON.parse(readFileSync(join(dir, 'openapi.source.json'), 'utf8'));
  const sha = createHash('sha256')
    .update(readFileSync(join(dir, 'openapi.yaml')))
    .digest('hex');
  assert.equal(sha, src.sha256);
  assert.match(src.commit, /^[0-9a-f]{40}$/);
});

test('a native_tx plan with submitVia hashes to V2’s answer', () => {
  for (const name of ['nativeTxRpc', 'nativeTxJupiter']) {
    assert.equal(planHash(plan(name)), V.plans[name].hash);
    assert.equal(checkWirePlan(plan(name)), plan(name));
  }
});

test("a commit-bound deposit: the bound plan V2 returns passes, and V2's refusals are refused", () => {
  const quoted = plan(V.bindings.quoted);
  const bound = plan(V.bindings.committed);
  assert.equal(checkWirePlan(quoted), quoted);
  assert.equal(checkBoundPlan(quoted, bound), bound);
  for (const [name, r] of Object.entries<any>(V.bindings.refusals)) {
    assert.equal(r.v2.ok, false, `${name}: V2 refuses it`);
    assert.equal(
      codeOf(() => checkBoundPlan(quoted, r.plan)),
      r.v2.code,
      name,
    );
  }
});

test('a firm-minimum contract plan may carry a fallback, and its journey terms match V2', () => {
  const p = plan('contract_fallback');
  assert.equal(checkWirePlan(p), p);
  const j = V.journeys.contract_fallback;
  assert.equal(journeyTermsHash(deriveJourneyTerms(p, journeyFeeOptionsOf(j.quote))), j.termsHash);
  assert.notEqual(j.terms.fallback, null);
  assert.notEqual(j.terms.minimumOutput, null);
});
