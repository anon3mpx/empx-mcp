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
- Positions support: deferred until `empx-swap-sdk` publishes positions discovery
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

`EMPX_RPC_MODE` affects local SDK-backed helpers only. Transaction-bearing tools
use cross-chain's Partner API and rely on backend RPC configuration.

## Active Tools

| Tool | Backend |
|---|---|
| `execute` | Same-chain: `POST /partner/v1/swap-single-chain`; cross-chain: `POST /partner/v1/quote` then `POST /partner/v1/quote/select`. |
| `quote` | `POST /partner/v1/quote`. |
| `simulate` | `POST /partner/v1/simulate`, with optional `agentId` for read-only policy checks. |
| `status` | `GET /partner/v1/intent/:id`. |
| `basket` | `POST /partner/v1/basket/quote`. |
| `multiswap` | Convenience wrapper over `POST /partner/v1/basket/quote`. |
| `executeBasket` | `POST /partner/v1/basket/:basketId/plan` with `Idempotency-Key`. |
| `basketCapabilities` | `GET /partner/v1/basket/capabilities`. |
| `basketStatus` | `GET /partner/v1/basket/:basketId/status`. |
| `basketLegSubmitted` | `POST /partner/v1/basket/:basketId/legs/:legId/submitted`. |
| `basketLegRetry` | `POST /partner/v1/basket/:basketId/legs/:legId/retry`. |
| `erc7683Resolve` | `POST /partner/v1/erc7683/resolve`. |
| `erc7683Open` | `POST /partner/v1/erc7683/open`. |
| `scanWallet` | `POST /partner/v1/wallet/scan`. |
| `createBurnerWallet` | Local `empx-swap-sdk` helper. No backend call. |

## Deferred

- `getPositions` is intentionally not exposed yet. Positions discovery belongs in
  `empx-swap-sdk`; see [To-Do.md](./To-Do.md).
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

`npm pack --dry-run` should include production `dist` files, this README, the
spec, `To-Do.md`, and package metadata. Source tests should not be published.

## Design Notes

- Uses the low-level `Server` class from `@modelcontextprotocol/sdk` so existing
  JSON Schema tool definitions can be returned directly over MCP.
- The server never signs or broadcasts transactions.
- Same-chain execution goes through cross-chain instead of local SDK routing so quota
  and policy enforcement happen before calldata is returned.
- Basket planning uses persisted `basketId` quotes only; it does not accept
  replacement basket payloads during plan creation.
