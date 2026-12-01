import { Address, FeeBumpTransaction, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import type { HorizonReader, HorizonTx } from "./horizon.ts";
import { xlmToStroops } from "./horizon.ts";

/** One relayer transaction, reduced to what W7 measures. */
export interface SubmitterTx {
  hash: string;
  pagingToken: bigint;
  createdAtMs: number;
  successful: boolean;
  /** Fee charged to the relayer account (0 when another account paid it). */
  feeStroops: bigint;
  /** Fee charged to whoever paid, for the per-call fee of `submit_headers`. */
  feeChargedStroops: bigint;
  /** XLM the relayer account sent out (payments and account creations of a successful transaction). */
  nativeSentStroops: bigint;
  /** Set when the transaction calls `submit_headers` on the watched bitcoin-spv as the relayer. */
  submitHeaders: { headerCount: number } | null;
}

const PAGE = 200;
/** Pages read in one refresh: a bound on what a flooded account can cost a poll. */
export const MAX_PAGES = 50;

/** Reduce a Horizon transaction to what W7 measures, decoding its envelope with the Stellar SDK. */
export function submitterTx(tx: HorizonTx, relayer: string, spvId: string, passphrase: string): SubmitterTx {
  const parsed = TransactionBuilder.fromXDR(tx.envelopeXdr, passphrase);
  const inner: Transaction = parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;
  let nativeSentStroops = 0n;
  let submitHeaders: SubmitterTx["submitHeaders"] = null;
  for (const op of inner.operations) {
    if ((op.source ?? inner.source) !== relayer) continue;
    if (op.type === "payment" && op.asset.isNative()) nativeSentStroops += xlmToStroops(op.amount, "payment amount");
    else if (op.type === "createAccount") nativeSentStroops += xlmToStroops(op.startingBalance, "starting balance");
    else if (op.type === "invokeHostFunction" && op.func.switch() === xdr.HostFunctionType.hostFunctionTypeInvokeContract()) {
      const call = op.func.invokeContract();
      if (Address.fromScAddress(call.contractAddress()).toString() !== spvId || call.functionName().toString() !== "submit_headers") continue;
      submitHeaders = { headerCount: call.args()[0]?.vec()?.length ?? 0 };
    }
  }
  return {
    hash: tx.hash,
    pagingToken: BigInt(tx.pagingToken),
    createdAtMs: tx.createdAtMs,
    successful: tx.successful,
    feeStroops: tx.feeAccount === relayer ? tx.feeChargedStroops : 0n,
    feeChargedStroops: tx.feeChargedStroops,
    nativeSentStroops: tx.successful ? nativeSentStroops : 0n,
    submitHeaders,
  };
}

/** What the history covers, for measures averaged over time. */
export interface HistoryCoverage {
  /** Time back from now over which every transaction of the account is known. */
  ms: number;
  /**
   * True when the page bound stopped the first read before the window's
   * start: the coverage is only what was read, never padded to a minimum.
   */
  truncated: boolean;
}

/**
 * The header relayer account's transactions over a sliding window, kept in memory.
 * The first refresh reads the window newest first; later ones read only what
 * is newer than the last transaction seen, since transactions never change.
 * A refresh that fails leaves the previous state as it was.
 *
 * Horizon lists every transaction that touches the account, including
 * payments anyone can send to it. Those are skipped without being decoded
 * (neither sourced nor paid for by the relayer), so a third party cannot make
 * a refresh fail; a transaction the relayer did source or pay for that cannot
 * be decoded still fails it. A third party can still flood the account with
 * transactions: past the page bound a refresh keeps what it read instead of
 * failing, the first read measures over the span it covered, and a later
 * refresh that could not reach the newest transaction says so (`behind`) and
 * continues from there on the next one.
 */
export class SubmitterHistory {
  private txs: SubmitterTx[] = [];
  private loaded = false;
  /** Paging token of the newest transaction read, in or out of the window, the relayer's or not. */
  private newestToken: string | undefined;
  /** From when every transaction is known, when that is later than the window's start. */
  private knownFromMs: number | null = null;
  private truncated = false;
  private lagging = false;

  constructor(
    private readonly horizon: HorizonReader,
    private readonly relayer: string,
    private readonly spvId: string,
    private readonly passphrase: string,
    private readonly windowMs: number,
  ) {}

  async refresh(nowMs: number): Promise<void> {
    const from = nowMs - this.windowMs;
    // Skip what the relayer neither sent nor paid for, before decoding anything.
    const ours = (batch: HorizonTx[]) =>
      batch.filter((t) => t.sourceAccount === this.relayer || t.feeAccount === this.relayer).map((t) => submitterTx(t, this.relayer, this.spvId, this.passphrase));
    if (!this.loaded) {
      const read: SubmitterTx[] = [];
      let cursor: string | undefined;
      let newest: string | undefined;
      let knownFrom: number | null = null;
      let truncated = false;
      for (let page = 0; ; page++) {
        const batch = await this.horizon.transactions(this.relayer, { order: "desc", cursor, limit: PAGE });
        newest ??= batch[0]?.pagingToken;
        read.push(...ours(batch.filter((t) => t.createdAtMs >= from)));
        if (batch.length < PAGE) {
          // The account's whole history has been read: it starts with the last transaction here.
          knownFrom = batch.at(-1)?.createdAtMs ?? null;
          break;
        }
        if (batch.at(-1)!.createdAtMs < from) break;
        if (page + 1 === MAX_PAGES) {
          // Every transaction since the oldest one read is known; nothing before it is.
          knownFrom = batch.at(-1)!.createdAtMs;
          truncated = true;
          break;
        }
        cursor = batch.at(-1)!.pagingToken;
      }
      this.txs = read.reverse();
      this.newestToken = newest;
      this.knownFromMs = knownFrom;
      this.truncated = truncated;
      this.lagging = false;
      this.loaded = true;
    } else {
      const added: SubmitterTx[] = [];
      let cursor = this.newestToken;
      let first: number | null = null;
      let lagging = true;
      for (let page = 0; page < MAX_PAGES; page++) {
        const batch = await this.horizon.transactions(this.relayer, { order: "asc", cursor, limit: PAGE });
        first ??= batch[0]?.createdAtMs ?? null;
        added.push(...ours(batch));
        if (batch.length > 0) cursor = batch.at(-1)!.pagingToken;
        if (batch.length < PAGE) {
          lagging = false;
          break;
        }
      }
      // An account with no transaction at all when first read: its history starts here.
      if (this.newestToken === undefined && first !== null) this.knownFromMs = first;
      this.txs = [...this.txs, ...added];
      this.newestToken = cursor;
      this.lagging = lagging;
    }
    this.txs = this.txs.filter((t) => t.createdAtMs >= from);
  }

  /** Transactions in the window, oldest first. */
  transactions(): readonly SubmitterTx[] {
    return this.txs;
  }

  /** How much time the window's measurements cover: the whole window, or less when the account's history, or what could be read of it, is shorter. */
  coverage(nowMs: number): HistoryCoverage {
    if (this.knownFromMs === null) return { ms: this.windowMs, truncated: false };
    const ms = Math.min(this.windowMs, nowMs - this.knownFromMs);
    return { ms, truncated: this.truncated && ms < this.windowMs };
  }

  /** True when the last refresh stopped at the page bound before the newest transaction. */
  behind(): boolean {
    return this.lagging;
  }
}
