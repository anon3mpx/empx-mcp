import type { EmpxToolSchema } from '../../mcp/toMcpTool.js';
import { acceptEconomicStatus as consent, idField, idempotencyKey } from './schemaParts.js';
export const V2_COMPOSITION_TOOLS: Record<string, EmpxToolSchema> = {
  commitTransferWithGas: {
    name: 'commitTransferWithGas',
    description:
      'V2. Commit a primary transfer and an independent destination gas top-up from the same quote. The user must agree to the top-up separately; never auto-accept gas. Returns two wallet execution plans. Gas failure never rolls back the primary.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        planId: idField,
        gasPlanId: idField,
        acceptEconomicStatus: consent,
        acceptGasEconomicStatus: consent,
        idempotencyKey,
      },
      required: ['planId', 'gasPlanId'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        compositionId: { type: 'string' },
        replayed: { type: 'boolean' },
        primary: { type: 'object' },
        gas: { type: ['object', 'null'] },
      },
    },
  },
  compositionStatus: {
    name: 'compositionStatus',
    description:
      'V2. Combined status of independent primary and gas intents; expired unsigned primaries require a new quote and fresh gas consent.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { compositionId: idField },
      required: ['compositionId'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        compositionId: { type: 'string' },
        state: { type: 'string' },
        primary: { type: 'object' },
        gas: {},
      },
    },
  },
};
