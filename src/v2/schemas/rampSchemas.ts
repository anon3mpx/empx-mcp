import type { EmpxToolSchema } from '../../mcp/toMcpTool.js';
import { RAMP_OPERATIONS } from '../clients/rampClient.js';
import { RAMP_CHAIN_IDS } from '../domain/rampAction.js';
import { idField, slippageBps } from './schemaParts.js';
const idempotencyKey = { type: 'string', minLength: 1, maxLength: 128 };
const identity = {
  operation: { type: 'string', enum: Object.keys(RAMP_OPERATIONS) },
  wallet: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' },
  chainId: { type: 'integer', enum: [...RAMP_CHAIN_IDS] },
  payload: { type: 'object' },
  resourceId: {
    type: 'string',
    pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
    description: 'The transfer, delegation or grant id (lowercase UUID).',
  },
};
const disclosure =
  'USD only; fiatRail ACH_PUSH, ACH or WIRE. KYC identity stays at Bridge. Off-ramp returns depositInstructions funded from the user’s own wallet. Contract and 7702 wallets are unsupported. ';
export const V2_RAMP_TOOLS: Record<string, EmpxToolSchema> = {
  rampCapabilities: {
    name: 'rampCapabilities',
    description: 'V2 opt-in ramp. Read deployment capabilities and blockers.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  rampPrepareAction: {
    name: 'rampPrepareAction',
    description:
      disclosure +
      'Prepare a wallet-only personal_sign message for the exact payload. Nothing is signed or sent. Store expires in five minutes; resourceId is included in the signed hash.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: identity,
      required: ['operation', 'wallet', 'chainId', 'payload'],
    },
  },
  rampSubmitAction: {
    name: 'rampSubmitAction',
    description:
      disclosure +
      'Submit the user’s signature once for a prepared action. cancelTransfer, revokeDelegation and revokeAgentGrant are destructive. Creation operations require idempotencyKey. Expired or used actions must be prepared and signed again.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        rampActionId: idField,
        signature: { type: 'string', pattern: '^0x[0-9a-fA-F]+$', maxLength: 400 },
        idempotencyKey,
      },
      required: ['rampActionId', 'signature'],
    },
  },
  rampDelegatedCall: {
    name: 'rampDelegatedCall',
    description:
      disclosure +
      'Call only a delegable READ, PREVIEW or CREATE operation without a wallet signature. The API checks the live grant every call. Cannot cancel, report leg two or manage grants.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { ...identity, idempotencyKey },
      required: ['operation', 'wallet', 'chainId', 'payload'],
    },
  },
  rampLeg2Quote: {
    name: 'rampLeg2Quote',
    description:
      'Quote ordinary V2 leg two from the completed on-ramp’s suggestedQuote exactly: actual USDC base units, decimals 6. No ramp call. Sender and recipient are the suggested recipient. Report the committed intent via a prepared reportLeg2 action.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        suggestedQuote: {
          type: 'object',
          required: ['from', 'recipient'],
          properties: {
            recipient: { type: 'string' },
            from: {
              type: 'object',
              required: ['asset', 'amount', 'decimals'],
              properties: {
                asset: { type: 'string' },
                amount: { type: 'string', pattern: '^[0-9]+$' },
                decimals: { type: 'integer', const: 6 },
              },
            },
          },
        },
        toAsset: { type: 'string' },
        slippageBps,
      },
      required: ['suggestedQuote', 'toAsset'],
    },
  },
};
