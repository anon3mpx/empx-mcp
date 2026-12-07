# Migrating to V2

V1 tools have been removed; `empx-mcp` now targets the EmpX V2 API exclusively.

## 1. Configuration changes

| Variable                 | Status       | Notes                                                                                                                         |
| ------------------------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `EMPX_V2_API_URL`        | **Required** | Host of the V2 API (no `/v2` suffix).                                                                                         |
| `EMPX_MAX_TIER`          | **Required** | Maximum trust tier to accept (`1`, `2`, or `3`). No default.                                                                  |
| `EMPX_API_KEY`           | Required*    | V2 API key. *Optional if keyless x402 API auth (`EMPX_X402_API_PAYMENT_KEY` + `EMPX_X402_API_MAX_PAYMENT_RAW`) is configured. |
| `EMPX_V2_EXPLICIT_RAILS` | Optional     | Comma-separated list of explicit-only rails to permit.                                                                        |
| `EMPX_SECRETS_DIR`       | For webhooks | Private directory for mode-`0600` webhook secret files.                                                                       |
| `EMPX_API_MODE`          | Removed      | Leftover `v2` is accepted; any other value fails at startup.                                                                  |
| `EMPX_AGENT_ID`          | Removed      | Fails at startup; use `EMPX_SIGNER_*` guardrails in autonomous mode.                                                          |
| `EMPX_API_URL`           | Removed      | Ignored.                                                                                                                      |

`EMPX_TOOLSETS` now defaults to the core V2 toolsets (`swap`, `journey`, `basket`, `discovery`, `wallet`). `pricing`, `localSwap`, `ramp`, and `ops` are opt-in and must be named explicitly in `EMPX_TOOLSETS`.

## 2. Identities and amounts

- Chains use CAIP-2 (`eip155:8453`) and assets use CAIP-19 (`eip155:8453/erc20:0x...`). Plain `{ chainId, token }` inputs (with an EVM address or `NATIVE`) are still accepted and normalized.
- Amounts are raw base-unit integer strings; `from.decimals` is required.
- Quoted plans are sealed and referenced by `planId` at commit time—never edit or reconstruct a plan.

## 3. Tool mapping

| Removed V1 tool                                                      | V2 replacement                                                                                     |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `quote`, `simulate`                                                  | `quoteTransfer` (or `priceTransfer` for wallet-less price checks)                                  |
| `execute`                                                            | `quoteTransfer` -> `commitTransfer` (or a one-leg `planBasket` when prompted for same-chain swaps) |
| `status`                                                             | `transferStatus` (supports `wait: true` for streamed updates)                                      |
| `buildIntentActionMessage`, `submitIntentAction`, `confirmSubmitted` | `reportStep` (transactions) and `submitOrder` (signed orders)                                      |
| `basket`, `multiswap`                                                | `planBasket`                                                                                       |
| `executeBasket`                                                      | `beginBasket`, then `commitBasketLeg` per leg                                                      |
| `basketStatus`                                                       | `basketProgress`                                                                                   |
| `basketLegSubmitted`                                                 | `reportStep` against the leg's `intentId`                                                          |
| `basketLegRetry`                                                     | `requoteBasketLeg`                                                                                 |
| `basketCapabilities`                                                 | `capabilities`                                                                                     |
| `scanWallet`                                                         | `scanBalances`, `quoteLiquidation`                                                                 |
| `swap` / `getSupportedChains`                                        | `prepareSwap` (opt-in `localSwap`) / `listChains`                                                  |
| `erc7683Resolve`, `erc7683Open`                                      | Removed                                                                                            |

Added in V2: `priceTransfer`, `attachReference`, `submitSolanaTransaction`, `commitTransferWithGas`, `compositionStatus`, `meshCoverage`, `corridors`, `solanaBalance`, `journey*` tools, `cancelBasket`, `basketLegSteps`, plus opt-in `ramp*` and `ops*` tools.

Resources: `empx://chains`, `empx://chains/{chainId}/tokens`, `empx://mesh`, `empx://transfers/{intentId}`, `empx://journeys/{journeyId}`, `empx://baskets/{basketId}`, `empx://compositions/{compositionId}`. (Removed: `empx://intents/{intentId}`.)

## 4. Key flow differences

- **Transfers:** `quoteTransfer` returns offers with `planId`, `minimumOutput`, and `slippage` (`caller` or `default`). `commitTransfer` returns an `executionPlan` of ordered wallet steps. Report broadcast transactions with `reportStep`, signed orders with `submitOrder`, and wallet-signed Solana transactions with `submitSolanaTransaction` (sign only; do not broadcast locally).
- **Economic review:** Offers flagged `warning`, `unpriced`, or `blocked` require explicit user confirmation via `acceptEconomicStatus` (in wallet mode). Agents cannot supply human consent on their own.
- **Two-order journeys:** `journeyPlan` returns `direct`, `two_hop`, or `none`. Two-order journeys require two separate signatures; advance and branch using `journeyStatus` `view.nextAction`.
- **Baskets, liquidations, and gas compositions:** None of these are atomic. Each leg/intent can succeed or fail independently and is never rolled back. Baskets support up to 10 legs.
- **Slippage:** Omit `slippageBps` unless the user specifies one (valid ranges: `0–1000` for transfers, `0–10000` for liquidation). Never invent or clamp values.
- **Wallet verification:** Always verify each step against `executionPlan.verify` (`allowedTargets`, `allowedSpenders`, `expectedRecipient`) before signing. Raise token allowances to `current + amount` rather than granting unlimited approvals (reset to `0` first for tokens that reject non-zero-to-non-zero updates).
- **Webhooks (opt-in `ops`):** Register/rotate write signing secrets exclusively to `EMPX_SECRETS_DIR` (mode `0600`); verify webhook deliveries using HMAC-SHA256 over `<t>.<raw body>` from `x-empx-signature`.

## 5. Autonomous mode

- Same-chain ERC-20 swaps only via `executeAndSend` (native input, cross-chain sends, and two-order journeys are refused; `slippageBps` is required).
- All spend limits, chain/token allowlists, slippage ceilings, and pause files are enforced locally by this process; they are not enforced remotely, and a stolen agent key can spend regardless.

## 6. Error handling

All failed tool calls return `isError: true` with `{ error: { code, message, retryable, details?, httpStatus?, retryAfterMs?, requestId?, hint? } }`.

- Retry **only** when `retryable` is `true` (e.g. `429`, `502`/`503`/`504`, retryable `409` conflicts, transient RPC errors). Always reuse the same `idempotencyKey` on write retries and never broadcast a duplicate transaction or deposit.
- Never silently retry `INVALID_ARGUMENTS`, `QUOTE_MISMATCH`, `REQUOTE_REQUIRED`, `POLICY_DENIED`, `SCOPE_MISSING`, `INVALID_PLAN`, `UNKNOWN_PLAN`, `ECONOMIC_*`, or `X402_PAYMENT_REFUSED`—follow the returned `hint` or prompt the user.
