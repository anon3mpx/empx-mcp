// src/tools/priceImpact.ts
//
// Price impact + per-hop route breakdown.
//
// WHY THIS LIVES HERE AND NOT IN A GENERIC AGGREGATOR
// EmpX owns the router, so `getTradeInfo` hands back the full internals of the
// route it chose: `amounts[]` (a balance at every node), `path[]` and
// `adapters[]` -- verified against the installed SDK's own types.d.ts:47-62,
// not recalled. An aggregator that only sees a final amountOut cannot produce
// the breakdown below at all.
//
// HOW THE REFERENCE RATE IS CHOSEN -- the load-bearing decision
// Price impact is "how much worse is my rate than the undisturbed rate". The
// tempting undisturbed rate is a 1-unit probe. On an AMM that is wrong, and
// wrong in the worst direction: a 1-token probe routes through whatever thin
// pool happens to look good at that size. Measured on Optimism, USDC->USDT,
// same pair, same moment (recorded in swapTools.ts):
//     1 USDC  -> 528.0064 USDT  (4 hops, thin)
//     100     ->  97.7498 USDT  (2 hops)
// A probe-based impact number there would report a catastrophic ~99% impact on
// a perfectly healthy 100-USDC trade.
//
// So the reference is itself a REAL QUOTE AT A REAL SIZE: a ~$100-equivalent
// notional, obtained by routing $100 of the chain's canonical stable into
// tokenIn and quoting THAT. Both legs are real routes at real sizes. Nothing
// is scaled.
import { JsonRpcProvider } from 'ethers';
import { createRouter, getChainConfig } from 'empx-swap-sdk';
import type { EmpxMcpConfig } from '../../config/config.js';
import { resolveRpcProvider } from '../../runtime/rpc.js';
import { withRpcRetry } from '../../runtime/rpcRetry.js';
import { labelTokens } from './discovery.js';

export interface TokenMeta {
  symbol?: string;
  decimals?: number;
}

export interface Hop {
  index: number;
  tokenIn: string;
  tokenOut: string;
  symbolIn?: string;
  symbolOut?: string;
  amountIn: string;
  amountOut: string;
  adapter: string;
  /** Human-unit rate for this leg, or null when decimals are unknown. A raw
   *  ratio across mismatched decimals is not a rate, it is a lie with a
   *  plausible magnitude, so it is withheld rather than guessed. */
  rate: number | null;
}

/** Human-unit output-per-input. `null` on a zero input rather than Infinity,
 *  because Infinity survives JSON.stringify as `null` anyway and would arrive
 *  at the model indistinguishable from "not computed". */
export function effectiveRate(
  amountInRaw: string,
  decimalsIn: number | undefined,
  amountOutRaw: string,
  decimalsOut: number | undefined,
): number | null {
  if (decimalsIn === undefined || decimalsOut === undefined) return null;
  const inHuman = Number(BigInt(amountInRaw)) / 10 ** decimalsIn;
  const outHuman = Number(BigInt(amountOutRaw)) / 10 ** decimalsOut;
  if (!(inHuman > 0)) return null;
  return outHuman / inHuman;
}

/** Impact in basis points: how far the achieved rate falls short of the
 *  reference rate.
 *
 *  A NEGATIVE result is meaningful and is deliberately not clamped. It means
 *  the larger trade got a BETTER rate than the $100 reference -- which happens
 *  whenever the reference size is too small to unlock the deep route. That is
 *  the single most actionable signal this tool produces: it says "your size is
 *  fine, the small quote was the unrepresentative one". */
export function computeImpactBps(actualRate: number | null, referenceRate: number | null): number | null {
  if (actualRate === null || referenceRate === null) return null;
  if (!(referenceRate > 0)) return null;
  return Math.round((1 - actualRate / referenceRate) * 10_000);
}

/** Chains `amounts[]` into per-hop legs.
 *
 *  The SDK contract, from types.d.ts: amounts.length === path.length, and
 *  adapters.length === path.length - 1. Both are asserted rather than
 *  defensively truncated -- a truncated breakdown looks correct and silently
 *  omits a hop, which is worse than an error. */
export function buildHops(path: string[], amounts: string[], adapters: string[], meta: Map<string, TokenMeta>): Hop[] {
  if (!Array.isArray(path) || path.length < 2) return [];
  if (amounts.length !== path.length) {
    throw new Error(
      `Route is inconsistent: ${amounts.length} amounts for ${path.length} path entries. ` +
        'The SDK returns one amount per node; refusing to report a partial breakdown.',
    );
  }
  if (adapters.length !== path.length - 1) {
    throw new Error(
      `Route is inconsistent: ${adapters.length} adapters for ${path.length - 1} hops. ` +
        'Refusing to report a breakdown that omits or invents a pool.',
    );
  }

  const hops: Hop[] = [];
  for (let i = 0; i < path.length - 1; i++) {
    const tokenIn = path[i];
    const tokenOut = path[i + 1];
    const mIn = meta.get(tokenIn.toLowerCase());
    const mOut = meta.get(tokenOut.toLowerCase());
    hops.push({
      index: i,
      tokenIn,
      tokenOut,
      symbolIn: mIn?.symbol,
      symbolOut: mOut?.symbol,
      amountIn: amounts[i],
      amountOut: amounts[i + 1],
      adapter: adapters[i],
      rate: effectiveRate(amounts[i], mIn?.decimals, amounts[i + 1], mOut?.decimals),
    });
  }
  return hops;
}

function requireNumber(args: Record<string, unknown>, key: string): number {
  const v = args[key];
  if (typeof v !== 'number') throw new Error(`${key} is required and must be a number`);
  return v;
}
function requireString(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== 'string') throw new Error(`${key} is required and must be a string`);
  return v;
}
function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  return typeof v === 'number' ? v : undefined;
}

/** resolveRpcProvider returns `string | Provider | undefined` -- in the common
 *  'private' and 'public' modes it is a URL or nothing, NOT an object with
 *  getBlockNumber(). Calling provider.getBlockNumber() on it therefore always
 *  threw, which a catch turned into "block unknown", which the warning list
 *  then reported as "the chain advanced between the two quotes".
 *
 *  That is the exact failure mode this whole module exists to avoid: a
 *  confident statement about something that was never measured. Found by
 *  running the tool against Optimism, not by a unit test -- the type is
 *  `string | Provider`, so both branches typecheck. */
function blockReaderFor(config: EmpxMcpConfig, chainId: number): { getBlockNumber(): Promise<number> } | undefined {
  const resolved = resolveRpcProvider(config);
  if (resolved && typeof resolved !== 'string' && typeof (resolved as any).getBlockNumber === 'function') {
    return resolved as any;
  }
  const url = typeof resolved === 'string' ? resolved : (getChainConfig(chainId) as any)?.rpcUrl;
  if (!url) return undefined;
  return new JsonRpcProvider(url, chainId, { staticNetwork: true, batchMaxCount: 5 }) as any;
}

export async function handleGetPriceImpact(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const chainId = requireNumber(args, 'chainId');
  const tokenIn = requireString(args, 'tokenIn');
  const tokenOut = requireString(args, 'tokenOut');
  const amountIn = requireString(args, 'amountIn');
  const maxSteps = optionalNumber(args, 'maxSteps');
  const slippageBps = optionalNumber(args, 'slippageBps');
  const referenceUsd = optionalNumber(args, 'referenceUsd') ?? 100;

  const chain = getChainConfig(chainId) as any;
  if (!chain) throw new Error(`Unknown chainId ${chainId}. Call listChains to see supported chains.`);

  if (tokenIn.toLowerCase() === tokenOut.toLowerCase()) {
    throw new Error(
      'tokenIn and tokenOut are the same token, so there is no trade and no price impact. ' +
        'Pass two different token addresses.',
    );
  }
  const router = createRouter(chainId, resolveRpcProvider(config) as any);
  const blockReader = blockReaderFor(config, chainId);

  const stable = chain.USD_STABLE as string | undefined;
  const stableDecimals = Number(chain.USD_STABLE_DECIMALS ?? 6);
  const referenceRaw = (BigInt(Math.round(referenceUsd)) * 10n ** BigInt(stableDecimals)).toString();

  const [decimalsIn, decimalsOut] = await Promise.all([
    withRpcRetry(() => router.getTokenDecimals(tokenIn)).then(Number),
    withRpcRetry(() => router.getTokenDecimals(tokenOut)).then(Number),
  ]);

  const blockBefore = blockReader
    ? await withRpcRetry(() => blockReader.getBlockNumber()).catch(() => undefined)
    : undefined;

  const actual: any = await withRpcRetry(() => router.getTradeInfo(amountIn, tokenIn, tokenOut, maxSteps, slippageBps));
  const actualRate = effectiveRate(amountIn, decimalsIn, actual.amountOut, decimalsOut);

  let referenceAmountIn: string | undefined;
  let referenceUnavailable: string | undefined;

  if (!stable) {
    referenceUnavailable =
      `Chain ${chainId} has no canonical stable configured, so no dollar-denominated reference ` +
      'size can be built. The per-hop breakdown below is still exact.';
  } else if (tokenIn.toLowerCase() === stable.toLowerCase()) {
    referenceAmountIn = referenceRaw;
  } else {
    try {
      const sizing: any = await withRpcRetry(() =>
        router.getTradeInfo(referenceRaw, stable, tokenIn, maxSteps, slippageBps),
      );
      referenceAmountIn = String(sizing.amountOut);
    } catch (e) {
      referenceUnavailable =
        `Could not price a ${referenceUsd}-dollar reference size in ${tokenIn} ` +
        `(${(e as Error).message}). Impact is reported as null rather than guessed.`;
    }
  }

  let referenceRate: number | null = null;
  let reference: any;
  if (referenceAmountIn && BigInt(referenceAmountIn) > 0n) {
    try {
      reference = await withRpcRetry(() =>
        router.getTradeInfo(referenceAmountIn as string, tokenIn, tokenOut, maxSteps, slippageBps),
      );
      referenceRate = effectiveRate(referenceAmountIn, decimalsIn, reference.amountOut, decimalsOut);
    } catch (e) {
      referenceUnavailable = `Reference-size quote failed (${(e as Error).message}).`;
    }
  }

  const blockAfter = blockReader
    ? await withRpcRetry(() => blockReader.getBlockNumber()).catch(() => undefined)
    : undefined;

  const meta = await labelTokens(config, chainId, actual.path ?? []).catch(() => new Map<string, TokenMeta>());
  const hops = buildHops(actual.path ?? [], actual.amounts ?? [], actual.adapters ?? [], meta);
  const priceImpactBps = computeImpactBps(actualRate, referenceRate);

  const tradeIsSmallerThanReference = referenceAmountIn !== undefined && BigInt(amountIn) < BigInt(referenceAmountIn);

  const blocksMeasured = blockBefore !== undefined && blockAfter !== undefined;
  const sameBlock = blocksMeasured && blockBefore === blockAfter;
  const blocksAdvanced = blocksMeasured && blockBefore !== blockAfter;
  const blockGap = blocksAdvanced ? Math.abs((blockAfter as number) - (blockBefore as number)) : 0;

  return {
    priceImpactBps,
    priceImpactPercent: priceImpactBps === null ? null : priceImpactBps / 100,
    actual: {
      amountIn,
      amountOut: actual.amountOut,
      effectiveRate: actualRate,
      hops: hops.length,
    },
    reference:
      referenceAmountIn === undefined
        ? null
        : {
            notionalUsd: referenceUsd,
            amountIn: referenceAmountIn,
            amountOut: reference?.amountOut ?? null,
            effectiveRate: referenceRate,
            hops: Math.max((reference?.path?.length ?? 1) - 1, 0),
            basis:
              `A real quote at a real ${referenceUsd}-dollar size, NOT a 1-unit probe. On an AMM a ` +
              '1-unit probe routes through whichever thin pool looks best at that size and produces a ' +
              'confidently wrong baseline.',
          },
    route: hops,
    slippage: {
      slippageBps: slippageBps ?? null,
      note:
        'Slippage is applied once to the final output, not per hop, so there is no per-hop ' +
        'slippage to report. route[].rate is the realised rate of each leg before slippage.',
      totalFeeBps: actual.totalFeeBps ?? null,
      feeBps: actual.fee ?? null,
      affiliateFee: actual.affiliateFee ?? null,
    },
    quotedAtBlock: sameBlock ? blockBefore : null,
    blockRange: blocksAdvanced ? { from: blockBefore, to: blockAfter } : null,
    blocksMeasured,
    reconciliation: {
      note:
        'route[0].amountIn is your amountIn MINUS the protocol fee, and the last hop output is ' +
        'BEFORE slippage. amountOut is that figure minus slippageBps, i.e. the minimum you accept.',
      feeBps: Number(actual.totalFeeBps ?? 0),
      amountInAfterFee: (actual.amounts ?? [])[0] ?? null,
      outputBeforeSlippage: (actual.amounts ?? []).slice(-1)[0] ?? null,
      amountOutAfterSlippage: actual.amountOut,
    },
    warnings: [
      ...(referenceUnavailable ? [referenceUnavailable] : []),
      ...(tradeIsSmallerThanReference
        ? [
            `Your trade is SMALLER than the ${referenceUsd}-dollar reference, so this compares a small trade against a larger baseline. Lower referenceUsd for a meaningful number at this size.`,
          ]
        : []),
      ...(priceImpactBps !== null && priceImpactBps < 0
        ? [
            'Impact is NEGATIVE: this size gets a BETTER rate than the reference size, because the larger amount unlocks a deeper route. Your size is not the problem; the smaller quote was the unrepresentative one.',
          ]
        : []),
      ...(blockGap >= 2
        ? [
            `The chain advanced ${blockGap} blocks between the two quotes, which is more than the one-block drift inherent to making two sequential calls. Treat the comparison as approximate and re-run if the number is close to a decision boundary.`,
          ]
        : []),
      ...(!blocksMeasured
        ? [
            'Block numbers could not be read, so it is UNKNOWN whether both quotes came from the same block. This is not a claim that they did not.',
          ]
        : []),
      ...(hops.length >= 3
        ? [
            `This route crosses ${hops.length} pools. Long routes are more sensitive to size and to other traders landing first.`,
          ]
        : []),
    ],
  };
}
