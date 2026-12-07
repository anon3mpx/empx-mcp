import assert from 'node:assert/strict';
import test from 'node:test';

import { loadConfig } from './config.js';

const base = {
  EMPX_API_KEY: 'k',
  EMPX_RPC_MODE: 'private',
  EMPX_RPC_URL: 'https://rpc.example',
  EMPX_V2_API_URL: 'https://v2.example',
  EMPX_MAX_TIER: '2',
  EMPX_EXECUTION_MODE: 'autonomous',
  EMPX_SIGNER_KEY_FILE: '/keys/bot.json',
  EMPX_SIGNER_MAX_TX_USD: '100',
  EMPX_SIGNER_MAX_DAILY_USD: '500',
  EMPX_SIGNER_STATE_DIR: '/state',
};

test('wallet mode is the default and loads no signer config', () => {
  const c = loadConfig({
    EMPX_API_KEY: 'k',
    EMPX_RPC_MODE: 'private',
    EMPX_RPC_URL: 'https://rpc.example',
    EMPX_V2_API_URL: 'https://v2.example',
    EMPX_MAX_TIER: '2',
  });
  assert.equal(c.executionMode, 'wallet');
  assert.equal(c.autonomous, undefined);
});

test('autonomous mode parses guardrails with safe defaults', () => {
  const c = loadConfig({
    ...base,
    EMPX_SIGNER_ALLOWED_CHAINS: '1, 8453',
    EMPX_SIGNER_ALLOWED_TOKENS: '8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913,1:NATIVE',
    EMPX_SIGNER_RPC_URLS: '1=https://eth.example,8453=https://base.example',
  });
  const a = c.autonomous!;
  assert.deepEqual(a.signer, { kind: 'keyFile', path: '/keys/bot.json', passwordFile: undefined, password: undefined });
  assert.equal(a.guardrails.maxTxUsd, 100);
  assert.equal(a.guardrails.maxSlippageBps, 100);
  assert.deepEqual([...a.guardrails.allowedChains!], [1, 8453]);
  assert.ok(a.guardrails.allowedTokens!.has('8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'));
  assert.ok(a.guardrails.allowedTokens!.has('1:native'));
  assert.equal(a.rpcUrls.get(8453), 'https://base.example');
  assert.equal(a.guardrails.pauseFile, '/state/PAUSE');
});

test('autonomous mode refuses to start without the limits that replace a human', () => {
  const without = (key: string) => {
    const env: Record<string, string> = { ...base };
    delete env[key];
    return env;
  };
  assert.throws(() => loadConfig({ ...base, EMPX_AGENT_ID: 'bot-1' }), /EMPX_AGENT_ID is no longer supported/);
  assert.throws(() => loadConfig(without('EMPX_SIGNER_MAX_TX_USD')), /EMPX_SIGNER_MAX_TX_USD/);
  assert.throws(() => loadConfig(without('EMPX_SIGNER_MAX_DAILY_USD')), /EMPX_SIGNER_MAX_DAILY_USD/);
  assert.throws(() => loadConfig(without('EMPX_SIGNER_KEY_FILE')), /exactly one/);
  assert.throws(() => loadConfig({ ...base, EMPX_SIGNER_PRIVATE_KEY: '0x01' }), /exactly one/);
  assert.throws(() => loadConfig({ ...base, EMPX_READ_ONLY: '1' }), /conflicts/);
  assert.throws(() => loadConfig({ ...base, EMPX_SIGNER_MAX_TX_USD: '600' }), /must not exceed/);
  assert.throws(() => loadConfig({ ...base, EMPX_EXECUTION_MODE: 'yolo' }), /wallet" or "autonomous/);
  assert.throws(() => loadConfig({ ...base, EMPX_SIGNER_ALLOWED_TOKENS: 'USDC' }), /chainId:address/);
  assert.throws(() => loadConfig({ ...base, EMPX_SIGNER_RPC_URLS: 'base=https://x' }), /chainId=https/);
});
