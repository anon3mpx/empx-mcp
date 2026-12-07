// src/agentWallet.ts
//
// The signing wallet for EMPX_EXECUTION_MODE=autonomous. Nothing here runs in
// wallet mode: cli.ts only calls loadAgentWallet when the operator opted in.
//
// The key is read once at startup and lives only inside the ethers Wallet in
// this module. It is never returned from a tool, logged, or put on the config
// object, because anything a tool returns lands in the model's context and the
// host's transcript.
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Contract, JsonRpcProvider, Wallet, getAddress } from 'ethers';
import type { Provider } from 'ethers';
import { createRouter } from 'empx-swap-sdk';
import type { EmpxMcpConfig, AutonomousConfig } from '../config/config.js';
import { resolveRpcProvider } from '../runtime/rpc.js';
import { EmpxToolError } from '../runtime/errors.js';

/** One EVM call the agent wallet signs. Values are decimal strings of wei. */
export interface PlanCall {
  to: string;
  data: string;
  value: string;
}

export interface SentTx {
  chainId: number;
  hash: string;
  /** 'pending' means broadcast but not confirmed within EMPX_SIGNER_CONFIRM_TIMEOUT_MS. */
  status: 'confirmed' | 'reverted' | 'pending';
  blockNumber?: number;
}

export interface AgentWallet {
  readonly address: string;
  /** 'keystore' | 'burner-file' | 'env'. Reported by agentWalletStatus. */
  readonly source: string;
  /** eth_call the transaction from the agent wallet. Throws with the revert reason. */
  simulate(chainId: number, call: PlanCall): Promise<void>;
  /** Broadcast and wait for one confirmation. Never throws after broadcast. */
  send(chainId: number, call: PlanCall): Promise<SentTx>;
  allowance(chainId: number, token: string, spender: string): Promise<bigint>;
  /** A plain eth_call (no sender): returns the raw result. */
  read(chainId: number, call: { to: string; data: string }): Promise<string>;
  nativeBalance(chainId: number): Promise<bigint>;
  signMessage(message: string): Promise<string>;
}

const ERC20_READ = ['function allowance(address owner, address spender) view returns (uint256)'];

/** Loads the key, takes the per-wallet lock, and returns the wallet. Throws
 *  with an operator-facing message on any problem, so cli.ts fails at startup
 *  rather than on the first trade. */
export async function loadAgentWallet(config: EmpxMcpConfig): Promise<AgentWallet> {
  const auto = config.autonomous;
  if (!auto) throw new Error('loadAgentWallet called without EMPX_EXECUTION_MODE=autonomous');
  const { wallet, source } = await loadKey(auto);
  acquireLock(auto.stateDir, wallet.address);
  return new EthersAgentWallet(wallet, source, config, auto);
}

async function loadKey(auto: AutonomousConfig): Promise<{ wallet: Wallet; source: string }> {
  const s = auto.signer;
  if (s.kind === 'env') {
    console.error(
      '[empx-mcp] WARNING: signing with EMPX_SIGNER_PRIVATE_KEY. MCP host configs are often stored ' +
        'in plain text and synced; prefer EMPX_SIGNER_KEY_FILE with an encrypted keystore.',
    );
    return { wallet: new Wallet(s.privateKey), source: 'env' };
  }

  let json: Record<string, unknown>;
  try {
    json = JSON.parse(readFileSync(s.path, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`EMPX_SIGNER_KEY_FILE ${s.path} could not be read as JSON: ${(err as Error).message}`);
  }

  if (json.crypto || json.Crypto) {
    const password = s.passwordFile ? readFileSync(s.passwordFile, 'utf8').replace(/\r?\n$/, '') : s.password;
    if (password === undefined) {
      throw new Error(
        'EMPX_SIGNER_KEY_FILE is an encrypted keystore; set EMPX_SIGNER_PASSWORD_FILE (preferred) or EMPX_SIGNER_PASSWORD.',
      );
    }
    try {
      const w = await Wallet.fromEncryptedJson(JSON.stringify(json), password);
      return { wallet: new Wallet(w.privateKey), source: 'keystore' };
    } catch {
      throw new Error('EMPX_SIGNER_KEY_FILE could not be decrypted: wrong password or corrupt keystore.');
    }
  }

  if (typeof json.privateKey === 'string') {
    const mode = statSync(s.path).mode & 0o077;
    if (mode !== 0) {
      console.error(
        `[empx-mcp] WARNING: ${s.path} holds a plain-text key and is readable by other users. chmod 600 it.`,
      );
    }
    return { wallet: new Wallet(json.privateKey), source: 'burner-file' };
  }

  throw new Error(
    'EMPX_SIGNER_KEY_FILE must be an Ethereum V3 keystore (has "crypto") or a createBurnerWallet file (has "privateKey").',
  );
}

/** One process per wallet. Two processes signing for the same address race on
 *  nonces and replace or drop each other's transactions, and each would keep
 *  its own daily-spend count. A stale lock (its pid is gone) is taken over. */
function acquireLock(stateDir: string, address: string): void {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const path = join(stateDir, `${address.toLowerCase()}.lock`);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx', 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      const release = () => {
        try {
          unlinkSync(path);
        } catch {
          /* already gone */
        }
      };
      process.once('exit', release);
      for (const sig of ['SIGINT', 'SIGTERM'] as const) {
        process.once(sig, () => {
          release();
          process.exit(130);
        });
      }
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const pid = Number(readFileSync(path, 'utf8'));
      if (Number.isInteger(pid) && pid > 0 && pidAlive(pid)) {
        throw new Error(
          `Agent wallet ${address} is already in use by process ${pid} (${path}). ` +
            'Give each agent process its own wallet.',
        );
      }
      unlinkSync(path);
    }
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

class EthersAgentWallet implements AgentWallet {
  readonly address: string;
  private readonly providers = new Map<number, Promise<Provider>>();
  /** Per-chain send queue: nonces are read and used one transaction at a time. */
  private readonly queues = new Map<number, Promise<unknown>>();

  constructor(
    private readonly wallet: Wallet,
    readonly source: string,
    private readonly config: EmpxMcpConfig,
    private readonly auto: AutonomousConfig,
  ) {
    this.address = getAddress(wallet.address);
  }

  private provider(chainId: number): Promise<Provider> {
    let p = this.providers.get(chainId);
    if (!p) {
      p = this.connect(chainId);
      p.catch(() => this.providers.delete(chainId));
      this.providers.set(chainId, p);
    }
    return p;
  }

  /** A private EMPX_RPC_URL serves one chain, and the swap SDK would hand it to
   *  every chain. Signing against the wrong chain's RPC fails at best, so the
   *  RPC's own eth_chainId is checked before first use. */
  private async connect(chainId: number): Promise<Provider> {
    const url = this.auto.rpcUrls.get(chainId);
    const provider = url
      ? (new JsonRpcProvider(url, chainId, { staticNetwork: true }) as unknown as Provider)
      : ((createRouter(chainId, resolveRpcProvider(this.config) as any) as any).provider as Provider);
    if (!provider) {
      throw new EmpxToolError('RPC_UNAVAILABLE', `No RPC for chain ${chainId}. Add it to EMPX_SIGNER_RPC_URLS.`);
    }
    const reported = Number(await (provider as unknown as JsonRpcProvider).send('eth_chainId', []));
    if (reported !== chainId) {
      throw new EmpxToolError(
        'RPC_WRONG_CHAIN',
        `The RPC used for chain ${chainId} reports chain ${reported}. Set EMPX_SIGNER_RPC_URLS="${chainId}=https://..."`,
      );
    }
    return provider;
  }

  async simulate(chainId: number, call: PlanCall): Promise<void> {
    const provider = await this.provider(chainId);
    await provider.call({ from: this.address, to: call.to, data: call.data, value: BigInt(call.value || '0') });
  }

  send(chainId: number, call: PlanCall): Promise<SentTx> {
    const prev = this.queues.get(chainId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => this.sendNow(chainId, call));
    this.queues.set(chainId, next);
    return next;
  }

  private async sendNow(chainId: number, call: PlanCall): Promise<SentTx> {
    const provider = await this.provider(chainId);
    const signer = this.wallet.connect(provider);
    const nonce = await provider.getTransactionCount(this.address, 'pending');
    const tx = await signer.sendTransaction({
      chainId,
      nonce,
      to: call.to,
      data: call.data,
      value: BigInt(call.value || '0'),
    });
    // From here on the transaction is public. Report, never throw: a thrown
    // error invites a retry, and a retry would send it twice.
    try {
      const receipt = await provider.waitForTransaction(tx.hash, 1, this.auto.confirmTimeoutMs);
      if (!receipt) return { chainId, hash: tx.hash, status: 'pending' };
      return {
        chainId,
        hash: tx.hash,
        status: receipt.status === 1 ? 'confirmed' : 'reverted',
        blockNumber: receipt.blockNumber,
      };
    } catch {
      return { chainId, hash: tx.hash, status: 'pending' };
    }
  }

  async allowance(chainId: number, token: string, spender: string): Promise<bigint> {
    const erc20 = new Contract(token, ERC20_READ, await this.provider(chainId));
    return BigInt(await erc20.allowance(this.address, spender));
  }

  async read(chainId: number, call: { to: string; data: string }): Promise<string> {
    return (await this.provider(chainId)).call(call);
  }

  async nativeBalance(chainId: number): Promise<bigint> {
    return (await this.provider(chainId)).getBalance(this.address);
  }

  signMessage(message: string): Promise<string> {
    return this.wallet.signMessage(message);
  }
}
