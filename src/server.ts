// src/server.ts
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { EmpxMcpConfig } from './config.js';
import { toMcpTool, isMcpObjectSchema } from './toMcpTool.js';
import { TOOL_SCHEMAS } from './toolSchemas.js';
import { withRpcRetry, explainRpcError } from './rpcRetry.js';
import { runWithAbortSignal } from './partnerApiClient.js';
import { handleQuote, handleSimulate, handleStatus, handleBasket, handleScanWallet } from './tools/simpleTools.js';
import { handleExecute } from './tools/execute.js';
import { handleMultiswap } from './tools/multiswap.js';
import {
  handleBasketCapabilities,
  handleBasketLegRetry,
  handleBasketLegSubmitted,
  handleBasketStatus,
  handleExecuteBasket,
} from './tools/executeBasket.js';
import { handleErc7683Resolve, handleErc7683Open } from './tools/erc7683.js';
import { handleCreateBurnerWallet } from './tools/createBurnerWallet.js';
import { handleGetPositions } from './tools/getPositions.js';
import { handlePrepareWalletSwap } from './tools/prepareWalletSwap.js';
import { handleGetPriceImpact } from './tools/priceImpact.js';
import { handleBuildIntentActionMessage, handleSubmitIntentAction } from './tools/intentActions.js';
import { handleFindTokens, handleListChains } from './tools/discovery.js';
import {
  handleGetSupportedChains, handleGetWalletBalance, handleGetTokenPriceUSD, handleGetQuoteUSD,
  handleGetMultipleTokenPricesUSD, handleGetTradeInfo, handlePrepareSwap, handleCheckAllowance,
  handleGetApprovalCalldata, handleGetApprovalCalldataForAmount, handleEstimateAffiliateEarning,
  handleGetTokenDecimals, handleGetTokenSymbol,
} from './tools/swapTools.js';

/** JSON.stringify throws outright on a bigint ("Do not know how to serialize a
 *  BigInt"). ethers v6 returns bigints from plenty of reads, and the newly
 *  dispatched single-chain tools hand SDK objects straight back, so a raw
 *  stringify would turn a working call into an opaque crash. Coerce to string
 *  -- lossless for the caller, and the same shape the SDK already uses for
 *  every amount field it returns as a decimal string. */
function stringify(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

export function createEmpxMcpServer(config: EmpxMcpConfig): Server {
  const server = new Server(
    { name: 'empx-mcp', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Object.values(TOOL_SCHEMAS).map(toMcpTool),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args } = request.params;
    const a = (args ?? {}) as Record<string, unknown>;
    try {
      const result = await runWithAbortSignal(extra.signal, () => dispatch(name, a, config));
      const text = stringify(result);
      const declared = TOOL_SCHEMAS[name]?.outputSchema;
      const structured =
        isMcpObjectSchema(declared) &&
        typeof result === 'object' && result !== null && !Array.isArray(result);
      return structured
        ? { content: [{ type: 'text', text }], structuredContent: JSON.parse(text) }
        : { content: [{ type: 'text', text }] };
    } catch (err) {
      const message = explainRpcError(err);
      return { content: [{ type: 'text', text: message }], isError: true };
    }
  });

  return server;
}

type ToolHandler = (config: EmpxMcpConfig, args: Record<string, unknown>) => Promise<unknown>;

/** A map, not a switch, so the set of dispatchable tools is a VALUE that can be
 *  compared against TOOL_SCHEMAS in a test. v1's defining bug was a schema
 *  advertised with no handler behind it; `registry.test.ts` now fails the build
 *  if the two sets ever diverge again, in either direction. */
export const HANDLERS: Record<string, ToolHandler> = {
  execute: handleExecute,
  quote: handleQuote,
  simulate: handleSimulate,
  status: handleStatus,
  basket: handleBasket,
  multiswap: handleMultiswap,
  executeBasket: handleExecuteBasket,
  basketCapabilities: handleBasketCapabilities,
  basketStatus: handleBasketStatus,
  basketLegSubmitted: handleBasketLegSubmitted,
  basketLegRetry: handleBasketLegRetry,
  erc7683Resolve: handleErc7683Resolve,
  erc7683Open: handleErc7683Open,
  scanWallet: handleScanWallet,
  getPositions: handleGetPositions,
  createBurnerWallet: handleCreateBurnerWallet,

  findTokens: handleFindTokens,
  listChains: handleListChains,
  prepareWalletSwap: handlePrepareWalletSwap,
  getPriceImpact: handleGetPriceImpact,
  buildIntentActionMessage: handleBuildIntentActionMessage,
  submitIntentAction: handleSubmitIntentAction,

  getSupportedChains: handleGetSupportedChains,
  getWalletBalance: handleGetWalletBalance,
  getTokenPriceUSD: handleGetTokenPriceUSD,
  getQuoteUSD: handleGetQuoteUSD,
  getMultipleTokenPricesUSD: handleGetMultipleTokenPricesUSD,
  getTradeInfo: handleGetTradeInfo,
  swap: handlePrepareSwap,
  prepareSwap: handlePrepareSwap,
  checkAllowance: handleCheckAllowance,
  getApprovalCalldata: handleGetApprovalCalldata,
  getApprovalCalldataForAmount: handleGetApprovalCalldataForAmount,
  estimateAffiliateEarning: handleEstimateAffiliateEarning,
  getTokenDecimals: handleGetTokenDecimals,
  getTokenSymbol: handleGetTokenSymbol,
};

/** Tools whose handlers are PURELY READ-ONLY and therefore safe to retry on a
 *  transient RPC failure. Deliberately an ALLOWLIST, not a blocklist. `execute`
 *  is absent: its cross-chain branch POSTs /quote/select, which CREATES an
 *  intent, and retrying that could open duplicates. Anything that reaches the
 *  Partner API with a side effect must stay off this list. */
const RETRY_SAFE_TOOLS = new Set([
  'getWalletBalance', 'getTokenPriceUSD', 'getQuoteUSD', 'getMultipleTokenPricesUSD',
  'getTradeInfo', 'swap', 'prepareSwap', 'checkAllowance', 'estimateAffiliateEarning',
  'getTokenDecimals', 'getTokenSymbol', 'prepareWalletSwap', 'findTokens',
]);

async function dispatch(name: string, args: Record<string, unknown>, config: EmpxMcpConfig) {
  const handler = HANDLERS[name];
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return RETRY_SAFE_TOOLS.has(name)
    ? withRpcRetry(() => handler(config, args))
    : handler(config, args);
}

export { RETRY_SAFE_TOOLS };
