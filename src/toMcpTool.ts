/** Matches ToolSchema's shape in empx-cross-bridge/src/vps/sdk/agentTools.ts
 *  and empx-swap-sdk/src/agent/schemas.ts -- both already produce this. */
export interface EmpxToolSchema {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties?: Record<string, unknown>;
    required?: string[];
  };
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
  };
}

export function toMcpTool(schema: EmpxToolSchema): McpTool {
  return {
    name: schema.name,
    description: schema.description,
    inputSchema: schema.inputSchema,
  };
}
