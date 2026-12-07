// src/requestLog.ts
//
// Request-scoped MCP logging. Retries happen deep inside handlers (and inside
// withRpcRetry calls nested in them), far from the Server object, so the sink
// travels in AsyncLocalStorage the same way the abort signal does in
// httpTransport.ts.
//
// Only warning and above are emitted. Until a client sends logging/setLevel the
// SDK forwards EVERY level (server/index.js isMessageIgnored returns false with
// no level set), so per-call debug lines would flood hosts that never asked.
import { AsyncLocalStorage } from 'node:async_hooks';

export type LogLevel = 'warning' | 'error';
export type LogSink = (level: LogLevel, data: Record<string, unknown>) => void;

const requestLog = new AsyncLocalStorage<LogSink>();

export function runWithLogSink<T>(sink: LogSink, fn: () => Promise<T>): Promise<T> {
  return requestLog.run(sink, fn);
}

/** No-op outside a request (unit tests, startup). Never throws: a failed log
 *  notification must not fail the tool call it describes. */
export function logEvent(level: LogLevel, data: Record<string, unknown>): void {
  try {
    const location = typeof data.path === 'string' ? data.path : typeof data.url === 'string' ? data.url : '';
    if (/\/v2\/webhooks(?:\/|$|[?#])/.test(location)) {
      const safe: Record<string, unknown> = { response: '[REDACTED]' };
      for (const key of ['event', 'method', 'status', 'attempt']) {
        if (typeof data[key] === 'string' || typeof data[key] === 'number') safe[key] = data[key];
      }
      safe.path = location.split(/[?#]/)[0];
      requestLog.getStore()?.(level, safe);
    } else requestLog.getStore()?.(level, data);
  } catch {
    /* logging is best-effort */
  }
}
