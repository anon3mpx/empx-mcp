// Port of cross-chain ramp/actions.ts at 5a8566282b20440bc3a2412790355df6ca367849.
import { createHash, randomBytes } from 'node:crypto';
import { EmpxToolError } from '../../runtime/errors.js';
export interface UnsignedRampAction {
  action: string;
  wallet: string;
  chainId: number;
  payloadHash: string;
  nonce: string;
  timestamp: number;
  expiresAt: number;
}
export const RAMP_CHAIN_IDS = [8453, 42161, 10] as const;
export function rampCanonicalize(value: unknown): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') {
    if (typeof value === 'number' && !Number.isFinite(value))
      throw new EmpxToolError('RAMP_ACTION_INVALID', 'RAMP_ACTION_INVALID: non-finite number');
    return value;
  }
  if (typeof value === 'string') return /^0x[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : value;
  if (Array.isArray(value)) return value.map((v: unknown) => (v === undefined ? null : rampCanonicalize(v)));
  if (typeof value === 'object' && value !== null) {
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) output[key] = rampCanonicalize(entry);
    }
    return output;
  }
  throw new EmpxToolError('RAMP_ACTION_INVALID', 'RAMP_ACTION_INVALID: unsupported payload value');
}
export function rampPayloadHash(payload: unknown): string {
  return `0x${createHash('sha256')
    .update(JSON.stringify(rampCanonicalize(payload)), 'utf8')
    .digest('hex')}`;
}
export function rampActionMessage(a: UnsignedRampAction): string {
  return [
    'EMPX Ramp v1',
    a.action,
    a.wallet.toLowerCase(),
    String(a.chainId),
    a.payloadHash,
    a.nonce,
    String(a.timestamp),
    String(a.expiresAt),
  ].join('\n');
}
export function newRampAction(
  action: string,
  wallet: string,
  chainId: number,
  payload: unknown,
  nowSec: number,
): UnsignedRampAction {
  return {
    action,
    wallet,
    chainId,
    payloadHash: rampPayloadHash(payload),
    nonce: randomBytes(16).toString('hex'),
    timestamp: nowSec,
    expiresAt: nowSec + 300,
  };
}
