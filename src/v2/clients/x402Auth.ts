// src/v2/x402Auth.ts
//
// Keyless x402 v2 client payment handler for V2 API requests.
// Parses the server's `PAYMENT-REQUIRED` header, validates the resource URL,
// network allowlist, and operator-configured per-call cap, signs an EIP-3009
// TransferWithAuthorization typed-data payload, and encodes `PAYMENT-SIGNATURE`.
import { randomBytes } from 'node:crypto';
import { Wallet, getAddress } from 'ethers';
import { EmpxToolError } from '../../runtime/errors.js';

export const X402_VERSION = 2;
export const X402_HEADERS = {
  required: 'payment-required',
  signature: 'payment-signature',
  response: 'payment-response',
} as const;

export interface X402ApiConfig {
  paymentKey: string;
  maxPaymentPerCallRaw: bigint;
  allowedNetworks?: ReadonlySet<string>;
}

export interface PaymentRequirements {
  scheme: 'exact';
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string; assetTransferMethod?: 'eip3009' };
}

export interface PaymentRequired {
  x402Version: 2;
  error?: string;
  resource: { url: string; description?: string; mimeType?: string };
  accepts: PaymentRequirements[];
}

export const TRANSFER_WITH_AUTHORIZATION: Record<string, Array<{ name: string; type: string }>> = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
};

const MAX_HEADER = 16_384;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const UINT = /^(0|[1-9][0-9]{0,77})$/;
const NET = /^eip155:[1-9][0-9]{0,15}$/;

export const encodeX402Header = (value: unknown): string =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64');

export function decodeX402Header(header: string): unknown {
  if (header.length > MAX_HEADER || !/^[A-Za-z0-9+/]+={0,2}$/.test(header)) {
    throw new EmpxToolError('X402_PAYMENT_REFUSED', 'x402 payment header is not valid base64 or exceeds size limit.');
  }
  try {
    return JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  } catch {
    throw new EmpxToolError('X402_PAYMENT_REFUSED', 'x402 payment header is not valid JSON.');
  }
}

function rec(v: unknown, label: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    throw new EmpxToolError('X402_PAYMENT_REFUSED', `x402 ${label} must be an object.`);
  }
  return v as Record<string, unknown>;
}

function str(o: Record<string, unknown>, k: string, re: RegExp): string {
  const v = o[k];
  if (typeof v !== 'string' || !re.test(v)) {
    throw new EmpxToolError('X402_PAYMENT_REFUSED', `x402 field ${k} is missing or malformed.`);
  }
  return v;
}

export function parsePaymentRequired(raw: unknown): PaymentRequired {
  const o = rec(raw, 'payment required');
  if (o.x402Version !== X402_VERSION) {
    throw new EmpxToolError('X402_PAYMENT_REFUSED', `Unsupported x402 version: ${String(o.x402Version)}.`);
  }
  const r = rec(o.resource, 'resource');
  if (!Array.isArray(o.accepts) || o.accepts.length === 0 || o.accepts.length > 8) {
    throw new EmpxToolError('X402_PAYMENT_REFUSED', 'x402 accepts must list 1-8 payment options.');
  }
  const accepts = o.accepts.map((item): PaymentRequirements => {
    const a = rec(item, 'requirements');
    const x = rec(a.extra, 'extra');
    if (a.scheme !== 'exact') {
      throw new EmpxToolError('X402_PAYMENT_REFUSED', `Unsupported x402 scheme: ${String(a.scheme)}.`);
    }
    const maxTimeoutSeconds = a.maxTimeoutSeconds;
    if (
      !Number.isInteger(maxTimeoutSeconds) ||
      (maxTimeoutSeconds as number) < 1 ||
      (maxTimeoutSeconds as number) > 3600
    ) {
      throw new EmpxToolError('X402_PAYMENT_REFUSED', 'x402 maxTimeoutSeconds is out of range.');
    }
    if (x.assetTransferMethod !== undefined && x.assetTransferMethod !== 'eip3009') {
      throw new EmpxToolError('X402_PAYMENT_REFUSED', 'Only eip3009 x402 transfers are supported.');
    }
    return {
      scheme: 'exact',
      network: str(a, 'network', NET),
      amount: str(a, 'amount', UINT),
      asset: str(a, 'asset', ADDR),
      payTo: str(a, 'payTo', ADDR),
      maxTimeoutSeconds: maxTimeoutSeconds as number,
      extra: {
        name: str(x, 'name', /^[\x20-\x7e]{1,64}$/),
        version: str(x, 'version', /^[\x20-\x7e]{1,16}$/),
        ...(x.assetTransferMethod ? { assetTransferMethod: 'eip3009' as const } : {}),
      },
    };
  });
  return {
    x402Version: 2,
    ...(typeof o.error === 'string' ? { error: o.error.slice(0, 200) } : {}),
    resource: { url: str(r, 'url', /^https?:\/\/[^\s]{1,2000}$/) },
    accepts,
  };
}

/** Validates a 402 PAYMENT-REQUIRED header against operator limits and signs an EIP-3009 authorization. */
export async function buildX402PaymentSignature(
  cfg: X402ApiConfig,
  requestUrl: string,
  requiredHeader: string,
  nowSec: () => number = () => Math.floor(Date.now() / 1000),
): Promise<string> {
  const required = parsePaymentRequired(decodeX402Header(requiredHeader));
  const reqHref = new URL(requestUrl).href;
  const resHref = new URL(required.resource.url).href;
  if (resHref !== reqHref) {
    throw new EmpxToolError(
      'X402_PAYMENT_REFUSED',
      `x402 payment resource (${resHref}) does not match requested URL (${reqHref}).`,
    );
  }

  const chosen = required.accepts.find((opt) => {
    if (cfg.allowedNetworks && !cfg.allowedNetworks.has(opt.network)) return false;
    return BigInt(opt.amount) <= cfg.maxPaymentPerCallRaw;
  });
  if (!chosen) {
    throw new EmpxToolError(
      'X402_PAYMENT_REFUSED',
      'No x402 payment option satisfies the configured network allowlist and per-call cap.',
    );
  }

  const chainId = Number(chosen.network.slice('eip155:'.length));
  const wallet = new Wallet(cfg.paymentKey);
  const from = getAddress(wallet.address);
  const to = getAddress(chosen.payTo.toLowerCase());
  const verifyingContract = getAddress(chosen.asset.toLowerCase());
  const now = nowSec();
  const validBefore = String(now + Math.min(chosen.maxTimeoutSeconds, 300));
  const nonce = `0x${randomBytes(32).toString('hex')}`;
  const authorization = {
    from,
    to,
    value: chosen.amount,
    validAfter: '0',
    validBefore,
    nonce,
  };

  const signature = await wallet.signTypedData(
    { name: chosen.extra.name, version: chosen.extra.version, chainId, verifyingContract },
    TRANSFER_WITH_AUTHORIZATION,
    authorization,
  );

  return encodeX402Header({
    x402Version: X402_VERSION,
    resource: required.resource,
    accepted: chosen,
    payload: { signature, authorization },
  });
}
