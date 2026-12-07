import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { handleCreateBurnerWallet } from './createBurnerWallet.js';
import { testConfig } from '../../test/testUtils.js';

test('the key goes to a 0600 file and is never returned', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'empx-burner-'));
  try {
    const result = await handleCreateBurnerWallet(testConfig({ burnerWalletDir: dir }), {});
    assert.deepEqual(Object.keys(result).sort(), ['address', 'keyFile', 'type']);
    assert.equal(result.keyFile, join(dir, `${result.address}.json`));

    const file = JSON.parse(await readFile(result.keyFile, 'utf8'));
    assert.equal(file.address, result.address);
    assert.match(file.privateKey, /^0x[0-9a-f]{64}$/);
    assert.equal(JSON.stringify(result).includes(file.privateKey), false);
    assert.equal((await stat(result.keyFile)).mode & 0o777, 0o600);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a mnemonic argument is refused', async () => {
  await assert.rejects(
    handleCreateBurnerWallet(testConfig({ burnerWalletDir: tmpdir() }), { mnemonic: 'test test test' }),
    /does not accept a mnemonic/,
  );
});
