import type { BitcoinNetwork } from "../bitcoin/network.ts";
import type { QuorumResult } from "../bitcoin/quorum.ts";
import type { BitcoinSource } from "../bitcoin/source.ts";
import type { Logger } from "../log.ts";
import type { LendEvent } from "../stellar/lend-events.ts";
import type { StellarReader } from "../stellar/rpc.ts";

export type Severity = "info" | "warning" | "page" | "critical";

export const SEVERITIES: readonly Severity[] = ["info", "warning", "page", "critical"];

/** The checks of the watchtower epic, each its own module. */
export type CheckId = "W1" | "W2" | "W3" | "W4" | "W5" | "W6" | "W7" | "W8" | "W9" | "W10" | "W11" | "W12" | "W13" | "W14";

/** Findings about the watchtower itself (blind checks, event gaps) use this id. */
export const SELF_ID = "watchtower";

/** Findings about the guardian pause (a pause sent, a pause failing) use this id. */
export const GUARDIAN_ID = "guardian";

export type FindingSource = CheckId | typeof SELF_ID | typeof GUARDIAN_ID;

export interface Finding {
  /**
   * What the finding is about, unique within its check (an outpoint, a height, a
   * source label). An open finding with the same check and key is the same
   * condition, so it is alerted once and again only on change or after the
   * re-alert interval.
   */
  key: string;
  /** Defaults to the check's severity. */
  severity?: Severity;
  summary: string;
  /** The values compared, as read. Part of the alert and of the change detection. */
  values: Record<string, unknown>;
  /** Labels of the sources the values came from. */
  sources: string[];
  /**
   * A one-off event (a reorg, a configuration change) rather than a
   * condition that holds until it clears. It is alerted once, retried until
   * delivered, never reminded and never resolved: once delivered, it is
   * closed silently when a run no longer reports it.
   */
  notice?: true;
}

export interface BitcoinReads {
  readonly sources: readonly BitcoinSource[];
  /**
   * Read every source and keep the majority value. `keyOf` projects what must
   * agree. A result with `ok: false` is unknown: neither a pass nor a failure.
   */
  quorum<T>(what: string, read: (source: BitcoinSource) => Promise<T>, keyOf?: (value: T) => string): Promise<QuorumResult<T>>;
}

export interface CheckContext {
  now: Date;
  network: BitcoinNetwork;
  bitcoin: BitcoinReads;
  stellar: StellarReader;
  contracts: { bitcoinSpv: string; writzLend: string };
  log: Logger;
  /**
   * Mark the run inconclusive: some value it needed had no quorum. The check
   * returns the findings it could still establish; the runner records the run
   * as inconclusive and does not close open findings of this check.
   */
  inconclusive(reason: string): void;
}

/** The context of a check that reads writz-lend events. */
export interface EventCheckContext extends CheckContext {
  /** writz-lend events that arrived since the stored cursor, oldest first. */
  lendEvents: readonly LendEvent[];
  /** bitcoin-spv events read in the same pass, oldest first. */
  spvEvents: readonly LendEvent[];
  /** The first ledger these events were read from RPC: from there on, every event is in `lendEvents` or a later run's. */
  lendEventsFromLedger: number;
  /** The last ledger these events cover: every event up to it is here or in an earlier run's. */
  eventsToLedger: number;
}

interface CheckBase {
  id: CheckId;
  /** Severity of a finding that does not set its own. */
  severity: Severity;
}

/** A check that reads Bitcoin and contract state, on every poll or on an interval. It is given no events. */
export interface PolledCheck extends CheckBase {
  readsLendEvents?: false;
  /** Minimum time between runs. Unset: every poll. */
  everyMs?: number;
  run(ctx: CheckContext): Promise<Finding[]>;
}

/**
 * A check that reads writz-lend events. It runs on every poll: the event
 * cursor moves once every check that ran has completed, so a check skipped
 * on some polls would never see the events of those polls.
 */
export interface EventCheck extends CheckBase {
  readsLendEvents: true;
  everyMs?: never;
  /**
   * The check records every event it is given durably before anything can
   * make its run inconclusive, so the event cursor may move past them after
   * an inconclusive run. A run that throws still holds the cursor.
   */
  storesEvents?: true;
  run(ctx: EventCheckContext): Promise<Finding[]>;
}

export type Check = PolledCheck | EventCheck;

/**
 * Refuse a check list the runner cannot run safely. The types already forbid
 * an event check with an interval; this catches one built around them.
 */
export function validateChecks(checks: readonly Check[]): void {
  const ids = new Set<CheckId>();
  for (const c of checks) {
    if (ids.has(c.id)) throw new Error(`check ${c.id} is registered twice`);
    ids.add(c.id);
    // Read loosely: a check that breaks the types is exactly what this refuses.
    const { readsLendEvents, everyMs } = c as { readsLendEvents?: unknown; everyMs?: unknown };
    if (readsLendEvents === true && everyMs !== undefined) {
      throw new Error(`check ${c.id} reads writz-lend events, so it must run on every poll: remove everyMs`);
    }
  }
}
