import { describe, expect, test } from "bun:test";
import { nativeToScVal } from "@stellar/stellar-sdk";
import type { LendArchive } from "../src/stellar/lend-archive.ts";
import { LendEventFeed, ledgerOfCursor } from "../src/stellar/lend-events.ts";
import { endCursor, FakeStellar, LEND_ID, rpcCursor } from "./helpers.ts";

describe("LendEventFeed", () => {
  test("filters on the writz-lend contract and decodes topics and values", async () => {
    const stellar = new FakeStellar();
    stellar.events = [{ id: "e1", ledger: 150 }];
    const batch = await new LendEventFeed(stellar, LEND_ID, undefined).read(null);
    expect(stellar.requests[0]).toMatchObject({ filters: [{ type: "contract", contractIds: [LEND_ID] }], startLedger: 100 });
    expect(batch.events).toEqual([
      { id: "e1", ledger: 150, ledgerClosedAt: "2026-12-01T00:00:00Z", txHash: "ab".repeat(32), topics: ["deposit"], value: 150, inSuccessfulContractCall: true },
    ]);
    expect(batch.next).toEqual({ cursor: endCursor(200), ledger: 200 });
    expect(batch.gap).toBeNull();
    expect(batch.fromLedger).toBe(100);
  });

  test("reads every page of a backlog", async () => {
    const stellar = new FakeStellar();
    stellar.events = Array.from({ length: 450 }, (_, i) => ({ id: `e${i}`, ledger: 100 + Math.floor(i / 10) }));
    const batch = await new LendEventFeed(stellar, LEND_ID, undefined).read(null);
    expect(batch.events).toHaveLength(450);
    expect(stellar.requests).toHaveLength(3);
    expect(stellar.requests[1]).toMatchObject({ cursor: rpcCursor(119, 199) });
    expect(batch.next).toEqual({ cursor: endCursor(200), ledger: 200 });
  });

  test("continues from a stored cursor inside the RPC window", async () => {
    const stellar = new FakeStellar();
    stellar.events = [
      { id: "e1", ledger: 150 },
      { id: "e2", ledger: 160 },
    ];
    const batch = await new LendEventFeed(stellar, LEND_ID, undefined).read({ cursor: rpcCursor(150, 0), ledger: 150 });
    expect(stellar.requests[0]).toMatchObject({ cursor: rpcCursor(150, 0) });
    expect(batch.events.map((e) => e.id)).toEqual(["e2"]);
    expect(batch.fromLedger).toBe(150);
  });

  test("a configured start ledger inside the window is used as is", async () => {
    const stellar = new FakeStellar();
    await new LendEventFeed(stellar, LEND_ID, 150).read(null);
    expect(stellar.requests[0]).toMatchObject({ startLedger: 150 });
  });

  test("an empty page short of the latest ledger is not the end: reading continues from its cursor", async () => {
    // RPC scans a bounded range of ledgers per request and answers an empty page with a cursor at the end of it.
    const stellar = new FakeStellar();
    stellar.scanWindow = 30;
    stellar.events = [{ id: "e1", ledger: 180 }];
    const batch = await new LendEventFeed(stellar, LEND_ID, undefined).read(null);
    expect(batch.events.map((e) => e.id)).toEqual(["e1"]);
    expect(stellar.requests[1]).toMatchObject({ cursor: endCursor(129) });
    expect(batch.next).toEqual({ cursor: endCursor(200), ledger: 200 });
  });

  test("the cursor stored after the page budget names the ledger reached, not the latest", async () => {
    const stellar = new FakeStellar();
    stellar.scanWindow = 1;
    const feed = new LendEventFeed(stellar, LEND_ID, undefined);
    const first = await feed.read(null);
    expect(stellar.requests).toHaveLength(25);
    expect(first.next).toEqual({ cursor: endCursor(124), ledger: 124 });
    stellar.events = [{ id: "e1", ledger: 130 }];
    stellar.scanWindow = undefined;
    const second = await feed.read(first.next);
    expect(second.events.map((e) => e.id)).toEqual(["e1"]);
  });

  test("ledgerOfCursor reads the ledger of a real event id and refuses anything else", () => {
    expect(ledgerOfCursor("0025808402647126016-0000000000")).toBe(6008987);
    expect(ledgerOfCursor("0025879037679239167-4294967295")).toBe(6025432);
    expect(() => ledgerOfCursor("12")).toThrow("not an RPC event cursor");
  });
});

describe("LendEventFeed with an event archive", () => {
  const archived = (ledger: number, i: number) => ({
    id: rpcCursor(ledger, i),
    ledger,
    ledgerClosedAt: null,
    txHash: "cd".repeat(32),
    topics: ["deposit"],
    value: ledger,
    inSuccessfulContractCall: true,
  });
  const archive = (cursorLedger: number, events = [archived(40, 0), archived(60, 1)]): (() => Promise<LendArchive>) => async () => ({
    cursor: endCursor(cursorLedger),
    cursorLedger,
    events,
  });

  test("a first run replays the archive, then continues on RPC from the archive's cursor", async () => {
    const stellar = new FakeStellar();
    stellar.events = [
      { id: "old", ledger: 110 },
      { id: "new", ledger: 130 },
    ];
    const batch = await new LendEventFeed(stellar, LEND_ID, 30, archive(120)).read(null);
    expect(stellar.requests[0]).toMatchObject({ cursor: endCursor(120) });
    expect(batch.events.map((e) => e.id)).toEqual([rpcCursor(40, 0), rpcCursor(60, 1), "new"]);
    expect(batch.gap).toBeNull();
    expect(batch.fromLedger).toBe(120);
  });

  test("an archive cursor older than the RPC window leaves a gap, reported, between the two", async () => {
    const stellar = new FakeStellar();
    stellar.events = [{ id: "e1", ledger: 150 }];
    const batch = await new LendEventFeed(stellar, LEND_ID, undefined, archive(80)).read(null);
    expect(batch.gap).toEqual({ fromLedger: 81, toLedger: 99 });
    expect(stellar.requests[0]).toMatchObject({ startLedger: 100 });
    expect(batch.events.map((e) => e.id)).toEqual([rpcCursor(40, 0), rpcCursor(60, 1), "e1"]);
  });

  test("archived events before the configured start ledger are left out", async () => {
    const stellar = new FakeStellar();
    const batch = await new LendEventFeed(stellar, LEND_ID, 50, archive(120)).read(null);
    expect(batch.events.map((e) => e.id)).toEqual([rpcCursor(60, 1)]);
  });

  test("the archive is read only without a stored cursor", async () => {
    const stellar = new FakeStellar();
    let loads = 0;
    const feed = new LendEventFeed(stellar, LEND_ID, undefined, async () => (loads++, archive(120)()));
    await feed.read({ cursor: rpcCursor(150, 0), ledger: 150 });
    expect(loads).toBe(0);
  });

  test("an archive that cannot be loaded fails the read, so nothing is skipped", async () => {
    const stellar = new FakeStellar();
    const feed = new LendEventFeed(stellar, LEND_ID, undefined, async () => {
      throw new Error("event archive: HTTP 503");
    });
    await expect(feed.read(null)).rejects.toThrow("event archive: HTTP 503");
    expect(stellar.requests).toHaveLength(0);
  });

  test("an event without inSuccessfulContractCall, as current RPC sends them, counts as successful", async () => {
    const stellar = new FakeStellar();
    stellar.events = [
      { id: "e1", ledger: 150, inSuccessfulContractCall: null },
      { id: "e2", ledger: 151, inSuccessfulContractCall: false },
    ];
    const batch = await new LendEventFeed(stellar, LEND_ID, undefined).read(null);
    expect(batch.events.map((e) => e.inSuccessfulContractCall)).toEqual([true, false]);
  });

  test("decodes event topics given as XDR", async () => {
    const stellar = new FakeStellar();
    stellar.events = [{ id: "b", ledger: 150, topic: [nativeToScVal("borrow", { type: "symbol" })] }];
    const batch = await new LendEventFeed(stellar, LEND_ID, undefined).read(null);
    expect(batch.events[0]?.topics).toEqual(["borrow"]);
  });
});
