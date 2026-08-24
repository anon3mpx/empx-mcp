import { toMcpTool, type EmpxToolSchema } from './toMcpTool.js';

function fail(msg: string): never {
  console.error('\nFAIL:', msg);
  process.exit(1);
}
function pass(msg: string): void {
  console.log('PASS:', msg);
}

// Self-contained fixture -- not imported from empx-cross-bridge's
// agentTools.ts, since a relative cross-repo import is fragile (only works
// if this package happens to be checked out next to that repo) and Task 7's
// real vendored toolSchemas.ts doesn't exist yet at this point in the plan.
// Shape matches a real TOOL_SCHEMAS entry exactly (agentTools.ts's `quote`).
const quoteFixture: EmpxToolSchema = {
  name: 'quote',
  description: 'Like execute() but does NOT build final calldata.',
  inputSchema: {
    type: 'object',
    properties: {
      from: { type: 'object' },
      to: { type: 'object' },
      wallet: { type: 'string' },
    },
    required: ['from', 'to', 'wallet'],
  },
};

const mcpTool = toMcpTool(quoteFixture);
if (mcpTool.name !== 'quote') fail(`expected name 'quote', got '${mcpTool.name}'`);
if (mcpTool.inputSchema.type !== 'object') fail(`expected inputSchema.type 'object'`);
if (!mcpTool.inputSchema.properties) fail(`expected inputSchema.properties to be present`);
if (JSON.stringify(mcpTool.inputSchema.required) !== JSON.stringify(['from', 'to', 'wallet'])) {
  fail(`expected required to pass through unchanged, got ${JSON.stringify(mcpTool.inputSchema.required)}`);
}
pass('toMcpTool() produces a valid wire-level Tool shape from a real TOOL_SCHEMAS-style entry');
