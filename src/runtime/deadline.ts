// src/deadline.ts
import { RequestCancelledError, RequestTimeoutError } from './httpTransport.js';

/** Stops WAITING at the deadline or on cancellation. It cannot stop the RPC
 *  call itself -- ethers exposes no abort -- so a hung request finishes (or
 *  fails) in the background. Every tool it applies to is read-only, so nothing
 *  is left half-done. */
export function withDeadline<T>(work: Promise<T>, ms: number, name: string, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(new RequestCancelledError(`${name} was cancelled by the client.`));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(
        new RequestTimeoutError(
          `${name} did not finish within ${ms}ms (EMPX_TOOL_TIMEOUT_MS). The RPC endpoint is slow or ` +
            'unreachable; public RPCs often are. Retry, or set EMPX_RPC_MODE=private with a reliable EMPX_RPC_URL.',
        ),
      );
    }, ms);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    work.then(
      (v) => {
        cleanup();
        resolve(v);
      },
      (e) => {
        cleanup();
        reject(e);
      },
    );
  });
}
