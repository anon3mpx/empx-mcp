// src/v2/client.ts
//
// The seam between empx-mcp and the V2 API. Tools depend on `V2Client` only, so
// this HTTP implementation can later be replaced by one backed by the
// `@empx/cross` package (empx-core/server/packages/sdk, not published yet)
// without touching a tool. The methods and their meaning mirror its EmpxClient
// (sdk/src/client.ts, read 2026-10-21); plans and journeys cross this seam in
// wire form (decimal-string amounts), already checked.
import type { EmpxMcpConfig } from '../config.js';
import { createV2Http, type V2Http } from './http.js';
import {
  parseQuoteResponse, quoteRequestBody,
  type V2QuoteRequest, type V2QuoteResponse, type WireQuoteResponse,
} from './quoteWire.js';
import type { WirePlan } from './plan.js';
import type { WireJourneyQuote } from './journeyQuote.js';
import { createJourneyApi, meshOf, type V2JourneyApi } from './journeyClient.js';
import { createBasketApi, type V2BasketApi } from './basketClient.js';
import type { MeshView } from './meshView.js';

export interface V2CommitResult { intentId: string; kind: 'contract' | 'provider-direct'; replayed: boolean }
export interface V2IntentStatus {
  intentId: string; status: string; kind: string; rail: string;
  deliveredAmount: string | null; deliveredAsset: string | null;
  nextSteps: string[]; anomalies: string[]; conflicts: string[]; guarantee: unknown; expiresAt: number;
}

export interface V2Client {
  capabilities(): Promise<unknown>;
  /** Offers come back checked: plan hash, and journey == what the plan determines. Throws otherwise. */
  quote(req: V2QuoteRequest): Promise<V2QuoteResponse>;
  /** POST /v2/intents with {plan, journey, sender}, unchanged. */
  commit(plan: WirePlan, journey: WireJourneyQuote, sender: string, o: { idempotencyKey: string }): Promise<V2CommitResult>;
  /** Contract rails: only the user's signature is sent; the order was fixed at commit. */
  submitOrder(intentId: string, signature: string, o: { idempotencyKey: string }): Promise<{ state: string; [k: string]: unknown }>;
  /** Reports the transaction for a wallet step. Proven against the chain; repeating is harmless. */
  reportStep(intentId: string, stepId: string, txHash: string): Promise<{ accepted: boolean; reason?: string; remaining: string[] }>;
  attachReference(intentId: string, reference: string): Promise<{ attached: boolean }>;
  status(intentId: string): Promise<V2IntentStatus>;
  /** Directed mesh coverage, parsed strictly: a claim its pairs do not support throws. */
  mesh(): Promise<MeshView>;
  /** Two-order journeys (D04). */
  readonly journeys: V2JourneyApi;
  /** Baskets of independent orders. */
  readonly baskets: V2BasketApi;
}

const enc = encodeURIComponent;

export function createV2Client(config: EmpxMcpConfig, http: V2Http = createV2Http(config)): V2Client {
  return {
    journeys: createJourneyApi(http),
    baskets: createBasketApi(http),
    mesh: () => meshOf(http),
    capabilities: () => http.request('GET', '/v2/capabilities'),
    async quote(req) {
      return parseQuoteResponse(await http.request<WireQuoteResponse>('POST', '/v2/quote', { body: quoteRequestBody(req) }));
    },
    commit: (plan, journey, sender, o) =>
      http.request('POST', '/v2/intents', { body: { plan, journey, sender }, idempotencyKey: o.idempotencyKey }),
    submitOrder: (intentId, signature, o) =>
      http.request('POST', `/v2/intents/${enc(intentId)}/orders`, { body: { signature }, idempotencyKey: o.idempotencyKey }),
    reportStep: (intentId, stepId, txHash) =>
      http.request('POST', `/v2/intents/${enc(intentId)}/steps`, { body: { stepId, txHash } }),
    attachReference: (intentId, reference) =>
      http.request('POST', `/v2/intents/${enc(intentId)}/reference`, { body: { reference } }),
    status: (intentId) => http.request('GET', `/v2/intents/${enc(intentId)}`),
  };
}
