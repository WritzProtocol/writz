import { describe, expect, mock, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { Database } from "bun:sqlite";
import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { MAX_RELEASE_ATTEMPTS, openReleaseStore, releaseRetryDelayMs } from "../src/repay-watcher/release-store";
import {
  NO_OUTPUT_INDEX,
  decodeRepayFullEvent,
  runPollCycle,
  runReleaseSweep,
  withPromptRetry,
  type ReleaseOutpoint,
} from "../src/repay-watcher/poller";

const CONTRACT = "CCONTRACT";
const DEPLOY_LEDGER = 5_516_974;
const AA = "aa".repeat(32);
const BB = "bb".repeat(32);
const CC = "cc".repeat(32);
const cursorN = (n: number) => `00193273${String(n).padStart(11, "0")}-0000000000`;

const dbFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "releases-")), "watcher.db");
const fresh = () => openReleaseStore(dbFile());

const VOUT = 2;
const fakeEvent = (tag: string, txidHex: string, vout: number | null = VOUT) => ({ topic: [tag, txidHex], value: vout });
const decodeEvent = (event: { topic: unknown[]; value?: unknown }) => {
  const [tag, hex] = event.topic as [string, string];
  return { topic0: tag, txid: Buffer.from(hex, "hex"), vout: event.value as number | null };
};
const serverWith = (events: { topic: unknown[] }[], cursor: string) => ({
  getEvents: mock(async () => ({ events, cursor })),
  getLatestLedger: mock(async () => ({ sequence: 9_999_999 })),
});
const poll = (store: ReturnType<typeof fresh>, server: ReturnType<typeof serverWith>, deployLedger: number | undefined = DEPLOY_LEDGER) =>
  runPollCycle({ server, contractId: CONTRACT, store, deployLedger, decodeEvent });

describe("runPollCycle", () => {
  test("records a repay_full and advances the cursor without publishing anything", async () => {
    const store = fresh();
    await poll(store, serverWith([fakeEvent("repay_full", AA)], cursorN(1)));
    expect(store.readCursor()).toBe(cursorN(1));
    expect(store.due(CONTRACT, Date.now()).map((r) => [r.txid, r.vout])).toEqual([[AA, VOUT]]);
  });

  test("ignores events that are not repay_full, and still advances", async () => {
    const store = fresh();
    await poll(store, serverWith([fakeEvent("deposit", AA)], cursorN(2)));
    expect(store.readCursor()).toBe(cursorN(2));
    expect(store.summary(CONTRACT).pending).toBe(0);
  });

  test("a fresh database starts from the deployment ledger, never from the tip", async () => {
    const server = serverWith([], cursorN(3));
    await poll(fresh(), server);
    expect(server.getLatestLedger).not.toHaveBeenCalled();
    expect(server.getEvents.mock.calls[0]).toEqual([
      expect.objectContaining({ startLedger: DEPLOY_LEDGER }),
    ]);
  });

  test("with no cursor and no deployment ledger it fails instead of guessing", async () => {
    const store = fresh();
    const server = serverWith([], cursorN(4));
    await expect(
      runPollCycle({ server, contractId: CONTRACT, store, deployLedger: undefined, decodeEvent }),
    ).rejects.toThrow("WRITZ_LEND_DEPLOY_LEDGER");
    expect(server.getEvents).not.toHaveBeenCalled();
    expect(store.readCursor()).toBeNull();
  });

  test("a stored cursor does not need the deployment ledger", async () => {
    const store = fresh();
    store.writeCursor(cursorN(5));
    const server = serverWith([], cursorN(6));
    await poll(store, server, undefined);
    expect(server.getEvents.mock.calls[0]).toEqual([expect.objectContaining({ cursor: cursorN(5) })]);
  });

  test("an RPC failure leaves the cursor where it was", async () => {
    const store = fresh();
    store.writeCursor(cursorN(7));
    const server = serverWith([], cursorN(8));
    server.getEvents.mockImplementation(async () => {
      throw new Error("startLedger must be within the ledger range");
    });
    await expect(poll(store, server)).rejects.toThrow("ledger range");
    expect(store.readCursor()).toBe(cursorN(7));
  });

  test("a batch that cannot be written leaves neither rows nor a new cursor", async () => {
    const store = fresh();
    store.writeCursor(cursorN(9));
    await expect(poll(store, serverWith([fakeEvent("repay_full", AA)], "not-a-cursor"))).rejects.toThrow("Invalid");
    expect(store.readCursor()).toBe(cursorN(9));
    expect(store.summary(CONTRACT).pending).toBe(0);
  });

  test("reading the same event twice keeps one row", async () => {
    const store = fresh();
    await poll(store, serverWith([fakeEvent("repay_full", AA)], cursorN(10)));
    await poll(store, serverWith([fakeEvent("repay_full", AA)], cursorN(11)));
    expect(store.summary(CONTRACT).pending).toBe(1);
  });

  test("a second output of a transaction whose release is pending is reported, never dropped in silence", async () => {
    const store = fresh();
    const errors = mock((_line: string) => {});
    const original = console.error;
    console.error = errors;
    try {
      await poll(store, serverWith([fakeEvent("repay_full", AA, 0), fakeEvent("repay_full", AA, 1)], cursorN(13)));
    } finally {
      console.error = original;
    }
    expect(store.due(CONTRACT, Date.now()).map((r) => [r.txid, r.vout])).toEqual([[AA, 0]]);
    expect(errors.mock.calls.map(([line]) => line)).toEqual([
      `[repay-watcher] release for ${AA}:1 was not queued: another output of the same transaction ` +
        "is still pending. Run rebuild-lend-state once that one is published",
    ]);
    expect(store.readCursor()).toBe(cursorN(13));
  });

  test("pending rows and the cursor survive a restart", async () => {
    const file = dbFile();
    await poll(openReleaseStore(file), serverWith([fakeEvent("repay_full", AA)], cursorN(12)));
    const reopened = openReleaseStore(file);
    expect(reopened.readCursor()).toBe(cursorN(12));
    expect(reopened.due(CONTRACT, Date.now()).map((r) => r.txid)).toEqual([AA]);
  });
});

describe("runReleaseSweep", () => {
  const NOW = 1_800_000_000_000;
  const sweep = (
    store: ReturnType<typeof fresh>,
    publish: (position: ReleaseOutpoint) => Promise<void>,
    isPublished: (position: ReleaseOutpoint) => Promise<boolean> = async () => true,
    now = NOW,
  ) => runReleaseSweep({ store, contractId: CONTRACT, publish, isPublished, now: () => now });
  const pendingWith = (...txids: string[]) => {
    const store = fresh();
    store.recordBatch(CONTRACT, txids.map((txid) => ({ txid, vout: VOUT })), cursorN(20), NOW);
    return store;
  };

  test("a published release leaves the table", async () => {
    const store = pendingWith(AA);
    const publish = mock(async (_position: ReleaseOutpoint) => {});
    const isPublished = mock(async (_position: ReleaseOutpoint) => true);
    await sweep(store, publish, isPublished);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0]).toEqual([{ txid: Buffer.from(AA, "hex"), vout: VOUT }]);
    expect(isPublished.mock.calls[0]).toEqual([{ txid: Buffer.from(AA, "hex"), vout: VOUT }]);
    expect(store.summary(CONTRACT).pending).toBe(0);
  });

  test("a row without an output index is never published and says why", async () => {
    const store = fresh();
    store.recordBatch(CONTRACT, [{ txid: AA, vout: null }, { txid: BB, vout: VOUT }], cursorN(24), NOW);
    const published: ReleaseOutpoint[] = [];
    const isPublished = mock(async () => true);
    const errors = mock((_line: string) => {});
    const original = console.error;
    console.error = errors;
    try {
      await sweep(store, async (position) => void published.push(position), isPublished);
    } finally {
      console.error = original;
    }
    expect(published).toEqual([{ txid: Buffer.from(BB, "hex"), vout: VOUT }]);
    expect(isPublished).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls.map(([line]) => line)).toEqual([
      `[repay-watcher] failed to publish release for ${AA}: ${NO_OUTPUT_INDEX}`,
    ]);
    const [row] = store.due(CONTRACT, NOW + releaseRetryDelayMs(1));
    expect(row).toMatchObject({ txid: AA, vout: null, attempts: 1, lastError: NO_OUTPUT_INDEX });
  });

  test("a row stays until get_release_psbt returns a value", async () => {
    const store = pendingWith(AA);
    await sweep(store, async () => {}, async () => false);
    const [row] = store.due(CONTRACT, NOW + releaseRetryDelayMs(1));
    expect(row?.attempts).toBe(1);
    expect(row?.lastError).toContain("not visible");
  });

  test("a transient failure clears on a later sweep", async () => {
    const store = pendingWith(AA);
    let calls = 0;
    const publish = async () => {
      if (++calls === 1) throw new Error("esplora unavailable");
    };
    await sweep(store, publish);
    expect(store.summary(CONTRACT).pending).toBe(1);
    await sweep(store, publish, undefined, NOW + releaseRetryDelayMs(1));
    expect(store.summary(CONTRACT).pending).toBe(0);
  });

  test("a publish refused as already published after a lagging read clears on the next attempt", async () => {
    // A read from a lagging RPC node missed the release the last attempt
    // stored, so the handler co-signed again and writz-lend refused the
    // different bytes with ReleaseAlreadyPublished (81). The retry reads the
    // stored release and returns, and the row leaves the table.
    const store = pendingWith(AA);
    let stored = false;
    const handle = mock(async () => {
      if (stored) return;
      stored = true;
      throw new Error('Transaction simulation failed: "HostError: Error(Contract, #81)"');
    });
    const warn = console.warn;
    console.warn = () => {};
    try {
      await sweep(store, withPromptRetry(handle, { sleep: async () => {} }), async () => stored);
    } finally {
      console.warn = warn;
    }
    expect(handle).toHaveBeenCalledTimes(2);
    expect(store.summary(CONTRACT)).toMatchObject({ pending: 0, stuck: 0 });
  });

  test("a failing release waits for its backoff and does not block the next one", async () => {
    const store = pendingWith(AA, BB);
    const published: string[] = [];
    const publish = async ({ txid }: ReleaseOutpoint) => {
      if (txid.toString("hex") === AA) throw new Error("script mismatch");
      published.push(txid.toString("hex"));
    };
    await sweep(store, publish);
    expect(published).toEqual([BB]);
    expect(store.due(CONTRACT, NOW + releaseRetryDelayMs(1) - 1)).toEqual([]);
    expect(store.due(CONTRACT, NOW + releaseRetryDelayMs(1)).map((r) => r.txid)).toEqual([AA]);
  });

  test("the backoff doubles and is capped", () => {
    expect(releaseRetryDelayMs(2)).toBe(2 * releaseRetryDelayMs(1));
    expect(releaseRetryDelayMs(50)).toBe(releaseRetryDelayMs(40));
  });

  test("a permanent failure stops retrying, is never dropped, and shows as stuck", async () => {
    const store = pendingWith(AA);
    const errors = mock(() => {});
    const original = console.error;
    console.error = errors;
    try {
      let now = NOW;
      for (let i = 1; i <= MAX_RELEASE_ATTEMPTS; i++) {
        await sweep(store, async () => { throw new Error("refusing to co-sign"); }, undefined, now);
        now += releaseRetryDelayMs(i);
      }
      const publish = mock(async () => {});
      await sweep(store, publish, undefined, now + 1);
      expect(publish).not.toHaveBeenCalled();
      expect(store.summary(CONTRACT)).toMatchObject({ pending: 1, stuck: 1 });
      expect(errors).toHaveBeenCalled();
    } finally {
      console.error = original;
    }
  });

  test("rows of another contract are left alone", async () => {
    const store = fresh();
    store.recordBatch("COLD", [{ txid: CC, vout: VOUT }], cursorN(21), NOW);
    const publish = mock(async () => {});
    await sweep(store, publish);
    expect(publish).not.toHaveBeenCalled();
    expect(store.summary(CONTRACT).pending).toBe(0);
    expect(store.summary("COLD").pending).toBe(1);
  });

  test("summary reports the oldest pending row", () => {
    const store = fresh();
    store.recordBatch(CONTRACT, [{ txid: AA, vout: VOUT }], cursorN(22), NOW);
    store.recordBatch(CONTRACT, [{ txid: BB, vout: VOUT }], cursorN(23), NOW + 5);
    expect(store.summary(CONTRACT)).toMatchObject({ pending: 2, oldestPendingAt: NOW, stuck: 0 });
  });
});

describe("decodeRepayFullEvent", () => {
  const topic = [xdr.ScVal.scvSymbol("repay_full"), xdr.ScVal.scvBytes(Buffer.from(AA, "hex"))];
  const data = (fields: Record<string, xdr.ScVal>) =>
    xdr.ScVal.scvMap(Object.entries(fields).map(([k, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val })));

  test("reads the output index from the event data", () => {
    const value = data({ repayer: nativeToScVal("x"), vout: xdr.ScVal.scvU32(VOUT) });
    expect(decodeRepayFullEvent({ topic, value })).toEqual({ topic0: "repay_full", txid: Buffer.from(AA, "hex"), vout: VOUT });
  });

  test("an event without an output index decodes to none, never to output 0", () => {
    expect(decodeRepayFullEvent({ topic, value: data({ repayer: nativeToScVal("x") }) }).vout).toBeNull();
    expect(decodeRepayFullEvent({ topic }).vout).toBeNull();
  });
});

describe("a release table written before positions were keyed by outpoint", () => {
  test("gains the output index column, and its rows carry none", () => {
    const file = dbFile();
    const old = new Database(file);
    old.exec(`CREATE TABLE pending_releases (
      contract_id TEXT NOT NULL, txid TEXT NOT NULL, first_seen_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL, last_error TEXT,
      PRIMARY KEY (contract_id, txid))`);
    old.run("INSERT INTO pending_releases (contract_id, txid, first_seen_at, next_attempt) VALUES (?, ?, 1, 1)", [CONTRACT, AA]);
    old.close();

    const store = openReleaseStore(file);
    store.recordBatch(CONTRACT, [{ txid: BB, vout: VOUT }], cursorN(30), 2);
    expect(store.due(CONTRACT, 10).map((r) => [r.txid, r.vout])).toEqual([[AA, null], [BB, VOUT]]);
    expect(openReleaseStore(file).due(CONTRACT, 10)).toHaveLength(2);
  });
});
