// src/resources.ts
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

export const STATIC_RESOURCES: StaticResource[] = [
  {
    uri: 'empx://chains',
    name: 'chains',
    title: 'Supported chains',
    description: 'Compact list of supported chains: id, name, native currency, canonical stable and wrapped native.',
    tool: 'listChains',
    args: {},
  },
];

export const RESOURCE_TEMPLATES: ResourceTemplate[] = [
  {
    uriTemplate: 'empx://chains/{chainId}/tokens',
    name: 'chain-tokens',
    title: 'Tokens on a chain',
    description: 'Curated tokens on one chain, with addresses, decimals and roles.',
    tool: 'findTokens',
    match: (uri) => {
      const m = /^empx:\/\/chains\/(\d+)\/tokens$/.exec(uri);
      return m ? { chainId: Number(m[1]) } : undefined;
    },
  },
  {
    uriTemplate: 'empx://intents/{intentId}',
    name: 'intent',
    title: 'Cross-chain intent',
    description: 'Live lifecycle status of a cross-chain intent.',
    tool: 'status',
    match: (uri) => {
      const m = /^empx:\/\/intents\/([^/]+)$/.exec(uri);
      return m ? { intentId: decodeURIComponent(m[1]) } : undefined;
    },
  },
  {
    uriTemplate: 'empx://baskets/{basketId}',
    name: 'basket',
    title: 'Basket',
    description: 'Live status of a basket and its cross-chain legs.',
    tool: 'basketStatus',
    match: (uri) => {
      const m = /^empx:\/\/baskets\/([^/]+)$/.exec(uri);
      return m ? { basketId: decodeURIComponent(m[1]) } : undefined;
    },
  },
];

// v2 mode: the same shape over the V2 tools. The V1 intent and basket resources are backed by V1-only tools,
// so they drop out of v2 mode on their own; `empx://baskets/{id}` is re-pointed at basketProgress.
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

export interface ResourceSet { statics: StaticResource[]; templates: ResourceTemplate[] }

export function resourcesFor(v2: boolean): ResourceSet {
  if (!v2) return { statics: STATIC_RESOURCES, templates: RESOURCE_TEMPLATES };
  return {
    statics: [...STATIC_RESOURCES, ...V2_STATIC_RESOURCES],
    templates: [
      ...RESOURCE_TEMPLATES.filter((t) => t.name !== 'basket' && t.name !== 'intent'),
      ...V2_RESOURCE_TEMPLATES,
    ],
  };
}

/** Maps a URI to the tool call that serves it. */
export function resolveResource(uri: string, v2 = false): { tool: string; args: Record<string, unknown> } | undefined {
  const set = resourcesFor(v2);
  const fixed = set.statics.find((r) => r.uri === uri);
  if (fixed) return { tool: fixed.tool, args: fixed.args };
  for (const t of set.templates) {
    const args = t.match(uri);
    if (args) return { tool: t.tool, args };
  }
  return undefined;
}
