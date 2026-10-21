# empx-mcp

Model Context Protocol server for EmpX agent tools.

`empx-mcp` is a thin stdio MCP server. It does not implement swap, bridge, basket,
or positions logic itself. Transaction-bearing tools call cross-chain's Partner API so
partner authentication, rate limits, AgentPolicyGuard checks, execution plans, and
basket lifecycle state stay centralized in the backend.

## Status

- Package: `empx-mcp@0.3.0` (MIT)
- Transport: stdio
- Runtime: Node.js 18+
- Backend contract: cross-chain Partner API `/partner/v1` (default), or the EMPX V2 API `/v2` with `EMPX_API_MODE=v2` ([migration guide](docs/V2-MIGRATION.md))
- Positions support: local `empx-swap-sdk@2.6.0` `getWalletPositionsAcrossChains` (SQD chains)
- Basket support: MCP routes are ready, but target cross-chain environments must have the
  Partner basket endpoints enabled

## Install

Add the server to your MCP client config:

```json
{
  "mcpServers": {
    "empx": {
      "command": "npx",
      "args": ["-y", "empx-mcp"],
      "env": {
        "EMPX_API_KEY": "empx_...",
        "EMPX_AGENT_ID": "agent-name",
        "EMPX_RPC_MODE": "private",
        "EMPX_RPC_URL": "https://your-rpc.example"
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
| `EMPX_API_MODE` | No | `v1` (default) or `v2`. `v2` switches cross-chain, baskets and journeys to the EMPX V2 API. See [EMPX V2 API mode](#empx-v2-api-mode). |
| `EMPX_V2_API_URL` | When `v2` | Host of the V2 API. No built-in host. |
| `EMPX_MAX_TIER` | When `v2` | Worst trust tier you accept, `1`, `2` or `3`. No default. |
| `EMPX_V2_EXPLICIT_RAILS` | No | Comma list of custodial or explicit-only rails you allow in `v2`. |
| `EMPX_TOOLSETS` | No | Comma list limiting the advertised tools: `swap`, `basket`, `journey` (v2 only), `discovery`, `pricing`, `wallet`, `localSwap`, `erc7683`, `agent`. Defaults to all (`agent` only in autonomous mode). Prompts and resources whose tools are disabled are hidden too. |
| `EMPX_TOOL_TIMEOUT_MS` | No | Deadline for local SDK tools, whose RPC calls `EMPX_HTTP_TIMEOUT_MS` does not cover. Defaults to `45000`, under the usual 60s client timeout. |
| `EMPX_ENABLE_BURNER_WALLET` | No | `1` enables `createBurnerWallet`. Off by default because it writes private keys to disk. |
| `EMPX_BURNER_WALLET_DIR` | No | Where `createBurnerWallet` writes key files. Defaults to `~/.empx-mcp/wallets`. |
| `EMPX_READ_ONLY` | No | `1` hides and refuses every tool with side effects (`execute`, `executeBasket`, basket leg actions, `erc7683Open`, `submitIntentAction`). |
| `EMPX_EXECUTION_MODE` | No | `wallet` (default) or `autonomous`. See [Execution modes](#execution-modes). |

`EMPX_RPC_MODE` affects local SDK-backed helpers only. Transaction-bearing tools
use cross-chain's Partner API and rely on backend RPC configuration.

## EMPX V2 API mode

`EMPX_API_MODE=v2` (with `EMPX_V2_API_URL` and `EMPX_MAX_TIER`) switches cross-chain transfers,
baskets and two-order journeys to the EMPX V2 API. V1 stays the default and is unchanged. In v2 mode:

- The V1-only tools (`quote`, `simulate`, `status`, the V1 basket tools, `erc7683*`, the intent-action
  tools) are hidden and refused with `V1_ONLY_TOOL`. The V2 tools replace them: `quoteTransfer`,
  `commitTransfer`, `transferStatus`, `reportStep`, `submitOrder`, `attachReference`, `capabilities`,
  `meshCoverage`, the `journey*` tools and `planBasket`, `beginBasket`, `commitBasketLeg`,
  `basketLegSteps`, `requoteBasketLeg`, `cancelBasket`, `basketProgress`.
- Chains and assets are CAIP-2 and CAIP-19 ids. Plans are sealed by a hash and sent back unchanged.
- `slippageBps` is sent only when you set it. Omitted, the server's default applies and the journey
  says `slippage.origin: "default"`. Show the user `minimumOutput`, not the expected output.
- Two-order journeys are two signatures. Baskets are **not atomic**.
- Autonomous mode is swap-only: cross-chain and two-order journeys are refused (D11) and `slippageBps`
  is required.
- This server never signs on V2. **The wallet must verify each step against `verify.allowedTargets`
  and `allowedSpenders` before signing**; the full `@empx/verify` step verifier is not ported yet.

Details, the v1 to v2 tool mapping, error recovery and the name collision to fix before publishing:
[docs/V2-MIGRATION.md](docs/V2-MIGRATION.md).

## Execution modes

The operator picks the mode in the server's env. An agent cannot switch modes
with a tool argument.

### `wallet` (default): the agent proposes, the user signs

The server never holds a key. `execute` returns the transactions plus:

- `executionPlan`: `{ kind, chainId, approvals[], txs[], expiresAt?, intentId?, autonomousSupported }`.
  Grant each approval only if the current allowance is short, then send `txs`
  in order.
- `walletSendCalls`: the same plan as EIP-5792 `wallet_sendCalls` params, for
  wallets and harnesses that batch.

Some tokens (USDT on Ethereum, for example) revert when an allowance is
changed from one non-zero value to another. If the wallet already has a
partial allowance for such a token, approve 0 first.

Hosts prompt before tools with side effects (they carry `destructiveHint` /
`readOnlyHint: false`). This mode covers browser wallets, hardware wallets
and anything else that keeps the key with the user.

### `autonomous`: the agent wallet signs, with no prompt per trade

For bots and swarms. The server loads an agent wallet at startup and exposes
the `agent` toolset:

| Tool | What it does |
|---|---|
| `executeAndSend` | Runs guardrails, then `execute` for the agent wallet, approvals (exact, only if needed, with a reset to 0 first when a partial allowance is left over), an eth_call simulation and the send. For cross-chain it also sends the signed `submitted` acknowledgement. Takes a required `idempotencyKey` (persisted, 24h). |
| `confirmSubmitted` | Re-sends the `submitted` acknowledgement when `executeAndSend` returned `funded-unacknowledged`. |
| `agentWalletStatus` | Address, pause state, 24h spend, remaining budget, guardrails, and the native balance if you pass a chain. |

The guardrails (USD caps, allowlists, max slippage, pause file) are
operator-local limits on this process; not enforced by EMPX; a stolen agent
key can spend regardless. On the V2 API (`EMPX_API_MODE=v2`) autonomous mode is swap-only:
cross-chain sends and two-order journeys are refused, and `slippageBps` must
be passed explicitly.

Output always goes to the agent wallet. Refund addresses, custom recipients
and BTC/SOL/DOGE destinations are refused, so a prompt-injected agent cannot
send funds elsewhere. Routes that need non-EVM funding or multi-step signing
fail with `UNSUPPORTED_ROUTE` before anything is sent.

Errors thrown by `executeAndSend` mean nothing was broadcast. Once anything is
broadcast it returns a result instead: `completed`, `settling`,
`funded-unacknowledged`, `pending`, `failed` or `unknown`, with every
transaction hash and a `nextStep`.

| Variable | Required | Purpose |
|---|---:|---|
| `EMPX_SIGNER_KEY_FILE` | One of | An encrypted V3 keystore (your own wallet, e.g. from `cast wallet import` or geth) or a `createBurnerWallet` file. |
| `EMPX_SIGNER_PASSWORD_FILE` | For keystores | File holding the keystore password. `EMPX_SIGNER_PASSWORD` also works but puts the password in the host config. |
| `EMPX_SIGNER_PRIVATE_KEY` | One of | Raw key. Discouraged: MCP host configs are often plain text. Logs a warning. |
| `EMPX_AGENT_ID` | Yes | Required in this mode so the Partner API AgentPolicyGuard also checks every trade. |
| `EMPX_SIGNER_MAX_TX_USD` | Yes | Per-trade cap: the input token plus any native value the transactions send. |
| `EMPX_SIGNER_MAX_DAILY_USD` | Yes | Rolling 24h cap, persisted across restarts. |
| `EMPX_SIGNER_MAX_SLIPPAGE_BPS` | No | Same-chain slippage ceiling. Defaults to `100`. |
| `EMPX_SIGNER_ALLOWED_CHAINS` | No | e.g. `1,8453`. Applies to both the source and destination chain. |
| `EMPX_SIGNER_ALLOWED_TOKENS` | No | e.g. `8453:0x8335...,1:NATIVE`. Applies to both the input and output token. |
| `EMPX_SIGNER_PAUSE_FILE` | No | While this file exists, nothing is signed. Defaults to `<state dir>/PAUSE`. |
| `EMPX_SIGNER_STATE_DIR` | No | Spend ledger, idempotency records and the wallet lock. Defaults to `~/.empx-mcp/state`. |
| `EMPX_SIGNER_RPC_URLS` | No | `chainId=url,...` RPCs used for signing. Every RPC's `eth_chainId` is checked before first use. |
| `EMPX_SIGNER_CONFIRM_TIMEOUT_MS` | No | How long to wait for each receipt. Defaults to `120000`. |

Notes for swarms:

- **One wallet per process.** A lock file enforces this. Shared keys race on
  nonces.
- **Local caps are per agent.** A cap across a whole swarm needs the Partner
  API AgentPolicyGuard, keyed by `EMPX_AGENT_ID`.
- **Trades are valued before sending** by routing the actual amount to the
  chain's stable coin. If valuation fails, the trade is refused
  (`VALUATION_FAILED`).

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

Prompts are mode-aware. The wallet-mode prompts tell the model it never
signs, so autonomous mode offers only `track_intent` and `autonomous_swap`.

| Prompt | Flow |
|---|---|
| `cross_chain_swap` | Resolve tokens, quote, `execute`, fund, `submitIntentAction`, track. |
| `track_intent` | Report an intent's state and the next step. Both modes. |
| `autonomous_swap` | Autonomous mode only: check budget, resolve, quote, `executeAndSend`, acknowledge if needed, track. |
| `liquidate_wallet` | `scanWallet`, then a `wallet-liquidator` basket through to per-leg acknowledgement. |
| `rebalance_portfolio` | Value holdings with `getQuoteUSD`, then quote and execute a rebalance basket. |
| `v2_transfer`, `v2_journey`, `v2_basket`, `v2_track` | v2 only: the V2 flows. The V1 prompts above are hidden in v2 mode. |
| `v2_autonomous_swap` | v2 and autonomous mode only: a same-chain swap with an explicit `slippageBps`. |

| Resource | Served by |
|---|---|
| `empx://chains` | `listChains` |
| `empx://chains/{chainId}/tokens` | `findTokens` |
| `empx://intents/{intentId}` | `status` |
| `empx://baskets/{basketId}` | `basketStatus` (v2: `basketProgress`) |
| `empx://mesh` | v2 only: `meshCoverage` |
| `empx://transfers/{intentId}`, `empx://journeys/{journeyId}` | v2 only: `transferStatus`, `journeyStatus` |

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
`TOOL_ERROR`. Autonomous mode adds `GUARDRAIL_VIOLATION`, `SIGNER_PAUSED`,
`VALUATION_FAILED`, `UNSUPPORTED_ROUTE`, `UNSAFE_PLAN`, `SIMULATION_FAILED`,
`INSUFFICIENT_FUNDS`, `RPC_WRONG_CHAIN` and `ACK_FAILED`. In v2 mode errors keep the V2 API's
`code`, `retryable` and `details` (for example `QUOTE_MISMATCH`, `POLICY_DENIED`, `SCOPE_MISSING`) and add
a recovery `hint`; this server adds `V1_ONLY_TOOL`, `SLIPPAGE_REQUIRED`, `UNKNOWN_PLAN`, `INVALID_PLAN`,
`AUTONOMOUS_CROSS_CHAIN_PENDING_D11` and `two_hop_second_signature_pending_d11`. See
[docs/V2-MIGRATION.md](docs/V2-MIGRATION.md#6-errors-and-recovery). A retryable error on a call with side effects also carries a
`hint`, e.g. to retry `execute` with the same `idempotencyKey`.

## Deferred

- Partner basket tools require a target cross-chain deployment where the basket Partner
  API is enabled. The MCP routes are ready for that contract.
- Agent policy mutation is not exposed as an agent tool. Policy writes remain a
  creator or admin flow outside MCP.

## Design Notes

- Uses the low-level `Server` class from `@modelcontextprotocol/sdk` so existing
  JSON Schema tool definitions can be returned directly over MCP.
- In `wallet` mode the server never signs or broadcasts transactions. Only
  `EMPX_EXECUTION_MODE=autonomous` loads a key, and only the `agent` toolset
  uses it.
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
