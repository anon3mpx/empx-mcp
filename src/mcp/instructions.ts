// src/instructions.ts
//
// Sent once in the `initialize` result; hosts place it in the model's context
// alongside the tool list. It carries what no single tool description can:
// how the tools relate, and which multi-step flows must be completed. Keep it
// short -- some hosts truncate long instructions -- and keep tool names in
// sync with TOOL_SCHEMAS (server.test.ts checks every name mentioned exists).
// The text itself lives in v2/instructions.ts.
import type { EmpxMcpConfig } from '../config/config.js';
import { V2_SERVER_INSTRUCTIONS, V2_AUTONOMOUS_INSTRUCTIONS } from '../v2/instructions.js';

export function serverInstructions(config: EmpxMcpConfig): string {
  return config.executionMode === 'autonomous' ? V2_AUTONOMOUS_INSTRUCTIONS : V2_SERVER_INSTRUCTIONS;
}
