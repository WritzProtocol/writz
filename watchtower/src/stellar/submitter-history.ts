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
/** Pages read in one refresh before giving up: a bound on a runaway account. */
const MAX_PAGES = 50;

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

/**
 * The header relayer account's transactions over a sliding window, kept in memory.
 * The first refresh reads the window newest first; later ones read only what
 * is newer than the last transaction seen, since transactions never change.
 * A refresh that fails leaves the previous state as it was.
 */
export class SubmitterHistory {
  private txs: SubmitterTx[] = [];
  private loaded = false;
  /** Paging token of the newest transaction read, in or out of the window. */
  private newestToken: string | undefined;
  /** When the account's first transaction was made, once its whole history has been read. */
  private firstTxAtMs: number | null = null;

  constructor(
    private readonly horizon: HorizonReader,
    private readonly relayer: string,
    private readonly spvId: string,
    private readonly passphrase: string,
    private readonly windowMs: number,
  ) {}

  async refresh(nowMs: number): Promise<void> {
    const from = nowMs - this.windowMs;
    const reduce = (t: HorizonTx) => submitterTx(t, this.relayer, this.spvId, this.passphrase);
    if (!this.loaded) {
      const read: SubmitterTx[] = [];
      let cursor: string | undefined;
      let newest: string | undefined;
      let first: number | null = null;
      for (let page = 0; ; page++) {
        if (page === MAX_PAGES) throw new Error(`more than ${MAX_PAGES * PAGE} relayer transactions in the window`);
        const batch = await this.horizon.transactions(this.relayer, { order: "desc", cursor, limit: PAGE });
        newest ??= batch[0]?.pagingToken;
        read.push(...batch.filter((t) => t.createdAtMs >= from).map(reduce));
        if (batch.length < PAGE) {
          // The account's whole history has been read: its first transaction is the last one here.
          first = batch.at(-1)?.createdAtMs ?? null;
          break;
        }
        if (batch.at(-1)!.createdAtMs < from) break;
        cursor = batch.at(-1)!.pagingToken;
      }
      this.txs = read.reverse();
      this.newestToken = newest;
      this.firstTxAtMs = first;
      this.loaded = true;
    } else {
      const added: SubmitterTx[] = [];
      let cursor = this.newestToken;
      for (let page = 0; ; page++) {
        if (page === MAX_PAGES) throw new Error(`more than ${MAX_PAGES * PAGE} new relayer transactions since the last poll`);
        const batch = await this.horizon.transactions(this.relayer, { order: "asc", cursor, limit: PAGE });
        added.push(...batch.map(reduce));
        if (batch.length > 0) cursor = batch.at(-1)!.pagingToken;
        if (batch.length < PAGE) break;
      }
      // An account with no transaction at all when first read: its history starts here.
      if (this.newestToken === undefined && added.length > 0) this.firstTxAtMs = added[0]!.createdAtMs;
      this.txs = [...this.txs, ...added];
      this.newestToken = cursor;
    }
    this.txs = this.txs.filter((t) => t.createdAtMs >= from);
  }

  /** Transactions in the window, oldest first. */
  transactions(): readonly SubmitterTx[] {
    return this.txs;
  }

  /**
   * How much time the window's measurements cover: the whole window, or for
   * an account whose first transaction is inside it, the time since then.
   */
  coveredMs(nowMs: number): number {
    return this.firstTxAtMs === null ? this.windowMs : Math.min(this.windowMs, nowMs - this.firstTxAtMs);
  }
}
