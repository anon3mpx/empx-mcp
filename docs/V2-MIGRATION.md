# Migrating to the EMPX V2 API

`empx-mcp` talks to two backends. **V1** is the Partner API (`/partner/v1`). **V2** is the
EMPX V2 HTTP API (`/v2/...`): CAIP-identified chains and assets, hash-sealed plans, full-journey
quotes, two-order journeys and baskets. You choose per process with one flag. Nothing switches
automatically, and V1 stays the default.

## 1. The mode flag

| Variable | v1 (default) | v2 |
|---|---|---|
| `EMPX_API_MODE` | unset or `v1` | `v2` |
| `EMPX_V2_API_URL` | not read | **Required.** Host of the V2 API, e.g. `https://api.example.com`. No built-in host. Do not include `/v2`. |
| `EMPX_MAX_TIER` | not read | **Required.** The worst trust tier you accept: `1`, `2` or `3`. No default, and only the operator can raise it. Sent as `policy.maxTier` on every quote. |
| `EMPX_V2_EXPLICIT_RAILS` | not read | Optional comma list of custodial or explicit-only rails you allow (`policy.explicitRails`). Off by default. |
| `EMPX_API_KEY` | Partner API key | Sent as `x-api-key` to `EMPX_V2_API_URL`. Use a key issued for the V2 API. |
| `EMPX_API_URL` | Partner API host | Still used by same-chain `execute`, which stays on the Partner API (see §3). |

Startup fails with a clear message if v2 is selected without the two required variables. A v1
config is byte-for-byte what it was before V2 existed (`src/v2/v1Unchanged.test.ts`).

`EMPX_TOOLSETS` gains one name, `journey`. `EMPX_READ_ONLY` hides every V2 tool that writes.

## 2. Identities and amounts

- Chains are CAIP-2 (`eip155:8453`), assets CAIP-19 (`eip155:8453/erc20:0x...`; native coins are
  `slip44:60` and so on). The tools still accept the V1 style, `{ chainId, token }` with an address
  or `NATIVE`, and convert it; a chain whose native coin is not known is refused rather than guessed.
- Amounts are raw integer strings. `from.decimals` is required.
- Plans and journey quotes are kept in their wire form and sent back unchanged. A plan is never
  edited, repaired or rebuilt here.

## 3. Tool mapping

In v2 mode the V1-only tools are not advertised. Calling one anyway fails with `V1_ONLY_TOOL` and a
hint naming its replacement.

| V1 tool | V2 replacement |
|---|---|
| `quote`, `simulate` | `quoteTransfer` |
| `execute` (cross-chain) | `quoteTransfer`, then `commitTransfer` (`execute` cross-chain fails with `V1_CROSS_CHAIN_UNAVAILABLE`) |
| `status` | `transferStatus` |
| `buildIntentActionMessage`, `submitIntentAction`, `confirmSubmitted` | `reportStep` (each transaction) and `submitOrder` (the signed order) |
| `basket`, `multiswap` | `planBasket` |
| `executeBasket` | `beginBasket`, then `commitBasketLeg` per leg |
| `basketStatus` | `basketProgress` |
| `basketLegSubmitted` | `reportStep` against the leg's own `intentId` |
| `basketLegRetry` | `requoteBasketLeg` |
| `basketCapabilities` | `capabilities` |
| `erc7683Resolve`, `erc7683Open` | no V2 equivalent |

New in v2: `attachReference`, `meshCoverage`, `journeyPlan`, `journeyCommit`, `journeyStatus`,
`journeyAdvance`, `journeyRestartQuote`, `journeyAcceptNewTerms`, `cancelBasket`, `basketLegSteps`.

Unchanged in both modes: same-chain `execute`, the local swap SDK tools, `findTokens`, `listChains`,
the pricing and wallet tools. Same-chain `execute` still goes through the Partner API, so V1's
switch-off (see §10) affects it.

Resources in v2: `empx://mesh`, `empx://transfers/{intentId}`, `empx://journeys/{journeyId}`,
`empx://baskets/{basketId}` (re-pointed at `basketProgress`); `empx://intents/...` is v1 only.
Prompts in v2: `v2_transfer`, `v2_journey`, `v2_basket`, `v2_track`, and `v2_autonomous_swap`
(autonomous mode).

## 4. Flows

**One order.** `quoteTransfer` returns offers, each stored under a `planId`, with the journey terms:
`minimumOutput`, `slippage` (and its origin), fee options. `commitTransfer` with the `planId` creates
the intent and returns an `executionPlan`: wallet steps in dependency order. The user's wallet does
them; after each transaction call `reportStep`, after a `typed_sign` of purpose `empx-order` call
`submitOrder` with the signature. Track with `transferStatus`. `commitTransfer` and `submitOrder`
send an `Idempotency-Key` (derived from the plan unless you pass one), so repeating them replays.

**Two orders (journey).** When no direct route is acceptable, `journeyPlan` returns `two_hop`: two
separate orders with two separate signatures; the second is built only after the first settles
(`journeyAdvance`). `journeyStatus` gives `view.nextAction`; branch on it, never on prose:
`commit_hop1`, `sign_hop1`, `wait`, `advance`, `sign_hop2`, `restart_hop2`, `review`, `none`. If the
second order cannot happen and the funds are with the user, `journeyRestartQuote`, show the new
terms, then `journeyAcceptNewTerms` only if the user agrees. Only a wallet-facing key may start one.

**Baskets.** `planBasket` (required idempotency key), `beginBasket` with the version the user saw,
then per leg `commitBasketLeg` (which also returns the leg's wallet steps) or `basketLegSteps`.
**A basket is not atomic.** Every leg is its own order with its own intent and can succeed or fail
alone; nothing is rolled back. Check `aggregate.outcome` and each leg. `cancelBasket` stops legs not
yet committed; committed legs keep running. In autonomous mode `beginBasket` and `commitBasketLeg` are
refused outright, because a leg cannot be told apart as same-chain or cross-chain at that point.

**Coverage.** `meshCoverage` (or `empx://mesh`) says which chain pairs have a route and why not.
The statement is derived from the pairs: "any-to-any" only when every pair is direct, otherwise
"partial" with counts. A view whose stated claim its own pairs do not support is refused
(`INCONSISTENT`).

## 5. Slippage

- `slippageBps` is sent **only when the caller set it**, and `0` counts as set. When it is omitted
  the server applies its default (50 bps) once, and the journey says so: `slippage.origin` is
  `"default"` and the result carries a note. Show the user which it was.
- A value that is not an integer from 0 to 1000 is rejected by the API (`INVALID_SLIPPAGE`), never
  clamped. This server never invents a value.
- Show `minimumOutput`, not the expected output. When it is `null` the route only estimates; the
  result says so, with the fallback delivery if the plan states one. Two-order journeys: the minimum
  covers the second order only and is fixed again before the second signature.

## 6. Errors and recovery

V2 errors keep the server's `code`, `message`, `retryable` and `details`, and add `httpStatus`,
`requestId` and a recovery `hint`.

| Code | Retry? | What to do |
|---|---|---|
| `QUOTE_MISMATCH` | never | The journey sent is not what the plan determines. Quote again; never edit a plan or journey. |
| `INVALID_SLIPPAGE` | never | Pass an integer 0-1000, or omit it. |
| `REQUOTE_REQUIRED` | never | Terms changed or expired. Quote again, show the new terms. |
| `POLICY_DENIED` | never | `details.code` says which rule. The agent cannot change it; see the table below. |
| `SCOPE_MISSING`, `MODULE_NOT_ENABLED`, `KILL_SWITCH_OFF`, `UNKNOWN_MODULE`, `UNKNOWN_VERSION`, `UNKNOWN_ACTION` | never | Authorization or deployment problem: the key owner or operator must act. `UNKNOWN_*` usually means a wrong `EMPX_V2_API_URL`. |
| `CONFLICT` | no | The state does not allow it, or the `Idempotency-Key` was used with a different body. Check status. |
| `RATE_LIMITED`, `PROVIDER_*`, 429/502/503/504 | when flagged | Retry after `retryAfterMs`. |
| `ENDPOINT_NOT_AVAILABLE` | no | No V2 route answers at that URL (for example baskets are not enabled there). |

`POLICY_DENIED` `details.code` groups: `agent_opt_in_*` (the key owner's expiring opt-in is missing),
`two_hop_second_signature_pending_d11` and `session_*` (see §7), `economic_*` (choose another offer),
`terms_do_not_match_receipt`, `preview_tampered`, `preview_without_floor`,
`first_hop_must_deliver_to_sender`, `legs_do_not_chain`, `not_a_transfer` (the journey was altered or
malformed; quote again).

Codes raised by this server before any request: `V1_ONLY_TOOL`, `V1_CROSS_CHAIN_UNAVAILABLE`,
`UNKNOWN_PLAN` (a `planId` expired or never existed), `WRONG_TOOL`, `INVALID_PLAN` (hash mismatch),
`UNSUPPORTED_PLAN_VERSION`, `QUOTE_MISMATCH` (the journey does not re-derive from its plan),
`INCONSISTENT`, `NO_ROUTE`, `TIER_ABOVE_MAX`, `SLIPPAGE_REQUIRED` and the two autonomous codes below.

## 7. Autonomous mode and D11

Autonomous mode (the server signs from its own agent wallet) stays **swap-only** on V2:

- Cross-chain sends are refused with `AUTONOMOUS_CROSS_CHAIN_PENDING_D11` (`executeAndSend`,
  `commitTransfer`, `beginBasket`, `commitBasketLeg`).
- Any step of a two-order journey that needs the second signature is refused with
  `two_hop_second_signature_pending_d11`, whatever the key allows. `journeyPlan`, `journeyStatus`
  and the quote tools still work for information.
- `slippageBps` must be passed explicitly (`SLIPPAGE_REQUIRED`); nothing is defaulted for an agent.
- These refusals are local and happen before any API call.

The USD caps, allowlists and pause file are operator-local limits on this process; not enforced by
EMPX; a stolen agent key can spend regardless. D11 (the session authority that would let an agent
start these flows) does not exist yet; until it does, only a wallet-facing integrator, a key holding
`crosschain:wallet`, may start a two-order journey. Never put that scope on an agent key.

## 8. Wallet must verify before signing

This server does not sign or broadcast on V2. It returns steps for the user's wallet, and **the
wallet must check them before signing.** `executionPlan.verify` carries the plan's limits:

- `allowedTargets`: every `tx` step's `to` must be one of these.
- `allowedSpenders`: every `approve` step's `spender` must be one of these.
- `expectedRecipient`: the destination recipient must be this address.

Refuse any step that falls outside them. Also, for approvals:

- Read the current allowance first. If it already covers the amount, skip the approval.
- Otherwise raise it to `current + amount`. **Never** set an unlimited allowance, and never overwrite
  an allowance with a smaller one. A token that rejects a non-zero to non-zero change (USDT style) is
  set to 0 first, then to the amount.
- `native_tx` steps (provider-built non-EVM transactions) are shown, not performed, and must be
  decoded and verified by something that can.

**Known gap:** the full `@empx/verify` step verifier (re-deriving each step from the plan) is **not
ported** to this package. What this server does check is the plan hash (`INVALID_PLAN`), the journey
quote against its plan(s) (`QUOTE_MISMATCH`) and the committed leg plan of a basket. The limits above
are returned to the caller, not enforced here.

## 9. Not exposed

No tool exists for webhooks, analytics or `/v2/capabilities/corridors`, and so this package has no
webhook signature helper. See the V2 `docs/integrators/webhooks.md` if you register webhooks yourself.

## 10. V1 switch-off

The date V1 stops being served is the owner's to set, and no date is recorded here. This package
assumes none: v1 remains the default and its code paths are unchanged by the V2 work. Same-chain
`execute` and the V1 cross-chain tools depend on the Partner API, so move to `EMPX_API_MODE=v2` ahead
of whatever date the owner announces, and treat same-chain `execute` as affected by it too.

## 11. Name collision: rename V2's own MCP before publishing

The V2 repository has an internal MCP server (`empx-core/server/packages/mcp`) that identifies
itself as `empx-mcp` (version `2.0.0`), the same name as this published package. If both are
published or installed side by side the names collide in clients and registries. **Rename the V2
internal MCP before it is published.** That change belongs to the V2 repository and is not made
here.

## 12. Verifying the port

`src/v2/golden.test.ts` pins plan hashes, journey-quote hashes and refusals (single order,
two-order, estimate-only, custodial, tampered) to vectors generated by running V2's own `core-types`
read-only; `src/v2/fixtures/golden-vectors.json` records the commit. `src/v2/contract.test.ts` checks
every V2 request the tools build, and every response they parse, against a vendored copy of V2's
`openapi.yaml`. See DEVELOPMENT.md to refresh either.
