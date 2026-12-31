import type { Config } from "../config.ts";
import type { StateStore } from "../state.ts";
import type { HorizonReader } from "../stellar/horizon.ts";
import type { WriteOffChain } from "../writeoff/chain.ts";
import type { Check } from "./types.ts";
import { checkpointCheck } from "./w1-checkpoint.ts";
import { tipLagCheck } from "./w2-tip-lag.ts";
import { canonicalCheck } from "./w3-canonical.ts";
import { sourceDisagreementCheck } from "./w4-source-disagreement.ts";
import { workCheck } from "./w5-work.ts";
import { reorgCheck } from "./w6-reorg.ts";
import { relayerHealthCheck, relayerHealthProbe } from "./w7-header-submitter.ts";
import { configChangeCheck } from "./w8-config-changes.ts";
import { DepositVerifier, depositCheck } from "./w9-deposits.ts";
import { borrowAnomalyCheck } from "./w10-borrow-anomaly.ts";
import { collateralCheck } from "./w11-collateral.ts";
import { defaultCheck } from "./w12-defaults.ts";
import { lightClientCheck } from "./w13-light-clients.ts";
import { stuckLiquidationCheck } from "./w14-stuck-liquidations.ts";

export interface CheckDeps {
  horizon: HorizonReader;
  /** Durable state, for the checks that keep their own records (W5, W6, W8 to W12, W14). */
  store: StateStore;
  /** The write-off job's sender, set only when its key is configured (W12). */
  writeOff?: WriteOffChain;
  /** An explorer link for a transaction hash, or `null` on a network without one. */
  txLink?: (hash: string) => string | null;
  fetch?: typeof fetch;
}

/**
 * The checks the service runs, in order. Each check (W1 to W14) is its own
 * module under `src/checks/` and is added here by its own change.
 */
export function buildChecks(config: Config, deps: CheckDeps): Check[] {
  const { healthUrl } = config.relayer;
  // W10 runs after W9 and reads its verdicts, so both share one verifier.
  const deposits = new DepositVerifier(deps.store);
  return [
    checkpointCheck(),
    tipLagCheck(config.chain.tipLag),
    canonicalCheck(config.chain),
    sourceDisagreementCheck(config.chain),
    workCheck(config.chain, deps.store),
    reorgCheck(config.chain, deps.store),
    relayerHealthCheck(
      config.relayer,
      {
        horizon: deps.horizon,
        healthProbe: healthUrl === undefined ? undefined : relayerHealthProbe(healthUrl, config.requestTimeoutMs, deps.fetch),
        networkPassphrase: config.stellarNetworkPassphrase,
      },
      config.bitcoinSpvId,
    ),
    configChangeCheck(config.configChanges, deps.store),
    depositCheck(deposits, deps.store, config.deposits),
    borrowAnomalyCheck(config.anomaly, deps.store, deposits),
    collateralCheck(config.collateral, deps.store),
    defaultCheck(config.defaults, deps.store, { writeOff: deps.writeOff, txLink: deps.txLink ?? (() => null) }),
    lightClientCheck(config.lightClients),
    // After W12, whose reads name the positions being liquidated.
    stuckLiquidationCheck(config.liquidations, deps.store),
  ];
}
