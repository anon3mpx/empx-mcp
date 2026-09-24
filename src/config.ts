import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseToolsets, type Toolset } from './toolsets.js';

export type RpcMode = 'public' | 'private' | 'x402';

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
      '  { "mcpServers": { "empx": { "env": { "EMPX_API_KEY": "cross-chain_..." } } } }'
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
    readOnly: parseBool('EMPX_READ_ONLY', env.EMPX_READ_ONLY),
    burnerWalletEnabled: parseBool('EMPX_ENABLE_BURNER_WALLET', env.EMPX_ENABLE_BURNER_WALLET),
    burnerWalletDir: env.EMPX_BURNER_WALLET_DIR || join(homedir(), '.empx-mcp', 'wallets'),
  };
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
