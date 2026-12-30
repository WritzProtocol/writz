import { describe, expect, test } from "bun:test";
import { Address, Keypair, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { ConfigError, loadConfigCheck } from "../src/config.ts";
import type { EventCheckContext } from "../src/checks/types.ts";
import { configChangeCheck } from "../src/checks/w8-config-changes.ts";
import { decodeConfigEvent } from "../src/stellar/config-events.ts";
import type { LendEvent } from "../src/stellar/lend-events.ts";
import { StateStore } from "../src/state.ts";
import { checkContext, FakeSource, FakeStellar, LEND_ID, SPV_ID } from "./helpers.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const ADMIN = Keypair.random().publicKey();
const GUARDIAN = Keypair.random().publicKey();
const ORACLE = "CCCQXNWQGLAAVGOB7YCZNWNHIC456LZXML55Z65OOXRTAZ5BIPNIZ3HB";
const RELAYER = Keypair.random().publicKey();
/** A borrow cap above 2^64, so the i128 data is decoded without a narrowing. */
const MAX_BORROWED = 12_345_678_901_234_567_890_123n;
const CONFIG_KEY = JSON.stringify(["Config"]);

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const addr = (a: string) => new Address(a).toScVal();
/** Event data as the contract encodes it: a map from field name to value, keys sorted. */
const map = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k]! })),
  );

let seq = 0;
/** A recorded event, decoded the way the event feed decodes it. */
function recorded(contractId: string, name: string, caller: string, data: xdr.ScVal, opts: { ledger?: number; txHash?: string; closedAt?: string } = {}): LendEvent {
  seq++;
  return {
    id: `ev-${seq}`,
    contractId,
    ledger: opts.ledger ?? 150,
    ledgerClosedAt: opts.closedAt ?? "2026-12-01T11:00:00Z",
    txHash: opts.txHash ?? seq.toString(16).padStart(64, "0"),
    topics: [sym(name), addr(caller)].map((t) => scValToNative(t)),
    value: scValToNative(data),
    inSuccessfulContractCall: true,
  };
}

/** One recorded event of every configuration event type, as the contract code defines them. */
const lendEvents = () => [
  recorded(LEND_ID, "paused_set", ADMIN, map({ paused: xdr.ScVal.scvBool(true) })),
  recorded(LEND_ID, "oracle_set", ADMIN, map({ new_oracle: addr(ORACLE) })),
  recorded(LEND_ID, "entry_ttl_set", ADMIN, map({ entry_ttl_ledgers: nativeToScVal(518_400, { type: "u32" }) })),
  recorded(LEND_ID, "guardian_set", ADMIN, map({ guardian: addr(GUARDIAN) })),
  recorded(LEND_ID, "guardian_set", ADMIN, map({ guardian: xdr.ScVal.scvVoid() })),
  recorded(LEND_ID, "guardian_paused", GUARDIAN, map({})),
  recorded(LEND_ID, "max_total_borrowed_set", ADMIN, map({ max_total_borrowed: nativeToScVal(MAX_BORROWED, { type: "i128" }) })),
  recorded(LEND_ID, "borrow_timelock_margin_set", ADMIN, map({ borrow_timelock_margin_blocks: nativeToScVal(5_000, { type: "u32" }) })),
  recorded(LEND_ID, "max_tip_age_set", ADMIN, map({ max_tip_age_secs: nativeToScVal(3_600, { type: "u64" }) })),
  recorded(LEND_ID, "relayer_set", ADMIN, map({ new_relayer: addr(RELAYER) })),
  recorded(LEND_ID, "spv_contract_set", ADMIN, map({ new_spv_contract: addr(SPV_ID) })),
];
const spvEvents = () => [
  recorded(SPV_ID, "ttls_set", ADMIN, map({ header_ttl_ledgers: nativeToScVal(1_555_200, { type: "u32" }), consumed_ttl_ledgers: nativeToScVal(3_110_400, { type: "u32" }) })),
  recorded(SPV_ID, "submitter_set", ADMIN, map({ submitter: addr(GUARDIAN) })),
  recorded(SPV_ID, "submitter_set", ADMIN, map({ submitter: xdr.ScVal.scvVoid() })),
  recorded(SPV_ID, "admin_set", ADMIN, map({ new_admin: addr(GUARDIAN) })),
];

function stellarWith(entries: { lend?: { hash: string; lastModified: number }; spv?: { hash: string; lastModified: number } } = {}) {
  const stellar = new FakeStellar();
  stellar.entryHashes.set(`${LEND_ID}.${CONFIG_KEY}`, entries.lend ?? { hash: "11".repeat(32), lastModified: 90 });
  stellar.entryHashes.set(`${SPV_ID}.${CONFIG_KEY}`, entries.spv ?? { hash: "22".repeat(32), lastModified: 80 });
  return stellar;
}

async function run(stellar: FakeStellar, store: StateStore, events: { lend?: LendEvent[]; spv?: LendEvent[] } = {}, planned: Record<string, string | undefined> = {}) {
  const { ctx } = await checkContext(stellar, [new FakeSource("a"), new FakeSource("b"), new FakeSource("c")], NOW);
  const check = configChangeCheck(loadConfigCheck(planned, NOW.getTime()), store);
  return check.run({ ...ctx, lendEvents: events.lend ?? [], spvEvents: events.spv ?? [], lendEventsFromLedger: 100, eventsToLedger: 200 } satisfies EventCheckContext);
}

/** A store past its first poll: the entry hashes are recorded. */
async function primed(stellar = stellarWith()) {
  const store = new StateStore(":memory:");
  await run(stellar, store);
  return store;
}

describe("W8 configuration events", () => {
  test("decodes every configuration event of both contracts", () => {
    expect(lendEvents().map((e) => decodeConfigEvent("writz-lend", e))).toEqual([
      { contract: "writz-lend", name: "paused_set", caller: ADMIN, fields: { paused: "true" } },
      { contract: "writz-lend", name: "oracle_set", caller: ADMIN, fields: { new_oracle: ORACLE } },
      { contract: "writz-lend", name: "entry_ttl_set", caller: ADMIN, fields: { entry_ttl_ledgers: "518400" } },
      { contract: "writz-lend", name: "guardian_set", caller: ADMIN, fields: { guardian: GUARDIAN } },
      { contract: "writz-lend", name: "guardian_set", caller: ADMIN, fields: { guardian: null } },
      { contract: "writz-lend", name: "guardian_paused", caller: GUARDIAN, fields: {} },
      { contract: "writz-lend", name: "max_total_borrowed_set", caller: ADMIN, fields: { max_total_borrowed: MAX_BORROWED.toString() } },
      { contract: "writz-lend", name: "borrow_timelock_margin_set", caller: ADMIN, fields: { borrow_timelock_margin_blocks: "5000" } },
      { contract: "writz-lend", name: "max_tip_age_set", caller: ADMIN, fields: { max_tip_age_secs: "3600" } },
      { contract: "writz-lend", name: "relayer_set", caller: ADMIN, fields: { new_relayer: RELAYER } },
      { contract: "writz-lend", name: "spv_contract_set", caller: ADMIN, fields: { new_spv_contract: SPV_ID } },
    ]);
    expect(spvEvents().map((e) => decodeConfigEvent("bitcoin-spv", e))).toEqual([
      { contract: "bitcoin-spv", name: "ttls_set", caller: ADMIN, fields: { header_ttl_ledgers: "1555200", consumed_ttl_ledgers: "3110400" } },
      { contract: "bitcoin-spv", name: "submitter_set", caller: ADMIN, fields: { submitter: GUARDIAN } },
      { contract: "bitcoin-spv", name: "submitter_set", caller: ADMIN, fields: { submitter: null } },
      { contract: "bitcoin-spv", name: "admin_set", caller: ADMIN, fields: { new_admin: GUARDIAN } },
    ]);
  });

  test("each unplanned configuration event pages once, naming the event, the caller and the transaction", async () => {
    const store = await primed();
    const lend = lendEvents();
    const spv = spvEvents();
    const findings = await run(stellarWith(), store, { lend, spv });
    expect(findings).toHaveLength(15);
    for (const f of findings) expect(f).toMatchObject({ severity: "page", notice: true, values: { planned: null } });
    const oracle = findings.find((f) => f.values.event === "oracle_set")!;
    expect(oracle).toMatchObject({ key: `event:${lend[1]!.id}`, values: { contract: "writz-lend", caller: ADMIN, txHash: lend[1]!.txHash, ledger: 150, fields: { new_oracle: ORACLE } } });
    expect(oracle.summary).toContain(`writz-lend oracle_set by ${ADMIN} in transaction ${lend[1]!.txHash}`);
    const admin = findings.find((f) => f.values.event === "admin_set")!;
    expect(admin.summary).toContain(`new_admin ${GUARDIAN}`);
  });

  test("user-flow events and events of failed calls raise nothing", async () => {
    const store = await primed();
    const deposit = recorded(LEND_ID, "deposit", ADMIN, map({}));
    deposit.topics = ["deposit", new Uint8Array(32)];
    const ladder = recorded(LEND_ID, "ladder_stored", ADMIN, map({}));
    ladder.topics = ["ladder_stored", new Uint8Array(32)];
    const writtenOff = recorded(LEND_ID, "written_off", ADMIN, map({}));
    writtenOff.topics = ["written_off", new Uint8Array(32)];
    const covered = recorded(LEND_ID, "loss_covered", ADMIN, map({ used: nativeToScVal(953n, { type: "i128" }) }));
    const failed = { ...recorded(LEND_ID, "paused_set", ADMIN, map({ paused: xdr.ScVal.scvBool(true) })), inSuccessfulContractCall: false };
    const liquidation = ["liquidation_opened", "rung_cosigned", "liquidation_settled", "liquidation_refunded", "overshoot_claimed", "keeper_refund_claimed", "liquidate"].map((name) => ({ ...recorded(LEND_ID, name, ADMIN, map({})), topics: [name, new Uint8Array(32)] }));
    expect(await run(stellarWith(), store, { lend: [deposit, ladder, writtenOff, covered, ...liquidation, failed] })).toEqual([]);
  });

  test("an event this watchtower does not know pages, from either contract", async () => {
    const store = await primed();
    const lend = recorded(LEND_ID, "fee_set", ADMIN, map({}));
    const spv = recorded(SPV_ID, "deposit", ADMIN, map({}));
    const findings = await run(stellarWith(), store, { lend: [lend], spv: [spv] });
    expect(findings.map((f) => [f.key, f.severity, f.values.event])).toEqual([
      [`event:${lend.id}`, "page", "fee_set"],
      [`event:${spv.id}`, "page", "deposit"],
    ]);
    expect(findings[0]!.summary).toContain("writz-lend emitted an event this watchtower does not know: fee_set");
  });

  test("consumer_set, which the light client no longer emits, pages as an unknown event", async () => {
    const store = await primed();
    const spv = recorded(SPV_ID, "consumer_set", ADMIN, map({ consumer: addr(LEND_ID), allowed: xdr.ScVal.scvBool(true) }));
    const findings = await run(stellarWith(), store, { spv: [spv] });
    expect(findings.map((f) => [f.key, f.severity, f.values.event])).toEqual([[`event:${spv.id}`, "page", "consumer_set"]]);
    expect(findings[0]!.summary).toContain("bitcoin-spv emitted an event this watchtower does not know: consumer_set");
  });

  test("a known event with another shape pages", async () => {
    const store = await primed();
    const extra = recorded(LEND_ID, "paused_set", ADMIN, map({ paused: xdr.ScVal.scvBool(true), until: nativeToScVal(5, { type: "u32" }) }));
    const wrongType = recorded(SPV_ID, "ttls_set", ADMIN, map({ header_ttl_ledgers: xdr.ScVal.scvBool(true), consumed_ttl_ledgers: nativeToScVal(1, { type: "u32" }) }));
    const noCaller = { ...recorded(LEND_ID, "oracle_set", ADMIN, map({ new_oracle: addr(ORACLE) })), topics: ["oracle_set"] };
    const findings = await run(stellarWith(), store, { lend: [extra, noCaller], spv: [wrongType] });
    expect(findings.map((f) => f.values.error)).toEqual([
      "paused_set data has fields paused, until, expected paused",
      "oracle_set does not carry its caller as its one other topic",
      "ttls_set.header_ttl_ledgers is not a u32",
    ]);
  });

  test("a u64 or i128 field of another type or out of range pages", async () => {
    const store = await primed();
    const tipAgeAsU32 = recorded(LEND_ID, "max_tip_age_set", ADMIN, map({ max_tip_age_secs: nativeToScVal(3_600, { type: "u32" }) }));
    const tipAgeNegative = recorded(LEND_ID, "max_tip_age_set", ADMIN, map({ max_tip_age_secs: nativeToScVal(-1n, { type: "i128" }) }));
    const tipAgeTooLarge = recorded(LEND_ID, "max_tip_age_set", ADMIN, map({ max_tip_age_secs: nativeToScVal(1n << 64n, { type: "u128" }) }));
    const capAsU32 = recorded(LEND_ID, "max_total_borrowed_set", ADMIN, map({ max_total_borrowed: nativeToScVal(1, { type: "u32" }) }));
    const capTooLarge = recorded(LEND_ID, "max_total_borrowed_set", ADMIN, map({ max_total_borrowed: nativeToScVal(1n << 127n, { type: "u128" }) }));
    const findings = await run(stellarWith(), store, { lend: [tipAgeAsU32, tipAgeNegative, tipAgeTooLarge, capAsU32, capTooLarge] });
    expect(findings.map((f) => [f.severity, f.values.error])).toEqual([
      ["page", "max_tip_age_set.max_tip_age_secs is not a u64"],
      ["page", "max_tip_age_set.max_tip_age_secs is not a u64"],
      ["page", "max_tip_age_set.max_tip_age_secs is not a u64"],
      ["page", "max_total_borrowed_set.max_total_borrowed is not an i128"],
      ["page", "max_total_borrowed_set.max_total_borrowed is not an i128"],
    ]);
  });
});

describe("W8 planned changes", () => {
  const expires = "2026-12-20T00:00:00Z";
  const planned = (entries: unknown[]) => ({ WATCHTOWER_W8_PLANNED: JSON.stringify(entries) });

  test("an event matching a planned change by its fields is info, and the entry is used once", async () => {
    const store = await primed();
    const env = planned([{ id: "rotate-oracle", contract: "writz-lend", event: "oracle_set", fields: { new_oracle: ORACLE, caller: ADMIN }, expires }]);
    const first = recorded(LEND_ID, "oracle_set", ADMIN, map({ new_oracle: addr(ORACLE) }));
    const [f] = await run(stellarWith(), store, { lend: [first] }, env);
    expect(f).toMatchObject({ severity: "info", values: { planned: "rotate-oracle" } });
    expect(f!.summary).toContain("planned change rotate-oracle");
    // The same event read again (a replayed poll) still matches.
    expect((await run(stellarWith(), store, { lend: [first] }, env))[0]!.severity).toBe("info");
    // A second change with the same parameters pages.
    const second = recorded(LEND_ID, "oracle_set", ADMIN, map({ new_oracle: addr(ORACLE) }));
    const [g] = await run(stellarWith(), store, { lend: [second] }, env);
    expect(g).toMatchObject({ severity: "page", values: { planned: null } });
    expect(g!.summary).toContain(`planned entries already used: rotate-oracle (used by event ${first.id})`);
  });

  test("a planned borrow cap matches the event's i128 value exactly", async () => {
    const store = await primed();
    const env = planned([{ id: "raise-cap", contract: "writz-lend", event: "max_total_borrowed_set", fields: { max_total_borrowed: MAX_BORROWED.toString() }, expires }]);
    const off = recorded(LEND_ID, "max_total_borrowed_set", ADMIN, map({ max_total_borrowed: nativeToScVal(MAX_BORROWED + 1n, { type: "i128" }) }));
    const exact = recorded(LEND_ID, "max_total_borrowed_set", ADMIN, map({ max_total_borrowed: nativeToScVal(MAX_BORROWED, { type: "i128" }) }));
    const findings = await run(stellarWith(), store, { lend: [off, exact] }, env);
    expect(findings.map((f) => [f.severity, f.values.planned])).toEqual([
      ["page", null],
      ["info", "raise-cap"],
    ]);
  });

  test("an event matching a planned transaction is info", async () => {
    const store = await primed();
    const e = recorded(SPV_ID, "admin_set", ADMIN, map({ new_admin: addr(GUARDIAN) }), { txHash: "ab".repeat(32) });
    const [f] = await run(stellarWith(), store, { spv: [e] }, planned([{ id: "admin-handover", txHash: "ab".repeat(32) }]));
    expect(f).toMatchObject({ severity: "info", values: { planned: "admin-handover" } });
  });

  test("other values, another caller, another contract or an expired entry do not match", async () => {
    const env = planned([
      { id: "pause", contract: "writz-lend", event: "paused_set", fields: { paused: false }, expires },
      { id: "by-guardian", contract: "writz-lend", event: "paused_set", fields: { caller: GUARDIAN }, expires },
      { id: "spv-ttls", contract: "bitcoin-spv", event: "ttls_set", fields: { header_ttl_ledgers: 17_280 }, expires },
      { id: "expired", contract: "writz-lend", event: "paused_set", fields: { paused: true }, expires: "2026-12-01T10:00:00Z" },
    ]);
    const store = await primed();
    const e = recorded(LEND_ID, "paused_set", ADMIN, map({ paused: xdr.ScVal.scvBool(true) }));
    const [f] = await run(stellarWith(), store, { lend: [e] }, env);
    expect(f).toMatchObject({ severity: "page", values: { planned: null } });
  });

  test.each([
    [[{ id: "x" }], /\.contract must be "writz-lend" or "bitcoin-spv"/],
    [[{ id: "x", txHash: "AB".repeat(32) }], /txHash must be 64 lowercase hex characters/],
    [[{ id: "x", txHash: "ab".repeat(32), expires }], /takes only id and txHash/],
    [[{ id: "x", contract: "writz-lend", event: "ttls_set", fields: { a: 1 }, expires }], /\.event must be one of paused_set/],
    [[{ id: "x", contract: "writz-lend", event: "oracle_set", fields: { oracle: ORACLE }, expires }], /fields\.oracle is not a field of oracle_set/],
    [[{ id: "x", contract: "writz-lend", event: "oracle_set", fields: {}, expires }], /fields must be an object with at least one field/],
    [[{ id: "x", contract: "writz-lend", event: "oracle_set", fields: { new_oracle: ORACLE } }], /expires must be an ISO 8601 time/],
    [[{ id: "x", contract: "writz-lend", event: "oracle_set", fields: { new_oracle: ORACLE }, expires: "2027-02-01T00:00:00Z" }], /at most 30 days ahead/],
    [[{ id: "x", txHash: "ab".repeat(32) }, { id: "x", txHash: "cd".repeat(32) }], /id x is used twice/],
    ["not json", /must be a JSON array/],
  ])("refuses planned changes %p", (entries, error) => {
    const raw = typeof entries === "string" ? entries : JSON.stringify(entries);
    expect(() => loadConfigCheck({ WATCHTOWER_W8_PLANNED: raw }, NOW.getTime())).toThrow(ConfigError);
    expect(() => loadConfigCheck({ WATCHTOWER_W8_PLANNED: raw }, NOW.getTime())).toThrow(error);
  });

  test("no planned changes by default, and an expired entry does not stop the service", () => {
    expect(loadConfigCheck({}, NOW.getTime())).toEqual({ planned: [] });
    expect(loadConfigCheck(planned([{ id: "old", contract: "bitcoin-spv", event: "admin_set", fields: { new_admin: GUARDIAN }, expires: "2026-01-01T00:00:00Z" }]), NOW.getTime()).planned).toHaveLength(1);
  });
});

describe("W8 configuration entries", () => {
  test("the first poll records each entry and says so", async () => {
    const store = new StateStore(":memory:");
    const findings = await run(stellarWith(), store);
    expect(findings.map((f) => [f.key, f.severity, f.notice])).toEqual([
      ["config-entry-baseline:writz-lend", "info", true],
      ["config-entry-baseline:bitcoin-spv", "info", true],
    ]);
    expect(await run(stellarWith(), store)).toEqual([]);
  });

  test("an entry changed without an event pages with the ledger and both hashes", async () => {
    const store = await primed();
    const findings = await run(stellarWith({ lend: { hash: "33".repeat(32), lastModified: 160 } }), store);
    expect(findings).toEqual([
      {
        key: `config-entry:writz-lend:${"33".repeat(32)}`,
        severity: "page",
        notice: true,
        summary: `writz-lend configuration entry changed without an event, in ledger 160 (hash ${"11".repeat(32)} to ${"33".repeat(32)})`,
        values: { contract: "writz-lend", ledger: 160, oldHash: "11".repeat(32), newHash: "33".repeat(32) },
        sources: [],
      },
    ]);
    expect(await run(stellarWith({ lend: { hash: "33".repeat(32), lastModified: 160 } }), store)).toEqual([]);
  });

  test("an entry changed in the ledger of a configuration event of that contract raises only the event", async () => {
    const store = await primed();
    const e = recorded(SPV_ID, "submitter_set", ADMIN, map({ submitter: addr(GUARDIAN) }), { ledger: 170 });
    const findings = await run(stellarWith({ spv: { hash: "44".repeat(32), lastModified: 170 } }), store, { spv: [e] });
    expect(findings.map((f) => f.key)).toEqual([`event:${e.id}`]);
  });

  test("an event of the other contract does not explain a change", async () => {
    const store = await primed();
    const e = recorded(LEND_ID, "paused_set", ADMIN, map({ paused: xdr.ScVal.scvBool(true) }), { ledger: 170 });
    const findings = await run(stellarWith({ spv: { hash: "44".repeat(32), lastModified: 170 } }), store, { lend: [e] });
    expect(findings.map((f) => f.key)).toEqual([`event:${e.id}`, `config-entry:bitcoin-spv:${"44".repeat(32)}`]);
  });

  test("an event read on an earlier poll still explains a change seen later", async () => {
    const store = await primed();
    const e = recorded(LEND_ID, "entry_ttl_set", ADMIN, map({ entry_ttl_ledgers: nativeToScVal(17_280, { type: "u32" }) }), { ledger: 180 });
    await run(stellarWith(), store, { lend: [e] });
    expect(await run(stellarWith({ lend: { hash: "55".repeat(32), lastModified: 180 } }), store)).toEqual([]);
  });

  test("an entry written after the last ledger the events cover is judged on the next poll", async () => {
    const store = await primed();
    expect(await run(stellarWith({ lend: { hash: "66".repeat(32), lastModified: 250 } }), store)).toEqual([]);
    const e = recorded(LEND_ID, "paused_set", ADMIN, map({ paused: xdr.ScVal.scvBool(false) }), { ledger: 250 });
    const { ctx } = await checkContext(stellarWith({ lend: { hash: "66".repeat(32), lastModified: 250 } }), [new FakeSource("a"), new FakeSource("b"), new FakeSource("c")], NOW);
    const findings = await configChangeCheck({ planned: [] }, store).run({ ...ctx, lendEvents: [e], spvEvents: [], lendEventsFromLedger: 201, eventsToLedger: 260 });
    expect(findings.map((f) => f.key)).toEqual([`event:${e.id}`]);
  });

  test("a contract without a configuration entry makes the run fail", async () => {
    const stellar = stellarWith();
    stellar.entryHashes.delete(`${SPV_ID}.${CONFIG_KEY}`);
    await expect(run(stellar, new StateStore(":memory:"))).rejects.toThrow("bitcoin-spv has no configuration entry");
  });
});
