import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { formatDoctorReport, runDoctor } from './doctor.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const baseEnv = {
  EMPX_API_KEY: 'empx_test',
  EMPX_V2_API_URL: 'https://v2.example',
  EMPX_MAX_TIER: '2',
  EMPX_RPC_MODE: 'private',
  EMPX_RPC_URL: 'https://rpc.example',
};

test('doctor reports config failure clearly without making network calls', async () => {
  let called = 0;
  globalThis.fetch = (async () => {
    called++;
    return new Response('{}');
  }) as typeof fetch;
  const report = await runDoctor({});
  assert.equal(report.ok, false);
  assert.equal(report.checks[0]!.name, 'config');
  assert.equal(report.checks[0]!.status, 'fail');
  assert.equal(called, 0);
  assert.match(formatDoctorReport(report), /\[FAIL\] config/);
});

test('doctor passes when V2 health, capabilities, and private RPC succeed', async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/health')) return new Response(JSON.stringify({ ok: true }), { status: 200 });
    if (url.endsWith('/v2/capabilities')) {
      return new Response(JSON.stringify({ chains: [8453, 10], rails: ['cctp'] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === 'https://rpc.example') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x2105' }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  const report = await runDoctor({ ...baseEnv, EMPX_PROFILE: 'core' });
  assert.equal(report.ok, true);
  assert.equal(report.checks.find((c) => c.name === 'v2-health')?.status, 'pass');
  assert.match(report.checks.find((c) => c.name === 'v2-capabilities')?.detail ?? '', /2 chains, 1 rails/);
  assert.match(report.checks.find((c) => c.name === 'rpc')?.detail ?? '', /chainId=8453/);
  assert.match(formatDoctorReport(report), /Doctor passed/);
});

test('doctor surfaces V2 auth errors and autonomous pause/keyfile checks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'empx-doc-'));
  const keyFile = join(dir, 'wallet.json');
  const pauseFile = join(dir, 'PAUSE');
  writeFileSync(keyFile, '{}');
  writeFileSync(pauseFile, '');
  try {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/health')) return new Response('ok', { status: 200 });
      if (url.endsWith('/v2/capabilities')) {
        return new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'bad key' } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }), { status: 200 });
    }) as typeof fetch;

    const report = await runDoctor({
      ...baseEnv,
      EMPX_EXECUTION_MODE: 'autonomous',
      EMPX_SIGNER_KEY_FILE: keyFile,
      EMPX_SIGNER_MAX_TX_USD: '50',
      EMPX_SIGNER_MAX_DAILY_USD: '200',
      EMPX_SIGNER_STATE_DIR: dir,
    });
    assert.equal(report.ok, false);
    assert.equal(report.checks.find((c) => c.name === 'v2-capabilities')?.status, 'fail');
    assert.equal(report.checks.find((c) => c.name === 'autonomous-signer')?.status, 'pass');
    assert.equal(report.checks.find((c) => c.name === 'autonomous-guardrails')?.status, 'warn');
    assert.match(report.checks.find((c) => c.name === 'autonomous-guardrails')?.detail ?? '', /PAUSED/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
