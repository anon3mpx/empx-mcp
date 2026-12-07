import { Interface } from 'ethers';
import { evmChainId } from '../../runtime/caip.js';
import { EmpxToolError } from '../../runtime/errors.js';
import type { V2IntentStatus } from '../clients/client.js';
const abi = new Interface(['function claim(bytes32 key, address to)']);

/** Information only: the user's wallet sends this transaction; this server never does. */
export function claimCall(
  claim: NonNullable<V2IntentStatus['claim']>,
  to = claim.recipient,
): { chainId: number; to: string; data: string; value: '0' } {
  if (!claim.chain.startsWith('eip155:'))
    throw new EmpxToolError('UNSUPPORTED_CHAIN', `Claims require an EVM chain, not ${claim.chain}.`);
  return {
    chainId: evmChainId(claim.chain),
    to: claim.settler,
    data: abi.encodeFunctionData('claim', [claim.key, to]),
    value: '0',
  };
}
