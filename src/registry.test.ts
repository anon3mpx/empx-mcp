import assert from 'node:assert/strict';
import test from 'node:test';

import { HANDLERS } from './server.js';
import { TOOL_SCHEMAS, SWAP_TOOLS, CROSS_TOOLS } from './toolSchemas.js';
import { toMcpTool, isMcpObjectSchema, type EmpxToolSchema } from './toMcpTool.js';

test('every advertised tool has a handler and vice versa', () => {
  const advertised = Object.keys(TOOL_SCHEMAS).sort();
  const dispatchable = Object.keys(HANDLERS).sort();
  assert.deepEqual(advertised, dispatchable);
});

test('basket lifecycle and getPositions stay advertised', () => {
  for (const name of [
    'getPositions',
    'basketCapabilities',
    'basketStatus',
    'basketLegSubmitted',
    'basketLegRetry',
    'executeBasket',
  ]) {
    assert.equal(name in TOOL_SCHEMAS, true, `${name} should be advertised`);
    assert.equal(name in HANDLERS, true, `${name} should be dispatchable`);
  }
});

test('approve-then-swap helpers are advertised and dispatchable', () => {
  for (const name of [
    'checkAllowance',
    'getApprovalCalldata',
    'getApprovalCalldataForAmount',
    'prepareWalletSwap',
  ]) {
    assert.equal(name in TOOL_SCHEMAS, true, `${name} missing`);
    assert.equal(name in HANDLERS, true, `${name} not dispatchable`);
  }
});

test('MCP-incompatible swap tools are excluded', () => {
  for (const name of ['createRouters', 'getAllChainRouters', 'executeSwap']) {
    assert.equal(name in TOOL_SCHEMAS, false, `${name} must not be advertised`);
  }
});

test('merged registry is strictly larger than CROSS_TOOLS alone', () => {
  assert.ok(Object.keys(SWAP_TOOLS).length > 0);
  assert.ok(Object.keys(CROSS_TOOLS).length > 0);
  assert.ok(Object.keys(TOOL_SCHEMAS).length > Object.keys(CROSS_TOOLS).length);
});

test('object outputSchemas pass through; scalar and array ones are dropped', () => {
  for (const [name, schema] of Object.entries(TOOL_SCHEMAS)) {
    const emitted = toMcpTool(schema as EmpxToolSchema);
    if (emitted.outputSchema) {
      assert.equal(emitted.outputSchema.type, 'object', `${name} emitted a non-object outputSchema`);
    }
  }

  const scalarOutput = TOOL_SCHEMAS['getTokenSymbol'];
  assert.ok(scalarOutput);
  assert.equal(isMcpObjectSchema(scalarOutput.outputSchema), false);
  assert.equal(toMcpTool(scalarOutput as EmpxToolSchema).outputSchema, undefined);

  const objectOutput = TOOL_SCHEMAS['checkAllowance'];
  assert.ok(objectOutput?.outputSchema);
  assert.ok(toMcpTool(objectOutput as EmpxToolSchema).outputSchema);
});
