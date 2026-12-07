// src/v2/executionPlan.ts
//
// Turns a committed V2 plan into the wallet steps a user (or their wallet) must
// perform, in dependency order. This server never signs or sends on V2: it lists
// the steps and says which call reports each one back. Step types, `dependsOn`
// and `readiness` come straight from the plan (empx-core core-types/plan.ts,
// `Step`); the order of work follows empx-core sdk/src/execute.ts (performSteps).
//
//   approve     -> raise the allowance (see raisedApproval), send, then reportStep
//   tx          -> send, then reportStep with the hash (poll while "not mined yet")
//   typed_sign  -> purpose `empx-order`: sign the typed data, then submitOrder with
//                  the signature. Any other purpose is a provider signature: manual.
//   native_tx   -> wallet signs only; submitSolanaTransaction submits via trusted RPC.
//   deposit     -> shown to the user, who sends it from their wallet.
//
// A step runs only after every step it depends on is done. A dependency that is
// manual, blocked or server-side is unfinished work and never satisfies one.
import { evmChainId, parseCaip19 } from '../../runtime/caip.js';
import type { WirePlan, WireStep } from './plan.js';

export interface V2WalletStep {
  id: string;
  type: WireStep['type'];
  dependsOn: string[];
  readiness: WireStep['readiness'];
  expiresAt: number;
  /** True when this server's tools cannot perform it: the user's wallet, or a person, must. */
  manual: boolean;
  /** What to call once the step is done, if anything. */
  then?: { tool: 'reportStep' | 'submitOrder' | 'submitSolanaTransaction'; with: string };
  note?: string;
  // approve
  chainId?: number;
  token?: string;
  spender?: string;
  amount?: string;
  allowance?: { rule: string; skipIfAllowanceAtLeast: string; approveToAmount: string };
  // tx
  to?: string;
  data?: string;
  value?: string;
  // typed_sign
  purpose?: string;
  typedData?: {
    domain: Record<string, unknown>;
    types: Record<string, unknown>;
    primaryType: string;
    message: Record<string, unknown>;
  };
  signWith?: string;
  // deposit / native_tx
  chain?: string;
  address?: string;
  memo?: string;
  asset?: string;
  format?: string;
  payload?: string;
  submitVia?: 'rpc' | 'jupiter-execute';
}

export interface V2ExecutionPlan {
  intentId: string;
  kind: string;
  planId: string;
  rail: string;
  expiresAt: number;
  /** Wallet-side steps in plan order. Server-side steps (relay, wait, submit) are left out. */
  steps: V2WalletStep[];
  /** Ids of the steps the server performs itself. */
  serverSteps: string[];
  /** What the plan says each step must stay within; check every step against these before signing. */
  verify: { allowedTargets: string[]; allowedSpenders: string[]; expectedRecipient: string };
  next: string;
}

/** The allowance to approve so this order's pull succeeds without ever overwriting or going unlimited.
 *  Mirrors empx-core sdk/src/allowance.ts planApproval (T8): skip when the allowance already covers this
 *  order plus `pendingOthers`; otherwise RAISE it to current + amount. A token that rejects a non-zero to
 *  non-zero approve (USDT style, `resetFirst`) is zeroed first when a stale allowance is left.
 *  Returns the approve amounts to send, in order; empty means no approval is needed. */
export function raisedApproval(
  current: bigint,
  amount: bigint,
  o: { pendingOthers?: bigint; resetFirst?: boolean } = {},
): bigint[] {
  if (amount <= 0n) throw new Error('approval amount must be positive');
  if (current >= (o.pendingOthers ?? 0n) + amount) return [];
  if (o.resetFirst) return current > 0n ? [0n, amount] : [amount];
  return [current + amount];
}

const NEXT =
  'Perform the steps in order. After each transaction call reportStep (intentId, stepId, txHash); if it answers ' +
  '"not mined yet", wait and call it again. After typed_sign with purpose empx-order call submitOrder with the ' +
  'signature. For a Solana step, sign only without changes and call submitSolanaTransaction with base64; never reportStep. ' +
  'Never resend a transaction that was already broadcast: report its hash instead.';

export function buildV2ExecutionPlan(
  plan: WirePlan,
  o: { intentId: string; kind: string; planId: string },
): V2ExecutionPlan {
  const steps: V2WalletStep[] = [];
  const serverSteps: string[] = [];
  for (const s of plan.steps) {
    if (s.walletMode === 'server') {
      serverSteps.push(s.id);
      continue;
    }
    steps.push(toStep(s));
  }
  return {
    intentId: o.intentId,
    kind: o.kind,
    planId: o.planId,
    rail: plan.compiled.rail,
    expiresAt: plan.expiresAt,
    steps,
    serverSteps,
    verify: {
      allowedTargets: plan.verify.allowedTargets,
      allowedSpenders: plan.verify.allowedSpenders,
      expectedRecipient: plan.verify.expectedRecipient,
    },
    next: NEXT,
  };
}

function toStep(s: WireStep): V2WalletStep {
  const base = {
    id: s.id,
    type: s.type,
    dependsOn: [...s.dependsOn],
    readiness: s.readiness,
    expiresAt: s.expiresAt,
  };
  const runnable = s.readiness === 'executable';
  switch (s.type) {
    case 'approve': {
      const evm = isEvm(s.chain);
      return {
        ...base,
        manual: !runnable || !evm,
        ...(evm ? { chainId: evmChainId(s.chain) } : { chain: s.chain }),
        token: parseCaip19(s.token).reference,
        spender: s.spender,
        amount: s.amount,
        allowance: {
          rule:
            'Read the current allowance first (checkAllowance). If it is at least `amount`, skip. Otherwise approve ' +
            'current + amount. Never set an unlimited allowance and never overwrite one with a smaller amount.',
          skipIfAllowanceAtLeast: s.amount,
          approveToAmount: 'currentAllowance + amount',
        },
        then: { tool: 'reportStep', with: 'the approve transaction hash' },
        ...(runnable ? {} : { note: 'not executable yet' }),
      };
    }
    case 'tx':
      return {
        ...base,
        manual: !runnable || !isEvm(s.chain),
        ...(isEvm(s.chain) ? { chainId: evmChainId(s.chain) } : { chain: s.chain }),
        to: s.to,
        data: s.data,
        value: s.value,
        then: { tool: 'reportStep', with: 'the transaction hash' },
        ...(runnable ? {} : { note: 'not executable yet' }),
      };
    case 'typed_sign': {
      const order = s.purpose === 'empx-order';
      return {
        ...base,
        manual: !runnable || !order,
        purpose: s.purpose,
        signWith: 'eth_signTypedData_v4',
        typedData: { domain: s.domain, types: s.types, primaryType: s.primaryType, message: s.message },
        ...(order
          ? { then: { tool: 'submitOrder' as const, with: 'the signature' } }
          : { note: 'a provider signature: the user signs it in their wallet; do not send it to submitOrder' }),
      };
    }
    case 'deposit':
      return {
        ...base,
        manual: true,
        chain: s.chain,
        address: s.address,
        ...(s.memo ? { memo: s.memo } : {}),
        asset: s.asset,
        amount: s.amount,
        note: 'a deposit to the address shown (provider rail); the user sends it from their own wallet',
      };
    case 'native_tx': {
      const common = {
        ...base,
        manual: true,
        chain: s.chain,
        format: s.format,
        payload: s.payload,
        submitVia: s.submitVia?.kind,
      };
      // The API broadcasts either way (its Solana RPC, or Jupiter's /execute for jupiter-execute); the wallet only signs.
      if (runnable && s.walletMode === 'solana-signer')
        return {
          ...common,
          signWith: 'solana_signTransaction',
          then: {
            tool: 'submitSolanaTransaction',
            with: 'the signed transaction, base64; sign only, do not broadcast and do not change it',
          },
        };
      return {
        ...common,
        note: 'a provider-built non-EVM transaction; its content must be decoded and verified before anyone signs it',
      };
    }
    default:
      return { ...base, manual: true, note: `${s.type} step: not performed by this server` };
  }
}

function isEvm(chain: string): boolean {
  return chain.startsWith('eip155:');
}
