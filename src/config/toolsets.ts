// src/config/toolsets.ts
//
// Operators can narrow the advertised surface with EMPX_TOOLSETS (a comma list
// of the names below), EMPX_PROFILE (a named preset), and/or EMPX_READ_ONLY=1
// (drop every tool whose readOnlyHint is false). Fewer tools means less context
// spent on schemas and fewer wrong picks. Default is everything except opt-in
// toolsets, so existing configs are unchanged.
//
// Every tool belongs to exactly one toolset; registry.test.ts enforces it.
import type { EmpxMcpConfig } from './config.js';
import { TOOL_ANNOTATIONS } from '../mcp/toolAnnotations.js';

export const TOOLSETS = {
  swap: [
    'priceTransfer',
    'quoteTransfer',
    'commitTransfer',
    'transferStatus',
    'reportStep',
    'submitOrder',
    'attachReference',
    'submitSolanaTransaction',
    'commitTransferWithGas',
    'compositionStatus',
  ],
  basket: [
    'planBasket',
    'beginBasket',
    'commitBasketLeg',
    'basketLegSteps',
    'requoteBasketLeg',
    'cancelBasket',
    'basketProgress',
  ],
  // Two-order journeys (D04).
  journey: [
    'journeyPlan',
    'journeyCommit',
    'journeyStatus',
    'journeyAdvance',
    'journeyRestartQuote',
    'journeyAcceptNewTerms',
  ],
  discovery: [
    'findTokens',
    'listChains',
    'getTokenDecimals',
    'getTokenSymbol',
    'capabilities',
    'meshCoverage',
    'corridors',
  ],
  pricing: [
    'getPriceImpact',
    'getTokenPriceUSD',
    'getQuoteUSD',
    'getMultipleTokenPricesUSD',
    'getTradeInfo',
    'estimateAffiliateEarning',
  ],
  wallet: [
    'getWalletBalance',
    'getPositions',
    'createBurnerWallet',
    'scanBalances',
    'solanaBalance',
    'quoteLiquidation',
    'checkAllowance',
  ],
  ramp: ['rampCapabilities', 'rampPrepareAction', 'rampSubmitAction', 'rampDelegatedCall', 'rampLeg2Quote'],
  ops: [
    'analyticsOverview',
    'dashboardSummary',
    'registerWebhook',
    'listWebhooks',
    'disableWebhook',
    'rotateWebhookSecret',
    'retireWebhookSecret',
  ],
  // Local calldata builders that skip Partner quota and AgentPolicyGuard.
  localSwap: ['prepareWalletSwap', 'prepareSwap', 'getApprovalCalldata', 'getApprovalCalldataForAmount'],
  // Autonomous mode only: signs with the agent wallet.
  agent: ['executeAndSend', 'agentWalletStatus'],
} as const satisfies Record<string, readonly string[]>;

export type Toolset = keyof typeof TOOLSETS;

export const PROFILES = {
  full: { toolsets: undefined as readonly Toolset[] | undefined, readOnly: false },
  core: { toolsets: ['swap', 'discovery', 'wallet'] as readonly Toolset[], readOnly: false },
  readonly: { toolsets: undefined as readonly Toolset[] | undefined, readOnly: true },
  ops: { toolsets: ['ops', 'discovery'] as readonly Toolset[], readOnly: false },
} as const;

export type Profile = keyof typeof PROFILES;

export function parseProfile(raw: string | undefined): Profile | undefined {
  if (!raw || !raw.trim()) return undefined;
  const name = raw.trim();
  if (!(name in PROFILES)) {
    throw new Error(`EMPX_PROFILE has unknown profile "${name}". Valid: ${Object.keys(PROFILES).join(', ')}.`);
  }
  return name as Profile;
}

export function parseToolsets(raw: string | undefined): ReadonlySet<Toolset> | undefined {
  if (!raw || !raw.trim()) return undefined;
  const names = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const unknown = names.filter((n) => !(n in TOOLSETS));
  if (unknown.length > 0) {
    throw new Error(
      `EMPX_TOOLSETS has unknown toolset(s): ${unknown.join(', ')}. ` + `Valid: ${Object.keys(TOOLSETS).join(', ')}.`,
    );
  }
  return new Set(names as Toolset[]);
}

/** Tools that stay off unless the operator opts in, whatever the toolsets.
 *  createBurnerWallet writes private keys to disk; ramp, ops, localSwap and
 *  pricing require explicit EMPX_TOOLSETS selection to keep the default tool
 *  surface focused and compact. */
const OPT_IN_TOOLS: Record<string, (config: EmpxMcpConfig) => boolean> = {
  createBurnerWallet: (config) => config.burnerWalletEnabled === true,
  ...Object.fromEntries(TOOLSETS.ramp.map((t) => [t, (c: EmpxMcpConfig) => c.toolsets?.has('ramp') === true])),
  ...Object.fromEntries(TOOLSETS.ops.map((t) => [t, (c: EmpxMcpConfig) => c.toolsets?.has('ops') === true])),
  ...Object.fromEntries(
    TOOLSETS.localSwap.map((t) => [t, (c: EmpxMcpConfig) => c.toolsets?.has('localSwap') === true]),
  ),
  ...Object.fromEntries(TOOLSETS.pricing.map((t) => [t, (c: EmpxMcpConfig) => c.toolsets?.has('pricing') === true])),
  executeAndSend: isAutonomous,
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
  const profileSpec = config.profile ? PROFILES[config.profile] : undefined;
  const effectiveToolsets =
    config.toolsets ?? (profileSpec?.toolsets ? new Set<Toolset>(profileSpec.toolsets) : undefined);
  const effectiveReadOnly = config.readOnly === true || profileSpec?.readOnly === true;
  const effectiveConfig: EmpxMcpConfig =
    effectiveToolsets !== config.toolsets || effectiveReadOnly !== config.readOnly
      ? { ...config, toolsets: effectiveToolsets, readOnly: effectiveReadOnly }
      : config;
  const inSets = effectiveToolsets ? new Set<string>([...effectiveToolsets].flatMap((t) => TOOLSETS[t])) : undefined;
  return new Set(
    allTools.filter(
      (name) =>
        (!inSets || inSets.has(name)) &&
        (OPT_IN_TOOLS[name]?.(effectiveConfig) ?? true) &&
        !(effectiveReadOnly && TOOL_ANNOTATIONS[name]?.readOnlyHint !== true),
    ),
  );
}
