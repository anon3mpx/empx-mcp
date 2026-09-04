// src/tools/swapTools.ts
//
// Handlers for the single-chain tools that v1 never dispatched. The schemas
// were always available (empx-swap-sdk exports them), but `server.ts` had no
// cases for them, so `tools/list` never advertised them and a call would have
// hit the `Unknown tool` default.
//
// Every function/method name below was read out of the installed package's
// own .d.ts on 2026-09-01, not recalled. Two that do NOT match their tool
// name, and would have been wrong if guessed:
//   getSupportedChains -> the real export is `getAllChains()`; there is no
//                         function called getSupportedChains anywhere.
//   getWalletBalance   -> the real export is `getNativeBalance(addrOrWallet,
//                         provider)`, a free function on ./wallet, not a
//                         router method.
import { createRouter, getAllChains, getNativeBalance, getChainConfig } from 'empx-swap-sdk';
import type { EmpxMcpConfig } from '../config.js';
import { resolveRpcProvider } from '../rpc.js';
import { withRpcRetry } from '../rpcRetry.js';
import { buildHops } from './priceImpact.js';
import { labelTokens } from './discovery.js';

/** Same ethers-v6 dual-package-hazard cast documented at length in rpc.ts and
 *  execute.ts -- resolveRpcProvider()'s Provider and createRouter()'s
 *  ProviderInput are the same runtime object, nominally incompatible only
 *  because tsc resolves them through different ESM/CJS conditional-export
 *  paths. Confined to this one helper rather than repeated per handler. */
function routerFor(config: EmpxMcpConfig, chainId: number) {
  return createRouter(chainId, resolveRpcProvider(config) as any);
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

export async function handleGetSupportedChains() {
  return getAllChains();
}

export async function handleGetWalletBalance(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const chainId = requireNumber(args, 'chainId');
  const address = requireString(args, 'address');
  const router = routerFor(config, chainId);
  const balance = await getNativeBalance(address, router.provider as any);
  return { raw: balance.raw.toString(), formatted: balance.formatted };
}

export async function handleGetTokenPriceUSD(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const router = routerFor(config, requireNumber(args, 'chainId'));
  return router.getTokenPriceUSD(requireString(args, 'tokenAddress'), optionalNumber(args, 'maxSteps'));
}

/** Values the ACTUAL amount, rather than scaling a one-token probe.
 *
 *  The SDK's own getQuoteUSD does `humanAmount * getTokenPriceUSD(token)`, and
 *  getTokenPriceUSD routes exactly 1 token. That is an order-book assumption:
 *  it treats price as a property of the token. On an AMM price is not a
 *  property of the token — it is a property of (token, size, current pool
 *  depth). The output you get for 1 unit says almost nothing about the output
 *  you get for 10,000.
 *
 *  Measured on Optimism, USDC->USDT, same pair, same moment:
 *      1 USDC   -> 528.0064 USDT   (4-hop route through thin pools)
 *      10 USDC  ->  30.4502 USDT   (4 hops)
 *      100 USDC ->  97.7498 USDT   (2 hops)
 *      10,000   -> 9774.93   USDT  (2 hops)
 *  Every one of those is a truthful answer to a different question. Scaling
 *  the first by 10,000 is the error, not the quote.
 *
 *  So we route the caller's real amount to the chain's canonical stable and
 *  report what actually comes back. `pricePerToken` is then a DERIVED
 *  effective rate at that size, which is the only sense in which a per-token
 *  price is meaningful here. */
export async function handleGetQuoteUSD(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const chainId = requireNumber(args, 'chainId');
  const tokenAddress = requireString(args, 'tokenAddress');
  const rawAmount = requireString(args, 'rawAmount');
  const chain = getChainConfig(chainId) as any;
  const router = routerFor(config, chainId);

  const stable = chain?.USD_STABLE as string | undefined;
  const stableDecimals = Number(chain?.USD_STABLE_DECIMALS ?? 6);
  if (!stable) throw new Error(`Chain ${chainId} has no canonical stable configured; cannot value in USD.`);

  const decimals = await withRpcRetry(() => router.getTokenDecimals(tokenAddress));
  const humanAmount = Number(BigInt(rawAmount)) / 10 ** Number(decimals);

  if (tokenAddress.toLowerCase() === stable.toLowerCase()) {
    return {
      usd: humanAmount,
      pricePerToken: 1,
      decimals: Number(decimals),
      humanAmount,
      quotedAtSize: true,
      basis: 'canonical stable — valued at par, no route needed',
    };
  }

  const trade = await withRpcRetry(() => router.getTradeInfo(
    rawAmount, tokenAddress, stable, optionalNumber(args, 'maxSteps'), optionalNumber(args, 'slippageBps'),
  ));
  const usd = Number((trade as any).amountOut) / 10 ** stableDecimals;

  return {
    usd,
    pricePerToken: humanAmount > 0 ? usd / humanAmount : 0,
    decimals: Number(decimals),
    humanAmount,
    quotedAtSize: true,
    hops: ((trade as any).path ?? []).length,
    basis:
      'Routed THIS amount to the chain canonical stable and reported the real output. ' +
      'pricePerToken is the effective rate AT THIS SIZE — it will differ at other sizes, ' +
      'because on an AMM the rate depends on trade size and pool depth, not on the token alone.',
  };
}

export async function handleGetMultipleTokenPricesUSD(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const addresses = args.tokenAddresses;
  if (!Array.isArray(addresses)) throw new Error('tokenAddresses is required and must be an array');
  const router = routerFor(config, requireNumber(args, 'chainId'));
  return router.getMultipleTokenPricesUSD(addresses as string[], optionalNumber(args, 'maxSteps'));
}

/** The SDK returns path/amounts/adapters as three parallel arrays, which is the
 *  right shape for calldata and the wrong shape for a model to reason about.
 *  `route` is the same data zipped into per-hop legs with symbols and a realised
 *  rate. Purely ADDITIVE -- every original TradeInfo field is still present and
 *  unchanged, so existing callers are unaffected. */
export async function handleGetTradeInfo(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const chainId = requireNumber(args, 'chainId');
  const router = routerFor(config, chainId);
  const trade: any = await router.getTradeInfo(
    requireString(args, 'amountIn'),
    requireString(args, 'tokenIn'),
    requireString(args, 'tokenOut'),
    optionalNumber(args, 'maxSteps'),
    optionalNumber(args, 'slippageBps'),
  );

  try {
    const meta = await labelTokens(config, chainId, trade.path ?? []);
    return {
      ...trade,
      route: buildHops(trade.path ?? [], trade.amounts ?? [], trade.adapters ?? [], meta),
    };
  } catch {
    return trade;
  }
}

/** `swap` is documented in the SDK as a legacy alias for `prepareSwap` -- both
 *  prepare, neither broadcasts. Kept as separate cases so an agent following
 *  either name works, rather than silently redirecting one to the other. */
export async function handlePrepareSwap(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const router = routerFor(config, requireNumber(args, 'chainId'));
  return router.prepareSwap(
    requireString(args, 'amountIn'),
    requireString(args, 'tokenIn'),
    requireString(args, 'tokenOut'),
    requireString(args, 'toAddress'),
    optionalNumber(args, 'maxSteps'),
    optionalNumber(args, 'slippageBps'),
  );
}

export async function handleCheckAllowance(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const router = routerFor(config, requireNumber(args, 'chainId'));
  const result = await router.checkAllowance(
    requireString(args, 'tokenAddress'),
    requireString(args, 'ownerAddress'),
    requireString(args, 'requiredAmount'),
  );
  return { approved: result.approved, allowance: result.allowance };
}

export async function handleGetApprovalCalldata(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const router = routerFor(config, requireNumber(args, 'chainId'));
  const amount = typeof args.amount === 'string' ? args.amount : undefined;
  return router.getApprovalCalldata(requireString(args, 'tokenAddress'), amount);
}

export async function handleGetApprovalCalldataForAmount(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const router = routerFor(config, requireNumber(args, 'chainId'));
  return router.getApprovalCalldataForAmount(requireString(args, 'tokenAddress'), {
    mode: args.mode,
    amount: args.amount,
  } as any);
}

export async function handleEstimateAffiliateEarning(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const router = routerFor(config, requireNumber(args, 'chainId'));
  return router.estimateAffiliateEarning(
    requireString(args, 'tokenAddress'),
    requireString(args, 'rawAmountIn'),
  );
}

export async function handleGetTokenDecimals(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const router = routerFor(config, requireNumber(args, 'chainId'));
  return router.getTokenDecimals(requireString(args, 'tokenAddress'));
}

export async function handleGetTokenSymbol(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const router = routerFor(config, requireNumber(args, 'chainId'));
  return router.getTokenSymbol(requireString(args, 'tokenAddress'));
}
