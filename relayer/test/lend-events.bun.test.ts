import { describe, expect, mock, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { Database } from "bun:sqlite";
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { decodeLendEvent, decodeRawXdr, type RawLendEvent } from "../src/lend-events/decode";
import { runLendEventsCycle, type LendEventsCycleDeps } from "../src/lend-events/poller";
import { openLendEventStore } from "../src/lend-events/store";
import { outpointKey, replay } from "../src/lend-rebuild/replay";
import { cursorForLedger } from "../src/rpc-cursor";

const CONTRACT = "CCONTRACT";
const DEPLOY_LEDGER = 5_516_974;
const TXID = Buffer.alloc(32, 0xab);
const SUPPLIER = Keypair.random().publicKey();
const cursorN = (n: number) => `00193273${String(n).padStart(11, "0")}-0000000000`;
const dbFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lend-events-")), "lend-events.db");
const fresh = () => openLendEventStore(dbFile());

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const map = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.entries(fields).map(([k, val]) => new xdr.ScMapEntry({ key: sym(k), val })),
  );

const repayFull = (n: number): RawLendEvent => ({
  id: `event-${String(n).padStart(4, "0")}`,
  ledger: 100 + n,
  txHash: `hash${n}`,
  topic: [sym("repay_full"), xdr.ScVal.scvBytes(TXID)],
  value: map({ repayer: new Address(SUPPLIER).toScVal(), p2wsh_script_pubkey: xdr.ScVal.scvBytes(Buffer.from("0020", "hex")) }),
});
const supply = (n: number): RawLendEvent => ({
  id: `event-${String(n).padStart(4, "0")}`,
  ledger: 100 + n,
  txHash: `hash${n}`,
  topic: [sym("supply"), new Address(SUPPLIER).toScVal()],
  value: map({ usdc_amount: i128(5_000_000_000_000_000_000_000n), scaled_amount: i128(7n) }),
});
const paused = (n: number): RawLendEvent => ({
  id: `event-${String(n).padStart(4, "0")}`,
  ledger: 100 + n,
  txHash: `hash${n}`,
  topic: [sym("paused_set"), new Address(SUPPLIER).toScVal()],
  value: map({ paused: xdr.ScVal.scvBool(true) }),
});

const GUARDIAN = Keypair.random().publicKey();
const guardianSet = (n: number, guardian: string | null): RawLendEvent => ({
  id: `event-${String(n).padStart(4, "0")}`,
  ledger: 100 + n,
  txHash: `hash${n}`,
  topic: [sym("guardian_set"), new Address(SUPPLIER).toScVal()],
  value: map({ guardian: guardian ? new Address(guardian).toScVal() : xdr.ScVal.scvVoid() }),
});
const guardianPaused = (n: number): RawLendEvent => ({
  id: `event-${String(n).padStart(4, "0")}`,
  ledger: 100 + n,
  txHash: `hash${n}`,
  topic: [sym("guardian_paused"), new Address(GUARDIAN).toScVal()],
  value: map({}),
});

const pages = (...list: { events: unknown[]; cursor: string; latestLedger?: number }[]) => {
  let i = 0;
  return {
    getEvents: mock(async () => list[Math.min(i++, list.length - 1)]!),
  };
};
const cycle = (
  store: ReturnType<typeof fresh>,
  server: LendEventsCycleDeps["server"],
  deployLedger: number | undefined = DEPLOY_LEDGER,
) =>
  runLendEventsCycle({
    server,
    contractId: CONTRACT,
    store,
    deployLedger,
    decodeEvent: decodeLendEvent as LendEventsCycleDeps["decodeEvent"],
  });

describe("decodeLendEvent", () => {
  test("a position event keeps the txid as its subject", () => {
    const row = decodeLendEvent(repayFull(1), CONTRACT)!;
    expect(row).toMatchObject({ name: "repay_full", subject: TXID.toString("hex"), ledger: 101 });
    expect(JSON.parse(row.data)).toMatchObject({ repayer: SUPPLIER, p2wsh_script_pubkey: "0020" });
  });

  test("a deposit keeps the maturity of the loan", () => {
    const u32 = (n: number) => nativeToScVal(n, { type: "u32" });
    const event: RawLendEvent = {
      id: "event-0001",
      ledger: 101,
      txHash: "hash1",
      topic: [sym("deposit"), xdr.ScVal.scvBytes(TXID)],
      value: map({
        btc_satoshis: nativeToScVal(500_000n, { type: "u64" }),
        maturity_height: u32(295_680),
        timelock_height: u32(300_000),
        vout: u32(1),
      }),
    };
    const row = decodeLendEvent(event, CONTRACT)!;
    expect(row).toMatchObject({ name: "deposit", subject: TXID.toString("hex"), ledger: 101 });
    expect(JSON.parse(row.data)).toEqual({ btc_satoshis: "500000", maturity_height: 295_680, timelock_height: 300_000, vout: 1 });
  });

  test("a liquidation keeps its trigger, and one without it still decodes", () => {
    const fields = {
      bonus_paid: nativeToScVal(5n, { type: "i128" }),
      keeper: new Address(SUPPLIER).toScVal(),
      vout: nativeToScVal(1, { type: "u32" }),
    };
    const liquidate = (value: xdr.ScVal): RawLendEvent => ({
      id: "event-0001",
      ledger: 101,
      txHash: "hash1",
      topic: [sym("liquidate"), xdr.ScVal.scvBytes(TXID)],
      value,
    });
    const data = { bonus_paid: "5", keeper: SUPPLIER, vout: 1 };
    const before = decodeLendEvent(liquidate(map(fields)), CONTRACT)!;
    const after = decodeLendEvent(liquidate(map({ ...fields, trigger: xdr.ScVal.scvVec([sym("Maturity")]) })), CONTRACT)!;
    expect(JSON.parse(before.data)).toEqual(data);
    expect(JSON.parse(after.data)).toEqual({ ...data, trigger: ["Maturity"] });
    for (const row of [before, after]) {
      expect(row).toMatchObject({ name: "liquidate", subject: TXID.toString("hex") });
      expect(replay([row]).positions.get(outpointKey({ txid: row.subject, vout: 1 }))?.status).toBe("Liquidated");
    }
  });

  test("a supply event keeps the supplier, and large amounts lose nothing", () => {
    const row = decodeLendEvent(supply(1), CONTRACT)!;
    expect(row.subject).toBe(SUPPLIER);
    expect(JSON.parse(row.data).usdc_amount).toBe("5000000000000000000000");
  });

  test("administrative events are not archived", () => {
    expect(decodeLendEvent(paused(1), CONTRACT)).toBeNull();
    const admin = new Address(SUPPLIER).toScVal();
    const setters: [string, xdr.ScVal][] = [
      ["max_total_borrowed_set", map({ max_total_borrowed: i128(1_000_000_000n) })],
      ["borrow_timelock_margin_set", map({ borrow_timelock_margin_blocks: nativeToScVal(5_000, { type: "u32" }) })],
      ["max_tip_age_set", map({ max_tip_age_secs: nativeToScVal(3_600, { type: "u64" }) })],
      ["relayer_set", map({ new_relayer: new Address(GUARDIAN).toScVal() })],
      ["spv_contract_set", map({ new_spv_contract: new Address(GUARDIAN).toScVal() })],
    ];
    setters.forEach(([name, value], n) => {
      const event: RawLendEvent = { id: `event-${String(n + 2).padStart(4, "0")}`, ledger: 102 + n, txHash: `hash${n + 2}`, topic: [sym(name), admin], value };
      expect(decodeLendEvent(event, CONTRACT)).toBeNull();
    });
  });

  test("guardian_set keeps the admin as its subject and the guardian as its data", () => {
    const row = decodeLendEvent(guardianSet(1, GUARDIAN), CONTRACT)!;
    expect(row).toMatchObject({ name: "guardian_set", subject: SUPPLIER, ledger: 101 });
    expect(JSON.parse(row.data)).toEqual({ guardian: GUARDIAN });
  });

  test("guardian_set clearing the role records a null guardian", () => {
    const row = decodeLendEvent(guardianSet(1, null), CONTRACT)!;
    expect(JSON.parse(row.data)).toEqual({ guardian: null });
  });

  test("guardian_paused keeps the guardian as its subject", () => {
    const row = decodeLendEvent(guardianPaused(1), CONTRACT)!;
    expect(row).toMatchObject({ name: "guardian_paused", subject: GUARDIAN, ledger: 101 });
    expect(JSON.parse(row.data)).toEqual({});
  });

  test("written_off keeps the position txid as its subject and the loss split as its data", () => {
    const event: RawLendEvent = {
      id: "event-0001",
      ledger: 101,
      txHash: "hash1",
      topic: [sym("written_off"), xdr.ScVal.scvBytes(TXID)],
      value: map({
        debt: i128(2_000n),
        from_lenders: i128(1_500n),
        from_reserve: i128(500n),
        supply_index_after: i128(900n),
        supply_index_before: i128(1_000n),
        tip_height: nativeToScVal(2_905_041, { type: "u32" }),
        unabsorbed: i128(0n),
      }),
    };
    const row = decodeLendEvent(event, CONTRACT)!;
    expect(row).toMatchObject({ name: "written_off", subject: TXID.toString("hex"), ledger: 101 });
    expect(JSON.parse(row.data)).toEqual({
      debt: "2000",
      from_lenders: "1500",
      from_reserve: "500",
      supply_index_after: "900",
      supply_index_before: "1000",
      tip_height: 2905041,
      unabsorbed: "0",
    });
  });

  test("written_off from a contract with recovery decodes the old fields and the new ones by name", () => {
    const event: RawLendEvent = {
      id: "event-0001",
      ledger: 101,
      txHash: "hash1",
      topic: [sym("written_off"), xdr.ScVal.scvBytes(TXID)],
      value: map({
        debt: i128(2_000n),
        from_lenders: i128(1_500n),
        from_reserve: i128(500n),
        impaired_after: xdr.ScVal.scvBool(true),
        recovery_index: i128(1_000n),
        supply_index_after: i128(50n),
        supply_index_before: i128(1_000n),
        tip_height: nativeToScVal(2_905_041, { type: "u32" }),
        unabsorbed: i128(0n),
      }),
    };
    const row = decodeLendEvent(event, CONTRACT)!;
    expect(JSON.parse(row.data)).toEqual({
      debt: "2000",
      from_lenders: "1500",
      from_reserve: "500",
      impaired_after: true,
      recovery_index: "1000",
      supply_index_after: "50",
      supply_index_before: "1000",
      tip_height: 2905041,
      unabsorbed: "0",
    });
    expect(decodeRawXdr(row.rawXdr)).toEqual({ name: row.name, subject: row.subject, data: row.data });
  });

  test("loss_covered keeps the payer as its subject and the cover split as its data", () => {
    const event: RawLendEvent = {
      id: "event-0002",
      ledger: 102,
      txHash: "hash2",
      topic: [sym("loss_covered"), Address.fromString(SUPPLIER).toScVal()],
      value: map({
        impaired_after: xdr.ScVal.scvBool(false),
        recovery_index: i128(1_000n),
        refunded: i128(47n),
        supply_index_after: i128(1_000n),
        supply_index_before: i128(50n),
        to_lenders: i128(950n),
        to_unabsorbed: i128(3n),
        unabsorbed_after: i128(0n),
        used: i128(953n),
      }),
    };
    const row = decodeLendEvent(event, CONTRACT)!;
    expect(row).toMatchObject({ name: "loss_covered", subject: SUPPLIER, ledger: 102 });
    expect(JSON.parse(row.data)).toEqual({
      impaired_after: false,
      recovery_index: "1000",
      refunded: "47",
      supply_index_after: "1000",
      supply_index_before: "50",
      to_lenders: "950",
      to_unabsorbed: "3",
      unabsorbed_after: "0",
      used: "953",
    });
  });

  const u32 = (n: number) => nativeToScVal(n, { type: "u32" });
  const bytes = (length: number, fill: number) => xdr.ScVal.scvBytes(Buffer.alloc(length, fill));
  const keeper = new Address(SUPPLIER).toScVal();
  const position = xdr.ScVal.scvBytes(TXID);
  const settlementEvents: [string, xdr.ScVal[], xdr.ScVal, object][] = [
    [
      "ladder_stored",
      [position],
      map({ rung_txids: xdr.ScVal.scvVec([bytes(32, 1), bytes(32, 2)]), sigs: xdr.ScVal.scvVec([bytes(65, 3)]), vout: u32(1) }),
      { rung_txids: ["01".repeat(32), "02".repeat(32)], sigs: ["03".repeat(65)], vout: 1 },
    ],
    [
      "liquidation_opened",
      [position, keeper],
      map({ deadline_height: u32(900), debt: i128(5n), rung: u32(2), rung_txid: bytes(32, 2), trigger: xdr.ScVal.scvVec([sym("Price")]), vout: u32(1) }),
      { deadline_height: 900, debt: "5", rung: 2, rung_txid: "02".repeat(32), trigger: ["Price"], vout: 1 },
    ],
    [
      "rung_cosigned",
      [position],
      map({ rung: u32(2), rung_txid: bytes(32, 2), sig: bytes(65, 4), vout: u32(1) }),
      { rung: 2, rung_txid: "02".repeat(32), sig: "04".repeat(65), vout: 1 },
    ],
    [
      "liquidation_settled",
      [position],
      map({ rung_txid: bytes(32, 2), to_lenders: i128(5n), vout: u32(1) }),
      { rung_txid: "02".repeat(32), to_lenders: "5", vout: 1 },
    ],
    ["liquidation_refunded", [position, keeper], map({ amount: i128(5n), vout: u32(1) }), { amount: "5", vout: 1 }],
    // The superseded contract's event.
    ["liquidate", [position], map({ bonus_paid: i128(1n), keeper }), { bonus_paid: "1", keeper: SUPPLIER }],
  ];
  for (const [name, topics, value, data] of settlementEvents) {
    const event: RawLendEvent = { id: "event-0001", ledger: 101, txHash: "hash1", topic: [sym(name), ...topics], value };

    test(`${name} keeps the position txid as its subject`, () => {
      const row = decodeLendEvent(event, CONTRACT)!;
      expect(row).toMatchObject({ name, subject: TXID.toString("hex"), ledger: 101 });
      expect(JSON.parse(row.data)).toEqual(data);
      expect(decodeRawXdr(row.rawXdr)).toEqual({ name: row.name, subject: row.subject, data: row.data });
    });

    test(`${name} with no subject throws`, () => {
      expect(() => decodeLendEvent({ ...event, topic: [sym(name)] }, CONTRACT)).toThrow("no subject");
    });
  }

  test("an archived event with no subject throws instead of being skipped", () => {
    expect(() => decodeLendEvent({ ...repayFull(1), topic: [sym("repay_full")] }, CONTRACT)).toThrow("no subject");
  });

  test("raw_xdr decodes back to the stored columns", () => {
    for (const event of [repayFull(1), supply(2), guardianSet(3, GUARDIAN), guardianSet(4, null), guardianPaused(5)]) {
      const row = decodeLendEvent(event, CONTRACT)!;
      expect(decodeRawXdr(row.rawXdr)).toEqual({ name: row.name, subject: row.subject, data: row.data });
    }
  });
});

describe("runLendEventsCycle", () => {
  test("an empty archive starts from the deployment ledger", async () => {
    const server = pages({ events: [], cursor: cursorN(1) });
    await cycle(fresh(), server);
    expect(server.getEvents.mock.calls[0]).toEqual([expect.objectContaining({ startLedger: DEPLOY_LEDGER })] as never);
  });

  test("a new contract is read from its deployment ledger, and keeps the rows of the previous one", async () => {
    const store = fresh();
    await cycle(store, pages({ events: [supply(1)], cursor: cursorN(1) }, { events: [], cursor: cursorN(9) }));
    const server = pages({ events: [supply(2)], cursor: cursorN(2) }, { events: [], cursor: cursorN(3) });
    await runLendEventsCycle({
      server,
      contractId: "CNEXT",
      store,
      deployLedger: DEPLOY_LEDGER + 1,
      decodeEvent: decodeLendEvent as LendEventsCycleDeps["decodeEvent"],
    });
    expect(server.getEvents.mock.calls[0]).toEqual([expect.objectContaining({ startLedger: DEPLOY_LEDGER + 1 })] as never);
    expect(store.lastLedger("CNEXT")).toBe(102);
    expect(store.snapshot("CNEXT").cursor).toBe(cursorN(3));
    expect(store.list(CONTRACT)).toHaveLength(1);
    expect(store.readCursor(CONTRACT)).toBe(cursorN(9));
  });

  test("a single cursor from an older build is not used, because it names no contract", async () => {
    const file = dbFile();
    const old = new Database(file);
    old.exec("CREATE TABLE lend_events_cursor (id INTEGER PRIMARY KEY CHECK (id = 1), cursor TEXT NOT NULL)");
    old.run("INSERT INTO lend_events_cursor (id, cursor) VALUES (1, ?)", [cursorN(9)]);
    old.close();
    const server = pages({ events: [], cursor: cursorN(1) });
    await cycle(openLendEventStore(file), server);
    expect(server.getEvents.mock.calls[0]).toEqual([expect.objectContaining({ startLedger: DEPLOY_LEDGER })] as never);
  });

  test("an empty archive with no deployment ledger refuses to start", async () => {
    const store = fresh();
    const server = pages({ events: [], cursor: cursorN(1) });
    await expect(
      runLendEventsCycle({
        server,
        contractId: CONTRACT,
        store,
        deployLedger: undefined,
        decodeEvent: decodeLendEvent as LendEventsCycleDeps["decodeEvent"],
      }),
    ).rejects.toThrow("WRITZ_LEND_DEPLOY_LEDGER");
    expect(server.getEvents).not.toHaveBeenCalled();
  });

  test("reads every page in order, then stops on an empty page", async () => {
    const store = fresh();
    const server = pages(
      { events: [repayFull(1), paused(2)], cursor: cursorN(1) },
      { events: [supply(3)], cursor: cursorN(2) },
      { events: [], cursor: cursorN(3) },
    );
    await cycle(store, server);
    expect(store.list(CONTRACT).map((r) => r.name)).toEqual(["repay_full", "supply"]);
    expect(store.readCursor(CONTRACT)).toBe(cursorN(3));
    expect(store.lastLedger(CONTRACT)).toBe(103);
    expect(server.getEvents).toHaveBeenCalledTimes(3);
  });

  test("an empty page short of the latest ledger is not the tip", async () => {
    const store = fresh();
    // RPC scans at most a fixed ledger window per request: a quiet stretch
    // longer than that answers an empty page with the cursor partway.
    const server = pages(
      { events: [], cursor: cursorForLedger(10_000), latestLedger: 30_000 },
      { events: [supply(1)], cursor: cursorForLedger(20_000), latestLedger: 30_000 },
      { events: [], cursor: cursorForLedger(30_000), latestLedger: 30_000 },
    );
    expect(await cycle(store, server)).toBe(true);
    expect(store.list(CONTRACT).map((r) => r.name)).toEqual(["supply"]);
    expect(server.getEvents).toHaveBeenCalledTimes(3);
  });

  test("a duplicate event keeps one row", async () => {
    const store = fresh();
    await cycle(store, pages({ events: [repayFull(1), repayFull(1)], cursor: cursorN(1) }, { events: [], cursor: cursorN(2) }));
    expect(store.list(CONTRACT)).toHaveLength(1);
  });

  test("a malformed event stops the page with nothing written", async () => {
    const store = fresh();
    store.commit(CONTRACT, [], cursorN(5));
    const bad = { ...supply(2), topic: [sym("supply")] };
    await expect(cycle(store, pages({ events: [repayFull(1), bad], cursor: cursorN(6) }))).rejects.toThrow("no subject");
    expect(store.list(CONTRACT)).toEqual([]);
    expect(store.readCursor(CONTRACT)).toBe(cursorN(5));
  });

  test("a failure between two pages keeps the first and resumes after it", async () => {
    const file = dbFile();
    const store = openLendEventStore(file);
    let call = 0;
    const server = {
      getEvents: mock(async () => {
        if (++call === 1) return { events: [repayFull(1)], cursor: cursorN(1) };
        throw new Error("startLedger must be within the ledger range");
      }),
    };
    await expect(cycle(store, server)).rejects.toThrow("ledger range");
    const reopened = openLendEventStore(file);
    expect(reopened.readCursor(CONTRACT)).toBe(cursorN(1));
    const next = pages({ events: [supply(2)], cursor: cursorN(2) }, { events: [], cursor: cursorN(3) });
    await cycle(reopened, next);
    expect(next.getEvents.mock.calls[0]).toEqual([expect.objectContaining({ cursor: cursorN(1) })] as never);
    expect(reopened.list(CONTRACT).map((r) => r.id)).toEqual(["event-0001", "event-0002"]);
  });

  test("a bad cursor from the RPC writes no rows", async () => {
    const store = fresh();
    await expect(cycle(store, pages({ events: [repayFull(1)], cursor: "nope" }))).rejects.toThrow("Invalid");
    expect(store.list(CONTRACT)).toEqual([]);
  });

  test("each contract keeps its own rows", async () => {
    const store = fresh();
    await cycle(store, pages({ events: [repayFull(1)], cursor: cursorN(1) }, { events: [], cursor: cursorN(2) }));
    expect(store.list("COTHER")).toEqual([]);
    expect(store.lastLedger("COTHER")).toBeNull();
  });
});
