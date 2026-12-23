// src/v2/domain/planStore.ts
//
// Plans live here between quoteTransfer and commitTransfer. The agent holds only
// a planId, so it can never alter what is committed: commit sends the stored
// plan and the stored journey exactly as the API returned them. Scoped per
// createEmpxMcpServer instance via AsyncLocalStorage (falling back to the
// module default when handlers are called directly in unit tests).
import { AsyncLocalStorage } from 'node:async_hooks';
import type { WirePlan } from './plan.js';
import type { WireJourneyQuote } from './journeyQuote.js';

export interface StoredPlan {
  plan: WirePlan;
  journey: WireJourneyQuote;
  sender: string;
  /** Set when the plan is an offer from a journey restart-quote: it may only be accepted for that journey. */
  journeyId?: string;
  role?: 'primary' | 'gasTopUp';
  quoteBatch?: string;
  withheld?: boolean;
  /** The quote came back to an API key without crosschain:wallet (its response carried `restricted`). */
  restrictedCaller?: boolean;
}

export class PlanStore {
  private readonly m = new Map<string, StoredPlan>();
  constructor(
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
    private readonly max = 64,
  ) {}

  put(
    plan: WirePlan,
    journey: WireJourneyQuote,
    sender: string,
    journeyId?: string,
    meta: Pick<StoredPlan, 'role' | 'quoteBatch' | 'withheld' | 'restrictedCaller'> = {},
  ): string {
    const id = `pl_${plan.hash.slice(0, 24)}${meta.quoteBatch ? `_${meta.quoteBatch}_${meta.role ?? 'primary'}_${meta.withheld ? 'w' : 'p'}` : ''}`;
    this.m.delete(id);
    this.m.set(id, { plan, journey, sender, ...meta, ...(journeyId ? { journeyId } : {}) });
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
    return id;
  }

  /** Undefined when unknown or expired (an expired plan is dropped). */
  get(id: string): StoredPlan | undefined {
    const e = this.m.get(id);
    if (!e) return undefined;
    if (e.plan.expiresAt <= this.now()) {
      this.m.delete(id);
      return undefined;
    }
    return e;
  }

  clear(): void {
    this.m.clear();
  }
}

export const planStore = new PlanStore();

export interface StoredTwoHop {
  hop1: WirePlan;
  hop2Preview: WirePlan;
  journey: WireJourneyQuote;
  sender: string;
}

/** Two-order journeys between journeyPlan and journeyCommit, held the same way: the agent holds only an id. */
export class TwoHopStore {
  private readonly m = new Map<string, StoredTwoHop>();
  constructor(
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
    private readonly max = 16,
  ) {}

  put(e: StoredTwoHop): string {
    const id = `jp_${e.hop1.hash.slice(0, 12)}${e.hop2Preview.hash.slice(0, 12)}`;
    this.m.delete(id);
    this.m.set(id, e);
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
    return id;
  }

  get(id: string): StoredTwoHop | undefined {
    const e = this.m.get(id);
    if (!e) return undefined;
    if (e.hop1.expiresAt <= this.now()) {
      this.m.delete(id);
      return undefined;
    }
    return e;
  }

  clear(): void {
    this.m.clear();
  }
}

export const twoHopStore = new TwoHopStore();
export const defaultRampActionStore = new Map<string, unknown>();

export interface SessionStores {
  plans: PlanStore;
  twoHops: TwoHopStore;
  rampActions: Map<string, unknown>;
}

export function createSessionStores(): SessionStores {
  return {
    plans: new PlanStore(),
    twoHops: new TwoHopStore(),
    rampActions: new Map<string, unknown>(),
  };
}

const sessionStoreContext = new AsyncLocalStorage<SessionStores>();

export function runWithSessionStores<T>(stores: SessionStores, fn: () => T): T {
  return sessionStoreContext.run(stores, fn);
}

export function activePlanStore(): PlanStore {
  return sessionStoreContext.getStore()?.plans ?? planStore;
}

export function activeTwoHopStore(): TwoHopStore {
  return sessionStoreContext.getStore()?.twoHops ?? twoHopStore;
}

export function activeRampActionStore<T>(): Map<string, T> {
  return (sessionStoreContext.getStore()?.rampActions ?? defaultRampActionStore) as Map<string, T>;
}
