import type { Alert, AlertSink } from "./alerts/types.ts";
import type { BitcoinNetwork } from "./bitcoin/network.ts";
import type { QuorumReads } from "./bitcoin/reads.ts";
import { type Check, type CheckContext, type CheckId, type Finding, type FindingSource, GUARDIAN_ID, SELF_ID, type Severity, validateChecks } from "./checks/types.ts";
import { alertFor, fingerprint } from "./findings.ts";
import { type Guardian, type GuardianHealth, triggersPause } from "./guardian/guardian.ts";
import { errorMessage, type Logger } from "./log.ts";
import type { StateStore } from "./state.ts";
import type { EventBatch, LendEventFeed } from "./stellar/lend-events.ts";
import type { StellarReader } from "./stellar/rpc.ts";

export type CheckResult = "ok" | "findings" | "inconclusive" | "error";

export interface CheckStatus {
  id: CheckId;
  lastRunAt: string | null;
  result: CheckResult | null;
  /** Why the last run was inconclusive or failed. */
  reason: string | null;
  openFindings: number;
  /** Consecutive inconclusive or failed runs. */
  consecutiveBad: number;
}

export interface TickStatus {
  at: string;
  /** False when the writz-lend events could not be read; checks still ran. */
  eventsRead: boolean;
  eventCount: number;
}

export interface RunnerOptions {
  network: BitcoinNetwork;
  contracts: { bitcoinSpv: string; writzLend: string };
  blindAfterRuns: number;
  realertAfterMs: number;
}

export interface RunnerDeps {
  checks: readonly Check[];
  bitcoin: QuorumReads;
  stellar: StellarReader;
  feed: LendEventFeed;
  store: StateStore;
  sink: AlertSink;
  log: Logger;
  /** Set in pause mode only: pauses writz-lend on critical findings of the trigger checks. */
  guardian?: Guardian;
  now?: () => number;
}

/**
 * One poll of the watchtower: read new writz-lend events, run every due
 * check, turn findings into deduplicated alerts, and move the event cursor.
 *
 * - A check that throws is isolated: the others still run.
 * - A check that cannot reach a quorum is inconclusive, never clean, and its
 *   open findings stay open.
 * - A check that is inconclusive or fails `blindAfterRuns` times in a row
 *   raises a `page` finding about the watchtower itself.
 * - Only checks that declare `readsLendEvents` are given the new writz-lend
 *   events, with the bitcoin-spv events read in the same pass, and those run
 *   on every poll: the constructor refuses one with an
 *   interval. Checks on an interval are given no events at all.
 * - The event cursor moves only when every check that ran completed, so a
 *   failing check sees the same events again on the next poll. Repeated
 *   findings are deduplicated, so the replay is silent. A check that
 *   declares `storesEvents` has kept the events itself, so its inconclusive
 *   run does not hold the cursor; its failed run does.
 * - In pause mode, a critical finding of a trigger check is recorded as an
 *   incident and writz-lend is paused through the guardian before the
 *   finding is alerted (see `Guardian`). The guardian's own findings are
 *   reconciled at the end of each poll.
 * - An alert is recorded as delivered only once the sink accepted it; an
 *   undelivered alert is retried on the next poll.
 * - A notice (a one-off event such as a reorg) is alerted once, never
 *   reminded and never resolved.
 */
export class Runner {
  private readonly now: () => number;
  private readonly checkStatus = new Map<CheckId, CheckStatus>();
  private readonly lastRunMs = new Map<CheckId, number>();
  private lastTick: TickStatus | null = null;
  private lastDelivery: { at: string | null; error: string | null } = { at: null, error: null };

  constructor(
    private readonly opts: RunnerOptions,
    private readonly deps: RunnerDeps,
  ) {
    validateChecks(deps.checks);
    this.now = deps.now ?? Date.now;
    for (const c of deps.checks) {
      this.checkStatus.set(c.id, { id: c.id, lastRunAt: null, result: null, reason: null, openFindings: 0, consecutiveBad: 0 });
    }
  }

  async tick(): Promise<void> {
    const { store, log } = this.deps;
    const started = this.now();
    const self: Finding[] = [];

    // Sources that were unreachable at startup are verified, and compared with the others, as soon as they answer.
    for (const p of await this.deps.bitcoin.verifyNetworks()) {
      const what = p.kind === "network" ? "is on another Bitcoin network" : "is a relayer source or another source under another name";
      self.push({ key: `${p.kind}:${p.label}`, severity: "critical", summary: `Source ${p.label} ${what} and never votes`, values: { reason: p.reason }, sources: [p.label] });
    }

    let batch: EventBatch | null = null;
    try {
      batch = await this.deps.feed.read(store.lendCursor());
      if (batch.gap) {
        store.addEventGap(batch.gap, started);
        log.error("writz-lend events no longer available from Stellar RPC", { ...batch.gap });
      }
    } catch (err) {
      log.error("could not read writz-lend events", { error: errorMessage(err) });
      self.push({ key: "lend-events", severity: "page", summary: "Cannot read writz-lend events from Stellar RPC", values: { error: errorMessage(err) }, sources: [] });
    }
    for (const gap of store.eventGaps()) {
      self.push({
        key: `lend-events-gap:${gap.fromLedger}-${gap.toLedger}`,
        severity: "page",
        summary: `writz-lend events of ledgers ${gap.fromLedger} to ${gap.toLedger} were never read: they are past the Stellar RPC retention window`,
        values: { ...gap },
        sources: [],
      });
    }

    let allCompleted = true;
    for (const check of this.deps.checks) {
      // Only a check that reads no events may skip a poll (see validateChecks).
      if (!check.readsLendEvents && check.everyMs !== undefined && started - (this.lastRunMs.get(check.id) ?? -Infinity) < check.everyMs) continue;
      const completed = await this.runCheck(check, batch, started);
      allCompleted &&= completed;
    }
    const { guardian } = this.deps;
    if (guardian !== undefined) {
      // Incidents left pending by an earlier poll (a failed pause, a restart) are retried here.
      await guardian.settle(started);
      const { findings, announce } = guardian.findings();
      await this.reconcile(GUARDIAN_ID, "critical", findings, true, started);
      guardian.announced(announce);
    }

    for (const st of this.checkStatus.values()) {
      if (st.consecutiveBad < this.opts.blindAfterRuns) continue;
      // The run count and the reason change on every poll, so they stay out of
      // `values`: the fingerprint changes only when the condition does.
      self.push({
        key: `blind:${st.id}`,
        severity: "page",
        summary: `Check ${st.id} has not completed for ${st.consecutiveBad} runs in a row (last run ${st.result}: ${st.reason})`,
        values: { check: st.id, lastResult: st.result },
        sources: [],
      });
    }

    // Every watchtower finding is evaluated on each poll, so the absent ones are resolved.
    await this.reconcile(SELF_ID, "page", self, true, started);

    if (batch !== null && allCompleted) store.setLendCursor(batch.next, started);
    this.lastTick = { at: new Date(started).toISOString(), eventsRead: batch !== null, eventCount: batch?.events.length ?? 0 };
  }

  /** Whether the events of this poll may be left behind: the check completed, or stored them itself. */
  private async runCheck(check: Check, batch: EventBatch | null, started: number): Promise<boolean> {
    const st = this.checkStatus.get(check.id)!;
    this.lastRunMs.set(check.id, started);
    st.lastRunAt = new Date(started).toISOString();

    const inconclusive: string[] = [];
    const ctx: CheckContext = {
      now: new Date(started),
      network: this.opts.network,
      bitcoin: this.deps.bitcoin,
      stellar: this.deps.stellar,
      contracts: this.opts.contracts,
      log: this.deps.log,
      inconclusive: (reason) => void inconclusive.push(reason),
    };
    let run: () => Promise<Finding[]>;
    if (check.readsLendEvents) {
      if (batch === null) {
        // Without the new events an event check would believe nothing happened.
        this.mark(st, "inconclusive", "writz-lend events could not be read");
        return false;
      }
      const lendEvents = batch.events.filter((e) => e.contractId === this.opts.contracts.writzLend);
      const spvEvents = batch.events.filter((e) => e.contractId === this.opts.contracts.bitcoinSpv);
      const lendEventsFromLedger = batch.fromLedger;
      const eventsToLedger = batch.next.ledger;
      run = () => check.run({ ...ctx, lendEvents, spvEvents, lendEventsFromLedger, eventsToLedger });
    } else {
      run = () => check.run(ctx);
    }
    let findings: Finding[];
    try {
      findings = await run();
    } catch (err) {
      this.deps.log.error("check failed", { check: check.id, error: errorMessage(err) });
      this.mark(st, "error", errorMessage(err));
      return false;
    }
    const complete = inconclusive.length === 0;
    await this.reconcile(check.id, check.severity, findings, complete, started);
    if (complete) this.mark(st, findings.length > 0 ? "findings" : "ok", null);
    else this.mark(st, "inconclusive", inconclusive.join("; "));
    st.openFindings = this.deps.store.openFindings(check.id).length;
    return complete || (check.readsLendEvents === true && check.storesEvents === true);
  }

  private mark(st: CheckStatus, result: CheckResult, reason: string | null): void {
    st.result = result;
    st.reason = reason;
    st.consecutiveBad = result === "ok" || result === "findings" ? 0 : st.consecutiveBad + 1;
  }

  /**
   * Store this run's findings and alert on what is new, changed or due a
   * reminder. When `complete`, open findings absent from this run are
   * resolved: a resolution notice is sent and the finding is closed once the
   * notice is delivered.
   *
   * A notice (`Finding.notice`) is sent once and never reminded. Absent from
   * a run, complete or not, it is closed silently once delivered, and sent
   * first if it never was: it reports an event, not a condition that clears.
   */
  private async reconcile(source: FindingSource, defaultSeverity: Severity, findings: Finding[], complete: boolean, now: number): Promise<void> {
    const { store } = this.deps;
    const stored = new Map(store.openFindings(source).map((f) => [f.key, f]));
    const seen = new Set<string>();

    // Pause before alerting: the transaction matters more than the message.
    const { guardian } = this.deps;
    if (guardian !== undefined) {
      const triggers = findings.filter((f) => triggersPause(source, f.severity ?? defaultSeverity));
      for (const f of triggers) guardian.record(source, f.key, stored.get(f.key)?.firstSeen ?? now, f.summary, now);
      if (triggers.length > 0) await guardian.settle(now);
    }

    for (const f of findings) {
      if (seen.has(f.key)) continue;
      seen.add(f.key);
      const severity = f.severity ?? defaultSeverity;
      const fp = fingerprint(severity, f.values);
      const prev = stored.get(f.key);
      let kind: Alert["kind"] | null = alertFor(prev, fp, now, this.opts.realertAfterMs);
      if (f.notice) kind = kind === "reminder" ? null : kind && "notice";
      const payload = JSON.stringify({ values: f.values, sources: f.sources, ...(f.notice ? { notice: true } : {}) }, bigintReplacer);
      const record = { source, key: f.key, severity, fingerprint: fp, summary: f.summary, payload, firstSeen: prev?.firstSeen ?? now, lastSeen: now, lastAlerted: prev?.lastAlerted ?? null };
      if (kind === null) {
        store.upsertFinding(record);
        continue;
      }
      const delivered = await this.deliver({ kind, source, key: f.key, severity, summary: f.summary, values: f.values, sources: f.sources, at: new Date(now).toISOString() });
      if (delivered) store.upsertFinding({ ...record, lastAlerted: now });
      // Keep what was last delivered, so the same alert is retried next poll.
      else store.upsertFinding(prev ? { ...prev, lastSeen: now } : record);
    }

    for (const [key, prev] of stored) {
      if (seen.has(key)) continue;
      const { values, sources, notice } = JSON.parse(prev.payload) as { values: Record<string, unknown>; sources: string[]; notice?: true };
      if (!notice && !complete) continue;
      const delivered =
        (notice === true && prev.lastAlerted !== null) ||
        (!notice && prev.lastAlerted === null) ||
        (await this.deliver({ kind: notice ? "notice" : "resolved", source, key, severity: prev.severity, summary: prev.summary, values, sources, at: new Date(now).toISOString() }));
      if (delivered) store.closeFinding(source, key);
    }
  }

  private async deliver(alert: Alert): Promise<boolean> {
    const { sink, log } = this.deps;
    log.warn("alert", { alert });
    try {
      await sink.send(alert);
      this.lastDelivery = { at: new Date(this.now()).toISOString(), error: null };
      return true;
    } catch (err) {
      log.error("alert delivery failed; retrying on the next poll", { sink: sink.name, source: alert.source, key: alert.key, error: errorMessage(err) });
      this.lastDelivery = { at: this.lastDelivery.at, error: errorMessage(err) };
      return false;
    }
  }

  health(): {
    lastTick: TickStatus | null;
    checks: CheckStatus[];
    /** Checks that have not completed for `blindAfterRuns` polls in a row. */
    blindChecks: CheckId[];
    /** `lastError` is set while the last delivery failed and none has succeeded since. */
    alerts: { sink: string; lastDeliveredAt: string | null; lastError: string | null };
    guardian: GuardianHealth | { mode: "read-only" };
  } {
    return {
      lastTick: this.lastTick,
      blindChecks: [...this.checkStatus.values()].filter((c) => c.consecutiveBad >= this.opts.blindAfterRuns).map((c) => c.id),
      checks: [...this.checkStatus.values()].map((c) => ({ ...c })),
      alerts: { sink: this.deps.sink.name, lastDeliveredAt: this.lastDelivery.at, lastError: this.lastDelivery.error },
      guardian: this.deps.guardian?.health() ?? { mode: "read-only" },
    };
  }
}

function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}
