import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { FindingSource, Severity } from "./checks/types.ts";
import type { Outpoint } from "./outpoint.ts";

/**
 * Durable state in one SQLite file: the writz-lend event cursor, recorded
 * event gaps, open findings with what was last alerted, the deposits W9
 * verifies with the block each was found in, the recent activity W10
 * measures, the headers W5 has checked and the canonical hashes W6 last
 * saw. A restart resumes from here, so it neither replays alerts nor skips
 * events. W8 keeps the planned changes it matched, the ledgers of
 * configuration events and the last configuration entry hashes; W11 what it
 * last found for each position's collateral; W12 each position's timelock
 * height, the write-offs it sent, the fees its key signed for over the
 * last day, each position's failed sends and the run of failed sends; W14
 * the liquidations it follows. Every record of a position is keyed by its
 * outpoint, since two outputs of one transaction are two positions. In pause
 * mode the guardian keeps every incident it paused for, so a restart never
 * pauses twice for one.
 */

export interface StoredCursor {
  /** Opaque RPC paging cursor to continue from. */
  cursor: string;
  /** Latest ledger covered by that cursor. */
  ledger: number;
}

export interface EventGap {
  fromLedger: number;
  toLedger: number;
}

export interface OpenFinding {
  source: FindingSource;
  key: string;
  severity: Severity;
  fingerprint: string;
  summary: string;
  /** JSON of the finding's values and sources. */
  payload: string;
  firstSeen: number;
  lastSeen: number;
  /** When it was last delivered to the alert sink, or `null` while undelivered. */
  lastAlerted: number | null;
}

interface FindingRow {
  source: string;
  key: string;
  severity: string;
  fingerprint: string;
  summary: string;
  payload: string;
  first_seen: number;
  last_seen: number;
  last_alerted: number | null;
}

export type IncidentStatus = "pending" | "sent";

/**
 * A critical finding the guardian pauses writz-lend for: one per open
 * finding, identified by its check, key and the time it was first seen. A
 * finding that resolves and opens again is a new incident.
 */
export interface Incident {
  source: FindingSource;
  key: string;
  firstSeen: number;
  summary: string;
  status: IncidentStatus;
  /** Hash of the `guardian_pause` transaction, once sent. */
  transaction: string | null;
  settledAt: number | null;
  /** Whether the guardian's notice of the settlement has been handed to the runner. */
  announced: boolean;
}

interface IncidentRow {
  source: string;
  key: string;
  first_seen: number;
  summary: string;
  status: string;
  tx_hash: string | null;
  settled_at: number | null;
  announced: number;
}

export type DepositVerdict = "pending" | "clean" | "failed";

/** A writz-lend deposit W9 has seen. */
export interface DepositRecord extends Outpoint {
  eventId: string;
  ledger: number;
  /** Close time of the deposit's ledger. */
  closedAtMs: number;
  /** From the position, once read. */
  depositor: string | null;
  verdict: DepositVerdict;
  /** JSON of the last failure while `failed`. */
  failure: string | null;
  /** When a verification of it last ran, `null` before the first. */
  lastCheckedMs: number | null;
}

/** The block W9 found a clean deposit in. */
export interface DepositBlock extends Outpoint {
  blockHash: string;
  height: number;
}

/** What W11 last found for a position's collateral. */
export interface CollateralRecord {
  /**
   * `Closed` or `Liquidated` once the position is read so, or `Defaulted`
   * once its time lock is reached: it is not watched again.
   */
  finalStatus: string | null;
  /** JSON of the finding while the collateral is spent and the loan open. */
  failure: string | null;
  lastCheckedMs: number | null;
}

/** What W12 keeps about a position: its timelock height, fixed for its life, once read. */
export interface LoanRecord extends Outpoint {
  timelockHeight: number | null;
  /** `Closed`, `Liquidated` or `Defaulted` once read so: it is not read again. */
  finalStatus: string | null;
  /** Read as `Liquidating` the last time. */
  liquidating: boolean;
}

/** A `write_off` transaction W12 sent and saw confirmed. */
export interface WriteOffRecord extends Outpoint {
  transaction: string;
  sentAt: number;
}

/** A position whose write-off failed after its envelope was signed: retried no sooner than `nextAttemptMs`. */
export interface WriteOffBackoff {
  failures: number;
  nextAttemptMs: number;
}

/** A header W5 has compared with the sources. */
export interface CheckedHeader {
  hash: string;
  height: number;
  /** JSON of the finding while its chainwork is wrong, `null` when it was right or could not be judged. */
  failure: string | null;
}

/** A `borrow` or `deposit` of writz-lend, kept for W10's rolling windows. */
export interface ActivityRecord extends Outpoint {
  eventId: string;
  kind: "borrow" | "deposit";
  /** USDC stroops borrowed; 0 for a deposit. */
  amount: bigint;
  atMs: number;
}

interface DepositRow {
  txid: string;
  vout: number;
  event_id: string;
  ledger: number;
  closed_at_ms: number;
  depositor: string | null;
  verdict: string;
  failure: string | null;
  last_checked_ms: number | null;
}

const LEND_CURSOR = "writz-lend.events";
/** The writz-lend a state file belongs to. */
const OWNER_MARKER = "writz-lend";
/**
 * Version of the tables below, kept in the file as `user_version`. Raise it
 * with any change that makes an older file unreadable: a file of another
 * version is refused, never read as if it were this one. Files written before
 * versions were kept read as 0, and followed one position per transaction.
 */
const SCHEMA_VERSION = 1;

/** Refuse a state file of another schema version. Opened read-only, so a refused file is left exactly as it was. */
function checkSchemaVersion(file: string): void {
  const db = new Database(file, { readonly: true });
  try {
    const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
    const empty = db.query("SELECT 1 FROM sqlite_master LIMIT 1").get() === null;
    if (version === SCHEMA_VERSION || (version === 0 && empty)) return;
    throw new Error(
      `state file ${file} has schema version ${version}, and this watchtower reads only version ${SCHEMA_VERSION}` +
        (version === 0 ? ": it was written by a watchtower that followed one position per Bitcoin transaction" : "") +
        ". It was left as it is. Start with a new state file (WATCHTOWER_STATE_PATH) and WATCHTOWER_START_LEDGER set to the ledger writz-lend was deployed in",
    );
  } finally {
    db.close();
  }
}

export class StateStore {
  private readonly db: Database;

  constructor(file: string) {
    if (file !== ":memory:") {
      mkdirSync(path.dirname(file), { recursive: true });
      if (existsSync(file)) checkSchemaVersion(file);
    }
    this.db = new Database(file, { create: true, strict: true });
    this.db.exec("PRAGMA journal_mode = WAL");
    // In one transaction with its version: a file is never left with tables and no version.
    this.db.transaction(() => this.db.exec(`
      CREATE TABLE IF NOT EXISTS cursors (
        name TEXT PRIMARY KEY,
        cursor TEXT NOT NULL,
        ledger INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS event_gaps (
        from_ledger INTEGER NOT NULL,
        to_ledger INTEGER NOT NULL,
        detected_at INTEGER NOT NULL,
        PRIMARY KEY (from_ledger, to_ledger)
      );
      CREATE TABLE IF NOT EXISTS findings (
        source TEXT NOT NULL,
        key TEXT NOT NULL,
        severity TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload TEXT NOT NULL,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        last_alerted INTEGER,
        PRIMARY KEY (source, key)
      );
      CREATE TABLE IF NOT EXISTS deposits (
        txid TEXT NOT NULL,
        vout INTEGER NOT NULL,
        event_id TEXT NOT NULL UNIQUE,
        ledger INTEGER NOT NULL,
        closed_at_ms INTEGER NOT NULL,
        depositor TEXT,
        verdict TEXT NOT NULL,
        failure TEXT,
        last_checked_ms INTEGER,
        PRIMARY KEY (txid, vout)
      );
      CREATE TABLE IF NOT EXISTS lend_activity (
        event_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        txid TEXT NOT NULL,
        vout INTEGER NOT NULL,
        amount TEXT NOT NULL,
        at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS markers (
        name TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deposit_blocks (
        txid TEXT NOT NULL,
        vout INTEGER NOT NULL,
        block_hash TEXT NOT NULL,
        height INTEGER NOT NULL,
        PRIMARY KEY (txid, vout)
      );
      CREATE TABLE IF NOT EXISTS checked_headers (
        hash TEXT PRIMARY KEY,
        height INTEGER NOT NULL,
        failure TEXT
      );
      CREATE TABLE IF NOT EXISTS canonical_seen (
        height INTEGER PRIMARY KEY,
        hash TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS text_markers (
        name TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS planned_matches (
        entry_id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS config_event_ledgers (
        contract_id TEXT NOT NULL,
        ledger INTEGER NOT NULL,
        PRIMARY KEY (contract_id, ledger)
      );
      CREATE TABLE IF NOT EXISTS collateral (
        txid TEXT NOT NULL,
        vout INTEGER NOT NULL,
        final_status TEXT,
        failure TEXT,
        last_checked_ms INTEGER,
        PRIMARY KEY (txid, vout)
      );
      CREATE TABLE IF NOT EXISTS loans (
        txid TEXT NOT NULL,
        vout INTEGER NOT NULL,
        timelock_height INTEGER,
        final_status TEXT,
        liquidating INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (txid, vout)
      );
      CREATE TABLE IF NOT EXISTS liquidations (
        txid TEXT NOT NULL,
        vout INTEGER NOT NULL,
        opened_tip INTEGER NOT NULL,
        ledger INTEGER NOT NULL,
        PRIMARY KEY (txid, vout)
      );
      CREATE TABLE IF NOT EXISTS write_offs (
        txid TEXT NOT NULL,
        vout INTEGER NOT NULL,
        tx_hash TEXT NOT NULL,
        sent_at INTEGER NOT NULL,
        PRIMARY KEY (txid, vout)
      );
      CREATE TABLE IF NOT EXISTS write_off_fees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at_ms INTEGER NOT NULL,
        fee_stroops INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS write_off_backoff (
        txid TEXT NOT NULL,
        vout INTEGER NOT NULL,
        failures INTEGER NOT NULL,
        next_attempt_ms INTEGER NOT NULL,
        PRIMARY KEY (txid, vout)
      );
      CREATE TABLE IF NOT EXISTS guardian_incidents (
        source TEXT NOT NULL,
        key TEXT NOT NULL,
        first_seen INTEGER NOT NULL,
        summary TEXT NOT NULL,
        recorded_at INTEGER NOT NULL,
        status TEXT NOT NULL,
        tx_hash TEXT,
        settled_at INTEGER,
        announced INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (source, key, first_seen)
      );
      PRAGMA user_version = ${SCHEMA_VERSION};
    `))();
  }

  /**
   * Tie the file to one writz-lend, on its first start, and refuse it for any
   * other: its cursor would skip what happened on the new contract before the
   * change, and its deposits and loans are not that contract's. bitcoin-spv
   * may change, since an admin can point the same writz-lend at another one.
   */
  claim(writzLendId: string): void {
    const owner = this.textMarker(OWNER_MARKER);
    if (owner === null) this.setTextMarker(OWNER_MARKER, writzLendId);
    else if (owner !== writzLendId) {
      throw new Error(`the state file belongs to writz-lend ${owner}, not ${writzLendId}: start the watchtower with a new one (WATCHTOWER_STATE_PATH)`);
    }
  }

  lendCursor(): StoredCursor | null {
    const row = this.db.query<{ cursor: string; ledger: number }, [string]>("SELECT cursor, ledger FROM cursors WHERE name = ?").get(LEND_CURSOR);
    return row ? { cursor: row.cursor, ledger: row.ledger } : null;
  }

  setLendCursor(c: StoredCursor, now: number): void {
    this.db
      .query("INSERT INTO cursors (name, cursor, ledger, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET cursor = excluded.cursor, ledger = excluded.ledger, updated_at = excluded.updated_at")
      .run(LEND_CURSOR, c.cursor, c.ledger, now);
  }

  eventGaps(): EventGap[] {
    return this.db
      .query<{ from_ledger: number; to_ledger: number }, []>("SELECT from_ledger, to_ledger FROM event_gaps ORDER BY from_ledger")
      .all()
      .map((r) => ({ fromLedger: r.from_ledger, toLedger: r.to_ledger }));
  }

  addEventGap(gap: EventGap, now: number): void {
    this.db.query("INSERT OR IGNORE INTO event_gaps (from_ledger, to_ledger, detected_at) VALUES (?, ?, ?)").run(gap.fromLedger, gap.toLedger, now);
  }

  openFindings(source?: FindingSource): OpenFinding[] {
    const rows =
      source === undefined
        ? this.db.query<FindingRow, []>("SELECT * FROM findings ORDER BY source, key").all()
        : this.db.query<FindingRow, [string]>("SELECT * FROM findings WHERE source = ? ORDER BY key").all(source);
    return rows.map((r) => ({
      source: r.source as FindingSource,
      key: r.key,
      severity: r.severity as Severity,
      fingerprint: r.fingerprint,
      summary: r.summary,
      payload: r.payload,
      firstSeen: r.first_seen,
      lastSeen: r.last_seen,
      lastAlerted: r.last_alerted,
    }));
  }

  upsertFinding(f: OpenFinding): void {
    this.db
      .query(
        `INSERT INTO findings (source, key, severity, fingerprint, summary, payload, first_seen, last_seen, last_alerted)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (source, key) DO UPDATE SET severity = excluded.severity, fingerprint = excluded.fingerprint,
           summary = excluded.summary, payload = excluded.payload, last_seen = excluded.last_seen, last_alerted = excluded.last_alerted`,
      )
      .run(f.source, f.key, f.severity, f.fingerprint, f.summary, f.payload, f.firstSeen, f.lastSeen, f.lastAlerted);
  }

  closeFinding(source: FindingSource, key: string): void {
    this.db.query("DELETE FROM findings WHERE source = ? AND key = ?").run(source, key);
  }

  /** Record a deposit once; one already recorded is left as it is. */
  recordDeposit(d: Outpoint & { eventId: string; ledger: number; closedAtMs: number }): void {
    this.db
      .query("INSERT OR IGNORE INTO deposits (txid, vout, event_id, ledger, closed_at_ms, depositor, verdict, failure, last_checked_ms) VALUES (?, ?, ?, ?, ?, NULL, 'pending', NULL, NULL)")
      .run(d.txid, d.vout, d.eventId, d.ledger, d.closedAtMs);
  }

  /** Store the outcome of a verification. A clean one goes through `recordCleanDeposit`, with its block. */
  updateDeposit(d: DepositRecord): void {
    this.db
      .query("UPDATE deposits SET depositor = ?, verdict = ?, failure = ?, last_checked_ms = ? WHERE txid = ? AND vout = ?")
      .run(d.depositor, d.verdict, d.failure, d.lastCheckedMs, d.txid, d.vout);
  }

  /** Store a deposit as clean with the block it was found in, both or neither: W6 and W11 cannot watch a clean deposit without its block. */
  recordCleanDeposit(d: DepositRecord, block: { blockHash: string; height: number }): void {
    this.db.transaction(() => {
      this.updateDeposit({ ...d, verdict: "clean", failure: null });
      this.db
        .query("INSERT INTO deposit_blocks (txid, vout, block_hash, height) VALUES (?, ?, ?, ?) ON CONFLICT (txid, vout) DO UPDATE SET block_hash = excluded.block_hash, height = excluded.height")
        .run(d.txid, d.vout, block.blockHash, block.height);
    })();
  }

  deposit(o: Outpoint): DepositRecord | null {
    const row = this.db.query<DepositRow, [string, number]>("SELECT * FROM deposits WHERE txid = ? AND vout = ?").get(o.txid, o.vout);
    return row ? depositRecord(row) : null;
  }

  /** Deposits with a verdict, oldest deposit first. */
  deposits(verdict: DepositVerdict): DepositRecord[] {
    return this.db.query<DepositRow, [string]>("SELECT * FROM deposits WHERE verdict = ? ORDER BY ledger, event_id").all(verdict).map(depositRecord);
  }

  /** Deposits with a verdict, least recently verified first (never verified before any). */
  depositsByLastCheck(verdict: DepositVerdict, limit: number): DepositRecord[] {
    return this.db
      .query<DepositRow, [string, number]>("SELECT * FROM deposits WHERE verdict = ? ORDER BY COALESCE(last_checked_ms, -1), ledger, event_id LIMIT ?")
      .all(verdict, limit)
      .map(depositRecord);
  }

  /** Deposits W9 last found in one of these blocks, oldest deposit first. */
  depositsInBlocks(blockHashes: readonly string[]): DepositBlock[] {
    if (blockHashes.length === 0) return [];
    return this.db
      .query<{ txid: string; vout: number; block_hash: string; height: number }, string[]>(
        `SELECT b.* FROM deposit_blocks b JOIN deposits d USING (txid, vout) WHERE b.block_hash IN (${blockHashes.map(() => "?").join(", ")}) ORDER BY d.ledger, d.event_id`,
      )
      .all(...blockHashes)
      .map((r) => ({ txid: r.txid, vout: r.vout, blockHash: r.block_hash, height: r.height }));
  }

  /** Send deposits back to W9: their verdict is pending again until it re-verifies them. */
  markDepositsPending(deposits: readonly Outpoint[]): void {
    const q = this.db.query("UPDATE deposits SET verdict = 'pending' WHERE txid = ? AND vout = ?");
    this.db.transaction(() => deposits.forEach((d) => q.run(d.txid, d.vout)))();
  }

  checkedHeader(hash: string): CheckedHeader | null {
    return this.db.query<CheckedHeader, [string]>("SELECT hash, height, failure FROM checked_headers WHERE hash = ?").get(hash);
  }

  setCheckedHeader(h: CheckedHeader): void {
    this.db
      .query("INSERT INTO checked_headers (hash, height, failure) VALUES (?, ?, ?) ON CONFLICT (hash) DO UPDATE SET height = excluded.height, failure = excluded.failure")
      .run(h.hash, h.height, h.failure);
  }

  failedHeaders(): CheckedHeader[] {
    return this.db.query<CheckedHeader, []>("SELECT hash, height, failure FROM checked_headers WHERE failure IS NOT NULL ORDER BY height, hash").all();
  }

  pruneCheckedHeaders(belowHeight: number): void {
    this.db.query("DELETE FROM checked_headers WHERE height < ? AND failure IS NULL").run(belowHeight);
  }

  /** The canonical hashes W6 last saw, by height. */
  canonicalSeen(): Map<number, string> {
    return new Map(this.db.query<{ height: number; hash: string }, []>("SELECT height, hash FROM canonical_seen").all().map((r) => [r.height, r.hash]));
  }

  replaceCanonicalSeen(hashes: ReadonlyMap<number, string>): void {
    const insert = this.db.query("INSERT INTO canonical_seen (height, hash) VALUES (?, ?)");
    this.db.transaction(() => {
      this.db.exec("DELETE FROM canonical_seen");
      for (const [h, hash] of hashes) insert.run(h, hash);
    })();
  }

  textMarker(name: string): string | null {
    return this.db.query<{ value: string }, [string]>("SELECT value FROM text_markers WHERE name = ?").get(name)?.value ?? null;
  }

  setTextMarker(name: string, value: string | null): void {
    if (value === null) this.db.query("DELETE FROM text_markers WHERE name = ?").run(name);
    else this.db.query("INSERT INTO text_markers (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value").run(name, value);
  }

  /** The event a planned change was matched to, or `null` while unused. */
  plannedMatch(entryId: string): string | null {
    return this.db.query<{ event_id: string }, [string]>("SELECT event_id FROM planned_matches WHERE entry_id = ?").get(entryId)?.event_id ?? null;
  }

  /** Record that a planned change was used by an event; a used entry keeps its first event. */
  setPlannedMatch(entryId: string, eventId: string): void {
    this.db.query("INSERT OR IGNORE INTO planned_matches (entry_id, event_id) VALUES (?, ?)").run(entryId, eventId);
  }

  /** Record a ledger in which a contract emitted a configuration event. */
  addConfigEventLedger(contractId: string, ledger: number): void {
    this.db.query("INSERT OR IGNORE INTO config_event_ledgers (contract_id, ledger) VALUES (?, ?)").run(contractId, ledger);
  }

  hasConfigEventLedger(contractId: string, ledger: number): boolean {
    return this.db.query("SELECT 1 FROM config_event_ledgers WHERE contract_id = ? AND ledger = ?").get(contractId, ledger) !== null;
  }

  pruneConfigEventLedgers(contractId: string, belowLedger: number): void {
    this.db.query("DELETE FROM config_event_ledgers WHERE contract_id = ? AND ledger < ?").run(contractId, belowLedger);
  }

  /**
   * Clean deposits W11 watches, with their block: those not known to be
   * closed, liquidated, or written off with the time lock reached, least
   * recently checked first.
   */
  watchedCollateral(limit: number): (DepositBlock & CollateralRecord)[] {
    return this.db
      .query<{ txid: string; vout: number; block_hash: string; height: number; failure: string | null; last_checked_ms: number | null }, [number]>(
        `SELECT b.txid, b.vout, b.block_hash, b.height, c.failure, c.last_checked_ms
         FROM deposit_blocks b JOIN deposits d USING (txid, vout) LEFT JOIN collateral c USING (txid, vout)
         WHERE d.verdict = 'clean' AND c.final_status IS NULL
         ORDER BY COALESCE(c.last_checked_ms, -1), d.ledger, d.event_id LIMIT ?`,
      )
      .all(limit)
      .map((r) => ({ txid: r.txid, vout: r.vout, blockHash: r.block_hash, height: r.height, finalStatus: null, failure: r.failure, lastCheckedMs: r.last_checked_ms }));
  }

  setCollateral(c: CollateralRecord & Outpoint): void {
    this.db
      .query(
        "INSERT INTO collateral (txid, vout, final_status, failure, last_checked_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT (txid, vout) DO UPDATE SET final_status = excluded.final_status, failure = excluded.failure, last_checked_ms = excluded.last_checked_ms",
      )
      .run(c.txid, c.vout, c.finalStatus, c.failure, c.lastCheckedMs);
  }

  /**
   * Spent-collateral findings still open, for positions not known to be
   * closed, liquidated, or written off with the time lock reached, whose
   * deposit W9 has not found failed (that is its own finding).
   */
  collateralFailures(): string[] {
    return this.db
      .query<{ failure: string }, []>(
        "SELECT c.failure FROM collateral c JOIN deposits d USING (txid, vout) WHERE c.failure IS NOT NULL AND c.final_status IS NULL AND d.verdict != 'failed' ORDER BY c.txid, c.vout",
      )
      .all()
      .map((r) => r.failure);
  }

  /**
   * Every position W12 still follows: each deposit recorded, whatever its
   * W9 verdict, not yet read as closed, liquidated or written off, oldest
   * deposit first, with what the last read found.
   */
  openLoans(): LoanRecord[] {
    return this.db
      .query<{ txid: string; vout: number; timelock_height: number | null; final_status: string | null; liquidating: number | null }, []>(
        "SELECT d.txid, d.vout, l.timelock_height, l.final_status, l.liquidating FROM deposits d LEFT JOIN loans l USING (txid, vout) WHERE l.final_status IS NULL ORDER BY d.ledger, d.event_id",
      )
      .all()
      .map((r) => ({ txid: r.txid, vout: r.vout, timelockHeight: r.timelock_height, finalStatus: r.final_status, liquidating: r.liquidating === 1 }));
  }

  setLoan(l: LoanRecord): void {
    this.db
      .query("INSERT INTO loans (txid, vout, timelock_height, final_status, liquidating) VALUES (?, ?, ?, ?, ?) ON CONFLICT (txid, vout) DO UPDATE SET timelock_height = excluded.timelock_height, final_status = excluded.final_status, liquidating = excluded.liquidating")
      .run(l.txid, l.vout, l.timelockHeight, l.finalStatus, l.liquidating ? 1 : 0);
  }

  /** Record a liquidation that was opened; a later one of the same position replaces it. */
  recordLiquidation(l: Outpoint & { openedTip: number; ledger: number }): void {
    this.db
      .query(
        "INSERT INTO liquidations (txid, vout, opened_tip, ledger) VALUES (?, ?, ?, ?) ON CONFLICT (txid, vout) DO UPDATE SET opened_tip = excluded.opened_tip, ledger = excluded.ledger WHERE excluded.ledger > ledger",
      )
      .run(l.txid, l.vout, l.openedTip, l.ledger);
  }

  /** Liquidations recorded and not seen settled or refunded, oldest first, then positions W12 last read as being liquidated without a recorded event. */
  openLiquidations(): (Outpoint & { openedTip: number | null })[] {
    return this.db
      .query<{ txid: string; vout: number; opened_tip: number | null }, []>(
        `SELECT txid, vout, opened_tip, ledger FROM liquidations
         UNION ALL
         SELECT l.txid, l.vout, NULL, NULL FROM loans l
         WHERE l.liquidating = 1 AND NOT EXISTS (SELECT 1 FROM liquidations q WHERE q.txid = l.txid AND q.vout = l.vout)
         ORDER BY ledger NULLS LAST, txid, vout`,
      )
      .all()
      .map((r) => ({ txid: r.txid, vout: r.vout, openedTip: r.opened_tip }));
  }

  closeLiquidation(o: Outpoint): void {
    this.db.query("DELETE FROM liquidations WHERE txid = ? AND vout = ?").run(o.txid, o.vout);
  }

  /** Record a confirmed write-off; the first one recorded for a position is kept. */
  recordWriteOff(w: WriteOffRecord): void {
    this.db.query("INSERT OR IGNORE INTO write_offs (txid, vout, tx_hash, sent_at) VALUES (?, ?, ?, ?)").run(w.txid, w.vout, w.transaction, w.sentAt);
  }

  /** The confirmed write-off of a position, or `null` when none was recorded. */
  writeOff(o: Outpoint): WriteOffRecord | null {
    const row = this.db.query<{ tx_hash: string; sent_at: number }, [string, number]>("SELECT tx_hash, sent_at FROM write_offs WHERE txid = ? AND vout = ?").get(o.txid, o.vout);
    return row ? { txid: o.txid, vout: o.vout, transaction: row.tx_hash, sentAt: row.sent_at } : null;
  }

  /** Record the fee of an envelope the write-off key signed, whether or not it was confirmed. */
  addWriteOffFee(atMs: number, feeStroops: number): void {
    this.db.query("INSERT INTO write_off_fees (at_ms, fee_stroops) VALUES (?, ?)").run(atMs, feeStroops);
  }

  /** Fees signed for at or after `fromMs`, in stroops; older records are dropped. */
  writeOffFeesSince(fromMs: number): number {
    this.db.query("DELETE FROM write_off_fees WHERE at_ms < ?").run(fromMs);
    return this.db.query<{ total: number | null }, [number]>("SELECT SUM(fee_stroops) AS total FROM write_off_fees WHERE at_ms >= ?").get(fromMs)?.total ?? 0;
  }

  writeOffBackoff(o: Outpoint): WriteOffBackoff | null {
    const row = this.db.query<{ failures: number; next_attempt_ms: number }, [string, number]>("SELECT failures, next_attempt_ms FROM write_off_backoff WHERE txid = ? AND vout = ?").get(o.txid, o.vout);
    return row ? { failures: row.failures, nextAttemptMs: row.next_attempt_ms } : null;
  }

  /** Set a position's backoff, or clear it with `null`. */
  setWriteOffBackoff(o: Outpoint, b: WriteOffBackoff | null): void {
    if (b === null) this.db.query("DELETE FROM write_off_backoff WHERE txid = ? AND vout = ?").run(o.txid, o.vout);
    else
      this.db
        .query("INSERT INTO write_off_backoff (txid, vout, failures, next_attempt_ms) VALUES (?, ?, ?, ?) ON CONFLICT (txid, vout) DO UPDATE SET failures = excluded.failures, next_attempt_ms = excluded.next_attempt_ms")
        .run(o.txid, o.vout, b.failures, b.nextAttemptMs);
  }

  /** Record an incident once, as pending; returns whether it was new. */
  recordIncident(i: { source: FindingSource; key: string; firstSeen: number; summary: string }, now: number): boolean {
    return (
      this.db
        .query("INSERT OR IGNORE INTO guardian_incidents (source, key, first_seen, summary, recorded_at, status, tx_hash, settled_at, announced) VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, 0)")
        .run(i.source, i.key, i.firstSeen, i.summary, now).changes > 0
    );
  }

  /** Incidents with a status, oldest first. */
  incidents(status: IncidentStatus): Incident[] {
    return this.db
      .query<IncidentRow, [string]>("SELECT * FROM guardian_incidents WHERE status = ? ORDER BY recorded_at, source, key")
      .all(status)
      .map(incidentRecord);
  }

  /** Settled incidents whose notice has not been handed to the runner yet, oldest first. */
  unannouncedIncidents(): Incident[] {
    return this.db
      .query<IncidentRow, []>("SELECT * FROM guardian_incidents WHERE status != 'pending' AND announced = 0 ORDER BY settled_at, source, key")
      .all()
      .map(incidentRecord);
  }

  /** Settle every pending incident at once: one transaction pauses the whole pool. */
  settlePendingIncidents(transaction: string, now: number): void {
    this.db.query("UPDATE guardian_incidents SET status = 'sent', tx_hash = ?, settled_at = ? WHERE status = 'pending'").run(transaction, now);
  }

  markIncidentsAnnounced(incidents: readonly Incident[]): void {
    const mark = this.db.query("UPDATE guardian_incidents SET announced = 1 WHERE source = ? AND key = ? AND first_seen = ?");
    this.db.transaction(() => {
      for (const i of incidents) mark.run(i.source, i.key, i.firstSeen);
    })();
  }

  /** Record activity once; returns whether it was new. */
  recordActivity(a: ActivityRecord): boolean {
    return this.db.query("INSERT OR IGNORE INTO lend_activity (event_id, kind, txid, vout, amount, at_ms) VALUES (?, ?, ?, ?, ?, ?)").run(a.eventId, a.kind, a.txid, a.vout, a.amount.toString(), a.atMs).changes > 0;
  }

  /** Activity at or after `fromMs`, oldest first. */
  activitySince(fromMs: number): ActivityRecord[] {
    return this.db
      .query<{ event_id: string; kind: string; txid: string; vout: number; amount: string; at_ms: number }, [number]>("SELECT * FROM lend_activity WHERE at_ms >= ? ORDER BY at_ms, event_id")
      .all(fromMs)
      .map((r) => ({ eventId: r.event_id, kind: r.kind as ActivityRecord["kind"], txid: r.txid, vout: r.vout, amount: BigInt(r.amount), atMs: r.at_ms }));
  }

  pruneActivity(beforeMs: number): void {
    this.db.query("DELETE FROM lend_activity WHERE at_ms < ?").run(beforeMs);
  }

  marker(name: string): number | null {
    return this.db.query<{ value: number }, [string]>("SELECT value FROM markers WHERE name = ?").get(name)?.value ?? null;
  }

  setMarker(name: string, value: number): void {
    this.db.query("INSERT INTO markers (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value").run(name, value);
  }

  close(): void {
    this.db.close();
  }
}

function incidentRecord(r: IncidentRow): Incident {
  return {
    source: r.source as FindingSource,
    key: r.key,
    firstSeen: r.first_seen,
    summary: r.summary,
    status: r.status as IncidentStatus,
    transaction: r.tx_hash,
    settledAt: r.settled_at,
    announced: r.announced === 1,
  };
}

function depositRecord(r: DepositRow): DepositRecord {
  return {
    txid: r.txid,
    vout: r.vout,
    eventId: r.event_id,
    ledger: r.ledger,
    closedAtMs: r.closed_at_ms,
    depositor: r.depositor,
    verdict: r.verdict as DepositVerdict,
    failure: r.failure,
    lastCheckedMs: r.last_checked_ms,
  };
}
