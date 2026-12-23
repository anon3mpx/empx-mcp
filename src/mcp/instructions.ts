// src/mcp/instructions.ts
//
// Sent once in the `initialize` result; hosts place it in the model's context
// alongside the tool list. It carries what no single tool description can:
// how the tools relate, and which multi-step flows must be completed. Keep it
// short -- some hosts truncate long instructions -- and keep tool names in
// sync with enabled tools (server.test.ts checks every name mentioned exists).
// The text itself lives in v2/instructions.ts.
import type { EmpxMcpConfig } from '../config/config.js';
import { buildV2ServerInstructions, V2_AUTONOMOUS_INSTRUCTIONS } from '../v2/instructions.js';

export function serverInstructions(config: EmpxMcpConfig, enabled?: ReadonlySet<string>): string {
  return config.executionMode === 'autonomous' ? V2_AUTONOMOUS_INSTRUCTIONS : buildV2ServerInstructions(enabled);
}
