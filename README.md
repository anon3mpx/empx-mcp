# empx-mcp

Model Context Protocol (MCP) server for EmpX swap, cross-chain transfer, basket, journey, and wallet tools.

- **Package:** `empx-mcp` (MIT)
- **Transport:** `stdio`
- **Runtime:** Node.js 18+

## Install

Add `empx-mcp` to your MCP client configuration:

```json
{
  "mcpServers": {
    "empx": {
      "command": "npx",
      "args": ["-y", "empx-mcp"],
      "env": {
        "EMPX_API_KEY": "empx_...",
        "EMPX_V2_API_URL": "https://crosschain-v2.empx.io",
        "EMPX_MAX_TIER": "2"
      }
    }
  }
}
```

## Configuration

| Variable                             |       Required | Description                                                                                                                                                                                          |
| ------------------------------------ | -------------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EMPX_V2_API_URL`                    |            Yes | Base URL of the EmpX V2 API (host only, without `/v2`).                                                                                                                                              |
| `EMPX_MAX_TIER`                      |            Yes | Maximum trust tier to accept: `1`, `2`, or `3`.                                                                                                                                                      |
| `EMPX_API_KEY`                       |           Yes* | API key for authenticated V2 requests. *Optional when keyless x402 API auth is configured below.                                                                                                     |
| `EMPX_X402_API_PAYMENT_KEY`          |   Keyless x402 | EVM private key used for pay-per-request x402 API access when `EMPX_API_KEY` is omitted.                                                                                                             |
| `EMPX_X402_API_MAX_PAYMENT_RAW`      |   Keyless x402 | Per-call x402 payment cap in token base units (required with `EMPX_X402_API_PAYMENT_KEY`).                                                                                                           |
| `EMPX_X402_API_NETWORKS`             |             No | Comma-separated CAIP-2 EVM network allowlist for x402 API payments (e.g. `eip155:8453`).                                                                                                             |
| `EMPX_V2_EXPLICIT_RAILS`             |             No | Comma-separated list of explicit-only rails to allow.                                                                                                                                                |
| `EMPX_PROFILE`                       |             No | Named surface preset: `full` (default), `core` (`swap`, `discovery`, `wallet`), `readonly`, or `ops`. Cannot be combined with `EMPX_TOOLSETS`.                                                       |
| `EMPX_TOOLSETS`                      |             No | Comma-separated toolsets to expose: `swap`, `basket`, `journey`, `discovery`, `wallet`, `agent`, plus **opt-in-only** `pricing`, `localSwap`, `ramp`, `ops`. When unset, opt-in toolsets are hidden. |
| `EMPX_READ_ONLY`                     |             No | Set `1` to hide and refuse all state-changing tools.                                                                                                                                                 |
| `EMPX_EXECUTION_MODE`                |             No | `wallet` (default) or `autonomous`. See [Execution modes](#execution-modes).                                                                                                                         |
| `EMPX_HTTP_TIMEOUT_MS`               |             No | Per-request timeout for V2 API calls in ms (default `30000`).                                                                                                                                        |
| `EMPX_TOOL_TIMEOUT_MS`               |             No | Timeout for local RPC helper tools in ms (default `45000`).                                                                                                                                          |
| `EMPX_RPC_MODE`                      |             No | `public` (default), `private`, or `x402` for local RPC helpers.                                                                                                                                      |
| `EMPX_RPC_URL`                       | When `private` | Private RPC URL for local helper tools.                                                                                                                                                              |
| `EMPX_X402_ENDPOINT`                 |    When `x402` | x402 RPC endpoint for local helper tools.                                                                                                                                                            |
| `EMPX_X402_PAYMENT_KEY`              |    When `x402` | Payment key for x402 RPC calls.                                                                                                                                                                      |
| `EMPX_X402_MAX_PAYMENT_PER_CALL_RAW` |             No | Optional per-call cap for x402 RPC calls.                                                                                                                                                            |
| `EMPX_ENABLE_BURNER_WALLET`          |             No | Set `1` to enable `createBurnerWallet` (writes key files to disk; off by default).                                                                                                                   |
| `EMPX_BURNER_WALLET_DIR`             |             No | Directory for burner wallet key files (default `~/.empx-mcp/wallets`).                                                                                                                               |
| `EMPX_SECRETS_DIR`                   |   For webhooks | Private directory (mode `0700`) where webhook signing secrets are written (mode `0600`). Secrets are never returned in tool output.                                                                  |

### Preflight check

Verify your environment, V2 API connectivity/auth, RPC reachability, and autonomous wallet readiness without sending any transaction:

```bash
npx -y empx-mcp --doctor
# or JSON output:
npx -y empx-mcp --doctor --json
```

## Execution modes

The execution mode is controlled strictly by environment variables and cannot be changed by tool arguments.

### `wallet` (default)

The server never holds signing keys. Tools return structured execution plans (`executionPlan`) for the user's wallet to review and sign, then report transaction hashes or signatures back for tracking.

- Chains and assets use CAIP-2 / CAIP-19 identifiers (plain `{ chainId, token }` inputs are also accepted).
- `slippageBps` is sent only when explicitly specified; otherwise the API default is used and labeled in the response.
- Always show `minimumOutput` (and whether slippage was explicit or default) before committing.
- Two-order journeys require two separate user signatures. Baskets, liquidations, and gas compositions are **not atomic**.
- Wallets should verify every step against `executionPlan.verify` (`allowedTargets`, `allowedSpenders`, `expectedRecipient`) before signing.
- `transferStatus` supports `wait: true` and `journeyPlan` supports streaming progress updates via MCP progress notifications when the client provides a progress token.

### `autonomous`

For automated bots. The server loads a local agent wallet at startup and exposes the `agent` toolset (`executeAndSend`, `agentWalletStatus`) for same-chain ERC-20 swaps only (cross-chain sends and two-order journeys are refused, and explicit `slippageBps` is required). Pass `dryRun: true` to `executeAndSend` to preflight guardrails, USD caps, and router/calldata verification without committing or broadcasting.

> **Important:** The USD caps, allowlists, slippage ceiling, and pause file are operator-local limits enforced only by this process; they are not enforced remotely, and a stolen agent key can spend regardless.

| Variable                         |      Required | Description                                                                                      |
| -------------------------------- | ------------: | ------------------------------------------------------------------------------------------------ |
| `EMPX_SIGNER_KEY_FILE`           |        One of | Path to an encrypted V3 keystore or burner wallet file.                                          |
| `EMPX_SIGNER_PASSWORD_FILE`      | For keystores | Path to file containing the keystore password (`EMPX_SIGNER_PASSWORD` also accepted).            |
| `EMPX_SIGNER_PRIVATE_KEY`        |        One of | Raw private key (discouraged in plain-text host configs).                                        |
| `EMPX_SIGNER_MAX_TX_USD`         |           Yes | Per-trade USD spend limit.                                                                       |
| `EMPX_SIGNER_MAX_DAILY_USD`      |           Yes | Rolling 24-hour USD spend limit (persisted locally).                                             |
| `EMPX_SIGNER_MAX_SLIPPAGE_BPS`   |            No | Maximum slippage in basis points (default `100`).                                                |
| `EMPX_SIGNER_ALLOWED_CHAINS`     |            No | Comma-separated EVM chain ID allowlist (e.g. `1,8453`).                                          |
| `EMPX_SIGNER_ALLOWED_TOKENS`     |            No | Comma-separated `chainId:address` or `chainId:NATIVE` allowlist.                                 |
| `EMPX_SIGNER_PAUSE_FILE`         |            No | Creating this file pauses all signing (default `<stateDir>/PAUSE`).                              |
| `EMPX_SIGNER_STATE_DIR`          |            No | Directory for spend ledger, idempotency records, and process lock (default `~/.empx-mcp/state`). |
| `EMPX_SIGNER_RPC_URLS`           |            No | `chainId=url,...` RPC overrides for signing.                                                     |
| `EMPX_SIGNER_CONFIRM_TIMEOUT_MS` |            No | Receipt confirmation timeout in ms (default `120000`).                                           |

## Toolsets, Prompts, and Resources

### Toolsets

| Toolset     |     Default     | Tools                                                                                                                                                                                         |
| ----------- | :-------------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `swap`      |       On        | `priceTransfer`, `quoteTransfer`, `commitTransfer`, `transferStatus`, `reportStep`, `submitOrder`, `attachReference`, `submitSolanaTransaction`, `commitTransferWithGas`, `compositionStatus` |
| `journey`   |       On        | `journeyPlan`, `journeyCommit`, `journeyStatus`, `journeyAdvance`, `journeyRestartQuote`, `journeyAcceptNewTerms`                                                                             |
| `basket`    |       On        | `planBasket`, `beginBasket`, `commitBasketLeg`, `basketLegSteps`, `requoteBasketLeg`, `cancelBasket`, `basketProgress`                                                                        |
| `discovery` |       On        | `findTokens`, `listChains`, `getTokenDecimals`, `getTokenSymbol`, `capabilities`, `meshCoverage`, `corridors`                                                                                 |
| `wallet`    |       On        | `getWalletBalance`, `getPositions`, `scanBalances`, `solanaBalance`, `quoteLiquidation`, `checkAllowance` (+ `createBurnerWallet` when `EMPX_ENABLE_BURNER_WALLET=1`)                         |
| `agent`     | Autonomous only | `executeAndSend`, `agentWalletStatus`                                                                                                                                                         |
| `pricing`   |     Opt-in      | `getPriceImpact`, `getTokenPriceUSD`, `getQuoteUSD`, `getMultipleTokenPricesUSD`, `getTradeInfo`, `estimateAffiliateEarning`                                                                  |
| `localSwap` |     Opt-in      | `prepareWalletSwap`, `prepareSwap`, `getApprovalCalldata`, `getApprovalCalldataForAmount`                                                                                                     |
| `ramp`      |     Opt-in      | `rampCapabilities`, `rampPrepareAction`, `rampSubmitAction`, `rampDelegatedCall`, `rampLeg2Quote`                                                                                             |
| `ops`       |     Opt-in      | `analyticsOverview`, `dashboardSummary`, `listWebhooks`, `registerWebhook`, `disableWebhook`, `rotateWebhookSecret`, `retireWebhookSecret`                                                    |

### Prompts

- Wallet mode: `v2_transfer`, `v2_journey`, `v2_basket`, `v2_track` (plus `v2_ramp` when `ramp` is enabled)
- Autonomous mode: `v2_autonomous_swap`, `v2_track`

### Resources

- `empx://chains` — supported chains
- `empx://chains/{chainId}/tokens` — curated tokens on a chain
- `empx://mesh` — route mesh coverage
- `empx://transfers/{intentId}` — transfer status
- `empx://journeys/{journeyId}` — journey status
- `empx://baskets/{basketId}` — basket progress
- `empx://compositions/{compositionId}` — primary + gas composition status

## Errors

Failed tool calls return `isError: true` with a structured JSON payload:

```json
{
  "error": {
    "code": "RATE_LIMITED",
    "message": "...",
    "retryable": true,
    "httpStatus": 429,
    "retryAfterMs": 2000,
    "hint": "..."
  }
}
```

Only retry when `retryable` is `true`, reusing the same `idempotencyKey` on write operations. For V1-to-V2 upgrades and error recovery guidance, see [docs/V2-MIGRATION.md](docs/V2-MIGRATION.md).
