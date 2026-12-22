import { describe, expect, test } from "bun:test";
import { loadDefaultCheck } from "../src/config.ts";
import { defaultCheck, writeOffHeight } from "../src/checks/w12-defaults.ts";
import { StateStore } from "../src/state.ts";
import { internalHash } from "../src/stellar/spv.ts";
import type { WriteOffChain, WriteOffOutcome } from "../src/writeoff/chain.ts";
import { checkContext, contractHash, FakeSource, FakeStellar, hashAt, LEND_ID, RELAYER, SPV_ID } from "./helpers.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const TXID = "c0".repeat(32);
const OTHER = "d0".repeat(32);
const TIMELOCK = 300_500;
/** The first light-client height at which writz-lend accepts `write_off`: H - 287. */
const W = TIMELOCK - 287;
const ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const internalHex = (txid: string) => Buffer.from(internalHash(txid)).toString("hex");

type Status = "Active" | "Closed" | "Liquidated" | "Defaulted";

function position(status: Status = "Active", debt = 55_000_000n, timelock = TIMELOCK) {
  return { btc_satoshis: 20_000n, usdc_debt: debt, p2wsh_script_pubkey: Buffer.from("0020" + "6b".repeat(32), "hex"), timelock_height: timelock, depositor: RELAYER, status: [status] };
}

/** writz-lend and bitcoin-spv answering for positions, with the light client at `lightTip`. */
function chainState(lightTip: number | null, positions: Record<string, ReturnType<typeof position> | (() => ReturnType<typeof position>)> = { [TXID]: position() }) {
  const stellar = new FakeStellar();
  stellar.reads.set(`${SPV_ID}.get_best_tip`, () => (tip.height === null ? null : { hash: contractHash(hashAt(tip.height)), height: tip.height, chainwork: 1n }));
  for (const [txid, p] of Object.entries(positions)) stellar.reads.set(`${LEND_ID}.get_position(${internalHex(txid)})`, p);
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
  const list = outcomes.length > 0 ? outcomes : [{ kind: "sent", transaction: "ab".repeat(32) } as const];
  const chain: WriteOffChain = {
    account: ACCOUNT,
    async writeOff(txid) {
      const o = list[Math.min(calls.length, list.length - 1)]!;
      calls.push(txid);
      if (o instanceof Error) throw o;
      return o;
    },
  };
  return { chain, calls };
}

function storeWith(...txids: string[]) {
  const store = new StateStore(":memory:");
  txids.forEach((txid, i) => store.recordDeposit({ txid, eventId: `ev${i}`, ledger: i + 1, closedAtMs: 0 }));
  return store;
}

async function run(stellar: FakeStellar, srcs: FakeSource[], store: StateStore, chain?: WriteOffChain, env: Record<string, string> = {}) {
  const { ctx, inconclusive } = await checkContext(stellar, srcs, NOW);
  const check = defaultCheck(loadDefaultCheck(env), store, { writeOff: chain, txLink: (h) => `https://stellar.expert/explorer/testnet/tx/${h}` });
  const findings = await check.run(ctx);
  return { findings, inconclusive };
}

describe("W12 unpaid loans and write-off", () => {
  test("the write-off height is the timelock height minus 287", () => {
    expect(writeOffHeight(TIMELOCK)).toBe(W);
    expect(writeOffHeight(100)).toBe(0);
  });

  test("no write-off at the last liquidatable height, one at the first height after", async () => {
    const { stellar, tip } = chainState(W - 1);
    const store = storeWith(TXID);
    const { chain, calls } = fakeChain();
    const before = await run(stellar, sources(W - 1), store, chain);
    expect(calls).toEqual([]);
    expect(before.findings).toMatchObject([{ key: `default:${TXID}`, severity: "critical", values: { state: "not-liquidated" } }]);
    expect(before.findings[0]!.summary).toContain("not liquidated, 1 blocks before write-off");

    tip.height = W;
    const at = await run(stellar, sources(W), store, chain);
    expect(calls).toEqual([TXID]);
    expect(at.inconclusive).toEqual([]);
    expect(at.findings).toHaveLength(1);
    expect(at.findings[0]).toMatchObject({
      key: `written-off:${TXID}`,
      severity: "page",
      notice: true,
      values: { txid: TXID, transaction: "ab".repeat(32), link: `https://stellar.expert/explorer/testnet/tx/${"ab".repeat(32)}`, account: ACCOUNT },
    });
    expect(store.writeOff(TXID)).toMatchObject({ transaction: "ab".repeat(32), sentAt: NOW.getTime() });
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
    stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)})`, new Error("must not be read"));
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
      else expect(findings, String(height)).toMatchObject([{ key: `default:${TXID}`, severity, values: { txid: TXID, timelockHeight: TIMELOCK, writeOffHeight: W, state } }]);
    }
    const { stellar } = chainState(W - 1_008);
    const { findings } = await run(stellar, sources(W - 1_008), storeWith(TXID));
    expect(findings[0]!.summary).toMatch(/^Position (c0)+ is unpaid, 1008 blocks before write-off: debt 5\.5 USDC/);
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
    stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)})`, new Error("must not be read"));
    expect(await run(stellar, sources(W + 10), store)).toEqual({ findings: [], inconclusive: [] });
  });

  test("with the job off nothing is sent and a default is critical", async () => {
    const { stellar } = chainState(W);
    const { findings, inconclusive } = await run(stellar, sources(W), storeWith(TXID));
    expect(inconclusive).toEqual([]);
    expect(findings).toMatchObject([{ key: `default:${TXID}`, severity: "critical", values: { state: "job-off" } }]);
    expect(findings[0]!.summary).toContain("the write-off job is off");
  });

  test("a light-client tip the Bitcoin sources do not confirm sends nothing and is critical", async () => {
    const { stellar } = chainState(W + 3);
    const { chain, calls } = fakeChain();
    const { findings, inconclusive } = await run(stellar, sources(W - 1), storeWith(TXID), chain);
    expect(calls).toEqual([]);
    expect(inconclusive).toEqual([]);
    expect(findings).toMatchObject([{ key: `default:${TXID}`, severity: "critical", values: { state: "light-client-ahead" }, sources: ["a", "b", "c"] }]);
    expect(findings[0]!.summary).toContain(`light client tip ahead of the Bitcoin sources for a write-off: bitcoin-spv is at ${W + 3}, the sources at ${W - 1}`);
  });

  test("without a quorum on the sources' tip nothing is sent and the run is inconclusive", async () => {
    const { stellar } = chainState(W);
    const { chain, calls } = fakeChain();
    const { findings, inconclusive } = await run(stellar, sources(new Error("down")), storeWith(TXID), chain);
    expect(calls).toEqual([]);
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual(["no quorum on the sources' tip height: 1 positions in default on the light client, no write-off sent"]);
  });

  test("a failed write-off is critical and retried on the next run", async () => {
    const { stellar } = chainState(W);
    const store = storeWith(TXID);
    const { chain, calls } = fakeChain(new Error("rpc down"), { kind: "sent", transaction: "cd".repeat(32) });
    const first = await run(stellar, sources(W), store, chain);
    expect(first.findings).toMatchObject([{ key: `default:${TXID}`, severity: "critical", values: { state: "failed" } }]);
    expect(first.findings[0]!.summary).toContain("write_off failed and is retried on the next run: rpc down");
    expect(store.writeOff(TXID)).toBeNull();
    const second = await run(stellar, sources(W), store, chain);
    expect(calls).toEqual([TXID, TXID]);
    expect(second.findings).toMatchObject([{ key: `written-off:${TXID}`, values: { transaction: "cd".repeat(32) } }]);
  });

  test("another refusal by writz-lend is critical and simulated again on the next run", async () => {
    const { stellar } = chainState(W);
    const { chain } = fakeChain({ kind: "refused", error: "StaleBitcoinTip" });
    const { findings } = await run(stellar, sources(W), storeWith(TXID), chain);
    expect(findings).toMatchObject([{ key: `default:${TXID}`, severity: "critical", values: { state: "refused:StaleBitcoinTip" } }]);
  });

  test("sends at most WATCHTOWER_W12_WRITE_OFFS_PER_RUN per run, closest to its write-off height first", async () => {
    const { stellar } = chainState(W + 50, { [TXID]: position("Active", 1n, TIMELOCK + 10), [OTHER]: position() });
    const { chain, calls } = fakeChain();
    const { findings } = await run(stellar, sources(W + 50), storeWith(TXID, OTHER), chain, { WATCHTOWER_W12_WRITE_OFFS_PER_RUN: "1" });
    expect(calls).toEqual([OTHER]);
    expect(findings.map((f) => [f.key, f.values.state ?? null])).toEqual([
      [`written-off:${OTHER}`, null],
      [`default:${TXID}`, "queued"],
    ]);
  });

  test("reads at most WATCHTOWER_W12_READS_PER_RUN positions, and is inconclusive when more need reading", async () => {
    const { stellar } = chainState(W - 2_000, { [TXID]: position(), [OTHER]: position() });
    const store = storeWith(TXID, OTHER);
    const { inconclusive } = await run(stellar, sources(W - 2_000), store, undefined, { WATCHTOWER_W12_READS_PER_RUN: "1" });
    expect(inconclusive).toEqual(["1 positions left unread: more than WATCHTOWER_W12_READS_PER_RUN need reading"]);
    // Both timelocks are now known and far from their write-off height: nothing needs reading.
    expect((await run(stellar, sources(W - 2_000), store, undefined, { WATCHTOWER_W12_READS_PER_RUN: "1" })).inconclusive).toEqual([]);
    stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)})`, new Error("must not be read"));
    expect((await run(stellar, sources(W - 2_000), store)).inconclusive).toEqual([]);
  });

  test("a position that cannot be read, or a light client without a tip, makes the run inconclusive", async () => {
    const { stellar, tip } = chainState(W);
    stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)})`, new Error("rpc down"));
    expect((await run(stellar, sources(W), storeWith(TXID))).inconclusive).toEqual(["positions not read: rpc down"]);
    tip.height = null;
    expect(await run(stellar, sources(W), storeWith(TXID))).toEqual({ findings: [], inconclusive: ["bitcoin-spv has no tip"] });
  });
});
