import { describe, expect, test } from "bun:test";
import {
  PositionAlreadyExistsError,
  STELLAR_TX_TTL_MS,
  cannotComplete,
  createPendingDepositStore,
  planResume,
  type DepositChainView,
  type DismissedDeposit,
  type PendingDeposit,
} from "./pendingDeposit";
import { createJsonStore } from "./storage";
import { memoryStorage } from "./testStorage";

const NOW = 1_800_000_000_000;

const base: PendingDeposit = {
  btcTxid: "ab".repeat(32),
  sats: "5000000",
  vout: 1,
  p2wsh: "tb1qlock",
  btcPubkey: "02" + "11".repeat(32),
  timelockHeight: 3_000_000,
  stellarAddress: "GOWNER",
  positionIndex: 2,
  step: "confirming",
  createdAt: NOW - 60_000,
  updatedAt: NOW - 60_000,
};
const pd = (over: Partial<PendingDeposit>): PendingDeposit => ({ ...base, ...over });
const chain = (over: Partial<DepositChainView> = {}): DepositChainView => ({
  depositorForTxid: null,
  stellarTx: null,
  ...over,
});

describe("planResume", () => {
  test("BTC sent but output not located yet: look it up on Bitcoin", () => {
    expect(planResume(pd({ vout: undefined, step: "sent" }), chain(), NOW)).toEqual({
      action: "locate_output",
    });
  });

  test("output known, nothing on Stellar: keep waiting for confirmations", () => {
    expect(planResume(pd({}), chain(), NOW)).toEqual({ action: "wait_confirmations" });
    expect(planResume(pd({ step: "ready" }), chain(), NOW)).toEqual({ action: "wait_confirmations" });
  });

  test("already deposited on Stellar by this wallet: finalize locally, never deposit again", () => {
    const s = pd({ step: "submitted", stellarTxHash: "h" });
    expect(planResume(s, chain({ depositorForTxid: "GOWNER" }), NOW)).toEqual({ action: "finalize" });
    expect(planResume(pd({ step: "ready" }), chain({ depositorForTxid: "GOWNER" }), NOW)).toEqual({ action: "finalize" });
  });

  test("the txid is registered on Stellar by another account", () => {
    expect(planResume(pd({}), chain({ depositorForTxid: "GOTHER" }), NOW)).toEqual({
      action: "conflict",
      depositor: "GOTHER",
    });
  });

  test("a submitted Stellar deposit that may still land is waited for, not resubmitted", () => {
    const s = pd({ step: "submitted", stellarTxHash: "h", stellarSubmittedAt: NOW - 30_000 });
    expect(planResume(s, chain({ stellarTx: "NOT_FOUND" }), NOW)).toEqual({
      action: "await_stellar",
      hash: "h",
    });
    // Landed but the RPC view has not caught up with the position yet.
    expect(planResume(s, chain({ stellarTx: "SUCCESS" }), NOW + STELLAR_TX_TTL_MS * 2)).toEqual({
      action: "await_stellar",
      hash: "h",
    });
  });

  test("a Stellar deposit that failed or expired goes back to waiting, ready to sign again", () => {
    const s = pd({ step: "submitted", stellarTxHash: "h", stellarSubmittedAt: NOW - 30_000 });
    expect(planResume(s, chain({ stellarTx: "FAILED" }), NOW)).toEqual({ action: "wait_confirmations" });
    expect(planResume(s, chain({ stellarTx: "NOT_FOUND" }), NOW + STELLAR_TX_TTL_MS)).toEqual({
      action: "wait_confirmations",
    });
  });
});

describe("pending deposit store", () => {
  test("persists per Stellar address and survives a reload", () => {
    const storage = memoryStorage();
    const make = () =>
      createPendingDepositStore(createJsonStore<PendingDeposit>("writz.pendingDeposit.", () => storage));

    const tab = make();
    tab.save(pd({ step: "sent", vout: undefined }), NOW);
    expect(storage.data.has("writz.pendingDeposit.GOWNER")).toBe(true);

    const reloaded = make();
    expect(reloaded.load("GOWNER")?.step).toBe("sent");
    expect(reloaded.load("GOTHER")).toBeNull();

    const updated = reloaded.update("GOWNER", { vout: 0, sats: "4999000", step: "confirming" }, NOW + 1);
    expect(updated).toMatchObject({ vout: 0, sats: "4999000", step: "confirming", updatedAt: NOW + 1 });

    reloaded.clear("GOWNER");
    expect(make().load("GOWNER")).toBeNull();
    expect(reloaded.update("GOWNER", { step: "ready" })).toBeNull();
  });

  test("snapshot keeps a stable reference until storage changes", () => {
    const storage = memoryStorage();
    const store = createPendingDepositStore(
      createJsonStore<PendingDeposit>("writz.pendingDeposit.", () => storage),
    );
    store.save(pd({}), NOW);
    const a = store.snapshot("GOWNER");
    expect(store.snapshot("GOWNER")).toBe(a);
    store.update("GOWNER", { confirmations: 1 }, NOW + 1);
    expect(store.snapshot("GOWNER")).not.toBe(a);
  });
});

describe("removing a deposit that can't complete", () => {
  const make = (storage = memoryStorage()) => ({
    storage,
    store: createPendingDepositStore(
      createJsonStore<PendingDeposit>("writz.pendingDeposit.", () => storage),
      createJsonStore<DismissedDeposit[]>("writz.dismissedDeposits.", () => storage),
    ),
  });

  test("keeps every detail the reclaim needs on the device and clears the pending deposit", () => {
    const { storage, store } = make();
    store.save(pd({}), NOW);
    const removed = store.dismiss("GOWNER", NOW + 5);

    expect(removed).toEqual({ ...base, updatedAt: NOW, dismissedAt: NOW + 5 });
    expect(store.load("GOWNER")).toBeNull();
    expect(storage.data.has("writz.pendingDeposit.GOWNER")).toBe(false);
    const [kept] = store.dismissed("GOWNER");
    expect(kept).toMatchObject({
      btcTxid: base.btcTxid,
      vout: base.vout,
      sats: base.sats,
      p2wsh: base.p2wsh,
      btcPubkey: base.btcPubkey,
      timelockHeight: base.timelockHeight,
    });
    expect(store.dismissed("GOTHER")).toEqual([]);
  });

  test("survives a reload, and the same deposit is listed once", () => {
    const { storage, store } = make();
    store.save(pd({}), NOW);
    store.dismiss("GOWNER", NOW + 1);
    store.save(pd({}), NOW + 2);
    store.dismiss("GOWNER", NOW + 3);
    store.save(pd({ btcTxid: "cd".repeat(32) }), NOW + 4);
    store.dismiss("GOWNER", NOW + 5);

    const reloaded = make(storage).store;
    expect(reloaded.dismissed("GOWNER").map((d) => [d.btcTxid, d.dismissedAt])).toEqual([
      ["ab".repeat(32), NOW + 3],
      ["cd".repeat(32), NOW + 5],
    ]);
  });

  test("does nothing when no deposit is pending", () => {
    const { storage, store } = make();
    expect(store.dismiss("GOWNER", NOW)).toBeNull();
    expect(storage.data.size).toBe(0);
  });

  test("keeps the pending deposit when the removed list can't be written", () => {
    const storage = memoryStorage();
    const { store } = make(storage);
    store.save(pd({}), NOW);
    const setItem = storage.setItem;
    storage.setItem = (k, v) => {
      if (k.startsWith("writz.dismissedDeposits.")) throw new Error("QuotaExceededError");
      setItem(k, v);
    };
    expect(() => store.dismiss("GOWNER", NOW + 1)).toThrow("QuotaExceededError");
    expect(store.load("GOWNER")).toMatchObject({ btcTxid: base.btcTxid });
  });

  test("keeps the loan number reserved, since BTC was sent under it", () => {
    const { storage, store } = make();
    storage.setItem("writz.reservedIndices.GOWNER", "[2]");
    store.save(pd({ positionIndex: 2 }), NOW);
    store.dismiss("GOWNER", NOW + 1);
    expect(storage.getItem("writz.reservedIndices.GOWNER")).toBe("[2]");
  });
});

describe("cannotComplete", () => {
  test("only a transaction that backs another wallet's position is a dead end", () => {
    expect(cannotComplete(new PositionAlreadyExistsError("GOTHER", "GOWNER"))).toBe(true);
    expect(cannotComplete(new PositionAlreadyExistsError("GOWNER", "GOWNER"))).toBe(false);
    expect(cannotComplete(new Error("PositionAlreadyExists"))).toBe(false);
    expect(cannotComplete(null)).toBe(false);
  });
});
