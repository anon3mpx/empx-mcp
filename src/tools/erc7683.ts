import type { EmpxMcpConfig } from '../config.js';
import { withAgentId } from '../auth.js';
import { partnerApiPost } from '../partnerApiClient.js';

/** erc7683Resolve -- POST /erc7683/resolve. Same policy-guard dependency
 *  note as executeBasket above -- covered by the same fix plan, scoped to
 *  the orderDataJson input shape. */
export async function handleErc7683Resolve(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return partnerApiPost(config, '/erc7683/resolve', withAgentId(args, config));
}

/** erc7683Open -- POST /erc7683/open. Same notes as erc7683Resolve. */
export async function handleErc7683Open(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return partnerApiPost(config, '/erc7683/open', withAgentId(args, config));
}
