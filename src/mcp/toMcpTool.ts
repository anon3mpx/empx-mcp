/** Matches ToolSchema's shape in empx-cross-bridge/src/vps/sdk/agentTools.ts
 *  and empx-swap-sdk/src/agent/schemas.ts -- both already produce this. */
export interface EmpxToolSchema {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties?: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
  /** Optional structured-output contract. empx-swap-sdk defines one on 14 of
   *  its 18 tools and empx-cross-bridge on all of its; v1 dropped every one of
   *  them by hand-copying only inputSchema. Verified 2026-09-01 that
   *  @modelcontextprotocol/sdk@1.30.0 carries `outputSchema` on the wire-level
   *  Tool type (types.d.ts:2388) and `structuredContent` on CallTool results
   *  (:2601), so passing these through is real, not decorative. */
  outputSchema?: Record<string, unknown>;
  /** Behaviour hints for the host. Kept in toolAnnotations.ts and merged in
   *  toolSchemas.ts rather than written into each schema, because a third of
   *  the schemas come straight from empx-swap-sdk. */
  annotations?: ToolAnnotations;
}

/** MCP ToolAnnotations (@modelcontextprotocol/sdk@1.30.0 types.d.ts:2360).
 *  All hints are advisory; hosts must not treat them as a security boundary. */
export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** Wire-level MCP Tool shape, matching @modelcontextprotocol/sdk's own
 *  ToolSchema type (dist/cjs/types.d.ts:2383, verified 2026-08-15). */
export interface McpTool {
  name: string;
  description?: string;
  inputSchema: {
    type: 'object';
    properties?: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
  outputSchema?: Record<string, unknown>;
  annotations?: ToolAnnotations;
}

export function toMcpTool(schema: EmpxToolSchema): McpTool {
  const tool: McpTool = {
    name: schema.name,
    description: schema.description,
    inputSchema: schema.inputSchema,
  };
  if (isMcpObjectSchema(schema.outputSchema)) tool.outputSchema = schema.outputSchema;
  if (schema.annotations) tool.annotations = schema.annotations;
  return tool;
}

/** MCP pins `Tool.outputSchema.type` to the LITERAL "object"
 *  (@modelcontextprotocol/sdk@1.30.0 types.d.ts:2388-2392, read 2026-09-01) --
 *  it is not "any JSON Schema". Four empx-swap-sdk tools declare a non-object
 *  contract and must therefore be emitted with NO outputSchema rather than
 *  their real one:
 *      getSupportedChains  type: "array"
 *      getTokenPriceUSD    type: "number"
 *      getTokenDecimals    type: "integer"
 *      getTokenSymbol      type: "string"
 *  Passing those through unchanged produces a `tools/list` response that fails
 *  the SDK's own validation. Dropping the schema is lossy but correct; wrapping
 *  the scalar in a synthetic envelope would change the tool's actual return
 *  shape, which is worse.
 *
 *  This also gates `structuredContent` in server.ts: MCP requires a tool that
 *  DECLARES an outputSchema to return conforming structuredContent, so the two
 *  decisions must be made from the same predicate. */
export function isMcpObjectSchema(s: unknown): s is Record<string, unknown> {
  return typeof s === 'object' && s !== null && (s as Record<string, unknown>).type === 'object';
}
