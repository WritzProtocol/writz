import type { LiquidationCheckConfig } from "../config.ts";
import { errorMessage } from "../log.ts";
import type { StateStore } from "../state.ts";
import { type Escrow, isRungCosigned, readEscrow, readLendConfig, readPosition, usdc } from "../stellar/lend.ts";
import { displayHash } from "../stellar/spv.ts";
import type { CheckContext, EventCheck, EventCheckContext, Finding } from "./types.ts";
import { majorityTipHeight } from "./w2-tip-lag.ts";

/** What an open liquidation is waiting for. */
type Step = "not-cosigned" | "not-broadcast" | "unconfirmed" | "not-settled";

interface Progress {
  step: Step;
  detail: string;
  /** Blocks since the transaction had enough confirmations to settle, or `null` before that. */
  settleableFor: number | null;
  sources: string[];
}

/**
 * W14: a liquidation that stopped halfway.
 *
 * From `liquidation_opened` until it settles, the keeper's USDC is in escrow
 * and the lenders are not paid. Settling needs, in order, the protocol's
 * co-signature of the selected transaction, that transaction on Bitcoin, its
 * confirmations and a proof of it. For every open escrow, on the quorum's tip:
 *
 * - `critical` with `timelockBlocks` or fewer left to `timelock_height`: past
 *   it the borrower can also spend the collateral.
 * - `page` when open for more than `windowBlocks`, or when the transaction
 *   could have been settled for `settleBlocks` or more.
 *
 * The finding names the step missing, read from Bitcoin first: a transaction
 * the sources see needs no co-signature any more. It clears when the escrow
 * settles or is refunded. It never pauses the pool: a pause stops neither a
 * liquidation nor the time lock.
 *
 * Liquidations come from their events, and from the positions W12 last read
 * as `Liquidating`, which covers the ones near their time lock when the
 * event was lost in a gap. At most `checkPerRun` are checked per run, the
 * oldest first; a run that leaves one out, or lacks a quorum on one, is
 * inconclusive.
 */
export function stuckLiquidationCheck(config: LiquidationCheckConfig, store: StateStore): EventCheck {
  return {
    id: "W14",
    severity: "page",
    readsLendEvents: true,
    storesEvents: true,
    async run(ctx: EventCheckContext): Promise<Finding[]> {
      for (const e of ctx.lendEvents) {
        if (!e.inSuccessfulContractCall || e.topics[0] !== "liquidation_opened") continue;
        store.recordLiquidation({
          txid: displayHash(e.topics[1], `txid of liquidation event ${e.id}`),
          vout: eventU32(e.value, "vout", e.id),
          openedTip: eventU32(e.value, "tip_height", e.id),
          ledger: e.ledger,
        });
      }
      const open = store.openLiquidations();
      if (open.length === 0) return [];
      const checked = open.slice(0, config.checkPerRun);
      if (open.length > checked.length) ctx.inconclusive(`${open.length - checked.length} liquidations left unchecked: more than WATCHTOWER_W14_CHECK_PER_RUN are open`);

      const q = await ctx.bitcoin.quorum("tip height", (s) => s.tipHeight());
      const tip = majorityTipHeight(q, ctx.bitcoin.sources.length);
      if (tip === null) {
        ctx.inconclusive("no quorum on the sources' tip height");
        return [];
      }
      const { minConfirmations } = await readLendConfig(ctx.stellar, ctx.contracts.writzLend);

      const findings: Finding[] = [];
      const reasons = new Set<string>();
      for (const { txid, vout, openedTip } of checked) {
        try {
          const finding = await judge(ctx, config, store, { txid, vout, openedTip, tip, minConfirmations });
          if (finding !== null) findings.push(finding);
        } catch (err) {
          reasons.add(errorMessage(err));
          ctx.log.warn("liquidation not checked", { check: "W14", txid, vout, reason: errorMessage(err) });
        }
      }
      if (reasons.size > 0) ctx.inconclusive(`liquidations not checked: ${[...reasons].sort().join("; ")}`);
      ctx.log.info("W14 measured", { tip, open: open.length, checked: checked.length, unknown: reasons.size });
      return findings;
    },
  };
}

function eventU32(value: unknown, field: "vout" | "tip_height", id: string): number {
  const n = typeof value === "object" && value !== null ? (value as Record<string, unknown>)[field] : undefined;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new TypeError(`liquidation event ${id} has no ${field}`);
  return n;
}

interface Subject {
  txid: string;
  vout: number;
  /** Tip height in the event that opened it, or `null` when only W12 saw it. */
  openedTip: number | null;
  tip: number;
  minConfirmations: number;
}

async function judge(ctx: CheckContext, config: LiquidationCheckConfig, store: StateStore, s: Subject): Promise<Finding | null> {
  const lend = ctx.contracts.writzLend;
  const { txid, vout, tip } = s;
  // The escrow decides, not the position: a refunded one leaves the position active again.
  const escrow = await readEscrow(ctx.stellar, lend, txid, vout);
  // An RPC behind the one that served the event answers with no escrow, or with an earlier one that was refunded.
  if (escrow === null || (s.openedTip !== null && escrow.openedTip < s.openedTip)) throw new Error("writz-lend does not show yet the escrow of a liquidation that was opened");
  if (escrow.status !== "Open") {
    store.closeLiquidation(txid, vout);
    return null;
  }
  const position = await readPosition(ctx.stellar, lend, txid, vout);
  if (position === null) throw new Error("writz-lend has no position for an open liquidation");

  const openFor = tip - escrow.openedTip;
  const left = position.timelockHeight - tip;
  const progress = await progressOf(ctx, s, escrow);
  const critical = left <= config.timelockBlocks;
  const late = openFor > config.windowBlocks || (progress.settleableFor !== null && progress.settleableFor >= config.settleBlocks);
  if (!critical && !late) return null;
  const timelock =
    left > 0 ? `${left} blocks before its time lock at ${position.timelockHeight}` : `past its time lock at ${position.timelockHeight}, so the borrower can also spend the collateral`;
  return {
    key: `liquidation:${txid}:${vout}`,
    severity: critical ? "critical" : "page",
    // The tip moves every block, so the counts stay in the summary.
    summary: `Liquidation of position ${txid}:${vout} has been open for ${openFor} blocks, ${timelock}: ${progress.detail} (debt ${usdc(escrow.debt)}, ${usdc(escrow.keeperPays)} in escrow)`,
    values: { txid, vout, step: progress.step, selectedTxid: escrow.rungTxid, openedTip: escrow.openedTip, timelockHeight: position.timelockHeight },
    sources: progress.sources,
  };
}

/** The step a liquidation is waiting for, read from Bitcoin first. */
async function progressOf(ctx: CheckContext, s: Subject, escrow: Escrow): Promise<Progress> {
  const rung = escrow.rungTxid;
  const q = await ctx.bitcoin.quorum(
    `liquidation transaction ${rung}`,
    async (source) => {
      const tx = await source.tx(rung);
      return tx === null ? null : { block: tx.confirmation };
    },
    (tx) => (tx === null ? "absent" : tx.block === null ? "unconfirmed" : `${tx.block.height}:${tx.block.blockHash}`),
  );
  if (!q.ok) throw new Error("no quorum on the transaction a liquidation selected");
  const sources = q.agreeing;
  if (q.value === null) {
    return (await isRungCosigned(ctx.stellar, ctx.contracts.writzLend, s.txid, s.vout))
      ? { step: "not-broadcast", detail: `${rung} is co-signed and not seen on Bitcoin`, settleableFor: null, sources }
      : { step: "not-cosigned", detail: `the protocol has not co-signed ${rung}, which must be refunded and not signed once Bitcoin reaches its deadline`, settleableFor: null, sources };
  }
  if (q.value.block === null) return { step: "unconfirmed", detail: `${rung} is on Bitcoin and unconfirmed`, settleableFor: null, sources };
  const { height } = q.value.block;
  // Confirmations as bitcoin-spv counts them: the block itself is the first.
  const confirmations = Math.max(1, s.tip - height + 1);
  if (confirmations < s.minConfirmations) {
    return { step: "unconfirmed", detail: `${rung} has ${confirmations} of ${s.minConfirmations} confirmations`, settleableFor: null, sources };
  }
  return {
    step: "not-settled",
    detail: `${rung} confirmed at height ${height} and no proof has settled it`,
    settleableFor: confirmations - s.minConfirmations,
    sources,
  };
}
