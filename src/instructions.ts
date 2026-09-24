// src/instructions.ts
//
// Sent once in the `initialize` result; hosts place it in the model's context
// alongside the tool list. It carries what no single tool description can:
// how the tools relate, and which multi-step flows must be completed. Keep it
// short -- some hosts truncate long instructions -- and keep tool names in
// sync with TOOL_SCHEMAS (server.test.ts checks every name mentioned exists).

export const SERVER_INSTRUCTIONS = `EmpX: same-chain and cross-chain swaps across EVM chains, plus BTC/SOL/DOGE destinations.

This server never signs or broadcasts. Tools that return transactions (execute, prepareWalletSwap, executeBasket, erc7683Open) hand them to the user's signer. Do not try to send them yourself.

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
