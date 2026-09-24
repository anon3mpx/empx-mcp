import assert from 'node:assert/strict';
import test from 'node:test';

import { TOOL_SCHEMAS } from './toolSchemas.js';
import { createArgsValidator } from './validateArgs.js';

const validate = createArgsValidator(TOOL_SCHEMAS);

const validExecute = () => ({
  from: { chainId: 1, token: 'NATIVE', amount: '1000000000000000000' },
  to: { chainId: 10, token: 'NATIVE' },
  wallet: '0x1111111111111111111111111111111111111111',
});

test('every tool inputSchema compiles', () => {
  assert.doesNotThrow(() => createArgsValidator(TOOL_SCHEMAS));
});

test('valid arguments pass', () => {
  assert.doesNotThrow(() => validate('execute', validExecute()));
  assert.doesNotThrow(() => validate('basketCapabilities', {}));
});

test('missing top-level field is named', () => {
  const { from: _omit, ...args } = validExecute();
  assert.throws(() => validate('execute', args), /Invalid arguments for execute: from is required/);
});

test('missing nested field names its path', () => {
  const args = validExecute();
  delete (args.from as Partial<typeof args.from>).chainId;
  assert.throws(() => validate('execute', args), /\/from\/chainId is required/);
});

test('enum failure lists allowed values', () => {
  assert.throws(
    () => validate('execute', { ...validExecute(), urgency: 'asap' }),
    /\/urgency must be one of \["fast","normal","patient"\]/,
  );
});

test('wrong type is rejected, not coerced', () => {
  const args = validExecute();
  (args.from as Record<string, unknown>).chainId = '1';
  assert.throws(() => validate('execute', args), /\/from\/chainId must be integer/);
});

test('all problems are reported at once', () => {
  assert.throws(() => validate('status', { intentId: 'nope', }), /\/intentId must match/);
  assert.throws(() => validate('execute', {}), /from is required; to is required; wallet is required/);
});

test('schema defaults are not injected into arguments', () => {
  // A default slippageBps would make cross-chain execute throw.
  const args = validExecute();
  validate('execute', args);
  assert.equal('slippageBps' in args, false);
  assert.equal('urgency' in args, false);
});
