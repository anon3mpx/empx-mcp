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
}

/** Reads EMPX_API_KEY (required), EMPX_AGENT_ID (optional), EMPX_API_URL
 *  (optional, defaults to a local dev VPS), and the RPC mode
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
    // No production URL baked in -- not documented anywhere in this
    // codebase as of 2026-08-15, so defaulting to a guessed production
    // endpoint would be exactly the kind of unverified claim this project
    // avoids. Defaults to the local dev VPS's real default port -- verified
    // 2026-08-15 by actually starting `npm run vps:api` in empx-cross-bridge
    // and reading its own startup log ("[VPS API] listening on
    // http://0.0.0.0:8787"), sourced from VPS_API_PORT's default in
    // src/vps/app/api.ts:63. An earlier draft guessed :3000 here without
    // running the server -- wrong, now corrected against observed behavior.
    apiBaseUrl: env.EMPX_API_URL ?? 'http://localhost:8787',
    rpcMode,
    rpcUrl: env.EMPX_RPC_URL,
    x402Endpoint: env.EMPX_X402_ENDPOINT,
    x402PaymentKey: env.EMPX_X402_PAYMENT_KEY,
    x402MaxPaymentPerCallRaw: env.EMPX_X402_MAX_PAYMENT_PER_CALL_RAW
      ? BigInt(env.EMPX_X402_MAX_PAYMENT_PER_CALL_RAW)
      : undefined,
    httpTimeoutMs: parseHttpTimeoutMs(env.EMPX_HTTP_TIMEOUT_MS),
  };
}

function parseHttpTimeoutMs(raw: string | undefined): number {
  if (!raw) return 30_000;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error('EMPX_HTTP_TIMEOUT_MS must be a positive integer (milliseconds).');
  }
  return n;
}
