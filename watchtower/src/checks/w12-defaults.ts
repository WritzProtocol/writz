import type { DefaultCheckConfig } from "../config.ts";
import { errorMessage } from "../log.ts";
import { type Outpoint, outpointId } from "../outpoint.ts";
import type { StateStore } from "../state.ts";
import { type LendPosition, readPosition, usdc } from "../stellar/lend.ts";
import { readBestTip } from "../stellar/spv.ts";
import { type WriteOffChain, WriteOffSendError } from "../writeoff/chain.ts";
import type { CheckContext, Finding, PolledCheck } from "./types.ts";
import { majorityTipHeight } from "./w2-tip-lag.ts";

/**
 * Blocks below a position's timelock height at which writz-lend lets anyone
 * write it off: liquidation needs `H >= tip + 288`, and `write_off` is
 * accepted exactly where that stops holding, from `tip >= H - 287`.
 */
export const WRITE_OFF_BLOCKS_BEFORE_TIMELOCK = 287;

/** The light-client tip height from which a position with timelock height `h` may be written off. */
export function writeOffHeight(timelockHeight: number): number {
  return Math.max(0, timelockHeight - WRITE_OFF_BLOCKS_BEFORE_TIMELOCK);
}

/** Errors from RPC can be long; alerts carry the start. */
const MAX_ERROR = 300;

/** After a signed write-off fails, its position waits this long, doubling with each failure... */
export const BACKOFF_BASE_MS = 60_000;
/** ...up to once an hour. */
export const BACKOFF_MAX_MS = 3_600_000;
/** The window of the fee cap. */
export const FEE_WINDOW_MS = 86_400_000;
/** The run of failed sends, kept across restarts; a restart clears it. */
const BREAKER_MARKER = "W12.consecutive-failures";

export interface DefaultCheckDeps {
  /** Set only when the write-off key is configured: without it the job is off and nothing is sent. */
  writeOff?: WriteOffChain;
  /** An explorer link for a transaction hash, or `null` on a network without one. */
  txLink: (hash: string) => string | null;
}

interface Due extends Outpoint {
  position: LendPosition;
  writeOffAt: number;
}

/**
 * W12: unpaid loans before their write-off height, and the write-off of
 * those in default.
 *
 * writz-lend lets its keeper liquidate an unpaid loan from its maturity,
 * whatever its health. The time that matters here is the write-off height
 * W = H - 287 of a position with timelock height H: up to the block before
 * it the keeper can still liquidate, from it the debt can no longer be
 * collected and anyone may call `write_off`. Measured on the light client's
 * tip (`get_best_tip`), which is what the contract measures:
 *
 * - An `Active` position with debt, `unpaidBlocks` or fewer before W, is a
 *   `page`; `noLiquidationBlocks` or fewer before W, `critical`.
 * - At or past W it is in default. It is written off only when the Bitcoin
 *   sources' tip also reaches W, since the write-off cannot be undone: a
 *   light-client tip the sources do not confirm sends nothing and is
 *   `critical`, and a run without a quorum on the sources' tip sends nothing
 *   and is inconclusive. Without a write-off key the job is off and the
 *   default is `critical` until someone writes it off. With one, `write_off`
 *   is simulated and sent only when writz-lend accepts it, at most
 *   `writeOffsPerRun` per run; a confirmed one is a `page` notice with its
 *   transaction, a refusal or a failure is `critical` and retried on the next
 *   run. A position already recorded as written off is never sent again.
 * - Sending is bounded, since a hostile RPC can fake both a due position and
 *   a successful simulation and leave every send to fail on chain. After a
 *   signed send fails, its position waits 1 minute, doubling with each
 *   failure up to once an hour. After `maxConsecutiveFailures` failed sends
 *   in a row the job stops sending until the service restarts (`critical`).
 *   Every fee the key signs for is recorded, and once the next send could
 *   take the last 24 hours past `dailyFeeCapStroops` nothing is sent
 *   (`critical`). Both are kept in the state file; a restart clears the
 *   stop, never the fee window.
 *
 * Positions come from every deposit W9 recorded, whatever its verdict. Each
 * position's timelock height is kept once read, so only positions within
 * `unpaidBlocks` of their write-off height, and those never read, are read
 * again: at most `readsPerRun` per run, closest to their write-off height
 * first. A position being liquidated cannot be written off: it raises
 * nothing, and is read until it settles or is refunded, which makes it an
 * unpaid loan again, after every other one. A position read as closed,
 * liquidated or written off is never read again. A run that could not read
 * every position it needed is inconclusive.
 */
export function defaultCheck(config: DefaultCheckConfig, store: StateStore, deps: DefaultCheckDeps): PolledCheck {
  let started = false;
  return {
    id: "W12",
    severity: "critical",
    async run(ctx: CheckContext): Promise<Finding[]> {
      if (!started) {
        started = true;
        // A restart clears the breaker; the fee window is kept.
        const failures = store.marker(BREAKER_MARKER) ?? 0;
        if (failures >= config.maxConsecutiveFailures) ctx.log.warn("write-off breaker cleared by restart", { consecutiveFailures: failures });
        store.setMarker(BREAKER_MARKER, 0);
      }
      const tip = await readBestTip(ctx.stellar, ctx.contracts.bitcoinSpv);
      if (tip === null) {
        ctx.inconclusive("bitcoin-spv has no tip");
        return [];
      }
      const lightTip = tip.height;
      const loans = store.openLoans();
      const watched = loans
        .filter((l) => l.timelockHeight !== null && lightTip >= writeOffHeight(l.timelockHeight) - config.unpaidBlocks)
        .sort((a, b) => a.timelockHeight! - b.timelockHeight!);
      const toRead = [
        ...watched.filter((l) => !l.liquidating),
        ...loans.filter((l) => l.timelockHeight === null),
        ...watched.filter((l) => l.liquidating),
      ];
      const reads = toRead.slice(0, config.readsPerRun);
      if (toRead.length > reads.length) ctx.inconclusive(`${toRead.length - reads.length} positions left unread: more than WATCHTOWER_W12_READS_PER_RUN need reading`);

      const findings: Finding[] = [];
      const due: Due[] = [];
      const reasons = new Set<string>();
      for (const { txid, vout } of reads) {
        let position: LendPosition | null;
        try {
          position = await readPosition(ctx.stellar, ctx.contracts.writzLend, txid, vout);
        } catch (err) {
          reasons.add(errorMessage(err));
          continue;
        }
        // A deposit event without a position is W9's finding.
        if (position === null) continue;
        const active = position.status === "Active";
        const liquidating = position.status === "Liquidating";
        store.setLoan({ txid, vout, timelockHeight: position.timelockHeight, finalStatus: active || liquidating ? null : position.status, liquidating });
        if (!active || position.usdcDebt === 0n) continue;
        const writeOffAt = writeOffHeight(position.timelockHeight);
        const left = writeOffAt - lightTip;
        if (left <= 0) {
          due.push({ txid, vout, position, writeOffAt });
        } else if (left <= config.unpaidBlocks) {
          const id = outpointId({ txid, vout });
          const notLiquidated = left <= config.noLiquidationBlocks;
          findings.push({
            key: `default:${id}`,
            severity: notLiquidated ? "critical" : "page",
            summary:
              `Position ${id} is ${notLiquidated ? "not liquidated" : "unpaid"}, ${left} blocks before write-off: ` +
              `debt ${usdc(position.usdcDebt)}, write-off from light-client height ${writeOffAt} (timelock ${position.timelockHeight}), light client at ${lightTip}`,
            // The tip and the debt move every block, so they stay in the summary.
            values: { txid, vout, timelockHeight: position.timelockHeight, writeOffHeight: writeOffAt, state: notLiquidated ? "not-liquidated" : "unpaid" },
            sources: [],
          });
        }
      }
      if (reasons.size > 0) ctx.inconclusive(`positions not read: ${[...reasons].sort().join("; ")}`);
      if (due.length > 0) findings.push(...(await settle(ctx, config, store, deps, due, lightTip)));
      if (deps.writeOff !== undefined && (store.marker(BREAKER_MARKER) ?? 0) >= config.maxConsecutiveFailures) {
        findings.push({
          key: "write-off-stopped",
          severity: "critical",
          summary: `The write-off job stopped sending after ${config.maxConsecutiveFailures} failed sends in a row: nothing is sent until the watchtower restarts`,
          values: { maxConsecutiveFailures: config.maxConsecutiveFailures },
          sources: [],
        });
      }
      ctx.log.info("W12 measured", { lightTip, followed: loans.length, read: reads.length, due: due.length });
      return findings;
    },
  };
}

/** Write off, or report, the positions in default on the light client. */
async function settle(ctx: CheckContext, config: DefaultCheckConfig, store: StateStore, deps: DefaultCheckDeps, due: Due[], lightTip: number): Promise<Finding[]> {
  const now = ctx.now.getTime();
  const q = await ctx.bitcoin.quorum("tip height", (s) => s.tipHeight());
  const sourcesTip = majorityTipHeight(q, ctx.bitcoin.sources.length);
  if (sourcesTip === null) ctx.inconclusive(`no quorum on the sources' tip height: ${due.length} positions in default on the light client, no write-off sent`);
  const sources = q.ok ? q.agreeing : [];
  const findings: Finding[] = [];
  let attempts = 0;
  let capped = false;
  // Oldest default first: the closest to the borrower's own exit.
  for (const { txid, vout, position, writeOffAt } of [...due].sort((a, b) => a.writeOffAt - b.writeOffAt)) {
    const outpoint = { txid, vout };
    const id = outpointId(outpoint);
    const values = { ...outpoint, timelockHeight: position.timelockHeight, writeOffHeight: writeOffAt };
    const what = `Position ${id} is in default with debt ${usdc(position.usdcDebt)} (write-off from height ${writeOffAt}, timelock ${position.timelockHeight})`;
    const report = (state: string, detail: string): void =>
      void findings.push({ key: `default:${id}`, severity: "critical", summary: `${what}: ${detail}`, values: { ...values, state }, sources: state === "light-client-ahead" ? sources : [] });

    if (sourcesTip === null) {
      report("unconfirmed", `in default on the light client, unconfirmed by the Bitcoin sources (no quorum on their tip); no write-off is sent`);
      continue;
    }
    if (sourcesTip < writeOffAt) {
      report("light-client-ahead", `light client tip ahead of the Bitcoin sources for a write-off: bitcoin-spv is at ${lightTip}, the sources at ${sourcesTip}; no write-off is sent`);
      continue;
    }
    const recorded = store.writeOff(outpoint);
    if (recorded !== null) {
      report("already-written-off", `writz-lend still reports it active, but its write-off was confirmed in transaction ${recorded.transaction}; it is never sent again`);
      continue;
    }
    if (deps.writeOff === undefined) {
      report("job-off", "the write-off job is off (no write-off key is configured), and nobody has written it off");
      continue;
    }
    if ((store.marker(BREAKER_MARKER) ?? 0) >= config.maxConsecutiveFailures) {
      report("stopped", "the write-off job has stopped sending after failed sends in a row");
      continue;
    }
    const backoff = store.writeOffBackoff(outpoint);
    if (backoff !== null && now < backoff.nextAttemptMs) {
      report("failed", `write_off failed ${backoff.failures} times and is retried after ${new Date(backoff.nextAttemptMs).toISOString()}`);
      continue;
    }
    if (store.writeOffFeesSince(now - FEE_WINDOW_MS) + deps.writeOff.maxFeeStroops > config.dailyFeeCapStroops) {
      capped = true;
      report("fee-cap", "the write-off waits: one more could take the fees of the last 24 hours past WATCHTOWER_W12_DAILY_FEE_CAP_STROOPS");
      continue;
    }
    if (attempts >= config.writeOffsPerRun) {
      report("queued", `the write-off waits for the next run: at most ${config.writeOffsPerRun} are sent per run`);
      continue;
    }
    attempts += 1;
    try {
      const outcome = await deps.writeOff.writeOff(txid, vout);
      if (outcome.kind === "sent") {
        store.addWriteOffFee(now, outcome.feeStroops);
        store.recordWriteOff({ ...outpoint, transaction: outcome.transaction, sentAt: now });
        store.setWriteOffBackoff(outpoint, null);
        store.setMarker(BREAKER_MARKER, 0);
        const link = deps.txLink(outcome.transaction);
        ctx.log.warn("write_off confirmed", { ...outpoint, transaction: outcome.transaction });
        findings.push({
          key: `written-off:${id}`,
          severity: "page",
          notice: true,
          summary: `Position ${id} written off: write_off confirmed in transaction ${link ?? outcome.transaction}, debt ${usdc(position.usdcDebt)} taken off the books, absorbed by the reserve and then the lenders`,
          values: { ...values, transaction: outcome.transaction, link, account: deps.writeOff.account },
          sources,
        });
      } else if (outcome.error !== "PositionNotActive") {
        // PositionNotActive: written off, repaid or liquidated by someone else meanwhile; it is read again next run.
        report(`refused:${outcome.error}`, `writz-lend refused write_off (${outcome.error}); it is simulated again on the next run`);
      }
    } catch (err) {
      const error = errorMessage(err).slice(0, MAX_ERROR);
      const fee = err instanceof WriteOffSendError ? err.feeStroops : null;
      if (fee === null) {
        // Failed before the key signed anything: nothing was charged.
        ctx.log.error("write_off failed before signing; retrying on the next run", { ...outpoint, error });
        report("failed", `write_off failed and is retried on the next run: ${error}`);
        continue;
      }
      store.addWriteOffFee(now, fee);
      const failures = (backoff?.failures ?? 0) + 1;
      const nextAttemptMs = now + Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (failures - 1));
      store.setWriteOffBackoff(outpoint, { failures, nextAttemptMs });
      store.setMarker(BREAKER_MARKER, (store.marker(BREAKER_MARKER) ?? 0) + 1);
      ctx.log.error("write_off failed after signing; backing off", { ...outpoint, error, failures, nextAttemptMs });
      report("failed", `write_off failed ${failures} times and is retried after ${new Date(nextAttemptMs).toISOString()}: ${error}`);
    }
  }
  if (capped) {
    findings.push({
      key: "write-off-fee-cap",
      severity: "critical",
      summary: `The write-off job reached its fee cap: ${store.writeOffFeesSince(now - FEE_WINDOW_MS)} stroops signed for in the last 24 hours, cap ${config.dailyFeeCapStroops}; nothing is sent until the window allows one more`,
      values: { dailyFeeCapStroops: config.dailyFeeCapStroops },
      sources: [],
    });
  }
  return findings;
}
