/// <reference types="bun-types" />
/**
 * The co-signer's durable state: its RPC events cursor, one per contract, and
 * the open liquidations still without a co-signature. It works as
 * ../repay-watcher/release-store.ts does and shares its database file: events
 * are recorded in the transaction that advances the cursor, and signing
 * happens afterwards from the table.
 */
import { Database } from "bun:sqlite";
import fs from "fs";
import path from "path";
import { MAX_RELEASE_ATTEMPTS, releaseRetryDelayMs, watcherDbPath } from "../repay-watcher/release-store.js";
import { assertValidCursor } from "../rpc-cursor.js";

/** A collateral outpoint, txid in internal byte order, hex. */
export interface RungPosition {
  txid: string;
  vout: number;
}

export type RungEvent =
  | (RungPosition & { name: "liquidation_opened"; rung: number })
  | (RungPosition & { name: "liquidation_refunded" });

export interface PendingRung extends RungPosition {
  rung: number;
  attempts: number;
  lastError: string | null;
}

export interface RungSummary {
  pending: number;
  /** Rows that used up their attempts and need an operator. */
  failed: number;
}

export interface RungStore {
  readCursor(contractId: string): string | null;
  /** Applies `events` in order and advances the cursor, atomically. */
  recordBatch(contractId: string, events: RungEvent[], cursor: string, now: number): void;
  /** Rows ready to try, oldest first. */
  due(contractId: string, now: number, limit?: number): PendingRung[];
  markFailed(contractId: string, position: RungPosition, error: string, now: number): void;
  remove(contractId: string, position: RungPosition): void;
  summary(contractId: string): RungSummary;
}

export function openRungStore(dbPath: string): RungStore {
  if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath, { create: true });
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("CREATE TABLE IF NOT EXISTS rung_cursors (contract_id TEXT PRIMARY KEY, cursor TEXT NOT NULL)");
  db.exec(`
    CREATE TABLE IF NOT EXISTS pending_rungs (
      contract_id   TEXT    NOT NULL,
      txid          TEXT    NOT NULL,
      vout          INTEGER NOT NULL,
      rung          INTEGER NOT NULL,
      first_seen_at INTEGER NOT NULL,
      attempts      INTEGER NOT NULL DEFAULT 0,
      next_attempt  INTEGER NOT NULL,
      last_error    TEXT,
      PRIMARY KEY (contract_id, txid, vout)
    )
  `);

  const readCursorQuery = db.query<{ cursor: string }, [string]>("SELECT cursor FROM rung_cursors WHERE contract_id = ?");
  const writeCursorStmt = db.prepare<void, [string, string]>(
    "INSERT INTO rung_cursors (contract_id, cursor) VALUES (?, ?) ON CONFLICT(contract_id) DO UPDATE SET cursor = excluded.cursor",
  );
  const removeStmt = db.prepare<void, [string, string, number]>(
    "DELETE FROM pending_rungs WHERE contract_id = ? AND txid = ? AND vout = ?",
  );
  const insertStmt = db.prepare<void, [string, string, number, number, number, number]>(
    "INSERT INTO pending_rungs (contract_id, txid, vout, rung, first_seen_at, next_attempt) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const dueQuery = db.query<PendingRung, [string, number, number, number]>(
    `SELECT txid, vout, rung, attempts, last_error AS lastError FROM pending_rungs
     WHERE contract_id = ? AND next_attempt <= ? AND attempts < ?
     ORDER BY first_seen_at, txid, vout LIMIT ?`,
  );
  const attemptsQuery = db.query<{ attempts: number }, [string, string, number]>(
    "SELECT attempts FROM pending_rungs WHERE contract_id = ? AND txid = ? AND vout = ?",
  );
  const failStmt = db.prepare<void, [string, number, string, string, number]>(
    `UPDATE pending_rungs SET attempts = attempts + 1, last_error = ?, next_attempt = ?
     WHERE contract_id = ? AND txid = ? AND vout = ?`,
  );
  const summaryQuery = db.query<{ pending: number; failed: number | null }, [number, string]>(
    "SELECT COUNT(*) AS pending, SUM(attempts >= ?) AS failed FROM pending_rungs WHERE contract_id = ?",
  );

  const recordBatch = db.transaction((contractId: string, events: RungEvent[], cursor: string, now: number) => {
    for (const event of events) {
      // A refund ends the liquidation, and one opened later replaces the row.
      removeStmt.run(contractId, event.txid, event.vout);
      if (event.name === "liquidation_opened") insertStmt.run(contractId, event.txid, event.vout, event.rung, now, now);
    }
    assertValidCursor(cursor);
    writeCursorStmt.run(contractId, cursor);
  });

  return {
    readCursor: (contractId) => readCursorQuery.get(contractId)?.cursor ?? null,
    recordBatch: (contractId, events, cursor, now) => {
      recordBatch(contractId, events, cursor, now);
    },
    due: (contractId, now, limit = 10) => dueQuery.all(contractId, now, MAX_RELEASE_ATTEMPTS, limit),
    markFailed: (contractId, { txid, vout }, error, now) => {
      const attempts = (attemptsQuery.get(contractId, txid, vout)?.attempts ?? 0) + 1;
      failStmt.run(error, now + releaseRetryDelayMs(attempts), contractId, txid, vout);
    },
    remove: (contractId, { txid, vout }) => {
      removeStmt.run(contractId, txid, vout);
    },
    summary: (contractId) => {
      const row = summaryQuery.get(MAX_RELEASE_ATTEMPTS, contractId);
      return { pending: row?.pending ?? 0, failed: row?.failed ?? 0 };
    },
  };
}

let shared: RungStore | undefined;

/** The relayer's store, opened on first use. */
export function rungStore(): RungStore {
  return (shared ??= openRungStore(watcherDbPath()));
}
