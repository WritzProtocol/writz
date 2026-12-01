import type { BitcoinReads } from "../checks/types.ts";
import type { Logger } from "../log.ts";
import { type BitcoinNetwork, probeNetwork } from "./network.ts";
import { canonicalKey, quorumRead, type QuorumResult } from "./quorum.ts";
import { type BitcoinSource, SourceUnavailable } from "./source.ts";

export interface SourceStatus {
  label: string;
  kind: string;
  /** Whether the source has proven it is on the configured network. Until then it never votes. */
  networkVerified: boolean;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  /** Reads where this source answered against the majority. */
  disagreements: number;
}

/**
 * The quorum over the configured sources, with per-source bookkeeping for
 * /health. A source that has not verified its network counts as unavailable,
 * so it can never contribute a vote, but it still counts toward the number of
 * configured sources a majority is measured against.
 */
export class QuorumReads implements BitcoinReads {
  private readonly status = new Map<string, SourceStatus>();

  constructor(
    readonly sources: readonly BitcoinSource[],
    private readonly network: BitcoinNetwork,
    private readonly timeoutMs: number,
    private readonly log: Logger,
  ) {
    for (const s of sources) {
      this.status.set(s.label, { label: s.label, kind: s.kind, networkVerified: false, lastOkAt: null, lastErrorAt: null, lastError: null, disagreements: 0 });
    }
  }

  /**
   * Probe the network of every source not yet verified. Returns the sources
   * that answered with another network: those must stop the service.
   */
  async verifyNetworks(): Promise<{ label: string; reason: string }[]> {
    const mismatches: { label: string; reason: string }[] = [];
    await Promise.all(
      this.sources.map(async (source) => {
        const st = this.status.get(source.label)!;
        if (st.networkVerified) return;
        const probe = await probeNetwork(source, this.network);
        if (probe.status === "verified") {
          st.networkVerified = true;
          this.log.info("source network verified", { source: source.label, network: this.network });
        } else if (probe.status === "mismatch") {
          mismatches.push({ label: source.label, reason: probe.reason });
        } else {
          this.markError(st, `network not verified: ${probe.reason}`);
          this.log.warn("source network not verified yet", { source: source.label, reason: probe.reason });
        }
      }),
    );
    return mismatches;
  }

  verifiedCount(): number {
    return [...this.status.values()].filter((s) => s.networkVerified).length;
  }

  async quorum<T>(what: string, read: (source: BitcoinSource) => Promise<T>, keyOf: (value: T) => string = canonicalKey): Promise<QuorumResult<T>> {
    const result = await quorumRead(
      this.sources,
      (source) => {
        if (!this.status.get(source.label)!.networkVerified) throw new SourceUnavailable(source.label, "network not verified");
        return read(source);
      },
      { timeoutMs: this.timeoutMs, keyOf },
    );
    const now = new Date().toISOString();
    if (result.ok) {
      for (const label of result.agreeing) this.status.get(label)!.lastOkAt = now;
      for (const d of result.dissenting) {
        const st = this.status.get(d.label)!;
        st.lastOkAt = now;
        st.disagreements++;
        // Reported, never trusted. Alerting on disagreement is its own check.
        this.log.warn("source_disagreement", {
          read: what,
          source: d.label,
          value: d.value,
          majority: result.value,
          agreeing: result.agreeing,
        });
      }
      for (const u of result.unavailable) this.markError(this.status.get(u.label)!, u.error);
    } else {
      for (const v of result.votes) {
        const st = this.status.get(v.label)!;
        if (v.ok) st.lastOkAt = now;
        else this.markError(st, v.error);
      }
      this.log.warn("no_quorum", {
        read: what,
        votes: result.votes.map((v) => (v.ok ? { source: v.label, value: v.value } : { source: v.label, error: v.error })),
      });
    }
    return result;
  }

  statuses(): SourceStatus[] {
    return this.sources.map((s) => ({ ...this.status.get(s.label)! }));
  }

  private markError(st: SourceStatus, error: string): void {
    st.lastErrorAt = new Date().toISOString();
    st.lastError = error;
  }
}
