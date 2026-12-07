// src/progress.ts
//
// Request-scoped MCP progress notifications. Deep HTTP/SSE helpers emit updates
// through AsyncLocalStorage when the client attached `_meta.progressToken` to
// the tool call. No-op when no progress token was provided.
import { AsyncLocalStorage } from 'node:async_hooks';

export type ProgressSink = (progress: number, message?: string) => void;

const requestProgress = new AsyncLocalStorage<ProgressSink>();

export function runWithProgressSink<T>(sink: ProgressSink | undefined, fn: () => Promise<T>): Promise<T> {
  return sink ? requestProgress.run(sink, fn) : fn();
}

export function hasProgressSink(): boolean {
  return requestProgress.getStore() !== undefined;
}

/** Best-effort progress emission; never throws. */
export function reportProgress(progress: number, message?: string): void {
  try {
    requestProgress.getStore()?.(progress, message);
  } catch {
    /* progress notifications are best-effort */
  }
}
