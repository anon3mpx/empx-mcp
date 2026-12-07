// Fixtures for the V2 tests: a sealed plan and its journey quote, built with the
// same hash and derivation the client verifies with. Because they are built by
// the code under test, tamper tests are meaningful but they do not prove the port
// matches the server; the contract tests pin that separately.
import { planHash, type WirePlan } from './domain/plan.js';
import {
  deriveJourneyTerms,
  deriveTwoHopTerms,
  journeyTermsHash,
  type WireJourneyQuote,
} from './domain/journeyQuote.js';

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
    guarantee: {
      tier: 1,
      assumptions: ['circle-attestation'],
      settlementGuarantee: 'contract',
      output: 'firm_minimum',
    },
    steps: [
      {
        id: 'approve-1',
        type: 'approve',
        dependsOn: [],
        walletMode: 'evm-signer',
        expiresAt: NOW + 600,
        readiness: 'executable',
        chain: 'eip155:8453',
        token: USDC_BASE,
        spender: ROUTER,
        amount: '100000000',
      },
      {
        id: 'sign-1',
        type: 'typed_sign',
        purpose: 'empx-order',
        dependsOn: ['approve-1'],
        walletMode: 'evm-signer',
        expiresAt: NOW + 600,
        readiness: 'executable',
        domain: { name: 'EMPX', version: '1', chainId: 8453, verifyingContract: ROUTER },
        types: { Order: [{ name: 'amount', type: 'uint256' }] },
        primaryType: 'Order',
        message: { amount: '100000000' },
      },
      {
        id: 'wait-1',
        type: 'wait',
        dependsOn: ['sign-1'],
        walletMode: 'server',
        expiresAt: NOW + 600,
        readiness: 'informational',
        until: 'delivered',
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

// ── empseal: the V2 same-chain swap rail (empx-core providerRails/swapOnly.ts) ──
import { Interface, getAddress } from 'ethers';
import { getChainConfig } from 'empx-swap-sdk';
import { empsealRouter } from '../autonomous/empsealRouters.js';
import type { WireStep } from './domain/plan.js';

export const EMPSEAL_CHAIN = 8453;
export const WETH_BASE = '0x4200000000000000000000000000000000000006';
const USDC_BASE_ADDRESS = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const DUMMY_ADAPTER = '0x3333333333333333333333333333333333333333';
const EMPSEAL_ABI = new Interface([
  'function swapNoSplit((uint256 amountIn, uint256 amountOut, address[] path, address[] adapters) _trade, address _to, uint256 _fee)',
  'function swapNoSplitToETH((uint256 amountIn, uint256 amountOut, address[] path, address[] adapters) _trade, address _to, uint256 _fee)',
]);

/** A sealed empseal plan shaped exactly as empx-core builds it: approve the router, then one swap call.
 *  The router defaults to V2's pin for the chain (empsealRouters.ts), and the calldata is a real swapNoSplit. */
export function empsealPlan(
  o: {
    chainId?: number;
    wallet?: string;
    amountIn?: string;
    minimumOut?: string;
    to?: string;
    toNative?: boolean;
    router?: string;
    extraSteps?: WireStep[];
    feeBps?: number;
    expiresAt?: number;
    adapters?: string[];
    toleranceBps?: number;
    id?: string;
  } = {},
): WirePlan {
  const chainId = o.chainId ?? EMPSEAL_CHAIN;
  const chain = `eip155:${chainId}`;
  const wallet = o.wallet ?? SENDER;
  const amountIn = o.amountIn ?? '1000000';
  // 50 bps under the quoted 310000000000000, as the router's minimum for slippageBps 50.
  const minimumOut = o.minimumOut ?? '308450000000000';
  const feeBps = o.feeBps ?? 0;
  const expiresAt = o.expiresAt ?? NOW + 60;
  const router = getAddress(o.router ?? empsealRouter(chainId) ?? getChainConfig(chainId).ROUTER_ADDRESS);
  const fromAsset = `${chain}/erc20:${USDC_BASE_ADDRESS}`;
  const toAsset = o.toNative ? `${chain}/slip44:60` : `${chain}/erc20:${WETH_BASE.toLowerCase()}`;
  const data = EMPSEAL_ABI.encodeFunctionData(o.toNative ? 'swapNoSplitToETH' : 'swapNoSplit', [
    [BigInt(amountIn), BigInt(minimumOut), [USDC_BASE_ADDRESS, WETH_BASE], o.adapters ?? [DUMMY_ADAPTER]],
    getAddress(o.to ?? wallet),
    feeBps,
  ]);
  const base = { expiresAt, readiness: 'executable' as const, walletMode: 'evm-signer' as const };
  return sealWirePlan({
    schemaVersion: 1,
    version: 1,
    id: o.id ?? 'plan-empseal:1',
    expiresAt,
    journey: { from: amt(fromAsset, amountIn), toAsset, recipient: wallet, sender: wallet },
    compiled: { rail: 'empseal', shape: 'C' },
    amounts: { quoted: amt(toAsset, '310000000000000', 18), minimum: amt(toAsset, minimumOut, 18) },
    delivers: { asset: toAsset, minAmount: minimumOut, isRequested: true },
    guarantee: { tier: 1, assumptions: ['dex-liquidity'], settlementGuarantee: 'contract', output: 'firm_minimum' },
    steps: [
      {
        ...base,
        id: 'source-approve',
        dependsOn: [],
        type: 'approve',
        chain,
        token: fromAsset,
        spender: router,
        amount: amountIn,
      },
      { ...base, id: 'source-swap', dependsOn: ['source-approve'], type: 'tx', chain, to: router, data, value: '0' },
      ...(o.extraSteps ?? []),
    ],
    verify: { allowedTargets: [router], allowedSpenders: [router], expectedRecipient: wallet },
    fees: { maxTotalBps: feeBps, breakdown: [] },
    slippage: { version: 1, toleranceBps: o.toleranceBps ?? 50, origin: 'caller' },
  });
}
