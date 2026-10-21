import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createEmpxMcpServer } from '../server.js';
import { testConfig } from '../testUtils.js';
import { V2_ONLY_TOOLS } from '../toolsets.js';
import { planStore } from './planStore.js';
import { samplePlan, wireOffer, SENDER } from './testFixtures.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; planStore.clear(); });

async function connect(config: ReturnType<typeof testConfig>): Promise<Client> {
  const server = createEmpxMcpServer(config);
  const client = new Client({ name: 'test', version: '0.0.0' });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(s), client.connect(c)]);
  await client.listTools();
  return client;
}
const v2 = () => testConfig({ apiMode: 'v2', v2BaseUrl: 'https://v2.example', maxTier: 2 });

test('v2 mode lists the V2 tools with annotations; v1 mode does not', async () => {
  const names = (await (await connect(v2())).listTools()).tools.map((t) => t.name);
  for (const t of V2_ONLY_TOOLS) assert.ok(names.includes(t), `${t} listed in v2`);
  const v1 = (await (await connect(testConfig())).listTools()).tools.map((t) => t.name);
  for (const t of V2_ONLY_TOOLS) assert.equal(v1.includes(t), false, `${t} hidden in v1`);
  const commit = (await (await connect(v2())).listTools()).tools.find((t) => t.name === 'commitTransfer');
  assert.equal(commit?.annotations?.readOnlyHint, false);
  assert.equal(commit?.annotations?.idempotentHint, true);
});

test('quoteTransfer through the MCP client returns structured content with the journey', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ plans: [wireOffer(samplePlan())] }), { status: 200 })) as typeof fetch;
  const client = await connect(v2());
  const r = await client.callTool({
    name: 'quoteTransfer',
    arguments: {
      from: { chainId: 8453, token: '0x833589fCd6eDb6E08f4C7C32D4f71b54bdA02913', amount: '100000000', decimals: 6 },
      to: { chainId: 10, token: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85' },
      sender: SENDER,
    },
  });
  assert.equal(r.isError, undefined);
  const sc = r.structuredContent as { planId: string; journey: { minimumOutput: unknown; slippage: { origin: string } } };
  assert.match(sc.planId, /^pl_/);
  assert.equal(sc.journey.slippage.origin, 'default');
});

test('a V2 tool is refused as disabled in v1 mode', async () => {
  const client = await connect(testConfig());
  const r = await client.callTool({ name: 'quoteTransfer', arguments: {} });
  assert.equal(r.isError, true);
  assert.match((r.content as Array<{ text: string }>)[0]!.text, /TOOL_DISABLED/);
});

test('a V2 API error reaches the agent in the V2 shape, with details and recovery text', async () => {
  globalThis.fetch = (async () => new Response(
    JSON.stringify({ error: { code: 'SCOPE_MISSING', message: 'missing crosschain:quote', retryable: false } }),
    { status: 403 },
  )) as typeof fetch;
  const client = await connect(v2());
  const r = await client.callTool({
    name: 'quoteTransfer',
    arguments: {
      from: { chainId: 8453, token: 'NATIVE', amount: '1', decimals: 18 },
      to: { chainId: 10, token: 'NATIVE' }, sender: SENDER,
    },
  });
  assert.equal(r.isError, true);
  const body = JSON.parse((r.content as Array<{ text: string }>)[0]!.text).error;
  assert.equal(body.code, 'SCOPE_MISSING');
  assert.equal(body.retryable, false);
  assert.equal(body.httpStatus, 403);
  assert.match(body.hint, /crosschain:wallet/);
});
