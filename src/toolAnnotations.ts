// src/toolAnnotations.ts
//
// MCP tool annotations (spec 2025-03-26+, carried on the wire-level Tool type
// in @modelcontextprotocol/sdk@1.30.0). Hosts use these to decide what may run
// without a confirmation prompt, so they must describe what the handler
// ACTUALLY does, not what the tool name suggests.
//
//   readOnlyHint    -- no state change anywhere. Quotes count as read-only:
//                      /quote and /basket/quote persist an offer set, but that
//                      commits nothing and expires on its own.
//   destructiveHint -- only meaningful when readOnlyHint is false. True when
//                      the call can abandon or reverse something the user
//                      already started.
//   idempotentHint  -- only meaningful when readOnlyHint is false. True only
//                      where the backend dedupes on a required Idempotency-Key.
//   openWorldHint   -- touches anything outside this process (Partner API,
//                      StatusAPI, or an RPC node). False only for pure local
//                      computation.
//
// Every advertised tool must have an entry; registry.test.ts enforces that.
import type { ToolAnnotations } from './toMcpTool.js';

const read = (title: string, openWorldHint = true): ToolAnnotations => ({
  title,
  readOnlyHint: true,
  openWorldHint,
});

const write = (
  title: string,
  opts: { destructiveHint: boolean; idempotentHint: boolean; openWorldHint?: boolean },
): ToolAnnotations => ({
  title,
  readOnlyHint: false,
  destructiveHint: opts.destructiveHint,
  idempotentHint: opts.idempotentHint,
  openWorldHint: opts.openWorldHint ?? true,
});

export const TOOL_ANNOTATIONS: Record<string, ToolAnnotations> = {
  // ── Partner API: side effects ────────────────────────────────────────────
  // Cross-chain branch POSTs /quote/select, which creates an intent and
  // reserves AgentPolicyGuard spend. No idempotency key, so a repeat opens a
  // second intent.
  execute: write('Execute swap (same-chain or cross-chain)', { destructiveHint: false, idempotentHint: false }),
  erc7683Open: write('Open ERC-7683 order', { destructiveHint: false, idempotentHint: false }),
  executeBasket: write('Create basket execution plan', { destructiveHint: false, idempotentHint: true }),
  basketLegSubmitted: write('Acknowledge submitted basket leg', { destructiveHint: false, idempotentHint: true }),
  basketLegRetry: write('Retry basket leg', { destructiveHint: false, idempotentHint: true }),
  // 'cancel' abandons an in-flight intent and nonces are single-use.
  submitIntentAction: write('Submit signed intent action', { destructiveHint: true, idempotentHint: false }),

  // ── V2 API (v2 mode only) ────────────────────────────────────────────────
  // commitTransfer creates an intent but is idempotent by Idempotency-Key (the same planId replays).
  // submitOrder hands a user signature to the relayer; its key is required by the API.
  // reportStep is proven against the chain and harmless to repeat.
  commitTransfer: write('Commit a V2 transfer plan', { destructiveHint: false, idempotentHint: true }),
  submitOrder: write('Submit signed V2 order', { destructiveHint: false, idempotentHint: true }),
  reportStep: write('Report V2 step transaction', { destructiveHint: false, idempotentHint: true }),
  attachReference: write('Attach provider reference', { destructiveHint: false, idempotentHint: true }),
  // quoteTransfer reserves partner quota but commits nothing and expires on its own.
  quoteTransfer: read('Quote V2 transfer'),
  transferStatus: read('V2 transfer status'),
  capabilities: read('V2 capabilities'),
  meshCoverage: read('Route mesh coverage'),

  // Two-order journeys. journeyCommit is keyed (replays); advance only moves the server's own state machine;
  // restart/accept-new-terms act on terms the user must have seen, so neither is read-only.
  journeyPlan: read('Plan two-order journey'),
  journeyStatus: read('Two-order journey status'),
  journeyCommit: write('Commit hop 1 of a journey', { destructiveHint: false, idempotentHint: true }),
  journeyAdvance: write('Advance a journey', { destructiveHint: false, idempotentHint: true }),
  journeyRestartQuote: write('Re-quote hop 2 of a journey', { destructiveHint: false, idempotentHint: false }),
  journeyAcceptNewTerms: write('Accept new hop 2 terms', { destructiveHint: false, idempotentHint: true }),

  // Baskets are non-atomic: every leg is its own intent. planBasket / beginBasket take a required Idempotency-Key.
  planBasket: write('Plan a V2 basket', { destructiveHint: false, idempotentHint: true }),
  beginBasket: write('Begin a V2 basket', { destructiveHint: false, idempotentHint: true }),
  commitBasketLeg: write('Commit a basket leg', { destructiveHint: false, idempotentHint: true }),
  requoteBasketLeg: write('Re-quote a basket leg', { destructiveHint: false, idempotentHint: false }),
  // cancelBasket stops legs not yet committed; legs already committed keep running.
  cancelBasket: write('Cancel a V2 basket', { destructiveHint: true, idempotentHint: true }),
  basketLegSteps: read('Basket leg wallet steps'),
  basketProgress: read('V2 basket progress'),

  // ── Autonomous mode: the agent wallet signs and broadcasts ──────────────
  // Moves funds irreversibly. The dedupe on idempotencyKey is local (persisted
  // ledger), not a backend guarantee, so idempotentHint stays false.
  executeAndSend: write('Execute and send swap from agent wallet', { destructiveHint: true, idempotentHint: false }),
  confirmSubmitted: write('Acknowledge funded intent (agent wallet)', { destructiveHint: false, idempotentHint: false }),
  agentWalletStatus: read('Agent wallet status'),

  // ── Partner API: reads and quotes ────────────────────────────────────────
  quote: read('Quote swap'),
  simulate: read('Simulate swap'),
  status: read('Cross-chain intent status'),
  basket: read('Quote basket'),
  multiswap: read('Quote many-to-one swap'),
  basketCapabilities: read('Basket capabilities'),
  basketStatus: read('Basket status'),
  erc7683Resolve: read('Resolve ERC-7683 order'),
  scanWallet: read('Scan wallet balances'),

  // ── Local SDK: RPC reads and calldata builders ───────────────────────────
  // Calldata builders only RETURN transactions; nothing is signed or sent.
  getPositions: read('DeFi positions'),
  prepareWalletSwap: read('Prepare wallet swap plan'),
  prepareSwap: read('Prepare swap calldata'),
  swap: read('Prepare swap calldata (deprecated, use prepareSwap)'),
  checkAllowance: read('Check token allowance'),
  getApprovalCalldata: read('Build approval calldata'),
  getApprovalCalldataForAmount: read('Build approval calldata for amount'),
  getPriceImpact: read('Price impact'),
  getWalletBalance: read('Native wallet balance'),
  getTokenPriceUSD: read('Token unit price (USD)'),
  getQuoteUSD: read('Value amount in USD'),
  getMultipleTokenPricesUSD: read('Token unit prices (USD)'),
  getTradeInfo: read('Trade info'),
  estimateAffiliateEarning: read('Estimate affiliate earning'),
  getTokenDecimals: read('Token decimals'),
  getTokenSymbol: read('Token symbol'),
  findTokens: read('Find tokens'),

  // ── Local, no network ────────────────────────────────────────────────────
  listChains: read('List chains', false),
  getSupportedChains: read('Supported chains (full config)', false),
  buildIntentActionMessage: read('Build intent action message', false),
  // Writes a new private key to disk, so a host should ask first.
  createBurnerWallet: write('Create burner wallet', { destructiveHint: false, idempotentHint: false, openWorldHint: false }),
};
