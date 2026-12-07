import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, statSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeSecretFile } from './secretFile.js';
test('secret files are private, exclusive and cannot escape the configured directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'empx-secret-'));
  try {
    const target = join(dir, 'new');
    const secret = 'whsec-not-for-output';
    const file = writeSecretFile(target, 'hook-1', 'secret', secret);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(target).mode & 0o777, 0o700);
    assert.equal(readFileSync(file, 'utf8'), secret);
    assert.throws(
      () => writeSecretFile(target, 'hook-1', 'secret', 'replacement'),
      (e) => e instanceof Error && !e.message.includes('replacement'),
    );
    assert.equal(readFileSync(file, 'utf8'), secret);
    assert.throws(() => writeSecretFile(target, '../escape', 'secret', secret));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
