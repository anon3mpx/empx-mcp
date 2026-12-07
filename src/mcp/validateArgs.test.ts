import assert from 'node:assert/strict';
import test from 'node:test';

import { TOOL_SCHEMAS } from './toolSchemas.js';
import { createArgsValidator } from './validateArgs.js';

const validate = createArgsValidator(TOOL_SCHEMAS);

const validSend = () => ({
  from: { chainId: 8453, token: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', amount: '1000000' },
  to: { chainId: 8453, token: 'NATIVE' },
  idempotencyKey: 'k1',
  slippageBps: 50,
});

test('every tool inputSchema compiles', () => {
  assert.doesNotThrow(() => createArgsValidator(TOOL_SCHEMAS));
});

test('valid arguments pass', () => {
  assert.doesNotThrow(() => validate('executeAndSend', validSend()));
  assert.doesNotThrow(() => validate('listChains', {}));
});

test('missing top-level field is named', () => {
  const { from: _omit, ...args } = validSend();
  assert.throws(() => validate('executeAndSend', args), /Invalid arguments for executeAndSend: from is required/);
});

test('missing nested field names its path', () => {
  const args = validSend();
  delete (args.from as Partial<typeof args.from>).chainId;
  assert.throws(() => validate('executeAndSend', args), /\/from\/chainId is required/);
});

test('enum failure lists allowed values', () => {
  assert.throws(
    () => validate('prepareWalletSwap', { approvalMode: 'forever' }),
    /\/approvalMode must be one of \["exact","unlimited"\]/,
  );
});

test('wrong type is rejected, not coerced', () => {
  const args = validSend();
  (args.from as Record<string, unknown>).chainId = '1';
  assert.throws(() => validate('executeAndSend', args), /\/from\/chainId must be integer/);
});

test('all problems are reported at once', () => {
  assert.throws(
    () => validate('executeAndSend', {}),
    /from is required; to is required; idempotencyKey is required; slippageBps is required/,
  );
});

test('schema defaults are not injected into arguments', () => {
  // A default slippageBps would hide that the caller never chose one.
  const args = {
    from: { chainId: 8453, token: 'NATIVE', amount: '1', decimals: 18 },
    to: { chainId: 10, token: 'NATIVE' },
    sender: '0x1111111111111111111111111111111111111111',
  };
  validate('quoteTransfer', args);
  assert.equal('slippageBps' in args, false);
});
