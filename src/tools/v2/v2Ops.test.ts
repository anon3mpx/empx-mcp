import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { handleAnalyticsOverview, handleDashboardSummary, handleCorridors } from './v2Ops.js';
import { installV2Fetch } from './v2TestHarness.js';
import { testConfig } from '../../test/testUtils.js';
import { toToolError } from '../../runtime/errors.js';
import { mkdtempSync, readFileSync, statSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  handleRegisterWebhook,
  handleRotateWebhookSecret,
  handleListWebhooks,
  handleDisableWebhook,
  handleRetireWebhookSecret,
} from './v2Ops.js';
import { enabledToolNames, parseToolsets } from '../../config/toolsets.js';
import { runWithLogSink, logEvent } from '../../mcp/requestLog.js';
import { loadConfig } from '../../config/config.js';
const config = testConfig({ v2BaseUrl: 'https://v2.example', maxTier: 2 });
let restore = () => {};
afterEach(() => restore());
test('ops ranges include only given params and zero remains set', async () => {
  const h = installV2Fetch({
    'GET /v2/analytics/overview': { body: { total: 1 } },
    'GET /v2/dashboard/summary': { body: {} },
    'GET /v2/capabilities/corridors': { body: {} },
  });
  restore = h.restore;
  await handleAnalyticsOverview(config, { sinceSec: 0 });
  await handleDashboardSummary(config, { untilSec: 10 });
  await handleCorridors(config, {});
  assert.equal(new URL(h.calls[0]!.url).search, '?sinceSec=0');
  assert.equal(new URL(h.calls[1]!.url).search, '?untilSec=10');
  assert.equal(new URL(h.calls[2]!.url).search, '');
});
test('invalid range and tenant override are refused before HTTP', async () => {
  const h = installV2Fetch({});
  restore = h.restore;
  await assert.rejects(
    handleAnalyticsOverview(config, { sinceSec: 11, untilSec: 10 }),
    (e) => toToolError(e).code === 'INVALID_RANGE',
  );
  await assert.rejects(
    handleDashboardSummary(config, { tenant: 'other' }),
    (e) => toToolError(e).code === 'INVALID_ARGUMENTS',
  );
  assert.equal(h.calls.length, 0);
});
test('dashboard module authorization retains its owner-action hint', async () => {
  const h = installV2Fetch({
    'GET /v2/dashboard/summary': {
      status: 403,
      body: { error: { code: 'MODULE_NOT_ENABLED', message: 'disabled', retryable: false } },
    },
  });
  restore = h.restore;
  await assert.rejects(
    handleDashboardSummary(config, {}),
    (e) => toToolError(e).code === 'MODULE_NOT_ENABLED' && /enable/.test(toToolError(e).hint ?? ''),
  );
});

test('webhook secrets go only to private files and duplicate saves fail without leaking', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'empx-hook-'));
  const secret = 'whsec-DO-NOT-LEAK';
  const h = installV2Fetch({
    'POST /v2/webhooks': { status: 201, body: { id: 'hook-1', secret } },
    'POST /v2/webhooks/hook-1/rotate': { body: { secret } },
  });
  restore = h.restore;
  try {
    const c = { ...config, secretsDir: join(dir, 'missing') };
    const r = await handleRegisterWebhook(c, { url: 'https://hooks.example/status' });
    assert.equal(JSON.stringify(r).includes(secret), false);
    assert.equal(r.webhookId, 'hook-1');
    assert.equal(readFileSync(r.secretFile, 'utf8'), secret);
    assert.equal(statSync(r.secretFile).mode & 0o777, 0o600);
    const rotated = await handleRotateWebhookSecret(c, { webhookId: r.webhookId });
    assert.equal(JSON.stringify(rotated).includes(secret), false);
    for (const work of [
      handleRegisterWebhook(c, { url: 'https://hooks.example/status' }),
      handleRotateWebhookSecret(c, { webhookId: r.webhookId }),
    ]) {
      await assert.rejects(
        work,
        (e) =>
          !toToolError(e).message.includes(secret) &&
          /lost/.test(toToolError(e).message) &&
          /rotateWebhookSecret/.test(toToolError(e).hint ?? ''),
      );
    }
    const badDir = join(dir, 'file');
    writeFileSync(badDir, 'not a directory');
    await assert.rejects(
      handleRegisterWebhook({ ...c, secretsDir: badDir }, { url: 'https://hooks.example/status' }),
      (e) => !toToolError(e).message.includes(secret) && /lost/.test(toToolError(e).message),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('webhook logging never includes response secrets', async () => {
  const logs: Record<string, unknown>[] = [];
  const secret = 'whsec-no-log';
  await runWithLogSink(
    (_level, data) => logs.push(data),
    async () => {
      logEvent('warning', {
        event: 'request',
        method: 'POST',
        path: '/v2/webhooks',
        response: { id: 'hook-1', secret },
      });
      logEvent('error', { url: 'https://v2.example/v2/webhooks/hook-1/rotate', message: secret, body: { secret } });
    },
  );
  assert.equal(logs.length, 2);
  assert.equal(JSON.stringify(logs).includes(secret), false);
});
test('missing secrets directory, unsafe URLs and autonomous writes fail locally', async () => {
  const h = installV2Fetch({});
  restore = h.restore;
  await assert.rejects(
    handleRegisterWebhook(config, { url: 'https://hooks.example' }),
    (e) => toToolError(e).code === 'SECRETS_DIR_REQUIRED',
  );
  await assert.rejects(
    handleRotateWebhookSecret(config, { webhookId: 'h' }),
    (e) => toToolError(e).code === 'SECRETS_DIR_REQUIRED',
  );
  for (const url of ['http://hooks.example', 'https://hooks.example:444/', 'file:///tmp/hook', 'not-url'])
    await assert.rejects(
      handleRegisterWebhook({ ...config, secretsDir: '/tmp' }, { url }),
      (e) => toToolError(e).code === 'INVALID_ARGUMENTS',
    );
  for (const fn of [handleRegisterWebhook, handleRotateWebhookSecret, handleRetireWebhookSecret, handleDisableWebhook])
    await assert.rejects(
      fn(
        { ...config, executionMode: 'autonomous', secretsDir: '/tmp' },
        { webhookId: 'h', url: 'https://hooks.example' },
      ),
      (e) => toToolError(e).code === 'AUTONOMOUS_OPS_WRITE',
    );
  assert.equal(h.calls.length, 0);
});
test('ops is opt-in, read-only hides writes, and config reads EMPX_SECRETS_DIR', () => {
  const tools = [
    'analyticsOverview',
    'dashboardSummary',
    'listWebhooks',
    'registerWebhook',
    'rotateWebhookSecret',
    'retireWebhookSecret',
    'disableWebhook',
  ];
  assert.equal(enabledToolNames(config, tools).size, 0);
  const enabled = enabledToolNames({ ...config, toolsets: parseToolsets('ops'), readOnly: true }, tools);
  assert.deepEqual([...enabled].sort(), ['analyticsOverview', 'dashboardSummary', 'listWebhooks']);
  const env = {
    EMPX_API_KEY: 'k',
    EMPX_RPC_MODE: 'private',
    EMPX_RPC_URL: 'http://rpc',
    EMPX_SECRETS_DIR: '/private/secrets',
  };
  assert.equal(
    loadConfig({ ...env, EMPX_V2_API_URL: 'https://v2.example', EMPX_MAX_TIER: '2' }).secretsDir,
    '/private/secrets',
  );
});
test('webhook listing strips secrets even if echoed by a misconfigured API', async () => {
  const h = installV2Fetch({
    'GET /v2/webhooks': { body: { webhooks: [{ id: 'h', secret: 'must-not-leak', secrets: ['must-not-leak'] }] } },
  });
  restore = h.restore;
  const r = await handleListWebhooks(config, {});
  assert.equal(JSON.stringify(r).includes('must-not-leak'), false);
});
