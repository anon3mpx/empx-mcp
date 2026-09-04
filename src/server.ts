// src/server.ts
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { EmpxMcpConfig } from './config.js';
import { toMcpTool } from './toMcpTool.js';
import { TOOL_SCHEMAS } from './toolSchemas.js';
import { handleQuote, handleSimulate, handleStatus, handleBasket, handleScanWallet } from './tools/simpleTools.js';
import { handleExecute } from './tools/execute.js';
import { handleMultiswap } from './tools/multiswap.js';
import {
  handleBasketCapabilities,
  handleBasketLegRetry,
  handleBasketLegSubmitted,
  handleBasketStatus,
  handleExecuteBasket,
} from './tools/executeBasket.js';
import { handleErc7683Resolve, handleErc7683Open } from './tools/erc7683.js';
import { handleCreateBurnerWallet } from './tools/createBurnerWallet.js';
import { handleGetPositions } from './tools/getPositions.js';

export function createEmpxMcpServer(config: EmpxMcpConfig): Server {
  const server = new Server(
    { name: 'empx-mcp', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Object.values(TOOL_SCHEMAS).map(toMcpTool),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const a = (args ?? {}) as Record<string, unknown>;
    try {
      const result = await dispatch(name, a, config);
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { content: [{ type: 'text', text: message }], isError: true };
    }
  });

  return server;
}

async function dispatch(name: string, args: Record<string, unknown>, config: EmpxMcpConfig) {
  switch (name) {
    case 'execute': return handleExecute(config, args);
    case 'quote': return handleQuote(config, args);
    case 'simulate': return handleSimulate(config, args);
    case 'status': return handleStatus(config, args);
    case 'basket': return handleBasket(config, args);
    case 'multiswap': return handleMultiswap(config, args);
    case 'executeBasket': return handleExecuteBasket(config, args);
    case 'basketCapabilities': return handleBasketCapabilities(config, args);
    case 'basketStatus': return handleBasketStatus(config, args);
    case 'basketLegSubmitted': return handleBasketLegSubmitted(config, args);
    case 'basketLegRetry': return handleBasketLegRetry(config, args);
    case 'erc7683Resolve': return handleErc7683Resolve(config, args);
    case 'erc7683Open': return handleErc7683Open(config, args);
    case 'scanWallet': return handleScanWallet(config, args);
    case 'getPositions': return handleGetPositions(config, args);
    case 'createBurnerWallet': return handleCreateBurnerWallet(config, args);
    default: throw new Error(`Unknown tool: ${name}`);
  }
}
