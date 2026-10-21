import assert from 'node:assert/strict';
import test from 'node:test';

import { loadConfig } from '../config.js';
import { enabledToolNames, V2_ONLY_TOOLS } from '../toolsets.js';
import { TOOL_SCHEMAS } from '../toolSchemas.js';
import { testConfig } from '../testUtils.js';

const base = { EMPX_API_KEY: 'k', EMPX_RPC_MODE: 'private', EMPX_RPC_URL: 'http://rpc' };
const ALL = Object.keys(TOOL_SCHEMAS);

test('the default mode is v1 and a v1 config gains no v2 keys', () => {
  const c = loadConfig(base);
  assert.equal(c.apiMode, undefined);
  for (const k of ['apiMode', 'v2BaseUrl', 'maxTier', 'v2ExplicitRails']) assert.equal(k in c, false, k);
  assert.equal(loadConfig({ ...base, EMPX_API_MODE: 'v1' }).apiBaseUrl, 'https://partners.crosschain.empx.io');
});

test('v2 mode requires the V2 base URL: there is no built-in host', () => {
  assert.throws(() => loadConfig({ ...base, EMPX_API_MODE: 'v2', EMPX_MAX_TIER: '1' }), /EMPX_V2_API_URL/);
  assert.throws(() => loadConfig({ ...base, EMPX_API_MODE: 'v2', EMPX_MAX_TIER: '1', EMPX_V2_API_URL: 'api.example' }), /EMPX_V2_API_URL/);
});

test('v2 mode requires EMPX_MAX_TIER, with no default', () => {
  const env = { ...base, EMPX_API_MODE: 'v2', EMPX_V2_API_URL: 'https://v2.example' };
  assert.throws(() => loadConfig(env), /EMPX_MAX_TIER/);
  assert.throws(() => loadConfig({ ...env, EMPX_MAX_TIER: '4' }), /EMPX_MAX_TIER/);
  const c = loadConfig({ ...env, EMPX_MAX_TIER: '2', EMPX_V2_EXPLICIT_RAILS: 'a, b' });
  assert.equal(c.apiMode, 'v2');
  assert.equal(c.v2BaseUrl, 'https://v2.example');
  assert.equal(c.maxTier, 2);
  assert.deepEqual(c.v2ExplicitRails, ['a', 'b']);
});

test('an unknown EMPX_API_MODE fails at startup', () => {
  assert.throws(() => loadConfig({ ...base, EMPX_API_MODE: 'v3' }), /EMPX_API_MODE must be/);
});

test('V2 tools are advertised only in v2 mode', () => {
  const v1 = enabledToolNames(testConfig(), ALL);
  const v2 = enabledToolNames(testConfig({ apiMode: 'v2' }), ALL);
  for (const t of V2_ONLY_TOOLS) {
    assert.equal(v1.has(t), false, `${t} must be hidden in v1`);
    assert.equal(v2.has(t), true, `${t} must be listed in v2`);
  }
});

test('v1 mode lists exactly the tools it listed before v2 existed', () => {
  const v1 = enabledToolNames(testConfig(), ALL);
  assert.equal(v1.size, ALL.length - V2_ONLY_TOOLS.length - 1 - 3);
});
