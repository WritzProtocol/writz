import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type DepositRecord, StateStore } from "../src/state.ts";

const TXID = "c0".repeat(32);
const FIRST = { txid: TXID, vout: 0 };
const SECOND = { txid: TXID, vout: 1 };
const BLOCK = { blockHash: "b1".repeat(32), height: 300_000 };

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function stateFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "watchtower-state-"));
  dirs.push(dir);
  return path.join(dir, "watchtower.sqlite");
}

/** Write a file with plain SQLite, as another version of the watchtower would have. */
function write(file: string, sql: string) {
  const db = new Database(file, { create: true });
  db.exec(sql);
  db.close();
}

describe("state file version", () => {
  const DEPOSITS = "event_id TEXT NOT NULL UNIQUE, ledger INTEGER NOT NULL, closed_at_ms INTEGER NOT NULL, depositor TEXT, verdict TEXT NOT NULL, failure TEXT, last_checked_ms INTEGER";

  test.each([
    ["followed one position per transaction", 0, `CREATE TABLE deposits (txid TEXT PRIMARY KEY, vout INTEGER NOT NULL, ${DEPOSITS}); INSERT INTO deposits VALUES ('${TXID}', 1, 'ev', 1, 0, NULL, 'clean', NULL, NULL)`],
    ["recorded no output index", 0, `CREATE TABLE deposits (txid TEXT PRIMARY KEY, ${DEPOSITS})`],
    ["is newer", 2, `CREATE TABLE deposits (txid TEXT NOT NULL, vout INTEGER NOT NULL, ${DEPOSITS}, PRIMARY KEY (txid, vout)); PRAGMA user_version = 2`],
  ])("a file written by a watchtower that %s is refused and left byte for byte as it was", (_, version, sql) => {
    const file = stateFile();
    write(file, sql);
    const before = readFileSync(file);
    let message = "";
    try {
      new StateStore(file);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain(`state file ${file} has schema version ${version}, and this watchtower reads only version 1`);
    expect(message).toContain("Start with a new state file (WATCHTOWER_STATE_PATH) and WATCHTOWER_START_LEDGER set to the ledger writz-lend was deployed in");
    expect(readFileSync(file).equals(before)).toBe(true);
    // Still in its own journal mode: switching it to WAL would rewrite its header.
    expect(existsSync(`${file}-wal`)).toBe(false);
  });

  test("a new or empty file is given the version, and opens again", () => {
    const file = stateFile();
    writeFileSync(file, "");
    for (let i = 0; i < 2; i++) new StateStore(file).close();
    const db = new Database(file, { readonly: true });
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 1 });
    db.close();
  });
});

describe("positions of one transaction", () => {
  test("a restart keeps both, each with its own records", () => {
    const file = stateFile();
    const store = new StateStore(file);
    store.recordDeposit({ ...FIRST, eventId: "ev0", ledger: 1, closedAtMs: 10 });
    store.recordDeposit({ ...SECOND, eventId: "ev1", ledger: 2, closedAtMs: 20 });
    store.recordCleanDeposit(store.deposit(FIRST)!, BLOCK);
    store.updateDeposit({ ...store.deposit(SECOND)!, verdict: "failed", failure: "{}" });
    store.setLoan({ ...FIRST, timelockHeight: 1_000, finalStatus: null, liquidating: false });
    store.setLoan({ ...SECOND, timelockHeight: 2_000, finalStatus: null, liquidating: true });
    store.recordWriteOff({ ...SECOND, transaction: "ab".repeat(32), sentAt: 5 });
    store.setWriteOffBackoff(FIRST, { failures: 1, nextAttemptMs: 7 });
    store.close();

    const again = new StateStore(file);
    expect(again.deposit(FIRST)).toMatchObject({ ...FIRST, closedAtMs: 10, verdict: "clean" });
    expect(again.deposit(SECOND)).toMatchObject({ ...SECOND, closedAtMs: 20, verdict: "failed" });
    expect(again.watchedCollateral(10)).toMatchObject([{ ...FIRST, ...BLOCK }]);
    expect(again.openLoans()).toEqual([
      { ...FIRST, timelockHeight: 1_000, finalStatus: null, liquidating: false },
      { ...SECOND, timelockHeight: 2_000, finalStatus: null, liquidating: true },
    ]);
    expect(again.writeOff(FIRST)).toBeNull();
    expect(again.writeOff(SECOND)).toMatchObject(SECOND);
    expect(again.writeOffBackoff(FIRST)).toEqual({ failures: 1, nextAttemptMs: 7 });
    expect(again.writeOffBackoff(SECOND)).toBeNull();
    again.close();
  });
});

describe("a clean deposit and its block", () => {
  // A write that fails stands for a process that dies at that statement: SQLite keeps neither.
  test.each([
    ["the block", "BEFORE INSERT ON deposit_blocks"],
    ["the verdict", "BEFORE UPDATE ON deposits"],
  ])("are stored together or not at all when writing %s fails", (_, when) => {
    const file = stateFile();
    const store = new StateStore(file);
    store.recordDeposit({ ...FIRST, eventId: "ev0", ledger: 1, closedAtMs: 0 });
    write(file, `CREATE TRIGGER fail ${when} BEGIN SELECT RAISE(ABORT, 'write failed'); END`);
    const deposit: DepositRecord = store.deposit(FIRST)!;
    expect(() => store.recordCleanDeposit(deposit, BLOCK)).toThrow("write failed");
    store.close();

    const again = new StateStore(file);
    expect(again.deposit(FIRST)?.verdict).toBe("pending");
    expect(again.depositsInBlocks([BLOCK.blockHash])).toEqual([]);
    write(file, "DROP TRIGGER fail");
    again.recordCleanDeposit(again.deposit(FIRST)!, BLOCK);
    expect(again.watchedCollateral(10)).toMatchObject([{ ...FIRST, ...BLOCK }]);
    again.close();
  });
});
