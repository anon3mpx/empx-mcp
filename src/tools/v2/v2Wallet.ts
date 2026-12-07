import Ajv from 'ajv';
import type { EmpxMcpConfig } from '../../config/config.js';
import { EmpxToolError } from '../../runtime/errors.js';
import { toAssetId } from '../../runtime/caip.js';
import { requireExplicitSlippage } from '../../autonomous/autonomous.js';
import { V2_WALLET_TOOLS } from '../../v2/schemas/walletSchemas.js';
import type { ScanRequest, LiquidationRequest } from '../../v2/clients/walletClient.js';
import { makeClient, maxTierOf } from './v2Common.js';
const ajv = new Ajv({ strict: false, allErrors: true });
const scanArgs = ajv.compile<ScanRequest>(V2_WALLET_TOOLS.scanBalances!.inputSchema);
type LiquidationArgs = Omit<LiquidationRequest, 'maxTier'> & { idempotencyKey: string };
const liquidationArgs = ajv.compile<LiquidationArgs>(V2_WALLET_TOOLS.quoteLiquidation!.inputSchema);
const solanaArgs = ajv.compile<{ wallet: string; asset: string }>(V2_WALLET_TOOLS.solanaBalance!.inputSchema);
function checkTotal(tokens: Record<string, string[]>) {
  if (Object.values(tokens).reduce((n, ts) => n + ts.length, 0) > 200)
    throw new EmpxToolError('INVALID_ARGUMENTS', 'At most 200 tokens total may be scanned.');
}
export async function handleScanBalances(config: EmpxMcpConfig, args: Record<string, unknown>) {
  if (!scanArgs(args)) throw new EmpxToolError('INVALID_ARGUMENTS', ajv.errorsText(scanArgs.errors));
  checkTotal(args.tokensByChain);
  return makeClient(config).wallet.scan(args);
}
export async function handleSolanaBalance(config: EmpxMcpConfig, args: Record<string, unknown>) {
  if (!solanaArgs(args)) throw new EmpxToolError('INVALID_ARGUMENTS', ajv.errorsText(solanaArgs.errors));
  return makeClient(config).wallet.solanaBalance(args);
}
export async function handleQuoteLiquidation(config: EmpxMcpConfig, args: Record<string, unknown>) {
  if (!liquidationArgs(args)) throw new EmpxToolError('INVALID_ARGUMENTS', ajv.errorsText(liquidationArgs.errors));
  checkTotal(args.tokensByChain);
  requireExplicitSlippage(config, args.slippageBps, 'quoteLiquidation');
  const { idempotencyKey, target, ...body } = args;
  const chains = Object.keys(body.tokensByChain);
  const targetAsset = toAssetId(
    target,
    target.includes('/') ? undefined : chains.length === 1 ? Number(chains[0]) : undefined,
  );
  const r = await makeClient(config).wallet.liquidateQuote(
    { ...body, target: targetAsset, maxTier: maxTierOf(config) },
    { idempotencyKey },
  );
  return {
    ...r,
    basketId: r.basket?.basketId ?? null,
    next: r.basket
      ? 'Review skipped reasons, then beginBasket with the basketId and version. Legs are independent, not atomic.'
      : 'No eligible balances; review the skipped reasons. No basket was created.',
  };
}
