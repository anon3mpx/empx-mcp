// src/mcp/resources.ts
//
// MCP resources: read-only state a host can attach to the conversation
// without a tool call (and without a tool-approval prompt). Each one is a
// thin view over an existing read-only tool, so it goes through the same
// handler, argument validation, and toolset gating -- a resource is only
// offered when its backing tool is enabled.

export interface StaticResource {
  uri: string;
  name: string;
  title: string;
  description: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface ResourceTemplate {
  uriTemplate: string;
  name: string;
  title: string;
  description: string;
  tool: string;
  /** Returns the tool arguments for a matching URI, or undefined. */
  match: (uri: string) => Record<string, unknown> | undefined;
}

const BASE_STATIC_RESOURCES: StaticResource[] = [
  {
    uri: 'empx://chains',
    name: 'chains',
    title: 'Supported chains',
    description: 'Compact list of supported chains: id, name, native currency, canonical stable and wrapped native.',
    tool: 'listChains',
    args: {},
  },
];

const BASE_RESOURCE_TEMPLATES: ResourceTemplate[] = [
  {
    uriTemplate: 'empx://chains/{chainId}/tokens',
    name: 'chain-tokens',
    title: 'Tokens on a chain',
    description:
      'Curated tokens on one chain (numeric EVM chainId, CAIP-2 id, or "solana"), with addresses, CAIP-19 ids, decimals and roles.',
    tool: 'findTokens',
    match: (uri) => {
      const m = /^empx:\/\/chains\/([^/]+)\/tokens$/.exec(uri);
      if (!m) return undefined;
      const raw = decodeURIComponent(m[1]!);
      if (/^\d+$/.test(raw)) return { chainId: Number(raw) };
      if (raw === 'solana' || raw.includes(':')) return { chain: raw };
      return undefined;
    },
  },
];

// Served by V2 tools.
const V2_STATIC_RESOURCES: StaticResource[] = [
  {
    uri: 'empx://mesh',
    name: 'mesh',
    title: 'Route mesh coverage',
    description:
      'Which chain pairs have a route, by class (direct, reachable, journey, none) with typed reasons for the ones that do not. ' +
      'The coverage claim is derived from the pairs: "any-to-any" is said only when every pair is direct.',
    tool: 'meshCoverage',
    args: {},
  },
];

const V2_RESOURCE_TEMPLATES: ResourceTemplate[] = [
  {
    uriTemplate: 'empx://compositions/{compositionId}',
    name: 'composition',
    title: 'Transfer and gas composition',
    description: 'Independent primary transfer and destination gas top-up status.',
    tool: 'compositionStatus',
    match: (uri) => {
      const m = /^empx:\/\/compositions\/([^/]+)$/.exec(uri);
      return m ? { compositionId: decodeURIComponent(m[1]) } : undefined;
    },
  },
  {
    uriTemplate: 'empx://transfers/{intentId}',
    name: 'transfer',
    title: 'V2 transfer',
    description: 'Live status of a V2 transfer (intent), with the step to do next.',
    tool: 'transferStatus',
    match: (uri) => {
      const m = /^empx:\/\/transfers\/([^/]+)$/.exec(uri);
      return m ? { intentId: decodeURIComponent(m[1]) } : undefined;
    },
  },
  {
    uriTemplate: 'empx://journeys/{journeyId}',
    name: 'journey',
    title: 'Two-order journey',
    description: 'Live status of a two-order journey; branch on its nextAction.',
    tool: 'journeyStatus',
    match: (uri) => {
      const m = /^empx:\/\/journeys\/([^/]+)$/.exec(uri);
      return m ? { journeyId: decodeURIComponent(m[1]) } : undefined;
    },
  },
  {
    uriTemplate: 'empx://baskets/{basketId}',
    name: 'basket',
    title: 'Basket',
    description: 'Live progress of a V2 basket and each of its legs (a basket is not atomic).',
    tool: 'basketProgress',
    match: (uri) => {
      const m = /^empx:\/\/baskets\/([^/]+)$/.exec(uri);
      return m ? { basketId: decodeURIComponent(m[1]) } : undefined;
    },
  },
];

export const STATIC_RESOURCES: StaticResource[] = [...BASE_STATIC_RESOURCES, ...V2_STATIC_RESOURCES];
export const RESOURCE_TEMPLATES: ResourceTemplate[] = [...BASE_RESOURCE_TEMPLATES, ...V2_RESOURCE_TEMPLATES];

/** Maps a URI to the tool call that serves it. */
export function resolveResource(uri: string): { tool: string; args: Record<string, unknown> } | undefined {
  const fixed = STATIC_RESOURCES.find((r) => r.uri === uri);
  if (fixed) return { tool: fixed.tool, args: fixed.args };
  for (const t of RESOURCE_TEMPLATES) {
    const args = t.match(uri);
    if (args) return { tool: t.tool, args };
  }
  return undefined;
}

export interface ResourceLinkBlock {
  type: 'resource_link';
  uri: string;
  name: string;
  title: string;
  description: string;
  mimeType: 'application/json';
}

/** Builds MCP resource_link blocks for stateful V2 tool outputs when the backing status resource is enabled. */
export function resourceLinksForResult(
  toolName: string,
  result: unknown,
  enabled: ReadonlySet<string>,
): ResourceLinkBlock[] {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return [];
  const r = result as Record<string, unknown>;
  const links: ResourceLinkBlock[] = [];
  const id = (key: string) => (typeof r[key] === 'string' && r[key].length > 0 ? r[key] : undefined);

  if (
    (toolName === 'commitTransfer' || toolName === 'commitBasketLeg' || toolName === 'executeAndSend') &&
    enabled.has('transferStatus')
  ) {
    const intentId = id('intentId');
    if (intentId) {
      links.push({
        type: 'resource_link',
        uri: `empx://transfers/${encodeURIComponent(intentId)}`,
        name: `transfer-${intentId}`,
        title: `Transfer ${intentId}`,
        description: 'Live status of this V2 transfer intent.',
        mimeType: 'application/json',
      });
    }
  }
  if (toolName === 'journeyCommit' && enabled.has('journeyStatus')) {
    const journeyId = id('journeyId');
    if (journeyId) {
      links.push({
        type: 'resource_link',
        uri: `empx://journeys/${encodeURIComponent(journeyId)}`,
        name: `journey-${journeyId}`,
        title: `Journey ${journeyId}`,
        description: 'Live status of this two-order journey.',
        mimeType: 'application/json',
      });
    }
  }
  if (
    (toolName === 'planBasket' || toolName === 'beginBasket' || toolName === 'quoteLiquidation') &&
    enabled.has('basketProgress')
  ) {
    const basketId = id('basketId');
    if (basketId) {
      links.push({
        type: 'resource_link',
        uri: `empx://baskets/${encodeURIComponent(basketId)}`,
        name: `basket-${basketId}`,
        title: `Basket ${basketId}`,
        description: 'Live progress of this V2 basket.',
        mimeType: 'application/json',
      });
    }
  }
  if (toolName === 'commitTransferWithGas' && enabled.has('compositionStatus')) {
    const compositionId = id('compositionId');
    if (compositionId) {
      links.push({
        type: 'resource_link',
        uri: `empx://compositions/${encodeURIComponent(compositionId)}`,
        name: `composition-${compositionId}`,
        title: `Composition ${compositionId}`,
        description: 'Live status of this primary transfer + gas top-up composition.',
        mimeType: 'application/json',
      });
    }
  }
  return links;
}
