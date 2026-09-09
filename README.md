# empx-mcp

Model Context Protocol server for EmpX agent tools.

`empx-mcp` is a thin stdio MCP server. It does not implement swap, bridge, basket,
or positions logic itself. Transaction-bearing tools call cross-chain's Partner API so
partner authentication, rate limits, AgentPolicyGuard checks, execution plans, and
basket lifecycle state stay centralized in the backend.

## Status

- Package: `empx-mcp@0.1.0`
- Transport: stdio
- Runtime: Node.js 18+
- Backend contract: cross-chain Partner API `/partner/v1`
- Positions support: local `empx-swap-sdk@2.5.0` `getWalletPositionsAcrossChains` (SQD chains)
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
        "EMPX_API_URL": "https://partners.crosschain.empx.io",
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
| `EMPX_API_URL` | No | Partner API host. Defaults to `http://localhost:8787`. |
| `EMPX_AGENT_ID` | No | Optional agent attribution id injected into supported Partner API bodies. |
| `EMPX_RPC_MODE` | No | `public`, `private`, or `x402`. Defaults to `public`. |
| `EMPX_RPC_URL` | When `private` | Private RPC URL for local SDK-backed helpers. |
| `EMPX_X402_ENDPOINT` | When `x402` | x402 RPC endpoint. |
| `EMPX_X402_PAYMENT_KEY` | When `x402` | Payment wallet private key for x402 RPC. |
| `EMPX_X402_MAX_PAYMENT_PER_CALL_RAW` | No | Optional per-call x402 payment cap in raw units. |
| `EMPX_HTTP_TIMEOUT_MS` | No | Deadline for Partner API and StatusAPI HTTP calls. Defaults to `30000`. MCP cancellation aborts in-flight fetches. |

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
| `createBurnerWallet` | Local `empx-swap-sdk` helper. No backend call. |
| `findTokens` / `listChains` | Local SDK discovery. Skips Partner quota/policy. |
| `getPriceImpact` | Local SDK quotes. Skips Partner quota/policy. |
| `prepareWalletSwap` | Local SDK execution plan (approval + swap). Skips Partner quota/policy. Use `execute` for the policy-aware same-chain path. |
| `prepareSwap` / `swap` / `checkAllowance` / `getApprovalCalldata` / `getApprovalCalldataForAmount` | Local SDK helpers. Skips Partner quota/policy. |
| `getSupportedChains` / `getWalletBalance` / `getTokenPriceUSD` / `getQuoteUSD` / `getMultipleTokenPricesUSD` / `getTradeInfo` / `estimateAffiliateEarning` / `getTokenDecimals` / `getTokenSymbol` | Local SDK reads. |
| `buildIntentActionMessage` | Local message builder for StatusAPI signed actions. |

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
- Same-chain execution goes through cross-chain instead of local SDK routing so quota
  and policy enforcement happen before calldata is returned.
- Basket planning uses persisted `basketId` quotes only; it does not accept
  replacement basket payloads during plan creation.
