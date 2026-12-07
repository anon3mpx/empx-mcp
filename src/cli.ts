#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config/config.js';
import { createEmpxMcpServer } from './mcp/server.js';
import { loadAgentWallet } from './autonomous/agentWallet.js';

async function main() {
  const config = loadConfig();
  if (config.executionMode === 'autonomous') {
    config.agentWallet = await loadAgentWallet(config);
    const g = config.autonomous!.guardrails;
    console.error(
      `[empx-mcp] AUTONOMOUS mode: signing as ${config.agentWallet.address} (${config.agentWallet.source}). ` +
        `Caps: $${g.maxTxUsd}/trade, $${g.maxDailyUsd}/24h. Pause by creating ${g.pauseFile}.`,
    );
  }
  const server = createEmpxMcpServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('empx-mcp failed to start:', err instanceof Error ? err.message : err);
  process.exit(1);
});
