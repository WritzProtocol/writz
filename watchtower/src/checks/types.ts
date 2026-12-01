import type { BitcoinNetwork } from "../bitcoin/network.ts";
import type { QuorumResult } from "../bitcoin/quorum.ts";
import type { BitcoinSource } from "../bitcoin/source.ts";
import type { Logger } from "../log.ts";
import type { LendEvent } from "../stellar/lend-events.ts";
import type { StellarReader } from "../stellar/rpc.ts";

export type Severity = "info" | "warning" | "page" | "critical";

export const SEVERITIES: readonly Severity[] = ["info", "warning", "page", "critical"];

/** The checks of the watchtower epic, each its own module. */
export type CheckId = "W1" | "W2" | "W3" | "W4" | "W5" | "W6" | "W7" | "W8" | "W9" | "W10" | "W11";

/** Findings about the watchtower itself (blind checks, event gaps) use this id. */
export const SELF_ID = "watchtower";

export type FindingSource = CheckId | typeof SELF_ID;

export interface Finding {
  /**
   * What the finding is about, unique within its check (a txid, a height, a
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
  /** writz-lend events that arrived since the stored cursor, oldest first. */
  lendEvents: readonly LendEvent[];
  log: Logger;
  /**
   * Mark the run inconclusive: some value it needed had no quorum. The check
   * returns the findings it could still establish; the runner records the run
   * as inconclusive and does not close open findings of this check.
   */
  inconclusive(reason: string): void;
}

export interface Check {
  id: CheckId;
  /** Severity of a finding that does not set its own. */
  severity: Severity;
  /** Minimum time between runs. Unset: every poll. */
  everyMs?: number;
  run(ctx: CheckContext): Promise<Finding[]>;
}
