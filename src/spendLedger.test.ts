import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SpendLedger } from './spendLedger.js';

const ADDRESS = '0xAbC0000000000000000000000000000000000001';

test('spend and idempotency records survive a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-'));
  const first = new SpendLedger(dir, ADDRESS);
  first.reserve('a', 40);
  first.recordIdempotent('k1', 'fp', { status: 'completed' });

  const restarted = new SpendLedger(dir, ADDRESS);
  assert.equal(restarted.spentToday(), 40);
  assert.deepEqual(restarted.getIdempotent('k1')?.result, { status: 'completed' });
});

test('entries older than 24h drop out; released reservations never count', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-'));
  let now = 1_000_000_000;
  const ledger = new SpendLedger(dir, ADDRESS, () => now);
  ledger.reserve('old', 30);
  ledger.recordIdempotent('k', 'fp', {});
  now += 12 * 3600_000;
  ledger.reserve('new', 20);
  ledger.reserve('cancelled', 999);
  ledger.release('cancelled');
  assert.equal(ledger.spentToday(), 50);
  now += 12 * 3600_000 + 1;
  assert.equal(ledger.spentToday(), 20);
  assert.equal(ledger.getIdempotent('k'), undefined);
});

test('a corrupt ledger fails loudly instead of resetting the cap', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-'));
  writeFileSync(join(dir, `${ADDRESS.toLowerCase()}.ledger.json`), '{not json');
  assert.throws(() => new SpendLedger(dir, ADDRESS), /unreadable/);
});
