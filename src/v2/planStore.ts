// src/v2/planStore.ts
//
// Plans live here between quoteTransfer and commitTransfer. The agent holds only
// a planId, so it can never alter what is committed: commit sends the stored
// plan and the stored journey exactly as the API returned them. In memory and per
// process, like the MCP server in empx-core (packages/mcp/src/tools.ts PlanStore):
// a restart forgets plans and the agent must quote again.
import type { WirePlan } from './plan.js';
import type { WireJourneyQuote } from './journeyQuote.js';

export interface StoredPlan { plan: WirePlan; journey: WireJourneyQuote; sender: string }

export class PlanStore {
  private readonly m = new Map<string, StoredPlan>();
  constructor(private readonly now: () => number = () => Math.floor(Date.now() / 1000), private readonly max = 64) {}

  put(plan: WirePlan, journey: WireJourneyQuote, sender: string): string {
    const id = `pl_${plan.hash.slice(0, 24)}`;
    this.m.delete(id);
    this.m.set(id, { plan, journey, sender });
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

  clear(): void { this.m.clear(); }
}

export const planStore = new PlanStore();
