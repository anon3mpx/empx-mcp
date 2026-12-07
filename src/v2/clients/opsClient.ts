import type { V2Http } from './http.js';
import { EmpxToolError, toToolError } from '../../runtime/errors.js';
export interface OpsRange {
  sinceSec?: number;
  untilSec?: number;
}
export interface V2OpsApi {
  analyticsOverview(range: OpsRange): Promise<unknown>;
  dashboardSummary(range: OpsRange): Promise<unknown>;
  corridors(): Promise<unknown>;
  registerWebhook(url: string): Promise<unknown>;
  listWebhooks(): Promise<unknown>;
  disableWebhook(id: string): Promise<unknown>;
  rotateWebhookSecret(id: string): Promise<unknown>;
  retireWebhookSecret(id: string): Promise<unknown>;
}
function query(range: OpsRange): string {
  const q = new URLSearchParams();
  if (range.sinceSec !== undefined) q.set('sinceSec', String(range.sinceSec));
  if (range.untilSec !== undefined) q.set('untilSec', String(range.untilSec));
  return q.size ? `?${q}` : '';
}
export function createOpsApi(http: V2Http): V2OpsApi {
  const webhook = async (method: 'GET' | 'POST' | 'DELETE', suffix = '', body?: unknown): Promise<unknown> => {
    try {
      return await http.request(method, '/v2/webhooks' + suffix, body === undefined ? {} : { body });
    } catch (error) {
      const e = toToolError(error);
      throw new EmpxToolError(
        /^[A-Z][A-Z0-9_]{0,63}$/.test(e.code) ? e.code : 'WEBHOOK_REQUEST_FAILED',
        'Webhook request failed; its response body is withheld to protect signing secrets.',
        false,
      );
    }
  };
  return {
    analyticsOverview: (range) => http.request('GET', '/v2/analytics/overview' + query(range)),
    dashboardSummary: (range) => http.request('GET', '/v2/dashboard/summary' + query(range)),
    corridors: () => http.request('GET', '/v2/capabilities/corridors'),
    registerWebhook: (url) => webhook('POST', '', { url }),
    listWebhooks: () => webhook('GET'),
    disableWebhook: (id) => webhook('DELETE', `/${encodeURIComponent(id)}`),
    rotateWebhookSecret: (id) => webhook('POST', `/${encodeURIComponent(id)}/rotate`, {}),
    retireWebhookSecret: (id) => webhook('POST', `/${encodeURIComponent(id)}/retire`, {}),
  };
}
