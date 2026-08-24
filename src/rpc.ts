import { Wallet } from 'ethers';
import type { Provider, Signer } from 'ethers';
import { createX402Provider } from 'empx-swap-sdk';
import type { EmpxMcpConfig } from './config.js';

/** Resolves the configured RPC mode into whatever empx-swap-sdk's
 *  createRouter() / createBurnerWallet() accept for their provider/rpcUrl
 *  parameter. `createRouter(chainId, provider?: string | Provider | Signer)`
 *  accepts either shape (empx-swap-sdk/src/router.ts:94-97, verified
 *  2026-08-15), so public/private modes return a URL string and x402 mode
 *  returns a real Provider object (empx-swap-sdk's own createX402Provider()
 *  wraps a JsonRpcProvider with payment middleware -- there is no URL that
 *  reproduces this, per x402Provider.ts:143's own "the x402 middleware is
 *  plumbed into the FetchRequest layer" doc comment).
 *
 *  Cast note: `tsc` reports empx-swap-sdk's `ethers` types and this
 *  package's own `ethers` import as nominally incompatible (`Provider`'s
 *  `#private` field resolves through a different ESM/CJS conditional-export
 *  path in each compilation), even though both resolve to the exact same
 *  single physical `node_modules/ethers` install (verified: only one copy
 *  on disk, `ethers@6.17.0`) -- a known ethers-v6 dual-package-hazard
 *  type-checker artifact, not a real type mismatch at runtime. Casting
 *  through `unknown` at this one boundary rather than loosening the whole
 *  file's typing. */
export function resolveRpcProvider(config: EmpxMcpConfig): string | Provider | undefined {
  switch (config.rpcMode) {
    case 'public':
      return undefined; // let empx-swap-sdk fall back to its own per-chain public default
    case 'private':
      return config.rpcUrl;
    case 'x402': {
      const paymentSigner = new Wallet(config.x402PaymentKey!);
      // The whole options object is cast through `any` here, not just
      // `paymentSigner` -- casting the field alone still fails, because
      // `createX402Provider`'s parameter type is checked structurally
      // against empx-swap-sdk's OWN `Signer`/`Provider` types, and a field
      // cast to *this file's* `Signer` doesn't satisfy *their* `Signer`
      // (same dual-resolution-mode nominal mismatch, one level deeper).
      const opts = {
        endpoint: config.x402Endpoint!,
        paymentSigner,
        maxPaymentPerCallRaw: config.x402MaxPaymentPerCallRaw,
      };
      return createX402Provider(opts as any) as unknown as Provider;
    }
  }
}
