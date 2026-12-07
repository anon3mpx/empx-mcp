import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createEmpxMcpServer } from '../mcp/server.js';
import { testConfig } from '../test/testUtils.js';
import { samplePlan, wireOffer, SENDER } from './testFixtures.js';
import { planStore } from './domain/planStore.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  planStore.clear();
});

function sseResponse(events: unknown[], headers: Record<string, string> = {}): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const ev of events) {
        controller.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', ...headers },
  });
}

async function connect() {
  const server = createEmpxMcpServer(testConfig({ v2BaseUrl: 'https://v2.example', maxTier: 2 }));
  const client = new Client({ name: 'test', version: '0.0.0' });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(s), client.connect(c)]);
  await client.listTools();
  return client;
}

const INTENT_ID = `0x${'ab'.repeat(32)}`;

test('transferStatus with wait:true streams SSE status updates as MCP progress notifications', async () => {
  let seenAccept = '';
  const terminal = {
    intentId: INTENT_ID,
    status: 'delivered',
    kind: 'provider-direct',
    rail: 'cctp',
    deliveredAmount: '99500000',
    deliveredAsset: 'eip155:10/erc20:0x0b2c639c533813f4aa9d7837caf62653d097ff85',
    claim: null,
    transactions: [{ kind: 'source', chain: 'eip155:8453', txHash: `0x${'11'.repeat(32)}` }],
    nextSteps: [],
    anomalies: [],
    conflicts: [],
    guarantee: { tier: 1 },
    expiresAt: Math.floor(Date.now() / 1000) + 600,
  };
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    seenAccept = String((init?.headers as Record<string, string>)?.accept ?? '');
    return sseResponse([
      { type: 'status', status: 'submitted' },
      { type: 'ping', at: 1 },
      { type: 'status', status: 'in_flight' },
      { type: 'result', ...terminal },
    ]);
  }) as typeof fetch;

  const client = await connect();
  const updates: Array<{ progress: number; message?: string }> = [];
  const res = await client.callTool(
    { name: 'transferStatus', arguments: { intentId: INTENT_ID, wait: true } },
    undefined,
    { onprogress: (p) => updates.push({ progress: p.progress, message: p.message }) },
  );
  assert.equal(res.isError, undefined);
  assert.match(seenAccept, /text\/event-stream/);
  assert.equal(updates.length, 2);
  assert.equal(updates[0]?.message, 'Transfer status: submitted');
  assert.equal(updates[1]?.message, 'Transfer status: in_flight');
  const body = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
  assert.equal(body.status, 'delivered');
});

test('journeyPlan streams SSE partial snapshots when the client requests progress and falls back to JSON', async () => {
  let seenAccept = '';
  const plan = samplePlan();
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    seenAccept = String((init?.headers as Record<string, string>)?.accept ?? '');
    return sseResponse([
      { type: 'partial', quote: { plans: [] } },
      { type: 'result', kind: 'direct', quote: { plans: [wireOffer(plan)] } },
    ]);
  }) as typeof fetch;

  const client = await connect();
  const updates: number[] = [];
  const res = await client.callTool(
    {
      name: 'journeyPlan',
      arguments: {
        from: { chainId: 8453, token: '0x833589fCd6eDb6E08f4C7C32D4f71b54bdA02913', amount: '100000000', decimals: 6 },
        to: { chainId: 10, token: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85' },
        sender: SENDER,
      },
    },
    undefined,
    { onprogress: (p) => updates.push(p.progress) },
  );
  assert.equal(res.isError, undefined);
  assert.match(seenAccept, /text\/event-stream/);
  assert.deepEqual(updates, [1]);
});

test('SSE error event maps to a structured V2 API error', async () => {
  globalThis.fetch = (async () =>
    sseResponse([
      { type: 'error', status: 404, error: { code: 'NOT_FOUND', message: 'no such intent', retryable: false } },
    ])) as typeof fetch;

  const client = await connect();
  const res = await client.callTool({ name: 'transferStatus', arguments: { intentId: INTENT_ID, wait: true } });
  assert.equal(res.isError, true);
  const err = JSON.parse((res.content as Array<{ text: string }>)[0]!.text).error;
  assert.equal(err.code, 'NOT_FOUND');
  assert.equal(err.httpStatus, 404);
});
