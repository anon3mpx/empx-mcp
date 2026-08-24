import type { EmpxMcpConfig } from '../config.js';
import { withAgentId } from '../auth.js';
import { partnerApiGet, partnerApiPost } from '../partnerApiClient.js';

interface ExecuteBasketArgs {
  basketId: string;
  expectedQuoteVersion: number;
  idempotencyKey: string;
  acknowledgeSkippedLegIds?: string[];
  mode?: 'sequential' | 'multicall';
}

interface BasketSubmittedArgs {
  basketId: string;
  legId: string;
  transactionId: string;
  txHash: string;
  chainId: number;
  sender: string;
  expectedPlanVersion: number;
  idempotencyKey: string;
}

interface BasketRetryArgs {
  basketId: string;
  legId: string;
  expectedPlanVersion: number;
  idempotencyKey: string;
}

/** executeBasket plans a previously quoted basket through the production
 *  basketId route. It deliberately does not forward replacement basket
 *  payloads; cross-chain only plans persisted, unexpired basket quotes. */
export async function handleExecuteBasket(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const a = args as unknown as ExecuteBasketArgs;
  assertString(a.basketId, 'basketId');
  assertString(a.idempotencyKey, 'idempotencyKey');
  assertInteger(a.expectedQuoteVersion, 'expectedQuoteVersion');
  const body = withAgentId({
    basketId: a.basketId,
    expectedQuoteVersion: a.expectedQuoteVersion,
    acknowledgeSkippedLegIds: Array.isArray(a.acknowledgeSkippedLegIds) ? a.acknowledgeSkippedLegIds : [],
    mode: a.mode ?? 'sequential',
  }, config);
  return partnerApiPost(
    config,
    `/basket/${encodeURIComponent(a.basketId)}/plan`,
    body,
    { 'idempotency-key': a.idempotencyKey },
  );
}

export async function handleBasketCapabilities(config: EmpxMcpConfig, _args: Record<string, unknown>) {
  return partnerApiGet(config, '/basket/capabilities');
}

export async function handleBasketStatus(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const basketId = assertString(args.basketId, 'basketId');
  return partnerApiGet(config, `/basket/${encodeURIComponent(basketId)}/status`);
}

export async function handleBasketLegSubmitted(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const a = args as unknown as BasketSubmittedArgs;
  assertString(a.basketId, 'basketId');
  assertString(a.legId, 'legId');
  assertString(a.idempotencyKey, 'idempotencyKey');
  assertInteger(a.chainId, 'chainId');
  assertInteger(a.expectedPlanVersion, 'expectedPlanVersion');
  return partnerApiPost(
    config,
    `/basket/${encodeURIComponent(a.basketId)}/legs/${encodeURIComponent(a.legId)}/submitted`,
    {
      basketId: a.basketId,
      legId: a.legId,
      transactionId: a.transactionId,
      txHash: a.txHash,
      chainId: a.chainId,
      sender: a.sender,
      expectedPlanVersion: a.expectedPlanVersion,
    },
    { 'idempotency-key': a.idempotencyKey },
  );
}

export async function handleBasketLegRetry(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const a = args as unknown as BasketRetryArgs;
  assertString(a.basketId, 'basketId');
  assertString(a.legId, 'legId');
  assertString(a.idempotencyKey, 'idempotencyKey');
  assertInteger(a.expectedPlanVersion, 'expectedPlanVersion');
  return partnerApiPost(
    config,
    `/basket/${encodeURIComponent(a.basketId)}/legs/${encodeURIComponent(a.legId)}/retry`,
    {
      basketId: a.basketId,
      legId: a.legId,
      expectedPlanVersion: a.expectedPlanVersion,
    },
    { 'idempotency-key': a.idempotencyKey },
  );
}

function assertString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} is required`);
  }
  return value.trim();
}

function assertInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`${field} must be an integer`);
  }
  return value;
}
