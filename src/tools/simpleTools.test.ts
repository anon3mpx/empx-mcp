import assert from 'node:assert/strict';
import test from 'node:test';

import { handleSimulate } from './simpleTools.js';
import { installFetchRecorder, testConfig } from '../testUtils.js';

test('simulate forwards EMPX_AGENT_ID in the Partner API body for read-only policy checks', async () => {
  const calls = installFetchRecorder();

  await handleSimulate(testConfig({ agentId: 'agent-1' }), {
    from: { chainId: 8453, token: '0x1111111111111111111111111111111111111111', amount: '1000000' },
    to: { chainId: 42161, token: '0x2222222222222222222222222222222222222222' },
    wallet: '0x3333333333333333333333333333333333333333',
  });

  assert.equal(calls[0]?.url, 'https://partners.example/partner/v1/simulate');
  assert.equal(calls[0]?.body?.agentId, 'agent-1');
});
