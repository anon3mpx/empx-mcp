// Fixtures for the V2 tests: a sealed plan and its journey quote, built with the
// same hash and derivation the client verifies with. Because they are built by
// the code under test, tamper tests are meaningful but they do not prove the port
// matches the server; the contract tests pin that separately.
import { planHash, type WirePlan } from './plan.js';
import { deriveJourneyTerms, deriveTwoHopTerms, journeyTermsHash, type WireJourneyQuote } from './journeyQuote.js';

export const USDC_BASE = 'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
export const USDC_OP = 'eip155:10/erc20:0x0b2c639c533813f4aa9d7837caf62653d097ff85';
export const SENDER = '0x1111111111111111111111111111111111111111';
export const ROUTER = '0x2222222222222222222222222222222222222222';
export const NOW = 1_800_000_000;

const amt = (asset: string, amount: string, decimals = 6) => ({ asset, amount, decimals });

export function sealWirePlan(p: Omit<WirePlan, 'hash'>): WirePlan {
  return { ...p, hash: planHash(p) } as WirePlan;
}

export function samplePlan(over: Partial<Omit<WirePlan, 'hash'>> = {}): WirePlan {
  return sealWirePlan({
    schemaVersion: 1,
    version: 1,
    id: 'plan-1',
    expiresAt: NOW + 600,
    journey: { from: amt(USDC_BASE, '100000000'), toAsset: USDC_OP, recipient: SENDER },
    compiled: { rail: 'cctp', shape: 'A' },
    amounts: { quoted: amt(USDC_OP, '99500000'), minimum: amt(USDC_OP, '99000000') },
    delivers: { asset: USDC_OP, minAmount: '99000000', isRequested: true },
    guarantee: { tier: 1, assumptions: ['circle-attestation'], settlementGuarantee: 'contract', output: 'firm_minimum' },
    steps: [
      {
        id: 'approve-1', type: 'approve', dependsOn: [], walletMode: 'evm-signer', expiresAt: NOW + 600,
        readiness: 'executable', chain: 'eip155:8453', token: USDC_BASE, spender: ROUTER, amount: '100000000',
      },
      {
        id: 'sign-1', type: 'typed_sign', purpose: 'empx-order', dependsOn: ['approve-1'], walletMode: 'evm-signer',
        expiresAt: NOW + 600, readiness: 'executable',
        domain: { name: 'EMPX', version: '1', chainId: 8453, verifyingContract: ROUTER },
        types: { Order: [{ name: 'amount', type: 'uint256' }] }, primaryType: 'Order', message: { amount: '100000000' },
      },
      {
        id: 'wait-1', type: 'wait', dependsOn: ['sign-1'], walletMode: 'server', expiresAt: NOW + 600,
        readiness: 'informational', until: 'delivered',
      },
    ],
    verify: { allowedTargets: [ROUTER], allowedSpenders: [ROUTER], expectedRecipient: SENDER },
    fees: {
      maxTotalBps: 150,
      breakdown: [
        { kind: 'protocol', amount: amt(USDC_BASE, '300000') },
        { kind: 'relayer', amount: amt(USDC_BASE, '200000') },
      ],
    },
    slippage: { version: 1, toleranceBps: 50, origin: 'default' },
    ...over,
  });
}

export function sampleJourney(plan: WirePlan): WireJourneyQuote {
  const terms = deriveJourneyTerms(plan);
  return {
    ...terms,
    hash: journeyTermsHash(terms),
    assessment: null,
    etaSec: 120,
    choice: { selected: 'direct', reason: 'a single order carries the whole journey', directAvailable: true },
    ranking: { rank: 1, basis: 'enforced-minimum', reasons: ['highest enforced minimum'] },
  };
}

/** One offer as the API sends it: { rank, journey, execution: { plan } }. */
export function wireOffer(plan: WirePlan, rank = 1) {
  return { rank, journey: sampleJourney(plan), execution: { plan } };
}

export const USDC_ARB = 'eip155:42161/erc20:0xaf88d065e77c8cc2239327c5edb3a432268e5831';

/** A two-order journey: Base USDC -> Optimism USDC (hop 1), then Optimism USDC -> Arbitrum USDC (hop 2). */
export function sampleTwoHop() {
  const hop1 = samplePlan({ id: 'hop1' });
  const hop2 = samplePlan({
    id: 'hop2',
    journey: { from: amt(USDC_OP, '99000000'), toAsset: USDC_ARB, recipient: SENDER },
    amounts: { quoted: amt(USDC_ARB, '98500000'), minimum: amt(USDC_ARB, '98000000') },
    delivers: { asset: USDC_ARB, minAmount: '98000000', isRequested: true },
    fees: { maxTotalBps: 150, breakdown: [{ kind: 'protocol', amount: amt(USDC_OP, '300000') }] },
  });
  const terms = deriveTwoHopTerms(hop1, hop2);
  const journey: WireJourneyQuote = {
    ...terms,
    hash: journeyTermsHash(terms),
    assessment: null,
    etaSec: 600,
    choice: { selected: 'two_hop', reason: 'no direct route', directAvailable: false },
    ranking: { rank: 1, basis: 'enforced-minimum', reasons: [] },
  };
  return { hop1, hop2, journey };
}
