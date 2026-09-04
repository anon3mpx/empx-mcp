// src/toolSchemas.ts
//
// Adapted from cross-chain's agent-facing tool surface for MCP. Keep this file
// aligned with the current Partner API contract rather than blindly copying
// older handoff schemas.
// registerSolver is deliberately excluded (spec Sec4: its schema doesn't
// match its real endpoint, which also requires admin auth no agent has).
//
// Shared `from`/`to` schemas are inlined under each MCP tool because each
// tool's inputSchema is sent as an independent JSON Schema document.
import { SQD_POSITION_CHAIN_IDS } from 'empx-swap-sdk/positions/sqd';
import type { EmpxToolSchema } from './toMcpTool.js';

const addressSchema = {
  type: 'string',
  pattern: '^0x[0-9a-fA-F]{40}$',
  description: 'EVM hex address (42 chars).',
} as const;

const chainIdSchema = {
  type: 'integer',
  description: 'EVM chain id.',
} as const;

const amountSchema = {
  type: 'string',
  pattern: '^[0-9]+$',
  description: 'Raw token amount as a decimal integer string (wei-style).',
} as const;

const slippageBpsSchema = {
  type: 'integer',
  minimum: 0,
  maximum: 2000,
  default: 50,
  description: 'Slippage tolerance in basis points.',
} as const;

const basketModeSchema = {
  type: 'string',
  enum: ['multi-to-one', 'one-to-many', 'many-to-many', 'wallet-liquidator'],
  description: 'Multi-leg basket mode.',
} as const;

const fromSchema = {
  type: 'object',
  properties: {
    chainId: chainIdSchema,
    token: { ...addressSchema, description: 'src token address or "NATIVE".' },
    amount: { ...amountSchema, description: 'Amount IN raw units (wei).' },
  },
  required: ['chainId', 'token', 'amount'],
} as const;

const toSchema = {
  type: 'object',
  properties: {
    chainId: chainIdSchema,
    token: { ...addressSchema, description: 'dst token address or "NATIVE" / "BTC" / "SOL" / "DOGE".' },
    nativeAddress: {
      type: 'string',
      description: 'Required when destination is a non-EVM native chain (BTC / SOL / DOGE).',
    },
  },
  required: ['chainId', 'token'],
} as const;

export const TOOL_SCHEMAS: Record<string, EmpxToolSchema> = {
  execute: {
    name: 'execute',
    description:
      'UNIFIED entry point. Auto-routes: if from.chainId === to.chainId, builds single-chain ' +
      'swap calldata via cross-chain Partner API; otherwise opens a cross-chain intent via the EMPX ' +
      'VPS. Returns either { tradeInfo, calldata, swapType } (single-chain) or { quote, ' +
      'integration } (cross-chain). DO NOT execute the returned calldata from the agent — ' +
      'return it to the signer.',
    inputSchema: {
      type: 'object',
      properties: {
        from: fromSchema,
        to: toSchema,
        wallet: { ...addressSchema, description: 'User EVM source-chain wallet.' },
        slippageBps: slippageBpsSchema,
        urgency: { type: 'string', enum: ['fast', 'normal', 'patient'], default: 'normal' },
        refundAddress: addressSchema,
        routing: { type: 'string', enum: ['hop', 'auto', 'split'], default: 'auto' },
        maxSplits: { type: 'integer', minimum: 2, maximum: 4, default: 3 },
        minSavingsBps: { type: 'integer', minimum: 0, maximum: 1000, default: 10 },
      },
      required: ['from', 'to', 'wallet'],
    },
  },

  quote: {
    name: 'quote',
    description:
      'Like execute() but does NOT build final calldata. Returns the best route + estimate ' +
      'so the agent can present options before committing. Quotes expire after 30 seconds.',
    inputSchema: {
      type: 'object',
      properties: {
        from: fromSchema,
        to: toSchema,
        wallet: addressSchema,
        slippageBps: slippageBpsSchema,
        urgency: { type: 'string', enum: ['fast', 'normal'], default: 'normal' },
      },
      required: ['from', 'to', 'wallet'],
    },
  },

  simulate: {
    name: 'simulate',
    description:
      'Dry-run preview of what execute() or quote() would do — asset changes, fees, ETA, and ' +
      "this agent's policy check result — WITHOUT building signable calldata. Note: this is a " +
      'quote-derived preview, not a full on-chain simulation — it does not catch reverts or ' +
      'pool-state drift.',
    inputSchema: {
      type: 'object',
      properties: {
        from: fromSchema,
        to: toSchema,
        wallet: addressSchema,
        agentId: { type: 'string', description: 'Optional per-call agent id. EMPX_AGENT_ID is used when omitted.' },
        slippageBps: slippageBpsSchema,
      },
      required: ['from', 'to', 'wallet'],
    },
  },

  status: {
    name: 'status',
    description:
      'Get the lifecycle status of a cross-chain intent. Only meaningful for cross-chain ' +
      'executions returned by execute() — single-chain swaps are atomic.',
    inputSchema: {
      type: 'object',
      properties: {
        intentId: {
          type: 'string',
          pattern: '^0x[0-9a-fA-F]{64}$',
          description: 'bytes32 intent id returned by execute() for cross-chain calls.',
        },
      },
      required: ['intentId'],
    },
  },

  basket: {
    name: 'basket',
    description:
      'Composite multi-leg quote: multiswap (Many→One), portfolio rebalance (One→Many), ' +
      'cross-chain rebalance (Many→Many), or wallet liquidator. Returns per-leg estimatedOut ' +
      '+ composite totals. Does NOT execute — partner signs leg calldata.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: basketModeSchema,
        inputs: {
          type: 'array',
          minItems: 1,
          maxItems: 5,
          items: {
            type: 'object',
            properties: {
              chainId: chainIdSchema,
              token: addressSchema,
              amount: { type: 'string', description: 'Raw wei OR decimal string with `decimals` hint.' },
              decimals: { type: 'integer', minimum: 0, maximum: 30 },
              wallet: addressSchema,
              slippageBps: slippageBpsSchema,
            },
            required: ['chainId', 'token', 'amount', 'wallet'],
          },
        },
        outputs: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: {
            type: 'object',
            properties: {
              chainId: chainIdSchema,
              token: addressSchema,
              allocationBps: { type: 'integer', minimum: 0, maximum: 10000 },
              fixedAmount: { type: 'string' },
              recipient: addressSchema,
              nativeAddress: { type: 'string', description: 'BTC/SOL/DOGE addr for THORChain leg.' },
            },
            required: ['chainId', 'token'],
          },
        },
        constraints: {
          type: 'object',
          properties: {
            slippageBps: slippageBpsSchema,
            deadlineSeconds: { type: 'integer', minimum: 60, maximum: 1800 },
          },
        },
      },
      required: ['mode', 'inputs', 'outputs'],
    },
  },

  multiswap: {
    name: 'multiswap',
    description: 'Convenience for Many → One. Same as basket() with mode=multi-to-one.',
    inputSchema: {
      type: 'object',
      properties: {
        inputs: { type: 'array', minItems: 1, maxItems: 5 },
        outputToken: addressSchema,
        outputChainId: chainIdSchema,
        recipient: addressSchema,
        slippageBps: slippageBpsSchema,
      },
      required: ['inputs', 'outputToken', 'outputChainId'],
    },
  },

  erc7683Resolve: {
    name: 'erc7683Resolve',
    description:
      'Resolve an ERC-7683 cross-chain order via EMPX (read-only; no Intent created). ' +
      'Returns the standard ResolvedCrossChainOrder shape plus EMPX-specific extras.',
    inputSchema: {
      type: 'object',
      properties: {
        orderDataJson: {
          type: 'object',
          description: 'Ergonomic EMPX shape; preferred for HTTP integrations.',
          properties: {
            srcChainId: chainIdSchema,
            dstChainId: chainIdSchema,
            tokenIn: addressSchema,
            tokenOut: { type: 'string', description: 'EVM address or NATIVE/BTC/SOL/DOGE.' },
            amountIn: amountSchema,
            minAmountOut: amountSchema,
            recipient: addressSchema,
            slippageBps: slippageBpsSchema,
            nativeDstAddress: { type: 'string' },
          },
          required: ['srcChainId', 'dstChainId', 'tokenIn', 'tokenOut', 'amountIn', 'minAmountOut', 'recipient'],
        },
      },
    },
  },

  erc7683Open: {
    name: 'erc7683Open',
    description:
      'Open an ERC-7683 cross-chain order via EMPX. Creates a tracked Intent on the ' +
      'cross-chain path, or returns single-chain calldata directly when src=dst. Same ' +
      'orderDataJson shape as erc7683Resolve.',
    inputSchema: { type: 'object', properties: { orderDataJson: { type: 'object' } } },
  },

  getPositions: {
    name: 'getPositions',
    description:
      'Read-only DeFi position discovery for a wallet via empx-swap-sdk/positions/sqd ' +
      '(SQD transfer history + on-chain adapters). Local SDK call using EMPX_RPC_MODE; ' +
      'not a Partner API route. Does not sign or broadcast. Supported chainIds: ' +
      `${SQD_POSITION_CHAIN_IDS.join(', ')}. Ethereum (1) requires ` +
      'EMPX_RPC_MODE=private or x402. private/x402 accept exactly one chainId.',
    inputSchema: {
      type: 'object',
      properties: {
        wallet: addressSchema,
        chainIds: { type: 'array', items: chainIdSchema, minItems: 1, maxItems: 5 },
      },
      required: ['wallet', 'chainIds'],
    },
  },

  scanWallet: {
    name: 'scanWallet',
    description:
      'Server-side wallet balance discovery across requested chains. Returns non-zero ' +
      'balances grouped by chain + token.',
    inputSchema: {
      type: 'object',
      properties: {
        wallet: addressSchema,
        chainIds: { type: 'array', items: chainIdSchema, minItems: 1, maxItems: 5 },
        tokensByChain: {
          type: 'object',
          description: 'Optional per-chain extra token addresses to scan in addition to the curated list.',
          additionalProperties: { type: 'array', items: addressSchema },
        },
      },
      required: ['wallet', 'chainIds'],
    },
  },

  executeBasket: {
    name: 'executeBasket',
    description:
      'Create a production execution plan for a basket previously quoted via basket() / ' +
      'multiswap(). Uses the persisted basketId route; does not accept a replacement basket.',
    inputSchema: {
      type: 'object',
      properties: {
        basketId: { type: 'string', description: 'Returned by /basket/quote — opaque echo.' },
        expectedQuoteVersion: { type: 'integer', minimum: 0 },
        idempotencyKey: { type: 'string', description: 'Forwarded as the Idempotency-Key header.' },
        acknowledgeSkippedLegIds: { type: 'array', items: { type: 'string' }, default: [] },
        mode: { type: 'string', enum: ['sequential', 'multicall'], default: 'sequential' },
      },
      required: ['basketId', 'expectedQuoteVersion', 'idempotencyKey'],
    },
  },

  basketCapabilities: {
    name: 'basketCapabilities',
    description: 'Read configured basket feature capabilities from the Partner API.',
    inputSchema: { type: 'object', properties: {} },
  },

  basketStatus: {
    name: 'basketStatus',
    description: 'Read a persisted basket status by basketId through the Partner API.',
    inputSchema: {
      type: 'object',
      properties: {
        basketId: { type: 'string' },
      },
      required: ['basketId'],
    },
  },

  basketLegSubmitted: {
    name: 'basketLegSubmitted',
    description: 'Acknowledge a submitted basket leg transaction.',
    inputSchema: {
      type: 'object',
      properties: {
        basketId: { type: 'string' },
        legId: { type: 'string' },
        transactionId: { type: 'string' },
        txHash: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
        chainId: chainIdSchema,
        sender: addressSchema,
        expectedPlanVersion: { type: 'integer', minimum: 0 },
        idempotencyKey: { type: 'string', description: 'Forwarded as the Idempotency-Key header.' },
      },
      required: ['basketId', 'legId', 'transactionId', 'txHash', 'chainId', 'sender', 'expectedPlanVersion', 'idempotencyKey'],
    },
  },

  basketLegRetry: {
    name: 'basketLegRetry',
    description: 'Request a retry for a retryable basket leg.',
    inputSchema: {
      type: 'object',
      properties: {
        basketId: { type: 'string' },
        legId: { type: 'string' },
        expectedPlanVersion: { type: 'integer', minimum: 0 },
        idempotencyKey: { type: 'string', description: 'Forwarded as the Idempotency-Key header.' },
      },
      required: ['basketId', 'legId', 'expectedPlanVersion', 'idempotencyKey'],
    },
  },

  createBurnerWallet: {
    name: 'createBurnerWallet',
    description:
      'Creates a new ephemeral burner wallet for this agent — its own on-chain identity, ' +
      'separate from any user wallet. Purely local, no network hop to EmpX. Save the returned ' +
      'mnemonic securely if the wallet needs to persist — it is never stored by empx-mcp.',
    inputSchema: {
      type: 'object',
      properties: {
        rpcUrl: { type: 'string', description: 'Optional RPC URL for the chain this wallet will operate on.' },
        mnemonic: { type: 'string', description: 'Optional — restore a wallet from an existing mnemonic instead of generating a new one.' },
      },
    },
  },
};
