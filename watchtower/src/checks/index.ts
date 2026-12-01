import type { Config } from "../config.ts";
import type { HorizonReader } from "../stellar/horizon.ts";
import type { Check } from "./types.ts";
import { checkpointCheck } from "./w1-checkpoint.ts";
import { tipLagCheck } from "./w2-tip-lag.ts";
import { canonicalCheck } from "./w3-canonical.ts";
import { relayerHealthCheck, relayerHealthProbe } from "./w7-header-submitter.ts";

export interface CheckDeps {
  horizon: HorizonReader;
  fetch?: typeof fetch;
}

/**
 * The checks the service runs, in order. Each check (W1 to W11) is its own
 * module under `src/checks/` and is added here by its own change.
 */
export function buildChecks(config: Config, deps: CheckDeps): Check[] {
  const { healthUrl } = config.relayer;
  return [
    checkpointCheck(),
    tipLagCheck(config.chain.tipLag),
    canonicalCheck(config.chain),
    relayerHealthCheck(
      config.relayer,
      {
        horizon: deps.horizon,
        healthProbe: healthUrl === undefined ? undefined : relayerHealthProbe(healthUrl, config.requestTimeoutMs, deps.fetch),
        networkPassphrase: config.stellarNetworkPassphrase,
      },
      config.bitcoinSpvId,
    ),
  ];
}
