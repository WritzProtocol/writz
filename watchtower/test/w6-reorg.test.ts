import { describe, expect, test } from "bun:test";
import { loadChainChecks } from "../src/config.ts";
import { reorgCheck } from "../src/checks/w6-reorg.ts";
import { StateStore } from "../src/state.ts";
import { internalHash } from "../src/stellar/spv.ts";
import { checkContext, contractHash, FakeSource, FakeStellar, hashAt, LEND_ID, RELAYER, SPV_ID } from "./helpers.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const CONFIG = loadChainChecks({});
const internalHex = (hash: string) => Buffer.from(internalHash(hash)).toString("hex");

describe("W6 reorg", () => {
  const TIP = 5_000;
  const TXID = "d0".repeat(32);
  const POSITION = { txid: TXID, vout: 1 };

  /** A contract on branch "a", with branch `branch` from `from` up to `tip`. */
  function stellarOn(tip = TIP, branch?: { from: number; name: string }) {
    const stellar = new FakeStellar();
    const at = (h: number) => (branch && h >= branch.from ? branch.name : "a");
    stellar.reads.set(`${SPV_ID}.get_best_tip`, { hash: contractHash(hashAt(tip, at(tip))), height: tip, chainwork: 1n });
    for (let h = TIP - 30; h <= TIP + 10; h++) stellar.reads.set(`${SPV_ID}.get_canonical_hash(${h})`, h > tip ? null : contractHash(hashAt(h, at(h))));
    for (const [vout, debt] of [[1, 55_000_000n], [2, 20_000_000n]] as const) {
      stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)}:${vout})`, {
        btc_satoshis: 20_000n,
        usdc_debt: debt,
        p2wsh_script_pubkey: Buffer.from("0020" + "6b".repeat(32), "hex"),
        timelock_height: 386_000,
        depositor: RELAYER,
        status: ["Active"],
        collateral_vout: vout,
        maturity_height: 381_680,
      });
    }
    return stellar;
  }

  /** A store with one clean deposit per height, at outputs 1, 2, ... of one transaction, each in the block at its height on branch "a". */
  function storeWithDeposit(...heights: number[]) {
    const store = new StateStore(":memory:");
    heights.forEach((height, i) => {
      const position = { txid: TXID, vout: i + 1 };
      store.recordDeposit({ ...position, eventId: `ev${i}`, ledger: i + 1, closedAtMs: 0 });
      store.recordCleanDeposit(store.deposit(position)!, { blockHash: hashAt(height), height });
    });
    return store;
  }

  async function run(stellar: FakeStellar, store: StateStore) {
    const { ctx, inconclusive } = await checkContext(stellar, [new FakeSource("a"), new FakeSource("b"), new FakeSource("c")], NOW);
    return { findings: await reorgCheck(CONFIG, store).run(ctx), inconclusive };
  }

  test("the first poll records the chain; an unchanged or extended chain is clean", async () => {
    const store = new StateStore(":memory:");
    expect(await run(stellarOn(), store)).toEqual({ findings: [], inconclusive: [] });
    expect(store.canonicalSeen().size).toBe(12);
    expect(await run(stellarOn(TIP + 2), store)).toEqual({ findings: [], inconclusive: [] });
  });

  test("a two-block race is an info notice", async () => {
    const store = new StateStore(":memory:");
    await run(stellarOn(), store);
    const { findings } = await run(stellarOn(TIP, { from: TIP - 1, name: "b" }), store);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ key: `reorg:${TIP - 1}:${hashAt(TIP - 1, "b")}`, severity: "info", notice: true, values: { depth: 2, atLeast: false, positions: [] } });
  });

  test("a reorg of 3 to 5 blocks pages", async () => {
    const store = new StateStore(":memory:");
    await run(stellarOn(), store);
    const { findings } = await run(stellarOn(TIP + 1, { from: TIP - 4, name: "b" }), store);
    expect(findings[0]).toMatchObject({ severity: "page", values: { depth: 5, lowestHeight: TIP - 4, previousTip: TIP, newTip: TIP + 1 } });
  });

  test("a seven-block reorg is critical and lists the position whose deposit block left the chain", async () => {
    const store = storeWithDeposit(TIP - 5);
    await run(stellarOn(), store);
    const { findings } = await run(stellarOn(TIP + 1, { from: TIP - 6, name: "b" }), store);
    expect(findings).toHaveLength(1);
    const f = findings[0]!;
    expect(f).toMatchObject({ severity: "critical", values: { depth: 7, positions: [{ ...POSITION, height: TIP - 5, blockHash: hashAt(TIP - 5), status: "Active", debt: "5.5 USDC" }] } });
    expect(f.summary).toContain(`left the canonical chain: ${TXID}:1`);
    // Sent back to W9, to be verified again on the new chain.
    expect(store.deposit(POSITION)?.verdict).toBe("pending");
  });

  test("two positions of one transaction are each listed once, and only those whose block left go back to W9", async () => {
    const both = storeWithDeposit(TIP - 5, TIP - 5);
    await run(stellarOn(), both);
    const { findings } = await run(stellarOn(TIP + 1, { from: TIP - 6, name: "b" }), both);
    expect(findings[0]!.values.positions).toMatchObject([
      { txid: TXID, vout: 1, debt: "5.5 USDC" },
      { txid: TXID, vout: 2, debt: "2 USDC" },
    ]);
    expect(both.deposits("pending").map((d) => d.vout)).toEqual([1, 2]);

    // Verified again at different times across a reorg, they can be recorded in different blocks.
    const one = storeWithDeposit(TIP - 8, TIP - 5);
    await run(stellarOn(), one);
    const second = await run(stellarOn(TIP + 1, { from: TIP - 6, name: "b" }), one);
    expect(second.findings[0]!.values.positions).toMatchObject([{ txid: TXID, vout: 2, height: TIP - 5 }]);
    expect(one.deposits("pending").map((d) => d.vout)).toEqual([2]);
    expect(one.deposits("clean").map((d) => d.vout)).toEqual([1]);
  });

  test("a position whose block stayed on the chain is not listed", async () => {
    const store = storeWithDeposit(TIP - 8);
    await run(stellarOn(), store);
    const { findings } = await run(stellarOn(TIP, { from: TIP - 6, name: "b" }), store);
    expect(findings[0]!.values.positions).toEqual([]);
    expect(store.deposit(POSITION)?.verdict).toBe("clean");
  });

  test("a chain cut back to a lower tip counts the blocks it dropped", async () => {
    const store = new StateStore(":memory:");
    await run(stellarOn(), store);
    const { findings } = await run(stellarOn(TIP - 3, { from: TIP - 4, name: "b" }), store);
    expect(findings[0]).toMatchObject({ severity: "page", values: { depth: 5, previousTip: TIP, newTip: TIP - 3 } });
  });

  test("a tip that jumped ahead is still compared at the heights seen before", async () => {
    const store = new StateStore(":memory:");
    await run(stellarOn(), store);
    const { findings } = await run(stellarOn(TIP + 10, { from: TIP - 2, name: "b" }), store);
    expect(findings[0]).toMatchObject({ severity: "page", values: { depth: 3, lowestHeight: TIP - 2 } });
  });

  test("a reorg reaching every height kept is at least that deep, and critical", async () => {
    const store = new StateStore(":memory:");
    await run(stellarOn(), store);
    const { findings } = await run(stellarOn(TIP, { from: TIP - 20, name: "b" }), store);
    expect(findings[0]).toMatchObject({ severity: "critical", values: { depth: 12, atLeast: true } });
    expect(findings[0]!.summary).toContain("at least 12");
  });

  test("a pending chain switch is inconclusive and keeps the record as it was", async () => {
    const store = new StateStore(":memory:");
    await run(stellarOn(), store);
    const before = store.canonicalSeen();
    const stellar = stellarOn(TIP, { from: TIP - 6, name: "b" });
    stellar.reads.set(`${SPV_ID}.get_canonical_hash(${TIP - 3})`, null);
    expect(await run(stellar, store)).toEqual({ findings: [], inconclusive: [`no contract hash below the tip (chain switch pending) at heights ${TIP - 3}`] });
    expect(store.canonicalSeen()).toEqual(before);
  });

  test("a tip that moves during the reads is inconclusive", async () => {
    const store = new StateStore(":memory:");
    const stellar = stellarOn();
    let reads = 0;
    stellar.reads.set(`${SPV_ID}.get_best_tip`, () => ({ hash: contractHash(hashAt(reads++ === 0 ? TIP : TIP + 1)), height: TIP, chainwork: 1n }));
    expect((await run(stellar, store)).inconclusive).toEqual(["the bitcoin-spv tip moved during the reads"]);
    expect(store.canonicalSeen().size).toBe(0);
  });
});
