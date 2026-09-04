import type { EmpxMcpConfig } from '../config.js';
import { withAgentId } from '../auth.js';
import { partnerApiPost, partnerApiGet } from '../partnerApiClient.js';

interface QuoteArgs {
  from: { chainId: number; token: string; amount: string };
  to: { chainId: number; token: string };
  wallet: string;
  slippageBps?: number;
  agentId?: string;
}

/** The `quote`/`simulate` tool schemas both use {from,to,wallet} (matching
 *  execute's shape, per agentTools.ts) but /quote and /simulate's real
 *  request body is FLAT -- {tokenIn,tokenOut,amountIn,srcChainId,dstChainId,
 *  userAddress} (verified against quoteCodec.ts:34-50's parseQuoteRequest).
 *  Forwarding the tool's nested args as-is would silently mismatch the
 *  route's actual field names -- reshape explicitly, don't guess it's a
 *  passthrough just because both are JSON objects. */
function toQuoteRequestBody(args: Record<string, unknown>): Record<string, unknown> {
  const a = args as unknown as QuoteArgs;
  return {
    tokenIn: a.from.token,
    tokenOut: a.to.token,
    amountIn: a.from.amount,
    srcChainId: a.from.chainId,
    dstChainId: a.to.chainId,
    userAddress: a.wallet,
    slippageBps: a.slippageBps,
    agentId: a.agentId,
  };
}

/** quote -- POST /quote. Does NOT read agentId (verified: quoteCodec.ts
 *  never copies it), so no withAgentId() call here -- forwarding it would
 *  be silently ignored, and pretending otherwise would misrepresent what
 *  the route actually does. */
export async function handleQuote(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return partnerApiPost(config, '/quote', toQuoteRequestBody(args));
}

/** simulate -- POST /simulate. Same request shape as quote, plus optional
 *  agentId so cross-chain can return a read-only policyCheck without reserving
 *  spend. */
export async function handleSimulate(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return partnerApiPost(config, '/simulate', withAgentId(toQuoteRequestBody(args), config));
}

/** status -- GET /intent/:id. args.intentId matches the tool's own
 *  inputSchema regex (^0x[0-9a-fA-F]{64}$, agentTools.ts:179-185). */
export async function handleStatus(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const intentId = args.intentId;
  if (typeof intentId !== 'string') {
    throw new Error('status requires a string intentId');
  }
  return partnerApiGet(config, `/intent/${intentId}`);
}

/** Works around a real upstream crash, verified live 2026-09-01.
 *
 *  `BasketQuoteEngine` dereferences `basket.constraints.slippageBps` at FOUR
 *  sites with `?? 50` on the inner field but NO guard on `constraints` itself.
 *  The agent tool schema lists `constraints` as optional, so an agent following
 *  the schema exactly gets a 500. Substituting `{}` is faithful: every read is
 *  already `?? <default>`. Remove this shim once upstream optional-chains. */
export function withBasketConstraints(body: Record<string, unknown>): Record<string, unknown> {
  return body.constraints ? body : { ...body, constraints: {} };
}

/** basket -- POST /basket/quote. Quote-only, no calldata, no policy check
 *  needed (nothing spends money on a quote). */
export async function handleBasket(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return partnerApiPost(config, '/basket/quote', withBasketConstraints(withAgentId(args, config)));
}

/** scanWallet -- POST /wallet/scan. Read-only. */
export async function handleScanWallet(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return partnerApiPost(config, '/wallet/scan', withAgentId(args, config));
}
