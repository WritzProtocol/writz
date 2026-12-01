import { type BitcoinSource, SourceUnavailable } from "../bitcoin/source.ts";
import { readCheckpoint } from "../stellar/spv.ts";
import type { CheckContext, Finding, PolledCheck } from "./types.ts";

/** W1 runs at startup (the runner's first poll) and then every hour. */
export const W1_EVERY_MS = 3_600_000;

/** Blocks per difficulty period. */
const RETARGET_INTERVAL = 2016;

interface BlockAt {
  hash: string;
  height: number;
  bits: number;
  time: number;
}

/**
 * The block a source has at `height` on its best chain, from its own
 * decoding, or `null` when the source affirms it has no block there.
 */
async function blockAt(source: BitcoinSource, height: number): Promise<BlockAt | null> {
  const hash = await source.blockHashAt(height);
  if (hash === null) return null;
  const header = await source.header(hash);
  // The source named this hash a moment ago: an unknown hash now is a race, not a vote.
  if (header === null) throw new SourceUnavailable(source.label, `block ${hash} at height ${height} vanished`);
  return { hash: header.hash, height: header.height, bits: header.bits, time: header.time };
}

/**
 * W1: the light client's trust root. The checkpoint's hash, height, `bits`
 * and time must equal the block at that height on the sources, and its
 * `period_start_time` the time of the first block of its difficulty period.
 * Any difference is critical: every header the contract accepts descends
 * from this block, and the next retarget is computed from that time.
 *
 * Only quorum values count, so one source alone can neither raise nor clear
 * the finding. Without a quorum the run is inconclusive.
 */
export function checkpointCheck(): PolledCheck {
  return {
    id: "W1",
    severity: "critical",
    everyMs: W1_EVERY_MS,
    async run(ctx: CheckContext): Promise<Finding[]> {
      const checkpoint = await readCheckpoint(ctx.stellar, ctx.contracts.bitcoinSpv);
      if (checkpoint === null) {
        return [{ key: "checkpoint", summary: "bitcoin-spv has no checkpoint: the light client has no trust root", values: { checkpoint: null }, sources: [] }];
      }
      const periodStartHeight = checkpoint.height - (checkpoint.height % RETARGET_INTERVAL);
      const [block, periodStart] = await Promise.all([
        ctx.bitcoin.quorum(`block at checkpoint height ${checkpoint.height}`, (s) => blockAt(s, checkpoint.height)),
        ctx.bitcoin.quorum(`block at period start height ${periodStartHeight}`, (s) => blockAt(s, periodStartHeight)),
      ]);

      const contract = { hash: checkpoint.hash, height: checkpoint.height, bits: checkpoint.bits, time: checkpoint.time, periodStartTime: checkpoint.periodStartTime };
      const mismatched: string[] = [];
      const bitcoin: Record<string, unknown> = {};
      const sources = new Set<string>();

      if (block.ok) {
        block.agreeing.forEach((l) => sources.add(l));
        const b = block.value;
        bitcoin.block = b;
        if (b === null) mismatched.push("block");
        else for (const field of ["hash", "height", "bits", "time"] as const) if (b[field] !== checkpoint[field]) mismatched.push(field);
      } else {
        ctx.inconclusive(`no quorum on the block at checkpoint height ${checkpoint.height}`);
      }
      if (periodStart.ok) {
        periodStart.agreeing.forEach((l) => sources.add(l));
        const p = periodStart.value;
        bitcoin.periodStart = p;
        if (p === null || p.time !== checkpoint.periodStartTime) mismatched.push("periodStartTime");
      } else {
        ctx.inconclusive(`no quorum on the block at period start height ${periodStartHeight}`);
      }

      ctx.log.info("W1 measured", { checkpoint: contract, bitcoin, mismatched, sources: [...sources] });
      if (mismatched.length === 0) return [];
      return [
        {
          key: "checkpoint",
          summary: `bitcoin-spv checkpoint at height ${checkpoint.height} differs from the block the sources hold (${mismatched.join(", ")})`,
          values: { mismatched, contract, bitcoin },
          sources: [...sources],
        },
      ];
    },
  };
}
