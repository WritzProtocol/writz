import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { FindingSource, Severity } from "./checks/types.ts";

/**
 * Durable state in one SQLite file: the writz-lend event cursor, recorded
 * event gaps, open findings with what was last alerted, the deposits W9
 * verifies with the block and outputs each was found in, the recent activity
 * W10 measures, the headers W5 has checked and the canonical hashes W6 last
 * saw. A restart resumes from here, so it neither replays alerts nor skips
 * events. W8 keeps the planned changes it matched, the ledgers of
 * configuration events and the last configuration entry hashes; W11 what it
 * last found for each position's collateral; W12 each position's timelock
 * height, the write-offs it sent, the fees its key signed for over the
 * last day, each position's failed sends and the run of failed sends; W14
 * the liquidations it follows. In pause mode the guardian keeps
 * every incident it paused for, so a restart never pauses twice for one.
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

/** A writz-lend deposit W9 has seen, keyed by its Bitcoin txid (display order). */
export interface DepositRecord {
  txid: string;
  /** Index of the position's collateral output, from the deposit event. */
  vout: number;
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

/** Where W9 found a clean deposit on Bitcoin: its block, and the outputs paying the position. */
export interface DepositBlock {
  txid: string;
  blockHash: string;
  height: number;
  /** Indexes of the outputs with exactly the position's script and amount. */
  vouts: number[];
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

/** A deposit event for another output of a transaction that already has a recorded deposit: no check follows it. */
export interface UntrackedDeposit {
  txid: string;
  vout: number;
  /** The output of the same transaction the checks do follow. */
  trackedVout: number;
  eventId: string;
  ledger: number;
}

/** What W12 keeps about a position: its timelock height, fixed for its life, once read. */
export interface LoanRecord {
  txid: string;
  timelockHeight: number | null;
  /** `Closed`, `Liquidated` or `Defaulted` once read so: it is not read again. */
  finalStatus: string | null;
  /** Read as `Liquidating` the last time. */
  liquidating: boolean;
}

/** A `write_off` transaction W12 sent and saw confirmed. */
export interface WriteOffRecord {
  txid: string;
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
export interface ActivityRecord {
  eventId: string;
  kind: "borrow" | "deposit";
  txid: string;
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

export class StateStore {
  private readonly db: Database;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file, { create: true, strict: true });
    this.db.exec("PRAGMA journal_mode = WAL");
    const loanColumns = this.db.query<{ name: string }, []>("PRAGMA table_info(loans)").all();
    if (loanColumns.length > 0 && !loanColumns.some((c) => c.name === "liquidating")) {
      this.db.exec("ALTER TABLE loans ADD COLUMN liquidating INTEGER NOT NULL DEFAULT 0");
    }
    const depositColumns = this.db.query<{ name: string }, []>("PRAGMA table_info(deposits)").all();
    if (depositColumns.length > 0 && !depositColumns.some((c) => c.name === "vout")) {
      throw new Error(
        `state file ${file} was written for a writz-lend that keyed positions by txid: its deposits carry no output index. ` +
          "Start the watchtower with a new state file after writz-lend is redeployed",
      );
    }
    this.db.exec(`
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
        txid TEXT PRIMARY KEY,
        vout INTEGER NOT NULL,
        event_id TEXT NOT NULL UNIQUE,
        ledger INTEGER NOT NULL,
        closed_at_ms INTEGER NOT NULL,
        depositor TEXT,
        verdict TEXT NOT NULL,
        failure TEXT,
        last_checked_ms INTEGER
      );
      CREATE TABLE IF NOT EXISTS untracked_deposits (
        event_id TEXT PRIMARY KEY,
        txid TEXT NOT NULL,
        vout INTEGER NOT NULL,
        tracked_vout INTEGER NOT NULL,
        ledger INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS lend_activity (
        event_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        txid TEXT NOT NULL,
        amount TEXT NOT NULL,
        at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS markers (
        name TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deposit_blocks (
        txid TEXT PRIMARY KEY,
        block_hash TEXT NOT NULL,
        height INTEGER NOT NULL,
        vouts TEXT NOT NULL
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
        txid TEXT PRIMARY KEY,
        final_status TEXT,
        failure TEXT,
        last_checked_ms INTEGER
      );
      CREATE TABLE IF NOT EXISTS loans (
        txid TEXT PRIMARY KEY,
        timelock_height INTEGER,
        final_status TEXT,
        liquidating INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS liquidations (
        txid TEXT NOT NULL,
        vout INTEGER NOT NULL,
        opened_tip INTEGER NOT NULL,
        ledger INTEGER NOT NULL,
        PRIMARY KEY (txid, vout)
      );
      CREATE TABLE IF NOT EXISTS write_offs (
        txid TEXT PRIMARY KEY,
        tx_hash TEXT NOT NULL,
        sent_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS write_off_fees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at_ms INTEGER NOT NULL,
        fee_stroops INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS write_off_backoff (
        txid TEXT PRIMARY KEY,
        failures INTEGER NOT NULL,
        next_attempt_ms INTEGER NOT NULL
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
    `);
    // A deposit found clean before its block was recorded is verified again,
    // so the checks that need its block (W6) know it.
    this.db.exec("UPDATE deposits SET verdict = 'pending' WHERE verdict = 'clean' AND txid NOT IN (SELECT txid FROM deposit_blocks)");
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

  /**
   * Record a deposit once; a deposit already recorded (by txid or event) is
   * left as it is. A deposit of another output of a recorded transaction is
   * kept apart as untracked: the checks follow one position per transaction.
   */
  recordDeposit(d: { txid: string; vout: number; eventId: string; ledger: number; closedAtMs: number }): void {
    this.db.transaction(() => {
      const recorded = this.db.query<{ vout: number }, [string]>("SELECT vout FROM deposits WHERE txid = ?").get(d.txid);
      if (recorded !== null && recorded.vout !== d.vout) {
        this.db
          .query("INSERT OR IGNORE INTO untracked_deposits (event_id, txid, vout, tracked_vout, ledger) VALUES (?, ?, ?, ?, ?)")
          .run(d.eventId, d.txid, d.vout, recorded.vout, d.ledger);
        return;
      }
      this.db
        .query("INSERT OR IGNORE INTO deposits (txid, vout, event_id, ledger, closed_at_ms, depositor, verdict, failure, last_checked_ms) VALUES (?, ?, ?, ?, ?, NULL, 'pending', NULL, NULL)")
        .run(d.txid, d.vout, d.eventId, d.ledger, d.closedAtMs);
    })();
  }

  /** Deposits of a second output of a recorded transaction, oldest first. */
  untrackedDeposits(): UntrackedDeposit[] {
    return this.db
      .query<{ event_id: string; txid: string; vout: number; tracked_vout: number; ledger: number }, []>("SELECT * FROM untracked_deposits ORDER BY ledger, event_id")
      .all()
      .map((r) => ({ txid: r.txid, vout: r.vout, trackedVout: r.tracked_vout, eventId: r.event_id, ledger: r.ledger }));
  }

  updateDeposit(d: DepositRecord): void {
    this.db
      .query("UPDATE deposits SET depositor = ?, verdict = ?, failure = ?, last_checked_ms = ? WHERE txid = ?")
      .run(d.depositor, d.verdict, d.failure, d.lastCheckedMs, d.txid);
  }

  deposit(txid: string): DepositRecord | null {
    const row = this.db.query<DepositRow, [string]>("SELECT * FROM deposits WHERE txid = ?").get(txid);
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

  setDepositBlock(b: DepositBlock): void {
    this.db
      .query("INSERT INTO deposit_blocks (txid, block_hash, height, vouts) VALUES (?, ?, ?, ?) ON CONFLICT (txid) DO UPDATE SET block_hash = excluded.block_hash, height = excluded.height, vouts = excluded.vouts")
      .run(b.txid, b.blockHash, b.height, JSON.stringify(b.vouts));
  }

  /** Clean deposits W9 found in one of these blocks, each with its position's output index, oldest deposit first. */
  depositsInBlocks(blockHashes: readonly string[]): (DepositBlock & { vout: number })[] {
    if (blockHashes.length === 0) return [];
    return this.db
      .query<{ txid: string; block_hash: string; height: number; vouts: string; vout: number }, string[]>(
        `SELECT b.*, d.vout FROM deposit_blocks b JOIN deposits d ON d.txid = b.txid WHERE b.block_hash IN (${blockHashes.map(() => "?").join(", ")}) ORDER BY d.ledger, d.event_id`,
      )
      .all(...blockHashes)
      .map((r) => ({ txid: r.txid, vout: r.vout, blockHash: r.block_hash, height: r.height, vouts: JSON.parse(r.vouts) as number[] }));
  }

  /** Send deposits back to W9: their verdict is pending again until it re-verifies them. */
  markDepositsPending(txids: readonly string[]): void {
    const q = this.db.query("UPDATE deposits SET verdict = 'pending' WHERE txid = ?");
    this.db.transaction(() => txids.forEach((t) => q.run(t)))();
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
   * Clean deposits W11 watches, with their block, outputs and position
   * output index: those not known to be closed, liquidated, or written off
   * with the time lock reached, least recently checked first.
   */
  watchedCollateral(limit: number): (DepositBlock & CollateralRecord & { vout: number })[] {
    return this.db
      .query<{ txid: string; vout: number; block_hash: string; height: number; vouts: string; failure: string | null; last_checked_ms: number | null }, [number]>(
        `SELECT b.txid, d.vout, b.block_hash, b.height, b.vouts, c.failure, c.last_checked_ms
         FROM deposit_blocks b JOIN deposits d ON d.txid = b.txid LEFT JOIN collateral c ON c.txid = b.txid
         WHERE d.verdict = 'clean' AND c.final_status IS NULL
         ORDER BY COALESCE(c.last_checked_ms, -1), d.ledger, d.event_id LIMIT ?`,
      )
      .all(limit)
      .map((r) => ({ txid: r.txid, vout: r.vout, blockHash: r.block_hash, height: r.height, vouts: JSON.parse(r.vouts) as number[], finalStatus: null, failure: r.failure, lastCheckedMs: r.last_checked_ms }));
  }

  setCollateral(c: CollateralRecord & { txid: string }): void {
    this.db
      .query(
        "INSERT INTO collateral (txid, final_status, failure, last_checked_ms) VALUES (?, ?, ?, ?) ON CONFLICT (txid) DO UPDATE SET final_status = excluded.final_status, failure = excluded.failure, last_checked_ms = excluded.last_checked_ms",
      )
      .run(c.txid, c.finalStatus, c.failure, c.lastCheckedMs);
  }

  /**
   * Spent-collateral findings still open, for positions not known to be
   * closed, liquidated, or written off with the time lock reached, whose
   * deposit W9 has not found failed (that is its own finding).
   */
  collateralFailures(): string[] {
    return this.db
      .query<{ failure: string }, []>(
        "SELECT c.failure FROM collateral c JOIN deposits d ON d.txid = c.txid WHERE c.failure IS NOT NULL AND c.final_status IS NULL AND d.verdict != 'failed' ORDER BY c.txid",
      )
      .all()
      .map((r) => r.failure);
  }

  /**
   * Every position W12 still follows: each deposit recorded, whatever its
   * W9 verdict, not yet read as closed, liquidated or written off, oldest
   * deposit first, with its output index and what the last read found.
   */
  openLoans(): (LoanRecord & { vout: number })[] {
    return this.db
      .query<{ txid: string; vout: number; timelock_height: number | null; final_status: string | null; liquidating: number | null }, []>(
        "SELECT d.txid, d.vout, l.timelock_height, l.final_status, l.liquidating FROM deposits d LEFT JOIN loans l ON l.txid = d.txid WHERE l.final_status IS NULL ORDER BY d.ledger, d.event_id",
      )
      .all()
      .map((r) => ({ txid: r.txid, vout: r.vout, timelockHeight: r.timelock_height, finalStatus: r.final_status, liquidating: r.liquidating === 1 }));
  }

  setLoan(l: LoanRecord): void {
    this.db
      .query("INSERT INTO loans (txid, timelock_height, final_status, liquidating) VALUES (?, ?, ?, ?) ON CONFLICT (txid) DO UPDATE SET timelock_height = excluded.timelock_height, final_status = excluded.final_status, liquidating = excluded.liquidating")
      .run(l.txid, l.timelockHeight, l.finalStatus, l.liquidating ? 1 : 0);
  }

  /** Record a liquidation that was opened; a later one of the same position replaces it. */
  recordLiquidation(l: { txid: string; vout: number; openedTip: number; ledger: number }): void {
    this.db
      .query(
        "INSERT INTO liquidations (txid, vout, opened_tip, ledger) VALUES (?, ?, ?, ?) ON CONFLICT (txid, vout) DO UPDATE SET opened_tip = excluded.opened_tip, ledger = excluded.ledger WHERE excluded.ledger > ledger",
      )
      .run(l.txid, l.vout, l.openedTip, l.ledger);
  }

  /** Liquidations recorded and not seen settled or refunded, oldest first, then positions W12 last read as being liquidated without a recorded event. */
  openLiquidations(): { txid: string; vout: number; openedTip: number | null }[] {
    return this.db
      .query<{ txid: string; vout: number; opened_tip: number | null }, []>(
        `SELECT txid, vout, opened_tip, ledger FROM liquidations
         UNION ALL
         SELECT d.txid, d.vout, NULL, NULL FROM loans l JOIN deposits d ON d.txid = l.txid
         WHERE l.liquidating = 1 AND NOT EXISTS (SELECT 1 FROM liquidations q WHERE q.txid = d.txid AND q.vout = d.vout)
         ORDER BY ledger NULLS LAST, txid, vout`,
      )
      .all()
      .map((r) => ({ txid: r.txid, vout: r.vout, openedTip: r.opened_tip }));
  }

  closeLiquidation(txid: string, vout: number): void {
    this.db.query("DELETE FROM liquidations WHERE txid = ? AND vout = ?").run(txid, vout);
  }

  /** Record a confirmed write-off; the first one recorded for a position is kept. */
  recordWriteOff(w: WriteOffRecord): void {
    this.db.query("INSERT OR IGNORE INTO write_offs (txid, tx_hash, sent_at) VALUES (?, ?, ?)").run(w.txid, w.transaction, w.sentAt);
  }

  /** The confirmed write-off of a position, or `null` when none was recorded. */
  writeOff(txid: string): WriteOffRecord | null {
    const row = this.db.query<{ txid: string; tx_hash: string; sent_at: number }, [string]>("SELECT * FROM write_offs WHERE txid = ?").get(txid);
    return row ? { txid: row.txid, transaction: row.tx_hash, sentAt: row.sent_at } : null;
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

  writeOffBackoff(txid: string): WriteOffBackoff | null {
    const row = this.db.query<{ failures: number; next_attempt_ms: number }, [string]>("SELECT failures, next_attempt_ms FROM write_off_backoff WHERE txid = ?").get(txid);
    return row ? { failures: row.failures, nextAttemptMs: row.next_attempt_ms } : null;
  }

  /** Set a position's backoff, or clear it with `null`. */
  setWriteOffBackoff(txid: string, b: WriteOffBackoff | null): void {
    if (b === null) this.db.query("DELETE FROM write_off_backoff WHERE txid = ?").run(txid);
    else
      this.db
        .query("INSERT INTO write_off_backoff (txid, failures, next_attempt_ms) VALUES (?, ?, ?) ON CONFLICT (txid) DO UPDATE SET failures = excluded.failures, next_attempt_ms = excluded.next_attempt_ms")
        .run(txid, b.failures, b.nextAttemptMs);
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
    return this.db.query("INSERT OR IGNORE INTO lend_activity (event_id, kind, txid, amount, at_ms) VALUES (?, ?, ?, ?, ?)").run(a.eventId, a.kind, a.txid, a.amount.toString(), a.atMs).changes > 0;
  }

  /** Activity at or after `fromMs`, oldest first. */
  activitySince(fromMs: number): ActivityRecord[] {
    return this.db
      .query<{ event_id: string; kind: string; txid: string; amount: string; at_ms: number }, [number]>("SELECT * FROM lend_activity WHERE at_ms >= ? ORDER BY at_ms, event_id")
      .all(fromMs)
      .map((r) => ({ eventId: r.event_id, kind: r.kind as ActivityRecord["kind"], txid: r.txid, amount: BigInt(r.amount), atMs: r.at_ms }));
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
