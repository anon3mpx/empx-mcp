import type { EmpxMcpConfig } from '../../config/config.js';
import { EmpxToolError } from '../../runtime/errors.js';
import type { WireJourneyQuote } from './journeyQuote.js';
import { isAutonomous } from '../../autonomous/autonomous.js';

export type HumanAcceptance = { status: 'warning' | 'unpriced' | 'blocked'; policyVersion: string };

/**
 * The `humanAcceptance` a commit sends, or undefined. `restrictedCaller`: the quote came back to an API key
 * without the crosschain:wallet scope (its response carried `restricted`). The API refuses any humanAcceptance
 * from such a key; an offer needing consent commits for it only when the owner's opt-in covers it
 * (`assessment.executableByApiKey`), and the server applies that opt-in itself.
 */
export function humanAcceptanceFor(
  config: EmpxMcpConfig,
  journey: WireJourneyQuote,
  accepted: unknown,
  tool: string,
  o: { restrictedCaller?: boolean } = {},
): HumanAcceptance | undefined {
  const a = journey.assessment;
  if (!a || a.status === 'acceptable') {
    if (accepted !== undefined)
      throw new EmpxToolError(
        'ECONOMIC_ACCEPTANCE_NOT_NEEDED',
        `${tool}: this offer does not need economic acceptance.`,
      );
    return undefined;
  }
  if (a.status === 'blocked' && (isAutonomous(config) || o.restrictedCaller))
    throw new EmpxToolError(
      'ECONOMIC_BLOCKED',
      `${tool}: ${a.label}: ${a.reason}`,
      false,
      'This offer cannot be accepted without a person at a wallet. Choose another offer.',
    );
  if (isAutonomous(config))
    throw new EmpxToolError(
      'AUTONOMOUS_ECONOMIC_ACCEPTANCE',
      `${tool}: an agent cannot stand in for a human's economic consent.`,
    );
  if (o.restrictedCaller) {
    if (accepted !== undefined)
      throw new EmpxToolError(
        'ECONOMIC_ACCEPTANCE_NOT_ALLOWED',
        `${tool}: this API key has no crosschain:wallet scope, so the API refuses a person's economic consent from it.`,
        false,
        'Retry without acceptEconomicStatus. Only the owner opt-in decides whether this key may commit the offer.',
      );
    if (a.executableByApiKey) return undefined;
    throw new EmpxToolError(
      'ECONOMIC_OWNER_OPT_IN_REQUIRED',
      `${tool}: ${a.label}: ${a.reason}. This API key may commit it only under the owner's opt-in, which does not cover it.`,
      false,
      'Choose an acceptable offer, or ask the owner to extend the opt-in. A wallet-scoped key can take consent from the user.',
    );
  }
  if (accepted === undefined)
    throw new EmpxToolError(
      'ECONOMIC_ACCEPTANCE_REQUIRED',
      `${tool}: ${a.label}: ${a.reason}`,
      false,
      `Show the user this label and reason. Only if they agree, retry with acceptEconomicStatus equal to ${a.status}.`,
    );
  if (accepted !== a.status)
    throw new EmpxToolError(
      'ECONOMIC_ACCEPTANCE_MISMATCH',
      `${tool}: acceptance must match the stored status ${a.status}.`,
    );
  return { status: a.status, policyVersion: a.policyVersion };
}
