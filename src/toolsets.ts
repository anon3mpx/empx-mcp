// src/toolsets.ts
//
// Operators can narrow the advertised surface with EMPX_TOOLSETS (a comma list
// of the names below) and/or EMPX_READ_ONLY=1 (drop every tool whose
// readOnlyHint is false). Fewer tools means less context spent on schemas and
// fewer wrong picks. Default is everything, so existing configs are unchanged.
//
// Every tool belongs to exactly one toolset; registry.test.ts enforces it.
import type { EmpxMcpConfig } from './config.js';
import { TOOL_ANNOTATIONS } from './toolAnnotations.js';

export const TOOLSETS = {
  swap: [
    'execute', 'quote', 'simulate', 'status', 'buildIntentActionMessage', 'submitIntentAction',
    // v2 mode only
    'quoteTransfer', 'commitTransfer', 'transferStatus', 'reportStep', 'submitOrder', 'attachReference',
  ],
  basket: [
    'basket', 'multiswap', 'executeBasket', 'basketCapabilities', 'basketStatus',
    'basketLegSubmitted', 'basketLegRetry',
    // v2 mode only
    'planBasket', 'beginBasket', 'commitBasketLeg', 'basketLegSteps', 'requoteBasketLeg', 'cancelBasket', 'basketProgress',
  ],
  // v2 mode only: two-order journeys (D04).
  journey: [
    'journeyPlan', 'journeyCommit', 'journeyStatus', 'journeyAdvance', 'journeyRestartQuote', 'journeyAcceptNewTerms',
  ],
  discovery: [
    'findTokens', 'listChains', 'getSupportedChains', 'getTokenDecimals', 'getTokenSymbol',
    // v2 mode only
    'capabilities', 'meshCoverage',
  ],
  pricing: [
    'getPriceImpact', 'getTokenPriceUSD', 'getQuoteUSD', 'getMultipleTokenPricesUSD', 'getTradeInfo',
    'estimateAffiliateEarning',
  ],
  wallet: ['getWalletBalance', 'scanWallet', 'getPositions', 'createBurnerWallet'],
  // Local calldata builders that skip Partner quota and AgentPolicyGuard.
  localSwap: [
    'prepareWalletSwap', 'prepareSwap', 'swap', 'checkAllowance', 'getApprovalCalldata',
    'getApprovalCalldataForAmount',
  ],
  erc7683: ['erc7683Resolve', 'erc7683Open'],
  // Autonomous mode only: signs with the agent wallet.
  agent: ['executeAndSend', 'confirmSubmitted', 'agentWalletStatus'],
} as const satisfies Record<string, readonly string[]>;

export type Toolset = keyof typeof TOOLSETS;

export function parseToolsets(raw: string | undefined): ReadonlySet<Toolset> | undefined {
  if (!raw || !raw.trim()) return undefined;
  const names = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = names.filter((n) => !(n in TOOLSETS));
  if (unknown.length > 0) {
    throw new Error(
      `EMPX_TOOLSETS has unknown toolset(s): ${unknown.join(', ')}. ` +
      `Valid: ${Object.keys(TOOLSETS).join(', ')}.`,
    );
  }
  return new Set(names as Toolset[]);
}

/** Tools that stay off unless the operator opts in, whatever the toolsets.
 *  createBurnerWallet writes private keys to disk, which should never be a
 *  side effect of merely installing the server. */
/** Tools that exist only against the V2 API (EMPX_API_MODE=v2). */
export const V2_ONLY_TOOLS: readonly string[] = [
  'quoteTransfer', 'commitTransfer', 'transferStatus', 'reportStep', 'submitOrder', 'attachReference',
  'capabilities', 'meshCoverage',
  ...TOOLSETS.journey,
  'planBasket', 'beginBasket', 'commitBasketLeg', 'basketLegSteps', 'requoteBasketLeg', 'cancelBasket', 'basketProgress',
];

/** Tools that talk to the V1 cross-chain API (intent ids, /quote, /basket, intent actions). In v2 mode they are
 *  hidden and refused: the V2 tools above replace them. Same-chain tools (execute, the swap SDK tools) are not
 *  listed; they stay on the V1 / swap-SDK path in both modes. */
export const V1_ONLY_TOOLS: readonly string[] = [
  'quote', 'simulate', 'status', 'buildIntentActionMessage', 'submitIntentAction', 'confirmSubmitted',
  'basket', 'multiswap', 'executeBasket', 'basketCapabilities', 'basketStatus', 'basketLegSubmitted', 'basketLegRetry',
  'erc7683Resolve', 'erc7683Open',
];

/** What replaces each V1-only tool in v2 mode, for the refusal hint. */
export const V1_REPLACEMENTS: Readonly<Record<string, string>> = {
  quote: 'quoteTransfer', simulate: 'quoteTransfer', status: 'transferStatus',
  buildIntentActionMessage: 'reportStep / submitOrder', submitIntentAction: 'reportStep / submitOrder',
  confirmSubmitted: 'reportStep',
  basket: 'planBasket', multiswap: 'planBasket', executeBasket: 'beginBasket', basketCapabilities: 'capabilities',
  basketStatus: 'basketProgress', basketLegSubmitted: 'reportStep', basketLegRetry: 'requoteBasketLeg',
  erc7683Resolve: 'quoteTransfer', erc7683Open: 'commitTransfer',
};

export function isV2Mode(config: EmpxMcpConfig): boolean {
  return config.apiMode === 'v2';
}

const OPT_IN_TOOLS: Record<string, (config: EmpxMcpConfig) => boolean> = {
  ...Object.fromEntries(V2_ONLY_TOOLS.map((t) => [t, isV2Mode])),
  ...Object.fromEntries(V1_ONLY_TOOLS.map((t) => [t, (c: EmpxMcpConfig) => !isV2Mode(c)])),
  createBurnerWallet: (config) => config.burnerWalletEnabled === true,
  executeAndSend: isAutonomous,
  // V1-only AND autonomous-only
  confirmSubmitted: (config) => isAutonomous(config) && !isV2Mode(config),
  agentWalletStatus: isAutonomous,
};

/** The agent toolset signs with a server-held key, so it exists only when the
 *  operator set EMPX_EXECUTION_MODE=autonomous (which also refuses to start
 *  alongside EMPX_READ_ONLY). */
function isAutonomous(config: EmpxMcpConfig): boolean {
  return config.executionMode === 'autonomous';
}

/** The tool names this server advertises and will dispatch under `config`. */
export function enabledToolNames(config: EmpxMcpConfig, allTools: readonly string[]): Set<string> {
  const inSets = config.toolsets
    ? new Set<string>([...config.toolsets].flatMap((t) => TOOLSETS[t]))
    : undefined;
  return new Set(
    allTools.filter((name) =>
      (!inSets || inSets.has(name)) &&
      (OPT_IN_TOOLS[name]?.(config) ?? true) &&
      !(config.readOnly && TOOL_ANNOTATIONS[name]?.readOnlyHint !== true)),
  );
}
