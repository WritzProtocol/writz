import { describe, expect, test } from "bun:test";
import { loadAnomalyCheck } from "../src/config.ts";
import type { EventCheckContext } from "../src/checks/types.ts";
import { type AnomalyInput, borrowAnomalyCheck, evaluateAnomalies, median } from "../src/checks/w10-borrow-anomaly.ts";
import { DepositVerifier } from "../src/checks/w9-deposits.ts";
import type { Outpoint } from "../src/outpoint.ts";
import type { LendEvent } from "../src/stellar/lend-events.ts";
import { type ActivityRecord, StateStore } from "../src/state.ts";
import { internalHash } from "../src/stellar/spv.ts";
import { checkContext, FakeSource, FakeStellar, LEND_ID, RELAYER } from "./helpers.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-01T12:00:00Z");
const USDC = 10_000_000n;
const CAP = 50_000n * USDC;
const DEFAULTS = loadAnomalyCheck({});
const OTHER = "GCHNESNS4FNOBDO3C7EZOORKGW7CBVRWAQJGDBNNONVJFMJENBNPGHO4";

const tx = (n: number) => n.toString(16).padStart(64, "0");
let seq = 0;
const borrow = (atMs: number, usdc: bigint, txid = tx(1)): ActivityRecord => ({ eventId: `b${seq++}`, kind: "borrow", txid, vout: 0, amount: usdc * USDC, atMs });
const deposit = (atMs: number, txid: string, vout = 0): ActivityRecord => ({ eventId: `d${seq++}`, kind: "deposit", txid, vout, amount: 0n, atMs });

/** One borrow of `usdc` in the middle of each of the 168 hours before the last one. */
const steadyBorrows = (usdc: bigint) => Array.from({ length: 168 }, (_, k) => borrow(NOW - (k + 1) * HOUR - HOUR / 2, usdc));
const steadyDeposits = () => Array.from({ length: 168 }, (_, k) => deposit(NOW - (k + 1) * HOUR - HOUR / 2, tx(1000 + k)));

function input(activity: ActivityRecord[], over: Partial<AnomalyInput> = {}): AnomalyInput {
  return { activity, depositorOf: () => RELAYER, nowMs: NOW, coverageStartMs: NOW - 8 * 24 * HOUR, maxTotalBorrowed: CAP, ...over };
}

const rules = (activity: ActivityRecord[], over: Partial<AnomalyInput> = {}, config = DEFAULTS) =>
  evaluateAnomalies(input(activity, over), config).map((a) => [a.rule, a.severity]);

describe("W10 rules", () => {
  test("median", () => {
    expect(median([])).toBe(0n);
    expect(median([3n, 1n, 2n])).toBe(2n);
    expect(median([4n, 1n, 2n, 3n])).toBe(2n);
  });

  test("a quiet pool raises nothing", () => {
    expect(rules([])).toEqual([]);
    expect(rules(steadyBorrows(100n))).toEqual([]);
  });

  test("an empty history raises nothing and divides by nothing", () => {
    expect(rules([], { coverageStartMs: NOW, maxTotalBorrowed: 0n })).toEqual([]);
    expect(rules([borrow(NOW - 60_000, 900n)], { coverageStartMs: NOW, maxTotalBorrowed: 0n })).toEqual([]);
  });

  test("a legitimate spike under the thresholds raises nothing", () => {
    const activity = [...steadyBorrows(100n), borrow(NOW - 60_000, 900n), ...steadyDeposits(), ...[1, 2, 3, 4].map((i) => deposit(NOW - i * 60_000, tx(i)))];
    // Four new positions (under the floor of 5), two of them by one depositor (under 3).
    expect(rules(activity, { depositorOf: ({ txid }) => (txid === tx(1) || txid === tx(2) ? OTHER : txid) })).toEqual([]);
  });

  test("borrow volume pages at its multiple of the median, never below the floor", () => {
    // Median 100 USDC: the threshold is max(10 x 100, 1,000) = 1,000.
    expect(rules([...steadyBorrows(100n), borrow(NOW - 60_000, 999n)])).toEqual([]);
    expect(rules([...steadyBorrows(100n), borrow(NOW - 60_000, 1_000n)])).toEqual([["borrow-volume", "page"]]);
    // Median 200 USDC: the threshold is 2,000.
    expect(rules([...steadyBorrows(200n), borrow(NOW - 60_000, 1_999n)])).toEqual([]);
    expect(rules([...steadyBorrows(200n), borrow(NOW - 60_000, 2_000n)])).toEqual([["borrow-volume", "page"]]);
  });

  test("the median rules wait for 24 hours of history", () => {
    expect(rules([borrow(NOW - 60_000, 4_000n)], { coverageStartMs: NOW - 24 * HOUR })).toEqual([]);
    expect(rules([borrow(NOW - 60_000, 4_000n)], { coverageStartMs: NOW - 25 * HOUR })).toEqual([["borrow-volume", "page"]]);
  });

  test("cap share pages, then is critical", () => {
    const config = { ...DEFAULTS, volumeFloor: 10n ** 30n };
    expect(rules([borrow(NOW - 60_000, 4_999n)], {}, config)).toEqual([]);
    expect(rules([borrow(NOW - 60_000, 5_000n)], {}, config)).toEqual([["cap-share", "page"]]);
    expect(rules([borrow(NOW - 60_000, 12_500n)], {}, config)).toEqual([["cap-share", "critical"]]);
    // Only the last hour counts.
    expect(rules([borrow(NOW - HOUR, 12_500n)], {}, config)).toEqual([]);
  });

  test("new positions page at their multiple of the median, never below the floor", () => {
    const lastHour = (n: number) => Array.from({ length: n }, (_, i) => deposit(NOW - 60_000 - i, tx(i)));
    const many = { depositorOf: (p: Outpoint) => p.txid };
    expect(rules([...lastHour(4)], many)).toEqual([]);
    expect(rules([...lastHour(5)], many)).toEqual([["new-positions", "page"]]);
    expect(rules([...steadyDeposits(), ...lastHour(9)], many)).toEqual([]);
    expect(rules([...steadyDeposits(), ...lastHour(10)], many)).toEqual([["new-positions", "page"]]);
  });

  test("one depositor opening several positions within 24 hours pages, keyed by depositor", () => {
    const three = [1, 2, 3].map((i) => deposit(NOW - i * 5 * HOUR, tx(i)));
    const found = evaluateAnomalies(input(three), DEFAULTS);
    expect(found).toMatchObject([{ rule: "depositor", key: `depositor:${RELAYER}`, severity: "page", positions: [1, 2, 3].map((i) => ({ txid: tx(i), vout: 0 })), depositor: RELAYER }]);
    expect(rules(three.slice(0, 2))).toEqual([]);
    expect(rules([...three.slice(0, 2), deposit(NOW - 25 * HOUR, tx(9))])).toEqual([]);
    // A deposit whose depositor is not known yet is not counted.
    expect(rules(three, { depositorOf: (p) => (p.txid === tx(3) ? null : RELAYER) })).toEqual([]);
  });

  test("outputs of one transaction count as one position each, listed apart and for their own depositor", () => {
    const outputs = [0, 1, 2, 10].map((vout) => deposit(NOW - HOUR / 2, tx(1), vout));
    const found = evaluateAnomalies(input(outputs, { depositorOf: (p) => (p.vout === 10 ? OTHER : RELAYER) }), DEFAULTS);
    expect(found).toMatchObject([{ key: `depositor:${RELAYER}`, positions: [0, 1, 2].map((vout) => ({ txid: tx(1), vout })) }]);
    expect(found[0]!.summary).toContain("opened 3 positions within 24 hours");
  });
});

function lendEvent(kind: "borrow" | "deposit", txid: string, atMs: number, usdc = 0n, vout = 0): LendEvent {
  return {
    id: `${kind}-${txid.slice(-4)}-${vout}-${atMs}`,
    contractId: LEND_ID,
    ledger: 6_000_000,
    ledgerClosedAt: new Date(atMs).toISOString(),
    txHash: "ff".repeat(32),
    topics: [kind, Buffer.from(internalHash(txid))],
    value: kind === "borrow" ? { borrower: RELAYER, usdc_amount: usdc * USDC, vout } : { btc_satoshis: 1n, timelock_height: 1, vout },
    inSuccessfulContractCall: true,
  };
}

async function runCheck(store: StateStore, events: LendEvent[], nowMs = NOW) {
  const stellar = new FakeStellar();
  stellar.data.set(`${LEND_ID}.${JSON.stringify(["Config"])}`, { min_confirmations: 1, max_total_borrowed: CAP });
  stellar.reads.set(`${LEND_ID}.get_pool_totals`, { total_supply_assets: CAP, total_borrowed: 7_000n * USDC, reserve_usdc: 0n, available: 0n });
  stellar.closeTimes.set(100, NOW - 8 * 24 * HOUR);
  const { ctx, inconclusive } = await checkContext(stellar, [new FakeSource("a"), new FakeSource("b"), new FakeSource("c")], new Date(nowMs));
  const check = borrowAnomalyCheck(DEFAULTS, store, new DepositVerifier(store));
  const findings = await check.run({ ...ctx, lendEvents: events, spvEvents: [], lendEventsFromLedger: 100, eventsToLedger: 200 } satisfies EventCheckContext);
  return { findings, inconclusive };
}

function knownDeposit(store: StateStore, txid: string, verdict: "clean" | "failed" | "pending", depositor: string | null = RELAYER, vout = 0) {
  store.recordDeposit({ txid, vout, eventId: `dep-${txid}-${vout}`, ledger: 6_000_000, closedAtMs: NOW - 10 * HOUR });
  const failure = verdict === "failed" ? JSON.stringify({ key: `deposit:${txid}:${vout}`, summary: "", values: { txid, vout, failure: "wrong-amount" }, sources: [] }) : null;
  store.updateDeposit({ ...store.deposit({ txid, vout })!, depositor, verdict, failure });
}

describe("W10 check", () => {
  test("lists every position involved with its W9 result; amounts stay out of the values", async () => {
    const store = new StateStore(":memory:");
    knownDeposit(store, tx(1), "clean");
    knownDeposit(store, tx(2), "failed");
    // tx(3) has no deposit record; tx(4) is pending and its position cannot be read, so it stays pending.
    knownDeposit(store, tx(4), "pending");
    const events = [tx(1), tx(2), tx(3), tx(4)].map((t, i) => lendEvent("borrow", t, NOW - (i + 1) * 60_000, 1_500n));
    const { findings, inconclusive } = await runCheck(store, events);
    expect(inconclusive).toEqual([]);
    expect(findings.map((f) => [f.key, f.severity])).toEqual([
      ["borrow-volume", "page"],
      ["cap-share", "page"],
    ]);
    expect(findings[0]!.values).toEqual({
      rule: "borrow-volume",
      positions: [
        { txid: tx(1), vout: 0, w9: "clean" },
        { txid: tx(2), vout: 0, w9: "failed: wrong-amount" },
        { txid: tx(3), vout: 0, w9: "not-seen" },
        { txid: tx(4), vout: 0, w9: "pending" },
      ],
    });
    expect(findings[1]!.summary).toContain("6000 USDC borrowed in the last hour, 12% of max_total_borrowed 50000 USDC; pool total borrowed 7000 USDC");
    // A minute later the window has moved, the values have not.
    const later = await runCheck(store, [], NOW + 60_000);
    expect(later.findings[0]!.values).toEqual(findings[0]!.values);
  });

  test("two positions of one transaction are listed apart, each with its own W9 result", async () => {
    const store = new StateStore(":memory:");
    knownDeposit(store, tx(1), "clean", RELAYER, 0);
    knownDeposit(store, tx(1), "failed", OTHER, 1);
    const { findings } = await runCheck(store, [0, 1].map((vout) => lendEvent("borrow", tx(1), NOW - 60_000, 3_000n, vout)));
    expect(findings[0]!.values.positions).toEqual([
      { txid: tx(1), vout: 0, w9: "clean" },
      { txid: tx(1), vout: 1, w9: "failed: wrong-amount" },
    ]);
    expect(findings[0]!.summary).toContain(`W9: ${tx(1)}:0 clean, ${tx(1)}:1 failed: wrong-amount`);
  });

  test("keeps its history across polls, from the first ledger read", async () => {
    const store = new StateStore(":memory:");
    await runCheck(store, [lendEvent("borrow", tx(1), NOW - 3 * HOUR, 10n)]);
    expect(store.marker("W10.coverage-start")).toBe(NOW - 8 * 24 * HOUR);
    expect(store.activitySince(0)).toHaveLength(1);
    await runCheck(store, [lendEvent("borrow", tx(1), NOW - 3 * HOUR, 10n)]);
    expect(store.activitySince(0)).toHaveLength(1);
  });

  test("a burst read two hours late still pages once, judged on the hour it happened in", async () => {
    const store = new StateStore(":memory:");
    expect((await runCheck(store, [])).findings).toEqual([]);
    // Three borrows within minutes, read only two hours later (a restart or a catch-up backlog).
    const burst = [1, 2, 3].map((i) => lendEvent("borrow", tx(i), NOW + i * 60_000, 2_000n));
    const late = await runCheck(store, burst, NOW + 2 * HOUR + 3 * 60_000);
    expect(late.findings.map((f) => [f.key, f.severity])).toEqual([
      ["borrow-volume", "page"],
      ["cap-share", "page"],
    ]);
    expect(late.findings[1]!.summary).toContain(`6000 USDC borrowed in the last hour, 12% of max_total_borrowed 50000 USDC (in the hour to ${new Date(NOW + 3 * 60_000).toISOString()})`);
    expect(late.findings[0]!.values.positions).toEqual([1, 2, 3].map((i) => ({ txid: tx(i), vout: 0, w9: "not-seen" })));
    // Read again, the same events are not judged twice; the burst is over now.
    expect((await runCheck(store, burst, NOW + 2 * HOUR + 4 * 60_000)).findings).toEqual([]);
  });

  test("of the instants a key is found at, the highest severity is kept", async () => {
    const store = new StateStore(":memory:");
    await runCheck(store, []);
    // Page after the first borrow (10% of the cap), critical after the second (30%).
    const events = [lendEvent("borrow", tx(1), NOW + 60_000, 5_000n), lendEvent("borrow", tx(2), NOW + 120_000, 10_000n)];
    const { findings } = await runCheck(store, events, NOW + 2 * HOUR);
    expect(findings.map((f) => [f.key, f.severity])).toEqual([
      ["borrow-volume", "page"],
      ["cap-share", "critical"],
    ]);
  });

  test("a recent deposit whose depositor is not known yet makes the run inconclusive", async () => {
    const store = new StateStore(":memory:");
    knownDeposit(store, tx(1), "pending", null);
    const { inconclusive } = await runCheck(store, [lendEvent("deposit", tx(1), NOW - 60_000)]);
    expect(inconclusive).toEqual(["the depositor of 1 recent deposits is not known yet"]);
  });
});
