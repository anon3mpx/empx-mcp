import assert from 'node:assert/strict';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createEmpxMcpServer, withDeadline, HANDLERS } from '../mcp/server.js';
import { RequestCancelledError, RequestTimeoutError } from './httpTransport.js';
import { loadConfig, DEFAULT_TOOL_TIMEOUT_MS } from '../config/config.js';
import { testConfig } from '../test/testUtils.js';

const never = () => new Promise<never>(() => {});

test('withDeadline passes results and errors through', async () => {
  assert.equal(await withDeadline(Promise.resolve(7), 1000, 't'), 7);
  await assert.rejects(withDeadline(Promise.reject(new Error('boom')), 1000, 't'), /boom/);
});

test('withDeadline times out with a classified error', async () => {
  await assert.rejects(withDeadline(never(), 10, 'findTokens'), (err: unknown) => {
    assert.ok(err instanceof RequestTimeoutError);
    assert.match(err.message, /findTokens did not finish within 10ms/);
    return true;
  });
});

test('withDeadline stops waiting when the client cancels', async () => {
  const ctrl = new AbortController();
  const pending = withDeadline(never(), 10_000, 'findTokens', ctrl.signal);
  ctrl.abort();
  await assert.rejects(pending, (err: unknown) => err instanceof RequestCancelledError);
  await assert.rejects(
    withDeadline(never(), 10_000, 'x', AbortSignal.abort()),
    (err: unknown) => err instanceof RequestCancelledError,
  );
});

test('EMPX_TOOL_TIMEOUT_MS is read and validated', () => {
  const env = {
    EMPX_API_KEY: 'k',
    EMPX_RPC_MODE: 'private',
    EMPX_RPC_URL: 'http://rpc',
    EMPX_V2_API_URL: 'https://v2.example',
    EMPX_MAX_TIER: '2',
  };
  assert.equal(loadConfig(env).toolTimeoutMs, DEFAULT_TOOL_TIMEOUT_MS);
  assert.equal(loadConfig({ ...env, EMPX_TOOL_TIMEOUT_MS: '5000' }).toolTimeoutMs, 5000);
  assert.throws(() => loadConfig({ ...env, EMPX_TOOL_TIMEOUT_MS: '0' }), /EMPX_TOOL_TIMEOUT_MS/);
});

test('a local tool that never returns gives a retryable TIMEOUT instead of hanging', async () => {
  // Stand-in for an ethers call on a hung public RPC (seen live with
  // findTokens). A real hung provider cannot be used here: ethers keeps
  // retrying in the background after the deadline, which is fine in the
  // long-lived server but would keep the test process from exiting.
  const original = HANDLERS.getTokenDecimals;
  HANDLERS.getTokenDecimals = () => never();
  try {
    const server = createEmpxMcpServer(testConfig({ toolTimeoutMs: 50 }));
    const client = new Client({ name: 't', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);

    const result = await client.callTool({
      name: 'getTokenDecimals',
      arguments: { chainId: 8453, tokenAddress: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' },
    });
    assert.equal(result.isError, true, JSON.stringify(result.content));
    const error = JSON.parse((result.content as Array<{ text: string }>)[0].text).error;
    assert.deepEqual([error.code, error.retryable], ['TIMEOUT', true]);
    assert.match(error.message, /EMPX_TOOL_TIMEOUT_MS/);
  } finally {
    HANDLERS.getTokenDecimals = original;
  }
});

test('HTTP-backed tools are not wrapped a second time', async () => {
  const original = HANDLERS.quoteTransfer;
  HANDLERS.quoteTransfer = async () => {
    await new Promise((r) => setTimeout(r, 120));
    return {};
  };
  try {
    const server = createEmpxMcpServer(testConfig({ toolTimeoutMs: 20 }));
    const client = new Client({ name: 't', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const result = await client.callTool({
      name: 'quoteTransfer',
      arguments: {
        from: { chainId: 8453, token: 'NATIVE', amount: '1', decimals: 18 },
        to: { chainId: 10, token: 'NATIVE' },
        sender: '0x1111111111111111111111111111111111111111',
      },
    });
    assert.notEqual(result.isError, true, 'quoteTransfer relies on the per-request HTTP deadline instead');
  } finally {
    HANDLERS.quoteTransfer = original;
  }
});
