// src/prompts.ts
//
// MCP prompts: user-invoked templates (hosts show them as slash commands) for
// the multi-step flows. Each expands to one user message that walks the model
// through the right tools in the right order, which is exactly where agents go
// wrong -- e.g. editing a plan, inventing a slippage number, or treating a
// basket as atomic. The prompts themselves live in v2/prompts.ts.
//
// Prompt arguments are always strings on the wire. `tools` lists what a prompt
// depends on; a prompt is hidden when EMPX_TOOLSETS / EMPX_READ_ONLY disable
// any of them. server.test.ts checks every listed tool exists.
//
// `modes` says which EMPX_EXECUTION_MODE a prompt belongs to (default: wallet
// only). The wallet-mode prompts tell the model it never signs, which is false
// in autonomous mode, so they are hidden there.
import type { ExecutionMode } from '../config/config.js';
import { V2_PROMPTS } from '../v2/prompts.js';

export interface PromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface EmpxPrompt {
  name: string;
  title: string;
  description: string;
  arguments: PromptArgument[];
  tools: readonly string[];
  /** Execution modes this prompt is offered in. Undefined means wallet only. */
  modes?: readonly ExecutionMode[];
  render: (args: Record<string, string>) => string;
}

export const PROMPTS: Record<string, EmpxPrompt> = { ...V2_PROMPTS };

export function renderPrompt(prompt: EmpxPrompt, args: Record<string, string> | undefined): string {
  const given = args ?? {};
  const missing = prompt.arguments.filter((p) => p.required && !given[p.name]?.trim()).map((p) => p.name);
  if (missing.length > 0) {
    throw new Error(`Prompt ${prompt.name} is missing required argument(s): ${missing.join(', ')}`);
  }
  return prompt.render(given);
}
