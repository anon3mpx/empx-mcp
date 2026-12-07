// src/spendLedger.ts
//
// Rolling 24h spend and idempotency records for one agent wallet, persisted to
// `<EMPX_SIGNER_STATE_DIR>/<address>.ledger.json`. On disk, not in memory, so a
// bot that crashes and restarts cannot reset its daily cap or repeat a trade it
// already sent. The per-wallet lock (agentWallet.ts) makes this process the
// only writer.
//
// This is a per-agent safety net. A cap across a whole swarm of agents needs
// shared state, which belongs in the Partner API's AgentPolicyGuard.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DAY_MS = 24 * 60 * 60 * 1000;

interface SpendEntry {
  id: string;
  at: number;
  usd: number;
}
interface IdempotencyEntry {
  fingerprint: string;
  at: number;
  result: unknown;
}
interface LedgerFile {
  spends: SpendEntry[];
  idempotency: Record<string, IdempotencyEntry>;
}

export class SpendLedger {
  private readonly path: string;
  private data: LedgerFile;

  constructor(
    stateDir: string,
    address: string,
    private readonly now: () => number = Date.now,
  ) {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    this.path = join(stateDir, `${address.toLowerCase()}.ledger.json`);
    this.data = this.read();
  }

  /** USD reserved or spent in the last 24h. */
  spentToday(): number {
    this.prune();
    return this.data.spends.reduce((sum, s) => sum + s.usd, 0);
  }

  /** Reserves `usd` against the daily cap. The reservation stays unless
   *  released, so a trade that broadcast anything counts even if it failed. */
  reserve(id: string, usd: number): void {
    this.prune();
    this.data.spends.push({ id, at: this.now(), usd });
    this.write();
  }

  /** Drops a reservation. Only for trades that broadcast nothing. */
  release(id: string): void {
    this.data.spends = this.data.spends.filter((s) => s.id !== id);
    this.write();
  }

  getIdempotent(key: string): IdempotencyEntry | undefined {
    this.prune();
    return this.data.idempotency[key];
  }

  recordIdempotent(key: string, fingerprint: string, result: unknown): void {
    this.data.idempotency[key] = { fingerprint, at: this.now(), result };
    this.write();
  }

  /** Drops a record for a trade that provably broadcast nothing, so the same
   *  key can be retried. */
  forgetIdempotent(key: string): void {
    delete this.data.idempotency[key];
    this.write();
  }

  private prune(): void {
    const cutoff = this.now() - DAY_MS;
    this.data.spends = this.data.spends.filter((s) => s.at > cutoff);
    for (const [k, v] of Object.entries(this.data.idempotency)) {
      if (v.at <= cutoff) delete this.data.idempotency[k];
    }
  }

  private read(): LedgerFile {
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<LedgerFile>;
      return { spends: parsed.spends ?? [], idempotency: parsed.idempotency ?? {} };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { spends: [], idempotency: {} };
      // A corrupt ledger must not silently reset the daily cap to zero.
      throw new Error(`Spend ledger ${this.path} is unreadable (${(err as Error).message}). Fix or remove it.`);
    }
  }

  /** Write-then-rename, so a crash mid-write never leaves a truncated ledger. */
  private write(): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}
