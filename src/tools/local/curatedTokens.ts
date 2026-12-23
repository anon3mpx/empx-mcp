// src/tools/local/curatedTokens.ts
//
// Static metadata for curated EVM tokens (avoiding cold RPC round-trips on the
// major chains) plus curated V2 chains not in empx-swap-sdk (Ethereum mainnet
// and Solana mainnet). Any EVM token absent from STATIC_EVM_TOKEN_METADATA
// falls back cleanly to on-chain RPC resolution in discovery.ts.

export const SOLANA_MAINNET_CAIP2 = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';

export interface StaticTokenMeta {
  symbol: string;
  decimals: number;
}

export interface CuratedToken {
  address: string;
  caip19?: string;
  symbol?: string;
  decimals?: number;
  role: 'native' | 'wrapped-native' | 'canonical-stable' | 'stable' | 'trusted';
}

export interface ExtraChainInfo {
  chainId: number | null;
  caip2: string;
  name: string;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  router: string | null;
  nativeAddress: string;
  wrappedNative: string;
  canonicalStable: string;
  canonicalStableDecimals: number;
  tokens: readonly CuratedToken[];
}

/** Well-known curated ERC-20 symbols and decimals, keyed by `<chainId>:<lowercased address>`. */
export const STATIC_EVM_TOKEN_METADATA: Readonly<Record<string, StaticTokenMeta>> = {
  // Ethereum (1)
  '1:0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2': { symbol: 'WETH', decimals: 18 },
  '1:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': { symbol: 'USDC', decimals: 6 },
  '1:0xdac17f958d2ee523a2206206994597c13d831ec7': { symbol: 'USDT', decimals: 6 },
  '1:0x6b175474e89094c44da98b954eedeac495271d0f': { symbol: 'DAI', decimals: 18 },
  '1:0x2260fac5e5542a773aa44fbcfedf7c193bc2c599': { symbol: 'WBTC', decimals: 8 },

  // Optimism (10)
  '10:0x4200000000000000000000000000000000000006': { symbol: 'WETH', decimals: 18 },
  '10:0x0b2c639c533813f4aa9d7837caf62653d097ff85': { symbol: 'USDC', decimals: 6 },
  '10:0x94b008aa00579c1307b0ef2c499ad98a8ce58e58': { symbol: 'USDT', decimals: 6 },
  '10:0x7f5c764cbc14f9669b88837ca1490cca17c31607': { symbol: 'USDC.e', decimals: 6 },
  '10:0xda10009cbd5d07dd0cecc66161fc93d7c9000da1': { symbol: 'DAI', decimals: 18 },
  '10:0x4200000000000000000000000000000000000042': { symbol: 'OP', decimals: 18 },
  '10:0x68f180fcce6836688e9084f035309e29bf0a2095': { symbol: 'WBTC', decimals: 8 },
  '10:0x9560e827af36c94d2ac33a39bce1fe78631088db': { symbol: 'VELO', decimals: 18 },

  // BNB Smart Chain (56)
  '56:0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c': { symbol: 'WBNB', decimals: 18 },
  '56:0x55d398326f99059ff775485246999027b3197955': { symbol: 'USDT', decimals: 18 },
  '56:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': { symbol: 'USDC', decimals: 18 },
  '56:0xe9e7cea3dedca5984780bafc599bd69add087d56': { symbol: 'BUSD', decimals: 18 },
  '56:0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82': { symbol: 'CAKE', decimals: 18 },
  '56:0x2170ed0880ac9a755fd29b2688956bd959f933f8': { symbol: 'ETH', decimals: 18 },
  '56:0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c': { symbol: 'BTCB', decimals: 18 },

  // Polygon (137)
  '137:0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270': { symbol: 'WMATIC', decimals: 18 },
  '137:0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': { symbol: 'USDC', decimals: 6 },
  '137:0x2791bca1f2de4661ed88a30c99a7a9449aa84174': { symbol: 'USDC.e', decimals: 6 },
  '137:0xc2132d05d31c914a87c6611c10748aeb04b58e8f': { symbol: 'USDT', decimals: 6 },
  '137:0x8f3cf7ad23cd3cadbd9735aff958023239c6a063': { symbol: 'DAI', decimals: 18 },
  '137:0x1bfd67037b42cf73acf2047067bd4f2c47d9bfd6': { symbol: 'WBTC', decimals: 8 },
  '137:0x7ceb23fd6bc0add59e62ac25578270cff1b9f619': { symbol: 'WETH', decimals: 18 },

  // Monad (143)
  '143:0x3bd359c1119da7da1d913d1c4d2b7c461115433a': { symbol: 'WMON', decimals: 18 },
  '143:0x754704bc059f8c67012fed69bc8a327a5aafb603': { symbol: 'USDC', decimals: 6 },

  // Sonic (146)
  '146:0x039e2fb66102314ce7b64ce5ce3e5183bc94ad38': { symbol: 'wS', decimals: 18 },
  '146:0x29219dd400f2bf60e5a23d13be72b486d4038894': { symbol: 'USDC', decimals: 6 },
  '146:0x50c42deacd8fc9773493ed674b675be577f2634b': { symbol: 'WETH', decimals: 18 },

  // PulseChain (369)
  '369:0xa1077a294dde1b09bb078844df40758a5d0f9a27': { symbol: 'WPLS', decimals: 18 },
  '369:0x15d38573d2feeb82e7ad5187ab8c1d52810b1f07': { symbol: 'USDC', decimals: 6 },
  '369:0x0cb6f5a34ad42ec934882a05265a7d5f59b51a2f': { symbol: 'USDT', decimals: 6 },
  '369:0xefd766ccb38eaf1dfd701853bfce31359239f305': { symbol: 'DAI', decimals: 18 },

  // HyperEVM (999)
  '999:0x5555555555555555555555555555555555555555': { symbol: 'WHYPE', decimals: 18 },
  '999:0xb88339cb7199b77e23db6e890353e22632ba630f': { symbol: 'USDC', decimals: 6 },

  // Sei (1329)
  '1329:0xe30fedd158a2e3b13e9badaeabafc5516e95e8c7': { symbol: 'WSEI', decimals: 18 },
  '1329:0xe15fc38f6d8c56af07bbcbe3baf5708a2bf42392': { symbol: 'USDC', decimals: 6 },

  // Base (8453)
  '8453:0x4200000000000000000000000000000000000006': { symbol: 'WETH', decimals: 18 },
  '8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': { symbol: 'USDC', decimals: 6 },
  '8453:0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca': { symbol: 'USDbC', decimals: 6 },
  '8453:0xfde4c96c8593536e31f229ea8f37b2ada2699bb2': { symbol: 'USDT', decimals: 6 },
  '8453:0xeb466342c4d449bc9f53a865d5cb90586f405215': { symbol: 'axlUSDC', decimals: 6 },
  '8453:0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf': { symbol: 'cbBTC', decimals: 8 },

  // Arbitrum One (42161)
  '42161:0x82af49447d8a07e3bd95bd0d56f35241523fbab1': { symbol: 'WETH', decimals: 18 },
  '42161:0xaf88d065e77c8cc2239327c5edb3a432268e5831': { symbol: 'USDC', decimals: 6 },
  '42161:0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': { symbol: 'USDT', decimals: 6 },
  '42161:0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f': { symbol: 'WBTC', decimals: 8 },

  // Avalanche (43114)
  '43114:0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7': { symbol: 'WAVAX', decimals: 18 },
  '43114:0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': { symbol: 'USDC', decimals: 6 },
  '43114:0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7': { symbol: 'USDT', decimals: 6 },
  '43114:0x152b9d0fdc40c096757f570a51e494bd4b943e50': { symbol: 'BTC.b', decimals: 8 },
  '43114:0x49d5c2bdffac6ce2bfdb6640f4f80f226bc10bab': { symbol: 'WETH.e', decimals: 18 },

  // Berachain (80094)
  '80094:0x6969696969696969696969696969696969696969': { symbol: 'WBERA', decimals: 18 },
  '80094:0x549943e04f40284185054145c6e4e9568c1d3241': { symbol: 'USDC.e', decimals: 6 },
};

export const ETHEREUM_MAINNET_CHAIN: ExtraChainInfo = {
  chainId: 1,
  caip2: 'eip155:1',
  name: 'Ethereum',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  router: null,
  nativeAddress: '0x0000000000000000000000000000000000000000',
  wrappedNative: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
  canonicalStable: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  canonicalStableDecimals: 6,
  tokens: [
    {
      address: '0x0000000000000000000000000000000000000000',
      caip19: 'eip155:1/slip44:60',
      symbol: 'ETH',
      decimals: 18,
      role: 'native',
    },
    {
      address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
      caip19: 'eip155:1/erc20:0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
      symbol: 'WETH',
      decimals: 18,
      role: 'wrapped-native',
    },
    {
      address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      caip19: 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
      symbol: 'USDC',
      decimals: 6,
      role: 'canonical-stable',
    },
    {
      address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
      caip19: 'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7',
      symbol: 'USDT',
      decimals: 6,
      role: 'stable',
    },
    {
      address: '0x6B175474E89094C44Da98b954EedeAC495271d0F',
      caip19: 'eip155:1/erc20:0x6b175474e89094c44da98b954eedeac495271d0f',
      symbol: 'DAI',
      decimals: 18,
      role: 'stable',
    },
    {
      address: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599',
      caip19: 'eip155:1/erc20:0x2260fac5e5542a773aa44fbcfedf7c193bc2c599',
      symbol: 'WBTC',
      decimals: 8,
      role: 'trusted',
    },
  ],
};

export const SOLANA_MAINNET_CHAIN: ExtraChainInfo = {
  chainId: null,
  caip2: SOLANA_MAINNET_CAIP2,
  name: 'Solana',
  nativeCurrency: { name: 'Solana', symbol: 'SOL', decimals: 9 },
  router: null,
  nativeAddress: `${SOLANA_MAINNET_CAIP2}/slip44:501`,
  wrappedNative: 'So11111111111111111111111111111111111111112',
  canonicalStable: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  canonicalStableDecimals: 6,
  tokens: [
    {
      address: `${SOLANA_MAINNET_CAIP2}/slip44:501`,
      caip19: `${SOLANA_MAINNET_CAIP2}/slip44:501`,
      symbol: 'SOL',
      decimals: 9,
      role: 'native',
    },
    {
      address: 'So11111111111111111111111111111111111111112',
      caip19: `${SOLANA_MAINNET_CAIP2}/token:So11111111111111111111111111111111111111112`,
      symbol: 'wSOL',
      decimals: 9,
      role: 'wrapped-native',
    },
    {
      address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      caip19: `${SOLANA_MAINNET_CAIP2}/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`,
      symbol: 'USDC',
      decimals: 6,
      role: 'canonical-stable',
    },
    {
      address: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
      caip19: `${SOLANA_MAINNET_CAIP2}/token:Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB`,
      symbol: 'USDT',
      decimals: 6,
      role: 'stable',
    },
    {
      address: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      caip19: `${SOLANA_MAINNET_CAIP2}/token:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN`,
      symbol: 'JUP',
      decimals: 6,
      role: 'trusted',
    },
    {
      address: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      caip19: `${SOLANA_MAINNET_CAIP2}/token:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263`,
      symbol: 'BONK',
      decimals: 5,
      role: 'trusted',
    },
  ],
};

export const EXTRA_V2_CHAINS: readonly ExtraChainInfo[] = [ETHEREUM_MAINNET_CHAIN, SOLANA_MAINNET_CHAIN];

export function staticEvmTokenMeta(chainId: number, address: string): StaticTokenMeta | undefined {
  return STATIC_EVM_TOKEN_METADATA[`${chainId}:${address.toLowerCase()}`];
}
