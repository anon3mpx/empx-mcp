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
//
// Merge order: filtered SWAP_TOOLS, then current develop CROSS tools (so
// getPositions / execute / executeBasket / basket lifecycle / createBurnerWallet
// win on collision), then LOCAL_TOOLS.
import { TOOL_SCHEMAS as SWAP_TOOLS_ALL } from 'empx-swap-sdk';
import { SQD_POSITION_CHAIN_IDS } from 'empx-swap-sdk/positions/sqd';
import type { EmpxToolSchema } from './toMcpTool.js';
import { TOOL_ANNOTATIONS } from './toolAnnotations.js';
import { V2_TOOLS } from './v2/toolSchemas.js';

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
    token: {
      type: 'string',
      pattern: '^(0x[0-9a-fA-F]{40}|NATIVE)$',
      description: 'src token address, or the literal "NATIVE" for the chain native coin.',
    },
    amount: { ...amountSchema, description: 'Amount IN raw units (wei).' },
  },
  required: ['chainId', 'token', 'amount'],
} as const;

const toSchema = {
  type: 'object',
  properties: {
    chainId: chainIdSchema,
    token: {
      type: 'string',
      pattern: '^(0x[0-9a-fA-F]{40}|NATIVE|BTC|SOL|DOGE)$',
      description: 'dst token address, or one of the literals "NATIVE" / "BTC" / "SOL" / "DOGE".',
    },
    nativeAddress: {
      type: 'string',
      description: 'Required when destination is a non-EVM native chain (BTC / SOL / DOGE).',
    },
  },
  required: ['chainId', 'token'],
} as const;

const basketInputItemSchema = {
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
} as const;

// ── Output schemas for Partner API passthroughs ─────────────────────────────
// These tools return the Partner API body unchanged, and MCP clients VALIDATE
// structuredContent against outputSchema (the SDK Client does it in callTool).
// A schema stricter than the live backend therefore turns a successful call
// into a client-side error. So these list the fields agents act on, with types
// only where the backend always sends that type, and no `required` or `enum`:
// a new backend status or an omitted field must not break a working call.
// Field lists checked 2026-09-24 against cross-chain/partner.openapi.json (EMPX Partner
// API 1.1.0) and against live partners.crosschain.empx.io responses for quote,
// simulate, status and basketStatus. Live /quote already differs from the spec
// (estimatedPartnerEarnings, destinationGasDecision, rebateBalances are not in
// it), which is one more reason to keep `required` off.

const partnerEarningsSchema = {
  type: 'object',
  description: 'Partner fee share for this transaction.',
  properties: {
    rebatePerTx: { type: 'string' },
    feeShareBps: { type: 'number' },
    claimableNow: {},
  },
} as const;

const intentStatusDescription =
  'Intent lifecycle state: QUOTED, SUBMITTED, IN_TRANSIT, ATTESTED, DESTINATION_DELIVERED, ' +
  'SETTLED, FAILED, STUCK, CANCELLED, or RECOVERING. Treat unknown values as in-progress.';

const executeOutputSchema = {
  type: 'object',
  description:
    'Same-chain: { tradeInfo, calldata, swapType, routing }. ' +
    'Cross-chain: { intentId, quote, integration, partnerEarnings }.',
  properties: {
    tradeInfo: { type: 'object', description: 'Same-chain only. Route, amounts, fees and slippage.' },
    calldata: { description: 'Same-chain only. Transaction(s) for the signer to send. Never send from the agent.' },
    swapType: { type: 'string', description: 'Same-chain only.' },
    routing: { type: 'string', description: "Same-chain only. 'hop' or 'split'." },
    intentId: { type: 'string', description: 'Cross-chain only. bytes32 id for status / buildIntentActionMessage.' },
    quote: { type: 'object', description: 'Cross-chain only. The selected offer.' },
    integration: {
      type: 'object',
      description:
        "Cross-chain only. What the signer must send to fund the intent: { mode, integration } " +
        'or { mode, action, nativeFunding?, tx? }.',
    },
    nativeCallbackAuth: {
      type: 'object',
      description: 'Cross-chain, native-asset (Garden) routes only: { submissionToken, recoveryToken? }. Keep it; the funding step needs it.',
    },
    partnerEarnings: partnerEarningsSchema,
    executionPlan: {
      type: 'object',
      description:
        'Normalised plan: { kind, chainId, approvals[{token,spender,amount}], txs[{to,data,value}], expiresAt?, ' +
        'autonomousSupported, unsupportedReason? }. Grant each approval only if the allowance is short, then send txs in order.',
    },
    walletSendCalls: {
      type: 'object',
      description:
        'EIP-5792 wallet_sendCalls params (approvals then txs). Present when the route is plain EVM transactions. ' +
        'Wallets without batching send `calls` one at a time, in order.',
    },
  },
} as const;

const quoteOutputSchema = {
  type: 'object',
  properties: {
    offerSet: {
      type: 'object',
      description: 'All offers for this pair. Select one with execute (which picks bestOfferId).',
      properties: {
        offerSetId: { type: 'string' },
        bestOfferId: { type: 'string' },
        offers: { type: 'array', items: { type: 'object' } },
      },
    },
    quote: { type: 'object', description: 'The best offer, expanded. Absent when no single best quote exists.' },
    destinationGasDecision: { type: 'object', description: 'Whether destination gas was added, and how much.' },
    estimatedPartnerEarnings: { type: 'array', description: 'Estimated partner fee share for this quote.' },
    rebateBalances: { type: 'array' },
  },
} as const;

const simulateOutputSchema = {
  type: 'object',
  properties: {
    simulationKind: { type: 'string', description: "'quote-derived' — not an on-chain simulation." },
    ok: { type: 'boolean' },
    reason: { description: 'Why ok is false.' },
    assetChanges: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          chainId: { type: 'integer' },
          token: { type: 'string' },
          direction: { type: 'string', description: "'in' or 'out'." },
          amount: { type: 'string' },
          amountUSD: { type: 'number' },
        },
      },
    },
    feeUSD: {},
    etaSeconds: {},
    rail: {},
    policyCheck: {
      type: 'object',
      description: 'AgentPolicyGuard result for this agent. Read-only: no spend is reserved.',
      properties: { allowed: { type: 'boolean' }, reason: {}, amountUSD: {}, remainingDailyCapUSD: {} },
    },
  },
} as const;

const statusOutputSchema = {
  type: 'object',
  properties: {
    intentId: { type: 'string' },
    status: { type: 'string', description: intentStatusDescription },
    settled: { type: 'boolean', description: 'True once status is SETTLED. Stop polling.' },
    failed: { type: 'boolean', description: 'True when FAILED or CANCELLED. Check canRequestRefund.' },
    srcTxHash: { description: 'Null until the source tx is reported via submitIntentAction.' },
    dstTxHash: {},
    railTxId: {},
    rail: {},
    railVariant: {},
    etaSeconds: {},
    errorMessage: {},
    canCancel: { type: 'boolean' },
    canCancelInWallet: { type: 'boolean' },
    canRequestRefund: { type: 'boolean' },
    refund: { description: 'Refund case, when one exists.' },
    multiHop: { type: 'object', description: 'Multi-hop intents only: per-leg tx hashes, hub chain, failure and recovery state.' },
  },
} as const;

const basketStatusOutputSchema = {
  type: 'object',
  properties: {
    schemaVersion: { type: 'integer' },
    basketId: { type: 'string' },
    composite: {
      type: 'string',
      description:
        'Overall state: QUOTED, READY, IN_PROGRESS, PARTIAL_SETTLED, PARTIAL_FAILED, SETTLED, FAILED, ' +
        'STUCK, or EXPIRED. Treat unknown values as in-progress.',
    },
    counts: { type: 'object', description: 'Leg counts by state: total, quoted, ready, submitted, confirmed, settled, failed, stuck, skipped.' },
    generatedAt: { type: 'integer', description: 'Unix ms.' },
    legs: {
      type: 'array',
      description: 'Cross-chain legs only; single-chain legs are atomic and not tracked here.',
      items: { type: 'object' },
    },
  },
} as const;

/** getPositions returns a LOCAL SDK type (GetWalletPositionsAcrossChainsResult,
 *  empx-swap-sdk/dist/cjs/positions/getWalletPositions.d.ts:51), so unlike the
 *  passthroughs above its shape is known exactly and fields can be required. */
const getPositionsOutputSchema = {
  type: 'object',
  properties: {
    walletAddress: { type: 'string' },
    positions: {
      type: 'array',
      description: 'DetectedPosition[] across all chains that succeeded.',
      items: { type: 'object' },
    },
    results: { type: 'array', description: 'Per-chain results.', items: { type: 'object' } },
    failures: { type: 'array', description: 'Chains that failed, with the reason.', items: { type: 'object' } },
    complete: { type: 'boolean', description: 'False when any chain failed — positions is then partial.' },
  },
  required: ['walletAddress', 'positions', 'results', 'failures', 'complete'],
} as const;

const MCP_INCOMPATIBLE_SWAP_TOOLS = ['createRouters', 'getAllChainRouters', 'executeSwap'] as const;

const SWAP_TOOLS: Record<string, EmpxToolSchema> = Object.fromEntries(
  Object.entries(SWAP_TOOLS_ALL as Record<string, EmpxToolSchema>).filter(
    ([name]) => !(MCP_INCOMPATIBLE_SWAP_TOOLS as readonly string[]).includes(name),
  ),
);

const SKIP_PARTNER_POLICY =
  ' LOCAL SDK helper — does not call Partner API and skips partner quota / AgentPolicyGuard. ' +
  'Use execute for the policy-aware same-chain path.';

function withDescription(name: string, description: string): EmpxToolSchema {
  const base = (SWAP_TOOLS_ALL as Record<string, EmpxToolSchema>)[name];
  return { ...base, description };
}

const CROSS_TOOLS: Record<string, EmpxToolSchema> = {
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
        slippageBps: {
          ...slippageBpsSchema,
          description:
            'Same-chain only. Cross-chain execute rejects this field because Partner API /quote does not consume it.',
        },
        urgency: { type: 'string', enum: ['fast', 'normal', 'patient'], default: 'normal' },
        refundAddress: addressSchema,
        routing: { type: 'string', enum: ['hop', 'auto', 'split'], default: 'auto' },
        maxSplits: { type: 'integer', minimum: 2, maximum: 4, default: 3 },
        minSavingsBps: { type: 'integer', minimum: 0, maximum: 1000, default: 10 },
        idempotencyKey: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description:
            'Recommended. A retry with the same key and arguments within 10 minutes returns the ' +
            'first result instead of opening a second cross-chain intent. Use a new key per trade.',
        },
      },
      required: ['from', 'to', 'wallet'],
    },
    outputSchema: executeOutputSchema,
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
    outputSchema: quoteOutputSchema,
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
    outputSchema: simulateOutputSchema,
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
    outputSchema: statusOutputSchema,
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
          items: basketInputItemSchema,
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
        inputs: {
          type: 'array',
          minItems: 1,
          maxItems: 5,
          items: basketInputItemSchema,
        },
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
    outputSchema: getPositionsOutputSchema,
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
    outputSchema: basketStatusOutputSchema,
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
      'Creates a new burner wallet for this agent — its own on-chain identity, separate from ' +
      'any user wallet. Purely local, no network hop to EmpX. The private key and mnemonic are ' +
      'written to a key file readable only by the local user and are NEVER returned, so they ' +
      'stay out of the conversation. Returns the address and the key file path; fund the ' +
      'address, and point a signer at the file.',
    inputSchema: {
      type: 'object',
      properties: {
        rpcUrl: { type: 'string', description: 'Optional RPC URL for the chain this wallet will operate on.' },
      },
    },
    outputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string' },
        type: { type: 'string' },
        keyFile: { type: 'string', description: 'Absolute path of the key file (mode 0600).' },
      },
      required: ['address', 'keyFile'],
    },
  },
};

const intentActionSchema = {
  type: 'string',
  enum: ['submitted', 'cancel', 'refund'],
  description:
    "'submitted' = you broadcast the source tx (requires srcTxHash). " +
    "'cancel' = abandon an intent that has not settled. " +
    "'refund' = request return of funds on a failed intent.",
} as const;

const LOCAL_TOOLS: Record<string, EmpxToolSchema> = {
  getTokenPriceUSD: withDescription('getTokenPriceUSD',
    'Returns the USD value of ONE unit of a token, by routing exactly 1 token to the chain ' +
    'canonical stable. ' +
    'READ THIS BEFORE USING THE NUMBER: on a decentralised exchange there is no single "price" ' +
    'for a token. What you receive depends on the SIZE of your trade and the depth of the ' +
    'liquidity pools it routes through. A small trade and a large trade in the same pair, at the ' +
    'same instant, get genuinely different rates — and a very small trade can route through thin ' +
    'pools and return a wildly unrepresentative number. Measured on Optimism: 1 USDC returned ' +
    '528 USDT over 4 hops, while 100 USDC returned 0.9775 each over 2 hops. Both are true ' +
    'answers to different questions. ' +
    'So this number is ONLY valid for a one-unit trade. NEVER multiply it to value a balance or ' +
    'size a trade — use getQuoteUSD (which quotes your real amount) or getTradeInfo.'),

  getQuoteUSD: withDescription('getQuoteUSD',
    'Values a specific token amount in USD by ROUTING THAT ACTUAL AMOUNT to the chain canonical ' +
    'stable and reporting what really comes back. This is the tool to use for balances, ' +
    'position values and trade sizing, because on an AMM the rate is a function of size and pool ' +
    'depth — not a property of the token. ' +
    'The returned `pricePerToken` is the EFFECTIVE rate at the size you asked for; it will differ ' +
    'at other sizes, and that difference is real, not noise. `hops` shows how many pools the ' +
    'route crossed — a high hop count on a small amount is a sign the route is thin and the rate ' +
    'is unrepresentative of larger trades.'),

  prepareSwap: withDescription(
    'prepareSwap',
    ((SWAP_TOOLS_ALL as Record<string, EmpxToolSchema>).prepareSwap?.description ?? 'Prepare swap calldata.') +
      SKIP_PARTNER_POLICY,
  ),
  // Same handler as prepareSwap. Kept so existing callers keep working;
  // scheduled for removal in a future breaking release.
  swap: withDescription(
    'swap',
    'DEPRECATED: identical to prepareSwap and will be removed. Call prepareSwap instead. ' +
      ((SWAP_TOOLS_ALL as Record<string, EmpxToolSchema>).swap?.description ?? 'Legacy alias for prepareSwap.') +
      SKIP_PARTNER_POLICY,
  ),
  checkAllowance: withDescription(
    'checkAllowance',
    ((SWAP_TOOLS_ALL as Record<string, EmpxToolSchema>).checkAllowance?.description ?? 'Check ERC-20 allowance.') +
      SKIP_PARTNER_POLICY,
  ),
  getApprovalCalldata: withDescription(
    'getApprovalCalldata',
    ((SWAP_TOOLS_ALL as Record<string, EmpxToolSchema>).getApprovalCalldata?.description ?? 'Build approval calldata.') +
      SKIP_PARTNER_POLICY,
  ),
  getApprovalCalldataForAmount: withDescription(
    'getApprovalCalldataForAmount',
    ((SWAP_TOOLS_ALL as Record<string, EmpxToolSchema>).getApprovalCalldataForAmount?.description ?? 'Build approval calldata for an amount.') +
      SKIP_PARTNER_POLICY,
  ),

  getPriceImpact: {
    name: 'getPriceImpact',
    description:
      'CALL THIS BEFORE COMMITTING SIZE. Answers "is my trade too big for this pair?" by ' +
      'quoting your real amount AND a real reference-size trade, then reporting the gap between ' +
      'them in basis points — plus a hop-by-hop breakdown of the route, with the pool crossed ' +
      'and the realised rate at each leg. ' +
      'The reference is a REAL QUOTE at a ~100-dollar-equivalent notional, not a 1-unit probe. ' +
      'That matters: a 1-unit probe routes through whatever thin pool looks best at that size, ' +
      'and would report a catastrophic impact on a perfectly healthy trade. ' +
      'A NEGATIVE priceImpactBps is a real and useful result — it means your larger size gets a ' +
      'BETTER rate than the reference, because the bigger amount unlocks a deeper route. ' +
      'priceImpactBps is null, never a guess, whenever the reference could not be priced. ' +
      'Read `warnings` before acting on the number. Local SDK helper — skips Partner quota/policy.',
    inputSchema: {
      type: 'object',
      properties: {
        chainId: { type: 'number', description: 'Chain to quote on. See listChains.' },
        tokenIn: { type: 'string', description: 'Address of the token being sold. Use findTokens if you only know the symbol.' },
        tokenOut: { type: 'string', description: 'Address of the token being bought.' },
        amountIn: { type: 'string', description: 'RAW amount of tokenIn (smallest unit, e.g. 6 decimals for USDC). This is the size actually quoted.' },
        maxSteps: { type: 'number', description: 'Max hops the router may use. Higher values can fail on RPCs with an eth_call compute cap.' },
        slippageBps: { type: 'number', description: 'Slippage tolerance in basis points, applied once to the final output.' },
        referenceUsd: { type: 'number', description: 'Notional size of the reference quote in USD. Default 100. Lower it when your own trade is smaller than that.' },
      },
      required: ['chainId', 'tokenIn', 'tokenOut', 'amountIn'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        priceImpactBps: { type: ['number', 'null'], description: 'Basis points worse than the reference rate. Negative means BETTER than reference. Null means it could not be computed — never a guess.' },
        priceImpactPercent: { type: ['number', 'null'], description: 'Same figure as a percentage.' },
        actual: { type: 'object', description: 'The quote at your real size: amountIn, amountOut, effectiveRate, hops.' },
        reference: { type: ['object', 'null'], description: 'The reference-size quote this was compared against, including the notional used.' },
        route: { type: 'array', description: 'Per-hop breakdown: tokenIn/tokenOut, symbols, amountIn/amountOut, the adapter (pool) crossed, and the realised rate for that leg.' },
        slippage: { type: 'object', description: 'Trade-level slippage and fees. Slippage is applied once to the final output, so there is no per-hop slippage figure.' },
        quotedAtBlock: { type: ['number', 'null'], description: 'Block both quotes were read at, or null if the chain advanced between them (see blockRange).' },
        blockRange: { type: ['object', 'null'], description: 'Present only when the two quotes spanned more than one block.' },
        warnings: { type: 'array', items: { type: 'string' } },
      },
      required: ['priceImpactBps', 'actual', 'route', 'warnings'],
    },
  },

  findTokens: {
    name: 'findTokens',
    description:
      'START HERE when you know a token by SYMBOL but not by address. Resolves symbols to ' +
      'addresses on a given chain and returns decimals, which every amount field needs. ' +
      "Call with no `query` to list the whole curated set for a chain. Each token carries a " +
      "`role`: 'canonical-stable' is the chain's reference USD token, 'wrapped-native' is its " +
      "WETH-equivalent, 'native' is the chain's own coin. " +
      'IMPORTANT: token addresses are DIFFERENT on every chain — an address that works on one ' +
      'chain will not resolve on another. Always look up per chain. Local SDK helper — skips Partner quota/policy.',
    inputSchema: {
      type: 'object',
      properties: {
        chainId: chainIdSchema,
        query: {
          type: 'string',
          description:
            "Symbol substring (e.g. 'USD' matches USDC and USDT) or a full 0x address. " +
            'Omit to list every curated token on the chain.',
        },
      },
      required: ['chainId'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        chainId: { type: 'integer' },
        chain: { type: 'string' },
        tokens: { type: 'array', description: 'Full curated list (returned when no query given).' },
        matches: { type: 'array', description: 'Tokens matching the query.' },
        note: { type: 'string', description: 'Present when the result needs explaining.' },
      },
    },
  },

  listChains: {
    name: 'listChains',
    description:
      'Supported chains in a COMPACT form — id, name, native currency, router, and the ' +
      "chain's canonical stable and wrapped-native addresses. Prefer this over " +
      'getSupportedChains: that tool returns the full router ABI for every chain (~218KB across ' +
      '14 chains) and will consume a large part of your context. Pass `chainId` for one chain, ' +
      'or `full: true` only if you genuinely need ABIs. Local SDK helper — skips Partner quota/policy.',
    inputSchema: {
      type: 'object',
      properties: {
        chainId: { ...chainIdSchema, description: 'Optional — return just this chain.' },
        full: {
          type: 'boolean',
          default: false,
          description: 'Return the raw config including router ABI. Large. Rarely needed.',
        },
      },
    },
  },

  buildIntentActionMessage: {
    name: 'buildIntentActionMessage',
    description:
      'STEP 1 of closing out a cross-chain intent. Returns the exact message to sign, plus the ' +
      'timestamp and nonce that are bound into it. Purely local — no network call, nothing is ' +
      'signed here. Sign the returned `message` with the wallet at userAddress (personal_sign / ' +
      'signMessage), then pass the signature to submitIntentAction ALONG WITH the timestamp and ' +
      'nonce returned here — regenerating either would change the message and the signature ' +
      'would recover to the wrong address. The signature is valid for 60 seconds.',
    inputSchema: {
      type: 'object',
      properties: {
        action: intentActionSchema,
        intentId: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$', description: 'Intent id returned by execute().' },
        userAddress: { ...addressSchema, description: 'The wallet that owns the intent and will sign.' },
        srcTxHash: { type: 'string', description: "Source-chain tx hash. REQUIRED when action is 'submitted'." },
        reason: { type: 'string', description: "Optional free-text reason for 'cancel' / 'refund'." },
        replacementTxHash: { type: 'string', description: "Optional, 'cancel' only — the tx that replaced the original." },
      },
      required: ['action', 'intentId', 'userAddress'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Sign this exact string. Do not reformat it.' },
        timestamp: { type: 'integer' },
        nonce: { type: 'string' },
        expiresAt: { type: 'integer', description: 'Unix ms after which the signature is rejected.' },
        signatureWindowMs: { type: 'integer' },
        nextStep: { type: 'string' },
      },
      required: ['message', 'timestamp', 'nonce', 'expiresAt'],
    },
  },

  submitIntentAction: {
    name: 'submitIntentAction',
    description:
      'STEP 2 of closing out a cross-chain intent. Submits a signed lifecycle action to EmpX. ' +
      "Use action 'submitted' immediately after broadcasting the source transaction — until you " +
      'do, EmpX does not know the intent was funded and cannot drive it to settlement. Pass the ' +
      'timestamp and nonce EXACTLY as returned by buildIntentActionMessage. Signatures expire ' +
      'after 60 seconds and each nonce is single-use. Runs against the public EmpX StatusAPI ' +
      '(`POST /intent/:id/:action`) — no partner API key involved; the signature is the authentication.',
    inputSchema: {
      type: 'object',
      properties: {
        action: intentActionSchema,
        intentId: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
        userAddress: addressSchema,
        signature: { type: 'string', description: 'personal_sign output over the message from step 1.' },
        timestamp: { type: 'integer', description: 'Exactly as returned by buildIntentActionMessage.' },
        nonce: { type: 'string', description: 'Exactly as returned by buildIntentActionMessage.' },
        srcTxHash: { type: 'string', description: "Required when action is 'submitted'." },
        reason: { type: 'string' },
        replacementTxHash: { type: 'string' },
      },
      required: ['action', 'intentId', 'userAddress', 'signature', 'timestamp'],
    },
  },

  prepareWalletSwap: {
    name: 'prepareWalletSwap',
    description:
      'Local SDK helper that returns a complete, ordered same-chain execution plan instead of bare ' +
      'calldata: it checks the current allowance and includes the approval step when one is ' +
      'needed, so the caller never submits a swap that reverts for lack of approval. ' +
      "`strategy` says which shape came back: 'swap-only' (no approval needed), 'permit' " +
      "(EIP-2612 signature instead of an approval tx), 'batch' (a single EIP-5792 " +
      "wallet_sendCalls), or 'approval-then-swap' (two sequential transactions). " +
      'Send `walletCalls` when present, otherwise send `approval` (if present) and then `swap`. ' +
      'DO NOT execute anything from the agent — return the plan to the signer. ' +
      'Skips Partner API quota and AgentPolicyGuard. For the policy-aware same-chain path use execute. ' +
      'NOTE: `batch` and `permit` require a live EIP-1193 wallet connection to detect, which a ' +
      'headless agent does not have; without one the plan degrades to `approval-then-swap`, ' +
      'which is still complete and correct — it is just two transactions instead of one.',
    inputSchema: {
      type: 'object',
      properties: {
        chainId: chainIdSchema,
        account: { ...addressSchema, description: 'The wallet that will sign and hold the input token.' },
        amountIn: { ...amountSchema, description: 'Amount IN raw units (wei).' },
        tokenIn: { ...addressSchema, description: 'Input token address, or the chain NATIVE address.' },
        tokenOut: { ...addressSchema, description: 'Output token address, or the chain NATIVE address.' },
        recipient: { ...addressSchema, description: 'Who receives the output tokens.' },
        maxSteps: { type: 'integer', minimum: 1, maximum: 4, description: 'Max hops in the route. 3 is the recommended default.' },
        slippageBps: slippageBpsSchema,
        approvalMode: {
          type: 'string',
          enum: ['exact', 'unlimited'],
          description:
            "'exact' approves only this swap's amount — the right default for agents and " +
            "automated wallets. 'unlimited' approves MaxUint256, saving gas on repeat swaps at " +
            'the cost of a standing allowance.',
        },
      },
      required: ['chainId', 'account', 'amountIn', 'tokenIn', 'tokenOut', 'recipient'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        strategy: { type: 'string', enum: ['swap-only', 'permit', 'batch', 'approval-then-swap'] },
        swap: { type: 'object', description: 'The swap transaction: { to, data, value }.' },
        approval: { type: 'object', description: 'Approval transaction to send FIRST, when required. Absent if allowance already suffices.' },
        walletCalls: { type: 'array', description: 'EIP-5792 wallet_sendCalls batch, when the wallet supports it. Send this INSTEAD of approval+swap.' },
        permit: { type: 'object', description: 'EIP-2612 permit signature, when the token and wallet support it.' },
        tradeInfo: { type: 'object', description: 'Route, amounts, fees and slippage for the swap leg.' },
        swapType: { type: 'string' },
        warnings: { type: 'array', items: { type: 'string' } },
      },
      required: ['strategy', 'swap', 'tradeInfo', 'warnings'],
    },
  },

  executeAndSend: {
    name: 'executeAndSend',
    description:
      'AUTONOMOUS MODE ONLY. Runs execute for the agent wallet, then signs and broadcasts it: approvals (exact ' +
      'amount, only if needed, reset to 0 first when a partial allowance is left over), an eth_call simulation, the swap or funding transaction, and for cross-chain the ' +
      "signed 'submitted' acknowledgement. Output always goes to the agent wallet. Refused before sending if " +
      'the operator guardrails fail (per-trade and 24h USD caps, chain/token allowlists, max slippage, pause file). ' +
      'Those are operator-local limits on this process; not enforced by EMPX; a stolen agent key can spend regardless. ' +
      "Result status: 'completed' (same-chain confirmed), 'settling' (cross-chain funded and acknowledged, poll " +
      "status), 'funded-unacknowledged' (call confirmSubmitted), 'pending' (broadcast, not yet confirmed), " +
      "'failed', or 'unknown'. Never retry a trade that returned a result with a new key before checking its " +
      'transactions: a result means something may already be on-chain.',
    inputSchema: {
      type: 'object',
      properties: {
        from: fromSchema,
        to: {
          type: 'object',
          properties: {
            chainId: chainIdSchema,
            token: {
              type: 'string',
              pattern: '^(0x[0-9a-fA-F]{40}|NATIVE)$',
              description: 'dst token address, or "NATIVE". Non-EVM destinations are not supported here.',
            },
          },
          required: ['chainId', 'token'],
          additionalProperties: false,
        },
        idempotencyKey: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description:
            'Required. A retry with the same key and arguments within 24h returns the first result instead of ' +
            'trading again, including after a server restart. Use a new key per trade.',
        },
        slippageBps: {
          ...slippageBpsSchema,
          description: 'Same-chain only. Capped by EMPX_SIGNER_MAX_SLIPPAGE_BPS. Defaults to 50 or the cap, whichever is lower.',
        },
        urgency: { type: 'string', enum: ['fast', 'normal', 'patient'], default: 'normal' },
        routing: { type: 'string', enum: ['hop', 'auto', 'split'], default: 'auto' },
        maxSplits: { type: 'integer', minimum: 2, maximum: 4, default: 3 },
        minSavingsBps: { type: 'integer', minimum: 0, maximum: 1000, default: 10 },
      },
      required: ['from', 'to', 'idempotencyKey'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        mode: { type: 'string' },
        wallet: { type: 'string' },
        usd: { type: 'number', description: 'Value counted against the spend caps.' },
        transactions: {
          type: 'array',
          description: 'Every transaction broadcast, in order: { step, chainId, hash, status, blockNumber? }.',
          items: { type: 'object' },
        },
        intentId: { type: 'string' },
        acknowledged: { type: 'boolean' },
        nextStep: { type: 'string' },
      },
    },
  },

  confirmSubmitted: {
    name: 'confirmSubmitted',
    description:
      "AUTONOMOUS MODE ONLY. Signs and sends the 'submitted' acknowledgement for an intent the agent wallet " +
      'funded. Use it when executeAndSend returned funded-unacknowledged or pending (after the funding tx confirms).',
    inputSchema: {
      type: 'object',
      properties: {
        intentId: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
        srcTxHash: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$', description: 'The funding transaction hash.' },
      },
      required: ['intentId', 'srcTxHash'],
    },
  },

  agentWalletStatus: {
    name: 'agentWalletStatus',
    description:
      'AUTONOMOUS MODE ONLY. The agent wallet address, whether trading is paused, USD spent in the last 24h, ' +
      'what remains under the daily cap, and the guardrails in force. These are operator-local limits on this process; ' +
      'not enforced by EMPX; a stolen agent key can spend regardless. Pass chainId to include the native balance.',
    inputSchema: {
      type: 'object',
      properties: { chainId: chainIdSchema },
    },
    outputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string' },
        keySource: { type: 'string' },
        paused: { type: 'boolean' },
        spentLast24hUsd: { type: 'number' },
        remainingDailyUsd: { type: 'number' },
        guardrails: { type: 'object' },
        nativeBalance: { type: 'string' },
      },
      required: ['address', 'paused', 'spentLast24hUsd', 'remainingDailyUsd'],
    },
  },
};

const MERGED_TOOLS: Record<string, EmpxToolSchema> = {
  ...SWAP_TOOLS,
  ...CROSS_TOOLS,
  ...LOCAL_TOOLS,
  // v2 mode only: toolsets.ts hides these unless EMPX_API_MODE=v2.
  ...V2_TOOLS,
};

export const TOOL_SCHEMAS: Record<string, EmpxToolSchema> = Object.fromEntries(
  Object.entries(MERGED_TOOLS).map(([name, schema]) => [
    name,
    TOOL_ANNOTATIONS[name] ? { ...schema, annotations: TOOL_ANNOTATIONS[name] } : schema,
  ]),
);

export { SWAP_TOOLS, CROSS_TOOLS, LOCAL_TOOLS, V2_TOOLS };
