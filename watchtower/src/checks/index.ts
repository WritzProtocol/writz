import type { Config } from "../config.ts";
import type { Check } from "./types.ts";
import { checkpointCheck } from "./w1-checkpoint.ts";
import { tipLagCheck } from "./w2-tip-lag.ts";
import { canonicalCheck } from "./w3-canonical.ts";

/**
 * The checks the service runs, in order. Each check (W1 to W11) is its own
 * module under `src/checks/` and is added here by its own change.
 */
export function buildChecks(config: Config): Check[] {
  return [checkpointCheck(), tipLagCheck(config.chain.tipLag), canonicalCheck(config.chain)];
}
