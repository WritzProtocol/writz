import { describe, expect, it } from "bun:test";
import type { ChainPosition } from "@/lib/contracts/writzLend";
import { requireOpenPosition } from "./borrow";

const chain = (over: Partial<ChainPosition> = {}): ChainPosition => ({
  txid: "ab".repeat(32),
  vout: 1,
  status: "active",
  depositor: "GOWNER",
  collateralSats: 5_000_000n,
  debtStroops: 0n,
  storedDebtStroops: 0n,
  timelockHeight: 300_000,
  maturityHeight: 295_680,
  userPubkey: "02" + "11".repeat(32),
  scriptPubKey: "",
  ledger: 1,
  ...over,
});

const local = { txid: "ab".repeat(32), vout: 1 };

describe("requireOpenPosition", () => {
  it("returns an active position this wallet deposited", async () => {
    expect(await requireOpenPosition(local, "GOWNER", async () => chain())).toEqual(chain());
  });

  it("reads the position at the output this device recorded for it", async () => {
    const asked: unknown[] = [];
    await requireOpenPosition(local, "GOWNER", async (...at) => {
      asked.push(at);
      return chain();
    });
    expect(asked).toEqual([["ab".repeat(32), 1]]);
  });

  it("refuses a loan with no recorded output instead of searching the transaction for one", async () => {
    let reads = 0;
    const read = async () => {
      reads++;
      return chain();
    };
    await expect(requireOpenPosition({ txid: "ab".repeat(32) }, "GOWNER", read)).rejects.toThrow("PositionNotFound");
    expect(reads).toBe(0);
  });

  it("names what the contract would refuse", async () => {
    await expect(requireOpenPosition(local, "GOWNER", async () => null)).rejects.toThrow("PositionNotFound");
    await expect(requireOpenPosition(local, "GOWNER", async () => chain({ depositor: "GOTHER" }))).rejects.toThrow("Unauthorized");
    await expect(requireOpenPosition(local, "GOWNER", async () => chain({ status: "liquidated" }))).rejects.toThrow("PositionNotActive");
  });
});
