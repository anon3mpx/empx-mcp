#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { createEmpxMcpServer } from './server.js';

async function main() {
  const config = loadConfig();
  const server = createEmpxMcpServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('empx-mcp failed to start:', err instanceof Error ? err.message : err);
  process.exit(1);
});
