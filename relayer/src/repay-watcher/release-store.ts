/// <reference types="bun-types" />
/**
 * The repay watcher's durable state: its RPC events cursor and the releases
 * still owed to borrowers who repaid in full.
 *
 * Each contract has its own cursor. After a redeploy the new contract is read
 * from its deployment ledger: continuing from where the previous one stopped
 * would skip every repayment made before the relayer moved to it.
 *
 * Both live in one database, because they must move together. A `repay_full`
 * is recorded in the same transaction that advances the cursor, so a crash
 * can neither skip a repayment nor lose track of one. Publishing happens
 * afterwards, from the table, so a release that keeps failing holds only its
 * own row and never the cursor. Otherwise one bad position would stop every
 * later repayment, and past RPC retention those would be gone.
 *
 * A row leaves the table only when the contract shows the release. Rows are
 * keyed by the position's collateral outpoint, so two outputs of one Bitcoin
 * transaction are owed, retried and removed independently.
 */
import { Database } from "bun:sqlite";
import path from "path";
import fs from "fs";
import { assertValidCursor } from "../rpc-cursor.js";

/** First retry delay. It doubles on each attempt, up to `MAX_RETRY_DELAY_MS`. */
const BASE_RETRY_DELAY_MS = 30_000;
const MAX_RETRY_DELAY_MS = 60 * 60_000;
/** Past this a row stops retrying and shows as stuck. About 20 hours of attempts. */
export const MAX_RELEASE_ATTEMPTS = 24;

export function releaseRetryDelayMs(attempts: number): number {
  const exponent = Math.min(attempts - 1, 20);
  return Math.min(BASE_RETRY_DELAY_MS * 2 ** exponent, MAX_RETRY_DELAY_MS);
}

/** A repaid position owed a release: its collateral outpoint as the `repay_full` event gave it. */
export interface RepaidPosition {
  /** Position txid in internal byte order, hex. */
  txid: string;
  /** Null when the event carried no output index (a contract that keyed positions by txid). */
  vout: number | null;
}

// How a row with no output index is stored: the column is part of the primary
// key, where SQLite treats every NULL as distinct. Never an output to sign for.
const NO_VOUT = -1;
const stored = (vout: number | null): number => vout ?? NO_VOUT;

export interface PendingRelease extends RepaidPosition {
  firstSeenAt: number;
  attempts: number;
  lastError: string | null;
}

export interface ReleaseSummary {
  pending: number;
  /** Milliseconds since the epoch, or null with nothing pending. */
  oldestPendingAt: number | null;
  /** Rows that used up their attempts and need an operator. */
  stuck: number;
}

export interface ReleaseStore {
  readCursor(contractId: string): string | null;
  writeCursor(contractId: string, cursor: string): void;
  /** Records `repaid` and advances the cursor, atomically. */
  recordBatch(contractId: string, repaid: RepaidPosition[], cursor: string, now: number): void;
  /** Rows ready to retry, oldest first. */
  due(contractId: string, now: number, limit?: number): PendingRelease[];
  markFailed(contractId: string, position: RepaidPosition, error: string, now: number): void;
  remove(contractId: string, position: RepaidPosition): void;
  summary(contractId: string): ReleaseSummary;
}

export function openReleaseStore(dbPath: string): ReleaseStore {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const db = new Database(dbPath, { create: true });
  db.exec("PRAGMA journal_mode=WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS watcher_cursors (
      contract_id TEXT PRIMARY KEY,
      cursor      TEXT NOT NULL
    )
  `);
  // The single cursor of older builds does not say which contract it followed.
  db.exec("DROP TABLE IF EXISTS watcher_cursor");
  // The default keeps a rolled-back build, whose insert names no output, from
  // losing the row to OR IGNORE while it advances the cursor.
  const createReleases = (table: string) =>
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${table} (
        contract_id   TEXT    NOT NULL,
        txid          TEXT    NOT NULL,
        vout          INTEGER NOT NULL DEFAULT ${NO_VOUT},
        first_seen_at INTEGER NOT NULL,
        attempts      INTEGER NOT NULL DEFAULT 0,
        next_attempt  INTEGER NOT NULL,
        last_error    TEXT,
        PRIMARY KEY (contract_id, txid, vout)
      )
    `);
  createReleases("pending_releases");
  // Rows of a table keyed by (contract_id, txid) name no output: they stay
  // visible and are never co-signed.
  const columns = db.query<{ name: string }, []>("PRAGMA table_info(pending_releases)").all();
  if (!columns.some((c) => c.name === "vout")) {
    db.transaction(() => {
      createReleases("pending_releases_by_outpoint");
      db.exec(`
        INSERT INTO pending_releases_by_outpoint
          (contract_id, txid, vout, first_seen_at, attempts, next_attempt, last_error)
        SELECT contract_id, txid, ${NO_VOUT}, first_seen_at, attempts, next_attempt, last_error FROM pending_releases
      `);
      db.exec("DROP TABLE pending_releases");
      db.exec("ALTER TABLE pending_releases_by_outpoint RENAME TO pending_releases");
    })();
  }

  const readCursorQuery = db.query<{ cursor: string }, [string]>(
    "SELECT cursor FROM watcher_cursors WHERE contract_id = ?",
  );
  const writeCursorStmt = db.prepare<void, [string, string]>(
    "INSERT INTO watcher_cursors (contract_id, cursor) VALUES (?, ?) " +
      "ON CONFLICT(contract_id) DO UPDATE SET cursor = excluded.cursor",
  );
  const insertStmt = db.prepare<void, [string, string, number, number, number]>(
    `INSERT OR IGNORE INTO pending_releases (contract_id, txid, vout, first_seen_at, next_attempt)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const dueQuery = db.query<PendingRelease & { vout: number }, [string, number, number, number]>(
    `SELECT txid, vout, first_seen_at AS firstSeenAt, attempts, last_error AS lastError
     FROM pending_releases
     WHERE contract_id = ? AND next_attempt <= ? AND attempts < ?
     ORDER BY first_seen_at, txid, vout LIMIT ?`,
  );
  const failStmt = db.prepare<void, [string, number, string, string, number]>(
    `UPDATE pending_releases SET attempts = attempts + 1, last_error = ?, next_attempt = ?
     WHERE contract_id = ? AND txid = ? AND vout = ?`,
  );
  const attemptsQuery = db.query<{ attempts: number }, [string, string, number]>(
    "SELECT attempts FROM pending_releases WHERE contract_id = ? AND txid = ? AND vout = ?",
  );
  const removeStmt = db.prepare<void, [string, string, number]>(
    "DELETE FROM pending_releases WHERE contract_id = ? AND txid = ? AND vout = ?",
  );
  const summaryQuery = db.query<
    { pending: number; oldestPendingAt: number | null; stuck: number | null },
    [number, string]
  >(
    `SELECT COUNT(*) AS pending, MIN(first_seen_at) AS oldestPendingAt,
            SUM(attempts >= ?) AS stuck
     FROM pending_releases WHERE contract_id = ?`,
  );

  const writeCursor = (contractId: string, cursor: string) => {
    // Rejected here rather than at the next poll: a malformed cursor stalls
    // the watcher silently, and the RPC's own error message points at ledger
    // ranges instead of at the cursor. See ../rpc-cursor.ts.
    assertValidCursor(cursor);
    writeCursorStmt.run(contractId, cursor);
  };
  const recordBatch = db.transaction(
    (contractId: string, repaid: RepaidPosition[], cursor: string, now: number) => {
      for (const { txid, vout } of repaid) insertStmt.run(contractId, txid, stored(vout), now, now);
      writeCursor(contractId, cursor);
    },
  );

  return {
    readCursor: (contractId) => readCursorQuery.get(contractId)?.cursor ?? null,
    writeCursor,
    recordBatch: (contractId, repaid, cursor, now) => {
      recordBatch(contractId, repaid, cursor, now);
    },
    due: (contractId, now, limit = 10) =>
      dueQuery
        .all(contractId, now, MAX_RELEASE_ATTEMPTS, limit)
        .map((row) => ({ ...row, vout: row.vout === NO_VOUT ? null : row.vout })),
    markFailed: (contractId, { txid, vout }, error, now) => {
      const attempts = (attemptsQuery.get(contractId, txid, stored(vout))?.attempts ?? 0) + 1;
      failStmt.run(error, now + releaseRetryDelayMs(attempts), contractId, txid, stored(vout));
    },
    remove: (contractId, { txid, vout }) => {
      removeStmt.run(contractId, txid, stored(vout));
    },
    summary: (contractId) => {
      const row = summaryQuery.get(MAX_RELEASE_ATTEMPTS, contractId);
      return {
        pending: row?.pending ?? 0,
        oldestPendingAt: row?.oldestPendingAt ?? null,
        stuck: row?.stuck ?? 0,
      };
    },
  };
}

export const watcherDbPath = () =>
  process.env["WATCHER_SQLITE_PATH"] ?? path.join(process.cwd(), "data", "watcher.db");

let shared: ReleaseStore | undefined;

/** The relayer's store, opened on first use. */
export function releaseStore(): ReleaseStore {
  return (shared ??= openReleaseStore(watcherDbPath()));
}
