import type { ChainCheckConfig } from "../config.ts";
import type { CheckContext, Finding, PolledCheck } from "./types.ts";
import { majorityTipHeight } from "./w2-tip-lag.ts";

/**
 * W4: one source on another chain than the others, for longer than a block
 * race lasts.
 *
 * The block `sourceToleranceBlocks` below the majority's tip is read on
 * every source. A source whose hash there differs from the quorum's, or that
 * has no block there at all (it is more than that many blocks behind), is
 * the outlier, and a `warning` names it, as `behind` or `other-chain`. A
 * disagreement within the last `sourceToleranceBlocks` blocks is the race
 * every new block starts, and raises nothing.
 *
 * The quorum never trusts an outlier, so W4 changes no other check's
 * verdict: it tells the team that a source has gone wrong while the other
 * sources still outvote it. A source that does not answer is not an outlier;
 * `/health` shows it, and a check without a quorum pages that it is blind.
 * Without a quorum on the tip or on that block the run is inconclusive.
 */
export function sourceDisagreementCheck(config: Pick<ChainCheckConfig, "sourceToleranceBlocks">): PolledCheck {
  return {
    id: "W4",
    severity: "warning",
    async run(ctx: CheckContext): Promise<Finding[]> {
      const tip = majorityTipHeight(await ctx.bitcoin.quorum("tip height", (s) => s.tipHeight()), ctx.bitcoin.sources.length);
      if (tip === null) {
        ctx.inconclusive("no quorum on the sources' tip height");
        return [];
      }
      const height = tip - config.sourceToleranceBlocks;
      if (height < 0) return [];
      const q = await ctx.bitcoin.quorum(`block hash at ${height}`, (s) => s.blockHashAt(height));
      if (!q.ok) {
        ctx.inconclusive(`no quorum on the block hash at ${height}`);
        return [];
      }
      ctx.log.info("W4 measured", { tipHeight: tip, height, majority: q.value, agreeing: q.agreeing, dissenting: q.dissenting.map((d) => d.label) });
      return q.dissenting.map((d) => ({
        key: `source:${d.label}`,
        summary:
          d.value === null
            ? `Source ${d.label} has no block at height ${height}: it is more than ${config.sourceToleranceBlocks} blocks behind the other sources`
            : `Source ${d.label} is on another chain than the other sources at height ${height}, ${config.sourceToleranceBlocks} blocks below their tip: ${d.value} where they have ${q.value}`,
        // The height and hashes move with every block, so they stay in the
        // summary: the alert changes only when the source's state does.
        values: { source: d.label, state: d.value === null ? "behind" : "other-chain" },
        sources: [d.label, ...q.agreeing],
      }));
    },
  };
}
