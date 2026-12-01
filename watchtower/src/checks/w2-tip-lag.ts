import type { QuorumResult } from "../bitcoin/quorum.ts";
import type { ChainCheckConfig } from "../config.ts";
import { BEST_TIP_KEY, readBestTip } from "../stellar/spv.ts";
import type { CheckContext, Finding, PolledCheck, Severity } from "./types.ts";

const MINUTE_MS = 60_000;

/**
 * The highest height a strict majority of the configured sources report
 * reaching, or `null` when that cannot be established. With an exact quorum
 * that is its value. Otherwise, and only when every configured source
 * answered, it is the majority-th highest answer: one source a block ahead
 * while a new block propagates still gives a height, and one source alone
 * can neither raise nor lower it. With a source missing and the others
 * disagreeing, a single faulty source could pick the height, so there is none.
 */
export function majorityTipHeight(result: QuorumResult<number>, configured: number): number | null {
  if (result.ok) return result.value;
  const heights = result.votes.flatMap((v) => (v.ok ? [v.value] : [])).sort((a, b) => b - a);
  if (heights.length < configured) return null;
  return heights[Math.floor(configured / 2)] ?? null;
}

/**
 * W2: how far the light client's tip is behind Bitcoin, in blocks and in time.
 *
 * - Lag is the sources' tip height minus the contract's.
 * - Stall is the time since the contract tip last changed while the sources'
 *   tip was ahead of it. The change is read from the chain: the ledger that
 *   last wrote bitcoin-spv's `BestTip` entry, which only a new tip writes. The
 *   moment the sources went ahead is this process's own observation; after a
 *   restart it is unknown and the stall counts from the tip change alone, so
 *   a restart can only make an alert earlier, never later.
 *
 * Tiers, from the configuration: critical at its lag or its stall; page at its
 * lag or its stall; warning at its lag and its stall together.
 */
export function tipLagCheck(config: ChainCheckConfig["tipLag"]): PolledCheck {
  // The contract tip last seen, and since when the sources have been ahead of
  // it: a time, "unknown" (ahead when this process first looked) or null.
  let seenTip: string | null = null;
  let aheadSince: number | "unknown" | null = null;

  return {
    id: "W2",
    severity: "page",
    async run(ctx: CheckContext): Promise<Finding[]> {
      const now = ctx.now.getTime();
      const tip = await readBestTip(ctx.stellar, ctx.contracts.bitcoinSpv);
      if (tip === null) {
        return [{ key: "tip-lag", severity: "critical", summary: "bitcoin-spv has no best tip", values: { contractTip: null }, sources: [] }];
      }
      const tipVotes = await ctx.bitcoin.quorum("tip height", (s) => s.tipHeight());
      const sourceTip = majorityTipHeight(tipVotes, ctx.bitcoin.sources.length);
      if (sourceTip === null) {
        // Before any change to the stall clock: an unknown height neither starts nor clears it.
        ctx.inconclusive("no quorum on the sources' tip height");
        return [];
      }
      const lastModified = await ctx.stellar.contractDataLastModified(ctx.contracts.bitcoinSpv, BEST_TIP_KEY);
      if (lastModified === null) throw new Error("bitcoin-spv BestTip entry not found although get_best_tip answered");
      const changed = await ctx.stellar.ledgerCloseTime(lastModified);

      const lag = sourceTip - tip.height;
      if (tip.hash !== seenTip) {
        aheadSince = lag > 0 ? (seenTip === null ? "unknown" : now) : null;
        seenTip = tip.hash;
      } else if (lag <= 0) {
        aheadSince = null;
      } else if (aheadSince === null) {
        aheadSince = now;
      }

      const stalledSince = lag > 0 ? Math.max(changed.closedAtMs, aheadSince === "unknown" || aheadSince === null ? changed.closedAtMs : aheadSince) : null;
      const stallMinutes = stalledSince === null ? 0 : (now - stalledSince) / MINUTE_MS;
      const severity: Severity | null =
        lag >= config.critical.blocks || stallMinutes >= config.critical.minutes
          ? "critical"
          : lag >= config.page.blocks || stallMinutes >= config.page.minutes
            ? "page"
            : lag >= config.warning.blocks && stallMinutes >= config.warning.minutes
              ? "warning"
              : null;

      const measured = {
        contractTipHeight: tip.height,
        contractTipHash: tip.hash,
        sourceTipHeight: sourceTip,
        lagBlocks: lag,
        tipChangedLedger: lastModified,
        tipChangedAt: new Date(changed.closedAtMs).toISOString(),
        // False when that ledger is past the RPC's retention: the tip changed before tipChangedAt.
        tipChangedRetained: changed.retained,
        stalledSince: stalledSince === null ? null : new Date(stalledSince).toISOString(),
      };
      ctx.log.info("W2 measured", { ...measured, stallMinutes: Math.floor(stallMinutes) });
      if (severity === null) return [];
      return [
        {
          key: "tip-lag",
          severity,
          summary: `bitcoin-spv tip ${tip.height} is ${lag} block(s) behind the sources' ${sourceTip}, unchanged for ${Math.floor(stallMinutes)} min while the sources moved`,
          values: measured,
          // The sources that vouch for the height used.
          sources: tipVotes.ok ? tipVotes.agreeing : tipVotes.votes.flatMap((v) => (v.ok && v.value >= sourceTip ? [v.label] : [])),
        },
      ];
    },
  };
}
