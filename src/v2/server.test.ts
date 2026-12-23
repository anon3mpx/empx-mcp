import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createEmpxMcpServer } from '../mcp/server.js';
import { testConfig } from '../test/testUtils.js';
import { TOOLSETS, parseToolsets } from '../config/toolsets.js';
import { planStore } from './domain/planStore.js';
import { samplePlan, wireOffer, SENDER } from './testFixtures.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  planStore.clear();
});

async function connect(config: ReturnType<typeof testConfig>): Promise<Client> {
  const server = createEmpxMcpServer(config);
  const client = new Client({ name: 'test', version: '0.0.0' });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(s), client.connect(c)]);
  await client.listTools();
  return client;
}
const v2 = () => testConfig({ v2BaseUrl: 'https://v2.example', maxTier: 2 });

test('the V2 tools are listed with annotations; ramp and ops need an opt-in', async () => {
  const names = (await (await connect(v2())).listTools()).tools.map((t) => t.name);
  const optional: readonly string[] = [...TOOLSETS.ramp, ...TOOLSETS.ops];
  for (const t of [...TOOLSETS.swap, ...TOOLSETS.basket, ...TOOLSETS.journey])
    assert.ok(names.includes(t), `${t} listed`);
  for (const t of optional) assert.equal(names.includes(t), false, `${t} needs explicit opt-in`);
  for (const t of [
    'submitSolanaTransaction',
    'commitTransferWithGas',
    'compositionStatus',
    'scanBalances',
    'quoteLiquidation',
    'corridors',
  ])
    assert.ok(names.includes(t));
  const all = (
    await (
      await connect({ ...v2(), toolsets: parseToolsets('swap,basket,journey,wallet,discovery,ramp,ops') })
    ).listTools()
  ).tools.map((t) => t.name);
  for (const t of optional) assert.ok(all.includes(t), `${t} listed with opt-in`);
  const commit = (await (await connect(v2())).listTools()).tools.find((t) => t.name === 'commitTransfer');
  assert.equal(commit?.annotations?.readOnlyHint, false);
  assert.equal(commit?.annotations?.idempotentHint, true);
});

test('quoteTransfer through the MCP client returns structured content with the journey', async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ plans: [wireOffer(samplePlan())] }), { status: 200 })) as typeof fetch;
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
  const sc = r.structuredContent as {
    planId: string;
    journey: { minimumOutput: unknown; slippage: { origin: string } };
  };
  assert.match(sc.planId, /^pl_/);
  assert.equal(sc.journey.slippage.origin, 'default');
});

test('a V2 API error reaches the agent in the V2 shape, with details and recovery text', async () => {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ error: { code: 'SCOPE_MISSING', message: 'missing crosschain:quote', retryable: false } }),
      { status: 403 },
    )) as typeof fetch;
  const client = await connect(v2());
  const r = await client.callTool({
    name: 'quoteTransfer',
    arguments: {
      from: { chainId: 8453, token: 'NATIVE', amount: '1', decimals: 18 },
      to: { chainId: 10, token: 'NATIVE' },
      sender: SENDER,
    },
  });
  assert.equal(r.isError, true);
  const body = JSON.parse((r.content as Array<{ text: string }>)[0]!.text).error;
  assert.equal(body.code, 'SCOPE_MISSING');
  assert.equal(body.retryable, false);
  assert.equal(body.httpStatus, 403);
  assert.match(body.hint, /crosschain:wallet/);
});

// ── Part 2: gating, resources, instructions, prompts ────────────────────────
import { TOOL_SCHEMAS } from '../mcp/toolSchemas.js';
import { PROMPTS } from '../mcp/prompts.js';
import { buildV2ServerInstructions, V2_SERVER_INSTRUCTIONS, V2_AUTONOMOUS_INSTRUCTIONS } from './instructions.js';
import { enabledToolNames } from '../config/toolsets.js';
import { installV2Fetch } from '../tools/v2/v2TestHarness.js';

const names = async (c: ReturnType<typeof testConfig>) =>
  (await (await connect(c)).listTools()).tools.map((t) => t.name);
const v2Auto = () => testConfig({ v2BaseUrl: 'https://v2.example', maxTier: 2, executionMode: 'autonomous' });

test('the removed V1 and Partner API tools are not tools any more', async () => {
  const client = await connect(v2());
  const listed = (await client.listTools()).tools.map((t) => t.name);
  for (const t of [
    'quote',
    'simulate',
    'status',
    'basket',
    'multiswap',
    'executeBasket',
    'submitIntentAction',
    'execute',
  ]) {
    assert.equal(t in TOOL_SCHEMAS, false, `${t} has no schema`);
    assert.equal(listed.includes(t), false, `${t} not listed`);
  }
  const r = await client.callTool({ name: 'status', arguments: { intentId: `0x${'ab'.repeat(32)}` } });
  assert.equal(r.isError, true);
  assert.equal(JSON.parse((r.content as Array<{ text: string }>)[0]!.text).error.code, 'UNKNOWN_TOOL');
});

test('every new V2 tool carries annotations that match what it does', async () => {
  const tools = (await (await connect(v2())).listTools()).tools;
  const get = (n: string) => tools.find((t) => t.name === n)!.annotations!;
  for (const n of ['meshCoverage', 'journeyPlan', 'journeyStatus', 'basketLegSteps', 'basketProgress']) {
    assert.equal(get(n).readOnlyHint, true, `${n} read-only`);
  }
  for (const n of [
    'journeyCommit',
    'journeyAdvance',
    'journeyRestartQuote',
    'journeyAcceptNewTerms',
    'planBasket',
    'beginBasket',
    'commitBasketLeg',
    'requoteBasketLeg',
    'cancelBasket',
  ]) {
    assert.equal(get(n).readOnlyHint, false, `${n} not read-only`);
  }
  assert.equal(get('cancelBasket').destructiveHint, true);
  assert.equal(get('commitBasketLeg').idempotentHint, true);
});

test('EMPX_READ_ONLY drops every V2 tool that writes', async () => {
  const ro = await names(testConfig({ v2BaseUrl: 'https://v2.example', maxTier: 2, readOnly: true }));
  for (const t of ['commitTransfer', 'journeyCommit', 'beginBasket', 'cancelBasket'])
    assert.equal(ro.includes(t), false, `${t} dropped`);
  for (const t of ['quoteTransfer', 'meshCoverage', 'journeyPlan', 'basketProgress'])
    assert.ok(ro.includes(t), `${t} kept`);
});

test('empx://mesh is a resource served by meshCoverage', async () => {
  const view = {
    status: 'unconfigured',
    reason: 'mesh_coverage_unconfigured',
    mode: 'enforced',
    claim: 'unconfigured',
    membershipRevision: null,
    generatedAt: null,
    counts: { total: 0, direct: 0, reachable: 0, journey: 0, blocked: 0, candidate: 0 },
    blockedByReason: {},
    fullDirectComplete: false,
    fullJourneyComplete: false,
    releaseSlice: null,
    pairs: [],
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
  } finally {
    h.restore();
  }
});

test('the server hands each mode its own instructions', async () => {
  const cfg = v2();
  const enabled = enabledToolNames(cfg, Object.keys(TOOL_SCHEMAS));
  assert.equal((await connect(cfg)).getInstructions(), buildV2ServerInstructions(enabled));
  assert.equal((await connect(v2Auto())).getInstructions(), V2_AUTONOMOUS_INSTRUCTIONS);
});

test('prompts: wallet mode shows the V2 flows, autonomous mode its own', async () => {
  const p2 = (await (await connect(v2())).listPrompts()).prompts.map((p) => p.name).sort();
  assert.deepEqual(p2, ['v2_basket', 'v2_journey', 'v2_track', 'v2_transfer']);
  const auto = (await (await connect(v2Auto())).listPrompts()).prompts.map((p) => p.name).sort();
  assert.deepEqual(auto, ['v2_autonomous_swap', 'v2_track']);
  for (const p of Object.values(PROMPTS).filter((x) => x.name.startsWith('v2_'))) {
    for (const t of p.tools) assert.ok(t in TOOL_SCHEMAS, `${p.name} depends on ${t}`);
  }
  const withRamp = (
    await (await connect({ ...v2(), toolsets: parseToolsets('ramp,swap,discovery') })).listPrompts()
  ).prompts.map((p) => p.name);
  assert.ok(withRamp.includes('v2_ramp'));
});

test('the instructions describe the V2 same-chain swap and never name the removed execute tool', () => {
  for (const text of [V2_SERVER_INSTRUCTIONS, V2_AUTONOMOUS_INSTRUCTIONS]) {
    assert.doesNotMatch(text, /\bexecute\b(?!AndSend)/);
  }
  assert.match(V2_AUTONOMOUS_INSTRUCTIONS, /quotes the swap on the V2 API/);
  assert.match(V2_AUTONOMOUS_INSTRUCTIONS, /NO_AUTONOMOUS_ROUTE/);
  assert.match(V2_AUTONOMOUS_INSTRUCTIONS, /NATIVE_INPUT_UNSUPPORTED/);
  assert.match(V2_SERVER_INSTRUCTIONS, /same-chain swap[^.]*quoteTransfer/i);
  assert.match(V2_SERVER_INSTRUCTIONS, /planBasket/);
});

test('commitTransfer attaches a resource_link and server instances isolate PlanStore', async () => {
  const plan = samplePlan();
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/v2/quote')) {
      return new Response(JSON.stringify({ plans: [wireOffer(plan)] }), { status: 200 });
    }
    return new Response(JSON.stringify({ intentId: 'in_link_1', kind: 'contract', replayed: false }), { status: 201 });
  }) as typeof fetch;

  const clientA = await connect(v2());
  const clientB = await connect(v2());

  const quote = await clientA.callTool({
    name: 'quoteTransfer',
    arguments: {
      from: { chainId: 8453, token: '0x833589fCd6eDb6E08f4C7C32D4f71b54bdA02913', amount: '100000000', decimals: 6 },
      to: { chainId: 10, token: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85' },
      sender: SENDER,
    },
  });
  const planId = (quote.structuredContent as { planId: string }).planId;

  // Server B must NOT see Server A's stored plan.
  const wrongServer = await clientB.callTool({ name: 'commitTransfer', arguments: { planId } });
  assert.equal(wrongServer.isError, true);
  assert.equal(JSON.parse((wrongServer.content as Array<{ text: string }>)[0]!.text).error.code, 'UNKNOWN_PLAN');

  // Server A commits its own plan and gets a resource_link to empx://transfers/in_link_1.
  const commit = await clientA.callTool({ name: 'commitTransfer', arguments: { planId } });
  assert.equal(commit.isError, undefined);
  const blocks = commit.content as Array<{ type: string; uri?: string }>;
  const link = blocks.find((b) => b.type === 'resource_link');
  assert.ok(link, 'commitTransfer should include a resource_link block');
  assert.equal(link.uri, 'empx://transfers/in_link_1');
});
