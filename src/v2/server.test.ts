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

// ── Part 2: mode gating, resources, instructions, prompts ───────────────────
import { V1_ONLY_TOOLS } from '../toolsets.js';
import { TOOL_SCHEMAS } from '../toolSchemas.js';
import { PROMPTS } from '../prompts.js';
import { V2_SERVER_INSTRUCTIONS, V2_AUTONOMOUS_INSTRUCTIONS } from './instructions.js';
import { installV2Fetch } from '../tools/v2TestHarness.js';

const names = async (c: ReturnType<typeof testConfig>) => (await (await connect(c)).listTools()).tools.map((t) => t.name);
const v2Auto = () => testConfig({ apiMode: 'v2', v2BaseUrl: 'https://v2.example', maxTier: 2, executionMode: 'autonomous' });

test('v1-only and v2-only tool sets are disjoint and every name is a real tool', () => {
  for (const t of V1_ONLY_TOOLS) assert.ok(t in TOOL_SCHEMAS, `${t} exists`);
  for (const t of V2_ONLY_TOOLS) assert.ok(t in TOOL_SCHEMAS, `${t} exists`);
  assert.deepEqual(V1_ONLY_TOOLS.filter((t) => V2_ONLY_TOOLS.includes(t)), []);
});

test('v2 mode hides the V1-only tools; v1 mode still lists all of them', async () => {
  const inV2 = await names(v2());
  for (const t of V1_ONLY_TOOLS) assert.equal(inV2.includes(t), false, `${t} hidden in v2`);
  const inV1 = await names(testConfig());
  for (const t of V1_ONLY_TOOLS.filter((t) => t !== 'confirmSubmitted')) assert.ok(inV1.includes(t), `${t} listed in v1`);
  // same-chain tools are in both modes
  for (const t of ['execute', 'findTokens', 'listChains', 'prepareWalletSwap']) {
    assert.ok(inV2.includes(t) && inV1.includes(t), `${t} in both`);
  }
});

test('calling a V1-only tool in v2 mode is a typed refusal that names its replacement', async () => {
  const client = await connect(v2());
  const r = await client.callTool({ name: 'status', arguments: { intentId: `0x${'ab'.repeat(32)}` } });
  assert.equal(r.isError, true);
  const body = JSON.parse((r.content as Array<{ text: string }>)[0]!.text).error;
  assert.equal(body.code, 'V1_ONLY_TOOL');
  assert.equal(body.retryable, false);
  assert.match(body.hint, /transferStatus/);
});

test('every new V2 tool carries annotations that match what it does', async () => {
  const tools = (await (await connect(v2())).listTools()).tools;
  const get = (n: string) => tools.find((t) => t.name === n)!.annotations!;
  for (const n of ['meshCoverage', 'journeyPlan', 'journeyStatus', 'basketLegSteps', 'basketProgress']) {
    assert.equal(get(n).readOnlyHint, true, `${n} read-only`);
  }
  for (const n of ['journeyCommit', 'journeyAdvance', 'journeyRestartQuote', 'journeyAcceptNewTerms', 'planBasket', 'beginBasket', 'commitBasketLeg', 'requoteBasketLeg', 'cancelBasket']) {
    assert.equal(get(n).readOnlyHint, false, `${n} not read-only`);
  }
  assert.equal(get('cancelBasket').destructiveHint, true);
  assert.equal(get('commitBasketLeg').idempotentHint, true);
});

test('EMPX_READ_ONLY in v2 drops every V2 tool that writes', async () => {
  const ro = await names(testConfig({ apiMode: 'v2', v2BaseUrl: 'https://v2.example', maxTier: 2, readOnly: true }));
  for (const t of ['commitTransfer', 'journeyCommit', 'beginBasket', 'cancelBasket']) assert.equal(ro.includes(t), false, `${t} dropped`);
  for (const t of ['quoteTransfer', 'meshCoverage', 'journeyPlan', 'basketProgress']) assert.ok(ro.includes(t), `${t} kept`);
});

test('empx://mesh is a v2 resource served by meshCoverage; v1 has no such resource', async () => {
  const view = {
    status: 'unconfigured', reason: 'mesh_coverage_unconfigured', mode: 'enforced', claim: 'unconfigured', membershipRevision: null,
    generatedAt: null, counts: { total: 0, direct: 0, reachable: 0, journey: 0, blocked: 0, candidate: 0 }, blockedByReason: {},
    fullDirectComplete: false, fullJourneyComplete: false, releaseSlice: null, pairs: [],
  };
  const h = installV2Fetch({ 'GET /v2/capabilities/mesh': { body: view } });
  try {
    const client = await connect(v2());
    assert.ok((await client.listResources()).resources.some((r) => r.uri === 'empx://mesh'));
    const read = await client.readResource({ uri: 'empx://mesh' });
    const body = JSON.parse((read.contents[0] as { text: string }).text);
    assert.equal(body.anyToAny, false);
    assert.match(body.statement, /no mesh coverage source/);
    const t = (await client.listResourceTemplates()).resourceTemplates.map((x) => x.uriTemplate);
    assert.ok(t.includes('empx://transfers/{intentId}') && t.includes('empx://baskets/{basketId}'));
    assert.equal(t.includes('empx://intents/{intentId}'), false);

    const v1 = await connect(testConfig());
    assert.equal((await v1.listResources()).resources.some((r) => r.uri === 'empx://mesh'), false);
    await assert.rejects(v1.readResource({ uri: 'empx://mesh' }), /not found/i);
  } finally { h.restore(); }
});

test('v2 instructions only mention tools that exist, and say what V2 needs said', () => {
  const nonTools = new Set([
    'intentId', 'txHash', 'planId', 'minimumOutput', 'nextAction', 'expectedVersion', 'basketId', 'idempotencyKey',
    'executionPlan', 'slippageBps', 'nextStep',
  ]);
  for (const text of [V2_SERVER_INSTRUCTIONS, V2_AUTONOMOUS_INSTRUCTIONS]) {
    for (const word of new Set(text.match(/\b[a-z][a-zA-Z0-9]*[A-Z][a-zA-Z0-9]*\b/g) ?? [])) {
      if (nonTools.has(word)) continue;
      assert.ok(word in TOOL_SCHEMAS, `v2 instructions mention ${word}, which is not a tool`);
    }
  }
  assert.match(V2_SERVER_INSTRUCTIONS, /not atomic/i);
  assert.match(V2_SERVER_INSTRUCTIONS, /TWO orders|two separate orders|two signatures/i);
  assert.match(V2_SERVER_INSTRUCTIONS, /not enforced by EMPX; a stolen agent key can spend regardless/);
  assert.match(V2_AUTONOMOUS_INSTRUCTIONS, /not enforced by EMPX; a stolen agent key can spend regardless/);
  assert.match(V2_AUTONOMOUS_INSTRUCTIONS, /REFUSED/);
  assert.match(V2_AUTONOMOUS_INSTRUCTIONS, /explicit slippageBps/);
});

test('the server hands each mode its own instructions', async () => {
  assert.equal((await connect(v2())).getInstructions(), V2_SERVER_INSTRUCTIONS);
  assert.equal((await connect(v2Auto())).getInstructions(), V2_AUTONOMOUS_INSTRUCTIONS);
});

test('prompts: v2 shows the v2 flows and none of the v1 ones; v1 shows no v2 prompt', async () => {
  const p2 = (await (await connect(v2())).listPrompts()).prompts.map((p) => p.name).sort();
  assert.deepEqual(p2, ['v2_basket', 'v2_journey', 'v2_track', 'v2_transfer']);
  const p1 = (await (await connect(testConfig())).listPrompts()).prompts.map((p) => p.name);
  assert.equal(p1.some((n) => n.startsWith('v2_')), false);
  const auto = (await (await connect(v2Auto())).listPrompts()).prompts.map((p) => p.name).sort();
  assert.deepEqual(auto, ['v2_autonomous_swap', 'v2_track']);
  for (const p of Object.values(PROMPTS).filter((x) => x.name.startsWith('v2_'))) {
    for (const t of p.tools) assert.ok(t in TOOL_SCHEMAS, `${p.name} depends on ${t}`);
  }
});

test('the v2 transfer prompt tells the model never to invent a slippage number', async () => {
  const client = await connect(v2());
  const got = await client.getPrompt({
    name: 'v2_transfer',
    arguments: { fromAsset: 'USDC', amount: '10', toAsset: 'ETH', wallet: SENDER },
  });
  const text = (got.messages[0]!.content as { text: string }).text;
  assert.match(text, /omit it/);
  assert.match(text, /never unlimited/);
  assert.doesNotMatch(text, /slippageBps \d/);
});
