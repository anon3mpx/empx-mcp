// src/v2/errorMap.ts
//
// Maps a V2 error envelope, { error: { code, message, retryable, details } }, to
// the ToolError an agent receives. Codes and `details.code` values are those of
// empx-core/docs/integrators/openapi.yaml (schema Error), read 2026-11-15.
//
// Rules:
//   * These are never retryable, whatever the server flag says, because the same
//     request fails again until something changes: QUOTE_MISMATCH,
//     INVALID_SLIPPAGE, REQUOTE_REQUIRED, POLICY_DENIED, and the six 403
//     module-authorization codes.
//   * POLICY_DENIED keeps `details` whole, so `details.code` survives.
//   * Everything else is retryable when the server says so or the status is
//     429/502/503/504 (the same set the V2 SDK retries).
import type { ToolError } from '../../runtime/errors.js';
import type { V2ApiError } from './apiError.js';

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

const AUTHZ_RECOVERY: Readonly<Record<string, string>> = {
  SCOPE_MISSING:
    'This API key lacks the scope for this call. Ask the key owner to add it. `crosschain:wallet` is only for ' +
    "partner keys whose integrator passes the user's own wallet signatures; never put it on an agent key.",
  MODULE_NOT_ENABLED:
    'This account does not have the cross-chain module enabled. Ask EMPX to enable it; no argument change helps.',
  KILL_SWITCH_OFF:
    'New work of this kind is switched off by the operator. Status and recovery calls still work; try again later.',
  UNKNOWN_MODULE:
    'The API does not know this module. EMPX_V2_API_URL probably points at the wrong deployment; ask the operator.',
  UNKNOWN_VERSION:
    'The API does not serve this version. EMPX_V2_API_URL probably points at the wrong deployment; ask the operator.',
  UNKNOWN_ACTION:
    'The API does not know this action. EMPX_V2_API_URL probably points at the wrong deployment, or this empx-mcp is out of date.',
};

const POLICY_RECOVERY: ReadonlyArray<[RegExp, string]> = [
  [
    /^api_key_order_limit$/,
    "This API key has a per-order USD spend cap and this order exceeds it. Reduce the amount or ask the key owner to raise the key's cap.",
  ],
  [
    /^api_key_daily_limit$/,
    "This API key has reached its rolling 24-hour USD spend cap. Wait for capacity or ask the key owner to raise the key's cap.",
  ],
  [
    /^api_key_unpriced$/,
    'This API key has a USD spend cap and the input asset has no independent USD price. Use a priced asset or ask the key owner.',
  ],
  [/^agent_opt_in_unpriced_not_allowed$/, "The owner's acceptUnpriced opt-in is required; an agent cannot grant it."],
  [
    /^economic_unpriced_unhealthy$/,
    "The price feed is unhealthy; this offer can't be accepted. Try later or pick another offer.",
  ],
  [
    /^two_hop_second_signature_pending_d11$/,
    'A two-order journey needs a second signature that only a wallet-facing integrator (a key holding ' +
      'crosschain:wallet) may start. An API-key or agent caller has no approved path until D11. Use a direct route.',
  ],
  [
    /^session_/,
    'A D11 session module refused the second signature. The owner must grant a valid session; the agent cannot.',
  ],
  [
    /^agent_opt_in_/,
    "This route needs the key owner's explicit, expiring opt-in naming the provider, asset, recipient and limits. " +
      'The agent cannot grant it. Pick a route that does not need it, or ask the owner.',
  ],
  [/^economic_/, 'The economic policy refused this route. Quote again and choose another offer.'],
  [
    /^terms_do_not_match_receipt$/,
    'The new terms must spend exactly what was received, to the same recipient, with a firm floor. Request a fresh restart quote.',
  ],
  [
    /^(preview_tampered|preview_without_floor|first_hop_must_deliver_to_sender|legs_do_not_chain|not_a_transfer)$/,
    'The journey is malformed or was altered. Quote it again and send it back unchanged.',
  ],
];

const HINTS: Readonly<Record<string, string>> = {
  SOLANA_TX_MODIFIED:
    'Please sign the transaction exactly as given, without priority-fee or compute-budget changes. Never silently retry.',
  SOLANA_INSUFFICIENT_BALANCE: 'Fund the Solana wallet for the transfer and network fee, then quote again.',
  SOLANA_SUBMIT_FAILED: 'The trusted RPC could not submit the transaction. Check status before retrying.',
  COMPOSITION_MISMATCH: 'Quote again and select the primary and gas top-up from the same quote response.',
  COMPOSITION_PRIMARY_NOT_ALLOWED:
    'Choose a single-order non-Gas.zip primary, not a Garden native-source or journey restart.',
  BRIDGE_WEBHOOK_SIGNATURE_INVALID: 'The Bridge webhook signature is invalid. Only Bridge may call this endpoint.',
  RAMP_BODY_TOO_LARGE: 'Reduce the ramp request body to the documented size limit.',
  RAMP_SIGNATURE_INVALID: 'Have the wallet sign the prepared ramp message with personal_sign.',
  RAMP_ACTION_MISMATCH: 'Re-prepare the intended ramp operation and sign its exact message.',
  RAMP_PAYLOAD_MISMATCH: 'Re-prepare the ramp action; never alter the signed payload.',
  RAMP_ACTION_EXPIRED: 'Re-prepare the ramp action and sign the fresh message.',
  RAMP_NONCE_REUSED: 'Re-prepare the ramp action with a fresh nonce and signature.',
  RAMP_GRANT_REQUIRED: 'The owner must create a live ramp grant for this operation.',
  RAMP_GRANT_LIMIT: 'The owner must change the ramp grant limit or approve a smaller transfer.',
  RAMP_LEG2_INTENT_INVALID: 'Report the correct completed on-ramp leg-two intent.',
  RAMP_AGENT_AUTHORITY_INVALID: 'The owner must grant the authenticated agent authority for this wallet.',
  QUOTE_MISMATCH:
    'The journey sent is not what the plan determines. Quote again and commit the planId it returns. Never edit a plan or a journey.',
  INVALID_SLIPPAGE:
    'slippageBps must be an integer from 0 to 1000; it is rejected, never clamped. Omit it to take the server default ' +
    '(the journey then shows slippage.origin "default"), or send a valid value.',
  REQUOTE_REQUIRED:
    'The quote can no longer be used as it is (price, expiry or terms changed). Quote again, show the new journey ' +
    '(minimumOutput, slippage) and commit that.',
  CONFLICT:
    'The state does not allow this now, or this Idempotency-Key was used with a different body. Check status first; use a new key only for a new request.',
};

const NEVER_RETRYABLE = new Set([
  'QUOTE_MISMATCH',
  'INVALID_SLIPPAGE',
  'REQUOTE_REQUIRED',
  'POLICY_DENIED',
  ...Object.keys(AUTHZ_RECOVERY),
  'SOLANA_TX_MODIFIED',
  'SOLANA_INSUFFICIENT_BALANCE',
  'COMPOSITION_MISMATCH',
  'COMPOSITION_PRIMARY_NOT_ALLOWED',
  'BRIDGE_WEBHOOK_SIGNATURE_INVALID',
  'RAMP_BODY_TOO_LARGE',
  'RAMP_SIGNATURE_INVALID',
  'RAMP_ACTION_MISMATCH',
  'RAMP_PAYLOAD_MISMATCH',
  'RAMP_ACTION_EXPIRED',
  'RAMP_NONCE_REUSED',
  'RAMP_GRANT_REQUIRED',
  'RAMP_GRANT_LIMIT',
  'RAMP_LEG2_INTENT_INVALID',
  'RAMP_AGENT_AUTHORITY_INVALID',
]);

/** A retryable 409: an earlier order from the same sender to the same recipient on the same route is still waiting
 *  for its deposit, or this same request is still being committed. */
const CONFLICT_RETRYABLE =
  'Something earlier is still in progress: an order from the same sender to the same recipient on the same route ' +
  'waiting for its deposit, or this request still being committed. Wait retryAfterMs, then retry with the SAME ' +
  'idempotencyKey. Do not send a second deposit for the earlier order.';

export function classifyV2(err: V2ApiError): ToolError {
  const details = err.details;
  const recovery = typeof details?.recovery === 'string' ? details.recovery : undefined;
  let hint: string | undefined = recovery ?? AUTHZ_RECOVERY[err.code] ?? HINTS[err.code];
  if (err.code === 'POLICY_DENIED') {
    const sub = typeof details?.code === 'string' ? details.code : undefined;
    hint =
      recovery ??
      (sub ? POLICY_RECOVERY.find(([re]) => re.test(sub))?.[1] : undefined) ??
      'The policy refused this request. details.code says which rule; the agent cannot change it.';
  }
  const retryable = !NEVER_RETRYABLE.has(err.code) && (err.serverRetryable || RETRYABLE_STATUS.has(err.status));
  if (err.code === 'CONFLICT' && retryable && !recovery) hint = CONFLICT_RETRYABLE;
  const retryAfterMs =
    err.retryAfterMs ?? (typeof details?.retryAfterSec === 'number' ? details.retryAfterSec * 1000 : undefined);
  return {
    code: err.code,
    message: err.message,
    retryable,
    httpStatus: err.status,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(hint ? { hint } : {}),
    ...(details ? { details } : {}),
    ...(err.requestId ? { requestId: err.requestId } : {}),
  };
}
