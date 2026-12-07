import assert from 'node:assert/strict';
import test from 'node:test';

import { parseMeshView, describeMesh, blockedReasonGuide, type MeshView, type MeshPairView } from './meshView.js';

const pair = (route: MeshPairView['route'], over: Partial<MeshPairView> = {}): MeshPairView => ({
  source: 'eip155:8453',
  destination: 'eip155:10',
  route,
  selectable: route !== 'none',
  rail: route === 'direct' ? 'cctp' : null,
  provenRails: [],
  ...(route === 'journey' ? { via: 'eip155:1' } : {}),
  reasons: route === 'none' ? ['no_edge'] : route === 'journey' ? ['indirect_only'] : [],
  ...over,
});

function view(pairs: MeshPairView[], over: Partial<MeshView> = {}): MeshView {
  const n = (r: string) => pairs.filter((p) => p.route === r).length;
  const direct = n('direct');
  return {
    status: 'reported',
    reason: null,
    mode: 'enforced',
    claim: direct === pairs.length ? 'any-to-any' : pairs.some((p) => p.selectable) ? 'partial' : 'none',
    membershipRevision: 'rev1',
    generatedAt: 1,
    counts: {
      total: pairs.length,
      direct,
      reachable: n('reachable'),
      journey: n('journey'),
      blocked: n('none'),
      candidate: 0,
    },
    blockedByReason: n('none') ? { no_edge: n('none') } : {},
    fullDirectComplete: direct === pairs.length,
    fullJourneyComplete: direct + n('journey') === pairs.length,
    releaseSlice: null,
    pairs,
    ...over,
  };
}

test('any-to-any is said only when every pair is direct', () => {
  assert.equal(describeMesh(parseMeshView(view([pair('direct'), pair('direct')]))).anyToAny, true);
  const partial = describeMesh(parseMeshView(view([pair('direct'), pair('journey'), pair('none')])));
  assert.equal(partial.anyToAny, false);
  assert.match(partial.statement, /NOT any-to-any/);
  assert.match(partial.statement, /1 direct/);
});

test('a stored claim its pairs do not support is refused', () => {
  const v = view([pair('direct'), pair('none')], { claim: 'any-to-any' });
  assert.throws(() => parseMeshView(v), /claim "any-to-any" is not supported/);
  assert.throws(() => parseMeshView(view([pair('direct')], { fullJourneyComplete: false })), /completeness flags/);
  const counts = view([pair('direct'), pair('none')]);
  counts.counts.direct = 2;
  assert.throws(() => parseMeshView(counts), /count direct disagrees/);
});

test('inconsistent pairs are refused: selectable flag, journey via, unknown reason or rail', () => {
  assert.throws(() => parseMeshView(view([pair('none', { selectable: true })])), /selectable/);
  assert.throws(() => parseMeshView(view([pair('journey', { via: undefined })])), /intermediate chain/);
  assert.throws(() => parseMeshView(view([pair('direct', { via: 'eip155:1' })])), /only a journey/);
  assert.throws(() => parseMeshView(view([pair('none', { reasons: ['because'] })])), /unknown route, rail or reason/);
  assert.throws(
    () => parseMeshView(view([pair('direct', { rail: 'carrier-pigeon' })])),
    /unknown route, rail or reason/,
  );
  assert.throws(() => parseMeshView({ status: 'reported' }), /not a mesh view/);
});

test('an unconfigured or unreported view claims nothing about any pair', () => {
  const unconfigured = parseMeshView(
    view([], {
      status: 'unconfigured',
      reason: 'mesh_coverage_unconfigured',
      claim: 'unconfigured',
      fullDirectComplete: false,
      fullJourneyComplete: false,
      counts: { total: 0, direct: 0, reachable: 0, journey: 0, blocked: 0, candidate: 0 },
    }),
  );
  const d = describeMesh(unconfigured);
  assert.equal(d.anyToAny, false);
  assert.match(d.statement, /no mesh coverage source/);
  // an unconfigured view that carries pairs is a lie
  assert.throws(
    () =>
      parseMeshView(
        view([pair('direct')], { status: 'unconfigured', reason: 'mesh_coverage_unconfigured', claim: 'unconfigured' }),
      ),
    /carries no pairs/,
  );
});

test('blocked reasons are explained in words', () => {
  const guide = blockedReasonGuide(parseMeshView(view([pair('none')])));
  assert.deepEqual(
    guide.map((g) => g.reason),
    ['no_edge'],
  );
  assert.match(guide[0]!.meaning, /no EMPX-configured route/);
});
