// v1 is the default and must be what it was before the V2 work: same tools, same instructions, same resources.
// The tool list is pinned to the HANDLERS of the `develop` branch the V2 migration was cut from.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createEmpxMcpServer } from '../server.js';
import { SERVER_INSTRUCTIONS } from '../instructions.js';
import { testConfig } from '../testUtils.js';
import { V2_ONLY_TOOLS } from '../toolsets.js';

const DEVELOP_TOOLS = [
  'agentWalletStatus', 'basket', 'basketCapabilities', 'basketLegRetry', 'basketLegSubmitted', 'basketStatus',
  'buildIntentActionMessage', 'checkAllowance', 'confirmSubmitted', 'createBurnerWallet', 'erc7683Open', 'erc7683Resolve',
  'estimateAffiliateEarning', 'execute', 'executeAndSend', 'executeBasket', 'findTokens', 'getApprovalCalldata',
  'getApprovalCalldataForAmount', 'getMultipleTokenPricesUSD', 'getPositions', 'getPriceImpact', 'getQuoteUSD',
  'getSupportedChains', 'getTokenDecimals', 'getTokenPriceUSD', 'getTokenSymbol', 'getTradeInfo', 'getWalletBalance',
  'listChains', 'multiswap', 'prepareSwap', 'prepareWalletSwap', 'quote', 'scanWallet', 'simulate', 'status',
  'submitIntentAction', 'swap',
];
const OPT_IN = ['agentWalletStatus', 'confirmSubmitted', 'createBurnerWallet', 'executeAndSend'];

async function connect(config: ReturnType<typeof testConfig>) {
  const server = createEmpxMcpServer(config);
  const client = new Client({ name: 'test', version: '0.0.0' });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(s), client.connect(c)]);
  return client;
}
const toolNames = async (c: Client) => (await c.listTools()).tools.map((t) => t.name).sort();

test('v1 default: exactly the develop tools, none of the V2 ones', async () => {
  const names = await toolNames(await connect(testConfig()));
  assert.deepEqual(names, DEVELOP_TOOLS.filter((t) => !OPT_IN.includes(t)));
  for (const t of V2_ONLY_TOOLS) assert.equal(names.includes(t), false);
});

test('v1 with every opt-in on: all of develop\'s tools and still no V2 tool', async () => {
  const names = await toolNames(await connect(testConfig({ executionMode: 'autonomous', burnerWalletEnabled: true })));
  assert.deepEqual(names, [...DEVELOP_TOOLS]);
});

test('v1 instructions, resources, prompts and config carry nothing from V2', async () => {
  const cfg = testConfig();
  assert.equal(cfg.apiMode, undefined);
  const client = await connect(cfg);
  assert.equal(client.getInstructions(), SERVER_INSTRUCTIONS);
  assert.deepEqual((await client.listResources()).resources.map((r) => r.uri), ['empx://chains']);
  assert.deepEqual(
    (await client.listResourceTemplates()).resourceTemplates.map((t) => t.uriTemplate).sort(),
    ['empx://baskets/{basketId}', 'empx://chains/{chainId}/tokens', 'empx://intents/{intentId}'],
  );
  assert.equal((await client.listPrompts()).prompts.some((p) => p.name.startsWith('v2_')), false);
});

test('an explicit EMPX_API_MODE=v1 behaves as the default', async () => {
  const a = await toolNames(await connect(testConfig({ apiMode: 'v1' })));
  const b = await toolNames(await connect(testConfig()));
  assert.deepEqual(a, b);
});
