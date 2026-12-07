// src/v2/meshView.ts
//
// Directed mesh coverage, parsed strictly. Ported from
// empx-core/server/packages/core-types/src/meshView.ts (`parseMeshView`, `summarize`)
// and the vocabularies in core-types/src/mesh.ts (read 2026-10-21; the lists are
// those of openapi.yaml, schema MeshView). Everything a client may say is derived
// from the `pairs`: any stored claim, count or flag is recomputed and a mismatch is
// refused, so a view can never claim more than its pairs prove.
import { EmpxToolError } from '../../runtime/errors.js';

export const MESH_RAILS = ['cctp', 'layerzero', 'ccip', 'hyperlane', 'axelar', 'wormhole'] as const;
export const MESH_BLOCKED_REASONS = [
  'no_edge',
  'no_evidence',
  'evidence_failed',
  'evidence_stale',
  'evidence_hash_mismatch',
  'evidence_membership_mismatch',
  'evidence_identity_mismatch',
  'verifier_not_accepted',
  'protocol_unsupported',
  'unsupported_reverse',
  'role_forbids',
  'reach_only_no_empx_contract',
  'owner_exclusion',
  'prerequisite_missing',
  'provider_unavailable',
  'indirect_only',
] as const;
export const MESH_UNCONFIGURED = 'mesh_coverage_unconfigured';

export type MeshClaim = 'any-to-any' | 'partial' | 'none' | 'unreported' | 'unconfigured';
export type MeshStatus = 'reported' | 'unreported' | 'unconfigured' | 'dev-waived';
export type MeshRoute = 'direct' | 'reachable' | 'journey' | 'none';

export interface MeshPairView {
  source: string;
  destination: string;
  route: MeshRoute;
  selectable: boolean;
  rail: string | null;
  provenRails: string[];
  via?: string;
  reasons: string[];
}
export interface MeshView {
  status: MeshStatus;
  reason: string | null;
  mode: 'dev' | 'enforced';
  claim: MeshClaim;
  membershipRevision: string | null;
  generatedAt: number | null;
  counts: { total: number; direct: number; reachable: number; journey: number; blocked: number; candidate: number };
  blockedByReason: Record<string, number>;
  fullDirectComplete: boolean;
  fullJourneyComplete: boolean;
  releaseSlice: { name: string; pairs: string[]; excluded: Array<{ pair: string; decision: string }> } | null;
  pairs: MeshPairView[];
}

const bad = (m: string) =>
  new EmpxToolError('INCONSISTENT', `mesh view: ${m}`, false, 'Do not rely on this view; ask the operator.');

function derive(v: Pick<MeshView, 'status' | 'pairs'>): {
  reason: string | null;
  claim: MeshClaim;
  direct: boolean;
  journey: boolean;
  counts: Omit<MeshView['counts'], 'blocked' | 'candidate'>;
} {
  const n = (r: MeshRoute) => v.pairs.filter((p) => p.route === r).length;
  const total = v.pairs.length,
    direct = n('direct'),
    journey = n('journey');
  if (v.status === 'unreported')
    return {
      reason: null,
      claim: 'unreported',
      direct: false,
      journey: false,
      counts: { total: 0, direct: 0, reachable: 0, journey: 0 },
    };
  if (v.status === 'unconfigured')
    return {
      reason: MESH_UNCONFIGURED,
      claim: 'unconfigured',
      direct: false,
      journey: false,
      counts: { total: 0, direct: 0, reachable: 0, journey: 0 },
    };
  if (v.status === 'dev-waived')
    return {
      reason: null,
      claim: 'unreported',
      direct: false,
      journey: false,
      counts: { total: 0, direct: 0, reachable: 0, journey: 0 },
    };
  return {
    reason: null,
    claim: total > 0 && direct === total ? 'any-to-any' : v.pairs.some((p) => p.selectable) ? 'partial' : 'none',
    direct: total > 0 && direct === total,
    journey: total > 0 && direct + journey === total,
    counts: { total, direct, reachable: n('reachable'), journey },
  };
}

/** Strict parse of a view received from the server. Throws INCONSISTENT on anything its own pairs do not support. */
export function parseMeshView(raw: unknown): MeshView {
  const v = raw as Partial<MeshView> | null;
  if (!v || typeof v !== 'object' || !Array.isArray(v.pairs)) throw bad('not a mesh view');
  const reasons = new Set<string>(MESH_BLOCKED_REASONS);
  const routes = new Set<string>(['direct', 'reachable', 'journey', 'none']);
  const rails = new Set<string | null>([...MESH_RAILS, null]);
  for (const p of v.pairs) {
    if (
      !p ||
      !routes.has(p.route) ||
      !rails.has(p.rail) ||
      !Array.isArray(p.reasons) ||
      p.reasons.some((r) => !reasons.has(r))
    ) {
      throw bad('unknown route, rail or reason');
    }
    if (p.selectable !== (p.route !== 'none'))
      throw bad(`pair ${p.source}->${p.destination} has an inconsistent selectable flag`);
    if (p.route === 'journey' && !p.via)
      throw bad(`journey pair ${p.source}->${p.destination} names no intermediate chain`);
    if (p.route !== 'journey' && p.via) throw bad('only a journey route has an intermediate chain');
  }
  if (
    v.status !== 'reported' &&
    v.status !== 'unreported' &&
    v.status !== 'unconfigured' &&
    v.status !== 'dev-waived'
  ) {
    throw bad('unknown status');
  }
  const mode = v.mode === 'dev' ? 'dev' : 'enforced';
  if (v.status !== 'reported' && v.pairs.length > 0) throw bad(`a "${v.status}" view carries no pairs`);
  if (v.status === 'unconfigured' && mode === 'dev') throw bad('an unconfigured view is an enforced-mode view');
  if (v.status === 'dev-waived' && mode !== 'dev') throw bad('only a dev view can be dev-waived');
  const d = derive({ status: v.status, pairs: v.pairs });
  if (v.reason !== d.reason) throw bad(`reason ${String(v.reason)} does not match status "${v.status}"`);
  if (v.claim !== d.claim)
    throw bad(`claim "${String(v.claim)}" is not supported by the pairs (they support "${d.claim}")`);
  if (v.fullDirectComplete !== d.direct || v.fullJourneyComplete !== d.journey)
    throw bad('completeness flags disagree with the pairs');
  for (const k of ['total', 'direct', 'reachable', 'journey'] as const) {
    if (v.counts?.[k] !== d.counts[k]) throw bad(`count ${k} disagrees with the pairs`);
  }
  return v as MeshView;
}

const REASON_MEANING: Readonly<Record<string, string>> = {
  no_edge: 'no EMPX-configured route between these chains',
  no_evidence: 'a route is configured but nothing has proven it yet',
  evidence_failed: 'the proof run for this route failed',
  evidence_stale: 'the proof for this route is out of date',
  evidence_hash_mismatch: 'the proof does not match the deployed artifact',
  evidence_membership_mismatch: 'the proof does not match the current mesh membership',
  evidence_identity_mismatch: 'the proof was made for different contracts',
  verifier_not_accepted: 'the destination verifier is not accepted for this route',
  protocol_unsupported: 'the rail does not support this direction',
  unsupported_reverse: 'the reverse direction is not supported',
  role_forbids: 'a chain role forbids this direction',
  reach_only_no_empx_contract: 'reachable through a provider only; no EMPX contract on one end',
  owner_exclusion: 'excluded by an explicit owner decision',
  prerequisite_missing: 'a prerequisite for this route is missing',
  provider_unavailable: 'the provider for this route is unavailable',
  indirect_only: 'only reachable as two separately signed orders (a journey), never a direct transfer',
};

/** What an agent may say about the mesh, derived from the strictly parsed view only. */
export function describeMesh(v: MeshView): { statement: string; anyToAny: boolean } {
  const c = v.counts;
  switch (v.claim) {
    case 'any-to-any':
      return {
        anyToAny: true,
        statement: `Every one of the ${c.total} directed pairs has a direct, evidence-verified route.`,
      };
    case 'partial':
      return {
        anyToAny: false,
        statement:
          `Partial coverage, NOT any-to-any: ${c.direct} direct, ${c.reachable} reachable and ${c.journey} journey ` +
          `(two signed orders) of ${c.total} pairs are selectable; ${c.blocked} are not.`,
      };
    case 'none':
      return {
        anyToAny: false,
        statement: `No pair is selectable (${c.total} pairs checked). Branch on each pair's reasons.`,
      };
    case 'unconfigured':
      return {
        anyToAny: false,
        statement: `This deployment has no mesh coverage source (${MESH_UNCONFIGURED}), so CCTP and CCIP routes are held. Nothing is implied about any pair.`,
      };
    default:
      return {
        anyToAny: false,
        statement:
          v.status === 'dev-waived'
            ? 'Dev deployment: mesh coverage is not required and not gating routes. This is not proof about any pair.'
            : 'Coverage is configured but missing, stale or unreadable. Nothing is implied about any pair.',
      };
  }
}

export function blockedReasonGuide(v: MeshView): Array<{ reason: string; pairs: number; meaning: string }> {
  return Object.entries(v.blockedByReason).map(([reason, pairs]) => ({
    reason,
    pairs,
    meaning: REASON_MEANING[reason] ?? reason,
  }));
}
