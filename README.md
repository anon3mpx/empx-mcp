# empx-mcp

Model Context Protocol server for EmpX agent tools.

`empx-mcp` is a thin stdio MCP server. It does not implement swap, bridge, basket,
or positions logic itself. Transaction-bearing tools call cross-chain's Partner API so
partner authentication, rate limits, AgentPolicyGuard checks, execution plans, and
basket lifecycle state stay centralized in the backend.

## Status

- Package: `empx-mcp@0.2.0` (MIT)
- Transport: stdio
- Runtime: Node.js 18+
- Backend contract: cross-chain Partner API `/partner/v1`
- Positions support: local `empx-swap-sdk@2.6.0` `getWalletPositionsAcrossChains` (SQD chains)
- Basket support: MCP routes are ready, but target cross-chain environments must have the
  Partner basket endpoints enabled

## Install

For local development:

```bash
npm install
npm run build
```

For MCP clients after publish:

```json
{
  "mcpServers": {
    "empx": {
      "command": "npx",
      "args": ["-y", "empx-mcp"],
      "env": {
        "EMPX_API_KEY": "cross-chain_...",
        "EMPX_AGENT_ID": "agent-name",
        "EMPX_RPC_MODE": "private",
        "EMPX_RPC_URL": "https://your-rpc.example"
      }
    }
  }
}
```

For local unpublished usage, point the MCP client command at the built CLI:

```json
{
  "mcpServers": {
    "empx": {
      "command": "node",
      "args": ["/Users/ganadhish/code/work/empx-mcp/dist/cli.js"],
      "env": {
        "EMPX_API_KEY": "cross-chain_...",
        "EMPX_API_URL": "http://localhost:8787",
        "EMPX_AGENT_ID": "local-agent"
      }
    }
  }
}
```

## Environment

| Variable | Required | Purpose |
|---|---:|---|
| `EMPX_API_KEY` | Yes | Partner API key sent as `x-api-key`. |
| `EMPX_API_URL` | No | Partner API host. Defaults to `https://partners.crosschain.empx.io`. Do not include `/partner/v1`. |
| `EMPX_AGENT_ID` | No | Optional agent attribution id injected into supported Partner API bodies. |
| `EMPX_RPC_MODE` | No | `public`, `private`, or `x402`. Defaults to `public`. |
| `EMPX_RPC_URL` | When `private` | Private RPC URL for local SDK-backed helpers. |
| `EMPX_X402_ENDPOINT` | When `x402` | x402 RPC endpoint. |
| `EMPX_X402_PAYMENT_KEY` | When `x402` | Payment wallet private key for x402 RPC. |
| `EMPX_X402_MAX_PAYMENT_PER_CALL_RAW` | No | Optional per-call x402 payment cap in raw units. |
| `EMPX_HTTP_TIMEOUT_MS` | No | Deadline for Partner API and StatusAPI HTTP calls. Defaults to `30000`. MCP cancellation aborts in-flight fetches. |
| `EMPX_TOOLSETS` | No | Comma list limiting the advertised tools: `swap`, `basket`, `discovery`, `pricing`, `wallet`, `localSwap`, `erc7683`. Defaults to all. Prompts and resources whose tools are disabled are hidden too. |
| `EMPX_TOOL_TIMEOUT_MS` | No | Deadline for local SDK tools, whose RPC calls `EMPX_HTTP_TIMEOUT_MS` does not cover. Defaults to `45000`, under the usual 60s client timeout. |
| `EMPX_ENABLE_BURNER_WALLET` | No | `1` enables `createBurnerWallet`. Off by default because it writes private keys to disk. |
| `EMPX_BURNER_WALLET_DIR` | No | Where `createBurnerWallet` writes key files. Defaults to `~/.empx-mcp/wallets`. |
| `EMPX_READ_ONLY` | No | `1` hides and refuses every tool with side effects (`execute`, `executeBasket`, basket leg actions, `erc7683Open`, `submitIntentAction`). |

`EMPX_RPC_MODE` affects local SDK-backed helpers only. Transaction-bearing tools
use cross-chain's Partner API and rely on backend RPC configuration.

## Active Tools

Partner API tools go through cross-chain `/partner/v1` (quota + AgentPolicyGuard where the backend enforces them). Local SDK helpers do not.

| Tool | Backend |
|---|---|
| `execute` | Partner API. Same-chain: `POST /partner/v1/swap-single-chain`; cross-chain: `POST /partner/v1/quote` then `POST /partner/v1/quote/select`. Not a local SDK swap. |
| `quote` | Partner API `POST /partner/v1/quote`. |
| `simulate` | Partner API `POST /partner/v1/simulate`, with optional `agentId` for read-only policy checks. |
| `status` | Partner API `GET /partner/v1/intent/:id`. |
| `basket` | Partner API `POST /partner/v1/basket/quote`. |
| `multiswap` | Partner API convenience wrapper over `POST /partner/v1/basket/quote`. |
| `executeBasket` | Partner API `POST /partner/v1/basket/:basketId/plan` with `Idempotency-Key`. |
| `basketCapabilities` | Partner API `GET /partner/v1/basket/capabilities`. |
| `basketStatus` | Partner API `GET /partner/v1/basket/:basketId/status`. |
| `basketLegSubmitted` | Partner API `POST /partner/v1/basket/:basketId/legs/:legId/submitted`. |
| `basketLegRetry` | Partner API `POST /partner/v1/basket/:basketId/legs/:legId/retry`. |
| `erc7683Resolve` | Partner API `POST /partner/v1/erc7683/resolve`. |
| `erc7683Open` | Partner API `POST /partner/v1/erc7683/open`. |
| `scanWallet` | Partner API `POST /partner/v1/wallet/scan`. |
| `submitIntentAction` | Public StatusAPI `POST /intent/:id/:action` (signature auth, no `x-api-key`). |
| `getPositions` | Local `empx-swap-sdk/positions/sqd` (`getWalletPositionsAcrossChains`). Uses `EMPX_RPC_MODE`. |
| `createBurnerWallet` | Local `empx-swap-sdk` helper, opt-in via `EMPX_ENABLE_BURNER_WALLET=1`. Writes the key and mnemonic to `<EMPX_BURNER_WALLET_DIR>/<address>.json` (mode 0600) and returns only the address and file path. No backend call. |
| `findTokens` / `listChains` | Local SDK discovery. Skips Partner quota/policy. |
| `getPriceImpact` | Local SDK quotes. Skips Partner quota/policy. |
| `prepareWalletSwap` | Local SDK execution plan (approval + swap). Skips Partner quota/policy. Use `execute` for the policy-aware same-chain path. |
| `prepareSwap` / `swap` (deprecated alias of `prepareSwap`) / `checkAllowance` / `getApprovalCalldata` / `getApprovalCalldataForAmount` | Local SDK helpers. Skips Partner quota/policy. |
| `getSupportedChains` / `getWalletBalance` / `getTokenPriceUSD` / `getQuoteUSD` / `getMultipleTokenPricesUSD` / `getTradeInfo` / `estimateAffiliateEarning` / `getTokenDecimals` / `getTokenSymbol` | Local SDK reads. |
| `buildIntentActionMessage` | Local message builder for StatusAPI signed actions. |

`execute` accepts an optional `idempotencyKey`. A retry with the same key and
arguments within 10 minutes returns the first result instead of opening a
second cross-chain intent. The dedupe is in-process: the Partner API's
`/quote/select` lock covers only concurrent selects of the same offer.

## Prompts and Resources

| Prompt | Flow |
|---|---|
| `cross_chain_swap` | Resolve tokens, quote, `execute`, fund, `submitIntentAction`, track. |
| `track_intent` | Report an intent's state and the next step. |
| `liquidate_wallet` | `scanWallet`, then a `wallet-liquidator` basket through to per-leg acknowledgement. |
| `rebalance_portfolio` | Value holdings with `getQuoteUSD`, then quote and execute a rebalance basket. |

| Resource | Served by |
|---|---|
| `empx://chains` | `listChains` |
| `empx://chains/{chainId}/tokens` | `findTokens` |
| `empx://intents/{intentId}` | `status` |
| `empx://baskets/{basketId}` | `basketStatus` |

RPC retries are reported as `warning` log notifications (MCP `logging`
capability).

## Errors

Failed tool calls return `isError: true` with one JSON object as text:

```json
{ "error": { "code": "RATE_LIMITED", "message": "...", "retryable": true, "httpStatus": 429, "retryAfterMs": 2000 } }
```

`retryable` means the same request may succeed if sent again (429, 5xx
except 501, timeouts, transient RPC failures, `OFFER_SELECTION_IN_FLIGHT`).
Partner API codes such as `POLICY_VIOLATION` or `NO_ROUTE` pass through as
`code`. Server-side codes: `INVALID_ARGUMENTS`, `TOOL_DISABLED`,
`UNKNOWN_TOOL`, `IDEMPOTENCY_KEY_REUSED`, `TIMEOUT`, `CANCELLED`,
`ENDPOINT_NOT_AVAILABLE`, `RPC_UNAVAILABLE`, `RPC_CALL_FAILED`,
`TOOL_ERROR`. A retryable error on a call with side effects also carries a
`hint`, e.g. to retry `execute` with the same `idempotencyKey`.

## Deferred

- Partner basket tools require a target cross-chain deployment where the basket Partner
  API is enabled. The MCP routes are ready for that contract.
- Agent policy mutation is not exposed as an agent tool. Policy writes remain a
  creator or admin flow outside MCP.

## Development

```bash
npm run clean
npm run typecheck:test
npm run build
npm test
```

Useful checks before release:

```bash
npm audit --omit=dev
npm outdated --omit=dev
npm pack --dry-run
```

`npm pack --dry-run` runs `prepack` (`npm run build`) and should include
production `dist` files (including `dist/cli.js`), this README, the spec, and
package metadata. Source tests should not be published.

## Design Notes

- Uses the low-level `Server` class from `@modelcontextprotocol/sdk` so existing
  JSON Schema tool definitions can be returned directly over MCP.
- The server never signs or broadcasts transactions.
- Every tool carries MCP annotations (`readOnlyHint`, `destructiveHint`,
  `idempotentHint`, `openWorldHint`, `title`) from `src/toolAnnotations.ts`, so
  hosts can auto-approve reads and prompt on side effects.
- Tool arguments are validated against each tool's `inputSchema` before
  dispatch. Schema defaults are not injected.
- The server sends usage `instructions` on initialize (`src/instructions.ts`)
  describing tool choice and the multi-step intent and basket flows.
- Output schemas on Partner API passthroughs are deliberately loose (no
  `required`, no `enum`) because MCP clients reject structured content that
  does not match.
- Same-chain execution goes through cross-chain instead of local SDK routing so quota
  and policy enforcement happen before calldata is returned.
- Basket planning uses persisted `basketId` quotes only; it does not accept
  replacement basket payloads during plan creation.
