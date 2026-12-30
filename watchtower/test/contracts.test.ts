import { describe, expect, test } from "bun:test";
import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { Client as WritzLendClient } from "writz-lend";
import { totalBorrowedOf } from "../src/stellar/contracts.ts";
import { LEND_ID } from "./helpers.ts";

const retvalOf = (fields: Record<string, bigint>) => {
  const type = Object.fromEntries(Object.keys(fields).map((k) => [k, ["symbol", "i128"] as ["symbol", "i128"]]));
  return xdr.ScVal.fromXDR(nativeToScVal(fields, { type }).toXDR("base64"), "base64");
};
const older = { available: 1n, reserve_usdc: 2n, total_borrowed: 3n, total_supply_assets: 4n };

describe("the pool totals the writz-lend probe reads", () => {
  test("are decoded by name from a contract with and without pending liquidations", () => {
    expect(totalBorrowedOf(retvalOf(older))).toBe(3n);
    expect(totalBorrowedOf(retvalOf({ ...older, pending_liquidation: 9n }))).toBe(3n);
  });

  test("the generated decoder misreads the older struct", () => {
    const client = new WritzLendClient({ contractId: LEND_ID, networkPassphrase: "test", rpcUrl: "https://rpc.example" });
    expect(client.spec.funcResToNative("get_pool_totals", retvalOf(older).toXDR("base64")).total_borrowed).toBe(4n);
  });

  test("without total_borrowed are an error", () => {
    const { total_borrowed: _, ...rest } = older;
    expect(() => totalBorrowedOf(retvalOf(rest))).toThrow("unexpected value");
    expect(() => totalBorrowedOf(xdr.ScVal.scvVoid())).toThrow("unexpected value");
  });
});
