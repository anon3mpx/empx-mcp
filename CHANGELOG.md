# Changelog

## Unreleased

### Added

- **EMPX V2 API mode (`EMPX_API_MODE=v2`).** A second backend alongside the Partner API. V1 is still the
  default and is unchanged. v2 requires `EMPX_V2_API_URL` and `EMPX_MAX_TIER` (no defaults), and
  optionally `EMPX_V2_EXPLICIT_RAILS`. See `docs/V2-MIGRATION.md`.
- **V2 tools:** `quoteTransfer`, `commitTransfer`, `transferStatus`, `reportStep`, `submitOrder`,
  `attachReference`, `capabilities`; `meshCoverage` and the `empx://mesh` resource; the `journey` toolset
  (`journeyPlan`, `journeyCommit`, `journeyStatus`, `journeyAdvance`, `journeyRestartQuote`,
  `journeyAcceptNewTerms`) for two-order journeys; and V2 baskets (`planBasket`, `beginBasket`,
  `commitBasketLeg`, `basketLegSteps`, `requoteBasketLeg`, `cancelBasket`, `basketProgress`). Baskets are
  not atomic.
- **Sealed plans.** Plans and journey quotes are hash-checked on arrival and sent back unchanged; a
  tampered plan fails with `INVALID_PLAN`, a journey that does not match its plan with `QUOTE_MISMATCH`.
  Pinned to V2's own algorithms by golden vectors.
- **CAIP-2 / CAIP-19 identities** in `src/caip.ts`; the tools still accept `{ chainId, token }`.
- **`executionPlan` for V2 steps** with the plan's `verify` limits (`allowedTargets`, `allowedSpenders`,
  `expectedRecipient`) and the allowance rule: raise to current plus amount, never unlimited.
- **V2 error mapping** that keeps the API's `code`, `retryable` and `details`, with recovery hints; never
  retries `QUOTE_MISMATCH`, `INVALID_SLIPPAGE`, `REQUOTE_REQUIRED`, `POLICY_DENIED` or the module
  authorization codes.
- **v2 instructions, prompts** (`v2_transfer`, `v2_journey`, `v2_basket`, `v2_track`,
  `v2_autonomous_swap`) and **resources** (`empx://transfers/...`, `empx://journeys/...`).
- **Contract tests** against a vendored copy of V2's `openapi.yaml`, and **golden vectors** from V2's
  `core-types`.
- `docs/V2-MIGRATION.md`, including the name collision with V2's internal MCP, which must be renamed
  before publishing.

### Changed

- In v2 mode the V1-only tools are hidden and refused with `V1_ONLY_TOOL`, and cross-chain `execute`
  fails with `V1_CROSS_CHAIN_UNAVAILABLE`.
- **Autonomous mode on V2 is swap-only.** Cross-chain sends and two-order journeys are refused
  (`AUTONOMOUS_CROSS_CHAIN_PENDING_D11`, `two_hop_second_signature_pending_d11`), and `slippageBps` is
  required. Basket begin and leg commit are refused too.
- `slippageBps` is sent to V2 only when the caller set it; an omitted value is reported as the server
  default, not hidden.
- The descriptions of `executeAndSend` and `agentWalletStatus`, the instructions and the README now say
  the caps, allowlists and pause file are operator-local limits on this process; not enforced by EMPX; a
  stolen agent key can spend regardless.
- `docs/SPEC-001-empx-mcp-v1.md`: the x402 note no longer says the managed endpoint is absent from the
  SDK. Checked against `empx-swap-sdk` 2.6.0 only.
- Test-only helpers (`testFixtures.ts`, `v2TestHarness.ts`) are no longer compiled into `dist`.

## 0.3.0

### Added

- **Execution modes (`EMPX_EXECUTION_MODE`).** `wallet` (the default) keeps
  today's behaviour: the server returns transactions and the user's wallet
  signs them. `autonomous` loads an agent wallet and signs and broadcasts
  from it, with no per-trade approval, for bots and swarms.
- **`execute` returns `executionPlan` and `walletSendCalls`.** The plan lists
  the approvals, then the transactions to send, for every Partner API
  response shape (same-chain, router intent, provider-direct). The approvals
  include ones the backend leaves implicit. `walletSendCalls` carries the same
  plan as an EIP-5792 `wallet_sendCalls` batch. The Partner API fields are
  unchanged.
- **Autonomous toolset (`agent`):** `executeAndSend`, `confirmSubmitted`,
  `agentWalletStatus`. It is only listed when `EMPX_EXECUTION_MODE=autonomous`.
- **Agent wallet sources:** an encrypted V3 keystore (`EMPX_SIGNER_KEY_FILE`
  + `EMPX_SIGNER_PASSWORD_FILE`), a `createBurnerWallet` file, or
  `EMPX_SIGNER_PRIVATE_KEY`, which logs a warning. Only one process may use
  a wallet at a time (lock file).
- **Guardrails that autonomous mode requires:**
  - Caps: `EMPX_SIGNER_MAX_TX_USD` and `EMPX_SIGNER_MAX_DAILY_USD`. The
    rolling 24h spend is persisted, so a restart does not reset it.
  - `EMPX_AGENT_ID` is required.
  - Optional chain and token allowlists.
  - Max slippage.
  - Pause file.
  - An eth_call simulation runs before each send.
  - Checks on the backend's plan: approvals only for the input token, never
    above the trade amount, and the plan must not have expired.
- **USDT-style tokens:** when the agent wallet has a leftover non-zero
  allowance that is too small, `executeAndSend` resets it to 0 before
  approving (step `approval-reset`), because these tokens revert on a
  non-zero to non-zero change.
- **`autonomous_swap` prompt:** the `executeAndSend` flow, from checking the
  budget to settlement.

### Changed

- The server instructions depend on the mode.
- Prompts depend on the mode. `cross_chain_swap`, `liquidate_wallet` and
  `rebalance_portfolio` tell the model it never signs, so they are hidden in
  autonomous mode. `track_intent` is offered in both modes.
- `EMPX_EXECUTION_MODE=autonomous` refuses to start alongside `EMPX_READ_ONLY=1`.

## 0.2.1

Documentation-only release. No behaviour change.

- The README shipped in 0.2.0 contained a maintainer's local checkout path,
  a localhost setup example and release-check notes. These now live in
  `DEVELOPMENT.md`, which is not published.
- Example API keys and the missing-`EMPX_API_KEY` startup error now show the
  real `empx_...` key prefix instead of `cross-chain_...`.

## 0.2.0

### Breaking changes

- **Error format.** Failed tool calls still return `isError: true`, but the
  text is now one JSON object instead of prose:

  ```json
  { "error": { "code": "RATE_LIMITED", "message": "...", "retryable": true, "httpStatus": 429, "retryAfterMs": 2000 } }
  ```

  The human-readable message is unchanged and now lives in `error.message`.
  Anything that pattern-matched the old error strings must read `error.code`
  (or `error.message`) instead. See the README "Errors" section for the codes.
- **`createBurnerWallet` is opt-in and no longer returns secrets.**
  - Hidden and refused unless `EMPX_ENABLE_BURNER_WALLET=1`.
  - Returns `{ address, type, keyFile }`. The private key and mnemonic are
    written to `keyFile` (`~/.empx-mcp/wallets/<address>.json` by default,
    mode 0600) and are no longer in the response.
  - The `mnemonic` argument is removed; passing it is an error.
- **Tool arguments are validated** against each tool's `inputSchema` before
  the call runs. Calls that previously reached a handler with missing or
  mistyped fields now fail up front with `INVALID_ARGUMENTS`.
- **Local SDK tools have a deadline** (`EMPX_TOOL_TIMEOUT_MS`, default 45s).
  A call that used to wait on a hung RPC until the client gave up now returns
  a `TIMEOUT` error.

### Added

- MCP tool annotations (`title`, `readOnlyHint`, `destructiveHint`,
  `idempotentHint`, `openWorldHint`) on every tool.
- Server `instructions` describing tool choice and the intent and basket flows.
- Output schemas for `execute`, `quote`, `simulate`, `status`, `basketStatus`,
  `getPositions` and `createBurnerWallet`, checked against the Partner API
  OpenAPI spec and live responses.
- Prompts: `cross_chain_swap`, `track_intent`, `liquidate_wallet`,
  `rebalance_portfolio`.
- Resources: `empx://chains`, `empx://chains/{chainId}/tokens`,
  `empx://intents/{intentId}`, `empx://baskets/{basketId}`.
- `execute` accepts an optional `idempotencyKey`; a retry with the same key
  and arguments within 10 minutes returns the first result instead of opening
  a second cross-chain intent.
- `EMPX_TOOLSETS` and `EMPX_READ_ONLY` to narrow the advertised tools.
- `EMPX_TOOL_TIMEOUT_MS`; local tools also stop waiting when the client
  cancels.
- RPC retries are sent as MCP `warning` log notifications.

### Changed

- `swap` is deprecated in favour of `prepareSwap` (same handler). It still
  works and will be removed in a future release.
- A non-JSON 404 now reports `ENDPOINT_NOT_AVAILABLE` and names both possible
  causes (endpoint not deployed, or Partner API disabled).
- `serverInfo.version` is read from `package.json`.

### Fixed

- A JSON 404 from a mounted route (for example `{"error":"NOT_FOUND"}` for an
  unknown intent) was replaced by a "Partner API not mounted" message. It now
  passes through as `NOT_FOUND`.
- `docs/SPEC-001-empx-mcp-v1.md` was gitignored while listed in
  `package.json` `files`, so a publish from a clean clone omitted it.
- `findTokens` could take 40s+ on the default public RPC because one stalled
  token lookup held up the whole curated list. Each token now gets 5s;
  slower ones come back unresolved (address and role intact) with a note.
- `hono` (transitive, via the MCP SDK) updated to 4.13.9 for GHSA-gqvv-2mrq-wpjv,
  GHSA-g6gw-c38x-mqfc and GHSA-crvj-82cr-hjcx.
