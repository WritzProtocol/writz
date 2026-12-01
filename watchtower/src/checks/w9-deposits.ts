import { SourceUnavailable } from "../bitcoin/source.ts";
import type { DepositCheckConfig } from "../config.ts";
import { errorMessage } from "../log.ts";
import type { DepositRecord, StateStore } from "../state.ts";
import type { HorizonReader } from "../stellar/horizon.ts";
import { currentDebt, type LendConfig, readBorrowIndex, readLendConfig, readPosition, usdc } from "../stellar/lend.ts";
import { displayHash, readBestTip, readCanonicalHash, type SpvTip } from "../stellar/spv.ts";
import type { CheckContext, EventCheck, EventCheckContext, Finding, Severity } from "./types.ts";

/**
 * W9: every deposit writz-lend credited is on Bitcoin as the position records it.
 *
 * Whatever a verifier bug looks like, its result is the same: a position for
 * a deposit that is not on Bitcoin as recorded. This check looks at that
 * result, using only the sources' own decoding of the transaction, never the
 * contract's or the relayer's parser. For each deposit:
 *
 * 1. `get_position(txid)`: script, amount, status, debt.
 * 2. On the quorum of sources, the transaction exists and is confirmed, and
 *    its block is bitcoin-spv's `get_canonical_hash` at that height.
 * 3. It has an output with exactly the position's scriptPubKey and amount.
 * 4. When the deposit's ledger closed, the sources' chain already gave it
 *    the confirmations writz-lend requires, with a tolerance of one block.
 *    Confirmations count as bitcoin-spv counts them (`tip - height + 1`), and
 *    the required number is `min_confirmations - 1`: the block at
 *    `height + min_confirmations - 2` must be timestamped no later than the
 *    close time. With `min_confirmations` 1 there is nothing to check, since
 *    step 2 already places the transaction in a block the contract holds.
 *
 * Deposits are recorded durably before any verification, so the event
 * cursor moves on even while verifications wait. A clean deposit is final;
 * a failed one is checked again on every poll and stays a finding until the
 * sources agree it is clean. Without a quorum or a contract read, a deposit
 * stays pending and the run is inconclusive, never clean.
 */

export type DepositFailure =
  | "position-missing"
  | "transaction-missing"
  | "transaction-unconfirmed"
  | "block-not-canonical"
  | "wrong-script"
  | "wrong-amount"
  | "too-few-confirmations";

const DESCRIPTIONS: Record<DepositFailure, string> = {
  "position-missing": "writz-lend emitted a deposit event but has no position for it",
  "transaction-missing": "the sources agree the transaction does not exist",
  "transaction-unconfirmed": "the sources agree the transaction is not in a block",
  "block-not-canonical": "its block is not bitcoin-spv's canonical block at that height",
  "wrong-script": "no output pays the position's script",
  "wrong-amount": "no output pays the position's script the position's amount",
  "too-few-confirmations": "it had fewer confirmations than writz-lend requires when it was credited",
};

export type Verification =
  | { kind: "clean" }
  | { kind: "failed"; finding: Finding }
  | { kind: "unknown"; reason: string };

/** Contract reads shared by every verification of one run, each read at most once. */
export class RunReads {
  private config: Promise<LendConfig> | undefined;
  private tip: Promise<SpvTip | null> | undefined;
  private index: Promise<bigint> | undefined;

  constructor(private readonly ctx: CheckContext) {}

  lendConfig(): Promise<LendConfig> {
    return (this.config ??= readLendConfig(this.ctx.stellar, this.ctx.contracts.writzLend));
  }
  bestTip(): Promise<SpvTip | null> {
    return (this.tip ??= readBestTip(this.ctx.stellar, this.ctx.contracts.bitcoinSpv));
  }
  borrowIndex(): Promise<bigint> {
    return (this.index ??= readBorrowIndex(this.ctx.stellar, this.ctx.contracts.writzLend));
  }
}

function eventTime(iso: string, id: string): number {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new TypeError(`event ${id} has no valid close time`);
  return ms;
}

export class DepositVerifier {
  constructor(
    private readonly store: StateStore,
    private readonly horizon: Pick<HorizonReader, "ledgerCloseTime">,
  ) {}

  /** Record the deposits among the events, once each. */
  record(events: EventCheckContext["lendEvents"]): void {
    for (const e of events) {
      if (!e.inSuccessfulContractCall || e.topics[0] !== "deposit") continue;
      this.store.recordDeposit({
        txid: displayHash(e.topics[1], `txid of deposit event ${e.id}`),
        eventId: e.id,
        ledger: e.ledger,
        closedAtMs: e.ledgerClosedAt === null ? null : eventTime(e.ledgerClosedAt, e.id),
      });
    }
  }

  /** Verify one recorded deposit and store the outcome. An unknown outcome leaves its verdict as it was. */
  async settle(ctx: CheckContext, deposit: DepositRecord, reads: RunReads): Promise<Verification> {
    const d = { ...deposit };
    let v: Verification;
    try {
      v = await this.verify(ctx, d, reads);
    } catch (err) {
      v = { kind: "unknown", reason: errorMessage(err) };
    }
    if (v.kind === "clean") this.store.updateDeposit({ ...d, verdict: "clean", failure: null });
    else if (v.kind === "failed") this.store.updateDeposit({ ...d, verdict: "failed", failure: JSON.stringify(v.finding) });
    else this.store.updateDeposit(d);
    return v;
  }

  /**
   * W9's result for a position, for W10: the stored verdict, verifying a
   * pending deposit first. `not-seen` when no deposit event of it was read.
   */
  async verdictFor(ctx: CheckContext, txid: string, reads: RunReads): Promise<string> {
    let d = this.store.deposit(txid);
    if (d === null) return "not-seen";
    if (d.verdict === "pending") {
      await this.settle(ctx, d, reads);
      d = this.store.deposit(txid)!;
    }
    if (d.verdict === "failed") return `failed: ${(JSON.parse(d.failure!) as Finding).values.failure as string}`;
    return d.verdict;
  }

  /** Steps 1 to 4. Fills in the deposit's depositor and close time as they are learned. */
  private async verify(ctx: CheckContext, d: DepositRecord, reads: RunReads): Promise<Verification> {
    const position = await readPosition(ctx.stellar, ctx.contracts.writzLend, d.txid);
    if (position === null) return failed(d, "position-missing", "page", {}, [], "no position");
    d.depositor = position.depositor;
    const debt = await reads.borrowIndex().then(
      (index) => usdc(currentDebt(position, index)),
      () => "unknown",
    );
    const exposure = `position ${position.status}, debt ${debt}`;
    const fail = (failure: DepositFailure, values: Record<string, unknown>, sources: string[]) =>
      failed(d, failure, "critical", { ...values, positionStatus: position.status }, sources, exposure);

    const txq = await ctx.bitcoin.quorum(`deposit transaction ${d.txid}`, (s) => s.tx(d.txid));
    if (!txq.ok) return { kind: "unknown", reason: "no quorum on a deposit transaction" };
    const tx = txq.value;
    if (tx === null) return fail("transaction-missing", {}, txq.agreeing);
    if (tx.confirmation === null) return fail("transaction-unconfirmed", {}, txq.agreeing);
    const { blockHash, height } = tx.confirmation;

    const canonical = await readCanonicalHash(ctx.stellar, ctx.contracts.bitcoinSpv, height);
    if (canonical === null) {
      const tip = await reads.bestTip();
      if (tip !== null && height <= tip.height) return { kind: "unknown", reason: "bitcoin-spv has no canonical hash below its tip: a chain switch is pending" };
      return fail("block-not-canonical", { height, blockHash, contractHash: null, contractTip: tip?.height ?? null }, txq.agreeing);
    }
    if (canonical !== blockHash) return fail("block-not-canonical", { height, blockHash, contractHash: canonical }, txq.agreeing);

    const paying = tx.outputs.filter((o) => o.scriptPubKey === position.scriptPubKey);
    if (paying.length === 0) return fail("wrong-script", { height, blockHash, scriptPubKey: position.scriptPubKey }, txq.agreeing);
    if (!paying.some((o) => o.valueSats === position.btcSatoshis)) {
      return fail(
        "wrong-amount",
        { height, blockHash, positionSats: position.btcSatoshis.toString(), outputSats: paying.map((o) => o.valueSats.toString()) },
        txq.agreeing,
      );
    }

    const { minConfirmations } = await reads.lendConfig();
    const required = minConfirmations - 1;
    if (required < 1) return { kind: "clean" };
    if (d.closedAtMs === null) {
      d.closedAtMs = await this.horizon.ledgerCloseTime(d.ledger);
      if (d.closedAtMs === null) return { kind: "unknown", reason: "Horizon has no close time for a deposit's ledger" };
    }
    const needed = height + required - 1;
    const q = await ctx.bitcoin.quorum(`block at ${needed}`, async (s) => {
      const hash = await s.blockHashAt(needed);
      if (hash === null) return null;
      const header = await s.header(hash);
      if (header === null) throw new SourceUnavailable(s.label, `no header for its block at ${needed}`);
      return { hash, time: header.time };
    });
    if (!q.ok) return { kind: "unknown", reason: "no quorum on the block a deposit's confirmations need" };
    const creditedAt = new Date(d.closedAtMs).toISOString();
    const base = { height, blockHash, minConfirmations, requiredConfirmations: required, neededHeight: needed, creditedAt };
    if (q.value === null) return fail("too-few-confirmations", { ...base, neededBlock: null }, [...new Set([...txq.agreeing, ...q.agreeing])]);
    if (q.value.time * 1000 > d.closedAtMs) {
      return fail("too-few-confirmations", { ...base, neededBlock: q.value.hash, neededBlockTime: new Date(q.value.time * 1000).toISOString() }, [
        ...new Set([...txq.agreeing, ...q.agreeing]),
      ]);
    }
    return { kind: "clean" };
  }
}

function failed(d: DepositRecord, failure: DepositFailure, severity: Severity, values: Record<string, unknown>, sources: string[], exposure: string): Verification {
  return {
    kind: "failed",
    finding: {
      key: `deposit:${d.txid}`,
      severity,
      summary: `Deposit ${d.txid} credited by writz-lend is not on Bitcoin as recorded: ${DESCRIPTIONS[failure]} (${exposure})`,
      values: { txid: d.txid, failure, ...values },
      sources,
    },
  };
}

export function depositCheck(verifier: DepositVerifier, store: StateStore, config: Pick<DepositCheckConfig, "verifyPerPoll">): EventCheck {
  return {
    id: "W9",
    severity: "critical",
    readsLendEvents: true,
    storesEvents: true,
    async run(ctx: EventCheckContext): Promise<Finding[]> {
      verifier.record(ctx.lendEvents);
      const reads = new RunReads(ctx);
      // Failed deposits first, so a finding is checked again on every poll; then the oldest pending ones.
      const queue = [...store.deposits("failed"), ...store.deposits("pending")].slice(0, config.verifyPerPoll);
      const reasons = new Set<string>();
      for (const d of queue) {
        const v = await verifier.settle(ctx, d, reads);
        if (v.kind === "unknown") {
          reasons.add(v.reason);
          ctx.log.warn("deposit not verified", { check: "W9", txid: d.txid, reason: v.reason });
        }
      }
      const pending = store.deposits("pending").length;
      if (pending > 0) ctx.inconclusive(`${pending} deposits not verified yet${reasons.size > 0 ? `: ${[...reasons].sort().join("; ")}` : ""}`);
      return store.deposits("failed").map((d) => JSON.parse(d.failure!) as Finding);
    },
  };
}
