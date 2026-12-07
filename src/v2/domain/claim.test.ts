import assert from 'node:assert/strict';
import test from 'node:test';
import { id, Interface } from 'ethers';
import { claimCall } from './claim.js';
import { toToolError } from '../../runtime/errors.js';
const claim = {
  chain: 'eip155:8453',
  settler: '0x1111111111111111111111111111111111111111',
  key: `0x${'ab'.repeat(32)}`,
  recipient: '0x2222222222222222222222222222222222222222',
  token: '0x3333333333333333333333333333333333333333',
  amount: '123',
};
test('claim calldata encodes the key and recipient for the settler on the correct chain', () => {
  const tx = claimCall(claim);
  assert.equal(tx.chainId, 8453);
  assert.equal(tx.to, claim.settler);
  assert.equal(tx.value, '0');
  assert.equal(tx.data.slice(0, 10), id('claim(bytes32,address)').slice(0, 10));
  const decoded = new Interface(['function claim(bytes32 key,address to)']).decodeFunctionData('claim', tx.data);
  assert.equal(decoded[0], claim.key);
  assert.equal(decoded[1], claim.recipient);
});
test('claim cannot be constructed for a non-EVM chain', () => {
  assert.throws(
    () => claimCall({ ...claim, chain: 'solana:mainnet' }),
    (e) => toToolError(e).code === 'UNSUPPORTED_CHAIN',
  );
});
