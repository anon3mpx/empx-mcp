import assert from 'node:assert/strict';
import test from 'node:test';

import { TOOL_SCHEMAS } from './toolSchemas.js';
import { TOOLSETS } from '../config/toolsets.js';

test('active MCP tool surface includes getPositions', () => {
  assert.equal(Object.prototype.hasOwnProperty.call(TOOL_SCHEMAS, 'getPositions'), true);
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
import { buildV2ServerInstructions, V2_SERVER_INSTRUCTIONS, V2_AUTONOMOUS_INSTRUCTIONS } from '../v2/instructions.js';
import { enabledToolNames } from '../config/toolsets.js';
import { installFetchRecorder, testConfig } from '../test/testUtils.js';
import { PROMPTS } from './prompts.js';
import { parseToolsets } from '../config/toolsets.js';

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

test('initialize returns dynamic server instructions matching enabled tools', async () => {
  const cfg = testConfig();
  const enabled = enabledToolNames(cfg, Object.keys(TOOL_SCHEMAS));
  const client = await connect(cfg);
  const inst = client.getInstructions()!;
  assert.equal(inst, buildV2ServerInstructions(enabled));
  // Default wallet mode excludes opt-in ramp and ops instructions.
  assert.doesNotMatch(inst, /rampPrepareAction|registerWebhook/);

  const coreClient = await connect(testConfig({ profile: 'core' }));
  const coreInst = coreClient.getInstructions()!;
  assert.doesNotMatch(coreInst, /journeyPlan|planBasket|beginBasket/);
  assert.ok(coreInst.length < inst.length);
});

test('instructions only mention tools that exist', () => {
  const mentioned = V2_SERVER_INSTRUCTIONS.match(/\b[a-z][a-zA-Z0-9]*[A-Z][a-zA-Z0-9]*\b/g) ?? [];
  // Field and argument names, not tools.
  const nonTools = new Set([
    'executionPlan',
    'acceptEconomicStatus',
    'depositInstructions',
    'suggestedQuote',
    'claimTx',
    'planId',
    'minimumOutput',
    'idempotencyKey',
    'txHash',
    'slippageBps',
    'nextAction',
    'basketId',
    'expectedVersion',
    'nextStep',
    'intentId',
    'stepId',
    'dryRun',
  ]);
  const autonomous = V2_AUTONOMOUS_INSTRUCTIONS.match(/\b[a-z][a-zA-Z0-9]*[A-Z][a-zA-Z0-9]*\b/g) ?? [];
  for (const word of new Set([...mentioned, ...autonomous])) {
    if (nonTools.has(word)) continue;
    assert.ok(word in TOOL_SCHEMAS, `instructions mention ${word}, which is not a tool`);
  }
});

test('tools/list is accepted by the SDK client and carries annotations', async () => {
  const client = await connect();
  const { tools } = await client.listTools();
  assert.equal(
    tools.length,
    Object.keys(TOOL_SCHEMAS).length -
      1 -
      TOOLSETS.agent.length -
      TOOLSETS.ramp.length -
      TOOLSETS.ops.length -
      TOOLSETS.localSwap.length -
      TOOLSETS.pricing.length,
    'all but createBurnerWallet, the agent toolset and the opt-in toolsets',
  );
  const commit = tools.find((t) => t.name === 'commitTransfer');
  assert.equal(commit?.annotations?.readOnlyHint, false);
  assert.ok(commit?.outputSchema);
  assert.equal(tools.find((t) => t.name === 'quoteTransfer')?.annotations?.readOnlyHint, true);
});

test('invalid arguments return a tool error naming the field, without calling the API', async () => {
  const calls = installFetchRecorder();
  const client = await connect();
  const result = await client.callTool({ name: 'quoteTransfer', arguments: { sender: WALLET } });
  assert.equal(result.isError, true);
  const text = (result.content as Array<{ text: string }>)[0].text;
  assert.match(text, /Invalid arguments for quoteTransfer: from is required; to is required/);
  assert.equal(calls.length, 0);
});

// ── Server metadata, gating, prompts, resources ───────────────────────────

test('serverInfo version comes from package.json, with logging, prompts and resources advertised', async () => {
  const client = await connect();
  const { version } = require('../../package.json') as { version: string };
  assert.equal(client.getServerVersion()?.version, version);
  const caps = client.getServerCapabilities();
  assert.ok(caps?.logging && caps.prompts && caps.resources && caps.tools);
});

test('read-only mode hides and refuses tools with side effects', async () => {
  const calls = installFetchRecorder();
  const client = await connect(testConfig({ readOnly: true }));
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.equal(names.includes('commitTransfer'), false);
  assert.ok(names.includes('quoteTransfer'));
  const result = await client.callTool({ name: 'commitTransfer', arguments: { planId: 'pl_x' } });
  assert.equal(result.isError, true);
  assert.match((result.content as Array<{ text: string }>)[0].text, /commitTransfer is disabled/);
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
      .filter((p) => (p.modes ?? ['wallet']).includes('wallet'))
      .filter((p) => p.tools.every((t) => !(TOOLSETS.ramp as readonly string[]).includes(t)))
      .map((p) => p.name)
      .sort(),
  );
  assert.equal(
    prompts.some((p) => p.name === 'v2_autonomous_swap'),
    false,
  );

  const got = await client.getPrompt({ name: 'v2_track', arguments: { intentId: INTENT_ID } });
  const content = got.messages[0].content as { type: string; text: string };
  assert.match(content.text, new RegExp(INTENT_ID));

  await assert.rejects(
    client.getPrompt({ name: 'v2_transfer', arguments: { amount: '1' } }),
    /missing required argument/,
  );
});

test('prompts whose tools are disabled are hidden', async () => {
  const client = await connect(testConfig({ toolsets: parseToolsets('discovery') }));
  assert.deepEqual((await client.listPrompts()).prompts, []);
  await assert.rejects(client.getPrompt({ name: 'v2_track', arguments: { intentId: INTENT_ID } }), /Unknown prompt/);
});

test('resources list, and the chain list reads through the listChains tool', async () => {
  const calls = installFetchRecorder();
  const client = await connect();
  assert.deepEqual(
    (await client.listResources()).resources.map((r) => r.uri),
    ['empx://chains', 'empx://mesh'],
  );
  const templates = (await client.listResourceTemplates()).resourceTemplates.map((t) => t.uriTemplate);
  assert.ok(templates.includes('empx://transfers/{intentId}'));
  assert.equal(templates.includes('empx://intents/{intentId}'), false);

  const read = await client.readResource({ uri: 'empx://chains' });
  const first = read.contents[0] as { text: string; mimeType?: string };
  assert.equal(first.mimeType, 'application/json');
  assert.ok(JSON.parse(first.text));
  assert.equal(calls.length, 0, 'listChains is local');
});

test('resource reads reject unknown URIs, including the removed V1 intent resource', async () => {
  const calls = installFetchRecorder();
  const client = await connect();
  await assert.rejects(client.readResource({ uri: `empx://intents/${INTENT_ID}` }), /Resource not found/);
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
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'slow down', retryable: true } }), {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': '2' },
    })) as typeof fetch;
  const client = await connect(testConfig({ v2BaseUrl: 'https://v2.example', maxTier: 2 }));
  const error = errorOf(
    await client.callTool({
      name: 'quoteTransfer',
      arguments: {
        from: { chainId: 8453, token: 'NATIVE', amount: '1', decimals: 18 },
        to: { chainId: 10, token: 'NATIVE' },
        sender: WALLET,
      },
    }),
  );
  assert.equal(error.code, 'RATE_LIMITED');
  assert.equal(error.retryable, true);
  assert.equal(error.httpStatus, 429);
  assert.equal(error.retryAfterMs, 2000);
});

test('argument and gating errors are not retryable', async () => {
  const client = await connect();
  const invalid = errorOf(await client.callTool({ name: 'quoteTransfer', arguments: {} }));
  assert.deepEqual([invalid.code, invalid.retryable], ['INVALID_ARGUMENTS', false]);
  const disabled = errorOf(await client.callTool({ name: 'createBurnerWallet', arguments: {} }));
  assert.deepEqual([disabled.code, disabled.retryable], ['TOOL_DISABLED', false]);
  const unknown = errorOf(await client.callTool({ name: 'nope', arguments: {} }));
  assert.equal(unknown.code, 'UNKNOWN_TOOL');
  const removed = errorOf(await client.callTool({ name: 'status', arguments: { intentId: INTENT_ID } }));
  assert.equal(removed.code, 'UNKNOWN_TOOL', 'V1 tools are gone, not just hidden');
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
    address: WALLET,
    source: 'test',
    simulate: async () => undefined,
    send: async () => {
      throw new Error('unused');
    },
    allowance: async () => 0n,
    read: async () => '0x',
    nativeBalance: async () => 0n,
    signMessage: async () => '0x',
  };
  const stateDir = mkdtempSync(join(tmpdir(), 'srv-'));
  const client = await connect(
    testConfig({
      executionMode: 'autonomous',
      agentWallet: wallet,
      autonomous: {
        signer: { kind: 'env', privateKey: '0x' },
        stateDir,
        rpcUrls: new Map(),
        confirmTimeoutMs: 1000,
        guardrails: { maxTxUsd: 1, maxDailyUsd: 1, maxSlippageBps: 50, pauseFile: `${stateDir}/PAUSE` },
      },
    }),
  );
  assert.equal(client.getInstructions(), V2_AUTONOMOUS_INSTRUCTIONS);
  const names = (await client.listTools()).tools.map((t) => t.name);
  for (const tool of ['executeAndSend', 'agentWalletStatus']) assert.ok(names.includes(tool), tool);
  const send = (await client.listTools()).tools.find((t) => t.name === 'executeAndSend');
  assert.equal(send?.annotations?.destructiveHint, true);

  // The wallet-mode prompts say "you never sign", which is false here.
  const prompts = (await client.listPrompts()).prompts.map((p) => p.name).sort();
  assert.deepEqual(prompts, ['v2_autonomous_swap', 'v2_track']);

  const status = await client.callTool({ name: 'agentWalletStatus', arguments: {} });
  assert.notEqual(status.isError, true, JSON.stringify(status.content));
  assert.equal((status.structuredContent as { address: string }).address, WALLET);
});

test('the stolen-key clause appears wherever the operator-local caps are described', () => {
  const clause = /not enforced by EMPX; a stolen agent key can spend regardless/;
  assert.match(V2_AUTONOMOUS_INSTRUCTIONS, clause);
  assert.match(TOOL_SCHEMAS.executeAndSend!.description, clause);
  assert.match(TOOL_SCHEMAS.agentWalletStatus!.description, clause);
});
