import type { AliasGuard } from "../aliases.ts";
import type { BitcoinReads } from "../checks/types.ts";
import type { Logger } from "../log.ts";
import { type BitcoinNetwork, probeNetwork } from "./network.ts";
import { canonicalKey, quorumRead, type QuorumResult } from "./quorum.ts";
import { type BitcoinSource, SourceUnavailable } from "./source.ts";

export interface SourceStatus {
  label: string;
  kind: string;
  /** Whether the source has proven it is on the configured network and is no alias of another. Until then it never votes. */
  networkVerified: boolean;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  /** Reads where this source answered against the majority. */
  disagreements: number;
}

/** A source that must not vote, and why. */
export interface SourceProblem {
  label: string;
  /** On another Bitcoin network, or the same service as a relayer source or another source. */
  kind: "network" | "alias";
  reason: string;
}

const ALIAS_REFUSED = "refused: the same service as a relayer source or another source";

/**
 * The quorum over the configured sources, with per-source bookkeeping for
 * /health. A source that has not verified its network, or that is refused as an
 * alias, counts as unavailable, so it can never contribute a vote, but it still
 * counts toward the number of configured sources a majority is measured against.
 */
export class QuorumReads implements BitcoinReads {
  private readonly status = new Map<string, SourceStatus>();
  private aliased: ReadonlyMap<string, string> = new Map();

  constructor(
    readonly sources: readonly BitcoinSource[],
    private readonly network: BitcoinNetwork,
    private readonly timeoutMs: number,
    private readonly log: Logger,
    private readonly aliases?: AliasGuard,
  ) {
    for (const s of sources) {
      this.status.set(s.label, { label: s.label, kind: s.kind, networkVerified: false, lastOkAt: null, lastErrorAt: null, lastError: null, disagreements: 0 });
    }
  }

  /**
   * Probe the network of every source not yet verified, and compare those that
   * proved it with the relayer sources and each other before they may vote.
   * Returns the sources on another network and those that are an alias: at
   * startup they stop the service.
   */
  async verifyNetworks(): Promise<SourceProblem[]> {
    const problems: SourceProblem[] = [];
    const proven: string[] = [];
    await Promise.all(
      this.sources.map(async (source) => {
        const st = this.status.get(source.label)!;
        if (st.networkVerified || this.aliased.has(source.label)) return;
        const probe = await probeNetwork(source, this.network);
        if (probe.status === "verified") {
          proven.push(source.label);
        } else if (probe.status === "mismatch") {
          problems.push({ label: source.label, kind: "network", reason: probe.reason });
        } else {
          this.markError(st, `network not verified: ${probe.reason}`);
          this.log.warn("source network not verified yet", { source: source.label, reason: probe.reason });
        }
      }),
    );

    if (this.aliases !== undefined) {
      const voting = this.sources.map((s) => s.label).filter((label) => this.status.get(label)!.networkVerified);
      this.aliased = await this.aliases.check([...voting, ...proven]);
    }
    for (const [label, reason] of this.aliased) {
      this.status.get(label)!.networkVerified = false;
      problems.push({ label, kind: "alias", reason });
    }
    for (const label of proven) {
      if (this.aliased.has(label)) continue;
      this.status.get(label)!.networkVerified = true;
      this.log.info("source network verified", { source: label, network: this.network });
    }
    return problems;
  }

  verifiedCount(): number {
    return [...this.status.values()].filter((s) => s.networkVerified).length;
  }

  async quorum<T>(what: string, read: (source: BitcoinSource) => Promise<T>, keyOf: (value: T) => string = canonicalKey): Promise<QuorumResult<T>> {
    const result = await quorumRead(
      this.sources,
      (source) => {
        if (this.aliased.has(source.label)) throw new SourceUnavailable(source.label, ALIAS_REFUSED);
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
