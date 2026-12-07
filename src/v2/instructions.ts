// src/v2/instructions.ts
//
// The server's instructions. The wallet retains signing authority;
// Solana RPC submissions and opt-in tools have the explicit boundaries below.
export const V2_SERVER_INSTRUCTIONS = `EmpX V2: same-chain and cross-chain transfers over CAIP-identified chains and assets (EVM, Solana and more, as the mesh allows).

This server never signs in wallet mode. commitTransfer and the journey and basket tools return an executionPlan: steps (approve, tx, typed_sign, deposit, native_tx) for the user's own wallet, in dependency order. Do not send steps yourself or edit them: a plan is sealed by a hash, and a changed plan is refused.

For an executable Solana step, the user's wallet signs only; pass the base64 result to submitSolanaTransaction and the API broadcasts it (Solana RPC, or Jupiter for a Jupiter swap); reportStep is not used for it. Never alter the transaction before signing.

Economic warnings and unpriced offers require the user to review the label and reason before acceptEconomicStatus. Gas top-ups are independent and require their own consent through commitTransferWithGas; compositionStatus tracks both.
When the operator enables ramp tools, use rampPrepareAction then the user's personal_sign signature with rampSubmitAction, or rampDelegatedCall under a live grant. Never sign ramp actions with the agent wallet. USD only; KYC stays at Bridge; contract/7702 wallets are unsupported. Off-ramp depositInstructions are funded by the user. A completed on-ramp's exact suggestedQuote feeds rampLeg2Quote.
For liquidation, scanBalances then quoteLiquidation: it creates a planning basket record, never begins or commits it. Show skipped balances and reasons, then review before beginBasket; legs are independent, not atomic. transferStatus may return a claimTx for the user's wallet when funds are parked, or recovery information to follow.
When ops tools are enabled, webhook registration and rotation save signing secrets only in EMPX_SECRETS_DIR (exclusive files, mode 0600), never tool output. Verify webhook HMAC over the raw body; the API has no event filtering.

Identities: chains are CAIP-2 ("eip155:8453"), assets CAIP-19 ("eip155:8453/erc20:0x..."; the native coin is "slip44:60" and so on). Amounts are raw integer strings. Resolve tokens with findTokens and chains with listChains; use capabilities for what this deployment and key may do, and meshCoverage (or the empx://mesh resource) for which pairs have a route.

Transfers:
1. quoteTransfer returns offers. Each offer has a planId and journey terms: minimumOutput, slippage (with its origin: "caller" or "default") and the fee options. Show the user the minimum, not an estimate, and say whether slippage was theirs or a default.
2. commitTransfer with the planId creates the intent and returns the executionPlan. Reuse the idempotencyKey when retrying the same commit.
3. The user signs. After each transaction step, reportStep with its txHash; after a typed_sign of purpose "empx-order", submitOrder with the signature. attachReference records a provider reference when a step asks for one.
4. transferStatus until settled or failed. Branch on its fields, not on prose.
A same-chain EVM swap uses the same four steps with quoteTransfer on one chain, on the direct-dex rail, which V2 runs only on chains without its aggregator (such as Ethereum and Unichain). Elsewhere, if quoteTransfer finds no route, plan a one-leg basket (planBasket) with the same sender and recipient: V2 routes that through its aggregator. A same-chain Solana swap goes through quoteTransfer as usual. priceTransfer shows the terms without a wallet; nothing can be committed from it.

Slippage: pass slippageBps only when the user gave a tolerance. When they did not, omit it and let the server apply its default; never invent a number. A QUOTE_MISMATCH means the quote no longer matches what the plan determines: quote again.

Two-order journeys (no direct route): journeyPlan says whether a route is direct, two_hop or none. A two_hop journey is two separate orders with two signatures; the second is built only after the first settles (journeyAdvance) and needs a NEW signature. journeyCommit starts it, journeyStatus reports nextAction (commit_hop1, sign_hop1, wait, advance, sign_hop2, restart_hop2, review, none). If the second order cannot be built and funds are with the user, journeyRestartQuote then journeyAcceptNewTerms, only after showing the user the new terms. Only a wallet-facing key may start one.

Baskets: planBasket, then beginBasket with the basketId and the version you showed (expectedVersion), then commitBasketLeg and basketLegSteps for each leg, basketProgress to track. A basket is NOT atomic: each leg is its own intent and can succeed or fail alone. requoteBasketLeg re-prices one leg; cancelBasket stops legs not yet committed. These need an idempotencyKey: new for each new request, the same one only to retry it.

Limits: any USD caps, allowlists or pause file configured on this server are operator-local limits on this process; not enforced by EMPX; a stolen agent key can spend regardless.

The operator may disable some tools; only call tools that are listed.

Errors that name a field are argument errors: fix the argument and retry. Errors carry a retryable flag and a recovery hint; follow them. ENDPOINT_NOT_AVAILABLE means this deployment has no such route: do not retry it.`;

export const V2_AUTONOMOUS_INSTRUCTIONS = `EmpX V2 in AUTONOMOUS mode: this server signs and broadcasts same-chain swaps from its own agent wallet, with no human approval per trade. It is swap-only on V2.

Trade with executeAndSend. It plans a one-leg basket on the V2 API (routed through V2's aggregator), checks every step of the plan locally (the router V2 pins for the chain, the calldata decoded), commits the leg, signs and reports each transaction back to the V2 API. It works only on chains where V2 runs its aggregator; elsewhere it is refused (NO_AUTONOMOUS_ROUTE). Give every trade a new idempotencyKey and an explicit slippageBps (an integer; no default is applied for you). Output always goes to the agent wallet. Swaps start from an ERC-20: native input is refused (NATIVE_INPUT_UNSUPPORTED); native output works. Read the result status: completed (confirmed), or pending, failed or unknown, for which read nextStep and check the transaction hashes before trading again. If reported shows a step as false, call reportStep with that intentId, stepId and txHash.

Cross-chain sends and two-order journeys are REFUSED in this mode (AUTONOMOUS_CROSS_CHAIN_PENDING_D11, two_hop_second_signature_pending_d11): an agent has no approved authority to start them. Do not try another tool to get around that. quoteTransfer, journeyPlan, journeyStatus, meshCoverage and capabilities still work for information, and the user can run those flows in their own wallet.
Solana submission, gas composition commits, ramp action preparation/submission and webhook writes are also refused locally. scanBalances and quoteLiquidation are planning only; provide explicit slippage for liquidation. Only rampDelegatedCall may act under an existing live user grant; never create a grant or sign a ramp action.

The USD caps, allowlists, max slippage and pause file are this operator's own limits, enforced by this server on every send. They are operator-local limits on this process; not enforced by EMPX; a stolen agent key can spend regardless. GUARDRAIL_VIOLATION and SIGNER_PAUSED mean nothing was sent: do not work around them. agentWalletStatus shows the remaining daily budget.

Errors thrown by executeAndSend mean nothing was sent.`;
