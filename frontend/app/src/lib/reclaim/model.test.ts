import { describe, expect, test } from "bun:test";
import { deriveP2WSH } from "@/lib/bitcoin/address";
import type { PendingDeposit } from "@/lib/flow/pendingDeposit";
import { depositDetails, depositDetailsFileName, reclaimWindow } from "./model";

describe("reclaimWindow", () => {
  test("counts the blocks left before the timelock", () => {
    expect(reclaimWindow(300_000, 299_990)).toEqual({ kind: "future", blocksLeft: 10 });
  });

  test("the timelock block itself is already reclaimable", () => {
    expect(reclaimWindow(300_000, 300_000)).toEqual({ kind: "reached" });
  });

  test("an unknown tip says so instead of guessing", () => {
    expect(reclaimWindow(300_000, null)).toEqual({ kind: "unknown" });
  });
});

describe("depositDetails", () => {
  // Protocol key G and user key 2G, the vectors `address.test.ts` pins.
  const G = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
  const G2 = "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
  const lock = deriveP2WSH(G, G2, 900_000);
  const pd: PendingDeposit = {
    btcTxid: "ab".repeat(32),
    sats: "50000",
    vout: 1,
    p2wsh: lock.address,
    btcPubkey: G2,
    timelockHeight: 900_000,
    stellarAddress: "GOWNER",
    positionIndex: 0,
    step: "confirming",
    createdAt: 1,
    updatedAt: 1,
  };

  test("carries every input the reference reclaim script takes", () => {
    expect(depositDetails(pd, G)).toEqual({
      version: 1,
      kind: "writz-deposit-details",
      stellarAddress: "GOWNER",
      txid: pd.btcTxid,
      vout: 1,
      amountSats: "50000",
      lockAddress: lock.address,
      timelockHeight: 900_000,
      btcPubkey: G2,
      protocolPubkey: G,
      redeemScript: lock.redeemScript.toString("hex"),
      scriptPubKey: lock.scriptPubKey.toString("hex"),
    });
  });

  test("leaves the output to find on Bitcoin when this device never located it", () => {
    expect(depositDetails({ ...pd, vout: undefined }, G).vout).toBeNull();
  });

  test("never ships scripts that don't pay the saved lock address", () => {
    const other = depositDetails({ ...pd, timelockHeight: 900_001 }, G);
    expect(other).toMatchObject({ lockAddress: lock.address, timelockHeight: 900_001, redeemScript: null, scriptPubKey: null });
    expect(depositDetails(pd, null)).toMatchObject({ protocolPubkey: null, redeemScript: null, scriptPubKey: null });
    expect(depositDetails(pd, "04" + G.slice(2))).toMatchObject({ redeemScript: null, scriptPubKey: null });
  });

  test("names the file after the transaction", () => {
    expect(depositDetailsFileName(pd.btcTxid)).toBe("writz-deposit-abababab.json");
  });
});
