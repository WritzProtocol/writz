import { describe, expect, test } from "bun:test";
import { nativeToScVal } from "@stellar/stellar-sdk";
import { LendEventFeed, ledgerOfCursor } from "../src/stellar/lend-events.ts";
import { endCursor, FakeStellar, LEND_ID, rpcCursor, SPV_ID } from "./helpers.ts";

describe("LendEventFeed", () => {
  test("filters on the writz-lend contract and decodes topics and values", async () => {
    const stellar = new FakeStellar();
    stellar.events = [{ id: "e1", ledger: 150 }];
    const batch = await new LendEventFeed(stellar, LEND_ID, undefined).read(null);
    expect(stellar.requests[0]).toMatchObject({ filters: [{ type: "contract", contractIds: [LEND_ID] }], startLedger: 100 });
    expect(batch.events).toEqual([
      { id: "e1", contractId: LEND_ID, ledger: 150, ledgerClosedAt: "2026-12-01T00:00:00Z", txHash: "ab".repeat(32), topics: ["deposit"], value: 150, inSuccessfulContractCall: true },
    ]);
    expect(batch.next).toEqual({ cursor: endCursor(200), ledger: 200 });
    expect(batch.gap).toBeNull();
    expect(batch.fromLedger).toBe(100);
  });

  test("reads bitcoin-spv events in the same stream, each tagged with its contract", async () => {
    const stellar = new FakeStellar();
    stellar.events = [
      { id: "e1", ledger: 150 },
      { id: "e2", ledger: 151, contractId: SPV_ID },
    ];
    const batch = await new LendEventFeed(stellar, LEND_ID, undefined, [SPV_ID]).read(null);
    expect(stellar.requests[0]).toMatchObject({ filters: [{ type: "contract", contractIds: [LEND_ID, SPV_ID] }] });
    expect(batch.events.map((e) => [e.id, e.contractId])).toEqual([
      ["e1", LEND_ID],
      ["e2", SPV_ID],
    ]);
  });

  test("refuses an event from a contract it does not read", async () => {
    const stellar = new FakeStellar();
    stellar.events = [{ id: "e1", ledger: 150, contractId: SPV_ID }];
    expect(new LendEventFeed(stellar, LEND_ID, undefined).read(null)).rejects.toThrow("event e1 names no contract this feed reads");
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
