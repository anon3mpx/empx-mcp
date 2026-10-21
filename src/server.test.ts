import assert from 'node:assert/strict';
import test from 'node:test';

import { TOOL_SCHEMAS } from './toolSchemas.js';
import { V2_ONLY_TOOLS } from './toolsets.js';

test('active MCP tool surface includes getPositions', () => {
  assert.equal(Object.prototype.hasOwnProperty.call(TOOL_SCHEMAS, 'getPositions'), true);
});

test('active MCP tool surface includes production basket lifecycle tools', () => {
  for (const name of [
    'basketCapabilities',
    'basketStatus',
    'basketLegSubmitted',
    'basketLegRetry',
    'executeBasket',
  ]) {
    assert.equal(Object.prototype.hasOwnProperty.call(TOOL_SCHEMAS, name), true, `${name} should be exposed`);
  }
});

// ── End to end through a real MCP client ──────────────────────────────────
// The SDK Client parses tools/list with its own schemas and validates
// structuredContent against each tool's outputSchema, so these catch wire
// problems the unit tests cannot.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createEmpxMcpServer } from './server.js';
import { SERVER_INSTRUCTIONS, AUTONOMOUS_INSTRUCTIONS } from './instructions.js';
import { installFetchRecorder, testConfig } from './testUtils.js';
import { PROMPTS } from './prompts.js';
import { parseToolsets } from './toolsets.js';

async function connect(config = testConfig()): Promise<Client> {
  const server = createEmpxMcpServer(config);
  const client = new Client({ name: 'test', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  // The client only validates structuredContent for tools it has listed, and
  // real hosts always list first.
  await client.listTools();
  return client;
}

const WALLET = '0x1111111111111111111111111111111111111111';
const INTENT_ID = `0x${'ab'.repeat(32)}`;

test('initialize returns server instructions', async () => {
  const client = await connect();
  assert.equal(client.getInstructions(), SERVER_INSTRUCTIONS);
});

test('instructions only mention tools that exist', () => {
  const mentioned = SERVER_INSTRUCTIONS.match(/\b[a-z][a-zA-Z0-9]*[A-Z][a-zA-Z0-9]*\b/g) ?? [];
  const nonTools = new Set([
    'intentId', 'srcTxHash', 'canRequestRefund', 'basketId', 'idempotencyKey', 'executionPlan',
    'walletSendCalls', 'nextStep',
  ]);
  const autonomous = AUTONOMOUS_INSTRUCTIONS.match(/\b[a-z][a-zA-Z0-9]*[A-Z][a-zA-Z0-9]*\b/g) ?? [];
  for (const word of new Set([...mentioned, ...autonomous])) {
    if (nonTools.has(word)) continue;
    assert.ok(word in TOOL_SCHEMAS, `instructions mention ${word}, which is not a tool`);
  }
  for (const tool of ['execute', 'quote', 'simulate', 'status', 'basket', 'multiswap']) {
    assert.ok(tool in TOOL_SCHEMAS);
  }
});

test('tools/list is accepted by the SDK client and carries annotations', async () => {
  const client = await connect();
  const { tools } = await client.listTools();
  assert.equal(
    tools.length,
    Object.keys(TOOL_SCHEMAS).length - 4 - V2_ONLY_TOOLS.length,
    'all but createBurnerWallet, the agent toolset and the v2-only tools',
  );
  const execute = tools.find((t) => t.name === 'execute');
  assert.equal(execute?.annotations?.readOnlyHint, false);
  assert.ok(execute?.outputSchema);
  assert.equal(tools.find((t) => t.name === 'quote')?.annotations?.readOnlyHint, true);
});

test('invalid arguments return a tool error naming the field, without calling the API', async () => {
  const calls = installFetchRecorder();
  const client = await connect();
  const result = await client.callTool({ name: 'execute', arguments: { wallet: WALLET } });
  assert.equal(result.isError, true);
  const text = (result.content as Array<{ text: string }>)[0].text;
  assert.match(text, /Invalid arguments for execute: from is required; to is required/);
  assert.equal(calls.length, 0);
});

// Response bodies shaped like PartnerAPI.ts, including the nulls a real
// intent row carries before settlement. If an outputSchema is tighter than
// the backend, client.callTool throws here.
const partnerEarnings = { rebatePerTx: '0', feeShareBps: 0, claimableNow: '0' };

const cases: Array<{ tool: string; args: Record<string, unknown>; body: unknown }> = [
  {
    tool: 'status',
    args: { intentId: INTENT_ID },
    body: {
      intentId: INTENT_ID, status: 'SUBMITTED', srcTxHash: null, dstTxHash: null, railTxId: null,
      rail: 'across', railVariant: null, etaSeconds: 120, settled: false, failed: false,
      errorMessage: null, canCancel: true, canCancelInWallet: false, canRequestRefund: false, refund: null,
    },
  },
  {
    tool: 'quote',
    args: {
      from: { chainId: 1, token: 'NATIVE', amount: '1000' }, to: { chainId: 10, token: 'NATIVE' }, wallet: WALLET,
    },
    body: { offerSet: { offerSetId: 'os_1', bestOfferId: 'o_1', offers: [{ offerId: 'o_1' }] }, partnerEarnings },
  },
  {
    tool: 'simulate',
    args: {
      from: { chainId: 1, token: 'NATIVE', amount: '1000' }, to: { chainId: 10, token: 'NATIVE' }, wallet: WALLET,
    },
    body: {
      simulationKind: 'quote-derived', ok: false, reason: 'NO_ROUTE', assetChanges: [],
      feeUSD: null, etaSeconds: null, rail: null, policyCheck: { allowed: true, reason: null },
    },
  },
  {
    tool: 'basketStatus',
    args: { basketId: 'bkt_000000000000000000000000' },
    body: { basketId: 'bkt_000000000000000000000000', legs: [{ legId: 'l1', status: 'SUBMITTED' }] },
  },
  {
    tool: 'execute',
    args: {
      from: { chainId: 1, token: 'NATIVE', amount: '1000' }, to: { chainId: 1, token: WALLET }, wallet: WALLET,
    },
    body: { tradeInfo: { amountOut: '1' }, calldata: { to: WALLET, data: '0x', value: '0' }, swapType: 'ETH_TO_TOKEN', routing: 'hop' },
  },
];

for (const c of cases) {
  test(`${c.tool} structuredContent passes the SDK client's outputSchema check`, async () => {
    installFetchRecorder(c.body);
    const client = await connect();
    const result = await client.callTool({ name: c.tool, arguments: c.args });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    const structured = result.structuredContent as Record<string, unknown>;
    // Partner fields pass through unchanged; execute adds its plan alongside.
    for (const [key, value] of Object.entries(c.body as Record<string, unknown>)) assert.deepEqual(structured[key], value, key);
    if (c.tool === 'execute') {
      assert.equal((structured.executionPlan as { kind: string }).kind, 'same-chain');
      assert.equal((structured.walletSendCalls as { calls: unknown[] }).calls.length, 1);
    } else {
      assert.deepEqual(structured, c.body);
    }
  });
}

// ── Server metadata, gating, prompts, resources ───────────────────────────

test('serverInfo version comes from package.json, with logging, prompts and resources advertised', async () => {
  const client = await connect();
  const { version } = require('../package.json') as { version: string };
  assert.equal(client.getServerVersion()?.version, version);
  const caps = client.getServerCapabilities();
  assert.ok(caps?.logging && caps.prompts && caps.resources && caps.tools);
});

test('read-only mode hides and refuses tools with side effects', async () => {
  const calls = installFetchRecorder();
  const client = await connect(testConfig({ readOnly: true }));
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.equal(names.includes('execute'), false);
  assert.ok(names.includes('quote'));
  const result = await client.callTool({
    name: 'execute',
    arguments: { from: { chainId: 1, token: 'NATIVE', amount: '1' }, to: { chainId: 1, token: 'NATIVE' }, wallet: WALLET },
  });
  assert.equal(result.isError, true);
  assert.match((result.content as Array<{ text: string }>)[0].text, /execute is disabled/);
  assert.equal(calls.length, 0);
});

test('every prompt only depends on tools that exist', () => {
  for (const p of Object.values(PROMPTS)) {
    for (const t of p.tools) assert.ok(t in TOOL_SCHEMAS, `${p.name} depends on unknown tool ${t}`);
  }
});

test('prompts list, render, and reject missing arguments', async () => {
  const client = await connect();
  const { prompts } = await client.listPrompts();
  assert.deepEqual(
    prompts.map((p) => p.name).sort(),
    Object.values(PROMPTS)
      .filter((p) => (p.modes ?? ['wallet']).includes('wallet') && !p.name.startsWith('v2_'))
      .map((p) => p.name).sort(),
  );
  assert.equal(prompts.some((p) => p.name === 'autonomous_swap'), false);

  const got = await client.getPrompt({ name: 'track_intent', arguments: { intentId: INTENT_ID } });
  const content = got.messages[0].content as { type: string; text: string };
  assert.match(content.text, new RegExp(INTENT_ID));

  await assert.rejects(client.getPrompt({ name: 'cross_chain_swap', arguments: { amount: '1' } }), /missing required argument/);
});

test('prompts whose tools are disabled are hidden', async () => {
  const client = await connect(testConfig({ toolsets: parseToolsets('discovery') }));
  assert.deepEqual((await client.listPrompts()).prompts, []);
  await assert.rejects(client.getPrompt({ name: 'track_intent', arguments: { intentId: INTENT_ID } }), /Unknown prompt/);
});

test('resources list, and an intent reads through the status tool', async () => {
  const calls = installFetchRecorder({ intentId: INTENT_ID, status: 'SETTLED', settled: true });
  const client = await connect();
  assert.deepEqual((await client.listResources()).resources.map((r) => r.uri), ['empx://chains']);
  const templates = (await client.listResourceTemplates()).resourceTemplates.map((t) => t.uriTemplate);
  assert.ok(templates.includes('empx://intents/{intentId}'));

  const read = await client.readResource({ uri: `empx://intents/${INTENT_ID}` });
  assert.equal(calls[0]?.url, `https://partners.example/partner/v1/intent/${INTENT_ID}`);
  const first = read.contents[0] as { text: string; mimeType?: string };
  assert.equal(first.mimeType, 'application/json');
  assert.equal(JSON.parse(first.text).status, 'SETTLED');
});

test('resource reads validate arguments and reject unknown URIs', async () => {
  const calls = installFetchRecorder();
  const client = await connect();
  await assert.rejects(client.readResource({ uri: 'empx://intents/not-an-id' }), /intentId must match/);
  await assert.rejects(client.readResource({ uri: 'empx://nope' }), /Resource not found/);
  assert.equal(calls.length, 0);
});

// ── Structured errors and the burner wallet, end to end ──────────────────

function errorOf(result: Awaited<ReturnType<Client['callTool']>>) {
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent, undefined, 'errors must not carry structuredContent');
  return JSON.parse((result.content as Array<{ text: string }>)[0].text).error as Record<string, unknown>;
}

test('tool failures come back as a structured, classified error', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'RATE_LIMITED', message: 'slow down' }), {
    status: 429,
    headers: { 'content-type': 'application/json', 'retry-after': '2' },
  })) as typeof fetch;
  const client = await connect();
  const error = errorOf(await client.callTool({ name: 'status', arguments: { intentId: INTENT_ID } }));
  assert.deepEqual(error, {
    code: 'RATE_LIMITED', message: 'slow down', retryable: true, httpStatus: 429, retryAfterMs: 2000,
  });
});

test('argument and gating errors are not retryable', async () => {
  const client = await connect();
  const invalid = errorOf(await client.callTool({ name: 'status', arguments: {} }));
  assert.deepEqual([invalid.code, invalid.retryable], ['INVALID_ARGUMENTS', false]);
  const disabled = errorOf(await client.callTool({ name: 'createBurnerWallet', arguments: {} }));
  assert.deepEqual([disabled.code, disabled.retryable], ['TOOL_DISABLED', false]);
  const unknown = errorOf(await client.callTool({ name: 'nope', arguments: {} }));
  assert.equal(unknown.code, 'UNKNOWN_TOOL');
});

test('with the opt-in set, createBurnerWallet returns only the address and key file', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'empx-burner-e2e-'));
  try {
    const client = await connect(testConfig({ burnerWalletEnabled: true, burnerWalletDir: dir }));
    const result = await client.callTool({ name: 'createBurnerWallet', arguments: {} });
    assert.notEqual(result.isError, true);
    const text = (result.content as Array<{ text: string }>)[0].text;
    assert.doesNotMatch(text, /privateKey|mnemonic/);
    assert.ok((result.structuredContent as { keyFile: string }).keyFile.startsWith(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('autonomous mode advertises the agent toolset and its own instructions', async () => {
  const wallet = {
    address: WALLET, source: 'test',
    simulate: async () => undefined, send: async () => { throw new Error('unused'); },
    allowance: async () => 0n, nativeBalance: async () => 0n, signMessage: async () => '0x',
  };
  const stateDir = mkdtempSync(join(tmpdir(), 'srv-'));
  const client = await connect(testConfig({
    executionMode: 'autonomous',
    agentWallet: wallet,
    autonomous: {
      signer: { kind: 'env', privateKey: '0x' }, stateDir, rpcUrls: new Map(), confirmTimeoutMs: 1000,
      guardrails: { maxTxUsd: 1, maxDailyUsd: 1, maxSlippageBps: 50, pauseFile: `${stateDir}/PAUSE` },
    },
  }));
  assert.equal(client.getInstructions(), AUTONOMOUS_INSTRUCTIONS);
  const names = (await client.listTools()).tools.map((t) => t.name);
  for (const tool of ['executeAndSend', 'confirmSubmitted', 'agentWalletStatus']) assert.ok(names.includes(tool), tool);
  const send = (await client.listTools()).tools.find((t) => t.name === 'executeAndSend');
  assert.equal(send?.annotations?.destructiveHint, true);

  // The wallet-mode prompts say "you never sign", which is false here.
  const prompts = (await client.listPrompts()).prompts.map((p) => p.name).sort();
  assert.deepEqual(prompts, ['autonomous_swap', 'track_intent']);

  const status = await client.callTool({ name: 'agentWalletStatus', arguments: {} });
  assert.notEqual(status.isError, true, JSON.stringify(status.content));
  assert.equal((status.structuredContent as { address: string }).address, WALLET);
});

test('the stolen-key clause appears wherever the operator-local caps are described', () => {
  const clause = /not enforced by EMPX; a stolen agent key can spend regardless/;
  assert.match(AUTONOMOUS_INSTRUCTIONS, clause);
  assert.match(TOOL_SCHEMAS.executeAndSend!.description, clause);
  assert.match(TOOL_SCHEMAS.agentWalletStatus!.description, clause);
});
