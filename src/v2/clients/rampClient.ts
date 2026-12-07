import type { V2Http } from './http.js';
const path = (suffix: string) => `/v2/ramp/${suffix}`;
const resource = (suffix: string, id?: string) => path(`${suffix}/${encodeURIComponent(id ?? '')}`);
export const RAMP_OPERATIONS = {
  registerWallet: {
    action: 'REGISTER_WALLET',
    method: 'POST',
    path: () => path('wallets/register'),
    idempotent: true,
    delegable: false,
  },
  profile: {
    action: 'RAMP_PROFILE',
    method: 'POST',
    path: () => path('profile'),
    idempotent: false,
    delegable: true,
  },
  kycLink: {
    action: 'CREATE_KYC_HANDOFF',
    method: 'POST',
    path: () => path('kyc-link'),
    idempotent: true,
    delegable: false,
  },
  refreshKyc: {
    action: 'REFRESH_KYC',
    method: 'POST',
    path: () => path('kyc/refresh'),
    idempotent: false,
    delegable: false,
  },
  bankLink: {
    action: 'CREATE_BANK_LINK',
    method: 'POST',
    path: () => path('bank-link'),
    idempotent: true,
    delegable: false,
  },
  exchangeBankLink: {
    action: 'EXCHANGE_BANK_LINK',
    method: 'POST',
    path: () => path('bank-link/exchange'),
    idempotent: false,
    delegable: false,
  },
  syncExternalAccounts: {
    action: 'SYNC_EXTERNAL_ACCOUNTS',
    method: 'POST',
    path: () => path('external-accounts'),
    idempotent: false,
    delegable: true,
  },
  preview: {
    action: 'RAMP_PREVIEW',
    method: 'POST',
    path: () => path('preview'),
    idempotent: false,
    delegable: true,
  },
  createTransfer: {
    action: 'CREATE_RAMP_TRANSFER',
    method: 'POST',
    path: () => path('transfers'),
    idempotent: true,
    delegable: true,
  },
  transferStatus: {
    action: 'RAMP_TRANSFER_STATUS',
    method: 'POST',
    path: (id?: string) => resource('transfers', id) + '/status',
    idempotent: false,
    delegable: true,
  },
  cancelTransfer: {
    action: 'CANCEL_RAMP_TRANSFER',
    method: 'POST',
    path: (id?: string) => resource('transfers', id) + '/cancel',
    idempotent: false,
    delegable: false,
  },
  reportLeg2: {
    action: 'REPORT_RAMP_LEG2',
    method: 'POST',
    path: (id?: string) => resource('transfers', id) + '/leg2',
    idempotent: false,
    delegable: false,
  },
  listDelegations: {
    action: 'LIST_RAMP_DELEGATIONS',
    method: 'GET',
    path: () => path('delegations'),
    idempotent: false,
    delegable: false,
  },
  createDelegation: {
    action: 'CREATE_RAMP_DELEGATION',
    method: 'POST',
    path: () => path('delegations'),
    idempotent: false,
    delegable: false,
  },
  revokeDelegation: {
    action: 'REVOKE_RAMP_DELEGATION',
    method: 'POST',
    path: (id?: string) => resource('delegations', id) + '/revoke',
    idempotent: false,
    delegable: false,
  },
  listAgentGrants: {
    action: 'LIST_RAMP_DELEGATIONS',
    method: 'GET',
    path: () => path('agent-grants'),
    idempotent: false,
    delegable: false,
  },
  createAgentGrant: {
    action: 'CREATE_RAMP_GRANT',
    method: 'POST',
    path: () => path('agent-grants'),
    idempotent: false,
    delegable: false,
  },
  revokeAgentGrant: {
    action: 'REVOKE_RAMP_GRANT',
    method: 'POST',
    path: (id?: string) => resource('agent-grants', id) + '/revoke',
    idempotent: false,
    delegable: false,
  },
} as const;
export type RampOperation = keyof typeof RAMP_OPERATIONS;
export interface V2RampApi {
  capabilities(): Promise<unknown>;
  call(
    operation: RampOperation,
    body: Record<string, unknown>,
    resourceId?: string,
    idempotencyKey?: string,
  ): Promise<unknown>;
}
export function createRampApi(http: V2Http): V2RampApi {
  return {
    capabilities: () => http.request('GET', '/v2/ramp/capabilities'),
    call: (operation, body, resourceId, idempotencyKey) => {
      const op = RAMP_OPERATIONS[operation];
      return op.method === 'GET'
        ? http.request('GET', `${op.path()}?payload=${encodeURIComponent(JSON.stringify(body))}`)
        : http.request('POST', op.path(resourceId), {
            body,
            ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
          });
    },
  };
}
