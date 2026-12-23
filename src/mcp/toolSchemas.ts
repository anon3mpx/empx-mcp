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
// getPositions / execute / createBurnerWallet win on collision), then
// LOCAL_TOOLS, then the V2 tools.
import { TOOL_SCHEMAS as SWAP_TOOLS_ALL } from 'empx-swap-sdk';
import { SQD_POSITION_CHAIN_IDS } from 'empx-swap-sdk/positions/sqd';
import type { EmpxToolSchema } from './toMcpTool.js';
import { TOOL_ANNOTATIONS } from './toolAnnotations.js';
import { V2_TOOLS } from '../v2/schemas/toolSchemas.js';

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

/** getPositions returns a LOCAL SDK type (GetWalletPositionsAcrossChainsResult,
 *  empx-swap-sdk/dist/cjs/positions/getWalletPositions.d.ts:51), so its shape
 *  is known exactly and fields can be required. */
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
/** SDK tools left out as duplicates: `swap` is a deprecated alias of prepareSwap, and getSupportedChains is a
 *  much larger form of listChains. */
const DUPLICATE_SWAP_TOOLS = ['swap', 'getSupportedChains'] as const;

const SWAP_TOOLS: Record<string, EmpxToolSchema> = Object.fromEntries(
  Object.entries(SWAP_TOOLS_ALL as Record<string, EmpxToolSchema>).filter(
    ([name]) =>
      !(MCP_INCOMPATIBLE_SWAP_TOOLS as readonly string[]).includes(name) &&
      !(DUPLICATE_SWAP_TOOLS as readonly string[]).includes(name),
  ),
);

const SKIP_PARTNER_POLICY =
  ' LOCAL SDK helper — does not call the V2 API, so its output is not a V2-verified plan. ' +
  'Use quoteTransfer for a verified V2 same-chain plan.';

function withDescription(name: string, description: string): EmpxToolSchema {
  const base = (SWAP_TOOLS_ALL as Record<string, EmpxToolSchema>)[name];
  return { ...base, description };
}

const CROSS_TOOLS: Record<string, EmpxToolSchema> = {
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

const LOCAL_TOOLS: Record<string, EmpxToolSchema> = {
  getTokenPriceUSD: withDescription(
    'getTokenPriceUSD',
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
      'size a trade — use getQuoteUSD (which quotes your real amount) or getTradeInfo.',
  ),

  getQuoteUSD: withDescription(
    'getQuoteUSD',
    'Values a specific token amount in USD by ROUTING THAT ACTUAL AMOUNT to the chain canonical ' +
      'stable and reporting what really comes back. This is the tool to use for balances, ' +
      'position values and trade sizing, because on an AMM the rate is a function of size and pool ' +
      'depth — not a property of the token. ' +
      'The returned `pricePerToken` is the EFFECTIVE rate at the size you asked for; it will differ ' +
      'at other sizes, and that difference is real, not noise. `hops` shows how many pools the ' +
      'route crossed — a high hop count on a small amount is a sign the route is thin and the rate ' +
      'is unrepresentative of larger trades.',
  ),

  prepareSwap: withDescription(
    'prepareSwap',
    ((SWAP_TOOLS_ALL as Record<string, EmpxToolSchema>).prepareSwap?.description ?? 'Prepare swap calldata.') +
      SKIP_PARTNER_POLICY,
  ),
  checkAllowance: withDescription(
    'checkAllowance',
    ((SWAP_TOOLS_ALL as Record<string, EmpxToolSchema>).checkAllowance?.description ?? 'Check ERC-20 allowance.') +
      ' Local RPC read via EMPX_RPC_MODE; call before sending approve steps from an executionPlan.',
  ),
  getApprovalCalldata: withDescription(
    'getApprovalCalldata',
    ((SWAP_TOOLS_ALL as Record<string, EmpxToolSchema>).getApprovalCalldata?.description ??
      'Build approval calldata.') + SKIP_PARTNER_POLICY,
  ),
  getApprovalCalldataForAmount: withDescription(
    'getApprovalCalldataForAmount',
    ((SWAP_TOOLS_ALL as Record<string, EmpxToolSchema>).getApprovalCalldataForAmount?.description ??
      'Build approval calldata for an amount.') + SKIP_PARTNER_POLICY,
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
        tokenIn: {
          type: 'string',
          description: 'Address of the token being sold. Use findTokens if you only know the symbol.',
        },
        tokenOut: { type: 'string', description: 'Address of the token being bought.' },
        amountIn: {
          type: 'string',
          description:
            'RAW amount of tokenIn (smallest unit, e.g. 6 decimals for USDC). This is the size actually quoted.',
        },
        maxSteps: {
          type: 'number',
          description: 'Max hops the router may use. Higher values can fail on RPCs with an eth_call compute cap.',
        },
        slippageBps: {
          type: 'number',
          description: 'Slippage tolerance in basis points, applied once to the final output.',
        },
        referenceUsd: {
          type: 'number',
          description:
            'Notional size of the reference quote in USD. Default 100. Lower it when your own trade is smaller than that.',
        },
      },
      required: ['chainId', 'tokenIn', 'tokenOut', 'amountIn'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        priceImpactBps: {
          type: ['number', 'null'],
          description:
            'Basis points worse than the reference rate. Negative means BETTER than reference. Null means it could not be computed — never a guess.',
        },
        priceImpactPercent: { type: ['number', 'null'], description: 'Same figure as a percentage.' },
        actual: {
          type: 'object',
          description: 'The quote at your real size: amountIn, amountOut, effectiveRate, hops.',
        },
        reference: {
          type: ['object', 'null'],
          description: 'The reference-size quote this was compared against, including the notional used.',
        },
        route: {
          type: 'array',
          description:
            'Per-hop breakdown: tokenIn/tokenOut, symbols, amountIn/amountOut, the adapter (pool) crossed, and the realised rate for that leg.',
        },
        slippage: {
          type: 'object',
          description:
            'Trade-level slippage and fees. Slippage is applied once to the final output, so there is no per-hop slippage figure.',
        },
        quotedAtBlock: {
          type: ['number', 'null'],
          description: 'Block both quotes were read at, or null if the chain advanced between them (see blockRange).',
        },
        blockRange: {
          type: ['object', 'null'],
          description: 'Present only when the two quotes spanned more than one block.',
        },
        warnings: { type: 'array', items: { type: 'string' } },
      },
      required: ['priceImpactBps', 'actual', 'route', 'warnings'],
    },
  },

  findTokens: {
    name: 'findTokens',
    description:
      'START HERE when you know a token by SYMBOL but not by address. Resolves symbols to ' +
      'addresses, CAIP-19 ids, and decimals on EVM chains (including Ethereum mainnet) and Solana mainnet. ' +
      'Pass `chainId` (EVM integer) or `chain` (CAIP-2 such as "eip155:8453" or "solana" / "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"). ' +
      'Call with no `query` to list the whole curated set for a chain. Each token carries a ' +
      "`role`: 'canonical-stable' is the chain's reference USD token, 'wrapped-native' is its " +
      "WETH/wSOL-equivalent, 'native' is the chain's own coin. " +
      'IMPORTANT: token addresses are DIFFERENT on every chain — always look up per chain.',
    inputSchema: {
      type: 'object',
      properties: {
        chainId: { ...chainIdSchema, description: 'EVM chain id (omit when using `chain`).' },
        chain: {
          type: 'string',
          description: 'CAIP-2 chain id (e.g. "eip155:8453", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp") or "solana".',
        },
        query: {
          type: 'string',
          description:
            "Symbol substring (e.g. 'USD' matches USDC and USDT), full 0x EVM address, or Solana mint address. " +
            'Omit to list every curated token on the chain.',
        },
      },
    },
    outputSchema: {
      type: 'object',
      properties: {
        chainId: { type: ['integer', 'null'] },
        caip2: { type: 'string' },
        chain: { type: 'string' },
        count: { type: 'integer' },
        query: { type: 'string' },
        tokens: { type: 'array', description: 'Full curated list (returned when no query given).' },
        matches: { type: 'array', description: 'Tokens matching the query.' },
        note: { type: 'string', description: 'Present when the result needs explaining.' },
      },
    },
  },

  listChains: {
    name: 'listChains',
    description:
      'Supported chains in a COMPACT form — chainId, CAIP-2 id, name, native currency, router, and the ' +
      "chain's canonical stable and wrapped-native addresses (includes EVM chains and Solana mainnet). " +
      'Pass `chainId` or `chain` (CAIP-2 / "solana") for one chain, or `full: true` only if you genuinely need the EVM router ABIs (~218KB).',
    inputSchema: {
      type: 'object',
      properties: {
        chainId: { ...chainIdSchema, description: 'Optional — return just this EVM chain.' },
        chain: { type: 'string', description: 'Optional — CAIP-2 chain id, "solana", or chain name.' },
        full: {
          type: 'boolean',
          default: false,
          description: 'Return the raw EVM SDK config including router ABI. Large. Rarely needed.',
        },
      },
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
      'No V2 plan: for a verified same-chain plan use quoteTransfer. ' +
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
        maxSteps: {
          type: 'integer',
          minimum: 1,
          maximum: 4,
          description: 'Max hops in the route. 3 is the recommended default.',
        },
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
        approval: {
          type: 'object',
          description: 'Approval transaction to send FIRST, when required. Absent if allowance already suffices.',
        },
        walletCalls: {
          type: 'array',
          description:
            'EIP-5792 wallet_sendCalls batch, when the wallet supports it. Send this INSTEAD of approval+swap.',
        },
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
      'AUTONOMOUS MODE ONLY. Swaps on one chain through the V2 API for the agent wallet: quotes the swap, checks every ' +
      'step of the plan locally (the router V2 pins for the chain, calldata decoded) before committing, commits the ' +
      'intent, then signs and broadcasts: ' +
      'approvals (only if needed, reset to 0 first when a partial allowance is left over), an eth_call simulation, the swap, ' +
      'and reports each transaction to the V2 API. ERC-20 input only: native input is refused (NATIVE_INPUT_UNSUPPORTED); ' +
      'native output works. A chain without the V2 aggregator is refused (NO_AUTONOMOUS_ROUTE). ' +
      'Cross-chain is refused (AUTONOMOUS_CROSS_CHAIN_PENDING_D11). Output always goes to the agent wallet. ' +
      'Refused before sending if ' +
      'the operator guardrails fail (per-trade and 24h USD caps, chain/token allowlists, max slippage, pause file). ' +
      'Those are operator-local limits on this process; not enforced by EMPX; a stolen agent key can spend regardless. ' +
      "Result status: 'completed' (confirmed), 'pending' (broadcast, not yet confirmed), " +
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
          description: 'Required: no default is applied for you. Capped by EMPX_SIGNER_MAX_SLIPPAGE_BPS.',
        },
        dryRun: {
          type: 'boolean',
          default: false,
          description:
            'When true, runs all guardrails, USD caps, V2 quote, and local router/calldata verification without committing, reserving spend, or broadcasting. Returns status "dry_run".',
        },
      },
      required: ['from', 'to', 'idempotencyKey', 'slippageBps'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        dryRun: { type: 'boolean' },
        mode: { type: 'string' },
        wallet: { type: 'string' },
        usd: { type: 'number', description: 'Value counted against the spend caps.' },
        remainingDailyUsd: { type: 'number' },
        intentId: { type: 'string', description: 'The V2 intent; track it with transferStatus.' },
        planId: { type: 'string' },
        minimumOut: { type: 'string', description: 'The enforced minimum output, base units.' },
        expectedOut: { type: 'string' },
        planExpiresAt: { type: 'integer' },
        needsApproval: { type: 'boolean' },
        reported: {
          type: 'object',
          description: 'stepId -> whether the V2 API accepted the reported transaction.',
        },
        transactions: {
          type: 'array',
          description: 'Every transaction broadcast, in order: { step, chainId, hash, status, blockNumber? }.',
          items: { type: 'object' },
        },
        nextStep: { type: 'string' },
      },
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
  ...V2_TOOLS,
};

export const TOOL_SCHEMAS: Record<string, EmpxToolSchema> = Object.fromEntries(
  Object.entries(MERGED_TOOLS).map(([name, schema]) => [
    name,
    TOOL_ANNOTATIONS[name] ? { ...schema, annotations: TOOL_ANNOTATIONS[name] } : schema,
  ]),
);

export { SWAP_TOOLS, CROSS_TOOLS, LOCAL_TOOLS, V2_TOOLS };
