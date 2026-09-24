import assert from 'node:assert/strict';
import test from 'node:test';

import { buildIntentActionMessage, handleSubmitIntentAction } from './intentActions.js';
import { installFetchRecorder, testConfig } from '../testUtils.js';

test('buildIntentActionMessage checksums a lowercase wallet via getAddress', () => {
  const message = buildIntentActionMessage('submitted', {
    intentId: `0x${'ab'.repeat(32)}`,
    userAddress: '0x54959ddd71859e3ea324bed6fb85c9a644d91af1',
    timestamp: 1700000000000,
    nonce: '0xdead',
    srcTxHash: `0x${'11'.repeat(32)}`,
  });
  assert.match(message, /wallet:0x54959Ddd71859e3EA324beD6fb85C9a644D91aF1/);
  assert.doesNotMatch(message, /wallet:0x54959ddd71859e3ea324bed6fb85c9a644d91af1/);
});

test('submitIntentAction posts to public StatusAPI, not /partner/v1', async () => {
  const calls = installFetchRecorder();
  const intentId = `0x${'ab'.repeat(32)}`;

  await handleSubmitIntentAction(testConfig(), {
    action: 'submitted',
    intentId,
    userAddress: '0x54959Ddd71859e3EA324beD6fb85C9a644D91aF1',
    signature: '0xsig',
    timestamp: 1700000000000,
    nonce: '0xdead',
    srcTxHash: `0x${'11'.repeat(32)}`,
  });

  assert.equal(calls[0]?.url, `https://partners.example/intent/${intentId}/submitted`);
  assert.equal((calls[0]?.init?.headers as Record<string, string>)['x-api-key'], undefined);
});
