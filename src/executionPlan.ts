// src/executionPlan.ts
//
// Turns whatever `execute` got back from the Partner API into one ordered plan:
// the approvals to grant, then the transactions to send, all on the source
// chain. Wallet mode returns the plan (and an EIP-5792 batch) so a wallet can
// send it in one go; autonomous mode sends it with the agent wallet.
//
// Shapes read 2026-09-25 from cross-chain/src/vps (PartnerAPI.ts /swap-single-chain
// and /quote/select, DirectRailIntegrationBuilder.ts, quoteCodec.ts):
//   same-chain     { tradeInfo, calldata: {to,data,value}, swapType, approvalTarget? }
//   router_intent  integration = { contractAddress, calldata, value, expiresAt }
//                  (PartnerAPI unwraps { mode: 'router_intent', integration })
//   provider_direct integration = { mode, action, approvals?, tx?, nativeFunding? }
//   sequential     integration = { mode: 'sequential_wallet', tx, approvals, planId, ... }
//
// Anything this file cannot express as plain EVM transactions on the source
// chain (BTC/SOL funding, LayerZero signature steps, multi-step sequential
// plans) comes back with `autonomousSupported: false` and the reason. Wallet
// mode still returns the raw integration for those.
import { Interface, ZeroAddress, getAddress, isAddress } from 'ethers';

export interface PlanCall { to: string; data: string; value: string }
export interface PlanApproval { token: string; spender: string; amount: string }

export interface ExecutionPlan {
  kind: 'same-chain' | 'router-intent' | 'provider-direct' | 'sequential' | 'unknown';
  chainId: number;
  tokenIn: string;
  amountIn: string;
  nativeIn: boolean;
  /** Grant each only when the current allowance is short. Always exact amounts. */
  approvals: PlanApproval[];
  /** Send in order, after the approvals. */
  txs: PlanCall[];
  /** Unix seconds. The transactions revert or are rejected after this. */
  expiresAt?: number;
  intentId?: string;
  autonomousSupported: boolean;
  unsupportedReason?: string;
}

const ERC20 = new Interface(['function approve(address spender, uint256 amount) returns (bool)']);
const NATIVE_SENTINEL = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';

export function isNativeToken(token: string): boolean {
  const t = token.toLowerCase();
  return t === 'native' || t === ZeroAddress || t === NATIVE_SENTINEL;
}

export function approvalCall(a: PlanApproval): PlanCall {
  return { to: a.token, data: ERC20.encodeFunctionData('approve', [a.spender, a.amount]), value: '0' };
}

interface ExecuteRequest {
  from: { chainId: number; token: string; amount: string };
  to: { chainId: number };
}

export function buildExecutionPlan(req: ExecuteRequest, result: unknown): ExecutionPlan {
  const r = (result ?? {}) as Record<string, unknown>;
  const base = {
    chainId: req.from.chainId,
    tokenIn: req.from.token,
    amountIn: req.from.amount,
    nativeIn: isNativeToken(req.from.token),
  };

  if (req.from.chainId === req.to.chainId) {
    const calldata = readCall(r.calldata);
    if (!calldata) return unsupported(base, 'unknown', 'same-chain response has no calldata');
    const swapType = typeof r.swapType === 'string' ? r.swapType : '';
    const nativeIn = base.nativeIn || swapType === 'WrapNative' || swapType === 'NativeToERC20';
    const spender = typeof r.approvalTarget === 'string' ? r.approvalTarget : calldata.to;
    const tradeInfo = r.tradeInfo as { validUntil?: unknown } | undefined;
    return {
      ...base,
      nativeIn,
      kind: 'same-chain',
      approvals: nativeIn ? [] : [{ token: req.from.token, spender, amount: req.from.amount }],
      txs: [calldata],
      expiresAt: typeof tradeInfo?.validUntil === 'number' ? normalizeSeconds(tradeInfo.validUntil) : undefined,
      autonomousSupported: true,
    };
  }

  const intentId = typeof r.intentId === 'string' ? r.intentId : undefined;
  const integration = (r.integration ?? {}) as Record<string, unknown>;
  const withIntent = { ...base, intentId };

  // Router intent: the only shape with no `mode`.
  if (typeof integration.contractAddress === 'string' && typeof integration.calldata === 'string') {
    return {
      ...withIntent,
      kind: 'router-intent',
      approvals: base.nativeIn
        ? []
        : [{ token: req.from.token, spender: integration.contractAddress, amount: req.from.amount }],
      txs: [{
        to: integration.contractAddress,
        data: integration.calldata,
        value: String(integration.value ?? '0'),
      }],
      expiresAt: typeof integration.expiresAt === 'number' ? integration.expiresAt : undefined,
      autonomousSupported: true,
    };
  }

  const mode = integration.mode;
  if (mode === 'sequential_wallet') {
    return unsupported(withIntent, 'sequential',
      'multi-step sequential route: later steps are prepared by the backend after each one confirms');
  }
  if (mode !== 'provider_direct') {
    return unsupported(withIntent, 'unknown', `unrecognised integration mode ${JSON.stringify(mode)}`);
  }

  const action = (integration.action ?? {}) as { kind?: unknown; expiresAt?: unknown; submitSignatureRequired?: unknown };
  const tx = integration.tx as (PlanCall & { chainId?: unknown }) | undefined;
  const txCall = readCall(tx);
  const kind = 'provider-direct' as const;
  if (integration.nativeFunding) {
    return unsupported(withIntent, kind, `${String(action.kind)} is funded from a non-EVM wallet`);
  }
  if (!txCall) {
    return unsupported(withIntent, kind, `${String(action.kind)} has no EVM transaction to send`);
  }
  if (action.submitSignatureRequired === true) {
    return unsupported(withIntent, kind, `${String(action.kind)} needs extra signature steps`);
  }
  if (typeof tx?.chainId === 'number' && tx.chainId !== req.from.chainId) {
    return unsupported(withIntent, kind,
      `funding tx is on chain ${tx.chainId}, not the source chain ${req.from.chainId}`);
  }
  const approvals = Array.isArray(integration.approvals)
    ? (integration.approvals as Array<Record<string, unknown>>).map((a) => ({
      token: String(a.token), spender: String(a.spender), amount: String(a.amount),
    }))
    : [];
  return {
    ...withIntent,
    kind,
    approvals,
    txs: [txCall],
    expiresAt: typeof action.expiresAt === 'number' ? action.expiresAt : undefined,
    autonomousSupported: true,
  };
}

/** EIP-5792 wallet_sendCalls params: approvals first, then the transactions.
 *  A wallet without batching sends `calls` one by one, in order. */
export function toWalletSendCalls(plan: ExecutionPlan, from: string) {
  const calls = [...plan.approvals.map(approvalCall), ...plan.txs].map((c) => ({
    to: c.to,
    data: c.data,
    value: `0x${BigInt(c.value || '0').toString(16)}`,
  }));
  return { version: '2.0.0' as const, chainId: `0x${plan.chainId.toString(16)}`, from, calls };
}

/** Structural checks run before autonomous signing. The backend built these
 *  transactions, but a compromised or buggy response must not be able to
 *  approve a different token, approve more than the trade, or send more
 *  native value than the trade. */
export function assertPlanSafe(plan: ExecutionPlan): void {
  for (const c of plan.txs) {
    if (!isAddress(c.to) || c.to === ZeroAddress) throw new Error(`plan tx has an invalid target ${c.to}`);
    if (!/^0x([0-9a-fA-F]{2})*$/.test(c.data)) throw new Error('plan tx has malformed calldata');
    if (!/^\d+$/.test(c.value || '0')) throw new Error('plan tx has a non-integer value');
  }
  for (const a of plan.approvals) {
    if (!isAddress(a.token) || getAddress(a.token) !== getAddress(plan.tokenIn)) {
      throw new Error(`plan approves ${a.token}, which is not the input token ${plan.tokenIn}`);
    }
    if (!isAddress(a.spender)) throw new Error(`plan approval has an invalid spender ${a.spender}`);
    if (BigInt(a.amount) > BigInt(plan.amountIn)) {
      throw new Error(`plan approves ${a.amount}, more than the trade amount ${plan.amountIn}`);
    }
  }
  if (plan.expiresAt !== undefined && plan.expiresAt <= Math.floor(Date.now() / 1000)) {
    throw new Error('plan expired before it could be sent; run the trade again for a fresh quote');
  }
}

/** Total native value the plan sends, excluding gas. */
export function planNativeValue(plan: ExecutionPlan): bigint {
  return plan.txs.reduce((sum, c) => sum + BigInt(c.value || '0'), 0n);
}

function readCall(v: unknown): PlanCall | undefined {
  const c = v as Record<string, unknown> | undefined;
  if (!c || typeof c.to !== 'string' || typeof c.data !== 'string') return undefined;
  return { to: c.to, data: c.data, value: String(c.value ?? '0') };
}

/** tradeInfo.validUntil is unix ms in some SDK versions and seconds in others. */
function normalizeSeconds(t: number): number {
  return t > 1e12 ? Math.floor(t / 1000) : t;
}

function unsupported(
  base: Omit<ExecutionPlan, 'kind' | 'approvals' | 'txs' | 'autonomousSupported'>,
  kind: ExecutionPlan['kind'],
  reason: string,
): ExecutionPlan {
  return { ...base, kind, approvals: [], txs: [], autonomousSupported: false, unsupportedReason: reason };
}
