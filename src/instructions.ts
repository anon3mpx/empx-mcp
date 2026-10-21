// src/instructions.ts
//
// Sent once in the `initialize` result; hosts place it in the model's context
// alongside the tool list. It carries what no single tool description can:
// how the tools relate, and which multi-step flows must be completed. Keep it
// short -- some hosts truncate long instructions -- and keep tool names in
// sync with TOOL_SCHEMAS (server.test.ts checks every name mentioned exists).
import type { EmpxMcpConfig } from './config.js';
import { V2_SERVER_INSTRUCTIONS, V2_AUTONOMOUS_INSTRUCTIONS } from './v2/instructions.js';

export const SERVER_INSTRUCTIONS = `EmpX: same-chain and cross-chain swaps across EVM chains, plus BTC/SOL/DOGE destinations.

This server never signs or broadcasts. Tools that return transactions (execute, prepareWalletSwap, executeBasket, erc7683Open) hand them to the user's signer. Do not try to send them yourself. execute also returns executionPlan (approvals, then transactions, in order) and walletSendCalls (an EIP-5792 batch) for the wallet.

Amounts are raw integer strings in the token's smallest unit. Token addresses differ per chain: resolve them with findTokens (it also returns decimals). Use listChains, not getSupportedChains, which is very large.

Choosing a swap tool:
- execute is the default. It goes through the Partner API, so partner quota and the agent's spend policy are checked first. Same-chain returns calldata; cross-chain opens an intent. Pass an idempotencyKey and reuse it if you retry, or a retry can open a second intent.
- quote or simulate first to show the user a price. getPriceImpact answers whether a trade is too large for the pool.
- prepareWalletSwap, prepareSwap, and the approval helpers are local and skip policy checks. Use them only when execute is not an option.

After a cross-chain execute returns an intentId:
1. The user signs and broadcasts the funding transaction from integration.
2. buildIntentActionMessage with action 'submitted' and the srcTxHash.
3. The user signs the returned message; call submitIntentAction within 60 seconds, passing timestamp and nonce exactly as returned. Until this step EmpX does not know the intent was funded.
4. Poll status until settled or failed. On failure, check canRequestRefund.

Baskets (many-to-one, one-to-many, rebalances): basket or multiswap to quote, executeBasket with the basketId to get a plan, then basketLegSubmitted after each leg is broadcast, basketLegRetry for a retryable leg, and basketStatus to track. These need an idempotencyKey: reuse the same key when retrying the same request.

The operator may disable some tools; only call tools that are listed.

Errors that name a field are argument errors: fix the argument and retry. ENDPOINT_NOT_AVAILABLE means the backend has no such route on this deployment, not that the request was wrong; do not retry it.`;

/** Autonomous mode replaces the wallet-mode rules above: the server holds an
 *  agent wallet and signs itself. */
export const AUTONOMOUS_INSTRUCTIONS = `EmpX in AUTONOMOUS mode: this server signs and broadcasts from its own agent wallet. No human approves each trade; operator guardrails (USD caps, allowlists, max slippage, a pause file) are enforced by this server on every send. They are operator-local limits on this process; not enforced by EMPX; a stolen agent key can spend regardless.

Trade with executeAndSend. It quotes through the Partner API (partner quota and the agent spend policy apply), approves, simulates, sends, and for cross-chain acknowledges the funding. Output always goes to the agent wallet. Give every trade a new idempotencyKey; reuse it only to retry that same trade.

Read the status in the result:
- completed: same-chain swap confirmed.
- settling: cross-chain intent funded and acknowledged. Poll status with intentId until settled or failed.
- funded-unacknowledged: call confirmSubmitted with intentId and srcTxHash.
- pending, failed, unknown: read nextStep. Check the transaction hashes before trading again.

Errors thrown by executeAndSend mean nothing was sent. GUARDRAIL_VIOLATION and SIGNER_PAUSED are operator limits: do not try to work around them. Use agentWalletStatus to see remaining daily budget before large trades.

For prices and routes use quote, simulate, getPriceImpact and findTokens as usual. execute and the other calldata tools still work, but their transactions are not sent unless you use executeAndSend.`;

export function serverInstructions(config: EmpxMcpConfig): string {
  const autonomous = config.executionMode === 'autonomous';
  if (config.apiMode === 'v2') return autonomous ? V2_AUTONOMOUS_INSTRUCTIONS : V2_SERVER_INSTRUCTIONS;
  return autonomous ? AUTONOMOUS_INSTRUCTIONS : SERVER_INSTRUCTIONS;
}
