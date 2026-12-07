import { JsonRpcProvider } from 'ethers';
import type { Provider } from 'ethers';
import { createRouter, getSupportedChainIds } from 'empx-swap-sdk';
import {
  getWalletPositionsAcrossChains,
  SQD_POSITION_CHAIN_IDS,
  type GetWalletPositionsAcrossChainsOptions,
  type GetWalletPositionsAcrossChainsResult,
} from 'empx-swap-sdk/positions/sqd';
import type { EmpxMcpConfig } from '../../config/config.js';
import { resolveRpcProvider } from '../../runtime/rpc.js';

export type DiscoverWalletPositions = (
  options: GetWalletPositionsAcrossChainsOptions,
) => Promise<GetWalletPositionsAcrossChainsResult>;

export function toJsonSafe(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

export async function handleGetPositions(
  config: EmpxMcpConfig,
  args: Record<string, unknown>,
  discover: DiscoverWalletPositions = getWalletPositionsAcrossChains,
) {
  const wallet = args.wallet;
  if (typeof wallet !== 'string') {
    throw new Error('getPositions requires a string wallet');
  }
  const chainIds = parseChainIds(args.chainIds);
  const chains = providersForChains(config, chainIds);
  const result = await discover({
    walletAddress: wallet,
    chains: chains as unknown as GetWalletPositionsAcrossChainsOptions['chains'],
  });
  return toJsonSafe(result);
}

function parseChainIds(chainIds: unknown): number[] {
  if (!Array.isArray(chainIds) || chainIds.length === 0) {
    throw new Error('getPositions requires a non-empty chainIds array');
  }
  if (chainIds.length > 5) {
    throw new Error('getPositions accepts at most 5 chainIds');
  }
  const allowed = SQD_POSITION_CHAIN_IDS as readonly number[];
  const parsed: number[] = [];
  for (const id of chainIds) {
    if (typeof id !== 'number' || !Number.isInteger(id)) {
      throw new Error('getPositions chainIds must be integers');
    }
    if (!allowed.includes(id)) {
      throw new Error(`getPositions does not support chain ${id}. Supported: ${allowed.join(', ')}`);
    }
    parsed.push(id);
  }
  return parsed;
}

function providersForChains(config: EmpxMcpConfig, chainIds: number[]): Array<{ chainId: number; provider: Provider }> {
  if (config.rpcMode === 'private' || config.rpcMode === 'x402') {
    if (chainIds.length !== 1) {
      throw new Error(`getPositions with EMPX_RPC_MODE=${config.rpcMode} uses a single RPC; pass exactly one chainId`);
    }
    const resolved = resolveRpcProvider(config);
    const provider = typeof resolved === 'string' ? new JsonRpcProvider(resolved) : resolved;
    if (!provider) {
      throw new Error(`getPositions requires an RPC provider in ${config.rpcMode} mode`);
    }
    return [{ chainId: chainIds[0], provider }];
  }

  const swapChainIds = new Set(getSupportedChainIds());
  return chainIds.map((chainId) => {
    if (!swapChainIds.has(chainId)) {
      throw new Error(
        `getPositions on chain ${chainId} has no SDK public RPC; set EMPX_RPC_MODE=private with EMPX_RPC_URL (or x402)`,
      );
    }
    return { chainId, provider: createRouter(chainId).provider as unknown as Provider };
  });
}
