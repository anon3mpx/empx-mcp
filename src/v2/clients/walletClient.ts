import type { V2Http } from './http.js';
import type { BasketView } from './basketClient.js';
export interface ScanRequest {
  wallet: string;
  tokensByChain: Record<string, string[]>;
  includeNative?: boolean;
  minUsd?: number;
}
export interface ScanResult {
  wallet: string;
  chains: Array<{
    chainId: number;
    error?: 'rpc-unavailable';
    balances: Array<{
      asset: string;
      token: string;
      symbol?: string;
      decimals: number;
      amount: string;
      usd: number | null;
      dust: boolean;
      error?: 'unreadable';
    }>;
  }>;
}
export type LiquidationRequest = ScanRequest & {
  target: string;
  maxTier: 1 | 2 | 3;
  recipient?: string;
  include?: string[];
  exclude?: string[];
  slippageBps?: number;
};
export const LIQUIDATION_SKIP_REASONS = [
  'dust',
  'unpriced',
  'already-target',
  'basket-leg-limit',
  'excluded',
  'unreadable',
  'below-gas-reserve',
] as const;
export interface LiquidationResult {
  scan: ScanResult;
  basket: BasketView | null;
  skipped: Array<{ asset: string; reason: (typeof LIQUIDATION_SKIP_REASONS)[number] }>;
}
/** One Solana wallet's balance of one asset: lamports for SOL, or an SPL token summed over its token accounts. */
export interface SolanaBalance {
  asset: string;
  amount: string;
  /** null when the wallet holds none of the token. */
  decimals: number | null;
}
export interface V2WalletApi {
  scan(body: ScanRequest): Promise<ScanResult>;
  solanaBalance(body: { wallet: string; asset: string }): Promise<SolanaBalance>;
  liquidateQuote(body: LiquidationRequest, o: { idempotencyKey: string }): Promise<LiquidationResult>;
}
export function createWalletApi(http: V2Http): V2WalletApi {
  return {
    scan: (body) => http.request('POST', '/v2/wallet/scan', { body }),
    solanaBalance: (body) => http.request('POST', '/v2/wallet/solana-balance', { body }),
    liquidateQuote: (body, o) =>
      http.request('POST', '/v2/wallet/liquidate/quote', { body, idempotencyKey: o.idempotencyKey }),
  };
}
