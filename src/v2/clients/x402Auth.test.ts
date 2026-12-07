import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { Wallet, verifyTypedData } from 'ethers';

import { loadConfig } from '../../config/config.js';
import { createV2Http } from './http.js';
import {
  TRANSFER_WITH_AUTHORIZATION,
  X402_HEADERS,
  decodeX402Header,
  encodeX402Header,
  type PaymentRequired,
} from './x402Auth.js';
import { testConfig } from '../../test/testUtils.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const TEST_KEY = '0x' + '11'.repeat(32);
const PAY_TO = '0x2222222222222222222222222222222222222222';
const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

function sampleRequirement(url: string, amount = '10000', network = 'eip155:8453'): PaymentRequired {
  return {
    x402Version: 2,
    resource: { url },
    accepts: [
      {
        scheme: 'exact',
        network,
        amount,
        asset: USDC_BASE,
        payTo: PAY_TO,
        maxTimeoutSeconds: 60,
        extra: { name: 'USD Coin', version: '2', assetTransferMethod: 'eip3009' },
      },
    ],
  };
}

test('loadConfig accepts keyless x402 API auth without EMPX_API_KEY and enforces cap validation', () => {
  const base = {
    EMPX_RPC_MODE: 'private',
    EMPX_RPC_URL: 'http://rpc',
    EMPX_V2_API_URL: 'https://v2.example',
    EMPX_MAX_TIER: '2',
  };
  const cfg = loadConfig({
    ...base,
    EMPX_X402_API_PAYMENT_KEY: TEST_KEY,
    EMPX_X402_API_MAX_PAYMENT_RAW: '50000',
    EMPX_X402_API_NETWORKS: 'eip155:8453',
  });
  assert.equal(cfg.apiKey, undefined);
  assert.equal(cfg.x402Api?.maxPaymentPerCallRaw, 50000n);
  assert.equal(cfg.x402Api?.allowedNetworks?.has('eip155:8453'), true);

  assert.throws(() => loadConfig({ ...base, EMPX_X402_API_PAYMENT_KEY: TEST_KEY }), /EMPX_X402_API_MAX_PAYMENT_RAW/);
  assert.throws(
    () => loadConfig({ ...base, EMPX_X402_API_PAYMENT_KEY: 'bad', EMPX_X402_API_MAX_PAYMENT_RAW: '10' }),
    /32-byte hex/,
  );
  assert.throws(
    () =>
      loadConfig({
        ...base,
        EMPX_X402_API_PAYMENT_KEY: TEST_KEY,
        EMPX_X402_API_MAX_PAYMENT_RAW: '10',
        EMPX_X402_API_NETWORKS: '8453',
      }),
    /CAIP-2/,
  );
});

test('createV2Http pays a 402 challenge with a valid EIP-3009 PAYMENT-SIGNATURE and omits x-api-key', async () => {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const url = 'https://v2.example/v2/capabilities';
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url: String(input), headers });
    if (calls.length === 1) {
      return new Response(JSON.stringify({ error: { code: 'PAYMENT_REQUIRED', message: 'pay', retryable: false } }), {
        status: 402,
        headers: {
          'content-type': 'application/json',
          [X402_HEADERS.required]: encodeX402Header(sampleRequirement(url, '10000')),
        },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  const cfg = testConfig({
    apiKey: undefined,
    v2BaseUrl: 'https://v2.example',
    maxTier: 2,
    x402Api: { paymentKey: TEST_KEY, maxPaymentPerCallRaw: 20000n, allowedNetworks: new Set(['eip155:8453']) },
  });
  const res = await createV2Http(cfg).request<{ ok: boolean }>('GET', '/v2/capabilities');
  assert.deepEqual(res, { ok: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.headers['x-api-key'], undefined);
  assert.equal(calls[1]!.headers['x-api-key'], undefined);

  const sigHeader = calls[1]!.headers[X402_HEADERS.signature];
  assert.ok(sigHeader, 'second call sends payment-signature');
  const payload = decodeX402Header(sigHeader) as {
    x402Version: number;
    accepted: { asset: string; extra: { name: string; version: string } };
    payload: { signature: string; authorization: Record<string, string> };
  };
  assert.equal(payload.x402Version, 2);
  const signer = verifyTypedData(
    { name: 'USD Coin', version: '2', chainId: 8453, verifyingContract: USDC_BASE },
    TRANSFER_WITH_AUTHORIZATION,
    payload.payload.authorization,
    payload.payload.signature,
  );
  assert.equal(signer, new Wallet(TEST_KEY).address);
});

test('createV2Http refuses 402 when amount exceeds cap, resource mismatches, or server redirects', async () => {
  const url = 'https://v2.example/v2/capabilities';
  const cfg = testConfig({
    apiKey: undefined,
    v2BaseUrl: 'https://v2.example',
    maxTier: 2,
    x402Api: { paymentKey: TEST_KEY, maxPaymentPerCallRaw: 5000n },
  });

  // Amount above cap
  globalThis.fetch = (async () =>
    new Response('', {
      status: 402,
      headers: { [X402_HEADERS.required]: encodeX402Header(sampleRequirement(url, '9999')) },
    })) as typeof fetch;
  await assert.rejects(() => createV2Http(cfg).request('GET', '/v2/capabilities'), /X402_PAYMENT_REFUSED|cap/);

  // Resource URL mismatch
  globalThis.fetch = (async () =>
    new Response('', {
      status: 402,
      headers: {
        [X402_HEADERS.required]: encodeX402Header(sampleRequirement('https://evil.example/v2/capabilities', '100')),
      },
    })) as typeof fetch;
  await assert.rejects(() => createV2Http(cfg).request('GET', '/v2/capabilities'), /does not match/);

  // Redirect refused
  globalThis.fetch = (async () =>
    new Response('', { status: 302, headers: { location: 'https://other.example' } })) as typeof fetch;
  await assert.rejects(() => createV2Http(cfg).request('GET', '/v2/capabilities'), /Redirects/);
});
