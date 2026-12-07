// src/validateArgs.ts
//
// The low-level MCP `Server` never checks `arguments` against a tool's
// inputSchema, and the handlers cast rather than parse (`args as unknown as
// ExecuteArgs`). Without this, `execute` called without `from` fails with
// "Cannot read properties of undefined (reading 'chainId')" -- nothing an
// agent can correct from. Validating here, once, turns every such case into a
// message that names the field.
//
// Options, each deliberate:
//   useDefaults: false -- schema `default`s are documentation, not values to
//     inject. Filling slippageBps=50 would make every cross-chain execute throw,
//     because that branch rejects slippageBps outright.
//   coerceTypes: false -- "1" for a chainId is an agent error worth reporting,
//     not something to paper over.
//   strict: false -- a third of the schemas come from empx-swap-sdk; an SDK
//     release adding an unknown keyword must not stop the server starting.
import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv';
import type { EmpxToolSchema } from './toMcpTool.js';
import { EmpxToolError } from '../runtime/errors.js';

export type ArgsValidator = (name: string, args: Record<string, unknown>) => void;

export function createArgsValidator(schemas: Record<string, EmpxToolSchema>): ArgsValidator {
  const ajv = new Ajv({ allErrors: true, strict: false, useDefaults: false, coerceTypes: false });
  // Compiled eagerly so a broken schema fails at startup, not on first call.
  const validators = new Map<string, ValidateFunction>();
  for (const [name, schema] of Object.entries(schemas)) {
    validators.set(name, ajv.compile(schema.inputSchema));
  }

  return (name, args) => {
    const validate = validators.get(name);
    if (!validate || validate(args)) return;
    throw new EmpxToolError(
      'INVALID_ARGUMENTS',
      `Invalid arguments for ${name}: ${formatErrors(validate.errors ?? [])}`,
    );
  };
}

/** One line per problem, pointing at the offending path. Enum and pattern
 *  failures include the allowed values, since that is what the agent needs to
 *  retry correctly. */
function formatErrors(errors: ErrorObject[]): string {
  const lines = errors.map((e) => {
    const at = e.instancePath || '(root)';
    if (e.keyword === 'required') {
      const prefix = e.instancePath ? `${e.instancePath}/` : '';
      return `${prefix}${(e.params as { missingProperty: string }).missingProperty} is required`;
    }
    if (e.keyword === 'enum') {
      return `${at} must be one of ${JSON.stringify((e.params as { allowedValues: unknown[] }).allowedValues)}`;
    }
    if (e.keyword === 'pattern') {
      return `${at} must match ${(e.params as { pattern: string }).pattern}`;
    }
    return `${at} ${e.message ?? 'is invalid'}`;
  });
  return [...new Set(lines)].join('; ');
}
