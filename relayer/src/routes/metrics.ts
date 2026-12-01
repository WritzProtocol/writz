import { Router, Request, Response } from "express";
import { config } from "../config.js";
import { defindexSdk, defindexNetwork } from "../defindex/client.js";
import { mapDefindexError } from "../defindex/errors.js";
import { computeTvlSummary } from "../vault-watcher/metrics.js";
import { computeRetentionCohorts } from "../vault-watcher/retention.js";
import { TtlCache } from "../proof-cache.js";
import { rateLimit } from "../rate-limit.js";

export const metricsRouter = Router();

/**
 * Per client IP, the same budget as the DeFindex read routes
 * (routes/defindex.ts): the public `/protocol` page reads this once per load.
 */
const tvlLimiter = rateLimit({ name: "metrics-tvl", limit: 60, windowMs: 60_000 });

/**
 * How long one DeFindex read of the vault's managed funds is shared across
 * requests. The read is authenticated with the API key the other DeFindex
 * routes use, so it is made at most once per window whatever the traffic;
 * concurrent requests wait for the same call, and a failed call is not kept.
 */
const ON_CHAIN_TVL_TTL_MS = 30_000;
const onChainTvl = new TtlCache<string>(1, () => Date.now());

function readOnChainTvl(vaultId: string): Promise<string> {
  return onChainTvl.getOrCompute(vaultId, async () => {
    const info = await defindexSdk.getVaultInfo(vaultId, defindexNetwork);
    return { value: info.totalManagedFunds[0]?.total_amount ?? "0", ttlMs: ON_CHAIN_TVL_TTL_MS };
  });
}

/**
 * GET /metrics/tvl
 * Success 200: { "tvlStroops": "200000000", "onChainTvlStroops": "200000000", "uniqueDepositors": 1 }
 *
 * `tvlStroops` is net deposits minus withdrawals, summed from
 * vault-watcher's (#114) indexed events - matches this issue's "aggregates
 * indexed events into current TVL" wording, and needs no network call.
 *
 * `onChainTvlStroops` is the vault's `totalManagedFunds[0].total_amount`
 * from `@defindex/sdk`, included so the two numbers can be reconciled
 * (this issue's acceptance criterion). They can legitimately diverge:
 * `onChainTvlStroops` includes yield the Blend strategy has accrued, which
 * the events-derived figure doesn't model - a small gap is expected, not a
 * bug. A gap too large for yield to plausibly explain (more than 20% of
 * the events-derived figure) is logged as a warning rather than failing
 * the request - a stale/missing indexer run shouldn't take metrics
 * offline, just get flagged for a human to look at.
 *
 * `onChainTvlStroops` can be up to ON_CHAIN_TVL_TTL_MS old; `tvlStroops` and
 * `uniqueDepositors` are read from the local index on every request.
 */
metricsRouter.get("/tvl", tvlLimiter, async (_req: Request, res: Response): Promise<void> => {
  if (!config.defindexVaultId) {
    res.status(500).json({ error: "DEFINDEX_VAULT_ID not configured" });
    return;
  }

  const { netDepositedStroops, uniqueDepositors } = computeTvlSummary();

  try {
    const onChainTvlStroops = await readOnChainTvl(config.defindexVaultId);

    const diff = BigInt(onChainTvlStroops) - netDepositedStroops;
    const diffAbs = diff < 0n ? -diff : diff;
    if (netDepositedStroops > 0n && diffAbs * 100n > netDepositedStroops * 20n) {
      console.warn(
        `[metrics] TVL divergence beyond plausible yield: events say ${netDepositedStroops}, on-chain says ${onChainTvlStroops}`,
      );
    }

    res.json({
      tvlStroops: netDepositedStroops.toString(),
      onChainTvlStroops,
      uniqueDepositors,
    });
  } catch (err) {
    const { status, error } = mapDefindexError(err);
    res.status(status).json({ error });
  }
});

/**
 * GET /metrics/retention
 * Success 200: { "cohorts": [{ "cohort": "2026-09-02", "depositors": 1, "eligible": 0, "retained": 0 }] }
 *
 * Groups depositors by the UTC day of their first-ever deposit (this
 * issue's "first-deposit ... day" wording). `eligible` is how many of a
 * cohort's depositors have actually reached the 30-day mark as of now -
 * a cohort younger than 30 days has depositors who are neither retained
 * nor churned, just too early to tell, so they're excluded from
 * `retained` rather than counted as churned. Of the eligible depositors,
 * `retained` counts those who still held a positive net balance (their own
 * deposits minus withdrawals) at their individual 30-day mark - i.e. hadn't
 * fully withdrawn.
 */
metricsRouter.get("/retention", (_req: Request, res: Response): void => {
  res.json({ cohorts: computeRetentionCohorts() });
});
