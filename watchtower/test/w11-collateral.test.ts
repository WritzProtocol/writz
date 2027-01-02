import { describe, expect, test } from "bun:test";
import type { Outspend } from "../src/bitcoin/source.ts";
import { loadCollateralCheck } from "../src/config.ts";
import { collateralCheck } from "../src/checks/w11-collateral.ts";
import type { Outpoint } from "../src/outpoint.ts";
import { StateStore } from "../src/state.ts";
import { internalHash } from "../src/stellar/spv.ts";
import { checkContext, FakeSource, FakeStellar, hashAt, LEND_ID, RELAYER } from "./helpers.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const TXID = "c0".repeat(32);
const SPENDER = "5e".repeat(32);
const DEPOSIT_HEIGHT = 300_000;
const TIMELOCK = 300_500;
const VOUT = 1;
const POSITION = { txid: TXID, vout: VOUT };
const KEY = `collateral:${TXID}:${VOUT}`;
const internalHex = (txid: string) => Buffer.from(internalHash(txid)).toString("hex");

const unspent: Outspend = { status: "unspent", spendingTxid: null, spendingHeight: null };
const spentAt = (height: number): Outspend => ({ status: "spent-confirmed", spendingTxid: SPENDER, spendingHeight: height });
/** Bitcoin Core's answer: it cannot name the spender or its block. */
const spentCore: Outspend = { status: "spent-confirmed", spendingTxid: null, spendingHeight: null };
const spentMempool: Outspend = { status: "spent-mempool", spendingTxid: SPENDER, spendingHeight: null };

type Status = "Active" | "Closed" | "Liquidating" | "Liquidated" | "Defaulted";

function position(status: Status = "Active") {
  return {
    btc_satoshis: 20_000n,
    usdc_debt: 55_000_000n,
    p2wsh_script_pubkey: Buffer.from("0020" + "6b".repeat(32), "hex"),
    timelock_height: TIMELOCK,
    depositor: RELAYER,
    status: [status],
    collateral_vout: VOUT,
    maturity_height: TIMELOCK - 4_320,
  };
}

/** writz-lend answering `get_position` with each status in turn, the last one from then on. */
function stellarWith(...statuses: (Status | null)[]) {
  const stellar = new FakeStellar();
  let read = 0;
  const list = statuses.length > 0 ? statuses : ["Active" as const];
  stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)}:${VOUT})`, () => {
    const s = list[Math.min(read++, list.length - 1)]!;
    return s === null ? null : position(s);
  });
  return stellar;
}

/** A source answering for the collateral output, at a tip height. */
function source(label: string, answer: Outspend | Error, tip = TIMELOCK + 10) {
  const s = new FakeSource(label);
  s.tip = tip;
  s.outspends.set(`${TXID}:${VOUT}`, answer);
  return s;
}

/** A store with one clean deposit, paid to the position in output 1 of a block at DEPOSIT_HEIGHT. */
function storeWithDeposit() {
  const store = new StateStore(":memory:");
  addDeposit(store, POSITION);
  return store;
}

function addDeposit(store: StateStore, position: Outpoint, ledger = 1) {
  store.recordDeposit({ ...position, eventId: `ev${ledger}`, ledger, closedAtMs: 0 });
  store.recordCleanDeposit(store.deposit(position)!, { blockHash: hashAt(DEPOSIT_HEIGHT), height: DEPOSIT_HEIGHT });
}

async function run(stellar: FakeStellar, sources: FakeSource[], store = storeWithDeposit(), checkPerRun = 100) {
  const { ctx, inconclusive } = await checkContext(stellar, sources, NOW);
  const findings = await collateralCheck({ everyMs: 600_000, checkPerRun }, store).run(ctx);
  return { findings, inconclusive, store };
}

describe("W11 collateral spent while its loan is open", () => {
  test("unspent collateral raises nothing", async () => {
    expect(await run(stellarWith(), [source("a", unspent), source("b", unspent), source("c", unspent)])).toMatchObject({ findings: [], inconclusive: [] });
  });

  test("spent below the time lock is critical, naming the position, the spender and the debt", async () => {
    const { findings, inconclusive } = await run(stellarWith(), [source("a", spentAt(TIMELOCK - 1)), source("b", spentAt(TIMELOCK - 1)), source("c", spentCore)]);
    expect(inconclusive).toEqual([]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      key: KEY,
      severity: "critical",
      values: { ...POSITION, status: "confirmed", spendingTxids: [SPENDER], timelockHeight: TIMELOCK, spendHeight: TIMELOCK - 1, heightFrom: "spending-block" },
      sources: ["a", "b", "c"],
    });
    expect(findings[0]!.summary).toContain(`by ${SPENDER} at height ${TIMELOCK - 1}`);
    expect(findings[0]!.summary).toContain("debt 5.5 USDC");
    expect(findings[0]!.summary).toContain("only the cooperative path could spend it");
  });

  test("spent at the time lock is a page", async () => {
    const { findings } = await run(stellarWith(), [source("a", spentAt(TIMELOCK)), source("b", spentAt(TIMELOCK)), source("c", spentAt(TIMELOCK))]);
    expect(findings[0]).toMatchObject({ severity: "page", values: { spendHeight: TIMELOCK } });
    expect(findings[0]!.summary).toContain("the borrower used the time-lock exit");
  });

  test("spent after the time lock is a page", async () => {
    const { findings } = await run(stellarWith(), [source("a", spentAt(TIMELOCK + 7)), source("b", spentAt(TIMELOCK + 7)), source("c", spentCore)]);
    expect(findings[0]).toMatchObject({ severity: "page", values: { spendHeight: TIMELOCK + 7 } });
  });

  test("a closed or liquidated position whose collateral is spent raises nothing, and is not watched again", async () => {
    for (const status of ["Closed", "Liquidated"] as const) {
      const sources = [source("a", spentAt(TIMELOCK - 1)), source("b", spentAt(TIMELOCK - 1)), source("c", spentCore)];
      const { findings, store } = await run(stellarWith(status), sources);
      expect(findings).toEqual([]);
      expect(store.watchedCollateral(10)).toEqual([]);
    }
  });

  /** A position being liquidated, whose escrow selected the transaction `rung`. */
  function liquidating(rung: string | null, ...statuses: Status[]) {
    const stellar = stellarWith(...(statuses.length > 0 ? statuses : ["Liquidating" as const]));
    stellar.reads.set(`${LEND_ID}.get_escrow(${internalHex(TXID)}:${VOUT})`, rung === null ? null : { rung_txid: Buffer.from(internalHash(rung)) });
    return stellar;
  }
  const RUNG = "1f".repeat(31) + "20";
  const spentBy = (spendingTxid: string, spendingHeight: number | null = TIMELOCK - 1): Outspend => ({ status: spendingHeight === null ? "spent-mempool" : "spent-confirmed", spendingTxid, spendingHeight });

  test("a position being liquidated is watched while unspent, and its selected transaction raises nothing", async () => {
    for (const answer of [unspent, spentBy(RUNG), spentBy(RUNG, null), spentBy(RUNG, TIMELOCK + 3)]) {
      const { findings, inconclusive, store } = await run(liquidating(RUNG), [source("a", answer), source("b", answer), source("c", answer.status === "unspent" ? unspent : spentCore)]);
      expect({ findings, inconclusive }).toEqual({ findings: [], inconclusive: [] });
      expect(store.watchedCollateral(10).map((w) => w.txid)).toEqual([TXID]);
    }
  });

  test("any other spend of a position being liquidated is critical, whatever its height", async () => {
    for (const height of [null, TIMELOCK - 1, TIMELOCK + 7]) {
      const { findings, store } = await run(liquidating(RUNG), [source("a", spentBy(SPENDER, height)), source("b", spentBy(SPENDER, height)), source("c", spentCore)]);
      expect(findings).toMatchObject([{ key: KEY, severity: "critical", values: { selectedTxid: RUNG } }]);
      expect(findings[0]!.summary).toContain(`spent by ${SPENDER} and not by ${RUNG}`);
      expect(store.watchedCollateral(10).map((w) => w.txid)).toEqual([TXID]);
    }
  });

  test("sources naming different spenders of a position being liquidated are critical", async () => {
    const { findings } = await run(liquidating(RUNG), [source("a", spentBy(RUNG)), source("b", spentBy(SPENDER)), source("c", spentCore)]);
    expect(findings[0]).toMatchObject({ severity: "critical" });
    expect(findings[0]!.summary).toContain(`spent by ${SPENDER} and not`);
  });

  test("a spend of a position being liquidated that no source names, or one without its escrow, is inconclusive", async () => {
    const unnamed = await run(liquidating(RUNG), [source("a", spentCore), source("b", spentCore), source("c", new Error("down"))]);
    expect(unnamed).toMatchObject({ findings: [], inconclusive: ["collateral not checked: no agreeing source names the spender of collateral being liquidated"] });
    const missing = await run(liquidating(null), [source("a", spentBy(RUNG)), source("b", spentBy(RUNG)), source("c", spentCore)]);
    expect(missing).toMatchObject({ findings: [], inconclusive: ["collateral not checked: writz-lend has no escrow for a position being liquidated"] });
  });

  test("a loan liquidated or settled while the spend was looked up is judged by its new status", async () => {
    const sources = () => [source("a", spentBy(RUNG)), source("b", spentBy(RUNG)), source("c", spentCore)];
    const opened = await run(liquidating(RUNG, "Active", "Liquidating"), sources());
    expect(opened).toMatchObject({ findings: [], inconclusive: [] });
    expect(opened.store.watchedCollateral(10)).toHaveLength(1);
    const settled = await run(liquidating(RUNG, "Liquidating", "Liquidated"), sources());
    expect(settled).toMatchObject({ findings: [], inconclusive: [] });
    expect(settled.store.watchedCollateral(10)).toEqual([]);
  });

  test("a refunded liquidation is watched as an open loan: a spend by the transaction it had selected is critical", async () => {
    const quiet = await run(liquidating(RUNG), [source("a", unspent), source("b", unspent), source("c", unspent)]);
    expect(quiet.findings).toEqual([]);
    const sources = () => [source("a", spentBy(RUNG)), source("b", spentBy(RUNG)), source("c", spentCore)];
    const { findings, store } = await run(liquidating(RUNG, "Active"), sources(), quiet.store);
    expect(findings).toMatchObject([{ key: KEY, severity: "critical", values: { spendHeight: TIMELOCK - 1 } }]);
    expect(findings[0]!.summary).toContain(`by ${RUNG}`);
    expect(store.watchedCollateral(10).map((w) => w.txid)).toEqual([TXID]);
    const refundedMeanwhile = await run(liquidating(RUNG, "Liquidating", "Active"), sources());
    expect(refundedMeanwhile.findings).toMatchObject([{ severity: "critical" }]);
  });

  test("a written-off position whose collateral is spent before the time lock is critical, and is still watched", async () => {
    const { findings, store } = await run(stellarWith("Defaulted"), [source("a", spentAt(TIMELOCK - 1)), source("b", spentAt(TIMELOCK - 1)), source("c", spentCore)]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ key: KEY, severity: "critical", values: { spendHeight: TIMELOCK - 1, timelockHeight: TIMELOCK } });
    expect(findings[0]!.summary).toContain(`Collateral of written-off position ${TXID}`);
    expect(findings[0]!.summary).toContain("only the cooperative path could spend it");
    expect(findings[0]!.summary).not.toContain("debt");
    expect(store.watchedCollateral(10).map((w) => w.txid)).toEqual([TXID]);
  });

  test("a written-off position whose collateral is spent at or after the time lock raises nothing, and is not watched again", async () => {
    for (const height of [TIMELOCK, TIMELOCK + 7]) {
      const { findings, store } = await run(stellarWith("Defaulted"), [source("a", spentAt(height)), source("b", spentAt(height)), source("c", spentCore)]);
      expect(findings).toEqual([]);
      expect(store.watchedCollateral(10)).toEqual([]);
    }
  });

  test("a written-off position with unspent collateral is watched until the tip reaches its time lock", async () => {
    const below = await run(stellarWith("Defaulted"), [source("a", unspent, TIMELOCK - 1), source("b", unspent, TIMELOCK - 1), source("c", unspent, TIMELOCK - 1)]);
    expect(below).toMatchObject({ findings: [], inconclusive: [] });
    expect(below.store.watchedCollateral(10).map((w) => w.txid)).toEqual([TXID]);
    const at = await run(stellarWith("Defaulted"), [source("a", unspent, TIMELOCK), source("b", unspent, TIMELOCK), source("c", unspent, TIMELOCK)], below.store);
    expect(at).toMatchObject({ findings: [], inconclusive: [] });
    expect(at.store.watchedCollateral(10)).toEqual([]);
  });

  test("a position written off while the spend was looked up is still judged against its time lock", async () => {
    const { findings } = await run(stellarWith("Active", "Defaulted"), [source("a", spentAt(TIMELOCK - 1)), source("b", spentAt(TIMELOCK - 1)), source("c", spentCore)]);
    expect(findings[0]).toMatchObject({ severity: "critical", values: { spendHeight: TIMELOCK - 1 } });
  });

  test("a position closed while the spend was looked up raises nothing", async () => {
    const { findings } = await run(stellarWith("Active", "Closed"), [source("a", spentAt(TIMELOCK - 1)), source("b", spentAt(TIMELOCK - 1)), source("c", spentCore)]);
    expect(findings).toEqual([]);
  });

  test("a source that disagrees with the other two raises nothing", async () => {
    expect((await run(stellarWith(), [source("a", unspent), source("b", unspent), source("c", spentAt(TIMELOCK - 1))])).findings).toEqual([]);
    expect((await run(stellarWith(), [source("a", spentAt(TIMELOCK - 1)), source("b", unspent), source("c", unspent)])).findings).toEqual([]);
  });

  test("Bitcoin Core and Esplora agree on spent even though Core names no spender", async () => {
    const { findings } = await run(stellarWith(), [source("a", spentCore), source("b", spentAt(TIMELOCK - 3)), source("c", new Error("down"))]);
    expect(findings[0]).toMatchObject({ severity: "critical", values: { spendHeight: TIMELOCK - 3 } });
  });

  test("a spend no agreeing source dates is judged at the sources' tip", async () => {
    const below = await run(stellarWith(), [source("a", spentMempool, TIMELOCK - 2), source("b", spentMempool, TIMELOCK - 2), source("c", spentCore, TIMELOCK - 2)]);
    expect(below.findings[0]).toMatchObject({ severity: "critical", values: { status: "confirmed", spendHeight: null, heightFrom: "tip" } });
    expect(below.findings[0]!.summary).toContain(`at height ${TIMELOCK - 2} (the sources' tip)`);
    const after = await run(stellarWith(), [source("a", spentMempool), source("b", spentMempool), source("c", new Error("down"))]);
    expect(after.findings[0]).toMatchObject({ severity: "page", values: { status: "mempool", spendingTxids: [SPENDER] } });
  });

  test("each source is given the deposit's block, for a pruned node", async () => {
    const hints: (string | undefined)[] = [];
    const sources = [source("a", unspent), source("b", unspent), source("c", unspent)];
    for (const s of sources) {
      const answer = s.outspend.bind(s);
      s.outspend = (txid: string, vout: number, hint?: { blockHash?: string }) => (hints.push(hint?.blockHash), answer(txid, vout));
    }
    await run(stellarWith(), sources);
    expect(hints).toEqual([hashAt(DEPOSIT_HEIGHT), hashAt(DEPOSIT_HEIGHT), hashAt(DEPOSIT_HEIGHT)]);
  });

  test("without a quorum the run is inconclusive and an open finding stays open", async () => {
    const store = storeWithDeposit();
    await run(stellarWith(), [source("a", spentAt(TIMELOCK - 1)), source("b", spentAt(TIMELOCK - 1)), source("c", spentCore)], store);
    const { findings, inconclusive } = await run(stellarWith(), [source("a", unspent), source("b", new Error("down")), source("c", spentCore)], store);
    expect(inconclusive).toEqual(["collateral not checked: no quorum on whether collateral is spent"]);
    expect(findings.map((f) => f.key)).toEqual([KEY]);
  });

  test("a finding resolves once the sources agree the collateral is unspent again", async () => {
    const store = storeWithDeposit();
    await run(stellarWith(), [source("a", spentAt(TIMELOCK - 1)), source("b", spentAt(TIMELOCK - 1)), source("c", spentCore)], store);
    expect((await run(stellarWith(), [source("a", unspent), source("b", unspent), source("c", unspent)], store)).findings).toEqual([]);
  });

  test("a deposit not yet clean is not watched, and one W9 found failed keeps no finding here", async () => {
    const store = storeWithDeposit();
    await run(stellarWith(), [source("a", spentAt(TIMELOCK - 1)), source("b", spentAt(TIMELOCK - 1)), source("c", spentCore)], store);
    store.updateDeposit({ ...store.deposit(POSITION)!, verdict: "failed", failure: "{}" });
    expect(store.watchedCollateral(10)).toEqual([]);
    expect(store.collateralFailures()).toEqual([]);
  });

  test("two positions of one transaction are watched apart: spending or closing one leaves the other as it was", async () => {
    const store = storeWithDeposit();
    addDeposit(store, { txid: TXID, vout: 2 }, 2);
    const stellar = stellarWith();
    const second = `${LEND_ID}.get_position(${internalHex(TXID)}:2)`;
    stellar.reads.set(second, { ...position(), collateral_vout: 2, usdc_debt: 20_000_000n });
    const answering = (first: Outspend, other: Outspend) => ["a", "b", "c"].map((l) => (s => (s.outspends.set(`${TXID}:2`, other), s))(source(l, first)));
    const keys = async (first: Outspend, other: Outspend) => (await run(stellar, answering(first, other), store)).findings.map((f) => f.key);

    expect(await keys(unspent, unspent)).toEqual([]);
    const spent = await run(stellar, answering(unspent, spentAt(TIMELOCK - 1)), store);
    expect(spent.findings).toMatchObject([{ key: `collateral:${TXID}:2`, severity: "critical", values: { txid: TXID, vout: 2, spendingTxids: [SPENDER] } }]);
    expect(spent.findings[0]!.summary).toContain("debt 2 USDC");
    expect(await keys(spentAt(TIMELOCK - 1), spentAt(TIMELOCK - 1))).toEqual([KEY, `collateral:${TXID}:2`]);

    // The second one closes: it is not watched again, and the first keeps its finding.
    stellar.reads.set(second, { ...position("Closed"), collateral_vout: 2 });
    expect(await keys(spentAt(TIMELOCK - 1), spentAt(TIMELOCK - 1))).toEqual([KEY]);
    expect(store.watchedCollateral(10).map((w) => w.vout)).toEqual([VOUT]);
  });

  test("checks at most the per-run budget, least recently checked first", async () => {
    const store = storeWithDeposit();
    const other = "c1".repeat(32);
    addDeposit(store, { txid: other, vout: VOUT }, 2);
    const stellar = stellarWith();
    stellar.reads.set(`${LEND_ID}.get_position(${internalHex(other)}:${VOUT})`, position());
    const sources = [source("a", unspent), source("b", unspent), source("c", unspent)].map((s) => (s.outspends.set(`${other}:${VOUT}`, unspent), s));
    await run(stellar, sources, store, 1);
    expect(store.watchedCollateral(10).map((w) => w.txid)).toEqual([other, TXID]);
    await run(stellar, sources, store, 1);
    expect(store.watchedCollateral(10).map((w) => w.txid)).toEqual([TXID, other]);
  });

  test("the interval and the budget are configuration", () => {
    expect(loadCollateralCheck({})).toEqual({ everyMs: 600_000, checkPerRun: 100 });
    expect(loadCollateralCheck({ WATCHTOWER_W11_EVERY_MINUTES: "5", WATCHTOWER_W11_CHECK_PER_RUN: "20" })).toEqual({ everyMs: 300_000, checkPerRun: 20 });
    expect(() => loadCollateralCheck({ WATCHTOWER_W11_EVERY_MINUTES: "0" })).toThrow(/at least 1/);
    expect(() => loadCollateralCheck({ WATCHTOWER_W11_CHECK_PER_RUN: "1001" })).toThrow(/at most 1000/);
  });
});
