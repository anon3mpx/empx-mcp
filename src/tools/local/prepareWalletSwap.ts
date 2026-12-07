// src/tools/prepareWalletSwap.ts
//
// Local SDK helper: builds the swap calldata in-process from the EMPX router,
// with no V2 API plan, no partner quota and no server-side policy. Same-chain
// swaps with a verified V2 plan go through quoteTransfer and commitTransfer.
import { createRouter, prepareWalletSwap } from 'empx-swap-sdk';
import type { EmpxMcpConfig } from '../../config/config.js';
import { resolveRpcProvider } from '../../runtime/rpc.js';

interface PrepareWalletSwapArgs {
  chainId: number;
  account: string;
  amountIn: string;
  tokenIn: string;
  tokenOut: string;
  recipient: string;
  maxSteps?: number;
  slippageBps?: number;
  approvalMode?: 'exact' | 'unlimited';
}

/** Builds the plan. `eip1193Provider` is deliberately NOT accepted as an
 *  argument: it is a live object with methods, which cannot cross a JSON tool
 *  call. Without it the SDK cannot sniff wallet capabilities, so `batch` and
 *  `permit` are unreachable here and the plan settles on `approval-then-swap`
 *  (or `swap-only` when allowance already suffices). That is a complete and
 *  correct plan -- just two transactions rather than one -- and the tool
 *  description says so rather than leaving a caller to wonder why `walletCalls`
 *  never appears. A wallet-connected caller should use the SDK directly to get
 *  the batched path. */
export async function handlePrepareWalletSwap(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const a = args as unknown as PrepareWalletSwapArgs;

  for (const field of ['chainId', 'account', 'amountIn', 'tokenIn', 'tokenOut', 'recipient'] as const) {
    if (a[field] === undefined || a[field] === null) throw new Error(`prepareWalletSwap: '${field}' is required`);
  }

  const router = createRouter(a.chainId, resolveRpcProvider(config) as any);

  const plan = await prepareWalletSwap({
    router,
    account: a.account,
    amountIn: a.amountIn,
    tokenIn: a.tokenIn,
    tokenOut: a.tokenOut,
    recipient: a.recipient,
    maxSteps: a.maxSteps,
    slippageBps: a.slippageBps,
    approvalMode: a.approvalMode,
  } as any);

  return plan;
}
