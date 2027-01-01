/// <reference types="bun-types" />
/**
 * One spend per collateral output.
 *
 * A collateral output can be spent once. If the protocol signed both a
 * release and a liquidation rung for it, the two transactions would race for
 * the same coins. Every path that signs with the protocol key claims the
 * output here immediately before signing.
 *
 * A claim is final once its signature may be public, that is, from the moment
 * it is handed to an RPC server, even just to simulate. Until then a rung can
 * give way to another spend, so a failed KMS call or a missed deadline does
 * not cost the borrower their release. A release is final when claimed, except
 * that it can be rebuilt with another fee: every release of an output pays the
 * same borrower, and needs their signature too.
 *
 * `writz-lend` is the main defence: it refuses a release while a liquidation
 * is open, and a co-signature for anything but the selected rung. This covers
 * the relayer's own mistakes and a corrupted read. Losing the database loses
 * this record, and only the contract's checks remain.
 */
import { Database } from "bun:sqlite";
import fs from "fs";
import path from "path";
import { watcherDbPath } from "./repay-watcher/release-store.js";

export interface ProtocolSpend {
  contractId: string;
  /** Collateral outpoint, txid in internal byte order, hex. */
  txid: string;
  vout: number;
  kind: "release" | "rung";
  /** Txid of the transaction to sign, display byte order. */
  spendTxid: string;
}

export class ConflictingProtocolSpend extends Error {
  override name = "ConflictingProtocolSpend";
}

export interface ProtocolSpendGuard {
  /**
   * Claims the output for this transaction and returns the signature saved
   * for it, if any. Throws `ConflictingProtocolSpend` when a signature for
   * another one may be public.
   */
  claimSpend(spend: ProtocolSpend): Buffer | null;
  /** Keeps a signature with its claim, so a retry publishes the same one. */
  saveSignature(spend: ProtocolSpend, signature: Buffer): void;
  /**
   * Makes the claim final. Call it right before the signature leaves the
   * process. Throws when another spend took the claim in the meantime.
   */
  markPublic(spend: ProtocolSpend): void;
}

export function openSpendGuard(dbPath: string): ProtocolSpendGuard {
  if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath, { create: true });
  db.exec("PRAGMA journal_mode=WAL");
  // A claim has to survive a power cut once its signature is out.
  db.exec("PRAGMA synchronous=FULL");
  // Keyed by the output alone: it is one coin whichever contract names it.
  db.exec(`
    CREATE TABLE IF NOT EXISTS protocol_spends (
      position_txid TEXT    NOT NULL,
      position_vout INTEGER NOT NULL,
      contract_id   TEXT    NOT NULL,
      kind          TEXT    NOT NULL,
      spend_txid    TEXT    NOT NULL,
      signed_at     INTEGER NOT NULL,
      is_public     INTEGER NOT NULL,
      signature     BLOB,
      PRIMARY KEY (position_txid, position_vout)
    )
  `);
  const put = db.prepare<void, [string, number, string, string, string, number, number]>(
    `INSERT OR REPLACE INTO protocol_spends
       (position_txid, position_vout, contract_id, kind, spend_txid, signed_at, is_public, signature)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
  );
  const read = db.query<
    { kind: string; spend_txid: string; is_public: number; signature: Uint8Array | null },
    [string, number]
  >("SELECT kind, spend_txid, is_public, signature FROM protocol_spends WHERE position_txid = ? AND position_vout = ?");
  const save = db.prepare<void, [Uint8Array, string, number, string, string]>(
    `UPDATE protocol_spends SET signature = ?
     WHERE position_txid = ? AND position_vout = ? AND kind = ? AND spend_txid = ?`,
  );
  const publish = db.prepare<void, [string, number, string, string]>(
    `UPDATE protocol_spends SET is_public = 1
     WHERE position_txid = ? AND position_vout = ? AND kind = ? AND spend_txid = ?`,
  );

  const claim = db.transaction(({ contractId, txid, vout, kind, spendTxid }: ProtocolSpend) => {
    const row = read.get(txid, vout);
    if (row?.kind === kind && row.spend_txid === spendTxid) {
      return row.signature ? Buffer.from(row.signature) : null;
    }
    const sameRelease = row?.kind === "release" && kind === "release";
    if (row?.is_public && !sameRelease) {
      throw new ConflictingProtocolSpend(
        `the protocol already signed ${row.kind} ${row.spend_txid} for output ${txid}:${vout} - refusing to sign ${kind} ${spendTxid}`,
      );
    }
    put.run(txid, vout, contractId, kind, spendTxid, Date.now(), kind === "release" ? 1 : 0);
    return null;
  });
  const assertHeld = (changes: number, { txid, vout, kind, spendTxid }: ProtocolSpend) => {
    if (changes !== 1) {
      throw new ConflictingProtocolSpend(`output ${txid}:${vout} is no longer claimed for ${kind} ${spendTxid}`);
    }
  };

  return {
    claimSpend: (spend) => claim.immediate(spend),
    saveSignature: (spend, signature) =>
      assertHeld(save.run(signature, spend.txid, spend.vout, spend.kind, spend.spendTxid).changes, spend),
    markPublic: (spend) => assertHeld(publish.run(spend.txid, spend.vout, spend.kind, spend.spendTxid).changes, spend),
  };
}

let shared: ProtocolSpendGuard | undefined;

/** The relayer's guard, in the watcher's database, opened on first use. */
export function spendGuard(): ProtocolSpendGuard {
  return (shared ??= openSpendGuard(watcherDbPath()));
}
