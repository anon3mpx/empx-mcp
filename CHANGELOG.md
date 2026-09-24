# Changelog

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
