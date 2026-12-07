import type { V2Http } from './http.js';
import type { WirePlan } from '../domain/plan.js';
import type { WireJourneyQuote } from '../domain/journeyQuote.js';
import type { HumanAcceptance } from '../domain/economicConsent.js';
import type { V2CommitResult, V2IntentStatus } from './client.js';
export interface CompositionLeg {
  plan: WirePlan;
  journey: WireJourneyQuote;
  humanAcceptance?: HumanAcceptance;
}
export interface V2CompositionApi {
  commit(
    body: { sender: string; primary: CompositionLeg; gasTopUp: CompositionLeg },
    o: { idempotencyKey: string },
  ): Promise<{
    compositionId: string;
    replayed: boolean;
    primary: V2CommitResult;
    gas?: V2CommitResult;
    gasError?: string;
  }>;
  status(id: string): Promise<{
    compositionId: string;
    state: 'in_progress' | 'delivered' | 'delivered_without_gas' | 'failed';
    primary: V2IntentStatus;
    gas?: V2IntentStatus | { error: string } | 'requote-required';
  }>;
}
export function createCompositionApi(http: V2Http): V2CompositionApi {
  return {
    commit: (body, o) => http.request('POST', '/v2/compositions', { body, idempotencyKey: o.idempotencyKey }),
    status: (id) => http.request('GET', `/v2/compositions/${encodeURIComponent(id)}`),
  };
}
