import assert from 'node:assert/strict';
import test from 'node:test';

import { runWithLogSink, logEvent, type LogLevel } from './requestLog.js';
import { withRpcRetry } from '../runtime/rpcRetry.js';

test('logEvent outside a request is a no-op', () => {
  assert.doesNotThrow(() => logEvent('warning', { event: 'x' }));
});

test('a throwing sink never fails the call', async () => {
  const result = await runWithLogSink(
    () => {
      throw new Error('sink down');
    },
    async () => {
      logEvent('warning', {});
      return 42;
    },
  );
  assert.equal(result, 42);
});

test('transient RPC retries are logged as warnings on the request sink', async () => {
  const logs: Array<{ level: LogLevel; data: Record<string, unknown> }> = [];
  let calls = 0;
  const result = await runWithLogSink(
    (level, data) => logs.push({ level, data }),
    () =>
      withRpcRetry(
        async () => {
          calls += 1;
          if (calls < 3) throw Object.assign(new Error('bad response'), { code: 'SERVER_ERROR' });
          return 'ok';
        },
        { baseDelayMs: 1 },
      ),
  );
  assert.equal(result, 'ok');
  assert.equal(logs.length, 2);
  assert.equal(logs[0].level, 'warning');
  assert.equal(logs[0].data.event, 'rpc_retry');
  assert.equal(logs[0].data.attempt, 1);
});

test('webhook response and error bodies are redacted, unrelated logs are unchanged', async () => {
  const logs: Record<string, unknown>[] = [];
  await runWithLogSink(
    (_level, data) => logs.push(data),
    async () => {
      logEvent('warning', { url: 'https://v2.example/v2/webhooks', response: { secret: 'hidden' } });
      logEvent('warning', { event: 'ordinary', message: 'visible' });
    },
  );
  assert.equal(JSON.stringify(logs[0]).includes('hidden'), false);
  assert.deepEqual(logs[1], { event: 'ordinary', message: 'visible' });
});
