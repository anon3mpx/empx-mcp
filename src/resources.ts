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
