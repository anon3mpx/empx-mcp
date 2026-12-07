import Ajv from 'ajv';
import type { EmpxMcpConfig } from '../../config/config.js';
import { EmpxToolError } from '../../runtime/errors.js';
import { V2_OPS_TOOLS } from '../../v2/schemas/opsSchemas.js';
import type { OpsRange } from '../../v2/clients/opsClient.js';
import { makeClient } from './v2Common.js';
import { writeSecretFile } from '../../v2/domain/secretFile.js';
import { isAutonomous } from '../../autonomous/autonomous.js';
const ajv = new Ajv({ strict: false });
const validRange = ajv.compile<OpsRange>(V2_OPS_TOOLS.analyticsOverview!.inputSchema);
function checkRange(args: Record<string, unknown>): OpsRange {
  if (!validRange(args)) throw new EmpxToolError('INVALID_ARGUMENTS', ajv.errorsText(validRange.errors));
  if (typeof args.sinceSec === 'number' && typeof args.untilSec === 'number' && args.sinceSec > args.untilSec)
    throw new EmpxToolError('INVALID_RANGE', 'sinceSec must not exceed untilSec.');
  return args;
}
export async function handleAnalyticsOverview(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return makeClient(config).ops.analyticsOverview(checkRange(args));
}
export async function handleDashboardSummary(config: EmpxMcpConfig, args: Record<string, unknown>) {
  return makeClient(config).ops.dashboardSummary(checkRange(args));
}
export async function handleCorridors(config: EmpxMcpConfig, _args: Record<string, unknown>) {
  return makeClient(config).ops.corridors();
}

function refuseOpsWrite(config: EmpxMcpConfig) {
  if (isAutonomous(config)) throw new EmpxToolError('AUTONOMOUS_OPS_WRITE', 'Autonomous mode cannot change webhooks.');
}
function secretsDir(config: EmpxMcpConfig): string {
  if (!config.secretsDir)
    throw new EmpxToolError('SECRETS_DIR_REQUIRED', 'Set EMPX_SECRETS_DIR before creating or rotating a webhook.');
  return config.secretsDir;
}
function saveSecret(dir: string, result: unknown, label: 'secret' | 'rotated', id?: string) {
  if (
    !result ||
    typeof result !== 'object' ||
    !('secret' in result) ||
    typeof result.secret !== 'string' ||
    (!id && (!('id' in result) || typeof result.id !== 'string'))
  ) {
    throw new EmpxToolError(
      'SECRET_FILE_FAILED',
      'The webhook secret was lost: the API response was invalid.',
      false,
      'Call rotateWebhookSecret after checking the deployment.',
    );
  }
  const webhookId = id ?? ('id' in result && typeof result.id === 'string' ? result.id : '');
  return { webhookId, secretFile: writeSecretFile(dir, webhookId, label, result.secret) };
}
function withoutSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key, v]) => !/secret|signature/i.test(key) || (key === 'secrets' && typeof v === 'number'))
        .map(([key, v]) => [key, withoutSecrets(v)]),
    );
  return value;
}
export async function handleRegisterWebhook(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseOpsWrite(config);
  const dir = secretsDir(config);
  let url: URL;
  try {
    url = new URL(String(args.url));
  } catch {
    throw new EmpxToolError('INVALID_ARGUMENTS', 'Webhook url must be HTTPS on port 443.');
  }
  if (url.protocol !== 'https:' || (url.port && url.port !== '443') || url.username || url.password)
    throw new EmpxToolError('INVALID_ARGUMENTS', 'Webhook url must be HTTPS on port 443 without credentials.');
  return saveSecret(dir, await makeClient(config).ops.registerWebhook(String(args.url)), 'secret');
}
export async function handleRotateWebhookSecret(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseOpsWrite(config);
  const dir = secretsDir(config),
    id = String(args.webhookId);
  return saveSecret(dir, await makeClient(config).ops.rotateWebhookSecret(id), 'rotated', id);
}
export async function handleListWebhooks(config: EmpxMcpConfig, _args: Record<string, unknown>) {
  return withoutSecrets(await makeClient(config).ops.listWebhooks());
}
export async function handleDisableWebhook(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseOpsWrite(config);
  return withoutSecrets(await makeClient(config).ops.disableWebhook(String(args.webhookId)));
}
export async function handleRetireWebhookSecret(config: EmpxMcpConfig, args: Record<string, unknown>) {
  refuseOpsWrite(config);
  return withoutSecrets(await makeClient(config).ops.retireWebhookSecret(String(args.webhookId)));
}
