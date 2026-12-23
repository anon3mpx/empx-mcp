// src/v2/schemas/toolSchemas.ts
//
// Tool schemas for the V2 API (v2 mode only; toolsets.ts hides them in v1).
// Request fields follow empx-core/docs/integrators/openapi.yaml and the MCP
// manifest empx-core/server/packages/modules/src/manifests/crosschain.ts.
// `slippageBps` has NO default here, deliberately: the schema must not suggest a
// value, and a call that omits it sends none (validateArgs never injects one).
import type { EmpxToolSchema } from '../../mcp/toMcpTool.js';
import { acceptEconomicStatus, idField, idempotencyKey, transferProps } from './schemaParts.js';
import { V2_JOURNEY_TOOLS } from './journeySchemas.js';
import { V2_BASKET_TOOLS } from './basketSchemas.js';
import { V2_COMPOSITION_TOOLS } from './compositionSchemas.js';
import { V2_WALLET_TOOLS } from './walletSchemas.js';
import { V2_RAMP_TOOLS } from './rampSchemas.js';
import { V2_OPS_TOOLS } from './opsSchemas.js';

const V2_CORE_TOOLS: Record<string, EmpxToolSchema> = {
  submitSolanaTransaction: {
    name: 'submitSolanaTransaction',
    description:
      'V2. Submit the exact base64 transaction signed by the user’s Solana wallet. Sign only: do not broadcast or change priority fees or compute budget. Replays are reported, never silently retried.',
    inputSchema: {
      type: 'object',
      properties: {
        intentId: idField,
        signedTransaction: {
          type: 'string',
          pattern: '^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$',
          minLength: 1,
          maxLength: 1644,
        },
      },
      required: ['intentId', 'signedTransaction'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        signature: { type: 'string' },
        replayed: { type: 'boolean' },
      },
    },
  },
  priceTransfer: {
    name: 'priceTransfer',
    description:
      'V2. Price a transfer or swap without a wallet: no sender or recipient is sent, so the API returns the terms ' +
      '(expected and minimum output, fees, legs, slippage) of its best offers and no plan. Nothing can be committed ' +
      'from it; to trade, call quoteTransfer with the sender.',
    inputSchema: {
      type: 'object',
      properties: {
        from: transferProps.from,
        to: transferProps.to,
        slippageBps: transferProps.slippageBps,
        allowedRails: transferProps.allowedRails,
        deniedRails: transferProps.deniedRails,
        settlementAssets: transferProps.settlementAssets,
        objective: transferProps.objective,
      },
      required: ['from', 'to'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        priceOnly: { type: 'boolean' },
        rank: { type: 'integer' },
        rails: { type: 'array', items: { type: 'string' } },
        tier: { type: 'integer' },
        terms: { type: 'object' },
        economic: { type: ['object', 'null'] },
        notes: { type: 'array', items: { type: 'string' } },
        alternatives: { type: 'array', items: { type: 'object' } },
        next: { type: 'string' },
      },
    },
  },
  quoteTransfer: {
    name: 'quoteTransfer',
    description:
      'V2. Find verified routes for one transfer: cross-chain, or a same-chain swap (when recipient is the sender, the ' +
      'default). Nothing is signed or sent. Returns planId plus the ' +
      'full-journey quote (input, expected and minimum output, every leg, itemized fees, slippage, expiry); other ' +
      'offers are listed as alternatives, each with its own planId. Show the user journey.minimumOutput and ' +
      'journey.slippage (origin and tolerance) before commitTransfer. minimumOutput null means the route only ' +
      'estimates: there is no enforced floor. The trust ceiling (EMPX_MAX_TIER) is set by the operator, not by you.',
    inputSchema: {
      type: 'object',
      properties: { ...transferProps },
      required: ['from', 'to', 'sender'],
    },
    outputSchema: {
      type: 'object',
      description:
        'planId and journey of the best offer, the user-facing terms, and alternatives with their own planIds.',
      properties: {
        planId: { type: 'string' },
        journey: { type: 'object' },
        terms: { type: 'object' },
        rail: { type: 'string' },
        tier: { type: 'integer' },
        custodial: { type: 'boolean' },
        steps: { type: 'array', items: { type: 'object' } },
        alternatives: { type: 'array', items: { type: 'object' } },
        withheld: { type: 'array', items: { type: 'object' } },
        belowMinimum: { type: 'array', items: { type: 'object' } },
        gasTopUp: { type: 'object' },
        economic: { type: ['object', 'null'] },
        bindFailures: { type: 'array', items: { type: 'object' } },
        notes: { type: 'array', items: { type: 'string' } },
        degraded: { type: 'boolean' },
      },
    },
  },

  commitTransfer: {
    name: 'commitTransfer',
    description:
      'V2. Commit a stored plan (from quoteTransfer) as an intent. The plan, the journey the user was shown and the ' +
      'sender are sent to the API exactly as stored; the server refuses any journey that is not what the plan ' +
      'determines (QUOTE_MISMATCH). Idempotent: the same planId replays the same intent. Returns executionPlan: the ' +
      'wallet steps the user must perform in order (approve, tx, typed_sign, deposit, native_tx), each with dependsOn ' +
      'and readiness, and the call that reports it (reportStep, submitOrder). This server signs and sends nothing.',
    inputSchema: {
      type: 'object',
      properties: {
        planId: { type: 'string', description: 'The planId returned by quoteTransfer.' },
        acceptEconomicStatus,
        idempotencyKey: {
          ...idempotencyKey,
          description: 'Optional. Defaults to a key derived from the plan, so a retry replays.',
        },
      },
      required: ['planId'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        intentId: { type: 'string' },
        kind: { type: 'string' },
        replayed: { type: 'boolean' },
        idempotencyKey: { type: 'string' },
        terms: { type: 'object' },
        executionPlan: { type: 'object' },
      },
    },
  },

  transferStatus: {
    name: 'transferStatus',
    description:
      'V2. Status of an intent taken from chain evidence: status, delivered amount and asset, next steps, anomalies. ' +
      '"delivered" is final only when the server says so. Pass wait: true to stream live status updates until terminal state (or reconnect). ' +
      'claimTx is information for the user’s wallet; this server never sends it.',
    inputSchema: {
      type: 'object',
      properties: {
        intentId: idField,
        wait: {
          type: 'boolean',
          description: 'When true, stream live status updates until settlement, failure, or stream reconnect.',
        },
      },
      required: ['intentId'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        claim: { type: ['object', 'null'] },
        claimTx: { type: 'object' },
        transactions: { type: 'array', items: { type: 'object' } },
        recovery: { type: 'object' },
        notes: { type: 'array', items: { type: 'string' } },
        reconnect: { type: 'boolean' },
      },
    },
  },

  reportStep: {
    name: 'reportStep',
    description:
      'V2. Report the transaction hash of a wallet step of a committed intent. The server proves it against the ' +
      'chain; repeating is harmless. If it answers accepted:false with "not mined yet", wait and call again. ' +
      'Never resend a transaction that was already broadcast: report its hash.',
    inputSchema: {
      type: 'object',
      properties: {
        intentId: idField,
        stepId: idField,
        txHash: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
      },
      required: ['intentId', 'stepId', 'txHash'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        accepted: { type: 'boolean' },
        remaining: { type: 'array', items: { type: 'string' } },
        message: { type: 'string' },
      },
    },
  },

  submitOrder: {
    name: 'submitOrder',
    description:
      "V2, contract rails. Submit the user's EIP-712 signature of a typed_sign step with purpose empx-order; the " +
      'relayer then sends the order that was fixed at commit. Only the signature is sent. Do not use it for a ' +
      'provider-intent signature.',
    inputSchema: {
      type: 'object',
      properties: {
        intentId: idField,
        signature: { type: 'string', pattern: '^0x[0-9a-fA-F]+$', maxLength: 400 },
        idempotencyKey: { ...idempotencyKey, description: 'Optional. Defaults to a key derived from intentId.' },
      },
      required: ['intentId', 'signature'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        accepted: { type: 'boolean' },
        state: { type: 'string' },
      },
    },
  },

  attachReference: {
    name: 'attachReference',
    description: "V2, provider rails. Attach the provider's own order reference to an intent so it can be tracked.",
    inputSchema: {
      type: 'object',
      properties: { intentId: idField, reference: { type: 'string', minLength: 1, maxLength: 256 } },
      required: ['intentId', 'reference'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        attached: { type: 'boolean' },
      },
    },
  },

  capabilities: {
    name: 'capabilities',
    description:
      'V2. What can be planned right now, generated from executable evidence. Its `mesh` field is the same view ' +
      'meshCoverage returns.',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: {
      type: 'object',
      properties: {
        chains: { type: 'array' },
        rails: { type: 'array' },
        mesh: { type: 'object' },
      },
    },
  },
};

export const V2_TOOLS: Record<string, EmpxToolSchema> = {
  ...V2_CORE_TOOLS,
  ...V2_JOURNEY_TOOLS,
  ...V2_BASKET_TOOLS,
  ...V2_COMPOSITION_TOOLS,
  ...V2_WALLET_TOOLS,
  ...V2_RAMP_TOOLS,
  ...V2_OPS_TOOLS,
};
