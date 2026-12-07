// src/tools/discovery.ts
//
// Token and chain discovery. Both exist because a cold agent test on
// 2026-09-02 showed the surface was unusable without them:
//
//   • No token discovery at all. The chain config exposes STABLE_TOKENS and
//     TRUSTED_TOKENS as ADDRESSES WITH NO SYMBOLS, so an agent asked to "swap
//     USDC" had to already know the address. When it guessed wrong it got
//     "Cannot convert undefined to a BigInt" and — this is the real cost —
//     concluded and reported that only one chain worked at all.
//
//   • getSupportedChains returned 217,906 characters for 14 chains (~55k
//     tokens, most of it router ABI) with no way to ask for one chain. A model
//     calling it as its opening move spends a large slice of its context
//     window before doing anything.
import { getChainConfig, getAllChains, createRouter } from 'empx-swap-sdk';
import { JsonRpcProvider } from 'ethers';
import type { EmpxMcpConfig } from '../../config/config.js';
import { resolveRpcProvider } from '../../runtime/rpc.js';
import { withRpcRetry } from '../../runtime/rpcRetry.js';
import { withDeadline } from '../../runtime/deadline.js';

/** ethers v6 AUTO-BATCHES concurrent JSON-RPC calls into a single request, and
 *  public nodes cap batch size. Measured 2026-09-02 against mainnet.base.org:
 *  12 parallel reads became one 12-call batch and ALL twelve failed with
 *      {"code":-32014,"message":"maximum 10 calls in 1 batch"}
 *  while the same six calls issued sequentially returned 5/6.
 *
 *  This is a DIFFERENT failure from the eth_call compute cap documented in
 *  rpcRetry.ts. That one affects a single expensive call (findBestPath) and is
 *  unaffected by batch settings; this one affects any burst of cheap reads.
 *  Both are invisible until you fan out.
 *
 *  So: build the provider ourselves with a conservative batch size, and bound
 *  concurrency on top. Well under the observed cap, because other providers cap
 *  lower and we have no way to discover the limit up front. */
const BATCH_MAX = 5;
const CONCURRENCY = 4;
/** One slow token must not hold the whole list hostage. Measured 2026-09-24 on
 *  mainnet.base.org (the SDK default): each call answers in ~230ms when healthy,
 *  but under rate limiting some calls stalled 10-20s and findTokens took 41s,
 *  past most clients' 60s budget once combined with anything else. A token
 *  that misses this is returned unresolved (address and role are still
 *  correct), which handleFindTokens already reports as a partial result. */
const PER_TOKEN_TIMEOUT_MS = 5_000;

function providerFor(config: EmpxMcpConfig, chainId: number) {
  const resolved = resolveRpcProvider(config);
  const url = typeof resolved === 'string' ? resolved : (getChainConfig(chainId) as any)?.rpcUrl;
  if (!url) return resolved as any;
  return new JsonRpcProvider(url, chainId, { staticNetwork: true, batchMaxCount: BATCH_MAX });
}

/** Runs `worker` over `items` with bounded concurrency, preserving order. */
async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (true) {
        const i = next++;
        if (i >= items.length) return;
        out[i] = await worker(items[i]);
      }
    }),
  );
  return out;
}

interface TokenEntry {
  address: string;
  symbol?: string;
  decimals?: number;
  /** Why this token is in the curated set — the hint an agent actually needs. */
  role: 'native' | 'wrapped-native' | 'canonical-stable' | 'stable' | 'trusted';
}

/** Resolving symbols costs one RPC round trip per token, so hold them for the
 *  life of the process. Chain token lists are static config; they do not drift
 *  within a session. */
const tokenCache = new Map<number, TokenEntry[]>();

function curatedAddresses(chainId: number): TokenEntry[] {
  const c = getChainConfig(chainId) as any;
  if (!c) throw new Error(`Unknown chainId ${chainId}. Call listChains to see supported chains.`);

  const seen = new Map<string, TokenEntry>();
  const add = (address: string | undefined, role: TokenEntry['role']) => {
    if (!address) return;
    const key = address.toLowerCase();
    if (!seen.has(key)) seen.set(key, { address, role });
  };

  add(c.NATIVE_ADDRESS, 'native');
  add(c.WRAPPED_NATIVE, 'wrapped-native');
  add(c.USD_STABLE, 'canonical-stable');
  for (const t of c.STABLE_TOKENS ?? []) add(t, 'stable');
  for (const t of c.TRUSTED_TOKENS ?? []) add(t, 'trusted');
  return [...seen.values()];
}

async function resolveTokens(config: EmpxMcpConfig, chainId: number): Promise<TokenEntry[]> {
  const cached = tokenCache.get(chainId);
  if (cached) return cached;

  const entries = curatedAddresses(chainId);
  const c = getChainConfig(chainId) as any;
  const router = createRouter(chainId, providerFor(config, chainId) as any);

  const resolved = await mapLimit(entries, CONCURRENCY, async (e) => {
    if (e.role === 'native') {
      return { ...e, symbol: c.nativeCurrency?.symbol, decimals: c.nativeCurrency?.decimals ?? 18 };
    }
    try {
      const [symbol, decimals] = await withDeadline(
        Promise.all([
          withRpcRetry(() => router.getTokenSymbol(e.address)),
          withRpcRetry(() => router.getTokenDecimals(e.address)),
        ]),
        PER_TOKEN_TIMEOUT_MS,
        'token metadata',
      );
      return { ...e, symbol, decimals };
    } catch {
      return e;
    }
  });

  if (resolved.every((t) => t.symbol)) tokenCache.set(chainId, resolved);
  return resolved;
}

export async function handleFindTokens(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const chainId = args.chainId;
  if (typeof chainId !== 'number') throw new Error("'chainId' is required (integer). Call listChains first if unsure.");

  const tokens = await resolveTokens(config, chainId);
  const query = typeof args.query === 'string' ? args.query.trim() : undefined;
  const c = getChainConfig(chainId) as any;

  const unresolved = tokens.filter((t) => !t.symbol).length;
  const partial =
    unresolved > 0
      ? `${unresolved} of ${tokens.length} tokens could not be resolved on-chain (RPC failure, not a missing token). Their addresses and roles are still correct. Retry for full symbols.`
      : undefined;

  if (!query) {
    return { chainId, chain: c.name, count: tokens.length, tokens, note: partial };
  }

  if (/^0x[0-9a-fA-F]{40}$/.test(query)) {
    const hit = tokens.find((t) => t.address.toLowerCase() === query.toLowerCase());
    if (hit) return { chainId, chain: c.name, query, matches: [hit] };
    const router = createRouter(chainId, resolveRpcProvider(config) as any);
    try {
      const [symbol, decimals] = await Promise.all([
        withRpcRetry(() => router.getTokenSymbol(query)),
        withRpcRetry(() => router.getTokenDecimals(query)),
      ]);
      return {
        chainId,
        chain: c.name,
        query,
        matches: [{ address: query, symbol, decimals, role: 'uncurated' }],
        note: 'This token is not in the curated list for this chain. It resolved on-chain, but routing may be thin or unavailable.',
      };
    } catch {
      return {
        chainId,
        chain: c.name,
        query,
        matches: [],
        note: `No ERC-20 metadata at ${query} on ${c.name}. The address is probably from a DIFFERENT chain — token addresses are not the same across chains.`,
      };
    }
  }

  const q = query.toLowerCase();
  const matches = tokens.filter((t) => t.symbol?.toLowerCase().includes(q));
  return {
    chainId,
    chain: c.name,
    query,
    matches,
    note:
      matches.length === 0
        ? `No curated token matching '${query}' on ${c.name}.` +
          (partial
            ? ` NOTE: ${partial}`
            : ' Call findTokens with no query to see the full curated list for this chain.')
        : partial,
  };
}

export async function handleListChains(_config: EmpxMcpConfig, args: Record<string, unknown>) {
  const all = getAllChains() as any[];
  const wanted = typeof args.chainId === 'number' ? all.filter((c) => c.chainId === args.chainId) : all;
  if (wanted.length === 0) {
    throw new Error(`Unknown chainId ${args.chainId}. Call listChains with no arguments to see all supported chains.`);
  }

  if (args.full === true) return wanted;

  return wanted.map((c) => ({
    chainId: c.chainId,
    name: c.name,
    nativeCurrency: c.nativeCurrency,
    router: c.ROUTER_ADDRESS,
    nativeAddress: c.NATIVE_ADDRESS,
    wrappedNative: c.WRAPPED_NATIVE,
    canonicalStable: c.USD_STABLE,
    canonicalStableDecimals: c.USD_STABLE_DECIMALS,
    curatedTokenCount: new Set(
      [...(c.STABLE_TOKENS ?? []), ...(c.TRUSTED_TOKENS ?? [])].map((t: string) => t.toLowerCase()),
    ).size,
  }));
}

/** Symbol/decimals for an arbitrary address list, for labelling a route.
 *
 *  Curated tokens come from the process-lifetime cache above -- most route hops
 *  ARE curated, since WETH and the stables are what routers hop through -- so
 *  the common case costs no RPC at all. Anything left over is read on-chain
 *  under the same bounded concurrency, because an unbounded burst is exactly
 *  what trips the `maximum 10 calls in 1 batch` cap documented above.
 *
 *  A token that will not resolve is simply absent from the map. Labels are a
 *  nicety; the addresses and amounts are the substance, and they are already
 *  correct without a symbol. */
export async function labelTokens(
  config: EmpxMcpConfig,
  chainId: number,
  addresses: string[],
): Promise<Map<string, { symbol?: string; decimals?: number }>> {
  const out = new Map<string, { symbol?: string; decimals?: number }>();
  try {
    for (const t of await resolveTokens(config, chainId)) {
      if (t.symbol) out.set(t.address.toLowerCase(), { symbol: t.symbol, decimals: t.decimals });
    }
  } catch {
    // A curated-list failure must not sink the breakdown that called us.
  }

  const missing = [...new Set(addresses.map((a) => a.toLowerCase()))].filter((a) => !out.has(a));
  if (missing.length === 0) return out;

  const router = createRouter(chainId, providerFor(config, chainId) as any);
  await mapLimit(missing, CONCURRENCY, async (address) => {
    try {
      const [symbol, decimals] = await Promise.all([
        withRpcRetry(() => router.getTokenSymbol(address)),
        withRpcRetry(() => router.getTokenDecimals(address)),
      ]);
      out.set(address, { symbol, decimals: Number(decimals) });
    } catch {
      // Leave unlabelled rather than dropping the hop.
    }
  });
  return out;
}
