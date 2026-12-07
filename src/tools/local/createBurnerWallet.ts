import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createBurnerWallet } from 'empx-swap-sdk';
import type { EmpxMcpConfig } from '../../config/config.js';
import { EmpxToolError } from '../../runtime/errors.js';

/** createBurnerWallet -- purely local, in-process, no network hop to any
 *  EmpX server (verified: empx-swap-sdk/src/wallet.ts never persists or
 *  transmits the generated key).
 *
 *  The secret NEVER goes back through MCP. Anything returned from a tool lands
 *  in the model's context, the host's transcript, and often its logs, so the
 *  key and mnemonic are written to `<burnerWalletDir>/<address>.json` with
 *  mode 0600 and only the address and path are returned. For the same reason
 *  a `mnemonic` argument is refused: restoring through the conversation would
 *  leak the secret on the way in.
 *
 *  Off unless EMPX_ENABLE_BURNER_WALLET=1 (see toolsets.ts OPT_IN_TOOLS).
 *
 *  RPC note: BurnerWalletOptions.rpcUrl accepts a URL string only
 *  (empx-swap-sdk/src/wallet.ts: `new ethers.JsonRpcProvider(options.rpcUrl
 *  ?? DEFAULT_RPC)`), so config.rpcMode='x402' (a real Provider object, not
 *  a URL -- see rpc.ts) can't be threaded through wallet creation itself.
 *  Key generation doesn't need a live RPC connection at all. A per-call
 *  `rpcUrl` arg still overrides config for public/private modes. */
export async function handleCreateBurnerWallet(config: EmpxMcpConfig, args: Record<string, unknown>) {
  if ('mnemonic' in args) {
    throw new EmpxToolError(
      'INVALID_ARGUMENTS',
      'createBurnerWallet does not accept a mnemonic: passing one through the conversation exposes it. ' +
        'Restore the wallet in your signer directly.',
    );
  }
  const rpcUrl =
    typeof args.rpcUrl === 'string' ? args.rpcUrl : config.rpcMode === 'private' ? config.rpcUrl : undefined;
  const wallet = createBurnerWallet({ rpcUrl });

  const dir = config.burnerWalletDir ?? join(homedir(), '.empx-mcp', 'wallets');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const keyFile = join(dir, `${wallet.address}.json`);
  const record = {
    address: wallet.address,
    type: wallet.type,
    mnemonic: wallet.mnemonic,
    privateKey: wallet.privateKey,
    createdAt: new Date().toISOString(),
  };
  // 'wx' refuses to overwrite: an existing file at this path is someone's key.
  await writeFile(keyFile, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'wx' });

  return { address: wallet.address, type: wallet.type, keyFile };
}
