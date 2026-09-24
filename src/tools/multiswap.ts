import type { EmpxMcpConfig } from '../config.js';
import { withAgentId } from '../auth.js';
import { partnerApiPost } from '../partnerApiClient.js';
import { withBasketConstraints } from './simpleTools.js';

/** multiswap -- convenience wrapper, no separate route (verified: no
 *  matching router.post() exists in PartnerAPI.ts; agentTools.ts:261-275
 *  confirms it's schema-only). Forces mode:'multi-to-one' on the same
 *  POST /basket/quote route the `basket` tool uses. */
export async function handleMultiswap(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const { inputs, outputToken, outputChainId, recipient, ...rest } = args;
  return partnerApiPost(config, '/basket/quote', withBasketConstraints(withAgentId({
    ...rest,
    mode: 'multi-to-one',
    inputs,
    outputs: [{ chainId: outputChainId, token: outputToken, allocationBps: 10000, recipient }],
  }, config)));
}
