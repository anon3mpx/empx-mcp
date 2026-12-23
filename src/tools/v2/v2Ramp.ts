import { randomUUID } from 'node:crypto';
import Ajv from 'ajv';
import type { EmpxMcpConfig } from '../../config/config.js';
import { EmpxToolError, toToolError } from '../../runtime/errors.js';
import { newRampAction, rampActionMessage } from '../../v2/domain/rampAction.js';
import type { UnsignedRampAction } from '../../v2/domain/rampAction.js';
import { RAMP_OPERATIONS } from '../../v2/clients/rampClient.js';
import type { RampOperation } from '../../v2/clients/rampClient.js';
import { V2_RAMP_TOOLS } from '../../v2/schemas/rampSchemas.js';
import { isAutonomous } from '../../autonomous/autonomous.js';
import { activeRampActionStore, defaultRampActionStore } from '../../v2/domain/planStore.js';
import { makeClient } from './v2Common.js';
import { handleQuoteTransfer } from './v2Transfer.js';
interface ActionArgs {
  operation: RampOperation;
  wallet: string;
  chainId: number;
  payload: Record<string, unknown>;
  resourceId?: string;
  idempotencyKey?: string;
}
interface StoredAction {
  operation: RampOperation;
  body: Record<string, unknown>;
  unsigned: UnsignedRampAction;
  resourceId?: string;
  used: boolean;
}
export const rampActionStore = defaultRampActionStore as Map<string, StoredAction>;
const ajv = new Ajv({ strict: false });
const prepareArgs = ajv.compile<ActionArgs>(V2_RAMP_TOOLS.rampPrepareAction!.inputSchema);
const delegatedArgs = ajv.compile<ActionArgs>(V2_RAMP_TOOLS.rampDelegatedCall!.inputSchema);
const submitArgs = ajv.compile<{ rampActionId: string; signature: string; idempotencyKey?: string }>(
  V2_RAMP_TOOLS.rampSubmitAction!.inputSchema,
);
const leg2Args = ajv.compile<{
  suggestedQuote: { from: { asset: string; amount: string; decimals: 6 }; recipient: string };
  toAsset: string;
  slippageBps?: number;
}>(V2_RAMP_TOOLS.rampLeg2Quote!.inputSchema);
const resourceOperations: Partial<Record<RampOperation, true>> = {
  transferStatus: true,
  cancelTransfer: true,
  reportLeg2: true,
  revokeDelegation: true,
  revokeAgentGrant: true,
};
function bodyFor(a: ActionArgs): Record<string, unknown> {
  if (resourceOperations[a.operation] && !a.resourceId)
    throw new EmpxToolError('INVALID_ARGUMENTS', 'resourceId is required for this ramp operation.');
  if (
    'signedAction' in a.payload ||
    ('wallet' in a.payload && a.payload.wallet !== a.wallet) ||
    ('chainId' in a.payload && a.payload.chainId !== a.chainId) ||
    ('resourceId' in a.payload && a.payload.resourceId !== a.resourceId)
  )
    throw new EmpxToolError(
      'INVALID_ARGUMENTS',
      'Payload identity must match the action; signedAction is supplied only by rampSubmitAction.',
    );
  if (a.operation === 'preview' || a.operation === 'createTransfer') {
    if (a.payload.fiatCurrency !== 'USD' || !['ACH_PUSH', 'ACH', 'WIRE'].includes(String(a.payload.fiatRail)))
      throw new EmpxToolError(
        'INVALID_ARGUMENTS',
        'Ramp supports fiatCurrency USD and fiatRail ACH_PUSH, ACH or WIRE only.',
      );
  }
  if (a.operation === 'createDelegation' || a.operation === 'createAgentGrant') {
    const expiry = a.payload.expiresAt;
    const ms =
      typeof expiry === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(expiry)
        ? Date.parse(expiry)
        : NaN;
    if (!Number.isFinite(ms) || ms <= Date.now() || ms > Date.now() + 90 * 86400000)
      throw new EmpxToolError(
        'INVALID_ARGUMENTS',
        'Grant expiresAt must be a future ISO timestamp at most 90 days out.',
      );
  }
  // The path carries resourceId; rampd refuses it in the body but adds it to the payload it hashes.
  return structuredClone({ ...a.payload, wallet: a.wallet, chainId: a.chainId });
}
const signedPayload = (body: Record<string, unknown>, resourceId?: string) =>
  resourceId ? { ...body, resourceId } : body;
function refuseSigning(config: EmpxMcpConfig) {
  if (isAutonomous(config))
    throw new EmpxToolError(
      'AUTONOMOUS_RAMP_SIGNING',
      'The agent wallet never signs ramp actions. Use a live delegated grant.',
    );
}
function requireKey(operation: RampOperation, key: string | undefined) {
  if (RAMP_OPERATIONS[operation].idempotent && !key)
    throw new EmpxToolError('INVALID_ARGUMENTS', `idempotencyKey is required for ${operation}.`);
  if (key !== undefined && (key.length < 1 || key.length > 128))
    throw new EmpxToolError('INVALID_ARGUMENTS', 'Ramp idempotencyKey must be 1-128 characters.');
}
/** Never return a submitted signature, even if a server echoes request fields. */
function withoutSignatures(value: unknown, signature?: string): unknown {
  if (typeof value === 'string' && signature) return value.split(signature).join('[REDACTED]');
  if (Array.isArray(value)) return value.map((v) => withoutSignatures(v, signature));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => k !== 'signedAction' && k !== 'signature')
        .map(([k, v]) => [k, withoutSignatures(v, signature)]),
    );
  return value;
}
export async function handleRampCapabilities(config: EmpxMcpConfig, _args: Record<string, unknown>) {
  return withoutSignatures(await makeClient(config).ramp.capabilities());
}
export async function handleRampPrepareAction(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseSigning(config);
  if (!prepareArgs(args)) throw new EmpxToolError('INVALID_ARGUMENTS', ajv.errorsText(prepareArgs.errors));
  const body = bodyFor(args),
    now = Math.floor(Date.now() / 1000);
  const unsigned = newRampAction(
    RAMP_OPERATIONS[args.operation].action,
    args.wallet,
    args.chainId,
    signedPayload(body, args.resourceId),
    now,
  );
  const rampActionId = `ra_${randomUUID()}`;
  const store = activeRampActionStore<StoredAction>();
  store.set(rampActionId, {
    operation: args.operation,
    body,
    unsigned,
    resourceId: args.resourceId,
    used: false,
  });
  while (store.size > 64) store.delete(store.keys().next().value!);
  return {
    rampActionId,
    message: rampActionMessage(unsigned),
    signWith: 'personal_sign' as const,
    expiresAt: unsigned.expiresAt,
  };
}
export async function handleRampSubmitAction(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseSigning(config);
  if (!submitArgs(args)) throw new EmpxToolError('INVALID_ARGUMENTS', ajv.errorsText(submitArgs.errors));
  const a = activeRampActionStore<StoredAction>().get(args.rampActionId);
  if (!a)
    throw new EmpxToolError('RAMP_ACTION_UNKNOWN', 'Unknown rampActionId.', false, 'Call rampPrepareAction again.');
  if (a.used)
    throw new EmpxToolError(
      'RAMP_ACTION_USED',
      'This ramp action has already been submitted.',
      false,
      'Check ramp status; prepare and sign a new action if needed.',
    );
  if (a.unsigned.expiresAt <= Math.floor(Date.now() / 1000))
    throw new EmpxToolError(
      'RAMP_ACTION_EXPIRED',
      'This ramp action has expired.',
      false,
      'Call rampPrepareAction again and sign the fresh message.',
    );
  requireKey(a.operation, args.idempotencyKey);
  a.used = true; // A transport failure is ambiguous: the single-use nonce must never be silently retried.
  try {
    const r = await makeClient(config).ramp.call(
      a.operation,
      { ...a.body, signedAction: { ...a.unsigned, signature: args.signature } },
      a.resourceId,
      args.idempotencyKey,
    );
    return withoutSignatures(r, args.signature);
  } catch (error) {
    const e = toToolError(error);
    throw new EmpxToolError(
      e.code,
      e.message.split(args.signature).join('[REDACTED]'),
      false,
      e.hint?.split(args.signature).join('[REDACTED]'),
    );
  }
}
export async function handleRampDelegatedCall(config: EmpxMcpConfig, args: Record<string, unknown>) {
  if (!delegatedArgs(args)) throw new EmpxToolError('INVALID_ARGUMENTS', ajv.errorsText(delegatedArgs.errors));
  if (!RAMP_OPERATIONS[args.operation].delegable)
    throw new EmpxToolError('RAMP_WALLET_REQUIRED', 'This ramp operation requires the owner’s wallet signature.');
  const body = bodyFor(args);
  requireKey(args.operation, args.idempotencyKey);
  return withoutSignatures(
    await makeClient(config).ramp.call(args.operation, body, args.resourceId, args.idempotencyKey),
  );
}
export async function handleRampLeg2Quote(config: EmpxMcpConfig, args: Record<string, unknown>) {
  if (!leg2Args(args)) throw new EmpxToolError('INVALID_ARGUMENTS', ajv.errorsText(leg2Args.errors));
  const { suggestedQuote: s } = args;
  return handleQuoteTransfer(config, {
    from: { token: s.from.asset, amount: s.from.amount, decimals: s.from.decimals },
    to: { token: args.toAsset },
    sender: s.recipient,
    recipient: s.recipient,
    ...(args.slippageBps !== undefined ? { slippageBps: args.slippageBps } : {}),
  });
}
