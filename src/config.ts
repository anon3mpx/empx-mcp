import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseToolsets, type Toolset } from './toolsets.js';

export type RpcMode = 'public' | 'private' | 'x402';

/** EMPX_EXECUTION_MODE. `wallet` (default): tools return transactions for the
 *  user's own wallet to sign. `autonomous`: the server loads an agent wallet
 *  and signs and broadcasts itself, inside the guardrails below. Set by the
 *  operator in env, never by a tool argument, so an agent cannot grant itself
 *  signing authority. */
export type ExecutionMode = 'wallet' | 'autonomous';

/** EMPX_API_MODE. `v1` (default): the Partner API at EMPX_API_URL, unchanged.
 *  `v2`: cross-chain goes through the V2 API at EMPX_V2_API_URL; same-chain
 *  swaps stay on the V1 / swap-SDK path in both modes. */
export type ApiMode = 'v1' | 'v2';

/** The worst trust tier the operator accepts in v2 mode. No default. */
export type MaxTier = 1 | 2 | 3;

/** Where the autonomous agent wallet's key comes from. Loaded once at startup
 *  by agentWallet.ts; the key itself never enters EmpxMcpConfig. */
export type SignerSource =
  | { kind: 'keyFile'; path: string; passwordFile?: string; password?: string }
  | { kind: 'env'; privateKey: string };

export interface Guardrails {
  /** EMPX_SIGNER_MAX_TX_USD. Required in autonomous mode. */
  maxTxUsd: number;
  /** EMPX_SIGNER_MAX_DAILY_USD. Rolling 24h, persisted across restarts. Required. */
  maxDailyUsd: number;
  /** EMPX_SIGNER_MAX_SLIPPAGE_BPS. Same-chain slippage ceiling. Defaults to 100. */
  maxSlippageBps: number;
  /** EMPX_SIGNER_ALLOWED_CHAINS. Undefined means any chain. */
  allowedChains?: ReadonlySet<number>;
  /** EMPX_SIGNER_ALLOWED_TOKENS as `chainId:address` (lowercased). Undefined means any token. */
  allowedTokens?: ReadonlySet<string>;
  /** EMPX_SIGNER_PAUSE_FILE. While this file exists, nothing is signed. */
  pauseFile: string;
}

export interface AutonomousConfig {
  signer: SignerSource;
  guardrails: Guardrails;
  /** EMPX_SIGNER_STATE_DIR. Spend ledger, idempotency records and the wallet lock. */
  stateDir: string;
  /** EMPX_SIGNER_RPC_URLS as `chainId=url,...`. Overrides the RPC used to send on that chain. */
  rpcUrls: ReadonlyMap<number, string>;
  /** EMPX_SIGNER_CONFIRM_TIMEOUT_MS. How long to wait for each receipt. Defaults to 120000. */
  confirmTimeoutMs: number;
}

export interface EmpxMcpConfig {
  apiKey: string;
  agentId?: string;
  apiBaseUrl: string;
  rpcMode: RpcMode;
  // private mode
  rpcUrl?: string;
  // x402 mode
  x402Endpoint?: string;
  x402PaymentKey?: string;
  x402MaxPaymentPerCallRaw?: bigint;
  httpTimeoutMs: number;
  /** EMPX_TOOL_TIMEOUT_MS. Deadline for local SDK tools, which make RPC calls
   *  that httpTimeoutMs does not cover. Optional so test configs can omit it. */
  toolTimeoutMs?: number;
  /** EMPX_TOOLSETS. Undefined means every toolset. */
  toolsets?: ReadonlySet<Toolset>;
  /** EMPX_READ_ONLY. Hides and refuses every tool whose readOnlyHint is false. */
  readOnly?: boolean;
  /** EMPX_ENABLE_BURNER_WALLET. createBurnerWallet is hidden unless set. */
  burnerWalletEnabled?: boolean;
  /** EMPX_BURNER_WALLET_DIR. Where createBurnerWallet writes key files. */
  burnerWalletDir?: string;
  /** EMPX_EXECUTION_MODE. Undefined means 'wallet'. */
  executionMode?: ExecutionMode;
  /** Set only when executionMode is 'autonomous'. */
  autonomous?: AutonomousConfig;
  /** EMPX_API_MODE. Undefined means 'v1'. */
  apiMode?: ApiMode;
  /** EMPX_V2_API_URL. Required in v2 mode; there is no built-in V2 host. Host only, no /v2 suffix. */
  v2BaseUrl?: string;
  /** EMPX_MAX_TIER. Required in v2 mode. Set by the operator, never by a tool argument. */
  maxTier?: MaxTier;
  /** EMPX_V2_EXPLICIT_RAILS. Custodial or explicit-only V2 rails are used only when named here. */
  v2ExplicitRails?: readonly string[];
  /** The loaded agent wallet. Set by cli.ts after the async key load, never by loadConfig. */
  agentWallet?: import('./agentWallet.js').AgentWallet;
}

/** Reads EMPX_API_KEY (required), EMPX_AGENT_ID (optional), EMPX_API_URL
 *  (optional, defaults to the production Partner host), and the RPC mode
 *  (EMPX_RPC_MODE + its mode-specific fields) from process.env. Throws with
 *  a clear message on any missing REQUIRED field for the chosen mode --
 *  fail loud at startup, not on the first tool call. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): EmpxMcpConfig {
  const apiKey = env.EMPX_API_KEY;
  if (!apiKey) {
    throw new Error(
      'EMPX_API_KEY is required. Set it in your MCP client config, e.g.:\n' +
      '  { "mcpServers": { "empx": { "env": { "EMPX_API_KEY": "empx_..." } } } }'
    );
  }

  const rpcMode = (env.EMPX_RPC_MODE ?? 'public') as RpcMode;
  if (rpcMode !== 'public' && rpcMode !== 'private' && rpcMode !== 'x402') {
    throw new Error(`EMPX_RPC_MODE must be "public", "private", or "x402" -- got "${rpcMode}"`);
  }
  if (rpcMode === 'private' && !env.EMPX_RPC_URL) {
    throw new Error('EMPX_RPC_MODE=private requires EMPX_RPC_URL to be set.');
  }
  if (rpcMode === 'x402' && (!env.EMPX_X402_ENDPOINT || !env.EMPX_X402_PAYMENT_KEY)) {
    throw new Error(
      'EMPX_RPC_MODE=x402 requires EMPX_X402_ENDPOINT and EMPX_X402_PAYMENT_KEY to both be set.'
    );
  }
  if (rpcMode === 'public') {
    // Not an error -- but a real, deliberate warning per SPEC-001 Sec5:
    // public RPCs are rate-limited and unreliable for automation/trading.
    console.error(
      '[empx-mcp] WARNING: EMPX_RPC_MODE is unset or "public". Public RPCs are ' +
      'rate-limited and not reliable for automation or live trading. Set ' +
      'EMPX_RPC_MODE=private (with EMPX_RPC_URL) or EMPX_RPC_MODE=x402 for real use.'
    );
  }

  const executionMode = (env.EMPX_EXECUTION_MODE || 'wallet') as ExecutionMode;
  if (executionMode !== 'wallet' && executionMode !== 'autonomous') {
    throw new Error(`EMPX_EXECUTION_MODE must be "wallet" or "autonomous" -- got "${executionMode}"`);
  }
  const readOnly = parseBool('EMPX_READ_ONLY', env.EMPX_READ_ONLY);
  const v2 = loadV2Config(env);
  const autonomous = executionMode === 'autonomous' ? loadAutonomousConfig(env, readOnly) : undefined;

  return {
    apiKey,
    agentId: env.EMPX_AGENT_ID,
    // Production Partner host when EMPX_API_URL is unset. Override with a
    // host only -- no trailing /partner/v1 (partnerApiUrl appends that path).
    apiBaseUrl: env.EMPX_API_URL ?? 'https://partners.crosschain.empx.io',
    rpcMode,
    rpcUrl: env.EMPX_RPC_URL,
    x402Endpoint: env.EMPX_X402_ENDPOINT,
    x402PaymentKey: env.EMPX_X402_PAYMENT_KEY,
    x402MaxPaymentPerCallRaw: env.EMPX_X402_MAX_PAYMENT_PER_CALL_RAW
      ? BigInt(env.EMPX_X402_MAX_PAYMENT_PER_CALL_RAW)
      : undefined,
    httpTimeoutMs: parseHttpTimeoutMs(env.EMPX_HTTP_TIMEOUT_MS),
    toolTimeoutMs: parsePositiveMs('EMPX_TOOL_TIMEOUT_MS', env.EMPX_TOOL_TIMEOUT_MS, DEFAULT_TOOL_TIMEOUT_MS),
    toolsets: parseToolsets(env.EMPX_TOOLSETS),
    readOnly,
    burnerWalletEnabled: parseBool('EMPX_ENABLE_BURNER_WALLET', env.EMPX_ENABLE_BURNER_WALLET),
    burnerWalletDir: env.EMPX_BURNER_WALLET_DIR || join(homedir(), '.empx-mcp', 'wallets'),
    executionMode,
    autonomous,
    ...v2,
  };
}

/** v1 adds no keys, so a v1 config is exactly what it was before v2 existed. */
function loadV2Config(env: NodeJS.ProcessEnv): Partial<EmpxMcpConfig> {
  const apiMode = (env.EMPX_API_MODE || 'v1') as ApiMode;
  if (apiMode !== 'v1' && apiMode !== 'v2') {
    throw new Error(`EMPX_API_MODE must be "v1" or "v2" -- got "${apiMode}"`);
  }
  if (apiMode === 'v1') return {};

  const url = env.EMPX_V2_API_URL;
  if (!url || !/^https?:\/\/[^/\s]+/.test(url)) {
    throw new Error(
      'EMPX_API_MODE=v2 requires EMPX_V2_API_URL, the host of the V2 API (for example https://api.example.com). ' +
      'There is no built-in V2 host.',
    );
  }
  const tier = Number(env.EMPX_MAX_TIER);
  if (!env.EMPX_MAX_TIER || (tier !== 1 && tier !== 2 && tier !== 3)) {
    throw new Error(
      'EMPX_API_MODE=v2 requires EMPX_MAX_TIER, the worst trust tier you accept (1, 2 or 3). There is no default.',
    );
  }
  const rails = env.EMPX_V2_EXPLICIT_RAILS?.split(',').map((s) => s.trim()).filter(Boolean);
  return {
    apiMode,
    v2BaseUrl: url,
    maxTier: tier as MaxTier,
    ...(rails && rails.length > 0 ? { v2ExplicitRails: rails } : {}),
  };
}

/** Autonomous mode trades with no human in the loop, so every limit that
 *  replaces the human is required and validated here, at startup. */
function loadAutonomousConfig(env: NodeJS.ProcessEnv, readOnly: boolean): AutonomousConfig {
  if (readOnly) {
    throw new Error('EMPX_EXECUTION_MODE=autonomous conflicts with EMPX_READ_ONLY=1. Pick one.');
  }
  if (!env.EMPX_AGENT_ID) {
    throw new Error(
      'EMPX_EXECUTION_MODE=autonomous requires EMPX_AGENT_ID, so the Partner API AgentPolicyGuard ' +
      'also checks every trade this agent makes.',
    );
  }

  const sources = [env.EMPX_SIGNER_KEY_FILE, env.EMPX_SIGNER_PRIVATE_KEY].filter(Boolean);
  if (sources.length !== 1) {
    throw new Error(
      'EMPX_EXECUTION_MODE=autonomous requires exactly one of EMPX_SIGNER_KEY_FILE (an encrypted ' +
      'keystore or a createBurnerWallet file) or EMPX_SIGNER_PRIVATE_KEY.',
    );
  }
  const signer: SignerSource = env.EMPX_SIGNER_KEY_FILE
    ? {
      kind: 'keyFile',
      path: env.EMPX_SIGNER_KEY_FILE,
      passwordFile: env.EMPX_SIGNER_PASSWORD_FILE || undefined,
      password: env.EMPX_SIGNER_PASSWORD || undefined,
    }
    : { kind: 'env', privateKey: env.EMPX_SIGNER_PRIVATE_KEY! };

  const maxTxUsd = parsePositiveNumber('EMPX_SIGNER_MAX_TX_USD', env.EMPX_SIGNER_MAX_TX_USD);
  const maxDailyUsd = parsePositiveNumber('EMPX_SIGNER_MAX_DAILY_USD', env.EMPX_SIGNER_MAX_DAILY_USD);
  if (maxTxUsd > maxDailyUsd) {
    throw new Error('EMPX_SIGNER_MAX_TX_USD must not exceed EMPX_SIGNER_MAX_DAILY_USD.');
  }
  const stateDir = env.EMPX_SIGNER_STATE_DIR || join(homedir(), '.empx-mcp', 'state');

  return {
    signer,
    guardrails: {
      maxTxUsd,
      maxDailyUsd,
      maxSlippageBps: parseMaxSlippage(env.EMPX_SIGNER_MAX_SLIPPAGE_BPS),
      allowedChains: parseChainList(env.EMPX_SIGNER_ALLOWED_CHAINS),
      allowedTokens: parseTokenList(env.EMPX_SIGNER_ALLOWED_TOKENS),
      pauseFile: env.EMPX_SIGNER_PAUSE_FILE || join(stateDir, 'PAUSE'),
    },
    stateDir,
    rpcUrls: parseRpcUrls(env.EMPX_SIGNER_RPC_URLS),
    confirmTimeoutMs: parsePositiveMs('EMPX_SIGNER_CONFIRM_TIMEOUT_MS', env.EMPX_SIGNER_CONFIRM_TIMEOUT_MS, 120_000),
  };
}

function parsePositiveNumber(name: string, raw: string | undefined): number {
  const n = Number(raw);
  if (!raw || !Number.isFinite(n) || n <= 0) {
    throw new Error(`EMPX_EXECUTION_MODE=autonomous requires ${name}, a positive number of USD.`);
  }
  return n;
}

function parseMaxSlippage(raw: string | undefined): number {
  if (!raw) return 100;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 2000) {
    throw new Error('EMPX_SIGNER_MAX_SLIPPAGE_BPS must be an integer from 0 to 2000.');
  }
  return n;
}

function parseChainList(raw: string | undefined): ReadonlySet<number> | undefined {
  if (!raw || !raw.trim()) return undefined;
  const ids = raw.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
  if (ids.some((n) => !Number.isInteger(n) || n <= 0)) {
    throw new Error('EMPX_SIGNER_ALLOWED_CHAINS must be a comma list of chain ids, e.g. "1,8453".');
  }
  return new Set(ids);
}

function parseTokenList(raw: string | undefined): ReadonlySet<string> | undefined {
  if (!raw || !raw.trim()) return undefined;
  const entries = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (const e of entries) {
    if (!/^\d+:(0x[0-9a-fA-F]{40}|NATIVE)$/.test(e)) {
      throw new Error(
        `EMPX_SIGNER_ALLOWED_TOKENS entry "${e}" must be chainId:address or chainId:NATIVE, e.g. "8453:0x8335...".`,
      );
    }
  }
  return new Set(entries.map((e) => e.toLowerCase()));
}

function parseRpcUrls(raw: string | undefined): ReadonlyMap<number, string> {
  const map = new Map<number, string>();
  if (!raw || !raw.trim()) return map;
  for (const entry of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    const eq = entry.indexOf('=');
    const chainId = Number(entry.slice(0, eq));
    const url = entry.slice(eq + 1);
    if (eq <= 0 || !Number.isInteger(chainId) || !/^https?:\/\//.test(url)) {
      throw new Error(`EMPX_SIGNER_RPC_URLS entry "${entry}" must be chainId=https://...`);
    }
    map.set(chainId, url);
  }
  return map;
}

/** Under the 60s request timeout most MCP clients use (the SDK Client's
 *  default), so the agent gets a classified TIMEOUT error rather than the
 *  host giving up with nothing. */
export const DEFAULT_TOOL_TIMEOUT_MS = 45_000;

function parsePositiveMs(name: string, raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${name} must be a positive integer (milliseconds).`);
  }
  return n;
}

function parseHttpTimeoutMs(raw: string | undefined): number {
  if (!raw) return 30_000;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error('EMPX_HTTP_TIMEOUT_MS must be a positive integer (milliseconds).');
  }
  return n;
}

function parseBool(name: string, raw: string | undefined): boolean {
  if (raw === undefined || raw === '' || raw === '0' || raw === 'false') return false;
  if (raw === '1' || raw === 'true') return true;
  throw new Error(`${name} must be 1/true or 0/false -- got "${raw}"`);
}
