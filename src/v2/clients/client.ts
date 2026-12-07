// src/v2/client.ts
//
// The seam between empx-mcp and the V2 API. Tools depend on `V2Client` only, so
// this HTTP implementation can later be replaced by one backed by the
// `@empx/cross` package (empx-core/server/packages/sdk, not published yet)
// without touching a tool. The methods and their meaning mirror its EmpxClient
// (sdk/src/client.ts, read 2026-10-21); plans and journeys cross this seam in
// wire form (decimal-string amounts), already checked.
import type { EmpxMcpConfig } from '../../config/config.js';
import { reportProgress } from '../../mcp/progress.js';
import { createV2Http, type V2Http } from './http.js';
import {
  parseQuoteResponse,
  quoteRequestBody,
  parsePriceOnly,
  type V2PriceOffer,
  type V2QuoteRequest,
  type V2QuoteResponse,
  type WireQuoteResponse,
} from '../domain/quoteWire.js';
import type { WirePlan } from '../domain/plan.js';
import type { WireJourneyQuote } from '../domain/journeyQuote.js';
import { createJourneyApi, meshOf, type V2JourneyApi } from './journeyClient.js';
import { createBasketApi, type V2BasketApi } from './basketClient.js';
import type { MeshView } from '../domain/meshView.js';
import type { HumanAcceptance } from '../domain/economicConsent.js';
import { createCompositionApi } from './compositionClient.js';
import type { V2CompositionApi } from './compositionClient.js';
import { createWalletApi } from './walletClient.js';
import type { V2WalletApi } from './walletClient.js';
import { createRampApi } from './rampClient.js';
import type { V2RampApi } from './rampClient.js';
import { createOpsApi } from './opsClient.js';
import type { V2OpsApi } from './opsClient.js';

export interface V2CommitResult {
  intentId: string;
  kind: 'contract' | 'provider-direct';
  replayed: boolean;
  /** Present when the quoted plan's deposit address was made at commit: the re-sealed plan to execute. */
  plan?: unknown;
}
export interface V2IntentStatus {
  intentId: string;
  status: string;
  kind: string;
  rail: string;
  deliveredAmount: string | null;
  deliveredAsset: string | null;
  claim: { chain: string; settler: string; key: string; recipient: string; token: string; amount: string } | null;
  transactions: Array<{ kind: 'source' | 'destination'; chain: string; txHash: string }>;
  recovery?: { stuckSinceSec: number; holder: 'provider' | 'contract' | 'unknown'; guidance: string };
  nextSteps: string[];
  anomalies: string[];
  conflicts: string[];
  guarantee: unknown;
  expiresAt: number;
  reconnect?: boolean;
}

export interface V2Client {
  capabilities(): Promise<unknown>;
  /** Offers come back checked: plan hash, and journey == what the plan determines. Throws otherwise. */
  quote(req: V2QuoteRequest): Promise<V2QuoteResponse>;
  /** POST /v2/quote without sender or recipient: terms only, nothing committable. */
  price(req: Omit<V2QuoteRequest, 'sender' | 'recipient'>): Promise<V2PriceOffer[]>;
  /** POST /v2/intents with {plan, journey, sender}, unchanged. */
  commit(
    plan: WirePlan,
    journey: WireJourneyQuote,
    sender: string,
    o: { idempotencyKey: string; humanAcceptance?: HumanAcceptance },
  ): Promise<V2CommitResult>;
  /** Contract rails: only the user's signature is sent; the order was fixed at commit. */
  submitOrder(
    intentId: string,
    signature: string,
    o: { idempotencyKey: string },
  ): Promise<{ state: string; [k: string]: unknown }>;
  submitSolana(intentId: string, signedTransaction: string): Promise<{ signature: string; replayed: boolean }>;
  /** Reports the transaction for a wallet step. Proven against the chain; repeating is harmless. */
  reportStep(
    intentId: string,
    stepId: string,
    txHash: string,
  ): Promise<{ accepted: boolean; reason?: string; remaining: string[] }>;
  attachReference(intentId: string, reference: string): Promise<{ attached: boolean }>;
  status(intentId: string, opts?: { wait?: boolean }): Promise<V2IntentStatus>;
  /** Directed mesh coverage, parsed strictly: a claim its pairs do not support throws. */
  mesh(): Promise<MeshView>;
  /** Two-order journeys (D04). */
  readonly journeys: V2JourneyApi;
  /** Baskets of independent orders. */
  readonly baskets: V2BasketApi;
  readonly compositions: V2CompositionApi;
  readonly wallet: V2WalletApi;
  readonly ramp: V2RampApi;
  readonly ops: V2OpsApi;
}

const enc = encodeURIComponent;

export function createV2Client(config: EmpxMcpConfig, http: V2Http = createV2Http(config)): V2Client {
  return {
    journeys: createJourneyApi(http),
    baskets: createBasketApi(http),
    compositions: createCompositionApi(http),
    wallet: createWalletApi(http),
    ramp: createRampApi(http),
    ops: createOpsApi(http),
    mesh: () => meshOf(http),
    capabilities: () => http.request('GET', '/v2/capabilities'),
    async price(req) {
      return parsePriceOnly(
        await http.request<WireQuoteResponse>('POST', '/v2/quote', { body: quoteRequestBody(req) }),
      );
    },
    async quote(req) {
      return parseQuoteResponse(
        await http.request<WireQuoteResponse>('POST', '/v2/quote', { body: quoteRequestBody(req) }),
      );
    },
    commit: (plan, journey, sender, o) =>
      http.request('POST', '/v2/intents', {
        body: { plan, journey, sender, ...(o.humanAcceptance ? { humanAcceptance: o.humanAcceptance } : {}) },
        idempotencyKey: o.idempotencyKey,
      }),
    submitOrder: (intentId, signature, o) =>
      http.request('POST', `/v2/intents/${enc(intentId)}/orders`, {
        body: { signature },
        idempotencyKey: o.idempotencyKey,
      }),
    submitSolana: (intentId, signedTransaction) =>
      http.request('POST', `/v2/intents/${enc(intentId)}/solana`, { body: { signedTransaction } }),
    reportStep: (intentId, stepId, txHash) =>
      http.request('POST', `/v2/intents/${enc(intentId)}/steps`, { body: { stepId, txHash } }),
    attachReference: (intentId, reference) =>
      http.request('POST', `/v2/intents/${enc(intentId)}/reference`, { body: { reference } }),
    status: (intentId, opts) => {
      if (!opts?.wait) return http.request('GET', `/v2/intents/${enc(intentId)}`);
      let step = 0;
      return http.request('GET', `/v2/intents/${enc(intentId)}`, {
        stream: {
          timeoutMs: Math.max(config.httpTimeoutMs, 330_000),
          onEvent: (ev) => {
            if (ev.type === 'status') {
              step += 1;
              const label = typeof ev.status === 'string' ? `Transfer status: ${ev.status}` : 'Transfer status update';
              reportProgress(step, label);
            }
          },
        },
      });
    },
  };
}
