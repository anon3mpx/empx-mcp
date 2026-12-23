# Changelog

## 0.5.0 - 2026-12-23

### Added

- **Named surface profiles (`EMPX_PROFILE`):** `full` (default), `core` (lean single-transfer surface), `readonly`, and `ops`.
- **CLI preflight (`empx-mcp --doctor` / `--json`):** Read-only diagnostics for config, V2 `/health`, authenticated `/v2/capabilities`, RPC reachability, and autonomous wallet/guardrail readiness.
- **Autonomous `executeAndSend({ dryRun: true })`:** Runs all guardrails, USD cap checks, V2 quote, and local router/calldata verification without committing, reserving spend, broadcasting, or consuming `idempotencyKey`.
- **Formatted `terms.display` amounts:** Human-readable decimal strings alongside raw integer units on `priceTransfer`, `quoteTransfer`, `commitTransfer`, and `journeyPlan` (including alternatives).
- **Multi-chain static discovery:** `listChains` and `findTokens` now include Solana mainnet (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`) and Ethereum mainnet (`eip155:1`), emit CAIP-19 asset IDs, and resolve curated EVM tokens instantaneously without cold RPC round-trips.
- **Ergonomic `scanBalances`:** Accepts `chainIds` to automatically scan curated tokens and native coins per chain (in addition to explicit `tokensByChain`).
- **Core V2 `outputSchema` & `resource_link` blocks:** Expanded `structuredContent` schemas across core V2 tools and attached `resource_link` blocks (`empx://transfers/...`, `empx://journeys/...`, `empx://baskets/...`, `empx://compositions/...`) on stateful tool results.

### Changed

- **Dynamic server instructions:** Wallet-mode instructions are composed from enabled toolsets instead of shipping disabled opt-in guidance on every session.
- **`checkAllowance` enabled by default:** Moved from opt-in `localSwap` to default `wallet` so `executionPlan` approval checks work out of the box.
- **Per-server store isolation:** `PlanStore`, `TwoHopStore`, and `RampActionStore` are now scoped per `createEmpxMcpServer` instance via `AsyncLocalStorage` (with `createSessionStores` exported for embedders).

## 0.4.0 - 2026-12-07

### Removed (breaking)

- **V1 API and tools:** Removed all V1 cross-chain tools (`quote`, `simulate`, `status`, `basket`, `multiswap`, `executeBasket`, `basketCapabilities`, `basketStatus`, `basketLegSubmitted`, `basketLegRetry`, `erc7683Resolve`, `erc7683Open`, `scanWallet`, `buildIntentActionMessage`, `submitIntentAction`, `confirmSubmitted`, `execute`), the `erc7683` toolset, V1 prompts, `empx://intents/{intentId}`, and `EMPX_API_MODE` / `EMPX_AGENT_ID`. See `docs/V2-MIGRATION.md`.
- **Duplicate tools:** Removed `swap` (use `prepareSwap`) and `getSupportedChains` (use `listChains`).
- **Removed obsolete V1 spec** from published package files.

### Added

- **EMPX V2 API support:** Requires `EMPX_V2_API_URL` and `EMPX_MAX_TIER` (plus `EMPX_API_KEY` or keyless x402 API auth).
- **Core V2 tools:** `priceTransfer`, `quoteTransfer`, `commitTransfer`, `transferStatus`, `reportStep`, `submitOrder`, `attachReference`, `submitSolanaTransaction`, `commitTransferWithGas`, `compositionStatus`, `capabilities`, `meshCoverage`, `corridors`, `scanBalances`, `solanaBalance`, `quoteLiquidation`, `journey*` tools, and `planBasket` / `beginBasket` / `commitBasketLeg` / `basketLegSteps` / `requoteBasketLeg` / `cancelBasket` / `basketProgress`.
- **Keyless x402 V2 API auth:** Optional `EMPX_X402_API_PAYMENT_KEY`, `EMPX_X402_API_MAX_PAYMENT_RAW`, and `EMPX_X402_API_NETWORKS` allow running without `EMPX_API_KEY`.
- **Streaming progress notifications:** `journeyPlan` (when a client sends a progress token) and `transferStatus` (`wait: true`) stream live updates over MCP progress notifications.
- **Opt-in `ramp` and `ops` toolsets:** Fiat ramp flows (`ramp*`), analytics/dashboard reads, and webhook lifecycle tools writing signing secrets exclusively to `EMPX_SECRETS_DIR` (mode `0600`).
- **CAIP-2 / CAIP-19 support**, route ranking `objective` (`best-output` | `fastest`), `settlementAssets` substitute narrowing on quotes, connected-wallet fields on `journeyPlan`, economic consent handling, commit-time deposit binding checks, per-key spend-cap policy hints, parked-funds `claimTx` / recovery fields, and V2 prompts & resources (`empx://mesh`, `empx://transfers/...`, `empx://journeys/...`, `empx://baskets/...`, `empx://compositions/...`).

### Changed

- **Direct same-chain quoting & autonomous execution:** Same-chain swaps go directly through `quoteTransfer` (when `recipient` equals `sender`) and `executeAndSend` quotes, verifies locally before committing, and commits directly.
- **Leaner default tool surface:** `localSwap` and `pricing` toolsets are now opt-in via `EMPX_TOOLSETS` (alongside `ramp` and `ops`) to reduce default tool context size.
- **Updated `empx-swap-sdk` dependency to `^2.7.1`** for upgraded chain router deployments and x402 RPC fixes.
- **Baskets** are capped at 10 legs, remain non-atomic, and `cancelBasket` stops planned legs as well as committed legs that have not started executing yet.
- **Retryable 409 conflicts** report wait/retry guidance with the same idempotency key and respect `retryAfterMs`.
- **Slippage:** `slippageBps` is forwarded only when specified by the caller; API defaults are surfaced explicitly.

## 0.3.0

### Added

- **Execution modes (`EMPX_EXECUTION_MODE`):** `wallet` (default) and `autonomous` with `executeAndSend` and `agentWalletStatus`, local keystore/key loading, spend ledger, daily/per-tx USD caps, chain/token allowlists, slippage ceiling, pause file, and `autonomous_swap` prompt.
- **Structured `executionPlan`** returned on swap execution with approval handling (including reset-to-zero for tokens that reject non-zero-to-non-zero updates).

### Changed

- Mode-aware server instructions and prompts; `autonomous` conflicts with `EMPX_READ_ONLY=1`.

## 0.2.1

- Split local development notes into `DEVELOPMENT.md` and updated example API key prefixes.

## 0.2.0

### Breaking changes

- Structured JSON error payloads (`isError: true`) with `code`, `message`, `retryable`, `httpStatus`, and `retryAfterMs`.
- `createBurnerWallet` is opt-in (`EMPX_ENABLE_BURNER_WALLET=1`) and writes secrets only to mode-`0600` files.
- Strict input validation against tool `inputSchema` (`INVALID_ARGUMENTS`) and local tool deadlines (`EMPX_TOOL_TIMEOUT_MS`).

### Added

- MCP tool annotations, server `instructions`, `outputSchema` / `structuredContent`, prompts, resources, `EMPX_TOOLSETS`, `EMPX_READ_ONLY`, and MCP warning log notifications on RPC retries.
