import type { EmpxToolSchema } from '../../mcp/toMcpTool.js';
import { idField } from './schemaParts.js';
const verification =
  'Verify deliveries per docs/integrators/webhooks.md: x-empx-signature: t=<unix SECONDS>,v1=<hmac>; HMAC-SHA256 over <t>.<raw body>, 300 s window.';
const range = {
  type: 'object' as const,
  additionalProperties: false,
  properties: { sinceSec: { type: 'integer' }, untilSec: { type: 'integer' } },
};
export const V2_OPS_TOOLS: Record<string, EmpxToolSchema> = {
  registerWebhook: {
    name: 'registerWebhook',
    description:
      'V2 opt-in ops. Register an HTTPS public endpoint on port 443. Signing secret is saved exclusively to a 0600 file under EMPX_SECRETS_DIR, never returned. Event filtering is not supported by this API. ' +
      verification,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { url: { type: 'string' } },
      required: ['url'],
    },
  },
  listWebhooks: {
    name: 'listWebhooks',
    description: 'V2 opt-in ops. List owned webhooks and secret counts, never signing secrets.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  disableWebhook: {
    name: 'disableWebhook',
    description: 'V2 opt-in ops. Disable an owned webhook. ' + verification,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { webhookId: idField },
      required: ['webhookId'],
    },
  },
  rotateWebhookSecret: {
    name: 'rotateWebhookSecret',
    description:
      'V2 opt-in ops. Add a new signing secret, saved exclusively to a 0600 file. Previous secret keeps signing until retired. ' +
      verification,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { webhookId: idField },
      required: ['webhookId'],
    },
  },
  retireWebhookSecret: {
    name: 'retireWebhookSecret',
    description:
      'V2 opt-in ops. Stop signing with the older webhook secret after the receiver has switched. ' + verification,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { webhookId: idField },
      required: ['webhookId'],
    },
  },
  analyticsOverview: {
    name: 'analyticsOverview',
    description:
      'V2 opt-in ops. Read your API key tenant’s volume, fees and outcomes for an optional Unix-seconds range. No tenant override.',
    inputSchema: range,
  },
  dashboardSummary: {
    name: 'dashboardSummary',
    description:
      'V2 opt-in ops. Read the dashboard module summary for your API key tenant and optional Unix-seconds range. Requires dashboard authorization.',
    inputSchema: range,
  },
  corridors: {
    name: 'corridors',
    description: 'V2. Read deployment-supported corridors.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    outputSchema: {
      type: 'object',
      properties: {
        corridors: { type: 'array', items: { type: 'object' } },
      },
    },
  },
};
