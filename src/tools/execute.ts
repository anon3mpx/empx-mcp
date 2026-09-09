import type { EmpxMcpConfig } from '../config.js';
import { withAgentId } from '../auth.js';
import { partnerApiPost } from '../partnerApiClient.js';

interface ExecuteArgs {
  from: { chainId: number; token: string; amount: string };
  to: { chainId: number; token: string; nativeAddress?: string };
  wallet: string;
  slippageBps?: number;
  urgency?: string;
  refundAddress?: string;
  nativeDstAddress?: string;
  routing?: string;
  maxSplits?: number;
  minSavingsBps?: number;
}

/** execute -- composite Partner API flow.
 *  same-chain: POST /swap-single-chain so partner quota and AgentPolicyGuard
 *  apply before calldata is returned.
 *  cross-chain: POST /quote, then POST /quote/select. */
export async function handleExecute(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const a = args as unknown as ExecuteArgs;

  if (a.from.chainId === a.to.chainId) {
    return partnerApiPost(config, '/swap-single-chain', withAgentId({
      chainId: a.from.chainId,
      tokenIn: a.from.token,
      tokenOut: a.to.token,
      amountIn: a.from.amount,
      recipient: a.wallet,
      slippageBps: a.slippageBps,
      routing: a.routing,
      maxSplits: a.maxSplits,
      minSavingsBps: a.minSavingsBps,
    }, config));
  }

  if (typeof a.slippageBps === 'number') {
    throw new Error(
      'execute: slippageBps is not supported for cross-chain quotes. ' +
      'Partner API /quote does not consume it, so the value would be silently ignored. ' +
      'Omit slippageBps, or use same-chain execute.',
    );
  }

  const quoteResult = await partnerApiPost(config, '/quote', {
    tokenIn: a.from.token,
    tokenOut: a.to.token,
    amountIn: a.from.amount,
    srcChainId: a.from.chainId,
    dstChainId: a.to.chainId,
    userAddress: a.wallet,
    refundAddress: a.refundAddress,
    nativeDstAddress: a.nativeDstAddress ?? a.to.nativeAddress,
    urgency: a.urgency,
  }) as { offerSet?: { offerSetId?: string; bestOfferId?: string; offers?: Array<{ offerId?: string }> } };

  const offerSetId = quoteResult.offerSet?.offerSetId;
  const offerId = quoteResult.offerSet?.bestOfferId ?? quoteResult.offerSet?.offers?.[0]?.offerId;
  if (!offerSetId || !offerId) {
    throw new Error('execute: /quote returned no offers for this cross-chain pair');
  }

  return partnerApiPost(config, '/quote/select', withAgentId({
    offerSetId,
    offerId,
    userAddress: a.wallet,
  }, config));
}
