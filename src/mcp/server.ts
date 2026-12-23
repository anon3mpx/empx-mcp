// src/mcp/server.ts
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ReadResourceRequestSchema,
  McpError,
  ErrorCode,
} from '@modelcontextprotocol/sdk/types.js';
import type { EmpxMcpConfig } from '../config/config.js';
import { toMcpTool, isMcpObjectSchema } from './toMcpTool.js';
import { TOOL_SCHEMAS } from './toolSchemas.js';
import { V2_TOOLS } from '../v2/schemas/toolSchemas.js';
import { withRpcRetry } from '../runtime/rpcRetry.js';
import { EmpxToolError, formatToolError, toToolError } from '../runtime/errors.js';
import { runWithAbortSignal } from '../runtime/httpTransport.js';
import { withDeadline } from '../runtime/deadline.js';
import { DEFAULT_TOOL_TIMEOUT_MS } from '../config/config.js';
import { createArgsValidator, type ArgsValidator } from './validateArgs.js';
import { serverInstructions } from './instructions.js';
import { enabledToolNames } from '../config/toolsets.js';
import { runWithLogSink, type LogSink } from './requestLog.js';
import { runWithProgressSink, type ProgressSink } from './progress.js';
import { createSessionStores, runWithSessionStores, type SessionStores } from '../v2/domain/planStore.js';
import { PROMPTS, renderPrompt, type EmpxPrompt } from './prompts.js';
import { STATIC_RESOURCES, RESOURCE_TEMPLATES, resolveResource, resourceLinksForResult } from './resources.js';
import { handleExecuteAndSend, handleAgentWalletStatus } from '../tools/autonomous/executeAndSend.js';
import {
  handleQuoteTransfer,
  handlePriceTransfer,
  handleCommitTransfer,
  handleTransferStatus,
  handleReportStep,
  handleSubmitOrder,
  handleAttachReference,
  handleCapabilities,
  handleSubmitSolanaTransaction,
} from '../tools/v2/v2Transfer.js';
import { handleCommitTransferWithGas, handleCompositionStatus } from '../tools/v2/v2Composition.js';
import { handleScanBalances, handleQuoteLiquidation, handleSolanaBalance } from '../tools/v2/v2Wallet.js';
import {
  handleRampCapabilities,
  handleRampPrepareAction,
  handleRampSubmitAction,
  handleRampDelegatedCall,
  handleRampLeg2Quote,
} from '../tools/v2/v2Ramp.js';
import { handleAnalyticsOverview, handleDashboardSummary, handleCorridors } from '../tools/v2/v2Ops.js';
import {
  handleRegisterWebhook,
  handleListWebhooks,
  handleDisableWebhook,
  handleRotateWebhookSecret,
  handleRetireWebhookSecret,
} from '../tools/v2/v2Ops.js';
import {
  handleJourneyPlan,
  handleJourneyCommit,
  handleJourneyStatus,
  handleJourneyAdvance,
  handleJourneyRestartQuote,
  handleJourneyAcceptNewTerms,
  handleMeshCoverage,
} from '../tools/v2/v2Journey.js';
import {
  handlePlanBasket,
  handleBeginBasket,
  handleCommitBasketLeg,
  handleBasketLegSteps,
  handleRequoteBasketLeg,
  handleCancelBasket,
  handleBasketProgress,
} from '../tools/v2/v2Basket.js';
import { handleCreateBurnerWallet } from '../tools/local/createBurnerWallet.js';
import { handleGetPositions } from '../tools/local/getPositions.js';
import { handlePrepareWalletSwap } from '../tools/local/prepareWalletSwap.js';
import { handleGetPriceImpact } from '../tools/local/priceImpact.js';
import { handleFindTokens, handleListChains } from '../tools/local/discovery.js';
import {
  handleGetWalletBalance,
  handleGetTokenPriceUSD,
  handleGetQuoteUSD,
  handleGetMultipleTokenPricesUSD,
  handleGetTradeInfo,
  handlePrepareSwap,
  handleCheckAllowance,
  handleGetApprovalCalldata,
  handleGetApprovalCalldataForAmount,
  handleEstimateAffiliateEarning,
  handleGetTokenDecimals,
  handleGetTokenSymbol,
} from '../tools/local/swapTools.js';

/** JSON.stringify throws outright on a bigint ("Do not know how to serialize a
 *  BigInt"). ethers v6 returns bigints from plenty of reads, and the newly
 *  dispatched single-chain tools hand SDK objects straight back, so a raw
 *  stringify would turn a working call into an opaque crash. Coerce to string
 *  -- lossless for the caller, and the same shape the SDK already uses for
 *  every amount field it returns as a decimal string. */
function stringify(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

/** Read at runtime so serverInfo can never drift from the published version.
 *  `../../package.json` resolves from both dist/mcp/server.js and src/mcp/server.ts. */
const { version: PACKAGE_VERSION } = require('../../package.json') as { version: string };

export function createEmpxMcpServer(config: EmpxMcpConfig, stores: SessionStores = createSessionStores()): Server {
  const validateArgs = createArgsValidator(TOOL_SCHEMAS);
  const enabled = enabledToolNames(config, Object.keys(TOOL_SCHEMAS));
  const server = new Server(
    { name: 'empx-mcp', version: PACKAGE_VERSION },
    {
      capabilities: { tools: {}, prompts: {}, resources: {}, logging: {} },
      instructions: serverInstructions(config, enabled),
    },
  );

  /** Runs one tool under the request's abort signal, log sink and optional
   *  progress sink. Shared by tools/call and resources/read so both get
   *  identical validation, gating, retry and cancellation behaviour. */
  const run = (name: string, args: Record<string, unknown>, signal: AbortSignal, progressSink?: ProgressSink) => {
    if (TOOL_SCHEMAS[name] && !enabled.has(name)) {
      throw new EmpxToolError(
        'TOOL_DISABLED',
        `Tool ${name} is disabled on this server (EMPX_TOOLSETS / EMPX_READ_ONLY / EMPX_ENABLE_BURNER_WALLET / EMPX_EXECUTION_MODE).`,
      );
    }
    const sink: LogSink = (level, data) => {
      void server
        .sendLoggingMessage({ level, logger: 'empx-mcp', data: { tool: name, ...data } })
        .catch(() => undefined);
    };
    return runWithSessionStores(stores, () =>
      runWithLogSink(sink, () =>
        runWithProgressSink(progressSink, () =>
          runWithAbortSignal(signal, () => dispatch(name, args, config, validateArgs, signal)),
        ),
      ),
    );
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Object.values(TOOL_SCHEMAS)
      .filter((t) => enabled.has(t.name))
      .map(toMcpTool),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args } = request.params;
    const a = (args ?? {}) as Record<string, unknown>;
    const progressToken = request.params._meta?.progressToken;
    const progressSink: ProgressSink | undefined =
      progressToken !== undefined
        ? (progress, message) => {
            void extra
              .sendNotification({
                method: 'notifications/progress',
                params: { progressToken, progress, ...(message ? { message } : {}) },
              })
              .catch(() => undefined);
          }
        : undefined;
    try {
      const result = await run(name, a, extra.signal, progressSink);
      const text = stringify(result);
      const links = resourceLinksForResult(name, result, enabled);
      const content = [{ type: 'text' as const, text }, ...links];
      const declared = TOOL_SCHEMAS[name]?.outputSchema;
      const structured =
        isMcpObjectSchema(declared) && typeof result === 'object' && result !== null && !Array.isArray(result);
      return structured ? { content, structuredContent: JSON.parse(text) } : { content };
    } catch (err) {
      return { content: [{ type: 'text', text: formatToolError(err, name) }], isError: true };
    }
  });

  const mode = config.executionMode ?? 'wallet';
  const promptEnabled = (p: EmpxPrompt) =>
    (p.modes ?? ['wallet']).includes(mode) && p.tools.every((t) => enabled.has(t));

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: Object.values(PROMPTS)
      .filter(promptEnabled)
      .map((p) => ({
        name: p.name,
        title: p.title,
        description: p.description,
        arguments: p.arguments,
      })),
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const prompt = PROMPTS[request.params.name];
    if (!prompt || !promptEnabled(prompt)) {
      throw new McpError(ErrorCode.InvalidParams, `Unknown prompt: ${request.params.name}`);
    }
    let text: string;
    try {
      text = renderPrompt(prompt, request.params.arguments);
    } catch (err) {
      throw new McpError(ErrorCode.InvalidParams, err instanceof Error ? err.message : String(err));
    }
    return {
      description: prompt.description,
      messages: [{ role: 'user', content: { type: 'text', text } }],
    };
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: STATIC_RESOURCES.filter((r) => enabled.has(r.tool)).map((r) => ({
      uri: r.uri,
      name: r.name,
      title: r.title,
      description: r.description,
      mimeType: 'application/json',
    })),
  }));

  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
    resourceTemplates: RESOURCE_TEMPLATES.filter((t) => enabled.has(t.tool)).map((t) => ({
      uriTemplate: t.uriTemplate,
      name: t.name,
      title: t.title,
      description: t.description,
      mimeType: 'application/json',
    })),
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request, extra) => {
    const { uri } = request.params;
    const target = resolveResource(uri);
    // -32002 is the spec's "resource not found" code.
    if (!target || !enabled.has(target.tool)) {
      throw new McpError(-32002, `Resource not found: ${uri}`);
    }
    try {
      const result = await run(target.tool, target.args, extra.signal);
      return { contents: [{ uri, mimeType: 'application/json', text: stringify(result) }] };
    } catch (err) {
      const e = toToolError(err, target.tool);
      const code = e.code === 'INVALID_ARGUMENTS' ? ErrorCode.InvalidParams : ErrorCode.InternalError;
      throw new McpError(code, e.message, e);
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
  getPositions: handleGetPositions,
  createBurnerWallet: handleCreateBurnerWallet,
  executeAndSend: handleExecuteAndSend,
  agentWalletStatus: handleAgentWalletStatus,

  findTokens: handleFindTokens,
  listChains: handleListChains,
  prepareWalletSwap: handlePrepareWalletSwap,
  getPriceImpact: handleGetPriceImpact,

  getWalletBalance: handleGetWalletBalance,
  getTokenPriceUSD: handleGetTokenPriceUSD,
  getQuoteUSD: handleGetQuoteUSD,
  getMultipleTokenPricesUSD: handleGetMultipleTokenPricesUSD,
  getTradeInfo: handleGetTradeInfo,
  prepareSwap: handlePrepareSwap,
  checkAllowance: handleCheckAllowance,
  getApprovalCalldata: handleGetApprovalCalldata,
  getApprovalCalldataForAmount: handleGetApprovalCalldataForAmount,
  estimateAffiliateEarning: handleEstimateAffiliateEarning,
  getTokenDecimals: handleGetTokenDecimals,
  getTokenSymbol: handleGetTokenSymbol,

  // v2 mode only (toolsets.ts hides them otherwise)
  quoteTransfer: handleQuoteTransfer,
  priceTransfer: handlePriceTransfer,
  commitTransfer: handleCommitTransfer,
  transferStatus: handleTransferStatus,
  reportStep: handleReportStep,
  submitOrder: handleSubmitOrder,
  submitSolanaTransaction: handleSubmitSolanaTransaction,
  commitTransferWithGas: handleCommitTransferWithGas,
  compositionStatus: handleCompositionStatus,
  scanBalances: handleScanBalances,
  solanaBalance: handleSolanaBalance,
  quoteLiquidation: handleQuoteLiquidation,
  rampCapabilities: handleRampCapabilities,
  rampPrepareAction: handleRampPrepareAction,
  rampSubmitAction: handleRampSubmitAction,
  rampDelegatedCall: handleRampDelegatedCall,
  rampLeg2Quote: handleRampLeg2Quote,
  analyticsOverview: handleAnalyticsOverview,
  dashboardSummary: handleDashboardSummary,
  corridors: handleCorridors,
  registerWebhook: handleRegisterWebhook,
  listWebhooks: handleListWebhooks,
  disableWebhook: handleDisableWebhook,
  rotateWebhookSecret: handleRotateWebhookSecret,
  retireWebhookSecret: handleRetireWebhookSecret,
  attachReference: handleAttachReference,
  capabilities: handleCapabilities,
  meshCoverage: handleMeshCoverage,
  journeyPlan: handleJourneyPlan,
  journeyCommit: handleJourneyCommit,
  journeyStatus: handleJourneyStatus,
  journeyAdvance: handleJourneyAdvance,
  journeyRestartQuote: handleJourneyRestartQuote,
  journeyAcceptNewTerms: handleJourneyAcceptNewTerms,
  planBasket: handlePlanBasket,
  beginBasket: handleBeginBasket,
  commitBasketLeg: handleCommitBasketLeg,
  basketLegSteps: handleBasketLegSteps,
  requoteBasketLeg: handleRequoteBasketLeg,
  cancelBasket: handleCancelBasket,
  basketProgress: handleBasketProgress,
};

/** Tools whose handlers are PURELY READ-ONLY and therefore safe to retry on a
 *  transient RPC failure. Deliberately an ALLOWLIST, not a blocklist. `execute`
 *  is absent: it POSTs to the Partner API, which reserves partner quota and
 *  agent spend. Anything that reaches an API with a side effect must stay off
 *  this list. */
const RETRY_SAFE_TOOLS = new Set([
  'getWalletBalance',
  'getTokenPriceUSD',
  'getQuoteUSD',
  'getMultipleTokenPricesUSD',
  'getTradeInfo',
  'prepareSwap',
  'checkAllowance',
  'estimateAffiliateEarning',
  'getTokenDecimals',
  'getTokenSymbol',
  'prepareWalletSwap',
  'findTokens',
]);

/** Tools whose every network call goes through fetchWithDeadline (the V2
 *  API). Those already get a per-request EMPX_HTTP_TIMEOUT_MS deadline
 *  and abort on MCP cancellation, so they are NOT wrapped again: an outer
 *  deadline could cut a multi-request flow halfway through. Every other tool
 *  is local SDK code whose ethers RPC calls
 *  have no deadline at all -- observed 2026-09-24, findTokens hung on a public
 *  RPC until the client gave up at 60s. registry.test.ts checks this list. */
export const HTTP_BACKED_TOOLS = new Set(Object.keys(V2_TOOLS));

/** Tools that broadcast and then wait for receipts. An outer deadline would
 *  report TIMEOUT for a trade that is already on-chain and invite a resend, so
 *  these bound each wait themselves (EMPX_SIGNER_CONFIRM_TIMEOUT_MS) and
 *  always report what was sent. */
export const SELF_TIMED_TOOLS = new Set(['executeAndSend']);

async function dispatch(
  name: string,
  args: Record<string, unknown>,
  config: EmpxMcpConfig,
  validateArgs: ArgsValidator,
  signal?: AbortSignal,
) {
  const handler = HANDLERS[name];
  if (!handler) throw new EmpxToolError('UNKNOWN_TOOL', `Unknown tool: ${name}`);
  validateArgs(name, args);
  const work = () => (RETRY_SAFE_TOOLS.has(name) ? withRpcRetry(() => handler(config, args)) : handler(config, args));
  if (HTTP_BACKED_TOOLS.has(name) || SELF_TIMED_TOOLS.has(name)) return work();
  return withDeadline(work(), config.toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS, name, signal);
}

export { RETRY_SAFE_TOOLS, withDeadline };
