import assert from 'node:assert/strict';
import test from 'node:test';

import { toMcpTool, isMcpObjectSchema, type EmpxToolSchema } from './toMcpTool.js';

const quoteFixture: EmpxToolSchema = {
  name: 'quote',
  description: 'Like execute() but does NOT build final calldata.',
  inputSchema: {
    type: 'object',
    properties: {
      from: { type: 'object' },
      to: { type: 'object' },
      wallet: { type: 'string' },
    },
    required: ['from', 'to', 'wallet'],
  },
};

test('toMcpTool produces a valid wire-level Tool shape', () => {
  const mcpTool = toMcpTool(quoteFixture);
  assert.equal(mcpTool.name, 'quote');
  assert.equal(mcpTool.inputSchema.type, 'object');
  assert.ok(mcpTool.inputSchema.properties);
  assert.deepEqual(mcpTool.inputSchema.required, ['from', 'to', 'wallet']);
  assert.equal(mcpTool.outputSchema, undefined);
});

test('toMcpTool emits object outputSchema and drops scalar or array schemas', () => {
  const objectSchema: EmpxToolSchema = {
    ...quoteFixture,
    outputSchema: { type: 'object', properties: { approved: { type: 'boolean' } } },
  };
  assert.deepEqual(toMcpTool(objectSchema).outputSchema, objectSchema.outputSchema);

  const scalarSchema: EmpxToolSchema = {
    ...quoteFixture,
    name: 'getTokenSymbol',
    outputSchema: { type: 'string' },
  };
  assert.equal(isMcpObjectSchema(scalarSchema.outputSchema), false);
  assert.equal(toMcpTool(scalarSchema).outputSchema, undefined);

  const arraySchema: EmpxToolSchema = {
    ...quoteFixture,
    name: 'getSupportedChains',
    outputSchema: { type: 'array', items: { type: 'object' } },
  };
  assert.equal(isMcpObjectSchema(arraySchema.outputSchema), false);
  assert.equal(toMcpTool(arraySchema).outputSchema, undefined);
});
