import assert from 'node:assert/strict';
import test from 'node:test';

import { TOOLSETS, parseToolsets, enabledToolNames, V2_ONLY_TOOLS } from './toolsets.js';
import { TOOL_SCHEMAS } from './toolSchemas.js';
import { loadConfig } from './config.js';
import { testConfig } from './testUtils.js';

const ALL = Object.keys(TOOL_SCHEMAS);

test('every tool belongs to exactly one toolset', () => {
  const seen = new Map<string, string>();
  for (const [set, tools] of Object.entries(TOOLSETS)) {
    for (const tool of tools) {
      assert.ok(tool in TOOL_SCHEMAS, `toolset ${set} lists unknown tool ${tool}`);
      assert.equal(seen.has(tool), false, `${tool} is in both ${seen.get(tool)} and ${set}`);
      seen.set(tool, set);
    }
  }
  assert.deepEqual([...seen.keys()].sort(), [...ALL].sort());
});

test('no toolsets and not read-only enables everything except opt-in tools', () => {
  const enabled = enabledToolNames(testConfig(), ALL);
  assert.equal(enabled.size, ALL.length - 1 - TOOLSETS.agent.length - V2_ONLY_TOOLS.length);
  assert.equal(enabled.has('createBurnerWallet'), false);
  for (const tool of TOOLSETS.agent) assert.equal(enabled.has(tool), false, `${tool} is autonomous-only`);
});

test('the agent toolset appears only in autonomous mode', () => {
  const enabled = enabledToolNames(testConfig({ executionMode: 'autonomous' }), ALL);
  for (const tool of TOOLSETS.agent) assert.ok(enabled.has(tool), `${tool} should be enabled`);
  const walletMode = enabledToolNames(testConfig({ executionMode: 'wallet' }), ALL);
  for (const tool of TOOLSETS.agent) assert.equal(walletMode.has(tool), false);
});

test('createBurnerWallet needs EMPX_ENABLE_BURNER_WALLET, and read-only still hides it', () => {
  assert.ok(enabledToolNames(testConfig({ burnerWalletEnabled: true }), ALL).has('createBurnerWallet'));
  assert.equal(
    enabledToolNames(testConfig({ burnerWalletEnabled: true, readOnly: true }), ALL).has('createBurnerWallet'),
    false,
  );
});

test('toolsets restrict to their tools', () => {
  const enabled = enabledToolNames(testConfig({ toolsets: parseToolsets('discovery, pricing') }), ALL);
  const v1Discovery = TOOLSETS.discovery.filter((t) => !V2_ONLY_TOOLS.includes(t));
  assert.deepEqual([...enabled].sort(), [...v1Discovery, ...TOOLSETS.pricing].sort());
});

test('read-only drops every tool with side effects', () => {
  const enabled = enabledToolNames(testConfig({ readOnly: true }), ALL);
  for (const tool of ['execute', 'executeBasket', 'submitIntentAction', 'erc7683Open']) {
    assert.equal(enabled.has(tool), false, tool);
  }
  assert.ok(enabled.has('quote'));
});

test('unknown toolset names fail at startup', () => {
  assert.throws(() => parseToolsets('swap,swaps'), /unknown toolset\(s\): swaps/);
});

test('EMPX_TOOLSETS and EMPX_READ_ONLY are read from the environment', () => {
  const env = { EMPX_API_KEY: 'k', EMPX_RPC_MODE: 'private', EMPX_RPC_URL: 'http://rpc' };
  const config = loadConfig({ ...env, EMPX_TOOLSETS: 'swap', EMPX_READ_ONLY: '1' });
  assert.deepEqual([...(config.toolsets ?? [])], ['swap']);
  assert.equal(config.readOnly, true);
  assert.equal(loadConfig(env).readOnly, false);
  assert.throws(() => loadConfig({ ...env, EMPX_READ_ONLY: 'yes' }), /EMPX_READ_ONLY must be/);
});
