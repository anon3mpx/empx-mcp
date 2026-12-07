import assert from 'node:assert/strict';
import test from 'node:test';

import { EmpxToolError, formatToolError, toToolError } from './errors.js';
import { HttpApiError, RequestTimeoutError, RequestCancelledError, parseRetryAfter } from './httpTransport.js';

const httpError = (status: number, body: unknown, retryAfterMs?: number) =>
  new HttpApiError(`request failed (${status})`, status, body, retryAfterMs);

test('own errors keep their code and retryability', () => {
  assert.deepEqual(toToolError(new EmpxToolError('INVALID_ARGUMENTS', 'from is required')), {
    code: 'INVALID_ARGUMENTS',
    message: 'from is required',
    retryable: false,
  });
});

test('the HTTP error code and message come from the body', () => {
  const e = toToolError(httpError(403, { error: 'POLICY_VIOLATION', message: 'over daily cap' }));
  assert.deepEqual(e, { code: 'POLICY_VIOLATION', message: 'over daily cap', retryable: false, httpStatus: 403 });
});

test('429 is retryable and carries Retry-After', () => {
  const e = toToolError(httpError(429, { error: 'RATE_LIMITED' }, 2000));
  assert.equal(e.retryable, true);
  assert.equal(e.retryAfterMs, 2000);
  assert.equal(e.code, 'RATE_LIMITED');
});

test('5xx is retryable except 501; bodies without a code get HTTP_<status>', () => {
  assert.equal(toToolError(httpError(503, {})).retryable, true);
  assert.equal(toToolError(httpError(503, {})).code, 'HTTP_503');
  assert.equal(toToolError(httpError(501, { error: 'MULTI_HOP_EXECUTION_PENDING' })).retryable, false);
});

test('only self-clearing 409s are retryable', () => {
  assert.equal(toToolError(httpError(409, { error: 'OFFER_SELECTION_IN_FLIGHT' })).retryable, true);
  assert.equal(toToolError(httpError(409, { error: 'OFFER_UNAVAILABLE' })).retryable, false);
});

test('an HTML 404 means no route answered, not a missing record', () => {
  assert.equal(toToolError(httpError(404, 'No EmpX API route answers at ...')).code, 'ENDPOINT_NOT_AVAILABLE');
  assert.equal(toToolError(httpError(404, { error: 'NOT_FOUND' })).code, 'NOT_FOUND');
});

test('any HttpApiError classifies the same way', () => {
  const e = toToolError(new HttpApiError('request failed (400)', 400, { error: 'SIGNATURE_EXPIRED' }));
  assert.equal(e.code, 'SIGNATURE_EXPIRED');
  assert.equal(e.retryable, false);
});

test('timeouts retry, cancellations do not', () => {
  assert.equal(toToolError(new RequestTimeoutError('Request timed out after 5ms: x')).code, 'TIMEOUT');
  assert.equal(toToolError(new RequestTimeoutError('t')).retryable, true);
  assert.equal(toToolError(new RequestCancelledError('c')).retryable, false);
});

test('transient RPC failures retry; recognised RPC call failures do not', () => {
  const transient = toToolError(Object.assign(new Error('bad response'), { code: 'SERVER_ERROR' }));
  assert.deepEqual([transient.code, transient.retryable], ['RPC_UNAVAILABLE', true]);
  const wrongChain = toToolError(new Error('Cannot convert undefined to a BigInt'));
  assert.deepEqual([wrongChain.code, wrongChain.retryable], ['RPC_CALL_FAILED', false]);
  assert.match(wrongChain.message, /findTokens/);
  assert.equal(toToolError(new Error('something else')).code, 'TOOL_ERROR');
});

test('a retryable failure on executeAndSend tells the agent to reuse its idempotencyKey', () => {
  const e = toToolError(new RequestTimeoutError('t'), 'executeAndSend');
  assert.match(e.hint ?? '', /same idempotencyKey/);
  assert.equal(toToolError(new RequestTimeoutError('t'), 'quote').hint, undefined, 'reads need no warning');
  assert.equal(toToolError(new RequestTimeoutError('t'), 'executeBasket').hint, undefined, 'backend dedupes');
});

test('formatToolError is one JSON object under "error"', () => {
  const parsed = JSON.parse(formatToolError(httpError(503, {}), 'quote'));
  assert.deepEqual(Object.keys(parsed), ['error']);
  assert.equal(parsed.error.retryable, true);
});

test('parseRetryAfter handles seconds and HTTP dates', () => {
  assert.equal(parseRetryAfter('3'), 3000);
  assert.equal(parseRetryAfter(null), undefined);
  assert.equal(parseRetryAfter('soon'), undefined);
  const now = Date.parse('2026-09-24T00:00:00Z');
  assert.equal(parseRetryAfter('Thu, 24 Sep 2026 00:00:05 GMT', now), 5000);
});
