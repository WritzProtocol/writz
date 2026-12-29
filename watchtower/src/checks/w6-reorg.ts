import type { ChainCheckConfig } from "../config.ts";
import { errorMessage } from "../log.ts";
import type { StateStore } from "../state.ts";
import { readPosition, usdc } from "../stellar/lend.ts";
import { readBestTip, readCanonicalHash } from "../stellar/spv.ts";
import type { CheckContext, Finding, PolledCheck, Severity } from "./types.ts";

interface AffectedPosition {
  txid: string;
  height: number;
  blockHash: string;
  /** From `get_position`, or `null` when it could not be read. */
  status: string | null;
  debt: string | null;
}

/**
 * W6: a reorg of the chain bitcoin-spv holds.
 *
 * Each poll reads `get_canonical_hash` for the contract tip and the heights
 * below it (`reorgHeights` in all), and every height the last conclusive
 * poll saw that the contract still reaches, and compares them with what that
 * poll saw. Every height whose hash changed, or that is no longer
 * held above a lower tip, was reorganised. The depth runs from the lowest
 * such height to the previous tip: 1 to `reorgPageDepth - 1` is `info` (a
 * normal block race), up to `reorgCriticalDepth - 1` is `page`, and from
 * there `critical`. A reorg that reaches the lowest height seen is at least
 * that deep.
 *
 * The finding is a notice: a reorg is an event, alerted once. It lists the
 * positions whose deposit block left the canonical chain, from the blocks
 * W9 recorded for clean deposits, with their status and debt, and sends
 * those deposits back to W9 to be verified again on the new chain.
 *
 * The first poll only records what it sees. A height the contract does not
 * answer for below its tip (a chain switch still pending) or a tip that
 * moved during the reads make the run inconclusive, and the record stays as
 * it was until a poll sees a settled chain.
 */
export function reorgCheck(config: Pick<ChainCheckConfig, "reorgHeights" | "reorgPageDepth" | "reorgCriticalDepth">, store: StateStore): PolledCheck {
  return {
    id: "W6",
    severity: "critical",
    async run(ctx: CheckContext): Promise<Finding[]> {
      const spv = ctx.contracts.bitcoinSpv;
      const tip = await readBestTip(ctx.stellar, spv);
      if (tip === null) {
        ctx.inconclusive("bitcoin-spv has no best tip");
        return [];
      }
      const lowest = Math.max(0, tip.height - config.reorgHeights + 1);
      const seen = store.canonicalSeen();
      // The window below the tip, and every height seen last time that the
      // contract still reaches, so a tip that jumped ahead is still compared.
      const heights = [...new Set([...Array.from({ length: tip.height - lowest + 1 }, (_, i) => lowest + i), ...[...seen.keys()].filter((h) => h <= tip.height)])].sort((a, b) => a - b);
      const hashes = await Promise.all(heights.map((h) => readCanonicalHash(ctx.stellar, spv, h)));
      const after = await readBestTip(ctx.stellar, spv);
      if (after?.hash !== tip.hash) {
        ctx.inconclusive("the bitcoin-spv tip moved during the reads");
        return [];
      }
      const missing = heights.filter((_, i) => hashes[i] === null);
      if (missing.length > 0) {
        ctx.inconclusive(`no contract hash below the tip (chain switch pending) at heights ${missing.join(", ")}`);
        return [];
      }
      const current = new Map(heights.map((h, i) => [h, hashes[i]!]));
      // The record moves on only once this run's findings are built: a run
      // that fails before then compares with the same record again.
      const done = (findings: Finding[]) => {
        store.replaceCanonicalSeen(new Map([...current].filter(([h]) => h >= lowest)));
        return findings;
      };
      if (seen.size === 0) return done([]);

      // Heights seen before whose block is gone: replaced, or above a lower tip.
      const changed = [...seen].filter(([h, hash]) => current.get(h) !== hash).sort(([a], [b]) => a - b);
      if (changed.length === 0) return done([]);
      const previousTip = Math.max(...seen.keys());
      const lowestChanged = changed[0]![0];
      const depth = previousTip - lowestChanged + 1;
      // Nothing below the lowest height seen was compared: the reorg may go deeper.
      const atLeast = lowestChanged === Math.min(...seen.keys());
      const severity: Severity = depth >= config.reorgCriticalDepth ? "critical" : depth >= config.reorgPageDepth ? "page" : "info";

      const replaced = changed.map(([, hash]) => hash);
      const deposits = store.depositsInBlocks(replaced);
      const positions: AffectedPosition[] = [];
      for (const d of deposits) {
        try {
          const p = await readPosition(ctx.stellar, ctx.contracts.writzLend, d.txid, d.vout);
          positions.push({ txid: d.txid, height: d.height, blockHash: d.blockHash, status: p?.status ?? "missing", debt: p === null ? null : usdc(p.usdcDebt) });
        } catch (err) {
          ctx.log.warn("W6: could not read an affected position", { txid: d.txid, error: errorMessage(err) });
          positions.push({ txid: d.txid, height: d.height, blockHash: d.blockHash, status: null, debt: null });
        }
      }
      store.markDepositsPending(deposits.map((d) => d.txid));

      const depthText = `${atLeast ? "at least " : ""}${depth}`;
      const positionText = positions.length === 0 ? "no credited deposit was in the replaced blocks" : `the deposit block of ${positions.length} position(s) left the canonical chain: ${positions.map((p) => p.txid).join(", ")}`;
      ctx.log.info("W6 measured", { contractTipHeight: tip.height, previousTip, lowestChanged, depth, positions: positions.length });
      return done([
        {
          key: `reorg:${lowestChanged}:${current.get(lowestChanged) ?? "none"}`,
          severity,
          notice: true,
          summary: `bitcoin-spv reorganised ${depthText} block(s) from height ${lowestChanged} (previous tip ${previousTip}, new tip ${tip.height}); ${positionText}`,
          values: {
            depth,
            atLeast,
            lowestHeight: lowestChanged,
            previousTip,
            newTip: tip.height,
            replaced: changed.map(([height, hash]) => ({ height, hash, now: current.get(height) ?? null })),
            positions,
          },
          sources: [],
        },
      ]);
    },
  };
}
