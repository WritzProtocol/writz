import { describe, expect, test } from "bun:test";
import { LendEventFeed } from "../src/stellar/lend-events.ts";
import { FakeStellar, LEND_ID } from "./helpers.ts";

describe("LendEventFeed", () => {
  test("filters on the writz-lend contract and decodes topics and values", async () => {
    const stellar = new FakeStellar();
    stellar.events = [{ id: "e1", ledger: 150 }];
    const batch = await new LendEventFeed(stellar, LEND_ID, undefined).read(null);
    expect(stellar.requests[0]).toMatchObject({ filters: [{ type: "contract", contractIds: [LEND_ID] }], startLedger: 100 });
    expect(batch.events).toEqual([
      { id: "e1", ledger: 150, ledgerClosedAt: "2026-12-01T00:00:00Z", txHash: "ab".repeat(32), topics: ["deposit"], value: 150, inSuccessfulContractCall: true },
    ]);
    expect(batch.next).toEqual({ cursor: "0", ledger: 200 });
    expect(batch.gap).toBeNull();
  });

  test("reads every page of a backlog", async () => {
    const stellar = new FakeStellar();
    stellar.events = Array.from({ length: 450 }, (_, i) => ({ id: `e${i}`, ledger: 100 + Math.floor(i / 10) }));
    const batch = await new LendEventFeed(stellar, LEND_ID, undefined).read(null);
    expect(batch.events).toHaveLength(450);
    expect(stellar.requests).toHaveLength(3);
    expect(stellar.requests[1]).toMatchObject({ cursor: "199" });
    expect(batch.next).toEqual({ cursor: "449", ledger: 200 });
  });

  test("continues from a stored cursor inside the RPC window", async () => {
    const stellar = new FakeStellar();
    stellar.events = [
      { id: "e1", ledger: 150 },
      { id: "e2", ledger: 160 },
    ];
    const batch = await new LendEventFeed(stellar, LEND_ID, undefined).read({ cursor: "0", ledger: 155 });
    expect(stellar.requests[0]).toMatchObject({ cursor: "0" });
    expect(batch.events.map((e) => e.id)).toEqual(["e2"]);
  });

  test("a configured start ledger inside the window is used as is", async () => {
    const stellar = new FakeStellar();
    await new LendEventFeed(stellar, LEND_ID, 150).read(null);
    expect(stellar.requests[0]).toMatchObject({ startLedger: 150 });
  });
});
