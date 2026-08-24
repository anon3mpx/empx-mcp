import { createBurnerWallet } from 'empx-swap-sdk';
import type { EmpxMcpConfig } from '../config.js';

/** createBurnerWallet -- purely local, in-process, no network hop to any
 *  EmpX server (verified: empx-swap-sdk/src/wallet.ts never persists or
 *  transmits the generated key). Returns address + mnemonic + privateKey
 *  to the caller -- the caller's own responsibility to store/display these
 *  safely; empx-mcp itself does not log or persist them either.
 *
 *  RPC note: BurnerWalletOptions.rpcUrl accepts a URL string only
 *  (empx-swap-sdk/src/wallet.ts: `new ethers.JsonRpcProvider(options.rpcUrl
 *  ?? DEFAULT_RPC)`), so config.rpcMode='x402' (a real Provider object, not
 *  a URL -- see rpc.ts) can't be threaded through wallet creation itself.
 *  This is a narrow, acceptable gap: key generation doesn't need a live RPC
 *  connection at all; the x402 provider is what actually matters for
 *  `execute`'s local router (Task 4), which does resolve it correctly. A
 *  per-call `rpcUrl` arg still overrides config for public/private modes. */
export async function handleCreateBurnerWallet(config: EmpxMcpConfig, args: Record<string, unknown>) {
  const rpcUrl = typeof args.rpcUrl === 'string'
    ? args.rpcUrl
    : (config.rpcMode === 'private' ? config.rpcUrl : undefined);
  const mnemonic = typeof args.mnemonic === 'string' ? args.mnemonic : undefined;
  const wallet = createBurnerWallet({ rpcUrl, mnemonic });
  return {
    address: wallet.address,
    mnemonic: wallet.mnemonic,
    privateKey: wallet.privateKey,
    type: wallet.type,
  };
}
