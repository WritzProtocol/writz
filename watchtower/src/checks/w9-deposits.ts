import { SourceUnavailable } from "../bitcoin/source.ts";
import type { DepositCheckConfig } from "../config.ts";
import { errorMessage } from "../log.ts";
import type { DepositRecord, StateStore, UntrackedDeposit } from "../state.ts";
import { type LendConfig, readLendConfig, readPosition, usdc } from "../stellar/lend.ts";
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
 * 1. `get_position(outpoint)`: script, amount, status, debt.
 * 2. On the quorum of sources, the transaction exists and is confirmed, and
 *    its block is bitcoin-spv's `get_canonical_hash` at that height.
 * 3. Its output at the position's index has exactly the position's
 *    scriptPubKey and amount. The same script and amount at another index
 *    is another output, and does not count.
 * 4. When the deposit's ledger closed, the sources' chain already gave it
 *    the confirmations writz-lend requires, with a tolerance of one block.
 *    Confirmations count as bitcoin-spv counts them (`tip - height + 1`), and
 *    the required number is `min_confirmations - 1`: the block at
 *    `height + min_confirmations - 2` must be timestamped no later than the
 *    close time. With `min_confirmations` 1 there is nothing to check, since
 *    step 2 already places the transaction in a block the contract holds.
 *
 * A clean deposit's block and the output paying the position are recorded
 * for the checks that watch it afterwards (W6).
 *
 * Deposits are recorded durably before any verification, so the event
 * cursor moves on even while verifications wait. Each poll verifies at most
 * a configured number: pending deposits first, oldest first, then failed
 * ones with what is left of the budget, least recently checked first. A
 * clean deposit is final unless W6 sees its block leave the canonical chain
 * and sends it back here; a failed one stays a finding, from its record,
 * until a later check finds the sources agree it is clean. Without a quorum
 * or a contract read, a deposit stays pending and the run is inconclusive,
 * never clean. Deposits older than the RPC event window are never seen
 * here: the runner reports those ledgers as a gap.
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
  "wrong-script": "the output at the position's index does not pay the position's script",
  "wrong-amount": "the output at the position's index does not pay the position's amount",
  "too-few-confirmations": "it had fewer confirmations than writz-lend requires when it was credited",
};

export type Verification =
  | { kind: "clean"; block: { hash: string; height: number; vouts: number[] } }
  | { kind: "failed"; finding: Finding }
  | { kind: "unknown"; reason: string };

/** Contract reads shared by every verification of one run, each read at most once. */
export class RunReads {
  private config: Promise<LendConfig> | undefined;
  private tip: Promise<SpvTip | null> | undefined;

  constructor(private readonly ctx: CheckContext) {}

  lendConfig(): Promise<LendConfig> {
    return (this.config ??= readLendConfig(this.ctx.stellar, this.ctx.contracts.writzLend));
  }
  bestTip(): Promise<SpvTip | null> {
    return (this.tip ??= readBestTip(this.ctx.stellar, this.ctx.contracts.bitcoinSpv));
  }
}

function eventTime(iso: string, id: string): number {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new TypeError(`event ${id} has no valid close time`);
  return ms;
}

/** The `vout` in a deposit event's data: the output index of the position it opened. */
function eventVout(value: unknown, id: string): number {
  const vout = typeof value === "object" && value !== null ? (value as Record<string, unknown>).vout : undefined;
  if (typeof vout !== "number" || !Number.isInteger(vout) || vout < 0 || vout > 0xffffffff) throw new TypeError(`deposit event ${id} has no vout`);
  return vout;
}

export class DepositVerifier {
  constructor(private readonly store: StateStore) {}

  /** Record the deposits among the events, once each. */
  record(events: EventCheckContext["lendEvents"]): void {
    for (const e of events) {
      if (!e.inSuccessfulContractCall || e.topics[0] !== "deposit") continue;
      this.store.recordDeposit({
        txid: displayHash(e.topics[1], `txid of deposit event ${e.id}`),
        vout: eventVout(e.value, e.id),
        eventId: e.id,
        ledger: e.ledger,
        closedAtMs: eventTime(e.ledgerClosedAt, e.id),
      });
    }
  }

  /** Verify one recorded deposit and store the outcome. An unknown outcome leaves its verdict as it was. */
  async settle(ctx: CheckContext, deposit: DepositRecord, reads: RunReads): Promise<Verification> {
    const d = { ...deposit, lastCheckedMs: ctx.now.getTime() };
    let v: Verification;
    try {
      v = await this.verify(ctx, d, reads);
    } catch (err) {
      v = { kind: "unknown", reason: errorMessage(err) };
    }
    if (v.kind === "clean") {
      this.store.setDepositBlock({ txid: d.txid, blockHash: v.block.hash, height: v.block.height, vouts: v.block.vouts });
      this.store.updateDeposit({ ...d, verdict: "clean", failure: null });
    }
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

  /** Steps 1 to 4. Fills in the deposit's depositor once the position is read. */
  private async verify(ctx: CheckContext, d: DepositRecord, reads: RunReads): Promise<Verification> {
    const position = await readPosition(ctx.stellar, ctx.contracts.writzLend, d.txid, d.vout);
    if (position === null) return failed(d, "position-missing", "page", {}, [], "no position");
    d.depositor = position.depositor;
    const exposure = `position ${position.status}, debt ${usdc(position.usdcDebt)}`;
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

    const output = tx.outputs.find((o) => o.index === d.vout);
    if (output?.scriptPubKey !== position.scriptPubKey) {
      return fail(
        "wrong-script",
        { height, blockHash, vout: d.vout, scriptPubKey: position.scriptPubKey, outputScriptPubKey: output?.scriptPubKey ?? null },
        txq.agreeing,
      );
    }
    if (output.valueSats !== position.btcSatoshis) {
      return fail(
        "wrong-amount",
        { height, blockHash, vout: d.vout, positionSats: position.btcSatoshis.toString(), outputSats: output.valueSats.toString() },
        txq.agreeing,
      );
    }

    const clean: Verification = { kind: "clean", block: { hash: blockHash, height, vouts: [d.vout] } };
    const { minConfirmations } = await reads.lendConfig();
    const required = minConfirmations - 1;
    if (required < 1) return clean;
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
    return clean;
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

/** A second position from one Bitcoin transaction: the checks follow one position per transaction, so nothing watches it. */
function untracked(d: UntrackedDeposit): Finding {
  return {
    key: `untracked-deposit:${d.txid}:${d.vout}`,
    severity: "page",
    summary:
      `Deposit ${d.txid}:${d.vout} opened a second position from a Bitcoin transaction already followed at output ${d.trackedVout}: ` +
      "the watchtower follows one position per transaction, so this one is not verified, not watched for a spend and not written off",
    values: { txid: d.txid, vout: d.vout, trackedVout: d.trackedVout, eventId: d.eventId },
    sources: [],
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
      // Pending deposits first, oldest first; failed ones only with what is
      // left, least recently checked first, so they rotate and can never
      // starve a pending deposit. A failed one stays a finding from its record.
      const pending = store.deposits("pending").slice(0, config.verifyPerPoll);
      const queue = [...pending, ...store.depositsByLastCheck("failed", config.verifyPerPoll - pending.length)];
      const reasons = new Set<string>();
      for (const d of queue) {
        const v = await verifier.settle(ctx, d, reads);
        if (v.kind === "unknown") {
          reasons.add(v.reason);
          ctx.log.warn("deposit not verified", { check: "W9", txid: d.txid, reason: v.reason });
        }
      }
      const waiting = store.deposits("pending").length;
      if (waiting > 0) ctx.inconclusive(`${waiting} deposits not verified yet${reasons.size > 0 ? `: ${[...reasons].sort().join("; ")}` : ""}`);
      return [...store.deposits("failed").map((d) => JSON.parse(d.failure!) as Finding), ...store.untrackedDeposits().map(untracked)];
    },
  };
}
