// src/v2/schemas/basketSchemas.ts
//
// Basket tool schemas for the V2 API (v2 mode only; the V1 basket tools are hidden
// there). openapi.yaml /v2/baskets; request bodies follow empx-core sdk/src/baskets.ts.
import type { EmpxToolSchema } from '../../mcp/toMcpTool.js';
import { fromField, idField, idempotencyKey, slippageBps, toField, objective } from './schemaParts.js';

const basketId = idField;
const legId = idField;
const expectedVersion = {
  type: 'integer',
  minimum: 0,
  description: 'The basket version you showed the user.',
} as const;
const NOT_ATOMIC = 'A basket is not atomic: each leg is its own order.';

const basketOutputSchema = {
  type: 'object' as const,
  properties: {
    basketId: { type: 'string' },
    version: { type: 'integer' },
    status: { type: 'string' },
    legs: { type: 'array', items: { type: 'object' } },
    aggregate: { type: 'object' },
    note: { type: 'string' },
    next: { type: 'string' },
  },
};

export const V2_BASKET_TOOLS: Record<string, EmpxToolSchema> = {
  planBasket: {
    name: 'planBasket',
    description:
      'V2. Plan a basket of independent orders. Nothing is signed or sent. ' +
      NOT_ATOMIC +
      ' Requires an ' +
      'idempotencyKey (a retry with the same key and body replays). slippageBps is passed through only when you set ' +
      'it (basket-wide or per leg); autonomous mode requires it. Show the user every leg before beginBasket.',
    inputSchema: {
      type: 'object',
      properties: {
        sender: { type: 'string' },
        recipient: { type: 'string', description: 'Defaults to sender.' },
        legs: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: {
            type: 'object',
            properties: {
              legId: { type: 'string', maxLength: 128 },
              from: fromField,
              to: toField,
              recipient: { type: 'string' },
              slippageBps,
              floor: { type: 'string', pattern: '^[0-9]+$', description: 'Minimum output in base units.' },
            },
            required: ['from', 'to'],
          },
        },
        slippageBps,
        objective,
        idempotencyKey: { ...idempotencyKey, description: 'Required. 8-128 characters.' },
      },
      required: ['sender', 'legs', 'idempotencyKey'],
    },
    outputSchema: basketOutputSchema,
  },
  beginBasket: {
    name: 'beginBasket',
    description:
      'V2. Start executing a basket at the version the user acknowledged (expectedVersion). Requires an ' +
      'idempotencyKey. Legs that were skipped at planning must be acknowledged in acknowledgeSkipped. Refused in ' +
      'autonomous mode (cross-chain sends are swap-only there until D11).',
    inputSchema: {
      type: 'object',
      properties: {
        basketId,
        expectedVersion,
        acknowledgeSkipped: { type: 'array', items: { type: 'string' } },
        idempotencyKey: { ...idempotencyKey, description: 'Required.' },
      },
      required: ['basketId', 'expectedVersion', 'idempotencyKey'],
    },
    outputSchema: basketOutputSchema,
  },
  commitBasketLeg: {
    name: 'commitBasketLeg',
    description:
      "V2. Commit one leg (idempotent) and return its wallet steps: the leg's intentId and executionPlan, from " +
      'GET /v2/baskets/{id}/legs/{leg}/steps. Perform the steps exactly as for a single order: reportStep for each ' +
      "transaction, submitOrder for the signed order, both against the LEG's intentId. This server signs nothing. " +
      'Refused in autonomous mode.',
    inputSchema: { type: 'object', properties: { basketId, legId }, required: ['basketId', 'legId'] },
    outputSchema: {
      type: 'object',
      properties: {
        basketId: { type: 'string' },
        legId: { type: 'string' },
        intentId: { type: 'string' },
        replayed: { type: 'boolean' },
        executionPlan: { type: 'object' },
      },
    },
  },
  basketLegSteps: {
    name: 'basketLegSteps',
    description:
      "V2. Read a committed leg's intentId, plan and wallet steps again (409 CONFLICT if the leg is not committed).",
    inputSchema: { type: 'object', properties: { basketId, legId }, required: ['basketId', 'legId'] },
    outputSchema: {
      type: 'object',
      properties: {
        basketId: { type: 'string' },
        legId: { type: 'string' },
        intentId: { type: 'string' },
        executionPlan: { type: 'object' },
      },
    },
  },
  requoteBasketLeg: {
    name: 'requoteBasketLeg',
    description: 'V2. Re-quote one leg at an expected basket version. The basket changes; show the user the new terms.',
    inputSchema: {
      type: 'object',
      properties: { basketId, legId, expectedVersion },
      required: ['basketId', 'legId', 'expectedVersion'],
    },
    outputSchema: basketOutputSchema,
  },
  cancelBasket: {
    name: 'cancelBasket',
    description:
      'V2. Cancel planned legs and committed legs that have not started executing yet; legs already submitted keep running.',
    inputSchema: { type: 'object', properties: { basketId }, required: ['basketId'] },
    outputSchema: basketOutputSchema,
  },
  basketProgress: {
    name: 'basketProgress',
    description: "V2. Basket status: version, each leg's state and intent, and aggregate.outcome. " + NOT_ATOMIC,
    inputSchema: { type: 'object', properties: { basketId }, required: ['basketId'] },
    outputSchema: basketOutputSchema,
  },
};
