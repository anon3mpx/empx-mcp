import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Wallet, encryptKeystoreJsonSync, verifyMessage } from 'ethers';

import { loadAgentWallet } from './agentWallet.js';
import { loadConfig } from '../config/config.js';

function autonomousConfig(env: Record<string, string>) {
  return loadConfig({
    EMPX_API_KEY: 'k',
    EMPX_RPC_MODE: 'private',
    EMPX_RPC_URL: 'https://rpc.example',
    EMPX_V2_API_URL: 'https://v2.example',
    EMPX_MAX_TIER: '2',
    EMPX_EXECUTION_MODE: 'autonomous',
    EMPX_SIGNER_MAX_TX_USD: '1',
    EMPX_SIGNER_MAX_DAILY_USD: '1',
    EMPX_SIGNER_STATE_DIR: mkdtempSync(join(tmpdir(), 'state-')),
    ...env,
  });
}

test('an existing wallet loads from an encrypted keystore with a password file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'keys-'));
  const owner = Wallet.createRandom();
  const keystore = encryptKeystoreJsonSync({ address: owner.address, privateKey: owner.privateKey }, 'hunter2', {
    scrypt: { N: 1024 },
  });
  writeFileSync(join(dir, 'ks.json'), keystore);
  writeFileSync(join(dir, 'pw'), 'hunter2\n');

  const wallet = await loadAgentWallet(
    autonomousConfig({
      EMPX_SIGNER_KEY_FILE: join(dir, 'ks.json'),
      EMPX_SIGNER_PASSWORD_FILE: join(dir, 'pw'),
    }),
  );
  assert.equal(wallet.address, owner.address);
  assert.equal(wallet.source, 'keystore');
  assert.equal(verifyMessage('hi', await wallet.signMessage('hi')), owner.address);

  await assert.rejects(
    loadAgentWallet(autonomousConfig({ EMPX_SIGNER_KEY_FILE: join(dir, 'ks.json'), EMPX_SIGNER_PASSWORD: 'wrong' })),
    /could not be decrypted/,
  );
  await assert.rejects(
    loadAgentWallet(autonomousConfig({ EMPX_SIGNER_KEY_FILE: join(dir, 'ks.json') })),
    /EMPX_SIGNER_PASSWORD_FILE/,
  );
});

test('a createBurnerWallet file loads, and a second process for the same wallet is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'keys-'));
  const burner = Wallet.createRandom();
  const keyFile = join(dir, 'burner.json');
  writeFileSync(keyFile, JSON.stringify({ address: burner.address, privateKey: burner.privateKey }), { mode: 0o600 });

  const config = autonomousConfig({ EMPX_SIGNER_KEY_FILE: keyFile });
  const wallet = await loadAgentWallet(config);
  assert.equal(wallet.address, burner.address);
  assert.equal(wallet.source, 'burner-file');
  // Same state dir, same address: the lock (held by this live pid) blocks it.
  await assert.rejects(loadAgentWallet(config), /already in use/);
});

test('a file that is neither keystore nor burner is rejected', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'keys-'));
  writeFileSync(join(dir, 'x.json'), '{"hello":1}');
  await assert.rejects(loadAgentWallet(autonomousConfig({ EMPX_SIGNER_KEY_FILE: join(dir, 'x.json') })), /V3 keystore/);
});
