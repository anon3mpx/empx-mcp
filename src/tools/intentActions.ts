// src/tools/intentActions.ts
//
// Closes the cross-chain execution loop. Before this, an agent could `execute`
// (open an intent) and `status` (poll it), but had NO way to tell EmpX it had
// broadcast the source transaction, cancel, or request a refund -- so an
// intent opened by an agent could never be driven to settlement by that agent.
//
// Confirmed against the live cross-chain StatusAPI (mounted at both `/` and
// `/api/v1`) and the dapp client (`POST /intent/:id/submitted|cancel|refund`).
// Partner API `/partner/v1` only exposes GET `/intent/:id` — there is no
// matching Partner action route, so these POSTs stay on the public StatusAPI
// and must NOT be sent through partnerApiPost / x-api-key.
import { getAddress } from 'ethers';
import { randomBytes } from 'node:crypto';
import type { EmpxMcpConfig } from '../config.js';
import { fetchWithDeadline, StatusApiError, parseRetryAfter } from '../partnerApiClient.js';

export type IntentAction = 'submitted' | 'cancel' | 'refund';

/** Ported byte-for-byte from empx-cross-bridge/src/vps/utils/intentActionAuth.ts
 *  (read 2026-09-01). The server rebuilds this exact string and recovers the
 *  signer from it, so ANY divergence -- a reordered line, a missing empty
 *  field, a lowercase address -- produces a signature that verifies to the
 *  wrong address and a 4xx that looks like an auth bug.
 *
 *  The `getAddress()` checksum is the specific trap: the server normalises the
 *  address before hashing, so a client passing a lowercase address and NOT
 *  normalising produces a different message. This exact mismatch was found and
 *  fixed once already during the web UI's port of the same function -- it is
 *  reproduced here rather than rediscovered.
 *
 *  Nonce is the LAST line before the action-specific fields, deliberately, so
 *  that older clients omitting it still produce a forward-compatible message. */
export function buildIntentActionMessage(
  action: IntentAction,
  input: {
    intentId: string;
    userAddress: string;
    timestamp: number;
    nonce?: string;
    srcTxHash?: string;
    reason?: string;
    replacementTxHash?: string;
  },
): string {
  const normalizedAddress = getAddress(input.userAddress);
  const timestamp = Math.trunc(input.timestamp);
  const lines = [
    `EMPX-Cross-Chain intent ${action}`,
    `intentId:${input.intentId}`,
    `wallet:${normalizedAddress}`,
    `timestamp:${timestamp}`,
  ];
  if (input.nonce) lines.push(`nonce:${normalizeOptional(input.nonce)}`);

  if (action === 'submitted') {
    lines.push(`srcTxHash:${normalizeOptional(input.srcTxHash)}`);
    return lines.join('\n');
  }

  lines.push(`reason:${normalizeOptional(input.reason)}`);
  if (action === 'cancel') {
    lines.push(`replacementTxHash:${normalizeOptional(input.replacementTxHash)}`);
  }
  return lines.join('\n');
}

function normalizeOptional(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

const SIGNATURE_WINDOW_MS = 60 * 1000;

function requireString(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== 'string' || !v) throw new Error(`'${key}' is required`);
  return v;
}

function requireAction(args: Record<string, unknown>): IntentAction {
  const a = args.action;
  if (a !== 'submitted' && a !== 'cancel' && a !== 'refund') {
    throw new Error("'action' must be one of: submitted, cancel, refund");
  }
  return a;
}

export async function handleBuildIntentActionMessage(
  _config: EmpxMcpConfig,
  args: Record<string, unknown>,
) {
  const action = requireAction(args);
  const intentId = requireString(args, 'intentId');
  const userAddress = requireString(args, 'userAddress');

  if (action === 'submitted' && typeof args.srcTxHash !== 'string') {
    throw new Error("'srcTxHash' is required when action is 'submitted'");
  }

  const nonce = '0x' + randomBytes(16).toString('hex');
  const timestamp = Date.now();

  const message = buildIntentActionMessage(action, {
    intentId,
    userAddress,
    timestamp,
    nonce,
    srcTxHash: typeof args.srcTxHash === 'string' ? args.srcTxHash : undefined,
    reason: typeof args.reason === 'string' ? args.reason : undefined,
    replacementTxHash: typeof args.replacementTxHash === 'string' ? args.replacementTxHash : undefined,
  });

  return {
    message,
    timestamp,
    nonce,
    expiresAt: timestamp + SIGNATURE_WINDOW_MS,
    signatureWindowMs: SIGNATURE_WINDOW_MS,
    nextStep:
      'Sign `message` with the wallet at userAddress using personal_sign / signMessage, ' +
      'then call submitIntentAction with the signature plus the timestamp and nonce returned here.',
  };
}

export async function handleSubmitIntentAction(
  config: EmpxMcpConfig,
  args: Record<string, unknown>,
) {
  const action = requireAction(args);
  const intentId = requireString(args, 'intentId');

  const body: Record<string, unknown> = {
    userAddress: requireString(args, 'userAddress'),
    signature: requireString(args, 'signature'),
    timestamp: args.timestamp,
    nonce: args.nonce,
  };
  if (typeof args.srcTxHash === 'string') body.srcTxHash = args.srcTxHash;
  if (typeof args.reason === 'string') body.reason = args.reason;
  if (typeof args.replacementTxHash === 'string') body.replacementTxHash = args.replacementTxHash;

  if (typeof body.timestamp !== 'number') {
    throw new Error("'timestamp' is required and must be the number returned by buildIntentActionMessage");
  }

  const url = `${config.apiBaseUrl.replace(/\/+$/, '')}/intent/${intentId}/${action}`;
  return fetchWithDeadline(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    async (res) => {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new StatusApiError(
          `intent ${action} failed (${res.status}): ${JSON.stringify(json)}`,
          res.status,
          json,
          parseRetryAfter(res.headers.get('retry-after')),
        );
      }
      return json;
    },
    config.httpTimeoutMs,
  );
}
