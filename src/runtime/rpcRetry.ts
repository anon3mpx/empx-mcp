// src/rpcRetry.ts
//
// Measured 2026-09-01 against `https://mainnet.base.org` (the SDK's own default
// for Base), 6 interleaved rounds of the same four read-only calls:
//
//     prepareSwap    2 ok / 4 fail      getTradeInfo    3 ok / 3 fail
//     checkAllowance 3 ok / 3 fail      execute         2 ok / 4 fail
//
// All four fail at the same rate, and all four are pre-existing code paths --
// so this is public-RPC unreliability, not a defect in any one handler. A
// second provider (base-rpc.publicnode.com) failed 6/6 on identical input,
// confirming it varies by provider rather than by request.
//
// A ~50% failure rate makes the server unusable for an agent, which cannot
// meaningfully recover on its own. `config.ts` already warns at startup that
// public RPCs are unreliable for automation; this makes the default mode
// survivable rather than merely documented.
//
// SAFETY: only ever wrap READ-ONLY work. Every tool here returns calldata for
// the caller's own signer and never broadcasts, so a retry can at worst repeat
// a query. Do not wrap anything that sends a transaction.
import { logEvent } from '../mcp/requestLog.js';

/** Transient shapes seen from ethers v6 / JSON-RPC when a provider drops or
 *  throttles a call. `missing revert data` with `data=null` is the one this
 *  was built for: a genuine revert carries revert data, a dropped call does
 *  not. A real revert will still surface after the attempts are exhausted --
 *  retrying costs a little latency, never correctness. */
const TRANSIENT = [
  'missing revert data',
  'could not coalesce error',
  'failed to detect network',
  'timeout',
  'ETIMEDOUT',
  'ECONNRESET',
  'ENOTFOUND',
  'socket hang up',
  'rate limit',
  'too many requests',
  'SERVER_ERROR',
  'NETWORK_ERROR',
  'bad response',
];

export function isTransientRpcError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: string } | null)?.code ?? '';
  const haystack = `${msg} ${code}`.toLowerCase();
  return TRANSIENT.some((t) => haystack.includes(t.toLowerCase()));
}

/** Turns an opaque provider error into an actionable one.
 *
 *  ROOT CAUSE, measured 2026-09-01 with raw `eth_call` against the real Base
 *  router (`0xB12b7C117434B58B7623f994F4D0b4af7BC0Ac37`), identical calldata,
 *  varying only `maxSteps`:
 *
 *      base.drpc.org             maxSteps 1 ok  2 ok  3 REVERT  4 REVERT
 *      base-rpc.publicnode.com   maxSteps 1 ok  2 ok  3 REVERT  4 REVERT
 *      mainnet.base.org          maxSteps 1 ok  2 ok  3 ok      4 ok
 *
 *  `findBestPath` is a heavy on-chain path search. Providers that cap `eth_call`
 *  compute abort it and return `execution reverted` with NO revert data, which
 *  ethers surfaces as "missing revert data" — an error that reads like a bug in
 *  the caller. It is not: the SDK's DEFAULT maxSteps is 3, so EmpX's default
 *  routing depth exceeds what several common public RPCs will execute.
 *
 *  Batching was ruled out: `batchMaxCount: 1` changes nothing. A cheap
 *  `allowance` call succeeds on all three providers, so the endpoints are
 *  healthy — it is specifically the expensive call they refuse. */
export function explainRpcError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);

  if (/Cannot convert undefined to a BigInt/i.test(msg)) {
    return (
      `${msg}\n\n` +
      '[empx-mcp] LIKELY CAUSE: one of the token addresses does not exist on the chain you ' +
      'specified, so its decimals could not be read. Token addresses are DIFFERENT on every ' +
      'chain — an address copied from another chain will produce exactly this error. ' +
      'FIX: call findTokens with that chainId to get the correct address for the symbol you want.'
    );
  }

  if (/could not decode result data/i.test(msg) && /0x"/.test(msg)) {
    return (
      `${msg}\n\n` +
      '[empx-mcp] LIKELY CAUSE: there is no contract at that address on this chain — the call ' +
      'returned empty data. Either the address belongs to a different chain, or it is a wallet ' +
      'rather than a token. FIX: verify it with findTokens for this chainId.'
    );
  }

  if (/bad address checksum/i.test(msg)) {
    return (
      `${msg}\n\n` +
      '[empx-mcp] LIKELY CAUSE: the address has mixed upper/lower case that does not match its ' +
      'EIP-55 checksum — usually from hand-editing or truncating an address. FIX: pass it in all ' +
      'lower case, or use the exact address returned by findTokens.'
    );
  }

  const looksLikeComputeCap = /missing revert data|execution reverted/i.test(msg) && /findBestPath|call/i.test(msg);
  if (!looksLikeComputeCap) return msg;
  return (
    `${msg}\n\n` +
    '[empx-mcp] TWO CAUSES produce this identical error and the message cannot tell them apart. ' +
    'Check them in this order:\n' +
    '  (1) ONE OF YOUR TOKENS IS NOT ON THIS CHAIN. The route search fails the same way when an ' +
    'input or output token does not exist at that address on that chainId — the commonest cause, ' +
    'since token addresses differ per chain. Verify both with findTokens for this chainId first.\n' +
    '  (2) YOUR RPC PROVIDER CAPS eth_call COMPUTE and aborted the search. Verified 2026-09-01: ' +
    'with maxSteps=3 (the SDK default) the same calldata reverts on base.drpc.org and ' +
    'base-rpc.publicnode.com but succeeds on mainnet.base.org. Fix by setting EMPX_RPC_MODE=' +
    'private with an endpoint that does not cap compute, or by passing maxSteps=2 — which worked ' +
    'on every provider tested, at the cost of possibly finding a worse route.'
  );
}

export interface RpcRetryOptions {
  attempts?: number;
  baseDelayMs?: number;
}

/** Retries `fn` on transient RPC failures with jittered exponential backoff.
 *  Non-transient errors (a real revert with data, a bad address, a validation
 *  failure) are rethrown immediately -- retrying those would only turn a fast,
 *  clear error into a slow one. */
export async function withRpcRetry<T>(fn: () => Promise<T>, options: RpcRetryOptions = {}): Promise<T> {
  const attempts = options.attempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 250;
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (!isTransientRpcError(err) || attempt === attempts) throw err;
      const delay = baseDelayMs * 2 ** (attempt - 1) * (0.5 + Math.random());
      logEvent('warning', {
        event: 'rpc_retry',
        attempt,
        of: attempts,
        delayMs: Math.round(delay),
        error: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
      });
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}
