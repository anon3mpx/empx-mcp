// src/v2/empsealRouters.ts
//
// The EMPX aggregator router (the empseal rail's only target and spender) on each chain, as V2 pins it:
// empx-core/server/packages/chain-profile/src/network.json, `aggregator`, at cross-chain commit
// f883c2a56ddb70d0214dd792cb2ba3eac70bbc12 (read 2026-12-07). V2 takes these from on-chain probes.
// empx-swap-sdk's ROUTER_ADDRESS is NOT used for this: on Optimism, Base and Arbitrum it names a different
// router than V2 does, and an agent must sign only for the router V2's own verifier pins.
// To refresh, copy the table from a reviewed commit; never take an address from a plan.
const ROUTERS: ReadonlyMap<number, string> = new Map([
  [10, '0xf6D94cdeB216669f14E4d7495DbF4c6352f9fE4B'], // optimism
  [56, '0x7b9637C7c8Aa45B679eEdBb4b680642410322df1'], // bsc
  [137, '0x9a64E7a18f5A9edcE3A3728B2C12643FA0cee26B'], // polygon
  [143, '0x867c1fd9341DEC12e4B779C35D7b7C475316b334'], // monad
  [146, '0xd8016e376e15b20Fc321a37fD69DC42cfDf951Bb'], // sonic
  [999, '0xd3c8153351df63287cCD042ba75f6Be2583d939E'], // hyperevm
  [1329, '0xb0e99628d884b3f45a312BCFD7A2505Cd711b657'], // sei
  [8453, '0x5c4dAE2A570aD8b87aD85CEb6C6D56D274636dd3'], // base
  [42161, '0x6A061aAfd032e6D4662204fb459110D786498E3e'], // arbitrum
  [43114, '0xf4e53aAe1D9f27851B03842007D0a8a023317cD2'], // avalanche
  [80094, '0x365Ac3b1aB01e34339E3Ff1d94934bFEcB7933e0'], // berachain
]);

/** The pinned router for `chainId`, or undefined where V2 has none (no empseal swap there). */
export const empsealRouter = (chainId: number): string | undefined => ROUTERS.get(chainId);
export const EMPSEAL_CHAINS: readonly number[] = [...ROUTERS.keys()];
