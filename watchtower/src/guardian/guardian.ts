import type { CheckId, Finding, FindingSource, Severity } from "../checks/types.ts";
import { errorMessage, type Logger } from "../log.ts";
import type { Incident, StateStore } from "../state.ts";
import type { GuardianChain } from "./chain.ts";

/**
 * The checks whose `critical` findings pause writz-lend. Each check decides
 * its own `critical` from its thresholds: W2 at 6 blocks or 2 hours, W6 at a
 * reorg of 6 blocks or more, W10 at its critical share of the borrow cap,
 * W11 for collateral spent below the time lock. W4, W7 and W8 never raise
 * `critical`, and the watchtower's own findings (a source on another
 * network) never pause: a misconfigured source must not stop the pool.
 */
export const PAUSE_TRIGGERS: ReadonlySet<FindingSource> = new Set<CheckId>(["W1", "W2", "W3", "W5", "W6", "W9", "W10", "W11"]);

export function triggersPause(source: FindingSource, severity: Severity): boolean {
  return severity === "critical" && PAUSE_TRIGGERS.has(source);
}

/** Errors from RPC can be long; alerts and /health carry the start. */
const MAX_ERROR = 300;

type Attempt = { at: number; outcome: "sent" | "already-paused"; transaction: string | null } | { at: number; outcome: "failed"; error: string };

export interface GuardianHealth {
  mode: "pause";
  account: string;
  pendingIncidents: number;
  /** The last attempt to pause, and what it did. */
  lastAttempt: { at: string; outcome: Attempt["outcome"]; transaction?: string | null; error?: string } | null;
  /** Set while incidents wait for a pause that failed. */
  failing: string | null;
}

/**
 * The circuit breaker: calls `guardian_pause` on writz-lend once per incident.
 *
 * An incident is a critical finding of a trigger check, identified by its
 * check, key and when it was first seen, and stored before anything is sent.
 * A repeat of the finding is the same incident and sends nothing; a finding
 * that resolves and opens again is a new incident. One transaction pauses
 * the whole pool, so every incident pending at that moment is settled by it.
 *
 * - The pool is read first: already paused, nothing is sent. A read that
 *   fails or does not decode never blocks the pause: it is sent anyway,
 *   since the contract changes nothing on a paused pool.
 * - At most one attempt per poll. A failure keeps the incidents pending,
 *   raises a `critical` finding and is retried on the next poll, across
 *   restarts too.
 * - Each settlement becomes a notice: the transaction and its link, or that
 *   the pool was already paused, with the incidents it covers.
 */
export class Guardian {
  private attempt: Attempt | null = null;

  constructor(
    private readonly chain: GuardianChain,
    private readonly store: StateStore,
    private readonly log: Logger,
    /** The guardian's public account. */
    readonly account: string,
    /** An explorer link for a transaction hash, or `null` on a network without one. */
    private readonly txLink: (hash: string) => string | null,
  ) {}

  /** Record an incident for a critical finding of a trigger check. Idempotent. */
  record(source: FindingSource, key: string, firstSeen: number, summary: string, now: number): void {
    if (this.store.recordIncident({ source, key, firstSeen, summary }, now)) this.log.warn("guardian incident", { source, key });
  }

  /**
   * Settle every pending incident. `poll` is the start time of the current
   * poll: a second call in the same poll sends nothing, settling any new
   * incident with that poll's outcome, or leaving it for the next poll after
   * a failure.
   */
  async settle(poll: number): Promise<void> {
    if (this.store.incidents("pending").length === 0) return;
    if (this.attempt?.at === poll) {
      if (this.attempt.outcome !== "failed") this.store.settlePendingIncidents(this.attempt.outcome, this.attempt.transaction, poll);
      return;
    }

    let paused: boolean | null = null;
    try {
      paused = await this.chain.readPaused();
    } catch (err) {
      this.log.warn("could not read whether writz-lend is paused; sending guardian_pause anyway", { error: errorMessage(err) });
    }
    if (paused === true) {
      this.attempt = { at: poll, outcome: "already-paused", transaction: null };
      this.store.settlePendingIncidents("already-paused", null, poll);
      this.log.warn("writz-lend is already paused; no guardian transaction sent");
      return;
    }

    try {
      const transaction = await this.chain.pause();
      this.attempt = { at: poll, outcome: "sent", transaction };
      this.store.settlePendingIncidents("sent", transaction, poll);
      this.log.warn("guardian_pause confirmed: writz-lend is paused", { transaction });
    } catch (err) {
      const error = errorMessage(err).slice(0, MAX_ERROR);
      this.attempt = { at: poll, outcome: "failed", error };
      this.log.error("guardian_pause failed; retrying on the next poll", { error, pendingIncidents: this.store.incidents("pending").length });
    }
  }

  /**
   * The guardian's findings, from what is stored: a notice per settlement
   * not yet handed over, and a `critical` while incidents wait on a failed
   * pause. `announce` is passed to `announced` once the runner stored them.
   */
  findings(): { findings: Finding[]; announce: Incident[] } {
    const announce = this.store.unannouncedIncidents();
    const groups = new Map<string, Incident[]>();
    for (const i of announce) {
      const key = i.status === "sent" ? `pause:${i.transaction}` : `already-paused:${i.settledAt}`;
      groups.set(key, [...(groups.get(key) ?? []), i]);
    }
    const findings: Finding[] = [];
    for (const [key, incidents] of groups) {
      const covered = incidents.map(label);
      const first = incidents[0]!;
      if (first.status === "sent") {
        const transaction = first.transaction!;
        const link = this.txLink(transaction);
        findings.push({
          key,
          severity: "critical",
          notice: true,
          summary: `Guardian pause sent: guardian_pause confirmed in transaction ${link ?? transaction}, writz-lend is paused, for ${covered.join(", ")}`,
          values: { transaction, link, guardian: this.account, incidents: covered },
          sources: [],
        });
      } else {
        findings.push({
          key,
          severity: "page",
          notice: true,
          summary: `writz-lend was already paused: no guardian transaction was needed for ${covered.join(", ")}`,
          values: { guardian: this.account, incidents: covered },
          sources: [],
        });
      }
    }
    const failing = this.failing();
    if (failing !== null) {
      // The error stays out of `values`, so a new error text is not a new alert.
      findings.push({
        key: "pause-failed",
        severity: "critical",
        summary: `Guardian pause failed and is retried every poll: ${failing}`,
        values: { guardian: this.account, incidents: this.store.incidents("pending").map(label) },
        sources: [],
      });
    }
    return { findings, announce };
  }

  announced(incidents: readonly Incident[]): void {
    this.store.markIncidentsAnnounced(incidents);
  }

  /** The error of the last attempt while incidents still wait on it. */
  private failing(): string | null {
    if (this.attempt?.outcome !== "failed") return null;
    return this.store.incidents("pending").length > 0 ? this.attempt.error : null;
  }

  health(): GuardianHealth {
    const a = this.attempt;
    return {
      mode: "pause",
      account: this.account,
      pendingIncidents: this.store.incidents("pending").length,
      lastAttempt:
        a === null
          ? null
          : a.outcome === "failed"
            ? { at: new Date(a.at).toISOString(), outcome: a.outcome, error: a.error }
            : { at: new Date(a.at).toISOString(), outcome: a.outcome, transaction: a.transaction },
      failing: this.failing(),
    };
  }
}

function label(i: Incident): string {
  return `${i.source} ${i.key}`;
}

const EXPLORER_NETWORKS: Record<string, string> = {
  "Test SDF Network ; September 2015": "testnet",
  "Public Global Stellar Network ; September 2015": "public",
};

/** A stellar.expert link for a transaction on testnet or mainnet; `null` on any other network. */
export function explorerLink(networkPassphrase: string): (hash: string) => string | null {
  const network = EXPLORER_NETWORKS[networkPassphrase];
  return (hash) => (network === undefined ? null : `https://stellar.expert/explorer/${network}/tx/${hash}`);
}
