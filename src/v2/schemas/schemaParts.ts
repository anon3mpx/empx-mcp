// src/v2/schemaParts.ts
//
// Field schemas shared by the V2 tool schemas. `slippageBps` has NO default here,
// deliberately: the schema must not suggest a value, and a call that omits it
// sends none (validateArgs never injects one).
export const slippageBps = {
  type: 'integer',
  minimum: 0,
  maximum: 1000,
  description:
    'Slippage tolerance in basis points, 0 to 1000. Optional: when you leave it out, no value is sent and the ' +
    'server applies its own default, which the journey then reports as slippage.origin "default". An out-of-range ' +
    'value is rejected, never clamped. Always show the user journey.slippage and journey.minimumOutput.',
} as const;

export const tokenField = {
  type: 'string',
  description:
    'An EVM token address, the literal "NATIVE", or a CAIP-19 asset id (eip155:8453/erc20:0x...). ' +
    'A CAIP-19 id is required for non-EVM assets and for the gas coin of chains this server does not know.',
} as const;

export const amountField = {
  type: 'string',
  pattern: '^[0-9]+$',
  description: "Amount in the token's smallest unit, as a decimal integer string.",
} as const;

/** A person's economic consent to an offer's label, sent only by a wallet-scoped key. */
export const acceptEconomicStatus = {
  type: 'string',
  enum: ['warning', 'unpriced', 'blocked'],
  description:
    "Only after showing the user the offer's economic label and reason, and they agreed; it must equal the offer's " +
    'status. Never sent for an API key without crosschain:wallet: the owner opt-in decides for it.',
} as const;

export const idField = { type: 'string', minLength: 1, maxLength: 128 } as const;
export const idempotencyKey = {
  type: 'string',
  pattern: '^[A-Za-z0-9_.:-]{8,128}$',
} as const;

export const fromField = {
  type: 'object',
  properties: {
    chainId: { type: 'integer', description: 'EVM chain id. Not needed when token is a CAIP-19 id.' },
    token: tokenField,
    amount: amountField,
    decimals: {
      type: 'integer',
      minimum: 0,
      maximum: 36,
      description: 'Decimals of the source token (findTokens returns it).',
    },
  },
  required: ['token', 'amount', 'decimals'],
} as const;

export const toField = {
  type: 'object',
  properties: {
    chainId: { type: 'integer', description: 'EVM chain id. Not needed when token is a CAIP-19 id.' },
    token: tokenField,
  },
  required: ['token'],
} as const;

export const objective = {
  type: 'string',
  enum: ['best-output', 'fastest'],
  description:
    "How routes are ranked. Optional; the server default is best-output (most delivered). 'fastest' prefers the " +
    'earliest arrival, for example CCTP fast over standard at its higher fee.',
} as const;

export const settlementAssets = {
  type: 'object',
  minProperties: 1,
  maxProperties: 8,
  additionalProperties: {
    type: 'array',
    minItems: 1,
    maxItems: 16,
    items: { type: 'string' },
  },
  description:
    'Optional map of CAIP-2 destination chain id -> CAIP-19 asset ids on that chain accepted as substitute outputs if no route reaches the requested asset (1-8 chains, 1-16 assets per chain).',
} as const;

export const transferProps = {
  from: fromField,
  to: toField,
  sender: { type: 'string', description: 'The address that will sign and fund the transfer.' },
  recipient: {
    type: 'string',
    description: 'Where the output goes. Defaults to sender. Non-EVM recipients are plain strings.',
  },
  slippageBps,
  allowedRails: { type: 'array', items: { type: 'string' }, description: 'Narrow the routes to these rails.' },
  deniedRails: { type: 'array', items: { type: 'string' }, description: 'Exclude these rails.' },
  settlementAssets,
  objective,
} as const;
