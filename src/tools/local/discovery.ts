// src/tools/local/discovery.ts
//
// Token and chain discovery across EVM (empx-swap-sdk + Ethereum mainnet) and
// Solana mainnet (CAIP-2 / CAIP-19). Curated EVM symbols/decimals are resolved
// instantaneously from static metadata where known, falling back to bounded RPC
// lookups only for uncurated or newly added SDK tokens.
import { getChainConfig, getAllChains, createRouter } from 'empx-swap-sdk';
import { JsonRpcProvider } from 'ethers';
import type { EmpxMcpConfig } from '../../config/config.js';
import { EmpxToolError } from '../../runtime/errors.js';
import { isSolanaPubkey, nativeAsset, parseCaip2 } from '../../runtime/caip.js';
import { resolveRpcProvider } from '../../runtime/rpc.js';
import { withRpcRetry } from '../../runtime/rpcRetry.js';
import { withDeadline } from '../../runtime/deadline.js';
import {
  ETHEREUM_MAINNET_CHAIN,
  EXTRA_V2_CHAINS,
  SOLANA_MAINNET_CAIP2,
  SOLANA_MAINNET_CHAIN,
  staticEvmTokenMeta,
  type CuratedToken,
} from './curatedTokens.js';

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

function safeChainConfig(chainId: number): any {
  try {
    return getChainConfig(chainId);
  } catch {
    return undefined;
  }
}

function providerFor(config: EmpxMcpConfig, chainId: number) {
  const resolved = resolveRpcProvider(config);
  const url = typeof resolved === 'string' ? resolved : safeChainConfig(chainId)?.rpcUrl;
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

type TokenEntry = CuratedToken;

/** Resolving symbols costs one RPC round trip per token, so hold them for the
 *  life of the process. Chain token lists are static config; they do not drift
 *  within a session. */
const tokenCache = new Map<number, TokenEntry[]>();

function safeNativeCaip19(chainId: number): string | undefined {
  try {
    return nativeAsset(chainId);
  } catch {
    return undefined;
  }
}

function evmTokenCaip19(chainId: number, address: string, role: TokenEntry['role']): string | undefined {
  if (role === 'native') return safeNativeCaip19(chainId);
  return /^0x[0-9a-fA-F]{40}$/.test(address) ? `eip155:${chainId}/erc20:${address.toLowerCase()}` : undefined;
}

export function curatedEvmTokenAddresses(chainId: number): string[] {
  const c = safeChainConfig(chainId);
  if (!c && chainId === ETHEREUM_MAINNET_CHAIN.chainId) {
    return ETHEREUM_MAINNET_CHAIN.tokens.filter((t) => t.role !== 'native').map((t) => t.address);
  }
  if (!c)
    throw new EmpxToolError(
      'INVALID_ARGUMENTS',
      `Unknown EVM chainId ${chainId}. Call listChains to see supported chains.`,
    );
  const seen = new Map<string, string>();
  const add = (address: string | undefined) => {
    if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address)) return;
    if (c.NATIVE_ADDRESS && address.toLowerCase() === String(c.NATIVE_ADDRESS).toLowerCase()) return;
    const key = address.toLowerCase();
    if (!seen.has(key)) seen.set(key, address);
  };
  add(c.WRAPPED_NATIVE);
  add(c.USD_STABLE);
  for (const t of c.STABLE_TOKENS ?? []) add(t);
  for (const t of c.TRUSTED_TOKENS ?? []) add(t);
  return [...seen.values()];
}

function curatedAddresses(chainId: number): TokenEntry[] {
  const c = safeChainConfig(chainId);
  if (!c && chainId === ETHEREUM_MAINNET_CHAIN.chainId) {
    return [...ETHEREUM_MAINNET_CHAIN.tokens];
  }
  if (!c)
    throw new EmpxToolError(
      'INVALID_ARGUMENTS',
      `Unknown chainId ${chainId}. Call listChains to see supported chains.`,
    );

  const seen = new Map<string, TokenEntry>();
  const add = (address: string | undefined, role: TokenEntry['role']) => {
    if (!address) return;
    const key = address.toLowerCase();
    if (!seen.has(key)) {
      const caip19 = evmTokenCaip19(chainId, address, role);
      seen.set(key, { address, ...(caip19 ? { caip19 } : {}), role });
    }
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
  const c = safeChainConfig(chainId);

  // Fill native + static curated metadata without touching any RPC.
  const prefilled = entries.map((e): TokenEntry => {
    if (e.symbol && e.decimals !== undefined) return e;
    if (e.role === 'native' && c) {
      return { ...e, symbol: c.nativeCurrency?.symbol, decimals: c.nativeCurrency?.decimals ?? 18 };
    }
    const meta = staticEvmTokenMeta(chainId, e.address);
    return meta ? { ...e, symbol: meta.symbol, decimals: meta.decimals } : e;
  });

  if (prefilled.every((t) => t.symbol && t.decimals !== undefined) || !c) {
    tokenCache.set(chainId, prefilled);
    return prefilled;
  }

  const router = createRouter(chainId, providerFor(config, chainId) as any);
  const resolved = await mapLimit(prefilled, CONCURRENCY, async (e) => {
    if (e.symbol && e.decimals !== undefined) return e;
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

function parseChainSelector(args: Record<string, unknown>): { kind: 'evm'; chainId: number } | { kind: 'solana' } {
  const rawChain = typeof args.chain === 'string' ? args.chain.trim() : undefined;
  const rawChainId = args.chainId;
  if (rawChain) {
    const lower = rawChain.toLowerCase();
    if (lower === 'solana' || rawChain === SOLANA_MAINNET_CAIP2) {
      if (typeof rawChainId === 'number') {
        throw new EmpxToolError('INVALID_ARGUMENTS', 'Pass either chain (Solana) or numeric chainId (EVM), not both.');
      }
      return { kind: 'solana' };
    }
    const p = parseCaip2(rawChain);
    if (p.namespace === 'eip155') {
      const id = Number(p.reference);
      if (typeof rawChainId === 'number' && rawChainId !== id) {
        throw new EmpxToolError('INVALID_ARGUMENTS', `chain "${rawChain}" does not match chainId ${rawChainId}.`);
      }
      return { kind: 'evm', chainId: id };
    }
    throw new EmpxToolError(
      'INVALID_ARGUMENTS',
      `Unsupported chain "${rawChain}". Call listChains to see supported chains.`,
    );
  }
  if (typeof rawChainId === 'number') return { kind: 'evm', chainId: rawChainId };
  throw new EmpxToolError(
    'INVALID_ARGUMENTS',
    "Either 'chainId' (EVM integer) or 'chain' (CAIP-2, e.g. 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' or 'eip155:8453') is required.",
  );
}

export async function handleFindTokens(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const target = parseChainSelector(args);
  const query = typeof args.query === 'string' ? args.query.trim() : undefined;

  if (target.kind === 'solana') {
    const tokens = [...SOLANA_MAINNET_CHAIN.tokens];
    if (!query) {
      return {
        chainId: null,
        caip2: SOLANA_MAINNET_CAIP2,
        chain: SOLANA_MAINNET_CHAIN.name,
        count: tokens.length,
        tokens,
      };
    }
    const exact = tokens.find(
      (t) => t.address === query || t.caip19 === query || t.symbol?.toLowerCase() === query.toLowerCase(),
    );
    if (exact && (query === exact.address || query === exact.caip19)) {
      return { chainId: null, caip2: SOLANA_MAINNET_CAIP2, chain: SOLANA_MAINNET_CHAIN.name, query, matches: [exact] };
    }
    if (isSolanaPubkey(query)) {
      return {
        chainId: null,
        caip2: SOLANA_MAINNET_CAIP2,
        chain: SOLANA_MAINNET_CHAIN.name,
        query,
        matches: [{ address: query, caip19: `${SOLANA_MAINNET_CAIP2}/token:${query}`, role: 'uncurated' }],
        note: 'This Solana mint is not in the curated list. Use solanaBalance or quoteTransfer with its CAIP-19 id.',
      };
    }
    const q = query.toLowerCase();
    const matches = tokens.filter((t) => t.symbol?.toLowerCase().includes(q));
    return {
      chainId: null,
      caip2: SOLANA_MAINNET_CAIP2,
      chain: SOLANA_MAINNET_CHAIN.name,
      query,
      matches,
      ...(matches.length === 0
        ? {
            note: `No curated Solana token matching '${query}'. Call findTokens with chain="solana" and no query for the full list.`,
          }
        : {}),
    };
  }

  const { chainId } = target;
  const tokens = await resolveTokens(config, chainId);
  const c = safeChainConfig(chainId);
  const chainName: string = c?.name ?? ETHEREUM_MAINNET_CHAIN.name;
  const caip2 = `eip155:${chainId}`;

  const unresolved = tokens.filter((t) => !t.symbol).length;
  const partial =
    unresolved > 0
      ? `${unresolved} of ${tokens.length} tokens could not be resolved on-chain (RPC failure, not a missing token). Their addresses and roles are still correct. Retry for full symbols.`
      : undefined;

  if (!query) {
    return { chainId, caip2, chain: chainName, count: tokens.length, tokens, ...(partial ? { note: partial } : {}) };
  }

  if (/^0x[0-9a-fA-F]{40}$/.test(query)) {
    const hit = tokens.find((t) => t.address.toLowerCase() === query.toLowerCase());
    if (hit) return { chainId, caip2, chain: chainName, query, matches: [hit] };
    if (!c) {
      return {
        chainId,
        caip2,
        chain: chainName,
        query,
        matches: [{ address: query, caip19: `eip155:${chainId}/erc20:${query.toLowerCase()}`, role: 'uncurated' }],
        note: `This token is not in the curated list for ${chainName}.`,
      };
    }
    const router = createRouter(chainId, resolveRpcProvider(config) as any);
    try {
      const [symbol, decimals] = await Promise.all([
        withRpcRetry(() => router.getTokenSymbol(query)),
        withRpcRetry(() => router.getTokenDecimals(query)),
      ]);
      return {
        chainId,
        caip2,
        chain: chainName,
        query,
        matches: [
          {
            address: query,
            caip19: `eip155:${chainId}/erc20:${query.toLowerCase()}`,
            symbol,
            decimals,
            role: 'uncurated',
          },
        ],
        note: 'This token is not in the curated list for this chain. It resolved on-chain, but routing may be thin or unavailable.',
      };
    } catch {
      return {
        chainId,
        caip2,
        chain: chainName,
        query,
        matches: [],
        note: `No ERC-20 metadata at ${query} on ${chainName}. The address is probably from a DIFFERENT chain — token addresses are not the same across chains.`,
      };
    }
  }

  const q = query.toLowerCase();
  const matches = tokens.filter((t) => t.symbol?.toLowerCase().includes(q));
  return {
    chainId,
    caip2,
    chain: chainName,
    query,
    matches,
    ...(matches.length === 0
      ? {
          note:
            `No curated token matching '${query}' on ${chainName}.` +
            (partial
              ? ` NOTE: ${partial}`
              : ' Call findTokens with no query to see the full curated list for this chain.'),
        }
      : partial
        ? { note: partial }
        : {}),
  };
}

export async function handleListChains(_config: EmpxMcpConfig, args: Record<string, unknown>) {
  const sdkChains = getAllChains() as any[];
  const sdkIds = new Set(sdkChains.map((c) => c.chainId));

  if (args.full === true) {
    const wanted = typeof args.chainId === 'number' ? sdkChains.filter((c) => c.chainId === args.chainId) : sdkChains;
    if (wanted.length === 0) {
      throw new EmpxToolError(
        'INVALID_ARGUMENTS',
        `Unknown SDK chainId ${args.chainId}. Call listChains with no arguments to see all supported chains.`,
      );
    }
    return wanted;
  }

  const compactSdk = sdkChains.map((c) => ({
    chainId: c.chainId as number | null,
    caip2: `eip155:${c.chainId}`,
    name: c.name as string,
    nativeCurrency: c.nativeCurrency,
    router: c.ROUTER_ADDRESS as string | null,
    nativeAddress: c.NATIVE_ADDRESS as string,
    wrappedNative: c.WRAPPED_NATIVE as string,
    canonicalStable: c.USD_STABLE as string,
    canonicalStableDecimals: c.USD_STABLE_DECIMALS as number,
    curatedTokenCount: new Set(
      [...(c.STABLE_TOKENS ?? []), ...(c.TRUSTED_TOKENS ?? [])].map((t: string) => t.toLowerCase()),
    ).size,
  }));

  const compactExtras = EXTRA_V2_CHAINS.filter((e) => e.chainId === null || !sdkIds.has(e.chainId)).map((e) => ({
    chainId: e.chainId,
    caip2: e.caip2,
    name: e.name,
    nativeCurrency: e.nativeCurrency,
    router: e.router,
    nativeAddress: e.nativeAddress,
    wrappedNative: e.wrappedNative,
    canonicalStable: e.canonicalStable,
    canonicalStableDecimals: e.canonicalStableDecimals,
    curatedTokenCount: e.tokens.length,
  }));

  const all = [
    ...compactExtras.filter((e) => e.chainId === 1),
    ...compactSdk,
    ...compactExtras.filter((e) => e.chainId === null),
  ];

  const rawChain = typeof args.chain === 'string' ? args.chain.trim() : undefined;
  const rawChainId = typeof args.chainId === 'number' ? args.chainId : undefined;
  let wanted = all;
  if (rawChain) {
    const lower = rawChain.toLowerCase();
    wanted = all.filter(
      (c) =>
        c.caip2.toLowerCase() === lower ||
        (lower === 'solana' && c.caip2 === SOLANA_MAINNET_CAIP2) ||
        c.name.toLowerCase() === lower,
    );
  } else if (rawChainId !== undefined) {
    wanted = all.filter((c) => c.chainId === rawChainId);
  }
  if (wanted.length === 0) {
    throw new EmpxToolError(
      'INVALID_ARGUMENTS',
      `Unknown chain ${rawChain ?? rawChainId}. Call listChains with no arguments to see all supported chains.`,
    );
  }
  return wanted;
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
