import type { EmpxToolSchema } from '../../mcp/toMcpTool.js';
import { idempotencyKey } from './schemaParts.js';
const scanProps = {
  wallet: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' },
  tokensByChain: {
    type: 'object',
    minProperties: 1,
    maxProperties: 10,
    propertyNames: { pattern: '^[1-9][0-9]*$' },
    additionalProperties: { type: 'array', maxItems: 50, items: { type: 'string' } },
  },
  includeNative: { type: 'boolean' },
  minUsd: { type: 'number', minimum: 0 },
};
export const V2_WALLET_TOOLS: Record<string, EmpxToolSchema> = {
  scanBalances: {
    name: 'scanBalances',
    description:
      'V2. Scan EVM token balances across up to 10 chains (50 tokens per chain, 200 total). Pass either explicit `tokensByChain` or `chainIds` (which automatically scans each chain’s curated tokens and native coin). Per-chain RPC and unreadable-token errors remain visible.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...scanProps,
        chainIds: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: { type: 'integer', minimum: 1 },
          description:
            'Convenience alternative to tokensByChain: scans curated ERC-20 tokens (and native coin) on these EVM chains.',
        },
      },
      required: ['wallet'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        wallet: { type: 'string' },
        chains: { type: 'array', items: { type: 'object' } },
      },
    },
  },
  solanaBalance: {
    name: 'solanaBalance',
    description:
      "V2. One Solana wallet's balance of one asset, in base units: native SOL (slip44:501) in lamports, or an SPL " +
      'token summed over every token account the wallet holds for that mint. decimals is null when it holds none.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        wallet: { type: 'string', pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$', description: 'Base58 Solana address.' },
        asset: {
          type: 'string',
          pattern: '^solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/',
          description: 'CAIP-19 asset on Solana mainnet, e.g. solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501.',
        },
      },
      required: ['wallet', 'asset'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        asset: { type: 'string' },
        amount: { type: 'string' },
        decimals: { type: ['integer', 'null'] },
      },
    },
  },
  quoteLiquidation: {
    name: 'quoteLiquidation',
    description:
      'V2. Plan a liquidation basket from wallet balances. Legs are independent, not atomic; execute with beginBasket. below-gas-reserve means the native balance is within the per-chain reserve V2 keeps for gas. Use CAIP-19 for a multi-chain target; a plain address uses the single scanned chain. No transactions are sent.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...scanProps,
        target: { type: 'string' },
        recipient: { type: 'string' },
        include: { type: 'array', maxItems: 210, items: { type: 'string' } },
        exclude: { type: 'array', maxItems: 210, items: { type: 'string' } },
        slippageBps: { type: 'integer', minimum: 0, maximum: 10000 },
        idempotencyKey,
      },
      required: ['wallet', 'tokensByChain', 'target', 'idempotencyKey'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        scan: { type: 'object' },
        basket: { type: ['object', 'null'] },
        basketId: { type: ['string', 'null'] },
        skipped: { type: 'array', items: { type: 'object' } },
        next: { type: 'string' },
      },
    },
  },
};
