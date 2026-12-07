import { mkdirSync, openSync, writeFileSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { EmpxToolError } from '../../runtime/errors.js';

export function writeSecretFile(dir: string, webhookId: string, label: 'secret' | 'rotated', secret: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(webhookId))
    throw new EmpxToolError('SECRET_FILE_FAILED', 'Unsafe webhook id; secret was not saved.');
  const path = join(dir, `empx-webhook-${webhookId}-${label}-${Math.floor(Date.now() / 1000)}.txt`);
  let fd: number | undefined;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    fd = openSync(path, 'wx', 0o600);
    writeFileSync(fd, secret, 'utf8');
  } catch {
    throw new EmpxToolError(
      'SECRET_FILE_FAILED',
      'The webhook secret was lost: it could not be saved to a private file.',
      false,
      'Call rotateWebhookSecret after fixing EMPX_SECRETS_DIR.',
    );
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return path;
}
