import type { QuorumResult } from "../bitcoin/quorum.ts";
import type { ChainCheckConfig } from "../config.ts";
import { readBestTip, readCanonicalHash } from "../stellar/spv.ts";
import type { CheckContext, Finding, PolledCheck } from "./types.ts";

interface Mismatch {
  height: number;
  depth: number;
  contract: string;
  /** The sources' hash at that height, or `null` when they affirm they have no block there. */
  sources: string | null;
}

/**
 * W3: the recent chain the light client holds against the sources'.
 *
 * Compares `get_canonical_hash(h)` with the sources' block hash for the
 * contract tip and the heights below it (`canonicalHeights` in all). Depth
 * follows the contract's own convention for confirmations: the tip is depth
 * 1, so height `h` is at depth `tip - h + 1`.
 *
 * - A mismatch shallower than `canonicalCriticalDepth` is a `warning`: the
 *   relayer and the sources can briefly sit on either side of a one or two
 *   block race.
 * - At that depth or deeper it is `critical`: the light client follows a
 *   chain the sources do not.
 *
 * Only quorum values count, so a single disagreeing source can raise nothing.
 * A height without a quorum, a height the contract does not answer for while
 * a chain switch is pending, or a tip that moved during the run make the run
 * inconclusive.
 */
export function canonicalCheck(config: Pick<ChainCheckConfig, "canonicalHeights" | "canonicalCriticalDepth">): PolledCheck {
  return {
    id: "W3",
    severity: "critical",
    async run(ctx: CheckContext): Promise<Finding[]> {
      const spv = ctx.contracts.bitcoinSpv;
      const tip = await readBestTip(ctx.stellar, spv);
      if (tip === null) {
        ctx.inconclusive("bitcoin-spv has no best tip");
        return [];
      }
      const lowest = Math.max(0, tip.height - config.canonicalHeights + 1);
      const heights = Array.from({ length: tip.height - lowest + 1 }, (_, i) => tip.height - i);

      const contractHashes = await Promise.all(heights.map((h) => readCanonicalHash(ctx.stellar, spv, h)));
      const after = await readBestTip(ctx.stellar, spv);
      if (after?.hash !== tip.hash) {
        ctx.inconclusive("the bitcoin-spv tip moved during the comparison");
        return [];
      }
      // One height at a time: each read already asks every source at once, and public sources rate-limit.
      const sourceHashes: QuorumResult<string | null>[] = [];
      for (const h of heights) sourceHashes.push(await ctx.bitcoin.quorum(`block hash at ${h}`, (s) => s.blockHashAt(h)));

      const mismatches: Mismatch[] = [];
      const sources = new Set<string>();
      const unknown: number[] = [];
      heights.forEach((height, i) => {
        const contract = contractHashes[i]!;
        const quorum = sourceHashes[i]!;
        if (contract === null) {
          // Below the tip only while a chain switch is still rewriting the index.
          unknown.push(height);
          return;
        }
        if (!quorum.ok) {
          unknown.push(height);
          return;
        }
        quorum.agreeing.forEach((l) => sources.add(l));
        if (quorum.value !== contract) mismatches.push({ height, depth: tip.height - height + 1, contract, sources: quorum.value });
      });
      if (unknown.length > 0) ctx.inconclusive(`no quorum or no contract hash (chain switch pending) at heights ${unknown.join(", ")}`);

      ctx.log.info("W3 measured", { contractTipHeight: tip.height, contractTipHash: tip.hash, heights: heights.length, mismatches, unknown });
      if (mismatches.length === 0) return [];
      const deepest = Math.max(...mismatches.map((m) => m.depth));
      return [
        {
          key: "canonical",
          severity: deepest >= config.canonicalCriticalDepth ? "critical" : "warning",
          summary: `bitcoin-spv holds ${mismatches.length} block(s) the sources do not, the deepest at depth ${deepest} below tip ${tip.height}`,
          values: { contractTipHeight: tip.height, deepestDepth: deepest, mismatches },
          sources: [...sources],
        },
      ];
    },
  };
}
