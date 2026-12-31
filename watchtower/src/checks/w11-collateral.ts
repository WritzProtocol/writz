import type { Outspend } from "../bitcoin/source.ts";
import type { CollateralCheckConfig } from "../config.ts";
import { errorMessage } from "../log.ts";
import type { CollateralRecord, DepositBlock, StateStore } from "../state.ts";
import { type LendPosition, readPosition, readSelectedRung, usdc } from "../stellar/lend.ts";
import type { CheckContext, Finding, PolledCheck } from "./types.ts";
import { majorityTipHeight } from "./w2-tip-lag.ts";

interface SpentOutput {
  vout: number;
  /** `confirmed` or `mempool`, as the agreeing sources report it. */
  status: string;
  /** Spending transactions named by the agreeing sources that can name one. */
  spendingTxids: string[];
}

type Outcome = { kind: "unspent" } | { kind: "final"; status: string } | { kind: "spent"; finding: Finding } | { kind: "unknown"; reason: string };

/**
 * W11: the collateral of every open loan is still where it was deposited.
 *
 * While a loan is open its Bitcoin can leave the borrower's script only
 * through the cooperative path, which writz-lend records as a release or a
 * liquidation before the spend, or through the borrower's time-lock exit
 * once `timelock_height` has passed. For every
 * position W9 found clean (its block and the outputs paying the position are
 * recorded then), on the quorum of sources:
 *
 * - Unspent: nothing. `Closed` or `Liquidated`: never watched again.
 * - `Defaulted` (written off): watched like an open loan until its
 *   `timelock_height`, since a spend before it still needs the protocol key
 *   and is `critical`. Once the sources' tip reaches it unspent, or the
 *   collateral is spent at or after it (the borrower's time-lock exit,
 *   expected once the debt is written off), never watched again.
 * - `Liquidating`: the transaction its liquidation selected is the one spend
 *   expected, and raises nothing. Any other spend is `critical`, whatever its
 *   height: the keeper's USDC is in escrow for that transaction. A spend no
 *   agreeing source names is not judged. Watched until read `Liquidated`, or
 *   as an open loan once refunded back to `Active`.
 * - Spent, and still `Active` when read again after the spend was seen: the
 *   spend height (the spending block's, when a source agreeing on the spend
 *   names it, otherwise the sources' current tip, as for a spend still in the
 *   mempool) below `timelock_height` is `critical`, since only the
 *   cooperative path could spend it; at or after it, `page`: the time-lock
 *   exit was used while debt is outstanding. The finding names the position,
 *   the spending transaction and the debt.
 *
 * The sources vote on spent or unspent only, since Bitcoin Core cannot name
 * the spender, so a source that disagrees with the other two is outvoted and
 * raises nothing. Each source is given the deposit's block, which lets a
 * pruned Bitcoin Core answer from its UTXO set and the block header.
 *
 * Runs every `everyMs`, and checks at most `checkPerRun` positions per run,
 * least recently checked first, so every position is checked in turn. A
 * position whose read lacks a quorum keeps what it last found and makes the
 * run inconclusive. A finding stays open until the position is read unspent,
 * closed or liquidated, or its spend is the expected one, or until a
 * written-off position's collateral is read spent at or after its time lock.
 */
export function collateralCheck(config: CollateralCheckConfig, store: StateStore): PolledCheck {
  return {
    id: "W11",
    severity: "critical",
    everyMs: config.everyMs,
    async run(ctx: CheckContext): Promise<Finding[]> {
      const reasons = new Set<string>();
      let tip: Promise<number | null> | undefined;
      const tipHeight = () =>
        (tip ??= ctx.bitcoin.quorum("tip height", (s) => s.tipHeight()).then((q) => majorityTipHeight(q, ctx.bitcoin.sources.length)));

      const watched = store.watchedCollateral(config.checkPerRun);
      for (const w of watched) {
        let outcome: Outcome;
        try {
          outcome = await judge(ctx, w, tipHeight);
        } catch (err) {
          outcome = { kind: "unknown", reason: errorMessage(err) };
        }
        const record: CollateralRecord & { txid: string } = { txid: w.txid, finalStatus: null, failure: w.failure, lastCheckedMs: ctx.now.getTime() };
        if (outcome.kind === "unknown") {
          reasons.add(outcome.reason);
          ctx.log.warn("collateral not checked", { check: "W11", txid: w.txid, reason: outcome.reason });
        } else if (outcome.kind === "final") {
          record.finalStatus = outcome.status;
          record.failure = null;
        } else {
          record.failure = outcome.kind === "spent" ? JSON.stringify(outcome.finding) : null;
        }
        store.setCollateral(record);
      }
      if (reasons.size > 0) ctx.inconclusive(`collateral not checked: ${[...reasons].sort().join("; ")}`);
      ctx.log.info("W11 measured", { checked: watched.length, unknown: reasons.size });
      return store.collateralFailures().map((f) => JSON.parse(f) as Finding);
    },
  };
}

/** An open loan, one being liquidated, or a written-off one: all are watched until judged final. */
function watchable(p: LendPosition): boolean {
  return p.status === "Active" || p.status === "Liquidating" || p.status === "Defaulted";
}

async function judge(ctx: CheckContext, w: DepositBlock & { vout: number }, tipHeight: () => Promise<number | null>): Promise<Outcome> {
  const lend = ctx.contracts.writzLend;
  const position = await readPosition(ctx.stellar, lend, w.txid, w.vout);
  if (position === null) return { kind: "unknown", reason: "writz-lend has no position for a credited deposit" };
  if (!watchable(position)) return { kind: "final", status: position.status };

  const spent: SpentOutput[] = [];
  const heights: number[] = [];
  const sources = new Set<string>();
  for (const vout of w.vouts) {
    const answers = new Map<string, Outspend>();
    const q = await ctx.bitcoin.quorum(
      `spend of collateral ${w.txid}:${vout}`,
      async (s) => {
        const o = await s.outspend(w.txid, vout, { blockHash: w.blockHash });
        answers.set(s.label, o);
        return o;
      },
      (o) => (o.status === "unspent" ? "unspent" : "spent"),
    );
    if (!q.ok) return { kind: "unknown", reason: "no quorum on whether collateral is spent" };
    if (q.value.status === "unspent") continue;
    const agreeing = q.agreeing.map((l) => answers.get(l)!);
    q.agreeing.forEach((l) => sources.add(l));
    spent.push({
      vout,
      status: agreeing.some((o) => o.status === "spent-confirmed") ? "confirmed" : "mempool",
      spendingTxids: [...new Set(agreeing.flatMap((o) => (o.spendingTxid === null ? [] : [o.spendingTxid])))].sort(),
    });
    heights.push(...agreeing.flatMap((o) => (o.spendingHeight === null ? [] : [o.spendingHeight])));
  }
  if (spent.length === 0) {
    if (position.status !== "Defaulted") return { kind: "unspent" };
    // Written off: watched until the time lock, then the borrower may reclaim alone.
    const t = await tipHeight();
    if (t === null) return { kind: "unknown", reason: "no quorum on the sources' tip height" };
    return t >= position.timelockHeight ? { kind: "final", status: position.status } : { kind: "unspent" };
  }

  // Read again: a release or liquidation recorded while the spend was being
  // looked up changes what spend is expected.
  const now: LendPosition | null = await readPosition(ctx.stellar, lend, w.txid, w.vout);
  if (now === null) return { kind: "unknown", reason: "writz-lend has no position for a credited deposit" };
  if (!watchable(now)) return { kind: "final", status: now.status };

  const spenders = [...new Set(spent.flatMap((s) => s.spendingTxids))];
  if (now.status === "Liquidating") {
    const rung = await readSelectedRung(ctx.stellar, lend, w.txid, w.vout);
    if (rung === null) return { kind: "unknown", reason: "writz-lend has no escrow for a position being liquidated" };
    const others = spenders.filter((t) => t !== rung);
    if (others.length === 0) {
      if (spent.every((s) => s.spendingTxids.length > 0)) return { kind: "unspent" };
      return { kind: "unknown", reason: "no agreeing source names the spender of collateral being liquidated" };
    }
    return {
      kind: "spent",
      finding: {
        key: `collateral:${w.txid}`,
        severity: "critical",
        summary: `Collateral of position ${w.txid}, being liquidated, was spent by ${others.join(", ")} and not by ${rung}, the transaction its liquidation selected (debt ${usdc(now.usdcDebt)})`,
        values: { txid: w.txid, outputs: spent, timelockHeight: now.timelockHeight, selectedTxid: rung },
        sources: [...sources],
      },
    };
  }

  let spendHeight: number;
  let heightFrom: "spending-block" | "tip";
  if (heights.length > 0) {
    // Sources naming different blocks (a reorg in progress): the lowest, the more severe reading.
    spendHeight = Math.min(...heights);
    heightFrom = "spending-block";
  } else {
    const t = await tipHeight();
    if (t === null) return { kind: "unknown", reason: "no quorum on the sources' tip height" };
    spendHeight = t;
    heightFrom = "tip";
  }
  const beforeTimelock = spendHeight < now.timelockHeight;
  const writtenOff = now.status === "Defaulted";
  // A written-off debt is no longer owed: the time-lock exit is then expected.
  if (writtenOff && !beforeTimelock) return { kind: "final", status: now.status };
  const spenderText = spenders.length > 0 ? `by ${spenders.join(", ")}` : "by a transaction the agreeing sources do not name";
  return {
    kind: "spent",
    finding: {
      key: `collateral:${w.txid}`,
      severity: beforeTimelock ? "critical" : "page",
      summary:
        `Collateral of ${writtenOff ? "written-off" : "open"} position ${w.txid} was spent ${spenderText} at height ${spendHeight}${heightFrom === "tip" ? " (the sources' tip)" : ""}, ` +
        (beforeTimelock
          ? `before its time lock at ${now.timelockHeight}: only the cooperative path could spend it and writz-lend recorded no release or liquidation`
          : `at or after its time lock at ${now.timelockHeight}: the borrower used the time-lock exit`) +
        (writtenOff ? "" : ` (debt ${usdc(now.usdcDebt)})`),
      // The tip and the debt move every run, so they stay in the summary.
      values: { txid: w.txid, outputs: spent, timelockHeight: now.timelockHeight, spendHeight: heightFrom === "spending-block" ? spendHeight : null, heightFrom },
      sources: [...sources],
    },
  };
}
