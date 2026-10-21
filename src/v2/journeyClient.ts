// src/v2/journeyClient.ts
//
// Journey and mesh calls of the V2 API, behind the same V2Client seam. Mirrors
// empx-core/server/packages/sdk/src/journeys.ts and client.ts#mesh (read
// 2026-10-21). Plans arrive hash-checked; a two-order journey is verified against
// both plans it names; a mesh view is parsed strictly.
import type { V2Http } from './http.js';
import { checkWirePlan, type WirePlan } from './plan.js';
import { verifyJourneyQuote, type WireJourneyQuote } from './journeyQuote.js';
import { parseMeshView, type MeshView } from './meshView.js';
import {
  parseQuoteResponse, policyBody, quoteRequestBody,
  type V2QuoteRequest, type V2QuoteResponse, type WireQuoteResponse,
} from './quoteWire.js';

export interface JourneyLegRef { intentId: string; status: string; attempt?: number; expired?: boolean }
export interface JourneyView {
  journeyId: string;
  state: string;
  funds: string;
  nextAction: string;
  hop1: JourneyLegRef | null;
  hop2: JourneyLegRef | null;
  received?: { asset: string; amount: string; chain: string };
  reason?: string;
}
export interface JourneyDetail {
  view: JourneyView;
  journey: WireJourneyQuote | null;
  /** The order awaiting the user's signature; its plan is hash-checked. */
  next: { intentId: string; plan: WirePlan } | null;
}
export type JourneyAdvance = JourneyDetail & {
  advance: { busy: boolean; outcome: { status: string; detail: string | null } | null };
};
export type V2JourneyPlan =
  | { kind: 'direct'; quote: V2QuoteResponse }
  | { kind: 'two_hop'; journey: WireJourneyQuote; via: { chain: string; asset: string }; hop1: WirePlan; hop2Preview: WirePlan }
  | { kind: 'none'; code: string; reason: string; quote: V2QuoteResponse; restricted?: unknown[] };

interface WireDetail {
  view: JourneyView;
  journey: WireJourneyQuote | null;
  next: { intentId: string; execution: { plan: unknown } } | null;
}
const detailOf = (w: WireDetail): JourneyDetail => ({
  view: w.view,
  journey: w.journey,
  next: w.next ? { intentId: w.next.intentId, plan: checkWirePlan(w.next.execution.plan) } : null,
});

export interface V2JourneyApi {
  plan(req: V2QuoteRequest): Promise<V2JourneyPlan>;
  commit(p: { hop1: WirePlan; hop2Preview: WirePlan; journey: WireJourneyQuote }, sender: string, o: { idempotencyKey: string }): Promise<{ journeyId: string; hop1IntentId: string; replayed: boolean }>;
  status(journeyId: string): Promise<JourneyDetail>;
  advance(journeyId: string): Promise<JourneyAdvance>;
  restartQuote(journeyId: string, r: Pick<V2QuoteRequest, 'maxTier' | 'explicitRails' | 'allowedRails' | 'deniedRails' | 'slippageBps'>): Promise<V2QuoteResponse>;
  acceptNewTerms(journeyId: string, plan: WirePlan, journey: WireJourneyQuote): Promise<JourneyDetail>;
}

const enc = encodeURIComponent;

export function createJourneyApi(http: V2Http): V2JourneyApi {
  return {
    async plan(req) {
      const w = await http.request<
        | { kind: 'direct'; quote: WireQuoteResponse }
        | { kind: 'none'; code: string; reason: string; quote: WireQuoteResponse; restricted?: unknown[] }
        | { kind: 'two_hop'; journey: unknown; via: { chain: string; asset: string }; execution: { hop1: { plan: unknown }; hop2Preview: { plan: unknown } } }
      >('POST', '/v2/journeys/quote', { body: quoteRequestBody(req) });
      if (w.kind === 'direct') return { kind: 'direct', quote: parseQuoteResponse(w.quote) };
      if (w.kind === 'none') return { ...w, quote: parseQuoteResponse(w.quote) };
      const hop1 = checkWirePlan(w.execution.hop1.plan);
      const hop2Preview = checkWirePlan(w.execution.hop2Preview.plan);
      verifyJourneyQuote(w.journey, [hop1, hop2Preview]);
      return { kind: 'two_hop', journey: w.journey, via: w.via, hop1, hop2Preview };
    },
    commit: (p, sender, o) =>
      http.request('POST', '/v2/journeys', {
        body: { hop1: p.hop1, hop2Preview: p.hop2Preview, journey: p.journey, sender },
        idempotencyKey: o.idempotencyKey,
      }),
    async status(id) {
      return detailOf(await http.request<WireDetail>('GET', `/v2/journeys/${enc(id)}`));
    },
    async advance(id) {
      const w = await http.request<WireDetail & { advance: JourneyAdvance['advance'] }>('POST', `/v2/journeys/${enc(id)}/advance`, { body: {} });
      return { ...detailOf(w), advance: w.advance };
    },
    async restartQuote(id, r) {
      return parseQuoteResponse(await http.request<WireQuoteResponse>('POST', `/v2/journeys/${enc(id)}/restart-quote`, {
        body: { ...(r.slippageBps !== undefined ? { slippageBps: r.slippageBps } : {}), policy: policyBody(r) },
      }));
    },
    async acceptNewTerms(id, plan, journey) {
      return detailOf(await http.request<WireDetail>('POST', `/v2/journeys/${enc(id)}/accept-new-terms`, { body: { plan, journey } }));
    },
  };
}

export const meshOf = async (http: V2Http): Promise<MeshView> =>
  parseMeshView(await http.request<unknown>('GET', '/v2/capabilities/mesh'));
