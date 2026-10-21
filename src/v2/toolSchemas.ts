// src/v2/toolSchemas.ts
//
// Tool schemas for the V2 API (v2 mode only; toolsets.ts hides them in v1).
// Request fields follow empx-core/docs/integrators/openapi.yaml and the MCP
// manifest empx-core/server/packages/modules/src/manifests/crosschain.ts.
// `slippageBps` has NO default here, deliberately: the schema must not suggest a
// value, and a call that omits it sends none (validateArgs never injects one).
import type { EmpxToolSchema } from '../toMcpTool.js';

const slippageBps = {
  type: 'integer',
  minimum: 0,
  maximum: 1000,
  description:
    'Slippage tolerance in basis points, 0 to 1000. Optional: when you leave it out, no value is sent and the ' +
    'server applies its own default, which the journey then reports as slippage.origin "default". An out-of-range ' +
    'value is rejected, never clamped. Always show the user journey.slippage and journey.minimumOutput.',
} as const;

const tokenField = {
  type: 'string',
  description:
    'An EVM token address, the literal "NATIVE", or a CAIP-19 asset id (eip155:8453/erc20:0x...). ' +
    'A CAIP-19 id is required for non-EVM assets and for the gas coin of chains this server does not know.',
} as const;

const amountField = {
  type: 'string', pattern: '^[0-9]+$', description: 'Amount in the token\'s smallest unit, as a decimal integer string.',
} as const;

const idField = { type: 'string', minLength: 1, maxLength: 128 } as const;
const idempotencyKey = {
  type: 'string', pattern: '^[A-Za-z0-9_.:-]{8,128}$',
} as const;

export const V2_TOOLS: Record<string, EmpxToolSchema> = {
  quoteTransfer: {
    name: 'quoteTransfer',
    description:
      'V2. Find verified routes for one cross-chain transfer. Nothing is signed or sent. Returns planId plus the ' +
      'full-journey quote (input, expected and minimum output, every leg, itemized fees, slippage, expiry); other ' +
      'offers are listed as alternatives, each with its own planId. Show the user journey.minimumOutput and ' +
      'journey.slippage (origin and tolerance) before commitTransfer. minimumOutput null means the route only ' +
      'estimates: there is no enforced floor. The trust ceiling (EMPX_MAX_TIER) is set by the operator, not by you.',
    inputSchema: {
      type: 'object',
      properties: {
        from: {
          type: 'object',
          properties: {
            chainId: { type: 'integer', description: 'EVM chain id. Not needed when token is a CAIP-19 id.' },
            token: tokenField,
            amount: amountField,
            decimals: { type: 'integer', minimum: 0, maximum: 36, description: 'Decimals of the source token (findTokens returns it).' },
          },
          required: ['token', 'amount', 'decimals'],
        },
        to: {
          type: 'object',
          properties: {
            chainId: { type: 'integer', description: 'EVM chain id. Not needed when token is a CAIP-19 id.' },
            token: tokenField,
          },
          required: ['token'],
        },
        sender: { type: 'string', description: 'The address that will sign and fund the transfer.' },
        recipient: { type: 'string', description: 'Where the output goes. Defaults to sender. Non-EVM recipients are plain strings.' },
        slippageBps,
        allowedRails: { type: 'array', items: { type: 'string' }, description: 'Narrow the routes to these rails.' },
        deniedRails: { type: 'array', items: { type: 'string' }, description: 'Exclude these rails.' },
      },
      required: ['from', 'to', 'sender'],
    },
    outputSchema: {
      type: 'object',
      description: 'planId and journey of the best offer, the user-facing terms, and alternatives with their own planIds.',
      properties: {
        planId: { type: 'string' },
        journey: { type: 'object' },
        terms: { type: 'object' },
        rail: { type: 'string' },
        tier: { type: 'integer' },
        custodial: { type: 'boolean' },
        steps: { type: 'array', items: { type: 'object' } },
        alternatives: { type: 'array', items: { type: 'object' } },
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
        idempotencyKey: { ...idempotencyKey, description: 'Optional. Defaults to a key derived from the plan, so a retry replays.' },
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
      '"delivered" is final only when the server says so.',
    inputSchema: { type: 'object', properties: { intentId: idField }, required: ['intentId'] },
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
  },

  attachReference: {
    name: 'attachReference',
    description:
      "V2, provider rails. Attach the provider's own order reference to an intent so it can be tracked.",
    inputSchema: {
      type: 'object',
      properties: { intentId: idField, reference: { type: 'string', minLength: 1, maxLength: 256 } },
      required: ['intentId', 'reference'],
    },
  },

  capabilities: {
    name: 'capabilities',
    description:
      'V2. What can be planned right now, generated from executable evidence. Its `mesh` field is the same view ' +
      'meshCoverage returns.',
    inputSchema: { type: 'object', properties: {} },
  },
};
