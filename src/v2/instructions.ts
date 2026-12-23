// src/v2/instructions.ts
//
// The server's instructions. Dynamically composed from enabled tools so
// disabled opt-in toolsets (ramp, ops) or narrowed profiles (core, readonly)
// do not waste context or teach the model about unavailable tools.

export function buildV2ServerInstructions(enabled?: ReadonlySet<string>): string {
  const has = (name: string) => (enabled ? enabled.has(name) : true);
  const any = (...names: string[]) => names.some(has);

  const sections: string[] = [
    'EmpX V2: same-chain and cross-chain transfers over CAIP-identified chains and assets (EVM, Solana and more, as the mesh allows).',
  ];

  const walletLines: string[] = [];
  if (any('commitTransfer', 'journeyCommit', 'commitBasketLeg')) {
    walletLines.push(
      'This server never signs in wallet mode. commitTransfer and any enabled journey or basket tools return an executionPlan: steps (approve, tx, typed_sign, deposit, native_tx) for the user’s own wallet, in dependency order. Do not send steps yourself or edit them: a plan is sealed by a hash, and a changed plan is refused.',
    );
  } else {
    walletLines.push('This server is read-only or planning-only in this configuration and never signs or broadcasts.');
  }
  if (has('submitSolanaTransaction')) {
    walletLines.push(
      'For an executable Solana step, the user’s wallet signs only; pass the base64 result to submitSolanaTransaction and the API broadcasts it (Solana RPC, or Jupiter for a Jupiter swap); reportStep is not used for it. Never alter the transaction before signing.',
    );
  }
  if (has('commitTransfer') || has('commitTransferWithGas')) {
    const econ =
      'Economic warnings and unpriced offers require the user to review the label and reason before acceptEconomicStatus.';
    const gas = has('commitTransferWithGas')
      ? ' Gas top-ups are independent and require their own consent through commitTransferWithGas; compositionStatus tracks both.'
      : '';
    walletLines.push(econ + gas);
  }
  if (any('rampPrepareAction', 'rampSubmitAction', 'rampDelegatedCall')) {
    walletLines.push(
      'Ramp tools are enabled: use rampPrepareAction then the user’s personal_sign signature with rampSubmitAction, or rampDelegatedCall under a live grant. Never sign ramp actions with the agent wallet. USD only; KYC stays at Bridge; contract/7702 wallets are unsupported. Off-ramp depositInstructions are funded by the user. A completed on-ramp’s exact suggestedQuote feeds rampLeg2Quote.',
    );
  }
  if (has('quoteLiquidation')) {
    const beginHint = has('beginBasket') ? ', then review before beginBasket' : '';
    walletLines.push(
      `For liquidation, scanBalances then quoteLiquidation: it creates a planning basket record, never begins or commits it. Show skipped balances and reasons${beginHint}; legs are independent, not atomic.`,
    );
  }
  if (has('transferStatus')) {
    walletLines.push(
      'transferStatus may return a claimTx for the user’s wallet when funds are parked, or recovery information to follow.',
    );
  }
  if (any('registerWebhook', 'rotateWebhookSecret')) {
    walletLines.push(
      'Ops tools are enabled: webhook registration and rotation save signing secrets only in EMPX_SECRETS_DIR (exclusive files, mode 0600), never tool output. Verify webhook HMAC over the raw body; the API has no event filtering.',
    );
  }
  sections.push(walletLines.join('\n'));

  const idHints: string[] = [
    'Identities: chains are CAIP-2 ("eip155:8453", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"), assets CAIP-19 ("eip155:8453/erc20:0x..."; native coin "slip44:60", SOL "slip44:501"). Amounts are raw integer strings (display fields show human-readable values).',
  ];
  if (any('findTokens', 'listChains')) idHints.push('Resolve tokens with findTokens and chains with listChains;');
  if (has('capabilities')) idHints.push('use capabilities for what this deployment and key may do,');
  if (has('meshCoverage')) idHints.push('and meshCoverage (or the empx://mesh resource) for which pairs have a route.');
  sections.push(idHints.join(' '));

  if (any('quoteTransfer', 'priceTransfer')) {
    const transferLines = ['Transfers:'];
    if (has('quoteTransfer')) {
      transferLines.push(
        '1. quoteTransfer returns offers. Each offer has a planId and journey terms: minimumOutput, slippage (with its origin: "caller" or "default") and fee options. Show the user the minimum (using display amounts when shown), not an estimate, and say whether slippage was theirs or a default.',
      );
    }
    if (has('commitTransfer')) {
      transferLines.push(
        '2. commitTransfer with the planId creates the intent and returns the executionPlan. Reuse the idempotencyKey when retrying the same commit.',
      );
    }
    if (any('reportStep', 'submitOrder', 'attachReference')) {
      const parts: string[] = [];
      if (has('reportStep')) parts.push('after each transaction step, reportStep with its txHash');
      if (has('submitOrder')) parts.push('after a typed_sign of purpose "empx-order", submitOrder with the signature');
      if (has('attachReference')) parts.push('attachReference records a provider reference when a step asks for one');
      transferLines.push(`3. The user signs. ${parts.join('; ')}.`);
    }
    if (has('transferStatus')) {
      transferLines.push('4. transferStatus until settled or failed. Branch on its fields, not on prose.');
    }
    const footer: string[] = [];
    if (has('quoteTransfer')) {
      footer.push(
        'A same-chain swap (EVM or Solana) uses quoteTransfer on one chain when recipient is the sender (the default).',
      );
    }
    if (has('priceTransfer')) {
      footer.push('priceTransfer shows terms without a wallet; nothing can be committed from it.');
    }
    if (footer.length) transferLines.push(footer.join(' '));
    sections.push(transferLines.join('\n'));
  }

  if (any('quoteTransfer', 'priceTransfer', 'journeyPlan', 'planBasket')) {
    sections.push(
      'Slippage: pass slippageBps only when the user gave a tolerance. When they did not, omit it and let the server apply its default; never invent a number. A QUOTE_MISMATCH means the quote no longer matches what the plan determines: quote again.',
    );
  }

  if (any('journeyPlan', 'journeyCommit', 'journeyStatus')) {
    const jLines = [
      'Two-order journeys (no direct route): journeyPlan says whether a route is direct, two_hop or none. A two_hop journey is two separate orders with two signatures; the second is built only after the first settles and needs a NEW signature.',
    ];
    if (has('journeyCommit')) {
      jLines.push(
        'journeyCommit starts it, journeyStatus reports nextAction (commit_hop1, sign_hop1, wait, advance, sign_hop2, restart_hop2, review, none), and journeyAdvance builds hop 2. If hop 2 cannot be built and funds are with the user, journeyRestartQuote then journeyAcceptNewTerms only after showing new terms. Only a wallet-facing key may start one.',
      );
    } else if (has('journeyStatus')) {
      jLines.push('journeyStatus reports nextAction and live progress.');
    }
    sections.push(jLines.join(' '));
  }

  if (any('planBasket', 'beginBasket', 'basketProgress')) {
    const bLines = [
      has('beginBasket')
        ? 'Baskets: planBasket, then beginBasket with the basketId and expectedVersion you showed, then commitBasketLeg and basketLegSteps for each leg, basketProgress to track.'
        : 'Baskets: basketProgress tracks each leg.',
      'A basket is NOT atomic: each leg is its own intent and can succeed or fail alone.',
    ];
    if (any('requoteBasketLeg', 'cancelBasket')) {
      bLines.push(
        'requoteBasketLeg re-prices one leg; cancelBasket stops planned legs and committed legs that have not started executing yet. These need an idempotencyKey: new for each new request, the same one only to retry it.',
      );
    }
    sections.push(bLines.join(' '));
  }

  sections.push(
    'Limits: any USD caps, allowlists or pause file configured on this server are operator-local limits on this process; not enforced by EMPX; a stolen agent key can spend regardless.',
  );
  sections.push(
    'The operator may disable some tools; only call tools that are listed.\n\nErrors that name a field are argument errors: fix the argument and retry. Errors carry a retryable flag and a recovery hint; follow them. ENDPOINT_NOT_AVAILABLE means this deployment has no such route: do not retry it.',
  );

  return sections.join('\n\n');
}

/** Full wallet-mode instructions (all toolsets). Kept exported for compatibility. */
export const V2_SERVER_INSTRUCTIONS = buildV2ServerInstructions();

export const V2_AUTONOMOUS_INSTRUCTIONS = `EmpX V2 in AUTONOMOUS mode: this server signs and broadcasts same-chain swaps from its own agent wallet, with no human approval per trade. It is swap-only on V2.

Trade with executeAndSend (pass dryRun: true to preflight guardrails, USD caps, and router verification without committing or broadcasting). It quotes the swap on the V2 API, checks every step of the plan locally (the router V2 pins for the chain, the calldata decoded) before committing, commits, signs and reports each transaction back to the V2 API. It works only on chains where V2 runs its aggregator; elsewhere it is refused (NO_AUTONOMOUS_ROUTE). Give every trade a new idempotencyKey and an explicit slippageBps (an integer; no default is applied for you). Output always goes to the agent wallet. Swaps start from an ERC-20: native input is refused (NATIVE_INPUT_UNSUPPORTED); native output works. Read the result status: completed (confirmed), dry_run (preflight only), or pending, failed or unknown, for which read nextStep and check the transaction hashes before trading again. If reported shows a step as false, call reportStep with that intentId, stepId and txHash.

Cross-chain sends and two-order journeys are REFUSED in this mode (AUTONOMOUS_CROSS_CHAIN_PENDING_D11, two_hop_second_signature_pending_d11): an agent has no approved authority to start them. Do not try another tool to get around that. quoteTransfer, journeyPlan, journeyStatus, meshCoverage and capabilities still work for information, and the user can run those flows in their own wallet.
Solana submission, gas composition commits, ramp action preparation/submission and webhook writes are also refused locally. scanBalances and quoteLiquidation are planning only; provide explicit slippage for liquidation. Only rampDelegatedCall may act under an existing live user grant; never create a grant or sign a ramp action.

The USD caps, allowlists, max slippage and pause file are this operator's own limits, enforced by this server on every send. They are operator-local limits on this process; not enforced by EMPX; a stolen agent key can spend regardless. GUARDRAIL_VIOLATION and SIGNER_PAUSED mean nothing was sent: do not work around them. agentWalletStatus shows the remaining daily budget.

Errors thrown by executeAndSend mean nothing was sent.`;
