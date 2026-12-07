import assert from 'node:assert/strict';
import test from 'node:test';

import { loadConfig } from '../config/config.js';
import { enabledToolNames, TOOLSETS, parseToolsets } from '../config/toolsets.js';
import { TOOL_SCHEMAS } from '../mcp/toolSchemas.js';
import { testConfig } from '../test/testUtils.js';

const base = { EMPX_API_KEY: 'k', EMPX_RPC_MODE: 'private', EMPX_RPC_URL: 'http://rpc' };
const v2Env = { ...base, EMPX_V2_API_URL: 'https://v2.example', EMPX_MAX_TIER: '2' };
const ALL = Object.keys(TOOL_SCHEMAS);

test('the V2 base URL is required: there is no built-in host', () => {
  assert.throws(() => loadConfig({ ...base, EMPX_MAX_TIER: '1' }), /EMPX_V2_API_URL/);
  assert.throws(() => loadConfig({ ...base, EMPX_MAX_TIER: '1', EMPX_V2_API_URL: 'api.example' }), /EMPX_V2_API_URL/);
});

test('EMPX_MAX_TIER is required, with no default', () => {
  const env = { ...base, EMPX_V2_API_URL: 'https://v2.example' };
  assert.throws(() => loadConfig(env), /EMPX_MAX_TIER/);
  assert.throws(() => loadConfig({ ...env, EMPX_MAX_TIER: '4' }), /EMPX_MAX_TIER/);
  const c = loadConfig({ ...env, EMPX_MAX_TIER: '2', EMPX_V2_EXPLICIT_RAILS: 'a, b' });
  assert.equal(c.v2BaseUrl, 'https://v2.example');
  assert.equal(c.maxTier, 2);
  assert.deepEqual(c.v2ExplicitRails, ['a', 'b']);
});

test('a leftover EMPX_API_MODE=v2 is accepted; anything else fails at startup', () => {
  assert.equal(loadConfig({ ...v2Env, EMPX_API_MODE: 'v2' }).maxTier, 2);
  assert.throws(() => loadConfig({ ...v2Env, EMPX_API_MODE: 'v1' }), /V1 API was removed/);
  assert.throws(() => loadConfig({ ...v2Env, EMPX_API_MODE: 'v3' }), /no longer supported/);
});

test('ramp and ops are listed only after an explicit opt-in', () => {
  const defaults = enabledToolNames(testConfig(), ALL);
  const optional: readonly string[] = [...TOOLSETS.ramp, ...TOOLSETS.ops];
  const optedIn = enabledToolNames(testConfig({ toolsets: parseToolsets('ramp,ops') }), ALL);
  for (const t of optional) {
    assert.equal(defaults.has(t), false, `${t} is opt-in`);
    assert.equal(optedIn.has(t), true, `${t} listed after opt-in`);
  }
});

test('EMPX_AGENT_ID fails at startup: V2 has no per-agent policy to apply it to', () => {
  assert.throws(() => loadConfig({ ...v2Env, EMPX_AGENT_ID: 'a1' }), /EMPX_AGENT_ID is no longer supported/);
  assert.doesNotThrow(
    () => loadConfig({ ...v2Env, EMPX_API_URL: 'https://old.example' }),
    'a leftover EMPX_API_URL is ignored',
  );
});
