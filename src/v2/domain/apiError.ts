// src/v2/apiError.ts
//
// A non-2xx answer from the V2 API. The body is the V2 error envelope,
// { error: { code, message, retryable, details? } } (openapi.yaml, schema Error),
// which is not the V1 Partner API shape. errors.ts classifies this.
import { HttpApiError } from '../../runtime/httpTransport.js';

export class V2ApiError extends HttpApiError {
  constructor(
    status: number,
    public readonly code: string,
    message: string,
    /** The server's own `retryable` flag. errors.ts decides what is actually retryable. */
    public readonly serverRetryable: boolean,
    public readonly details?: Record<string, unknown>,
    retryAfterMs?: number,
    public readonly requestId?: string,
  ) {
    super(message, status, { code, details }, retryAfterMs);
  }
}
