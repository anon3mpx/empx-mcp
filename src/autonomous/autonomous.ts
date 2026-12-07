// src/v2/autonomous.ts
//
// What autonomous mode may NOT do on the V2 API. Autonomous mode (the server
// signs with its own agent wallet) stays swap-only on V2:
//   * any cross-chain send is refused with a typed error until D11, because no
//     approved authority exists yet for an agent to sign cross-chain orders;
//   * two-order journeys are refused regardless (their second signature is the
//     user's: empx-core `two_hop_second_signature_pending_d11`);
//   * slippage must be stated explicitly: autonomous mode never takes a default.
// These refusals are local and happen BEFORE any API call, so a misconfigured key
// cannot turn an agent into a wallet. Quotes and reads stay available.
import type { EmpxMcpConfig } from '../config/config.js';
import { EmpxToolError } from '../runtime/errors.js';
import { D11_REFUSAL_CODE } from '../v2/domain/journeyQuote.js';

export const isAutonomous = (config: EmpxMcpConfig): boolean => config.executionMode === 'autonomous';

export const AUTONOMOUS_CROSS_CHAIN_CODE = 'AUTONOMOUS_CROSS_CHAIN_PENDING_D11';

/** Refuses a cross-chain send (commit, begin, execute) in autonomous mode. */
export function refuseAutonomousCrossChain(config: EmpxMcpConfig, tool: string): void {
  if (!isAutonomous(config)) return;
  throw new EmpxToolError(
    AUTONOMOUS_CROSS_CHAIN_CODE,
    `${tool}: autonomous mode is swap-only on the V2 API. Cross-chain sends are refused until the D11 agent ` +
      'session authority exists, so this agent cannot start one.',
    false,
    'Use a same-chain swap with executeAndSend, or run this server in wallet mode so the user signs the steps.',
  );
}

/** Refuses any step of a two-order journey that needs the second signature, in autonomous mode. */
export function refuseAutonomousTwoOrder(config: EmpxMcpConfig, tool: string): void {
  if (!isAutonomous(config)) return;
  throw new EmpxToolError(
    D11_REFUSAL_CODE,
    `${tool}: a two-order journey needs a second signature that only the user's own wallet may give. ` +
      'An agent has no approved path for it (pending D11), so this is refused whatever the API key allows.',
    false,
    'journeyPlan and journeyStatus still work for information. The user starts and advances the journey in their wallet.',
  );
}

/** In autonomous mode an explicit slippageBps is required: nothing is defaulted or injected on the agent's behalf. */
export function requireExplicitSlippage(config: EmpxMcpConfig, slippageBps: unknown, tool: string): void {
  if (!isAutonomous(config) || typeof slippageBps === 'number') return;
  throw new EmpxToolError(
    'SLIPPAGE_REQUIRED',
    `${tool}: autonomous mode requires an explicit slippageBps (an integer from 0 to 1000). No default is applied.`,
    false,
    'Choose the tolerance yourself and pass slippageBps.',
  );
}

export function refuseAutonomousSolana(config: EmpxMcpConfig, tool: string): void {
  if (isAutonomous(config))
    throw new EmpxToolError(
      'AUTONOMOUS_NO_SOLANA_SIGNER',
      `${tool}: this server has no autonomous Solana signer.`,
      false,
      'Run in wallet mode; the user signs the transaction exactly as given.',
    );
}
