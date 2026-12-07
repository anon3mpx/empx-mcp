// src/caip.ts
//
// CAIP-2 chain ids and CAIP-19 asset ids, the only identities the V2 API uses.
// Ported from empx-core/server/packages/core-types/src/identity.ts (read
// 2026-10-21): the same grammar, so an id that passes here passes the server.
// Numeric chain ids exist only at the EVM boundary, where an `eip155:N` id
// converts to and from `N`.
import { EmpxToolError } from './errors.js';

const NAMESPACE = /^[-a-z0-9]{3,8}$/;
const REFERENCE = /^[-_a-zA-Z0-9]{1,32}$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ASSET_NAMESPACE = /^[-a-z0-9]{3,8}$/;
const ASSET_REFERENCE = /^[-.%a-zA-Z0-9]{1,128}$/;
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

const bad = (what: string, value: string) => new EmpxToolError('INVALID_ARGUMENTS', `${what} is not valid: "${value}"`);

/** A base58 string that decodes to exactly 32 bytes: a Solana public key. */
export function isSolanaPubkey(value: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false;
  let n = 0n;
  for (const ch of value) n = n * 58n + BigInt(B58.indexOf(ch));
  let zeros = 0;
  for (const ch of value) {
    if (ch === '1') zeros++;
    else break;
  }
  const bytes = (n === 0n ? 0 : Math.ceil(n.toString(16).length / 2)) + zeros;
  return bytes === 32;
}

export interface ParsedCaip2 {
  namespace: string;
  reference: string;
}
export interface ParsedCaip19 {
  chain: string;
  namespace: string;
  reference: string;
}

export function parseCaip2(value: string): ParsedCaip2 {
  const i = value.indexOf(':');
  const namespace = value.slice(0, i);
  const reference = value.slice(i + 1);
  if (i < 0 || !NAMESPACE.test(namespace) || !REFERENCE.test(reference)) throw bad('CAIP-2 chain id', value);
  if (namespace === 'eip155' && !/^(0|[1-9][0-9]*)$/.test(reference)) {
    throw bad('eip155 chain reference (decimal, no leading zeros)', value);
  }
  return { namespace, reference };
}

export function parseCaip19(value: string): ParsedCaip19 {
  const slash = value.indexOf('/');
  if (slash < 0) throw bad('CAIP-19 asset id', value);
  const chain = value.slice(0, slash);
  const asset = value.slice(slash + 1);
  const { namespace: chainNs } = parseCaip2(chain);
  const colon = asset.indexOf(':');
  const namespace = asset.slice(0, colon);
  const reference = asset.slice(colon + 1);
  if (colon < 0 || !ASSET_NAMESPACE.test(namespace) || !ASSET_REFERENCE.test(reference)) {
    throw bad('CAIP-19 asset id', value);
  }
  if (namespace === 'erc20' && (chainNs !== 'eip155' || !EVM_ADDRESS.test(reference))) {
    throw bad('erc20 asset (needs an eip155 chain and a 20-byte address)', value);
  }
  if (namespace === 'token' && (chainNs !== 'solana' || !isSolanaPubkey(reference))) {
    throw bad('token asset (a mint address on a solana chain)', value);
  }
  if (namespace === 'slip44' && !/^(0|[1-9][0-9]*)$/.test(reference)) {
    throw bad('slip44 asset (decimal coin type)', value);
  }
  return { chain, namespace, reference };
}

/** EVM token addresses are lower-cased so one contract always yields one id. */
export function canonicalCaip19(value: string): string {
  const p = parseCaip19(value);
  return p.namespace === 'erc20' ? `${p.chain}/erc20:${p.reference.toLowerCase()}` : value;
}

export const chainOfAsset = (asset: string): string => parseCaip19(asset).chain;

export function evmChain(chainId: number): string {
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw bad('EVM chain id', String(chainId));
  return `eip155:${chainId}`;
}

/** The numeric id at the EVM boundary; throws for any non-EVM chain. */
export function evmChainId(chain: string): number {
  const p = parseCaip2(chain);
  if (p.namespace !== 'eip155') throw new EmpxToolError('INVALID_ARGUMENTS', `${chain} is not an EVM chain`);
  return Number(p.reference);
}

/** SLIP-44 coin type of the gas token, for chains whose native coin is not ETH-style (60). */
const NATIVE_SLIP44: Readonly<Record<number, number>> = {
  56: 714, // BNB
  97: 714,
  137: 966, // POL / MATIC
  80002: 966,
  43114: 9005, // AVAX
  43113: 9005,
  100: 700, // xDAI
};
/** Chains whose gas token is ETH, so the native asset is slip44:60. */
const ETH_NATIVE = new Set([
  1, 10, 324, 8453, 42161, 59144, 81457, 534352, 7777777, 11155111, 84532, 421614, 11155420, 59141,
]);

/** The native gas coin of an EVM chain. A chain not known here is refused rather than guessed: pass its CAIP-19 id. */
export function nativeAsset(chainId: number): string {
  const slip44 = NATIVE_SLIP44[chainId] ?? (ETH_NATIVE.has(chainId) ? 60 : undefined);
  if (slip44 === undefined) {
    throw new EmpxToolError(
      'INVALID_ARGUMENTS',
      `The native coin of chain ${chainId} is not known to this server. Pass the asset as a CAIP-19 id ` +
        `(for example eip155:${chainId}/slip44:<coin type>).`,
    );
  }
  return `${evmChain(chainId)}/slip44:${slip44}`;
}

/** Accepts an EVM address, "NATIVE", or a full CAIP-19 id and returns the canonical CAIP-19 id.
 *  `chainId` is required for an address or NATIVE and, when given with a CAIP-19 id, must match it. */
export function toAssetId(token: string, chainId?: number): string {
  if (token.includes('/')) {
    const id = canonicalCaip19(token);
    if (chainId !== undefined && parseCaip19(id).chain !== evmChain(chainId)) {
      throw new EmpxToolError('INVALID_ARGUMENTS', `${token} is not on chain ${chainId}`);
    }
    return id;
  }
  if (chainId === undefined) {
    throw new EmpxToolError('INVALID_ARGUMENTS', `chainId is required with the token "${token}"`);
  }
  if (token.toUpperCase() === 'NATIVE') return nativeAsset(chainId);
  if (!EVM_ADDRESS.test(token)) {
    throw new EmpxToolError('INVALID_ARGUMENTS', `token must be an EVM address, NATIVE or a CAIP-19 id: "${token}"`);
  }
  return `${evmChain(chainId)}/erc20:${token.toLowerCase()}`;
}
