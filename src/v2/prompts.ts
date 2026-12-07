// src/v2/prompts.ts
//
// The server's prompts. Each walks the model through a V2 flow in order and keeps it from the usual slips:
// editing a plan, inventing a slippage number, or treating a basket as atomic.
import type { EmpxPrompt } from '../mcp/prompts.js';

const NEVER_SIGN =
  'You never sign or broadcast. Whenever a step produces a transaction or a message to sign, ' +
  'show it to me and wait until I confirm it is done. Never edit or rebuild a step.';

const SLIPPAGE =
  'Pass slippageBps only if I gave a tolerance (then say it is mine). If I did not, omit it, and tell me the quote used the default.';

export const V2_PROMPTS: Record<string, EmpxPrompt> = {
  v2_ramp: {
    name: 'v2_ramp',
    title: 'USD ramp (V2)',
    description: 'Onboard, preview, create and track a USD ramp with the user’s wallet; opt-in ramp tools required.',
    arguments: [{ name: 'wallet', description: 'EOA wallet address', required: true }],
    tools: [
      'rampCapabilities',
      'rampPrepareAction',
      'rampSubmitAction',
      'rampLeg2Quote',
      'commitTransfer',
      'transferStatus',
    ],
    render: (
      a,
    ) => `For wallet ${a.wallet}: read rampCapabilities. Onboard using rampPrepareAction and rampSubmitAction for registerWallet, kycLink and bankLink as needed. Identity stays at Bridge. Only USD is supported; contract/7702 wallets cannot sign.
Preview with a prepared preview action. Show terms and wait for consent before createTransfer; supply Idempotency-Key where required. Off-ramp depositInstructions are funded by the user's wallet, never this server.
Track with a prepared transferStatus action. For a completed on-ramp use its exact suggestedQuote with rampLeg2Quote, show the crypto terms, commitTransfer only on consent, and track with transferStatus. Report intentId through a prepared reportLeg2 action. Failed crypto leg two does not undo completed fiat delivery.`,
  },
  v2_transfer: {
    name: 'v2_transfer',
    title: 'Transfer or swap (V2)',
    description: 'Quote, commit, sign and track a same-chain or cross-chain transfer on the V2 API.',
    arguments: [
      { name: 'fromAsset', description: 'Source asset: CAIP-19 id, or symbol with fromChain', required: true },
      { name: 'amount', description: 'Amount in human units, e.g. 1.5', required: true },
      { name: 'toAsset', description: 'Destination asset: CAIP-19 id, or symbol with toChain', required: true },
      { name: 'wallet', description: 'Source wallet address', required: true },
      {
        name: 'recipient',
        description: 'Recipient on the destination chain (defaults to the wallet)',
        required: false,
      },
      { name: 'slippageBps', description: 'My slippage tolerance in basis points, if I have one', required: false },
    ],
    tools: [
      'findTokens',
      'quoteTransfer',
      'commitTransfer',
      'reportStep',
      'submitOrder',
      'submitSolanaTransaction',
      'transferStatus',
    ],
    render: (
      a,
    ) => `Move ${a.amount} ${a.fromAsset} to ${a.toAsset} from wallet ${a.wallet}${a.recipient ? ` to ${a.recipient}` : ''}.

1. Resolve both assets (findTokens), convert ${a.amount} to raw units with the source decimals. If the pair may have no route, check meshCoverage first.
2. quoteTransfer. ${a.slippageBps ? `My tolerance is ${a.slippageBps} bps: pass it as slippageBps.` : SLIPPAGE} Show me journey.minimumOutput, the slippage and its origin, the fees and the ETA for each offer, and wait for my choice.
3. commitTransfer with that offer's planId. Show me the executionPlan steps in order, and which wallet or allowance each needs. An approval raises the allowance by the amount needed; it is never unlimited.
4. After each transaction I broadcast, reportStep with its hash. After I sign a typed_sign step with purpose "empx-order", submitOrder with the signature.
For a Solana step, my wallet signs only; pass the base64 result to submitSolanaTransaction; reportStep is not used for it. Do not change the transaction.
5. transferStatus until settled or failed, and tell me the outcome in one line. If it failed, say what the status offers next.

${NEVER_SIGN}`,
  },

  v2_journey: {
    name: 'v2_journey',
    title: 'Two-order journey (V2)',
    description: 'Plan and run a route that needs two separate orders, with two separate signatures.',
    arguments: [
      { name: 'fromAsset', description: 'Source asset: CAIP-19 id', required: true },
      { name: 'amount', description: 'Amount in raw units', required: true },
      { name: 'toAsset', description: 'Destination asset: CAIP-19 id', required: true },
      { name: 'wallet', description: 'Source wallet address', required: true },
    ],
    tools: [
      'journeyPlan',
      'journeyCommit',
      'journeyStatus',
      'journeyAdvance',
      'journeyRestartQuote',
      'journeyAcceptNewTerms',
    ],
    render: (a) => `Plan a journey of ${a.amount} ${a.fromAsset} to ${a.toAsset} for wallet ${a.wallet}.

1. journeyPlan. If the kind is "direct", switch to commitTransfer with its planId. If "none", say why and stop.
2. If "two_hop": tell me plainly this is TWO orders and TWO signatures, and the second is built only after the first settles. Show journey.minimumOutput, the slippage and its origin, the via chain and both orders. ${SLIPPAGE} Wait for my go-ahead.
3. journeyCommit, then show me the first order's executionPlan.
4. Poll journeyStatus and branch on view.nextAction only: wait, advance (journeyAdvance), sign_hop2 (show me the second executionPlan; it needs a NEW signature), review (tell me, do nothing), none (done).
5. If nextAction is restart_hop2, the second order did not happen and the funds are with me. Run journeyRestartQuote, show me the new terms, and call journeyAcceptNewTerms only if I accept them.

${NEVER_SIGN}`,
  },

  v2_basket: {
    name: 'v2_basket',
    title: 'Basket of transfers (V2)',
    description: 'Plan and run several swaps as a basket. A basket is not atomic: each leg is its own intent.',
    arguments: [
      { name: 'wallet', description: 'Wallet address', required: true },
      {
        name: 'legs',
        description: 'What to swap, e.g. "100 USDC on Base to ETH on Arbitrum; 50 USDC on Base to SOL"',
        required: true,
      },
    ],
    tools: [
      'findTokens',
      'planBasket',
      'beginBasket',
      'commitBasketLeg',
      'basketLegSteps',
      'requoteBasketLeg',
      'cancelBasket',
      'basketProgress',
    ],
    render: (a) => `Run a basket for wallet ${a.wallet}: ${a.legs}.

1. Resolve every asset (findTokens), convert amounts to raw units.
2. planBasket with a new idempotencyKey. Show me each leg's terms (minimum output, slippage origin) and the basket version. Say that the legs are independent: one can fail while the others succeed, and nothing is rolled back. ${SLIPPAGE} Wait for my go-ahead.
3. beginBasket with the basketId, the version I saw as expectedVersion, and a NEW idempotencyKey.
4. For each leg: commitBasketLeg, then basketLegSteps for the wallet steps. Show me the steps, and report each hash back as it is broadcast (reportStep).
5. If a leg's terms went stale, requoteBasketLeg and show me the new terms before going on. If I change my mind, cancelBasket stops legs not yet committed; committed legs keep running.
6. basketProgress until every leg is settled or failed, then list each leg's outcome.

${NEVER_SIGN}`,
  },

  v2_track: {
    name: 'v2_track',
    title: 'Track a transfer (V2)',
    description: 'Report where a V2 transfer is and what, if anything, needs doing.',
    arguments: [{ name: 'intentId', description: 'Transfer (intent) id', required: true }],
    tools: ['transferStatus'],
    modes: ['wallet', 'autonomous'],
    render: (a) => `Check transfer ${a.intentId} with transferStatus.

If claimTx is present, show the parked-funds claim transaction for my wallet to send; never send it yourself. Quote recovery.guidance and stuckSinceSec for stuck funds, without promising a refund.
Tell me its state in one line, then what (if anything) is waiting on me: a step to broadcast (reportStep with its hash), an order to sign (submitOrder), or nothing. If it failed or expired, say what the status offers next. If this transfer belongs to a journey or a basket, say so and use journeyStatus or basketProgress for the whole picture.`,
  },

  v2_autonomous_swap: {
    name: 'v2_autonomous_swap',
    title: 'Autonomous same-chain swap (V2)',
    description:
      'Swap from the agent wallet on one chain. Cross-chain and two-order journeys are refused in this mode.',
    arguments: [
      { name: 'chainId', description: 'Chain id, e.g. 8453', required: true },
      { name: 'fromToken', description: 'Source token symbol or address', required: true },
      { name: 'amount', description: 'Amount in human units, e.g. 1.5', required: true },
      { name: 'toToken', description: 'Destination token symbol or address', required: true },
      { name: 'slippageBps', description: 'Slippage tolerance in basis points (required)', required: true },
    ],
    tools: ['agentWalletStatus', 'findTokens', 'quoteTransfer', 'executeAndSend'],
    modes: ['autonomous'],
    render: (
      a,
    ) => `From the agent wallet, swap ${a.amount} ${a.fromToken} to ${a.toToken} on chain ${a.chainId}, with slippageBps ${a.slippageBps}.

1. agentWalletStatus: stop and tell me if trading is paused or the remaining daily budget is too small. These are this operator's local limits; do not try to work around them.
2. Resolve both tokens (findTokens) and convert ${a.amount} to raw units with the source decimals.
3. executeAndSend with a fresh idempotencyKey and slippageBps ${a.slippageBps}. It quotes again itself: a quoteTransfer beforehand is only a preview. If it throws, nothing was sent: report the error code, retrying with the SAME key only if the error is retryable. NATIVE_INPUT_UNSUPPORTED means the source must be an ERC-20; NO_AUTONOMOUS_ROUTE means V2 has no aggregator route for this chain or pair.
4. Read the status. completed: report the output. pending, failed or unknown: report the hashes and nextStep and do not start a new trade for this request.

Cross-chain and two-order routes are refused in this mode; if the pair needs one, say so and stop.`,
  },
};
