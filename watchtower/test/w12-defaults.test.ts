import { describe, expect, test } from "bun:test";
import { loadDefaultCheck } from "../src/config.ts";
import { BACKOFF_MAX_MS, defaultCheck, writeOffHeight } from "../src/checks/w12-defaults.ts";
import { StateStore } from "../src/state.ts";
import { internalHash } from "../src/stellar/spv.ts";
import { type WriteOffChain, type WriteOffOutcome, WriteOffSendError } from "../src/writeoff/chain.ts";
import { checkContext, contractHash, FakeSource, FakeStellar, hashAt, LEND_ID, RELAYER, SPV_ID } from "./helpers.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const TXID = "c0".repeat(32);
const OTHER = "d0".repeat(32);
const TIMELOCK = 300_500;
/** The first light-client height at which writz-lend accepts `write_off`: H - 287. */
const W = TIMELOCK - 287;
const ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VOUT = 1;
const POSITION = { txid: TXID, vout: VOUT };
const internalHex = (txid: string) => Buffer.from(internalHash(txid)).toString("hex");

type Status = "Active" | "Closed" | "Liquidating" | "Liquidated" | "Defaulted";

function position(status: Status = "Active", debt = 55_000_000n, timelock = TIMELOCK) {
  return { btc_satoshis: 20_000n, usdc_debt: debt, p2wsh_script_pubkey: Buffer.from("0020" + "6b".repeat(32), "hex"), timelock_height: timelock, depositor: RELAYER, status: [status], collateral_vout: VOUT, maturity_height: timelock - 4_320 };
}

/** writz-lend and bitcoin-spv answering for positions, with the light client at `lightTip`. */
function chainState(lightTip: number | null, positions: Record<string, ReturnType<typeof position> | (() => ReturnType<typeof position>)> = { [TXID]: position() }) {
  const stellar = new FakeStellar();
  stellar.reads.set(`${SPV_ID}.get_best_tip`, () => (tip.height === null ? null : { hash: contractHash(hashAt(tip.height)), height: tip.height, chainwork: 1n }));
  for (const [txid, p] of Object.entries(positions)) stellar.reads.set(`${LEND_ID}.get_position(${internalHex(txid)}:${VOUT})`, p);
  const tip = { height: lightTip };
  return { stellar, tip };
}

/** Three sources at a tip height, or unavailable. */
function sources(height: number | Error) {
  return ["a", "b", "c"].map((label) => {
    const s = new FakeSource(label);
    s.tip = height;
    return s;
  });
}

/** A write-off sender that records every call and answers with the outcomes given, the last from then on. */
function fakeChain(...outcomes: (WriteOffOutcome | Error)[]) {
  const calls: string[] = [];
  const vouts: number[] = [];
  const list: (WriteOffOutcome | Error)[] = outcomes.length > 0 ? outcomes : [{ kind: "sent", transaction: "ab".repeat(32), feeStroops: 150_000 }];
  const chain: WriteOffChain = {
    account: ACCOUNT,
    maxFeeStroops: 10_100_000,
    async writeOff(txid, vout) {
      const o = list[Math.min(calls.length, list.length - 1)]!;
      calls.push(txid);
      vouts.push(vout);
      if (o instanceof Error) throw o;
      return o;
    },
  };
  return { chain, calls, vouts };
}

function storeWith(...txids: string[]) {
  const store = new StateStore(":memory:");
  txids.forEach((txid, i) => store.recordDeposit({ txid, vout: VOUT, eventId: `ev${i}`, ledger: i + 1, closedAtMs: 0 }));
  return store;
}

const link = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;

/** One run of a new check: each call is a fresh process over the same state, as after a restart. */
async function run(stellar: FakeStellar, srcs: FakeSource[], store: StateStore, chain?: WriteOffChain, env: Record<string, string> = {}, now = NOW) {
  const { ctx, inconclusive } = await checkContext(stellar, srcs, now);
  const check = defaultCheck(loadDefaultCheck(env), store, { writeOff: chain, txLink: link });
  const findings = await check.run(ctx);
  return { findings, inconclusive };
}

/** Several runs of one check, as one process, at the given times. */
async function runs(stellar: FakeStellar, srcs: FakeSource[], store: StateStore, chain: WriteOffChain, times: Date[], env: Record<string, string> = {}) {
  const check = defaultCheck(loadDefaultCheck(env), store, { writeOff: chain, txLink: link });
  const out = [];
  for (const now of times) {
    const { ctx, inconclusive } = await checkContext(stellar, srcs, now);
    out.push({ findings: await check.run(ctx), inconclusive });
  }
  return out;
}

const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const chargedFailure = (fee = 150_000) => new WriteOffSendError("write_off transaction ab ended FAILED", fee);

describe("W12 unpaid loans and write-off", () => {
  test("the write-off height is the timelock height minus 287", () => {
    expect(writeOffHeight(TIMELOCK)).toBe(W);
    expect(writeOffHeight(100)).toBe(0);
  });

  test("no write-off at the last liquidatable height, one at the first height after", async () => {
    const { stellar, tip } = chainState(W - 1);
    const store = storeWith(TXID);
    const { chain, calls, vouts } = fakeChain();
    const before = await run(stellar, sources(W - 1), store, chain);
    expect(calls).toEqual([]);
    expect(before.findings).toMatchObject([{ key: `default:${TXID}:${VOUT}`, severity: "critical", values: { state: "not-liquidated" } }]);
    expect(before.findings[0]!.summary).toContain("not liquidated, 1 blocks before write-off");

    tip.height = W;
    const at = await run(stellar, sources(W), store, chain);
    expect(calls).toEqual([TXID]);
    expect(vouts).toEqual([VOUT]);
    expect(at.inconclusive).toEqual([]);
    expect(at.findings).toHaveLength(1);
    expect(at.findings[0]).toMatchObject({
      key: `written-off:${TXID}:${VOUT}`,
      severity: "page",
      notice: true,
      values: { ...POSITION, transaction: "ab".repeat(32), link: `https://stellar.expert/explorer/testnet/tx/${"ab".repeat(32)}`, account: ACCOUNT },
    });
    expect(store.writeOff(POSITION)).toMatchObject({ transaction: "ab".repeat(32), sentAt: NOW.getTime() });
  });

  test("is idempotent across runs and restarts: a written-off position is never sent again", async () => {
    let status: Status = "Active";
    const { stellar } = chainState(W + 5, { [TXID]: () => position(status, status === "Defaulted" ? 0n : 55_000_000n) });
    const store = storeWith(TXID);
    const { chain, calls } = fakeChain();
    await run(stellar, sources(W + 5), store, chain);
    expect(calls).toHaveLength(1);
    status = "Defaulted";
    // A new check over the same store, as after a restart.
    expect((await run(stellar, sources(W + 6), store, chain)).findings).toEqual([]);
    expect((await run(stellar, sources(W + 7), store, chain)).findings).toEqual([]);
    expect(calls).toHaveLength(1);
    // Written off: never read again.
    stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)}:${VOUT})`, new Error("must not be read"));
    expect(await run(stellar, sources(W + 8), store, chain)).toEqual({ findings: [], inconclusive: [] });
  });

  test("a position written off, repaid or liquidated by someone else meanwhile raises nothing", async () => {
    const { stellar } = chainState(W);
    const { chain, calls } = fakeChain({ kind: "refused", error: "PositionNotActive" });
    expect(await run(stellar, sources(W), storeWith(TXID), chain)).toEqual({ findings: [], inconclusive: [] });
    expect(calls).toEqual([TXID]);
  });

  test("an unpaid loan pages from 1,008 blocks before its write-off height, and is critical from 144", async () => {
    const cases: [number, string | null, string | null][] = [
      [W - 1_009, null, null],
      [W - 1_008, "page", "unpaid"],
      [W - 145, "page", "unpaid"],
      [W - 144, "critical", "not-liquidated"],
    ];
    for (const [height, severity, state] of cases) {
      const { stellar } = chainState(height);
      const { findings } = await run(stellar, sources(height), storeWith(TXID), fakeChain().chain);
      if (severity === null) expect(findings, String(height)).toEqual([]);
      else expect(findings, String(height)).toMatchObject([{ key: `default:${TXID}:${VOUT}`, severity, values: { ...POSITION, timelockHeight: TIMELOCK, writeOffHeight: W, state } }]);
    }
    const { stellar } = chainState(W - 1_008);
    const { findings } = await run(stellar, sources(W - 1_008), storeWith(TXID));
    expect(findings[0]!.summary).toMatch(/^Position (c0)+:1 is unpaid, 1008 blocks before write-off: debt 5\.5 USDC/);
  });

  test("a loan with no debt, closed or liquidated raises nothing, and a closed one is not read again", async () => {
    for (const p of [position("Active", 0n), position("Closed", 0n), position("Liquidated", 0n)]) {
      const { stellar } = chainState(W + 10, { [TXID]: p });
      const { chain, calls } = fakeChain();
      expect((await run(stellar, sources(W + 10), storeWith(TXID), chain)).findings).toEqual([]);
      expect(calls).toEqual([]);
    }
    const { stellar } = chainState(W + 10, { [TXID]: position("Closed", 0n) });
    const store = storeWith(TXID);
    await run(stellar, sources(W + 10), store);
    stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)}:${VOUT})`, new Error("must not be read"));
    expect(await run(stellar, sources(W + 10), store)).toEqual({ findings: [], inconclusive: [] });
  });

  test("a loan being liquidated raises nothing before or after its write-off height, and is read until it settles", async () => {
    let status: Status = "Liquidating";
    const { stellar, tip } = chainState(W - 100, { [TXID]: () => position(status) });
    const store = storeWith(TXID);
    const { chain, calls } = fakeChain();
    for (const height of [W - 100, W, TIMELOCK + 10]) {
      tip.height = height;
      expect(await run(stellar, sources(height), store, chain), String(height)).toEqual({ findings: [], inconclusive: [] });
      expect(store.openLoans().map((l) => l.txid)).toEqual([TXID]);
    }
    expect(calls).toEqual([]);
    status = "Liquidated";
    await run(stellar, sources(TIMELOCK + 10), store, chain);
    expect(store.openLoans()).toEqual([]);
  });

  test("a refunded liquidation is an unpaid loan again: reported, then written off at its height", async () => {
    let status: Status = "Liquidating";
    const { stellar, tip } = chainState(W - 100, { [TXID]: () => position(status) });
    const store = storeWith(TXID);
    const { chain, calls } = fakeChain();
    await run(stellar, sources(W - 100), store, chain);
    expect(store.openLoans()).toMatchObject([{ txid: TXID, liquidating: true }]);
    status = "Active";
    const refunded = await run(stellar, sources(W - 100), store, chain);
    expect(refunded.findings).toMatchObject([{ key: `default:${TXID}:${VOUT}`, severity: "critical", values: { state: "not-liquidated" } }]);
    expect(store.openLoans()).toMatchObject([{ txid: TXID, liquidating: false }]);
    expect(calls).toEqual([]);
    tip.height = W;
    await run(stellar, sources(W), store, chain);
    expect(calls).toEqual([TXID]);
  });

  test("with the job off nothing is sent and a default is critical", async () => {
    const { stellar } = chainState(W);
    const { findings, inconclusive } = await run(stellar, sources(W), storeWith(TXID));
    expect(inconclusive).toEqual([]);
    expect(findings).toMatchObject([{ key: `default:${TXID}:${VOUT}`, severity: "critical", values: { state: "job-off" } }]);
    expect(findings[0]!.summary).toContain("the write-off job is off");
  });

  test("a light-client tip the Bitcoin sources do not confirm sends nothing and is critical", async () => {
    const { stellar } = chainState(W + 3);
    const { chain, calls } = fakeChain();
    const { findings, inconclusive } = await run(stellar, sources(W - 1), storeWith(TXID), chain);
    expect(calls).toEqual([]);
    expect(inconclusive).toEqual([]);
    expect(findings).toMatchObject([{ key: `default:${TXID}:${VOUT}`, severity: "critical", values: { state: "light-client-ahead" }, sources: ["a", "b", "c"] }]);
    expect(findings[0]!.summary).toContain(`light client tip ahead of the Bitcoin sources for a write-off: bitcoin-spv is at ${W + 3}, the sources at ${W - 1}`);
  });

  test("without a quorum on the sources' tip nothing is sent, the default is critical and the run is inconclusive", async () => {
    const { stellar } = chainState(W);
    const { chain, calls } = fakeChain();
    const { findings, inconclusive } = await run(stellar, sources(new Error("down")), storeWith(TXID), chain);
    expect(calls).toEqual([]);
    expect(findings).toMatchObject([{ key: `default:${TXID}:${VOUT}`, severity: "critical", values: { state: "unconfirmed" } }]);
    expect(findings[0]!.summary).toContain("in default on the light client, unconfirmed by the Bitcoin sources");
    expect(inconclusive).toEqual(["no quorum on the sources' tip height: 1 positions in default on the light client, no write-off sent"]);
  });

  test("a failed write-off is critical and retried on the next run", async () => {
    const { stellar } = chainState(W);
    const store = storeWith(TXID);
    const { chain, calls } = fakeChain(new Error("rpc down"), { kind: "sent", transaction: "cd".repeat(32), feeStroops: 150_000 });
    const first = await run(stellar, sources(W), store, chain);
    expect(first.findings).toMatchObject([{ key: `default:${TXID}:${VOUT}`, severity: "critical", values: { state: "failed" } }]);
    expect(first.findings[0]!.summary).toContain("write_off failed and is retried on the next run: rpc down");
    expect(store.writeOff(POSITION)).toBeNull();
    const second = await run(stellar, sources(W), store, chain);
    expect(calls).toEqual([TXID, TXID]);
    expect(second.findings).toMatchObject([{ key: `written-off:${TXID}:${VOUT}`, values: { transaction: "cd".repeat(32) } }]);
  });

  test("another refusal by writz-lend is critical and simulated again on the next run", async () => {
    const { stellar } = chainState(W);
    const { chain } = fakeChain({ kind: "refused", error: "StaleBitcoinTip" });
    const { findings } = await run(stellar, sources(W), storeWith(TXID), chain);
    expect(findings).toMatchObject([{ key: `default:${TXID}:${VOUT}`, severity: "critical", values: { state: "refused:StaleBitcoinTip" } }]);
  });

  test("sends at most WATCHTOWER_W12_WRITE_OFFS_PER_RUN per run, closest to its write-off height first", async () => {
    const { stellar } = chainState(W + 50, { [TXID]: position("Active", 1n, TIMELOCK + 10), [OTHER]: position() });
    const { chain, calls } = fakeChain();
    const { findings } = await run(stellar, sources(W + 50), storeWith(TXID, OTHER), chain, { WATCHTOWER_W12_WRITE_OFFS_PER_RUN: "1" });
    expect(calls).toEqual([OTHER]);
    expect(findings.map((f) => [f.key, f.values.state ?? null])).toEqual([
      [`written-off:${OTHER}:${VOUT}`, null],
      [`default:${TXID}:${VOUT}`, "queued"],
    ]);
  });

  test("reads at most WATCHTOWER_W12_READS_PER_RUN positions, and is inconclusive when more need reading", async () => {
    const { stellar } = chainState(W - 2_000, { [TXID]: position(), [OTHER]: position() });
    const store = storeWith(TXID, OTHER);
    const { inconclusive } = await run(stellar, sources(W - 2_000), store, undefined, { WATCHTOWER_W12_READS_PER_RUN: "1" });
    expect(inconclusive).toEqual(["1 positions left unread: more than WATCHTOWER_W12_READS_PER_RUN need reading"]);
    // Both timelocks are now known and far from their write-off height: nothing needs reading.
    expect((await run(stellar, sources(W - 2_000), store, undefined, { WATCHTOWER_W12_READS_PER_RUN: "1" })).inconclusive).toEqual([]);
    stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)}:${VOUT})`, new Error("must not be read"));
    expect((await run(stellar, sources(W - 2_000), store)).inconclusive).toEqual([]);
  });

  test("reads a position being liquidated only after every other one", async () => {
    const stuck = ["a1", "a2"].map((b) => b.repeat(32));
    const { stellar, tip } = chainState(W - 2_000, {
      [stuck[0]!]: position("Liquidating", 1n, TIMELOCK - 500),
      [stuck[1]!]: position("Liquidating", 1n, TIMELOCK - 400),
      [TXID]: position(),
    });
    const store = storeWith(...stuck, TXID);
    const { chain, calls } = fakeChain();
    await run(stellar, sources(W - 2_000), store, chain);
    tip.height = W;
    // A loan never read may be in default: it goes before them too.
    stellar.reads.set(`${LEND_ID}.get_position(${internalHex(OTHER)}:${VOUT})`, position("Active", 1n, TIMELOCK - 10));
    store.recordDeposit({ txid: OTHER, vout: VOUT, eventId: "later", ledger: 9, closedAtMs: 0 });
    const { inconclusive } = await run(stellar, sources(W), store, chain, { WATCHTOWER_W12_READS_PER_RUN: "2" });
    expect(calls).toEqual([OTHER, TXID]);
    expect(inconclusive).toEqual(["2 positions left unread: more than WATCHTOWER_W12_READS_PER_RUN need reading"]);
  });

  test("a position that cannot be read, or a light client without a tip, makes the run inconclusive", async () => {
    const { stellar, tip } = chainState(W);
    stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)}:${VOUT})`, new Error("rpc down"));
    expect((await run(stellar, sources(W), storeWith(TXID))).inconclusive).toEqual(["positions not read: rpc down"]);
    tip.height = null;
    expect(await run(stellar, sources(W), storeWith(TXID))).toEqual({ findings: [], inconclusive: ["bitcoin-spv has no tip"] });
  });

  test("a signed send that fails backs its position off, doubling up to once an hour", async () => {
    const { stellar } = chainState(W);
    const store = storeWith(TXID);
    const { chain, calls } = fakeChain(chargedFailure());
    // Minutes 0, 0.5 (waits), 1, 2 (waits), 3, then far later the wait is at most an hour.
    const out = await runs(stellar, sources(W), store, chain, [at(0), at(0.5), at(1), at(2), at(3)], { WATCHTOWER_W12_MAX_CONSECUTIVE_FAILURES: "100" });
    expect(calls).toHaveLength(3);
    expect(out.map((o) => o.findings[0]!.values.state)).toEqual(["failed", "failed", "failed", "failed", "failed"]);
    expect(out[1]!.findings[0]!.summary).toContain(`retried after ${at(1).toISOString()}`);
    expect(store.writeOffBackoff(POSITION)).toEqual({ failures: 3, nextAttemptMs: at(7).getTime() });
    store.setWriteOffBackoff(POSITION, { failures: 20, nextAttemptMs: 0 });
    await runs(stellar, sources(W), store, chain, [at(10)], { WATCHTOWER_W12_MAX_CONSECUTIVE_FAILURES: "100" });
    expect(store.writeOffBackoff(POSITION)).toEqual({ failures: 21, nextAttemptMs: at(10).getTime() + BACKOFF_MAX_MS });
  });

  test("a failure before signing costs nothing and is not backed off", async () => {
    const { stellar } = chainState(W);
    const store = storeWith(TXID);
    const { chain, calls } = fakeChain(new WriteOffSendError("rpc down", null));
    await runs(stellar, sources(W), store, chain, [at(0), at(0.1)]);
    expect(calls).toHaveLength(2);
    expect(store.writeOffBackoff(POSITION)).toBeNull();
    expect(store.writeOffFeesSince(0)).toBe(0);
  });

  test("stops sending after WATCHTOWER_W12_MAX_CONSECUTIVE_FAILURES failed sends in a row, until a restart", async () => {
    const txids = ["a1", "a2", "a3", "a4"].map((p) => p.repeat(32));
    const { stellar } = chainState(W, Object.fromEntries(txids.map((t) => [t, position()])));
    const store = storeWith(...txids);
    const { chain, calls } = fakeChain(chargedFailure());
    const [first, second] = await runs(stellar, sources(W), store, chain, [at(0), at(120)]);
    // Three failures in the first run trip the breaker before the fourth is sent.
    expect(calls).toEqual(txids.slice(0, 3));
    expect(first!.findings.find((f) => f.key === "write-off-stopped")).toMatchObject({ severity: "critical" });
    expect(first!.findings.find((f) => f.key === `default:${txids[3]}:${VOUT}`)?.values.state).toBe("stopped");
    expect(second!.findings.find((f) => f.key === "write-off-stopped")).toBeDefined();
    expect(calls).toHaveLength(3);
    // A restart clears the breaker: sending resumes, and trips it again after three more failures.
    expect(store.marker("W12.consecutive-failures")).toBe(3);
    await run(stellar, sources(W), store, chain, {}, at(121));
    expect(calls).toHaveLength(6);
    expect(store.marker("W12.consecutive-failures")).toBe(3);
  });

  test("a confirmed send resets the run of failures", async () => {
    const { stellar } = chainState(W, { [TXID]: position(), [OTHER]: position() });
    const store = storeWith(TXID, OTHER);
    const { chain } = fakeChain(chargedFailure(), chargedFailure(), { kind: "sent", transaction: "ab".repeat(32), feeStroops: 1 }, chargedFailure());
    // Two failures, then a minute later both retry in the same process: the first is
    // confirmed and resets the run, the second fails again. Without the reset it would be 3.
    await runs(stellar, sources(W), store, chain, [at(0), at(1)]);
    expect(store.marker("W12.consecutive-failures")).toBe(1);
  });

  test("sends nothing once one more write-off could take the last 24 hours past the fee cap, across restarts", async () => {
    const { stellar } = chainState(W);
    const store = storeWith(TXID);
    const env = { WATCHTOWER_W12_DAILY_FEE_CAP_STROOPS: "20000000", WATCHTOWER_W12_MAX_CONSECUTIVE_FAILURES: "100" };
    const { chain, calls } = fakeChain(chargedFailure(10_000_000));
    // A failure charged 1 XLM; with 2 XLM of cap and 1.01 XLM per send at most, the next would exceed it.
    await run(stellar, sources(W), store, chain, env, at(0));
    const capped = await run(stellar, sources(W), store, chain, env, at(120));
    expect(calls).toHaveLength(1);
    expect(capped.findings.find((f) => f.key === `default:${TXID}:${VOUT}`)?.values.state).toBe("fee-cap");
    expect(capped.findings.find((f) => f.key === "write-off-fee-cap")).toMatchObject({ severity: "critical", values: { dailyFeeCapStroops: 20_000_000 } });
    // A day after the charged send it has left the window.
    await run(stellar, sources(W), store, chain, env, at(24 * 60 + 1));
    expect(calls).toHaveLength(2);
  });

  test("a position already written off is never sent again, even if writz-lend still reports it active", async () => {
    const { stellar } = chainState(W);
    const store = storeWith(TXID);
    store.recordWriteOff({ ...POSITION, transaction: "ee".repeat(32), sentAt: 0 });
    const { chain, calls } = fakeChain();
    const { findings } = await run(stellar, sources(W), store, chain);
    expect(calls).toEqual([]);
    expect(findings).toMatchObject([{ key: `default:${TXID}:${VOUT}`, severity: "critical", values: { state: "already-written-off" } }]);
  });

  describe("two positions of one transaction", () => {
    const SECOND = { txid: TXID, vout: 2 };
    const second = (status: Status = "Active") => ({ ...position(status, 20_000_000n), collateral_vout: 2 });
    /** Both in default, the second recorded after the first. */
    function both() {
      const { stellar } = chainState(W);
      stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)}:2)`, second());
      const store = storeWith(TXID);
      store.recordDeposit({ ...SECOND, eventId: "second", ledger: 2, closedAtMs: 0 });
      return { stellar, store };
    }
    const states = (findings: { key: string; values: Record<string, unknown> }[]) => findings.map((f) => [f.key, f.values.state ?? null]);

    test("are both written off, in one run or in two", async () => {
      const one = both();
      const first = fakeChain();
      const { findings } = await run(one.stellar, sources(W), one.store, first.chain);
      expect(first.vouts).toEqual([VOUT, 2]);
      expect(states(findings)).toEqual([[`written-off:${TXID}:${VOUT}`, null], [`written-off:${TXID}:2`, null]]);
      expect(findings[1]!.summary).toContain("debt 2 USDC taken off the books");

      const two = both();
      const { chain, vouts } = fakeChain();
      const env = { WATCHTOWER_W12_WRITE_OFFS_PER_RUN: "1" };
      expect(states((await run(two.stellar, sources(W), two.store, chain, env)).findings)).toEqual([[`written-off:${TXID}:${VOUT}`, null], [`default:${TXID}:2`, "queued"]]);
      two.stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)}:${VOUT})`, position("Defaulted", 0n));
      expect(states((await run(two.stellar, sources(W), two.store, chain, env)).findings)).toEqual([[`written-off:${TXID}:2`, null]]);
      expect(vouts).toEqual([VOUT, 2]);
    });

    test("back off apart, and one written off leaves the other's backoff as it was", async () => {
      const { stellar, store } = both();
      // The first fails after signing, the second is confirmed.
      const { chain, vouts } = fakeChain(chargedFailure(), { kind: "sent", transaction: "ab".repeat(32), feeStroops: 1 });
      const { findings } = await run(stellar, sources(W), store, chain);
      expect(vouts).toEqual([VOUT, 2]);
      expect(states(findings)).toEqual([[`default:${TXID}:${VOUT}`, "failed"], [`written-off:${TXID}:2`, null]]);
      expect(store.writeOffBackoff(POSITION)).toEqual({ failures: 1, nextAttemptMs: at(1).getTime() });
      expect(store.writeOffBackoff(SECOND)).toBeNull();
      expect(store.writeOff(POSITION)).toBeNull();
      expect(store.writeOff(SECOND)).toMatchObject({ ...SECOND, transaction: "ab".repeat(32) });
    });

    test("closing one leaves the other followed and written off", async () => {
      const { stellar, store } = both();
      stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)}:${VOUT})`, position("Closed", 0n));
      const { chain, vouts } = fakeChain();
      await run(stellar, sources(W), store, chain);
      expect(vouts).toEqual([2]);
      expect(store.openLoans().map((l) => l.vout)).toEqual([2]);
    });
  });
});
