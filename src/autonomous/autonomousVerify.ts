// src/v2/autonomousVerify.ts
//
// What autonomous mode checks before its agent wallet signs a V2 plan. Only one
// shape is ever signed: the empseal same-chain swap, which is an `approve` of the
// router (`source-approve`) followed by one router call (`source-swap`). Every
// field that decides where funds go is checked here, against what the agent asked
// for and against the router V2 pins (empsealRouters.ts), never against the plan's
// own lists. Mirrors empx-core (read 2026-12-02):
//   runtime/src/providerRails/swapOnly.ts   the rail and its plan
//   runtime/src/providerRails/sourceSwap.ts sourceSwapParts (step ids and shapes)
//   verify/src/sourceSwap.ts                EMPSEAL_SWAP and decodeEmpsealSwap
import { Interface, getAddress } from 'ethers';
import { canonicalCaip19, toAssetId } from '../runtime/caip.js';
import { empsealRouter } from './empsealRouters.js';
import type { WirePlan, WireStep } from '../v2/domain/plan.js';

export const EMPSEAL_RAIL = 'empseal';
export const EMPSEAL_SWAP = new Interface([
  'function swapNoSplit((uint256 amountIn, uint256 amountOut, address[] path, address[] adapters) _trade, address _to, uint256 _fee)',
  'function swapNoSplitToETH((uint256 amountIn, uint256 amountOut, address[] path, address[] adapters) _trade, address _to, uint256 _fee)',
]);
/** The most aggregator fee an agent signs, whatever the plan allows. A plan's own fee field cannot
 *  vouch for itself; a higher fee needs a person. */
export const MAX_SWAP_FEE_BPS = 100;
const BPS = 10_000n;
const APPROVE_STEP = 'source-approve';
const SWAP_STEP = 'source-swap';

export interface AutonomousSwapWant {
  chainId: number;
  /** ERC-20 address; native input is refused before this is called. */
  tokenIn: string;
  /** Base units. */
  amountIn: string;
  /** ERC-20 address or 'NATIVE'. */
  tokenOut: string;
  wallet: string;
  /** Unix seconds. */
  now: number;
  /** The agent's own tolerance: the signed minimum may not be lower than it allows. */
  slippageBps: number;
  /** For a native output: the pinned router's WNATIVE(), read on-chain, as V2's verifier reads it. */
  wrappedNative?: string;
}
export interface VerifiedSwap {
  approve: Extract<WireStep, { type: 'approve' }>;
  swap: Extract<WireStep, { type: 'tx' }>;
  router: string;
  minimumOut: string;
}

const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** Same 20-byte address, case ignored (a miscased checksum still names the same account). */
const same = (a: string, b: string) =>
  HEX_ADDRESS.test(a) && HEX_ADDRESS.test(b) && a.toLowerCase() === b.toLowerCase();

/** Throws Error(reason) on the first violation; the caller reports it as UNSAFE_PLAN. */
export function verifyAutonomousSwap(plan: WirePlan, want: AutonomousSwapWant): VerifiedSwap {
  const fail = (m: string): never => {
    throw new Error(m);
  };
  const chain = `eip155:${want.chainId}`;
  const nativeOut = want.tokenOut.toUpperCase() === 'NATIVE';

  // 1. rail
  if (plan.compiled.rail !== EMPSEAL_RAIL) fail(`the plan is on rail ${plan.compiled.rail}, not an empseal swap`);
  // 2. expiry
  if (plan.expiresAt <= want.now) fail('the plan expired before it could be signed; run the trade again');
  // 3. recipient: everything goes to the agent wallet
  for (const [what, addr] of [
    ['journey sender', plan.journey.sender ?? ''],
    ['journey recipient', plan.journey.recipient],
    ['verify.expectedRecipient', plan.verify.expectedRecipient],
  ] as const) {
    if (!same(addr, want.wallet)) fail(`the plan's ${what} ${addr} is not the agent wallet: wrong recipient`);
  }
  // 4. the trade asked for
  const fromAsset = toAssetId(want.tokenIn, want.chainId);
  const toAsset = toAssetId(want.tokenOut, want.chainId);
  if (
    canonicalCaip19(plan.journey.from.asset) !== fromAsset ||
    plan.journey.from.amount !== want.amountIn ||
    canonicalCaip19(plan.journey.toAsset) !== toAsset
  )
    fail('the plan is for a different trade than the one requested');
  // 5. exactly approve then swap, both executable by this signer on this chain
  const [approve, swap, ...rest] = plan.steps;
  if (
    rest.length > 0 ||
    approve?.type !== 'approve' ||
    approve.id !== APPROVE_STEP ||
    approve.dependsOn.length !== 0 ||
    swap?.type !== 'tx' ||
    swap.id !== SWAP_STEP ||
    swap.dependsOn.length !== 1 ||
    swap.dependsOn[0] !== APPROVE_STEP
  )
    fail(`the plan must be exactly ${APPROVE_STEP} then ${SWAP_STEP}: refusing an unexpected step`);
  const a = approve as Extract<WireStep, { type: 'approve' }>;
  const s = swap as Extract<WireStep, { type: 'tx' }>;
  for (const st of [a, s]) {
    if (st.readiness !== 'executable' || st.walletMode !== 'evm-signer' || st.chain !== chain)
      fail(`step ${st.id} is not an executable EVM step on ${chain}`);
  }
  // 6. the router pin is V2's, never the plan's
  const pinned = empsealRouter(want.chainId) ?? '';
  if (!HEX_ADDRESS.test(pinned)) fail(`V2 pins no empseal router on chain ${want.chainId}`);
  const router = getAddress(pinned.toLowerCase());
  // 7. every target and spender is that router
  const routed = [a.spender, s.to, ...plan.verify.allowedTargets, ...plan.verify.allowedSpenders];
  if (routed.some((x) => !same(x, router))) fail(`the plan uses a router other than the pinned ${router}`);
  // 8. the approval covers exactly this trade's input
  if (canonicalCaip19(a.token) !== fromAsset || BigInt(a.amount) !== BigInt(want.amountIn))
    fail('the approval is not for exactly the input token and amount');
  // 9. an ERC-20 swap carries no native value
  if (BigInt(s.value || '0') !== 0n) fail('the swap sends native value');
  // 10. slippage: the plan may not be looser than the agent asked for
  if (!plan.slippage || plan.slippage.toleranceBps > want.slippageBps)
    fail(`the plan's slippage tolerance exceeds the requested ${want.slippageBps} bps`);
  // 11. the calldata does what the plan says
  let call;
  try {
    call = EMPSEAL_SWAP.parseTransaction({ data: s.data });
  } catch {
    call = null;
  }
  if (!call) return fail('the swap calldata is not an empseal swapNoSplit or swapNoSplitToETH call');
  const t = call.args[0] as { amountIn: bigint; amountOut: bigint; path: string[]; adapters: string[] };
  const to = call.args[1] as string;
  const fee = call.args[2] as bigint;
  const wrapped = want.wrappedNative ?? '';
  if (nativeOut && !HEX_ADDRESS.test(wrapped))
    fail("a native output needs the router's wrapped-native token, read on-chain");
  const lastHop = t.path[t.path.length - 1] ?? '';
  const outOk = nativeOut
    ? call.name === 'swapNoSplitToETH' && same(lastHop, wrapped)
    : call.name === 'swapNoSplit' && same(lastHop, want.tokenOut);
  if (
    !same(to, want.wallet) ||
    t.amountIn !== BigInt(want.amountIn) ||
    !same(t.path[0] ?? '', want.tokenIn) ||
    t.path.length < 2 ||
    t.adapters.length !== t.path.length - 1 ||
    !outOk ||
    plan.delivers.minAmount === null ||
    t.amountOut !== BigInt(plan.delivers.minAmount) ||
    fee > BigInt(plan.fees.maxTotalBps)
  )
    fail('the swap calldata does not match the plan: recipient, amounts, path or fee differ');

  // 12. the signed minimum is bounded by the quote and the agent's own tolerance, and the fee by a local cap
  const quoted = plan.amounts.quoted;
  if (canonicalCaip19(quoted.asset) !== toAsset) fail('the quoted amount is not in the requested output asset');
  const q = BigInt(quoted.amount);
  if (t.amountOut <= 0n || t.amountOut > q || t.amountOut * BPS < q * (BPS - BigInt(want.slippageBps)))
    fail(`the swap minimum ${t.amountOut} is outside ${want.slippageBps} bps of the quoted ${q}`);
  if (fee > BigInt(MAX_SWAP_FEE_BPS)) fail(`the swap fee ${fee} bps is above the local cap of ${MAX_SWAP_FEE_BPS}`);

  return { approve: a, swap: s, router, minimumOut: t.amountOut.toString() };
}
