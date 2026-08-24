import type { EmpxMcpConfig } from './config.js';

/** Headers to attach to every Partner API HTTP call. */
export function authHeaders(config: EmpxMcpConfig): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'x-api-key': config.apiKey,
  };
}

/** Injects agentId into a tool-call request body, matching PartnerAPI.ts's
 *  own convention (agentId is a BODY field, never a header -- verified
 *  2026-08-15 against PartnerAPI.ts:251,338,365,427,483,524,584,743).
 *  No-op if EMPX_AGENT_ID wasn't set -- "no agentId = unrestricted", the
 *  same deliberate per-integrator choice the raw HTTP API already makes. */
export function withAgentId(
  body: Record<string, unknown>,
  config: EmpxMcpConfig,
): Record<string, unknown> {
  if (!config.agentId) return body;
  return { ...body, agentId: config.agentId };
}
