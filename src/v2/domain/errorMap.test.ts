import assert from 'node:assert/strict';
import test from 'node:test';

import { toToolError, formatToolError } from '../../runtime/errors.js';
import { V2ApiError } from './apiError.js';

const err = (
  status: number,
  code: string,
  retryable = false,
  details?: Record<string, unknown>,
  retryAfterMs?: number,
) => new V2ApiError(status, code, `${code} message`, retryable, details, retryAfterMs, 'req-12345678');

test('the V2 envelope is parsed into code, message and retryable, with the request id', () => {
  const e = toToolError(err(400, 'INVALID_REQUEST'));
  assert.equal(e.code, 'INVALID_REQUEST');
  assert.equal(e.message, 'INVALID_REQUEST message');
  assert.equal(e.retryable, false);
  assert.equal(e.httpStatus, 400);
  assert.equal(e.requestId, 'req-12345678');
});

for (const code of ['QUOTE_MISMATCH', 'INVALID_SLIPPAGE', 'REQUOTE_REQUIRED', 'POLICY_DENIED']) {
  test(`${code} is never retryable, even when the server says so`, () => {
    const e = toToolError(err(code === 'POLICY_DENIED' ? 403 : 400, code, true));
    assert.equal(e.retryable, false);
    assert.ok(e.hint && e.hint.length > 0, 'has recovery text');
  });
}

test('POLICY_DENIED keeps details.code and explains the D11 refusal', () => {
  const e = toToolError(err(403, 'POLICY_DENIED', false, { code: 'two_hop_second_signature_pending_d11' }));
  assert.deepEqual(e.details, { code: 'two_hop_second_signature_pending_d11' });
  assert.match(e.hint ?? '', /crosschain:wallet/);
  assert.match(e.hint ?? '', /direct route/);
});

test('agent opt-in and economic POLICY_DENIED codes get their own recovery text', () => {
  assert.match(toToolError(err(403, 'POLICY_DENIED', false, { code: 'agent_opt_in_required' })).hint ?? '', /opt-in/);
  assert.match(
    toToolError(err(403, 'POLICY_DENIED', false, { code: 'economic_blocked' })).hint ?? '',
    /economic policy/,
  );
});

const AUTHZ = [
  'UNKNOWN_MODULE',
  'UNKNOWN_VERSION',
  'UNKNOWN_ACTION',
  'SCOPE_MISSING',
  'MODULE_NOT_ENABLED',
  'KILL_SWITCH_OFF',
];
for (const code of AUTHZ) {
  test(`403 ${code} is non-retryable with recovery text`, () => {
    const e = toToolError(err(403, code, true));
    assert.equal(e.retryable, false);
    assert.equal(e.code, code);
    assert.ok(e.hint && e.hint.length > 20);
  });
}

test('SCOPE_MISSING says what crosschain:wallet is for and that an agent key must not hold it', () => {
  const h = toToolError(err(403, 'SCOPE_MISSING')).hint ?? '';
  assert.match(h, /crosschain:wallet/);
  assert.match(h, /own wallet signatures/);
  assert.match(h, /never put it on an agent key/);
});

test('retryable follows the server flag or 429/502/503/504; Retry-After is kept', () => {
  assert.equal(toToolError(err(500, 'INTERNAL', false)).retryable, false);
  assert.equal(toToolError(err(500, 'PROVIDER_TIMEOUT', true)).retryable, true);
  const limited = toToolError(err(429, 'RATE_LIMITED', false, undefined, 2000));
  assert.equal(limited.retryable, true);
  assert.equal(limited.retryAfterMs, 2000);
  assert.equal(toToolError(err(503, 'BREAKER_OPEN')).retryable, true);
});

test('formatToolError serialises the V2 error with details', () => {
  const body = JSON.parse(
    formatToolError(err(403, 'POLICY_DENIED', false, { code: 'agent_opt_in_expired' }), 'commitTransfer'),
  );
  assert.equal(body.error.details.code, 'agent_opt_in_expired');
});

for (const code of [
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
]) {
  test(`${code} requires action rather than automatic retry`, () => {
    const e = toToolError(err(502, code, true));
    assert.equal(e.retryable, false);
    assert.ok(e.hint);
  });
}
test('Solana submission failures and economic opt-ins have actionable recovery', () => {
  assert.equal(toToolError(err(502, 'SOLANA_SUBMIT_FAILED')).retryable, true);
  assert.match(toToolError(err(422, 'SOLANA_TX_MODIFIED')).hint ?? '', /sign the transaction exactly as given/);
  assert.match(
    toToolError(err(403, 'POLICY_DENIED', false, { code: 'agent_opt_in_unpriced_not_allowed' })).hint ?? '',
    /acceptUnpriced/,
  );
  assert.match(
    toToolError(err(403, 'POLICY_DENIED', false, { code: 'economic_unpriced_unhealthy' })).hint ?? '',
    /unhealthy/,
  );
});

test('API key spend-cap POLICY_DENIED codes get actionable recovery text', () => {
  assert.match(
    toToolError(err(403, 'POLICY_DENIED', false, { code: 'api_key_order_limit' })).hint ?? '',
    /per-order USD spend cap/,
  );
  assert.match(
    toToolError(err(403, 'POLICY_DENIED', false, { code: 'api_key_daily_limit' })).hint ?? '',
    /rolling 24-hour USD spend cap/,
  );
  assert.match(
    toToolError(err(403, 'POLICY_DENIED', false, { code: 'api_key_unpriced' })).hint ?? '',
    /independent USD price/,
  );
});

test('a retryable 409 CONFLICT (an earlier order awaits its deposit) says wait and retry with the same key', () => {
  const fromHeader = toToolError(err(409, 'CONFLICT', true, undefined, 30_000));
  assert.equal(fromHeader.retryable, true);
  assert.equal(fromHeader.retryAfterMs, 30_000);
  assert.match(fromHeader.hint!, /SAME idempotencyKey/);
  const fromDetails = toToolError(err(409, 'CONFLICT', true, { retryAfterSec: 12 }));
  assert.equal(fromDetails.retryAfterMs, 12_000);
  const final = toToolError(err(409, 'CONFLICT', false));
  assert.equal(final.retryable, false);
  assert.doesNotMatch(final.hint!, /SAME idempotencyKey/);
});
