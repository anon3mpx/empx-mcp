// src/cli/doctor.ts
//
// Read-only preflight check (`empx-mcp --doctor` / `empx-mcp doctor`).
// Verifies env configuration, V2 API health & key capabilities, RPC mode, and
// autonomous wallet file/guardrail readiness without signing or broadcasting.
import { accessSync, constants, existsSync } from 'node:fs';
import { loadConfig, type EmpxMcpConfig } from '../config/config.js';
import { enabledToolNames } from '../config/toolsets.js';
import { TOOL_SCHEMAS } from '../mcp/toolSchemas.js';
import { createV2Client } from '../v2/clients/client.js';
import { v2Url } from '../v2/clients/http.js';
import { fetchWithDeadline } from '../runtime/httpTransport.js';
import { toToolError } from '../runtime/errors.js';

export type CheckStatus = 'pass' | 'warn' | 'fail';

export interface DoctorCheck {
  name: string;
  status: CheckStatus;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

export async function runDoctor(env: NodeJS.ProcessEnv = process.env): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];

  let config: EmpxMcpConfig;
  try {
    config = loadConfig(env);
    const enabled = enabledToolNames(config, Object.keys(TOOL_SCHEMAS));
    const authMode = config.apiKey ? 'apiKey' : config.x402Api ? 'x402' : 'none';
    const surface = config.profile
      ? `profile=${config.profile}`
      : config.toolsets
        ? `toolsets=${[...config.toolsets].join(',')}`
        : 'default';
    checks.push({
      name: 'config',
      status: 'pass',
      detail: `mode=${config.executionMode ?? 'wallet'} (${surface}, readOnly=${Boolean(config.readOnly)}), auth=${authMode}, maxTier=${config.maxTier}, tools=${enabled.size}`,
    });
  } catch (err) {
    checks.push({
      name: 'config',
      status: 'fail',
      detail: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, checks };
  }

  // 1. V2 API /health reachability
  try {
    const healthUrl = v2Url(config, '/health');
    const res = await fetchWithDeadline(
      healthUrl,
      { method: 'GET', headers: { accept: 'application/json' } },
      async (r) => ({ ok: r.ok, status: r.status }),
      config.httpTimeoutMs,
    );
    checks.push(
      res.ok
        ? { name: 'v2-health', status: 'pass', detail: `${healthUrl} responded HTTP ${res.status}` }
        : { name: 'v2-health', status: 'warn', detail: `${healthUrl} responded HTTP ${res.status}` },
    );
  } catch (err) {
    const e = toToolError(err);
    checks.push({ name: 'v2-health', status: 'fail', detail: `${e.code}: ${e.message}` });
  }

  // 2. V2 API authenticated /v2/capabilities check
  try {
    const caps = (await createV2Client(config).capabilities()) as Record<string, unknown>;
    const chains = Array.isArray(caps.chains) ? caps.chains.length : undefined;
    const rails = Array.isArray(caps.rails) ? caps.rails.length : undefined;
    const summary = [
      chains !== undefined ? `${chains} chains` : undefined,
      rails !== undefined ? `${rails} rails` : undefined,
    ]
      .filter(Boolean)
      .join(', ');
    checks.push({
      name: 'v2-capabilities',
      status: 'pass',
      detail: summary ? `Authenticated (${summary})` : 'Authenticated (/v2/capabilities OK)',
    });
  } catch (err) {
    const e = toToolError(err);
    checks.push({
      name: 'v2-capabilities',
      status: 'fail',
      detail: `${e.code}${e.httpStatus ? ` (HTTP ${e.httpStatus})` : ''}: ${e.message}${e.hint ? ` — ${e.hint}` : ''}`,
    });
  }

  // 3. RPC mode check
  if (config.rpcMode === 'public') {
    checks.push({
      name: 'rpc',
      status: 'warn',
      detail: 'EMPX_RPC_MODE=public (rate-limited; set private or x402 for production use)',
    });
  } else if (config.rpcMode === 'x402') {
    checks.push({
      name: 'rpc',
      status: 'pass',
      detail: `EMPX_RPC_MODE=x402 (${config.x402Endpoint})`,
    });
  } else if (config.rpcUrl) {
    try {
      const rpc = await fetchWithDeadline(
        config.rpcUrl,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
        },
        async (r) => {
          const text = await r.text();
          if (!r.ok) return { ok: false as const, detail: `HTTP ${r.status}: ${text.slice(0, 120)}` };
          const json = JSON.parse(text) as { result?: string; error?: { message?: string } };
          if (json.error) return { ok: false as const, detail: json.error.message ?? 'RPC error' };
          return { ok: true as const, chainId: json.result ? parseInt(json.result, 16) : undefined };
        },
        Math.min(config.httpTimeoutMs, 10_000),
      );
      checks.push(
        rpc.ok
          ? { name: 'rpc', status: 'pass', detail: `Private RPC reachable (chainId=${rpc.chainId ?? 'unknown'})` }
          : { name: 'rpc', status: 'fail', detail: `Private RPC error: ${rpc.detail}` },
      );
    } catch (err) {
      const e = toToolError(err);
      checks.push({ name: 'rpc', status: 'fail', detail: `Private RPC unreachable: ${e.message}` });
    }
  }

  // 4. Autonomous wallet & guardrails check (read-only; never reads key secrets)
  if (config.executionMode === 'autonomous' && config.autonomous) {
    const a = config.autonomous;
    const g = a.guardrails;
    if (a.signer.kind === 'keyFile') {
      try {
        accessSync(a.signer.path, constants.R_OK);
        checks.push({ name: 'autonomous-signer', status: 'pass', detail: `Key file readable: ${a.signer.path}` });
      } catch {
        checks.push({ name: 'autonomous-signer', status: 'fail', detail: `Key file not readable: ${a.signer.path}` });
      }
      if (a.signer.passwordFile) {
        try {
          accessSync(a.signer.passwordFile, constants.R_OK);
        } catch {
          checks.push({
            name: 'autonomous-password',
            status: 'fail',
            detail: `Password file not readable: ${a.signer.passwordFile}`,
          });
        }
      }
    } else {
      checks.push({
        name: 'autonomous-signer',
        status: 'warn',
        detail: 'Using EMPX_SIGNER_PRIVATE_KEY env var (prefer encrypted EMPX_SIGNER_KEY_FILE)',
      });
    }
    const paused = existsSync(g.pauseFile);
    checks.push({
      name: 'autonomous-guardrails',
      status: paused ? 'warn' : 'pass',
      detail: `${paused ? 'PAUSED (' + g.pauseFile + ' exists); ' : ''}caps $${g.maxTxUsd}/tx, $${g.maxDailyUsd}/24h, maxSlippage=${g.maxSlippageBps}bps`,
    });
  }

  return { ok: checks.every((c) => c.status !== 'fail'), checks };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines = report.checks.map((c) => `[${c.status.toUpperCase()}] ${c.name}: ${c.detail}`);
  lines.push(report.ok ? '\nDoctor passed.' : '\nDoctor found failures.');
  return lines.join('\n');
}
