// src/prompts.ts
//
// MCP prompts: user-invoked templates (hosts show them as slash commands) for
// the multi-step flows. Each expands to one user message that walks the model
// through the right tools in the right order, which is exactly where agents go
// wrong -- e.g. never calling submitIntentAction, so EmpX never learns the
// intent was funded.
//
// Prompt arguments are always strings on the wire. `tools` lists what a prompt
// depends on; a prompt is hidden when EMPX_TOOLSETS / EMPX_READ_ONLY disable
// any of them. server.test.ts checks every listed tool exists.
//
// `modes` says which EMPX_EXECUTION_MODE a prompt belongs to (default: wallet
// only). The wallet-mode prompts tell the model it never signs, which is false
// in autonomous mode, so they are hidden there.
import type { ExecutionMode } from './config.js';
import { V2_PROMPTS } from './v2/prompts.js';

export interface PromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface EmpxPrompt {
  name: string;
  title: string;
  description: string;
  arguments: PromptArgument[];
  tools: readonly string[];
  /** Execution modes this prompt is offered in. Undefined means wallet only. */
  modes?: readonly ExecutionMode[];
  render: (args: Record<string, string>) => string;
}

const NEVER_SIGN =
  'You never sign or broadcast. Whenever a step produces a transaction or a message to sign, ' +
  'show it to me and wait until I confirm it is done.';

export const PROMPTS: Record<string, EmpxPrompt> = {
  cross_chain_swap: {
    name: 'cross_chain_swap',
    title: 'Cross-chain swap',
    description: 'Quote, execute, fund and track a swap between two chains.',
    arguments: [
      { name: 'fromChainId', description: 'Source chain id, e.g. 1', required: true },
      { name: 'fromToken', description: 'Source token symbol or address', required: true },
      { name: 'amount', description: 'Amount in human units, e.g. 1.5', required: true },
      { name: 'toChainId', description: 'Destination chain id', required: true },
      { name: 'toToken', description: 'Destination token symbol or address (or BTC/SOL/DOGE)', required: true },
      { name: 'wallet', description: 'Source wallet address', required: true },
    ],
    tools: ['findTokens', 'quote', 'execute', 'buildIntentActionMessage', 'submitIntentAction', 'status'],
    render: (a) => `Swap ${a.amount} ${a.fromToken} on chain ${a.fromChainId} to ${a.toToken} on chain ${a.toChainId} for wallet ${a.wallet}.

1. Resolve both tokens with findTokens on their own chains, and convert ${a.amount} to raw units with the source token's decimals.
2. Call quote and show me the expected output, fees and ETA. Wait for my go-ahead.
3. Call execute with a fresh idempotencyKey. If it fails with a timeout, retry with the SAME key.
4. Show me the funding transaction from integration. Wait until I give you the source tx hash.
5. Call buildIntentActionMessage (action 'submitted', with that srcTxHash), show me the message to sign, then call submitIntentAction with my signature and the exact timestamp and nonce, within 60 seconds.
6. Poll status until settled or failed. If it fails, tell me whether canRequestRefund is true.

${NEVER_SIGN}`,
  },

  track_intent: {
    name: 'track_intent',
    title: 'Track cross-chain intent',
    description: 'Report where a cross-chain intent is and what, if anything, needs doing.',
    arguments: [{ name: 'intentId', description: 'bytes32 intent id (0x + 64 hex)', required: true }],
    tools: ['status'],
    modes: ['wallet', 'autonomous'],
    render: (a) => `Check cross-chain intent ${a.intentId} with status.

Tell me its state in one line. If srcTxHash is empty, the intent was probably never reported as funded: say so, and that it needs its 'submitted' acknowledgement (confirmSubmitted if this server is in autonomous mode, otherwise buildIntentActionMessage and submitIntentAction). If it failed, say whether canRequestRefund or canCancel is true and what the next step is. If it is in progress, give the ETA.`,
  },

  liquidate_wallet: {
    name: 'liquidate_wallet',
    title: 'Consolidate wallet into one token',
    description: 'Scan a wallet and quote swapping its balances into a single token.',
    arguments: [
      { name: 'wallet', description: 'Wallet address to consolidate', required: true },
      { name: 'chainIds', description: 'Comma-separated chain ids to scan, up to 5', required: true },
      { name: 'outputToken', description: 'Token to consolidate into (symbol or address)', required: true },
      { name: 'outputChainId', description: 'Chain to receive the output on', required: true },
    ],
    tools: ['scanWallet', 'findTokens', 'basket', 'executeBasket', 'basketLegSubmitted', 'basketStatus'],
    render: (a) => `Consolidate wallet ${a.wallet} on chains ${a.chainIds} into ${a.outputToken} on chain ${a.outputChainId}.

1. scanWallet on those chains. List what you found with rough USD values and ask me which balances to include. Leave gas money on each chain unless I say otherwise.
2. Resolve ${a.outputToken} with findTokens on chain ${a.outputChainId}.
3. Quote with basket, mode 'wallet-liquidator' (at most 5 inputs per basket). Show per-leg estimates and any skipped legs. Wait for my go-ahead.
4. executeBasket with the basketId, expectedQuoteVersion from the quote, and a fresh idempotencyKey.
5. For each leg, show me the transaction. After I broadcast it, call basketLegSubmitted with the tx hash.
6. Track with basketStatus until every leg is done.

${NEVER_SIGN}`,
  },

  rebalance_portfolio: {
    name: 'rebalance_portfolio',
    title: 'Rebalance portfolio',
    description: 'Plan and quote a rebalance of a wallet toward a target allocation.',
    arguments: [
      { name: 'wallet', description: 'Wallet address', required: true },
      { name: 'chainIds', description: 'Comma-separated chain ids to include, up to 5', required: true },
      { name: 'target', description: 'Target allocation, e.g. "50% USDC on Base, 50% ETH on Arbitrum"', required: true },
    ],
    tools: ['scanWallet', 'findTokens', 'getQuoteUSD', 'basket', 'executeBasket', 'basketLegSubmitted', 'basketStatus'],
    render: (a) => `Rebalance wallet ${a.wallet} across chains ${a.chainIds} toward: ${a.target}.

1. scanWallet, then value each balance with getQuoteUSD (never multiply a unit price by a balance).
2. Show the current allocation next to the target and the trades needed. Skip trades too small to be worth the fees, and say which you skipped.
3. Quote with basket (mode 'one-to-many' or 'many-to-many' as fits). Show estimates. Wait for my go-ahead.
4. executeBasket with a fresh idempotencyKey, then for each leg show me the transaction and call basketLegSubmitted after I broadcast it.
5. Track with basketStatus until done.

${NEVER_SIGN}`,
  },
};

PROMPTS.autonomous_swap = {
  name: 'autonomous_swap',
  title: 'Autonomous swap (agent wallet)',
  description: 'Swap from the agent wallet, same-chain or cross-chain, and see it through to settlement.',
  arguments: [
    { name: 'fromChainId', description: 'Source chain id, e.g. 8453', required: true },
    { name: 'fromToken', description: 'Source token symbol or address', required: true },
    { name: 'amount', description: 'Amount in human units, e.g. 1.5', required: true },
    { name: 'toChainId', description: 'Destination chain id (EVM)', required: true },
    { name: 'toToken', description: 'Destination token symbol or address', required: true },
  ],
  tools: ['agentWalletStatus', 'findTokens', 'quote', 'executeAndSend', 'confirmSubmitted', 'status'],
  modes: ['autonomous'],
  render: (a) => `From the agent wallet, swap ${a.amount} ${a.fromToken} on chain ${a.fromChainId} to ${a.toToken} on chain ${a.toChainId}.

1. agentWalletStatus: stop and tell me if trading is paused or the remaining daily budget is too small.
2. Resolve both tokens with findTokens on their own chains, and convert ${a.amount} to raw units with the source token's decimals.
3. Call quote and report the expected output, fees and ETA in one short summary.
4. Call executeAndSend with a fresh idempotencyKey. If it throws, nothing was sent: report the error code; retry with the SAME key only if the error is retryable. Never try to work around GUARDRAIL_VIOLATION or SIGNER_PAUSED.
5. Read the result status. completed: report the output. settling: poll status with intentId until settled or failed. funded-unacknowledged: call confirmSubmitted with intentId and the fund transaction hash, then poll status. pending, failed or unknown: report the transaction hashes and nextStep, and do not start a new trade for this request.
6. Finish with the transaction hashes and the final state.`,
};

Object.assign(PROMPTS, V2_PROMPTS);

export function renderPrompt(prompt: EmpxPrompt, args: Record<string, string> | undefined): string {
  const given = args ?? {};
  const missing = prompt.arguments.filter((p) => p.required && !given[p.name]?.trim()).map((p) => p.name);
  if (missing.length > 0) {
    throw new Error(`Prompt ${prompt.name} is missing required argument(s): ${missing.join(', ')}`);
  }
  return prompt.render(given);
}
