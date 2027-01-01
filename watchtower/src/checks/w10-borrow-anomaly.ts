import type { AnomalyCheckConfig } from "../config.ts";
import { type Outpoint, outpointId } from "../outpoint.ts";
import type { ActivityRecord, StateStore } from "../state.ts";
import { readLendConfig, readTotalBorrowed, usdc } from "../stellar/lend.ts";
import { eventU32 } from "../stellar/lend-events.ts";
import { displayHash } from "../stellar/spv.ts";
import { type EventCheck, type EventCheckContext, type Finding, SEVERITIES, type Severity } from "./types.ts";
import { type DepositVerifier, RunReads } from "./w9-deposits.ts";

/**
 * W10: value leaving the pool faster than real demand explains, an early
 * signal while W9 is still catching up. From writz-lend `borrow` and
 * `deposit` events, every poll:
 *
 * - `borrow-volume`: USDC borrowed in the last hour against the median
 *   hourly amount of the previous 7 days.
 * - `cap-share`: USDC borrowed in the last hour as a share of
 *   `max_total_borrowed` (page, then critical).
 * - `new-positions`: positions opened in the last hour against the median
 *   hourly count of the previous 7 days.
 * - `depositor`: one depositor opening several positions within 24 hours.
 *
 * A median needs at least 24 complete hours of history; before that the two
 * median rules stay silent and the other two still run. Each finding lists
 * the positions involved with W9's result for each, verifying any still
 * pending at once. Thresholds are configuration.
 *
 * The rules run at the poll time and at the time of every event stored in
 * this poll, on the windows ending there: events read late (after a restart
 * or while catching up) are judged when they happened, so a burst that is
 * already more than an hour old still alerts. One key alerts once, at its
 * highest severity.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const BASELINE_HOURS = 7 * 24;
const MIN_BASELINE_HOURS = 24;
/** History kept: the baseline, the hour being measured, and margin. */
const KEEP_MS = 8 * DAY_MS;
const COVERAGE_MARKER = "W10.coverage-start";

export type AnomalyRule = "borrow-volume" | "cap-share" | "new-positions" | "depositor";

export interface Anomaly {
  rule: AnomalyRule;
  key: string;
  severity: Severity;
  summary: string;
  /** Positions involved, each once, sorted. */
  positions: Outpoint[];
  depositor?: string;
}

export interface AnomalyInput {
  /** Borrows and deposits of at least the last 8 days, any order. */
  activity: readonly ActivityRecord[];
  /** Depositor of a position, or `null` while unknown. */
  depositorOf: (position: Outpoint) => string | null;
  nowMs: number;
  /** From when the activity is complete. */
  coverageStartMs: number;
  /** In USDC stroops. */
  maxTotalBorrowed: bigint;
}

/** Median of the values (the lower middle of an even count, rounded down). */
export function median(values: readonly bigint[]): bigint {
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const n = sorted.length;
  if (n === 0) return 0n;
  return n % 2 === 1 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2n;
}

function inWindow(a: ActivityRecord, fromMs: number, toMs: number): boolean {
  return a.atMs > fromMs && a.atMs <= toMs;
}

/**
 * Per-hour totals of the 7 days before the last hour, over the hours the
 * history fully covers, or `null` with fewer than 24 of them.
 */
function hourlyBaseline(activity: readonly ActivityRecord[], input: AnomalyInput, measure: (a: ActivityRecord) => bigint): bigint[] | null {
  const totals: bigint[] = [];
  for (let k = 1; k <= BASELINE_HOURS; k++) {
    const to = input.nowMs - k * HOUR_MS;
    const from = to - HOUR_MS;
    if (from < input.coverageStartMs) break;
    totals.push(activity.filter((a) => inWindow(a, from, to)).reduce((sum, a) => sum + measure(a), 0n));
  }
  return totals.length >= MIN_BASELINE_HOURS ? totals : null;
}

/** The position of each activity, once each, sorted. */
function positionsOf(activity: readonly ActivityRecord[]): Outpoint[] {
  const byId = new Map(activity.map(({ txid, vout }) => [outpointId({ txid, vout }), { txid, vout }]));
  return [...byId].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, position]) => position);
}

/** The W10 rules at one instant. Pure: the same input gives the same anomalies. */
export function evaluateAnomalies(input: AnomalyInput, config: AnomalyCheckConfig): Anomaly[] {
  const { nowMs } = input;
  const borrows = input.activity.filter((a) => a.kind === "borrow");
  const deposits = input.activity.filter((a) => a.kind === "deposit");
  const lastHourBorrows = borrows.filter((a) => inWindow(a, nowMs - HOUR_MS, nowMs));
  const lastHourDeposits = deposits.filter((a) => inWindow(a, nowMs - HOUR_MS, nowMs));
  const borrowed = lastHourBorrows.reduce((sum, a) => sum + a.amount, 0n);
  const out: Anomaly[] = [];

  const volumeBaseline = hourlyBaseline(borrows, input, (a) => a.amount);
  if (volumeBaseline !== null && borrowed > 0n) {
    const med = median(volumeBaseline);
    const threshold = BigInt(config.volumeMultiple) * med > config.volumeFloor ? BigInt(config.volumeMultiple) * med : config.volumeFloor;
    if (borrowed >= threshold) {
      out.push({
        rule: "borrow-volume",
        key: "borrow-volume",
        severity: "page",
        summary: `${usdc(borrowed)} borrowed in the last hour, at or above ${usdc(threshold)} (median hourly ${usdc(med)} over ${volumeBaseline.length} hours)`,
        positions: positionsOf(lastHourBorrows),
      });
    }
  }

  if (input.maxTotalBorrowed > 0n && borrowed > 0n) {
    const severity: Severity | null =
      borrowed * 100n >= BigInt(config.capShareCriticalPercent) * input.maxTotalBorrowed
        ? "critical"
        : borrowed * 100n >= BigInt(config.capSharePagePercent) * input.maxTotalBorrowed
          ? "page"
          : null;
    if (severity !== null) {
      const basisPoints = (borrowed * 10_000n) / input.maxTotalBorrowed;
      out.push({
        rule: "cap-share",
        key: "cap-share",
        severity,
        summary: `${usdc(borrowed)} borrowed in the last hour, ${Number(basisPoints) / 100}% of max_total_borrowed ${usdc(input.maxTotalBorrowed)}`,
        positions: positionsOf(lastHourBorrows),
      });
    }
  }

  const positionsBaseline = hourlyBaseline(deposits, input, () => 1n);
  const opened = BigInt(lastHourDeposits.length);
  if (positionsBaseline !== null && opened > 0n) {
    const med = median(positionsBaseline);
    const floor = BigInt(config.positionsFloor);
    const threshold = BigInt(config.positionsMultiple) * med > floor ? BigInt(config.positionsMultiple) * med : floor;
    if (opened >= threshold) {
      out.push({
        rule: "new-positions",
        key: "new-positions",
        severity: "page",
        summary: `${opened} positions opened in the last hour, at or above ${threshold} (median hourly ${med} over ${positionsBaseline.length} hours)`,
        positions: positionsOf(lastHourDeposits),
      });
    }
  }

  const byDepositor = new Map<string, ActivityRecord[]>();
  for (const a of deposits.filter((a) => inWindow(a, nowMs - DAY_MS, nowMs))) {
    const depositor = input.depositorOf(a);
    if (depositor === null) continue;
    byDepositor.set(depositor, [...(byDepositor.get(depositor) ?? []), a]);
  }
  for (const [depositor, opened] of [...byDepositor].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (opened.length < config.depositorPositions) continue;
    out.push({
      rule: "depositor",
      key: `depositor:${depositor}`,
      severity: "page",
      summary: `${depositor} opened ${opened.length} positions within 24 hours, at or above ${config.depositorPositions}`,
      positions: positionsOf(opened),
      depositor,
    });
  }
  return out;
}

/** The borrows and deposits among the events. */
function activityOf(events: EventCheckContext["lendEvents"]): ActivityRecord[] {
  const out: ActivityRecord[] = [];
  for (const e of events) {
    if (!e.inSuccessfulContractCall) continue;
    const kind = e.topics[0];
    if (kind !== "borrow" && kind !== "deposit") continue;
    const atMs = Date.parse(e.ledgerClosedAt);
    if (Number.isNaN(atMs)) throw new TypeError(`event ${e.id} has no valid close time`);
    const txid = displayHash(e.topics[1], `txid of ${kind} event ${e.id}`);
    let amount = 0n;
    if (kind === "borrow") {
      const v = e.value as { usdc_amount?: unknown } | null;
      if (typeof v?.usdc_amount !== "bigint" || v.usdc_amount <= 0n) throw new TypeError(`borrow event ${e.id} has no positive usdc_amount`);
      amount = v.usdc_amount;
    }
    out.push({ eventId: e.id, kind, txid, vout: eventU32(e, "vout"), amount, atMs });
  }
  return out;
}

export function borrowAnomalyCheck(config: AnomalyCheckConfig, store: StateStore, verifier: DepositVerifier): EventCheck {
  return {
    id: "W10",
    severity: "page",
    readsLendEvents: true,
    storesEvents: true,
    async run(ctx: EventCheckContext): Promise<Finding[]> {
      const nowMs = ctx.now.getTime();
      const instants = new Set<number>([nowMs]);
      for (const a of activityOf(ctx.lendEvents)) {
        if (store.recordActivity(a) && a.atMs >= nowMs - KEEP_MS && a.atMs < nowMs) instants.add(a.atMs);
      }
      store.pruneActivity(nowMs - KEEP_MS);
      let coverageStartMs = store.marker(COVERAGE_MARKER);
      if (coverageStartMs === null) {
        // History starts at the first ledger this watchtower read events from.
        coverageStartMs = (await ctx.stellar.ledgerCloseTime(ctx.lendEventsFromLedger)).closedAtMs;
        store.setMarker(COVERAGE_MARKER, coverageStartMs);
      }

      const activity = store.activitySince(nowMs - KEEP_MS);
      const at = [...instants].sort((x, y) => x - y);
      const unknownDepositors = activity.filter(
        (a) => a.kind === "deposit" && inWindow(a, at[0]! - DAY_MS, nowMs) && (store.deposit(a)?.depositor ?? null) === null,
      ).length;
      if (unknownDepositors > 0) ctx.inconclusive(`the depositor of ${unknownDepositors} recent deposits is not known yet`);

      const { maxTotalBorrowed } = await readLendConfig(ctx.stellar, ctx.contracts.writzLend);
      const byKey = new Map<string, { anomaly: Anomaly; atMs: number }>();
      for (const t of at) {
        const found = evaluateAnomalies({ activity, depositorOf: (position) => store.deposit(position)?.depositor ?? null, nowMs: t, coverageStartMs, maxTotalBorrowed }, config);
        for (const anomaly of found) {
          const prev = byKey.get(anomaly.key);
          // The highest severity wins; on a tie the later instant, so a condition still open now reads as it will next poll.
          if (prev === undefined || SEVERITIES.indexOf(anomaly.severity) >= SEVERITIES.indexOf(prev.anomaly.severity)) byKey.set(anomaly.key, { anomaly, atMs: t });
        }
      }
      const anomalies = [...byKey.values()];
      if (anomalies.length === 0) return [];

      const reads = new RunReads(ctx);
      const totalBorrowed = await readTotalBorrowed(ctx.stellar, ctx.contracts.writzLend).then(usdc, () => "unknown");
      const findings: Finding[] = [];
      for (const { anomaly: a, atMs } of anomalies) {
        const positions: (Outpoint & { w9: string })[] = [];
        for (const p of a.positions) positions.push({ ...p, w9: await verifier.verdictFor(ctx, p, reads) });
        findings.push({
          key: a.key,
          severity: a.severity,
          summary: `${a.summary}${atMs === nowMs ? "" : ` (in the hour to ${new Date(atMs).toISOString()})`}; pool total borrowed ${totalBorrowed}; W9: ${positions.map((p) => `${outpointId(p)} ${p.w9}`).join(", ")}`,
          values: { rule: a.rule, ...(a.depositor === undefined ? {} : { depositor: a.depositor }), positions },
          sources: [],
        });
      }
      return findings;
    },
  };
}
