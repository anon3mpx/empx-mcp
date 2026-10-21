// src/errors.ts
//
// One error shape for every failed tool call, so an agent can decide what to
// do without parsing prose:
//
//   { "error": { "code", "message", "retryable", "httpStatus"?, "retryAfterMs"?, "hint"? } }
//
// `retryable` answers exactly one question: would sending the SAME request
// again plausibly succeed? Rate limits, timeouts, 5xx and flaky RPCs: yes.
// Bad arguments, policy denials, missing routes, disabled tools: no -- the
// agent must change something first.
//
// It is sent as text content, NOT structuredContent: the SDK Client validates
// structuredContent against the tool's outputSchema even when isError is set
// (client/index.js callTool), and an error body never matches a success schema.
import { HttpApiError, RequestCancelledError, RequestTimeoutError } from './partnerApiClient.js';
import { explainRpcError, isTransientRpcError } from './rpcRetry.js';
import { TOOL_ANNOTATIONS } from './toolAnnotations.js';
import { V2ApiError } from './v2/apiError.js';
import { classifyV2 } from './v2/errorMap.js';

export interface ToolError {
  code: string;
  message: string;
  retryable: boolean;
  httpStatus?: number;
  retryAfterMs?: number;
  hint?: string;
  /** V2 only: the API's `error.details`, kept whole (POLICY_DENIED carries `details.code`). */
  details?: Record<string, unknown>;
  /** V2 only: x-request-id of the failed call. Quote it to support. */
  requestId?: string;
}

/** Thrown by this server's own checks when the code and retryability are
 *  known up front (bad arguments, disabled tool, reused idempotency key). */
export class EmpxToolError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable = false,
    public readonly hint?: string,
  ) {
    super(message);
  }
}

const RETRYABLE_HTTP = new Set([408, 425, 429, 500, 502, 503, 504]);
/** 409s that clear on their own, as opposed to OFFER_UNAVAILABLE, which needs a
 *  different offer. From PartnerAPI.ts /quote/select. */
const RETRYABLE_CONFLICT_CODES = new Set(['OFFER_SELECTION_IN_FLIGHT']);

export function toToolError(err: unknown, tool?: string): ToolError {
  const base = classify(err);
  const hint = base.hint ?? (base.retryable ? retryHintFor(tool, base.code) : undefined);
  return hint ? { ...base, hint } : base;
}

export function formatToolError(err: unknown, tool?: string): string {
  return JSON.stringify({ error: toToolError(err, tool) });
}

function classify(err: unknown): ToolError {
  if (err instanceof EmpxToolError) {
    return { code: err.code, message: err.message, retryable: err.retryable, ...(err.hint ? { hint: err.hint } : {}) };
  }
  if (err instanceof RequestTimeoutError) {
    return { code: 'TIMEOUT', message: err.message, retryable: true };
  }
  if (err instanceof RequestCancelledError) {
    return { code: 'CANCELLED', message: err.message, retryable: false };
  }
  if (err instanceof V2ApiError) return classifyV2(err);
  if (err instanceof HttpApiError) return classifyHttp(err);

  const message = explainRpcError(err);
  if (isTransientRpcError(err)) {
    return { code: 'RPC_UNAVAILABLE', message, retryable: true };
  }
  // explainRpcError only rewrites messages it recognises as RPC call failures
  // (wrong-chain token, empty contract, bad checksum, compute cap). Those need
  // a different argument or RPC, not a retry.
  const raw = err instanceof Error ? err.message : String(err);
  return { code: message !== raw ? 'RPC_CALL_FAILED' : 'TOOL_ERROR', message, retryable: false };
}

function classifyHttp(err: HttpApiError): ToolError {
  const body = err.body as { error?: unknown; message?: unknown } | string | null;
  const bodyCode = body && typeof body === 'object' && typeof body.error === 'string' ? body.error : undefined;
  const bodyMessage = body && typeof body === 'object' && typeof body.message === 'string' ? body.message : undefined;

  let code = bodyCode ?? `HTTP_${err.status}`;
  // readBody turns a non-JSON 404 into a plain-string explanation: no route
  // matched (endpoint not deployed, or Partner API off). No retry fixes that.
  if (err.status === 404 && typeof body === 'string') code = 'ENDPOINT_NOT_AVAILABLE';

  const retryable =
    RETRYABLE_HTTP.has(err.status) ||
    (err.status === 409 && bodyCode !== undefined && RETRYABLE_CONFLICT_CODES.has(bodyCode));

  return {
    code,
    message: bodyMessage ?? (typeof body === 'string' ? body : err.message),
    retryable,
    httpStatus: err.status,
    ...(err.retryAfterMs !== undefined ? { retryAfterMs: err.retryAfterMs } : {}),
  };
}

/** A retryable error on a call with side effects may still have taken effect
 *  (the request can reach the backend and time out on the way back). */
function retryHintFor(tool: string | undefined, code: string): string | undefined {
  if (!tool) return undefined;
  const a = TOOL_ANNOTATIONS[tool];
  if (!a || a.readOnlyHint !== false || a.idempotentHint === true) return undefined;
  if (tool === 'execute') {
    return 'Retry with the same idempotencyKey. Without one, a retry after ' +
      `${code === 'TIMEOUT' ? 'a timeout' : 'this error'} can open a second intent.`;
  }
  if (tool === 'executeAndSend') {
    // It returns, never throws, once anything is broadcast.
    return 'Nothing was sent. Retry with the same idempotencyKey.';
  }
  if (tool === 'submitIntentAction') {
    return 'The action may already have been recorded. Check status before retrying; a retry needs a new signature and nonce.';
  }
  return 'This call may already have taken effect. Check current state before retrying.';
}
