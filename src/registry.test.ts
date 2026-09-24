import assert from 'node:assert/strict';
import test from 'node:test';

import { HANDLERS, RETRY_SAFE_TOOLS, HTTP_BACKED_TOOLS } from './server.js';
import { TOOL_ANNOTATIONS } from './toolAnnotations.js';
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

test('every advertised tool is annotated, and no annotation names a missing tool', () => {
  const advertised = Object.keys(TOOL_SCHEMAS).sort();
  assert.deepEqual(Object.keys(TOOL_ANNOTATIONS).sort(), advertised);
  for (const name of advertised) {
    const a = toMcpTool(TOOL_SCHEMAS[name] as EmpxToolSchema).annotations;
    assert.ok(a?.title, `${name} has no title`);
    assert.equal(typeof a.readOnlyHint, 'boolean', `${name} must state readOnlyHint`);
    assert.equal(typeof a.openWorldHint, 'boolean', `${name} must state openWorldHint`);
    if (!a.readOnlyHint) {
      assert.equal(typeof a.destructiveHint, 'boolean', `${name} writes, so must state destructiveHint`);
      assert.equal(typeof a.idempotentHint, 'boolean', `${name} writes, so must state idempotentHint`);
    }
  }
});

test('tools with side effects are not marked read-only', () => {
  for (const name of [
    'execute', 'erc7683Open', 'executeBasket', 'basketLegSubmitted', 'basketLegRetry', 'submitIntentAction',
    'createBurnerWallet',
  ]) {
    assert.equal(TOOL_ANNOTATIONS[name]?.readOnlyHint, false, `${name} has side effects`);
  }
});

test('every retry-safe tool is annotated read-only', () => {
  for (const name of RETRY_SAFE_TOOLS) {
    assert.equal(TOOL_ANNOTATIONS[name]?.readOnlyHint, true, `${name} is retried, so must be read-only`);
  }
});

test('every HTTP-backed tool exists; the deadline wrapper covers all the rest', () => {
  for (const name of HTTP_BACKED_TOOLS) assert.ok(name in TOOL_SCHEMAS, `${name} is not a tool`);
  // A tool added later lands on the local (wrapped) side by default, which is
  // the safe side: a redundant deadline beats a missing one.
  assert.ok(Object.keys(TOOL_SCHEMAS).filter((n) => !HTTP_BACKED_TOOLS.has(n)).includes('findTokens'));
});

test('swap is still callable but marked deprecated', () => {
  assert.equal(HANDLERS.swap, HANDLERS.prepareSwap);
  assert.match(TOOL_SCHEMAS.swap?.description ?? '', /^DEPRECATED: .*prepareSwap/);
});
