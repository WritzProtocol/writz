import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AlertSink, Alert } from "../src/alerts/types.ts";
import { QuorumReads } from "../src/bitcoin/reads.ts";
import type { Tx } from "../src/bitcoin/source.ts";
import { stuckLiquidationCheck } from "../src/checks/w14-stuck-liquidations.ts";
import type { EventCheckContext } from "../src/checks/types.ts";
import { loadLiquidationCheck } from "../src/config.ts";
import { triggersPause } from "../src/guardian/guardian.ts";
import { silentLogger } from "../src/log.ts";
import { Runner } from "../src/runner.ts";
import { StateStore } from "../src/state.ts";
import { type LendEvent, LendEventFeed } from "../src/stellar/lend-events.ts";
import { internalHash } from "../src/stellar/spv.ts";
import { checkContext, FakeSource, FakeStellar, hashAt, LEND_ID, RELAYER, SPV_ID } from "./helpers.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const TXID = "c0ffee".padEnd(64, "1");
const RUNG = "1f".repeat(31) + "20";
const VOUT = 1;
const OPENED = 300_000;
const TIMELOCK = OPENED + 4_000;
const MIN_CONFIRMATIONS = 3;
const CONFIG = loadLiquidationCheck({});
const internal = (txid: string) => Buffer.from(internalHash(txid));
const outpoint = (vout = VOUT) => `${internal(TXID).toString("hex")}:${vout}`;

function openedEvent(opts: { ledger?: number; tip?: number; vout?: number } = {}): LendEvent {
  return {
    id: `ev-${opts.ledger ?? 1}`,
    contractId: LEND_ID,
    ledger: opts.ledger ?? 1,
    ledgerClosedAt: "2026-11-30T19:56:20.000Z",
    txHash: "ff".repeat(32),
    topics: ["liquidation_opened", internal(TXID), RELAYER],
    value: { vout: opts.vout ?? VOUT, tip_height: opts.tip ?? OPENED },
    inSuccessfulContractCall: true,
  };
}

function setEscrow(stellar: FakeStellar, status: "Open" | "Settled" | "Refunded", openedTip = OPENED) {
  stellar.reads.set(`${LEND_ID}.get_escrow(${outpoint()})`, {
    status: [status],
    rung_txid: internal(RUNG),
    opened_tip: openedTip,
    debt: 55_000_000n,
    keeper_pays: 50_000_000n,
  });
}

function stellarWith(opts: { cosigned?: boolean; status?: "Open" | "Settled" | "Refunded" } = {}) {
  const stellar = new FakeStellar();
  stellar.data.set(`${LEND_ID}.${JSON.stringify(["Config"])}`, { min_confirmations: MIN_CONFIRMATIONS, max_total_borrowed: 1n });
  stellar.reads.set(`${LEND_ID}.get_position(${outpoint()})`, {
    btc_satoshis: 20_000n,
    usdc_debt: 0n,
    p2wsh_script_pubkey: Buffer.from("0020" + "6b".repeat(32), "hex"),
    timelock_height: TIMELOCK,
    depositor: RELAYER,
    status: ["Liquidating"],
    collateral_vout: VOUT,
    maturity_height: TIMELOCK - 4_320,
  });
  stellar.reads.set(`${LEND_ID}.is_rung_cosigned(${outpoint()})`, opts.cosigned ?? false);
  setEscrow(stellar, opts.status ?? "Open");
  return stellar;
}

const rungAt = (height: number | null): Tx => ({ txid: RUNG, outputs: [], confirmation: height === null ? null : { blockHash: hashAt(height), height } });

function source(label: string, tip: number, tx: Tx | null | Error = null) {
  const s = new FakeSource(label);
  s.tip = tip;
  s.txs.set(RUNG, tx);
  return s;
}
const three = (tip: number, tx: Tx | null = null) => ["a", "b", "c"].map((l) => source(l, tip, tx));

async function run(stellar: FakeStellar, sources: FakeSource[], opts: { store?: StateStore; events?: LendEvent[]; config?: typeof CONFIG } = {}) {
  const store = opts.store ?? new StateStore(":memory:");
  const { ctx, inconclusive } = await checkContext(stellar, sources, NOW);
  const findings = await stuckLiquidationCheck(opts.config ?? CONFIG, store).run({
    ...ctx,
    lendEvents: opts.events ?? [openedEvent()],
    spvEvents: [],
    lendEventsFromLedger: 1,
    eventsToLedger: 10,
  } satisfies EventCheckContext);
  return { findings, inconclusive, store };
}

describe("W14 stuck liquidations", () => {
  test("with no liquidation open nothing is read", async () => {
    const sources = three(OPENED);
    sources.forEach((s) => (s.tip = new Error("must not be asked")));
    expect(await run(new FakeStellar(), sources, { events: [] })).toMatchObject({ findings: [], inconclusive: [] });
  });

  test("a recent escrow raises nothing, up to the last block of the window", async () => {
    for (const tip of [OPENED, OPENED + 144]) {
      const { findings, inconclusive, store } = await run(stellarWith(), three(tip));
      expect({ findings, inconclusive }).toEqual({ findings: [], inconclusive: [] });
      expect(store.openLiquidations()).toHaveLength(1);
    }
  });

  const late = OPENED + 145;
  test.each([
    ["not-cosigned", false, null, "the protocol has not co-signed"],
    ["not-broadcast", true, null, "co-signed and not seen on Bitcoin"],
    ["unconfirmed", true, rungAt(null), "on Bitcoin and unconfirmed"],
    ["unconfirmed", true, rungAt(late - 1), "has 2 of 3 confirmations"],
    ["not-settled", true, rungAt(late - 2), "no proof has settled it"],
    // Seen on Bitcoin, so the co-signature is no longer what is missing.
    ["unconfirmed", false, rungAt(null), "on Bitcoin and unconfirmed"],
  ] as const)("past the window it is a page naming the step: %s (co-signed: %p)", async (step, cosigned, tx, text) => {
    const { findings, inconclusive } = await run(stellarWith({ cosigned }), three(late, tx));
    expect(inconclusive).toEqual([]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      key: `liquidation:${TXID}:${VOUT}`,
      severity: "page",
      values: { txid: TXID, vout: VOUT, step, selectedTxid: RUNG, openedTip: OPENED, timelockHeight: TIMELOCK },
      sources: ["a", "b", "c"],
    });
    expect(findings[0]!.summary).toContain(text);
    expect(findings[0]!.summary).toContain("open for 145 blocks");
    expect(findings[0]!.summary).toContain("debt 5.5 USDC, 5 USDC in escrow");
  });

  test("a transaction ready to settle is a page after the settle threshold, inside the window", async () => {
    const confirmed = OPENED + 10;
    const settleable = confirmed + MIN_CONFIRMATIONS - 1;
    const stellar = stellarWith({ cosigned: true });
    expect((await run(stellar, three(settleable + 5, rungAt(confirmed)))).findings).toEqual([]);
    const { findings } = await run(stellar, three(settleable + 6, rungAt(confirmed)));
    expect(findings).toMatchObject([{ severity: "page", values: { step: "not-settled" } }]);
  });

  test("it is critical from 144 blocks before the time lock, and past it", async () => {
    expect((await run(stellarWith(), three(TIMELOCK - 145))).findings).toMatchObject([{ severity: "page" }]);
    const near = (await run(stellarWith(), three(TIMELOCK - 144))).findings;
    expect(near).toMatchObject([{ severity: "critical" }]);
    expect(near[0]!.summary).toContain(`144 blocks before its time lock at ${TIMELOCK}`);
    const past = (await run(stellarWith(), three(TIMELOCK))).findings;
    expect(past).toMatchObject([{ severity: "critical" }]);
    expect(past[0]!.summary).toContain("the borrower can also spend the collateral");
  });

  test("a critical one never pauses the pool", () => {
    expect(triggersPause("W14", "critical")).toBe(false);
  });

  test("a settled or refunded escrow raises nothing and is not followed again", async () => {
    for (const status of ["Settled", "Refunded"] as const) {
      const { findings, inconclusive, store } = await run(stellarWith({ status }), three(TIMELOCK));
      expect({ findings, inconclusive }).toEqual({ findings: [], inconclusive: [] });
      expect(store.openLiquidations()).toEqual([]);
    }
  });

  test("a position liquidated again after a refund is followed again, and an older escrow read is not trusted", async () => {
    const stellar = stellarWith({ status: "Refunded" });
    const { store } = await run(stellar, three(late));
    const again = openedEvent({ ledger: 2, tip: OPENED + 200 });
    const lagging = await run(stellar, three(OPENED + 400), { store, events: [again] });
    expect(lagging.findings).toEqual([]);
    expect(lagging.inconclusive.join()).toContain("does not show yet the escrow");
    setEscrow(stellar, "Open", OPENED + 200);
    const { findings } = await run(stellar, three(OPENED + 400), { store, events: [] });
    expect(findings).toMatchObject([{ values: { openedTip: OPENED + 200 } }]);
  });

  test("without a quorum on the tip or on the transaction the run is inconclusive", async () => {
    const tips = await run(stellarWith(), [source("a", late), source("b", late + 1), source("c", late)].map((s, i) => (i === 0 ? s : Object.assign(s, { tip: new Error("down") }))));
    expect(tips).toMatchObject({ findings: [], inconclusive: ["no quorum on the sources' tip height"] });
    const txs = await run(stellarWith({ cosigned: true }), [source("a", late, null), source("b", late, rungAt(null)), source("c", late, new Error("down"))]);
    expect(txs.findings).toEqual([]);
    expect(txs.inconclusive.join()).toContain("no quorum on the transaction a liquidation selected");
    expect(txs.store.openLiquidations()).toHaveLength(1);
  });

  test("one source with another answer is outvoted", async () => {
    const { findings, inconclusive } = await run(stellarWith({ cosigned: true }), [source("a", late, rungAt(null)), source("b", late, rungAt(null)), source("c", late, null)]);
    expect(inconclusive).toEqual([]);
    expect(findings).toMatchObject([{ values: { step: "unconfirmed" }, sources: ["a", "b"] }]);
  });

  test("a liquidation whose event was never read is followed from W12's reads", async () => {
    const store = new StateStore(":memory:");
    store.recordDeposit({ txid: TXID, vout: VOUT, eventId: "ev", ledger: 1, closedAtMs: 0 });
    // Another output of the same transaction, not being liquidated.
    store.recordDeposit({ txid: TXID, vout: 2, eventId: "ev2", ledger: 2, closedAtMs: 0 });
    store.setLoan({ txid: TXID, vout: 2, timelockHeight: TIMELOCK, finalStatus: null, liquidating: false });
    store.setLoan({ txid: TXID, vout: VOUT, timelockHeight: TIMELOCK, finalStatus: null, liquidating: true });
    const { findings } = await run(stellarWith(), three(TIMELOCK - 100), { store, events: [] });
    expect(findings).toMatchObject([{ key: `liquidation:${TXID}:${VOUT}`, severity: "critical" }]);
    // Recorded from its event too, it is still checked once.
    expect((await run(stellarWith(), three(TIMELOCK - 100), { store })).findings).toHaveLength(1);
  });

  test("two outputs of one transaction are two liquidations, and the budget leaves the newest for later", async () => {
    const { findings, inconclusive, store } = await run(stellarWith(), three(late), {
      events: [openedEvent(), openedEvent({ ledger: 2, vout: 2 })],
      config: { ...CONFIG, checkPerRun: 1 },
    });
    expect(store.openLiquidations().map((l) => l.vout)).toEqual([VOUT, 2]);
    expect(findings.map((f) => f.key)).toEqual([`liquidation:${TXID}:${VOUT}`]);
    expect(inconclusive.join()).toContain("1 liquidations left unchecked");
  });

  test("settling one of two liquidations of one transaction leaves the other followed, recorded or read by W12", async () => {
    const store = new StateStore(":memory:");
    store.recordLiquidation({ txid: TXID, vout: VOUT, openedTip: OPENED, ledger: 1 });
    store.setLoan({ txid: TXID, vout: 2, timelockHeight: TIMELOCK, finalStatus: null, liquidating: true });
    expect(store.openLiquidations().map((l) => l.vout)).toEqual([VOUT, 2]);
    store.recordLiquidation({ txid: TXID, vout: 2, openedTip: OPENED, ledger: 2 });
    // Output 2's escrow cannot be read here, so it stays recorded.
    await run(stellarWith({ status: "Settled" }), three(late), { store, events: [] });
    expect(store.openLiquidations()).toEqual([{ txid: TXID, vout: 2, openedTip: OPENED }]);
  });

  test("a liquidation event without its fields is refused, so the cursor waits", async () => {
    await expect(run(stellarWith(), three(late), { events: [{ ...openedEvent(), value: { vout: VOUT } }] })).rejects.toThrow("has no tip_height");
  });
});

describe("W14 in the runner", () => {
  test("a finding stays open across a restart and clears once", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "w14-"));
    const file = path.join(dir, "state.sqlite");
    const sent: Alert[] = [];
    const sink: AlertSink = { name: "test", send: async (a) => void sent.push(a) };
    const stellar = stellarWith();
    let now = NOW.getTime();
    const boot = async () => {
      const bitcoin = new QuorumReads(three(OPENED + 200), "signet", 100, silentLogger);
      await bitcoin.verifyNetworks();
      const store = new StateStore(file);
      const runner = new Runner(
        { network: "signet", contracts: { bitcoinSpv: SPV_ID, writzLend: LEND_ID }, blindAfterRuns: 3, realertAfterMs: 3_600_000 },
        { checks: [stuckLiquidationCheck(CONFIG, store)], bitcoin, stellar, feed: new LendEventFeed(stellar, LEND_ID, undefined), store, sink, log: silentLogger, now: () => now },
      );
      return { runner, store };
    };
    try {
      let { runner, store } = await boot();
      store.recordLiquidation({ txid: TXID, vout: VOUT, openedTip: OPENED, ledger: 1 });
      await runner.tick();
      expect(sent.map((a) => [a.kind, a.source, a.severity])).toEqual([["open", "W14", "page"]]);
      store.close();

      ({ runner, store } = await boot());
      now += 60_000;
      await runner.tick();
      expect(sent).toHaveLength(1);

      setEscrow(stellar, "Settled");
      for (let i = 0; i < 2; i++) {
        now += 60_000;
        await runner.tick();
      }
      expect(sent.map((a) => a.kind)).toEqual(["open", "resolved"]);
      expect(store.openFindings("W14")).toEqual([]);
      store.close();
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

describe("W14 configuration", () => {
  test("defaults", () => {
    expect(loadLiquidationCheck({})).toEqual({ windowBlocks: 144, settleBlocks: 6, timelockBlocks: 144, checkPerRun: 100 });
  });

  test.each([
    ["WATCHTOWER_W14_WINDOW_BLOCKS", "4321"],
    ["WATCHTOWER_W14_SETTLE_BLOCKS", "1009"],
    ["WATCHTOWER_W14_TIMELOCK_BLOCKS", "288"],
    ["WATCHTOWER_W14_CHECK_PER_RUN", "1001"],
    ["WATCHTOWER_W14_WINDOW_BLOCKS", "0"],
  ])("%s=%s is refused", (name, value) => {
    expect(() => loadLiquidationCheck({ [name]: value })).toThrow(name);
  });
});
