import { afterAll, describe, expect, it, mock } from "bun:test";
import type { ChainPosition } from "@/lib/contracts/writzLend";
import type { Position } from "@/lib/position";
import { parseUsdcAmount, toExactFieldValue, toFieldValue } from "@/lib/loan/model";

// mock.module replaces a module for the whole test process, so each mock keeps
// the real exports and is undone for the test files that run later.
const realWritzLend = { ...(await import("@/lib/contracts/writzLend")) };
const realPositionTx = { ...(await import("./positionTx")) };

const repayCalls: bigint[] = [];
const calls: { fn: string; outpoint: unknown }[] = [];
const intents: unknown[] = [];
mock.module("@/lib/contracts/writzLend", () => ({
  ...realWritzLend,
  internalTxid: (hex: string) => Buffer.from(hex, "hex").reverse(),
  readPosition: async () => chain({ txid: "cd".repeat(32), vout: 9 }),
  writzLendClient: () => ({
    repay: async ({ usdc_amount, outpoint }: { usdc_amount: bigint; outpoint: unknown }) => {
      repayCalls.push(usdc_amount);
      calls.push({ fn: "repay", outpoint });
      return { amount: usdc_amount };
    },
    borrow: async ({ usdc_amount, outpoint }: { usdc_amount: bigint; outpoint: unknown }) => {
      calls.push({ fn: "borrow", outpoint });
      return { amount: usdc_amount };
    },
  }),
}));
let ledger = 100;
mock.module("./positionTx", () => ({
  ...realPositionTx,
  submitPositionTx: async ({ intent }: { intent: unknown }) => {
    intents.push(intent);
    return { hash: `h${++ledger}`, ledger };
  },
}));
afterAll(() => {
  mock.module("@/lib/contracts/writzLend", () => realWritzLend);
  mock.module("./positionTx", () => realPositionTx);
});
const { repay, repayPlan } = await import("./repay");
const { borrow } = await import("./borrow");

const TXID = "ab".repeat(32);
const position: Position = {
  id: TXID,
  owner: "GOWNER",
  txid: TXID,
  collateralSats: "5000000",
  debtStroops: "1000000000",
  index: 0,
  status: "active",
  createdAt: 0,
  vout: 2,
};
const chain = (over: Partial<ChainPosition>): ChainPosition => ({
  txid: TXID,
  vout: 2,
  status: "active",
  depositor: "GOWNER",
  collateralSats: 5_000_000n,
  debtStroops: 1_000_000_000n,
  storedDebtStroops: 1_000_000_000n,
  timelockHeight: 300_000,
  maturityHeight: 295_680,
  userPubkey: "02" + "11".repeat(32),
  scriptPubKey: "0020" + "22".repeat(32),
  ledger: 100,
  ...over,
});
const signTransaction = (async () => ({ signedTxXdr: "", signerAddress: "GOWNER" })) as never;

describe("repayPlan", () => {
  it("a partial repay sends what was asked", () => {
    expect(repayPlan(400n, 1_000n, 1_003n)).toEqual({ amount: 400n, full: false });
  });

  it("repaying what the page showed pays the debt with interest since then", () => {
    expect(repayPlan(1_000n, 1_000n, 1_003n)).toEqual({ amount: 1_003n, full: true });
    expect(repayPlan(2_000n, 1_000n, 1_003n)).toEqual({ amount: 1_003n, full: true });
  });

  it("Repay all on a debt past the cents is a full repay", () => {
    // 24.80 USDC borrowed plus 185 stroops of interest.
    const debt = 248_000_185n;
    const field = parseUsdcAmount(toExactFieldValue(debt));
    expect(field).toEqual({ ok: true, stroops: debt });
    expect(repayPlan(field.ok ? field.stroops : 0n, debt, debt + 3n)).toEqual({ amount: debt + 3n, full: true });
    // Cut to the cents, the same click left the 185 stroops and the loan open.
    const cents = parseUsdcAmount(toFieldValue(debt));
    expect(repayPlan(cents.ok ? cents.stroops : 0n, debt, debt + 3n).full).toBe(false);
  });
});

describe("repay", () => {
  it("clears the few stroops of interest a full repay leaves while it lands", async () => {
    repayCalls.length = 0;
    const reads = [
      chain({}),
      // After the first repay: 25 stroops of interest from the ledgers it took to land.
      chain({ debtStroops: 25n, storedDebtStroops: 25n, ledger: 101 }),
      chain({ status: "closed", debtStroops: 0n, storedDebtStroops: 0n, ledger: 102 }),
    ];
    const settled: string[] = [];
    const r = await repay({
      position,
      amountStroops: 1_000_000_000n,
      repayer: "GOWNER",
      signTransaction,
      emit: (e) => e.type === "settled" && settled.push(e.hash ?? ""),
      deps: { read: async () => reads.shift() ?? null, sleep: async () => {} },
    });
    expect(repayCalls).toEqual([1_000_000_000n, 25n]);
    expect(r.updated).toMatchObject({ status: "closed", debtStroops: "0" });
    expect(settled).toHaveLength(1);
  });

  it("a partial repay sends one transaction", async () => {
    repayCalls.length = 0;
    const r = await repay({
      position,
      amountStroops: 400_000_000n,
      repayer: "GOWNER",
      signTransaction,
      deps: { read: async () => chain({}), sleep: async () => {} },
    });
    expect(repayCalls).toEqual([400_000_000n]);
    expect(r.updated).toMatchObject({ status: "active", debtStroops: "600000000" });
  });

  it("refuses a loan the chain holds as closed or owned by another wallet", async () => {
    const deps = (c: ChainPosition) => ({ read: async () => c, sleep: async () => {} });
    const run = (c: ChainPosition) =>
      repay({ position, amountStroops: 1n, repayer: "GOWNER", signTransaction, deps: deps(c) });
    await expect(run(chain({ status: "closed" }))).rejects.toThrow("PositionNotActive");
    await expect(run(chain({ depositor: "GOTHER" }))).rejects.toThrow("Unauthorized");
  });
});

describe("the outpoint a transaction is built from", () => {
  const OTHER_TXID = "cd".repeat(32);
  const recorded = realWritzLend.positionOutpoint({ txid: TXID, vout: 2 });
  /** A read that answers with a position stored under another outpoint than the one asked for. */
  const elsewhere = async () => chain({ txid: OTHER_TXID, vout: 9 });

  it("a repay calls and names the output this device recorded, whatever the read answers", async () => {
    calls.length = 0;
    intents.length = 0;
    await repay({ position, amountStroops: 400_000_000n, repayer: "GOWNER", signTransaction, deps: { read: elsewhere, sleep: async () => {} } });
    expect(calls).toEqual([{ fn: "repay", outpoint: recorded }]);
    expect(intents).toEqual([{ kind: "writz-lend.repay", txid: TXID, vout: 2, amount: 400_000_000n }]);
  });

  it("a full repay reads the loan back at the output this device recorded", async () => {
    const asked: unknown[] = [];
    const reads = [chain({ txid: OTHER_TXID, vout: 9 }), chain({ status: "closed", debtStroops: 0n, storedDebtStroops: 0n, ledger: 1_000 })];
    const read = async (...at: unknown[]) => {
      asked.push(at);
      return reads.shift() ?? null;
    };
    await repay({ position, amountStroops: 1_000_000_000n, repayer: "GOWNER", signTransaction, deps: { read, sleep: async () => {} } });
    expect(asked).toEqual([[TXID, 2], [TXID, 2]]);
  });

  it("a borrow calls and names the output this device recorded", async () => {
    calls.length = 0;
    intents.length = 0;
    await borrow({ position: { ...position, debtStroops: "0" }, amountStroops: 5n, borrower: "GOWNER", signTransaction });
    expect(calls).toEqual([{ fn: "borrow", outpoint: recorded }]);
    expect(intents).toEqual([{ kind: "writz-lend.borrow", txid: TXID, vout: 2, amount: 5n }]);
  });

  it("builds nothing when the read refuses the answer", async () => {
    calls.length = 0;
    const read = async () => {
      throw new Error("PositionMismatch");
    };
    const run = repay({ position, amountStroops: 1n, repayer: "GOWNER", signTransaction, deps: { read, sleep: async () => {} } });
    await expect(run).rejects.toThrow("PositionMismatch");
    expect(calls).toEqual([]);
  });
});
