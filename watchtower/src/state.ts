import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { FindingSource, Severity } from "./checks/types.ts";

/**
 * Durable state in one SQLite file: the writz-lend event cursor, recorded
 * event gaps, and open findings with what was last alerted. A restart
 * resumes from here, so it neither replays alerts nor skips events.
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

const LEND_CURSOR = "writz-lend.events";

export class StateStore {
  private readonly db: Database;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file, { create: true, strict: true });
    this.db.exec("PRAGMA journal_mode = WAL");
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
    `);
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

  close(): void {
    this.db.close();
  }
}
