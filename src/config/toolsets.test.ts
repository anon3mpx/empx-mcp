import assert from 'node:assert/strict';
import test from 'node:test';

import { TOOLSETS, PROFILES, parseToolsets, parseProfile, enabledToolNames } from './toolsets.js';
import { TOOL_SCHEMAS } from '../mcp/toolSchemas.js';
import { loadConfig } from './config.js';
import { testConfig } from '../test/testUtils.js';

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
  assert.equal(
    enabled.size,
    ALL.length -
      1 -
      TOOLSETS.agent.length -
      TOOLSETS.ramp.length -
      TOOLSETS.ops.length -
      TOOLSETS.localSwap.length -
      TOOLSETS.pricing.length,
  );
  assert.equal(enabled.has('createBurnerWallet'), false);
  for (const tool of TOOLSETS.agent) assert.equal(enabled.has(tool), false, `${tool} is autonomous-only`);
  for (const tool of [...TOOLSETS.localSwap, ...TOOLSETS.pricing]) {
    assert.equal(enabled.has(tool), false, `${tool} is opt-in`);
  }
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
  assert.deepEqual([...enabled].sort(), [...TOOLSETS.discovery, ...TOOLSETS.pricing].sort());
});

test('read-only drops every tool with side effects', () => {
  const enabled = enabledToolNames(testConfig({ readOnly: true }), ALL);
  for (const tool of ['executeAndSend', 'commitTransfer', 'beginBasket', 'journeyCommit']) {
    assert.equal(enabled.has(tool), false, tool);
  }
  assert.ok(enabled.has('quoteTransfer'));
});

test('unknown toolset names fail at startup', () => {
  assert.throws(() => parseToolsets('swap,swaps'), /unknown toolset\(s\): swaps/);
});

test('EMPX_TOOLSETS and EMPX_READ_ONLY are read from the environment', () => {
  const env = {
    EMPX_API_KEY: 'k',
    EMPX_RPC_MODE: 'private',
    EMPX_RPC_URL: 'http://rpc',
    EMPX_V2_API_URL: 'https://v2.example',
    EMPX_MAX_TIER: '2',
  };
  const config = loadConfig({ ...env, EMPX_TOOLSETS: 'swap', EMPX_READ_ONLY: '1' });
  assert.deepEqual([...(config.toolsets ?? [])], ['swap']);
  assert.equal(config.readOnly, true);
  assert.equal(loadConfig(env).readOnly, false);
  assert.throws(() => loadConfig({ ...env, EMPX_READ_ONLY: 'yes' }), /EMPX_READ_ONLY must be/);
});

test('ramp, localSwap and pricing require an explicit toolset opt-in', () => {
  const defaults = enabledToolNames(testConfig(), ALL);
  for (const t of [...TOOLSETS.ramp, ...TOOLSETS.localSwap, ...TOOLSETS.pricing]) {
    assert.equal(defaults.has(t), false);
  }
  const opted = enabledToolNames(testConfig({ toolsets: parseToolsets('ramp,localSwap,pricing') }), ALL);
  assert.deepEqual([...opted].sort(), [...TOOLSETS.ramp, ...TOOLSETS.localSwap, ...TOOLSETS.pricing].sort());
});

test('checkAllowance is enabled by default in wallet toolset', () => {
  assert.ok(TOOLSETS.wallet.includes('checkAllowance'));
  assert.ok(enabledToolNames(testConfig(), ALL).has('checkAllowance'));
});

test('EMPX_PROFILE selects preset toolsets and rejects unknown or conflicting configs', () => {
  const env = {
    EMPX_API_KEY: 'k',
    EMPX_RPC_MODE: 'private',
    EMPX_RPC_URL: 'http://rpc',
    EMPX_V2_API_URL: 'https://v2.example',
    EMPX_MAX_TIER: '2',
  };
  assert.equal(parseProfile('core'), 'core');
  assert.throws(() => parseProfile('bogus'), /unknown profile/);
  assert.throws(
    () => loadConfig({ ...env, EMPX_PROFILE: 'core', EMPX_TOOLSETS: 'swap' }),
    /cannot be combined with EMPX_TOOLSETS/,
  );

  const coreCfg = loadConfig({ ...env, EMPX_PROFILE: 'core' });
  const coreTools = enabledToolNames(coreCfg, ALL);
  for (const t of [...TOOLSETS.swap, ...TOOLSETS.discovery]) assert.ok(coreTools.has(t), t);
  assert.ok(coreTools.has('checkAllowance'));
  for (const t of [...TOOLSETS.basket, ...TOOLSETS.journey, ...TOOLSETS.ramp, ...TOOLSETS.ops]) {
    assert.equal(coreTools.has(t), false, `${t} excluded from core profile`);
  }

  const roCfg = loadConfig({ ...env, EMPX_PROFILE: 'readonly' });
  assert.equal(roCfg.readOnly, true);
  assert.equal(enabledToolNames(roCfg, ALL).has('commitTransfer'), false);

  const opsCfg = loadConfig({ ...env, EMPX_PROFILE: 'ops' });
  const opsTools = enabledToolNames(opsCfg, ALL);
  for (const t of [...TOOLSETS.ops, ...TOOLSETS.discovery]) assert.ok(opsTools.has(t), t);
  assert.equal(opsTools.has('commitTransfer'), false);

  assert.ok(Object.keys(PROFILES).includes('full'));
});
