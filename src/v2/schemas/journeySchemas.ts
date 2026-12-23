// src/v2/schemas/journeySchemas.ts
//
// Journey and mesh tool schemas (v2 mode only). See openapi.yaml /v2/journeys and
// /v2/capabilities/mesh, and the MCP manifest in empx-core modules/manifests/crosschain.ts.
import type { EmpxToolSchema } from '../../mcp/toMcpTool.js';
import { acceptEconomicStatus, idField, idempotencyKey, slippageBps, transferProps } from './schemaParts.js';

const WALLET_ONLY =
  'Only a wallet-facing integrator (an API key holding crosschain:wallet) can start a two-order journey; for any ' +
  'other key the API answers POLICY_DENIED with details.code two_hop_second_signature_pending_d11. In autonomous ' +
  'mode this tool is refused locally, before any API call.';

export const V2_JOURNEY_TOOLS: Record<string, EmpxToolSchema> = {
  journeyPlan: {
    name: 'journeyPlan',
    description:
      'V2. Quote a journey: a direct single order when the economic policy accepts one, otherwise two SEPARATE ' +
      'orders through an intermediate chain, each signed by the user. Nothing is signed or sent. kind "direct" ' +
      'behaves like quoteTransfer (planId, commit with commitTransfer); kind "two_hop" returns journeyPlanId and ' +
      'the full journey (both orders, minimumOutput, slippage); kind "none" carries a typed code. For a two-order ' +
      'journey the minimum covers the second order only and is fixed again from the actual receipt. ' +
      WALLET_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        ...transferProps,
        connectedEvmAddress: {
          type: 'string',
          pattern: '^0x[0-9a-fA-F]{40}$',
          description:
            "The user's connected EVM wallet, as the client reports it. With recipientIsOwnWallet and a matching " +
            'recipient, the API may offer a journey that ends in a swap the recipient signs on the destination chain.',
        },
        recipientIsOwnWallet: {
          type: 'boolean',
          description: "True only when recipient is the user's own connected wallet (connectedEvmAddress).",
        },
      },
      required: ['from', 'to', 'sender'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['direct', 'two_hop', 'none'] },
        tail: { type: 'string', enum: ['swap'] },
        planId: { type: 'string' },
        journeyPlanId: { type: 'string' },
        journey: { type: 'object' },
        terms: { type: 'object' },
        withheld: { type: 'array', items: { type: 'object' } },
        belowMinimum: { type: 'array', items: { type: 'object' } },
        gasTopUp: { type: 'object' },
        economic: { type: ['object', 'null'] },
        bindFailures: { type: 'array', items: { type: 'object' } },
        code: { type: 'string' },
        notes: { type: 'array', items: { type: 'string' } },
      },
    },
  },

  journeyCommit: {
    name: 'journeyCommit',
    description:
      'V2. Commit ONLY the first order of a two-order journey from a journeyPlanId, with the journey the user was ' +
      "shown (sent unchanged; QUOTE_MISMATCH if it is not what the two plans determine). Returns the first order's " +
      'wallet steps. ' +
      WALLET_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        journeyPlanId: { type: 'string' },
        acceptEconomicStatus,
        idempotencyKey: { ...idempotencyKey, description: 'Optional. Defaults to a key derived from the plan.' },
      },
      required: ['journeyPlanId'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        journeyId: { type: 'string' },
        hop1IntentId: { type: 'string' },
        replayed: { type: 'boolean' },
        idempotencyKey: { type: 'string' },
        terms: { type: 'object' },
        executionPlan: { type: 'object' },
      },
    },
  },

  journeyStatus: {
    name: 'journeyStatus',
    description:
      'V2. Where a two-order journey is and where the funds are. Branch on view.nextAction (commit_hop1, sign_hop1, ' +
      'wait, advance, sign_hop2, restart_hop2, review, none), never on prose. `next` is the order awaiting a ' +
      'signature, with its wallet steps. A read: nothing is quoted or advanced.',
    inputSchema: { type: 'object', properties: { journeyId: idField }, required: ['journeyId'] },
    outputSchema: {
      type: 'object',
      properties: {
        view: { type: 'object' },
        journey: { type: 'object' },
        next: { type: ['object', 'null'] },
        action: { type: 'string' },
      },
    },
  },

  journeyAdvance: {
    name: 'journeyAdvance',
    description:
      "V2. Build the second order from the first leg's final, net-verified delivery. Safe to repeat; it never " +
      'resubmits the first leg and creates the second order at most once. The second order needs a NEW signature: ' +
      'see next.executionPlan. ' +
      WALLET_ONLY,
    inputSchema: { type: 'object', properties: { journeyId: idField }, required: ['journeyId'] },
    outputSchema: {
      type: 'object',
      properties: {
        view: { type: 'object' },
        journey: { type: 'object' },
        next: { type: ['object', 'null'] },
        advance: { type: 'object' },
        action: { type: 'string' },
      },
    },
  },

  journeyRestartQuote: {
    name: 'journeyRestartQuote',
    description:
      'V2. The second order did not happen and the funds are with the user: quote it afresh from what was received. ' +
      'Changes nothing until the user accepts one offer with journeyAcceptNewTerms. Only valid when nextAction is ' +
      'restart_hop2. ' +
      WALLET_ONLY,
    inputSchema: { type: 'object', properties: { journeyId: idField, slippageBps }, required: ['journeyId'] },
    outputSchema: {
      type: 'object',
      properties: {
        planId: { type: 'string' },
        journey: { type: 'object' },
        economic: { type: ['object', 'null'] },
        withheld: { type: 'array', items: { type: 'object' } },
        belowMinimum: { type: 'array', items: { type: 'object' } },
        gasTopUp: { type: 'object' },
        bindFailures: { type: 'array', items: { type: 'object' } },
      },
    },
  },

  journeyAcceptNewTerms: {
    name: 'journeyAcceptNewTerms',
    description:
      'V2. The user accepts one offer (planId) from journeyRestartQuote: a new second-order attempt starts and needs a ' +
      'new signature (journeyAdvance). The plan must spend exactly what was received, to the same recipient, with a ' +
      'firm floor. ' +
      WALLET_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        journeyId: idField,
        planId: { type: 'string', description: 'A planId from journeyRestartQuote for this journey.' },
        acceptEconomicStatus,
      },
      required: ['journeyId', 'planId'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        view: { type: 'object' },
        journey: { type: 'object' },
        next: { type: ['object', 'null'] },
        action: { type: 'string' },
      },
    },
  },

  meshCoverage: {
    name: 'meshCoverage',
    description:
      'V2. Directed mesh coverage: for each ordered chain pair, whether a route exists and why not. Say "any-to-any" ' +
      'ONLY when the result has anyToAny true (claim "any-to-any": every pair is direct). Otherwise quote `statement`. ' +
      'Route classes are never interchangeable: direct (one EMPX route, evidence-bound), reachable (provider route), ' +
      "journey (two separately signed orders via `via`), none (not selectable). Branch on each pair's typed `reasons` " +
      '(see blockedByReason), never on prose. Status unreported, unconfigured or dev-waived means nothing is implied ' +
      'about any pair. Optional source/destination (CAIP-2) filter the pairs.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'CAIP-2 chain id, e.g. eip155:8453. Only pairs from this chain.' },
        destination: { type: 'string', description: 'CAIP-2 chain id. Only pairs to this chain.' },
      },
    },
    outputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        claim: { type: 'string' },
        anyToAny: { type: 'boolean' },
        statement: { type: 'string' },
        counts: { type: 'object' },
        blockedByReason: { type: 'array', items: { type: 'object' } },
        pairs: { type: 'array', items: { type: 'object' } },
      },
    },
  },
};
