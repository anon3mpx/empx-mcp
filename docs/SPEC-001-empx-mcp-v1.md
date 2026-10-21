# SPEC-001 — empx-mcp v1 (stdio, existing tool surface)

**Status:** v1 implementation refreshed against current cross-chain Partner API contracts on
2026-08-21. Not yet published to npm.
**Date:** 2026-08-15; refreshed 2026-08-21.
**Related:** `D:\empx\EMPX-MCP-SERVER-SKETCH.md` (2026-08-08 design sketch this spec formalizes
and corrects), `Projects/EmpX/Research-Agent-Orchestration-2026-08-15.md` (vault — competitor
MCP research + EmpX's own robustness audit this spec builds on)

---

## 1. Summary

`empx-mcp` is a standalone npm package: a Model Context Protocol server that exposes EmpX
agent tools to any MCP-aware host (Claude Code, Codex, Claude Desktop). It is a **thin routing
layer**, not new product logic: transaction-bearing quote, execute, basket, simulate, and
ERC-7683 calls go through cross-chain's Partner API so partner auth, rate limits, and
AgentPolicyGuard can apply before calldata is returned. Local-only helpers such as burner
wallet creation remain in-process. No custody, ever: every tool returns calldata for the
caller's own signer and never signs or broadcasts anything itself.

**Scope of this spec: v1 only** — stdio transport, the existing tool table, `x-api-key`/`agentId`
auth passthrough, no session caching. HTTP+SSE hosted transport, session caching, and any
orchestration/step-catalog work are explicitly out of scope (see §7).

---

## 2. Verified starting position (2026-08-15, not recalled)

Everything below was checked against the actual code and the actual `@modelcontextprotocol/sdk`
package source (v1.30.0, confirmed live via `npm view`), not assumed from the 2026-08-08 sketch.

### What already exists, reusable as-is

| Piece | Evidence |
|---|---|
| Active MCP schemas (`execute`, `quote`, `simulate`, `status`, `basket`, `multiswap`, `erc7683Resolve`, `erc7683Open`, `scanWallet`, `executeBasket`, basket lifecycle helpers, `createBurnerWallet`) | `src/toolSchemas.ts`, refreshed against current cross-chain Partner API routes |
| Multi-framework export pattern already proven (`getOpenAITools`, `getClaudeTools`, `getLangChainSchemas`) | `empx-swap-sdk/src/agent/schemas.ts:377-418` — same `TOOL_SCHEMAS` reshaped per framework; `toMcpTool()` is the same kind of adapter |
| Burner wallet, purpose-built for headless agents, never persists keys | `empx-swap-sdk/src/wallet.ts:20-40`, verified zero persistence anywhere in repo (2026-08-15 robustness audit) |
| Existing auth: `x-api-key` **header**, `agentId` is a **body field**, not a header | `empx-cross-bridge/src/vps/api/PartnerAPI.ts:103` (`req.headers['x-api-key']`), `:251,338,365,427,483,524,584,743` (`body.agentId`) |
| Rate limiting already covers Partner API traffic (per-key quote-rate + abuse-ratio, global IP limiter) | `ApiKeyManager.ts:141-179`, `StatusAPI.ts:44-241,289` |

### A real correction to the 2026-08-08 sketch, found while writing this spec

The sketch claimed `toMcpTool()` would be "~10-line function, not new design," implying
`TOOL_SCHEMAS`'s existing JSON-Schema `inputSchema` objects pass straight through. **This is
only true if `empx-mcp` uses the SDK's low-level `Server` class — not the high-level
`McpServer` convenience wrapper.**

Verified by installing `@modelcontextprotocol/sdk@1.30.0` and reading its own `.d.ts` files
directly:
- `McpServer.registerTool()` requires `inputSchema` to be a **Zod schema** — the SDK's own docs
  (`docs/servers/tools.md`) state this explicitly: *"inputSchema is a Zod schema — the only
  schema you write."* `TOOL_SCHEMAS`'s existing plain-JSON-Schema definitions would need
  conversion to Zod first if using this API.
- The **wire-level `ToolSchema.inputSchema` type** (`dist/cjs/types.d.ts:2383`) is plain JSON
  Schema: `{ type: z.ZodLiteral<"object">, properties: Record<string, unknown>, required:
  string[] }` — i.e. the MCP *protocol* itself expects ordinary JSON Schema, regardless of what
  the `McpServer` convenience wrapper requires.
- The **low-level `Server` class** (`dist/cjs/server/index.d.ts:73`, `setRequestHandler`) lets
  you manually implement `ListToolsRequestSchema` and `CallToolRequestSchema` and return
  whatever object shape you build yourself — so `TOOL_SCHEMAS`'s existing `{name, description,
  inputSchema}` objects pass through **almost verbatim** here, with no Zod conversion needed.

**Decision: `empx-mcp` uses the low-level `Server` class, not `McpServer`.** This makes the
sketch's "~10 lines, not new design" claim true, but only via this specific API choice —
documenting it here so the next session doesn't rediscover this the hard way.

### Current prerequisite boundary

The Partner basket endpoints are production-complete in cross-chain but may not be live in every
environment yet. `empx-mcp` keeps those routes ready and calls the current basket plan/status
lifecycle contract. Deployments still need the cross-chain basket API enabled before those tools work
against a live Partner API.

---

## 3. Architecture

```
                    ┌─────────────────────────┐
   MCP client   ──▶ │        empx-mcp          │   (stdio transport, this spec)
  (Claude Code,      │  low-level Server class  │
   Codex, Claude      │  from @modelcontextprotocol/sdk │
   Desktop)           └───────────┬──────────────┘
                                   │
            local key helper? │  transaction-bearing tools?
                              │
                    ┌─────────┴──────────┐
                    ▼                    ▼
          empx-swap-sdk local      HTTP → EmpX Partner API
          helpers only             quote / execute / basket / simulate
```

Package layout:

```
empx-mcp/
  src/
    cli.ts              — entry point, starts StdioServerTransport
    server.ts            — Server instance, ListTools/CallTool handlers
    tools/              — per-tool Partner API and local helper handlers
    partnerApiClient.ts — HTTP client for the VPS Partner API
    auth.ts               — env var -> x-api-key header / agentId body field mapping
  docs/
    SPEC-001-empx-mcp-v1.md   (this file)
  package.json, tsconfig.json
```

Transaction-bearing tools intentionally route through the Partner API so the backend remains the
single enforcement point for partner keys, quota, policy checks, execution plans, and basket
lifecycle state.

---

## 4. Tool surface — v1 exposes the production-backed subset

The tool-name-to-route mapping is **not** a simple derivation. The MCP server tracks the
current cross-chain Partner API rather than the older handoff's vendored schema snapshot.

| Tool | Backend | Notes |
|---|---|---|
| `execute` | same-chain via `POST /swap-single-chain`; cross-chain via `POST /quote` then `POST /quote/select` | Same-chain execution intentionally goes through cross-chain now, not local SDK routing, so partner quota and AgentPolicyGuard apply before calldata is returned. |
| `quote` | `POST /quote` | Does **not** read `agentId` at all (`quoteCodec.ts:34-50` never copies it) — no policy check on this route, which is correct since it's non-committing. |
| `simulate` | `POST /simulate` | Forwards `agentId` in the body when configured or supplied per-call, so cross-chain can include the read-only policy check without reserving spend. |
| `status` | `GET /intent/:id` | The tool's own `inputSchema` (`agentTools.ts:179-185`, regex `^0x[0-9a-fA-F]{64}$`) confirms this is the cross-chain-intent route, not `GET /basket/:basketId/status` (different ID format, `bkt_...`). |
| `basket` | `POST /basket/quote` | Quote-only, no calldata built — correctly has no policy check (nothing spends money on a quote). |
| `multiswap` | same `POST /basket/quote`, with `mode:'multi-to-one'` forced | No separate route exists — confirmed by reading `agentTools.ts:261-275`, it's a schema-only convenience wrapper. |
| `executeBasket` | `POST /basket/:basketId/plan` | Creates a plan from a persisted basket quote. It does not send replacement basket payloads and forwards `Idempotency-Key`. |
| `basketCapabilities`, `basketStatus`, `basketLegSubmitted`, `basketLegRetry` | `GET /basket/capabilities`, `GET /basket/:basketId/status`, `POST /basket/:basketId/legs/:legId/submitted`, `POST /basket/:basketId/legs/:legId/retry` | Kept ready for the production-complete Partner basket surface even if that surface is not live in every environment yet. |
| `erc7683Resolve`, `erc7683Open` | `POST /erc7683/resolve`, `POST /erc7683/open` | cross-chain applies policy checks for the readable `orderDataJson` input shape; ABI-only order shapes remain outside that check. |
| `scanWallet` | `POST /wallet/scan` | Read-only, no policy check needed. |
| `createBurnerWallet` | `empx-swap-sdk`'s `createBurnerWallet()` (local, in-process) | No network hop, no auth needed for this call itself. |

**`getPositions` — excluded from the active MCP surface for now.** Positions discovery belongs
in `empx-swap-sdk` and is not yet published there. Track this in `To-Do.md`; do not duplicate a
positions engine inside `empx-mcp`.

**`registerSolver` — excluded from v1.** Its real endpoint (`POST /admin/solvers/register`,
`AdminAPI.ts:132-168`) requires `x-admin-key` auth, not the `x-api-key` every other tool uses —
an agent's normal partner credentials cannot call it at all. Its request fields also don't
match the tool's own `inputSchema` (`agentTools.ts:426-433` advertises `chains`/`capabilities`/
`capital`; the real route wants `id`/`type`/`displayName`/`contactEmail`/`capabilities` as a
different shape). The route's own code comments confirm it's intentionally inert for outside
callers ("does NOT participate in routing," new external entries default `active:false`).
Shipping this as an MCP tool would fail on every real invocation — excluded until
`agentTools.ts`'s schema is fixed to match reality, tracked as separate follow-up work, not
blocking this spec.

**Deliberately not exposed**: the agent-policy write endpoint (`PUT
/partner/agent/:agentId/policy`) — unchanged from the sketch's own reasoning (an agent must
never be able to raise its own spending cap). If `empx-mcp` ever needs an admin surface, it's a
separate, human-operated flow, not a tool the connected agent can call.

`toMcpTool()` (§2) reshapes each active schema into the wire-level
`{name, description, inputSchema}` shape the low-level `Server` class expects.

---

## 5. Auth model & RPC policy

One new piece of plumbing: mapping an MCP client's configured credentials to EmpX's existing
Partner API auth, precisely (not loosely, per §2's finding). Setup also requires an explicit RPC
choice, added 2026-08-15 at the owner's request, since the RPC used for the local
(`createBurnerWallet`-backed) same-chain path directly determines whether an agent's trading is
reliable or not:

```json
{
  "mcpServers": {
    "empx": {
      "command": "npx",
      "args": ["-y", "empx-mcp"],
      "env": {
        "EMPX_API_KEY": "rflo_...",
        "EMPX_AGENT_ID": "my-trading-agent-v1",
        "EMPX_RPC_MODE": "private",
        "EMPX_RPC_URL": "https://your-provider.example/v2/your-key"
      }
    }
  }
}
```

- `EMPX_API_KEY` → sent as the `x-api-key` **header** on every VPS HTTP call (matches
  `PartnerAPI.ts:103`).
- `EMPX_AGENT_ID` → injected as the `agentId` **field in the JSON request body** on every tool
  call that supports it (matches `PartnerAPI.ts`'s `body.agentId` reads) — not a header. This is
  what makes `AgentPolicyGuard` apply.
- No `EMPX_AGENT_ID` set → unrestricted access, same "no agentId = unrestricted" behavior as the
  raw HTTP API today. A deliberate per-integrator config choice, not a silent gap — documented
  plainly in the package README.

> **Superseded in part (2026-09-26):** non-custodial remains the default
> (`EMPX_EXECUTION_MODE=wallet`), but operators can opt into
> `EMPX_EXECUTION_MODE=autonomous`, where the server signs from an agent
> wallet inside required guardrails. See the README "Execution modes" section.
> The text below describes wallet mode.

**No custody, ever.** Matches every non-custodial MCP pattern the 2026-08-15 research confirmed
across 1inch, LI.FI, and Jupiter's Agent Skills — tools return `{to, data, value, chainId}` (or
an ordered batch), the MCP *client's* own wallet signs. `empx-mcp` never holds a private key,
mirroring `execute()`'s own existing docstring: *"DO NOT execute the returned calldata from the
agent — return it to the signer."*

### RPC choice — `EMPX_RPC_MODE`, three real options

This only affects local SDK-backed helpers such as `createBurnerWallet` and any future local
helper. Transaction-bearing tools use cross-chain's Partner API and are unaffected by this setting.
`loadConfig()` validates the mode at startup and fails loud on a missing required field, rather
than silently falling back.

| `EMPX_RPC_MODE` | Behavior | When to use |
|---|---|---|
| `public` (default if unset) | Uses `empx-swap-sdk`'s built-in public RPC per chain. | Quick local testing only. **Public RPCs are rate-limited and not reliable for automation or live trading** — this is a real warning, not boilerplate: a burst of agent calls can get throttled or silently dropped mid-flow. |
| `private` | Requires `EMPX_RPC_URL` — the caller's own RPC endpoint (Alchemy, Infura, QuickNode, a self-hosted node, etc.). | The recommended default for anything beyond casual testing. Reliability and cost are entirely the caller's own account, same as any other RPC consumer. |
| `x402` | Requires `EMPX_X402_ENDPOINT` (one of `empx-swap-sdk`'s `PRESET_X402_ENDPOINTS` — `QUICKNODE`, `THIRDWEB` or `EMPX_MANAGED` — or a custom URL) and `EMPX_X402_PAYMENT_KEY` (a private key for a wallet holding USDC on the payment chain, default Base) — wraps `empx-swap-sdk`'s real `createX402Provider()` (`empx-swap-sdk/src/wallet/x402Provider.ts:143`). Pay-per-call metered RPC, no separate account/subscription needed. `EMPX_X402_MAX_PAYMENT_PER_CALL_RAW` sets the hard per-call cap (defaults to the SDK's own 1 USDC ceiling) — this is enforced by the provider itself, not just documented. | Metered, reliable RPC without managing a third-party RPC account directly — the natural fit for an agent that's already paying-per-action. |

**Presets (checked against the installed `empx-swap-sdk` 2.6.0, `dist/esm/wallet/x402Provider.js`)**:
`PRESET_X402_ENDPOINTS` has three entries: `QUICKNODE` and `THIRDWEB` (third-party services) and
`EMPX_MANAGED`, a concrete URL (`https://rpc.empx.network/x402`) whose source comment still calls
it a placeholder until ops locks the production URL. An earlier version of this section said the
managed endpoint was absent from the SDK; it is present, so the claim "not live" is not something
this package can establish from the SDK alone. Whether EmpX's own metered RPC is serving traffic is
an operations fact: confirm it with EmpX before relying on `EMPX_MANAGED`, or use `QUICKNODE`,
`THIRDWEB` or a custom endpoint. `empx-mcp` accepts any of them as `EMPX_X402_ENDPOINT`; it does not
pick one for you. `empx-swap-sdk` 2.7.0 was not inspected from this checkout (only 2.6.0 is installed),
so re-check this paragraph against it when the dependency is raised.

---

## 6. Session state — none in v1

Fully stateless per-call, matching the underlying HTTP API. No wallet-address caching, no
quote-caching. (The sketch proposed these as v1 conveniences; deferred here — see §7 — since
they're pure optimizations, not capabilities, and adding state is exactly the kind of surface
area worth avoiding until the stateless version is proven.)

---

## 7. Explicitly out of scope for this spec

- **HTTP+SSE hosted transport** — needed eventually to match 1inch's/LI.FI's hosted-server
  pattern for agent platforms that can't spawn a local process; deferred per the sketch's own
  §6, unchanged here. Cheapest future path: mount as a route on the existing VPS Express app
  rather than a separate service (per this session's own MCP-infrastructure discussion).
- **Session caching** (resolved burner wallet, last-quote TTL) — pure ergonomics, add once v1
  ships and real usage shows it's worth the added state.
- **Wallet-lifecycle/mothership-delegation system**, **step-catalog/plan-schema orchestration
  engine**, **strategy templates (DCA/limit-order/sniping execution primitives)** — all real,
  all discussed this session, all **deliberately separate future work**, not bundled into
  shipping the MCP server itself. EmpX is an execution/settlement layer, not a strategy host
  (2026-08-15 product-scope correction) — `empx-mcp` v1 is the concrete first step toward that,
  not the vehicle for the bigger orchestration ambition.
- **KYA credentials, EIP-7702 delegated execution, Base MCP plugin listing** — unchanged from
  the sketch's own deferred list.

---

## 8. Prerequisite: fix the `AgentPolicyGuard` bypass (basket + ERC-7683) — DONE 2026-08-15

Both fixed and regression-tested in `empx-cross-bridge` on branch `fix-basket-policy-bypass`
(`tests/vps/basketPolicyGuard.test.ts`, `tests/vps/erc7683PolicyGuard.test.ts`, both wired into
`npm test`). Two real bugs were caught by actually running the tests, not assumed from reading
the code: `checkAndReserve` doesn't throw on denial (the plan's own first draft awaited the call
without checking the result), and neither `erc7683` route's `catch` block special-cased
`PolicyViolationError` (would have surfaced as an unhelpful 500 instead of 403
POLICY_VIOLATION). This was never part of `empx-mcp`'s own codebase — the fix lived entirely in
`empx-cross-bridge`, tracked here only because it blocked shipping `empx-mcp` v1 responsibly
(§2, §4). Scope had widened once the §4 contract-verification pass found the same gap in a
second place: `policyGuard` is now wired into `BasketQuoteEngine`'s constructor
(`PartnerAPI.ts:48`), with `policyGuard.checkAndReserve()` called in `executeOneLeg`
(`BasketQuoteEngine.ts:324-334`) before `swapAdapter.swap()`; **and** the same check now runs
directly in the `/erc7683/resolve`/`/erc7683/open` route handlers (`PartnerAPI.ts:324-385`), for
the `orderDataJson` input shape. Both use the pattern already proven at `PartnerAPI.ts:269-272`
for the single-chain swap path. Regression-tested in both
places — directly motivated by the Bankr incident's own root-cause lesson (a hardcoded filter
silently dropped by a routine refactor); a test is what would have caught that class of
regression before it shipped. Full plan:
`empx-cross-bridge/docs/superpowers/plans/2026-08-15-fix-basket-policy-bypass.md`.

---

## 9. Testing

- `npm run typecheck` — real compile check, no claims of success without running it.
- Manual verification: connect `empx-mcp` to Claude Code via the config in §5, confirm
  `tools/list` returns all 12 tools with valid JSON Schema, confirm a same-chain `quote` call
  round-trips with no network hop to the VPS (verify via a request log / a temporarily
  unreachable VPS URL), confirm a cross-chain `quote` call does hit the VPS.
- No live-fund test in this spec — every tool returns calldata only; nothing to broadcast during
  testing.
