import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rampPayloadHash, rampActionMessage, newRampAction } from './rampAction.js';
import type { UnsignedRampAction } from './rampAction.js';
interface Vector {
  name: string;
  payload: Record<string, unknown>;
  hash: string;
  action: UnsignedRampAction;
  message: string;
  restoreUndefined?: boolean;
}
const fixture: { source: { commit: string }; vectors: Vector[] } = JSON.parse(
  readFileSync(join(__dirname, '..', 'fixtures', 'ramp-vectors.json'), 'utf8'),
);
for (const v of fixture.vectors)
  test(`ramp canonical hash and message match upstream: ${v.name}`, () => {
    const payload = v.restoreUndefined ? { ...v.payload, omit: undefined, items: [undefined, 1] } : v.payload;
    assert.equal(rampPayloadHash(payload), v.hash);
    assert.equal(rampActionMessage(v.action), v.message);
  });
test('invalid numbers cannot be signed; fresh actions use a five-minute expiry and random nonce', () => {
  assert.throws(() => rampPayloadHash({ a: Infinity }), /RAMP_ACTION_INVALID/);
  const a = newRampAction('RAMP_PREVIEW', '0x' + 'ab'.repeat(20), 8453, { x: 1 }, 1800000000);
  assert.equal(a.expiresAt - a.timestamp, 300);
  assert.match(a.nonce, /^[0-9a-f]{32}$/);
  assert.equal(a.payloadHash, rampPayloadHash({ x: 1 }));
});
