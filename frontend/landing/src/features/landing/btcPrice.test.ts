import { describe, expect, test } from "bun:test";
import { Account, Contract, Networks, TimeoutInfinite, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  DECIMALS_TX,
  LASTPRICE_BTC_TX,
  MAX_PRICE_AGE_SECS,
  REFLECTOR_MAINNET,
  decodePriceData,
  decodeU32,
  toBtcPrice,
} from "./btcPrice";

const ZERO_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

function envelope(method: string, ...args: xdr.ScVal[]): string {
  return new TransactionBuilder(new Account(ZERO_ACCOUNT, "0"), { fee: "100", networkPassphrase: Networks.PUBLIC })
    .addOperation(new Contract(REFLECTOR_MAINNET).call(method, ...args))
    .setTimeout(TimeoutInfinite)
    .build()
    .toXDR();
}

function priceData(price: bigint, timestamp: bigint): string {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("price"), val: nativeToScVal(price, { type: "i128" }) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("timestamp"), val: nativeToScVal(timestamp, { type: "u64" }) }),
  ]).toXDR("base64");
}

describe("read-only envelopes", () => {
  test("match what the SDK builds for the mainnet oracle", () => {
    const btc = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol("BTC")]);
    expect(LASTPRICE_BTC_TX).toBe(envelope("lastprice", btc));
    expect(DECIMALS_TX).toBe(envelope("decimals"));
  });
});

describe("decode", () => {
  test("reads a u32", () => {
    expect(decodeU32(xdr.ScVal.scvU32(14).toXDR("base64"))).toBe(14);
  });

  test("reads PriceData", () => {
    const price = 4_512_225_107_108_376_000n;
    expect(decodePriceData(priceData(price, 1_798_473_600n))).toEqual({ price, timestamp: 1_798_473_600n });
  });

  test("reads an i128 above 64 bits", () => {
    const price = (1n << 70n) + 12_345n;
    expect(decodePriceData(priceData(price, 1n))?.price).toBe(price);
  });

  test("returns null for an empty Option", () => {
    expect(decodePriceData(xdr.ScVal.scvVoid().toXDR("base64"))).toBeNull();
  });

  test("rejects anything else", () => {
    expect(() => decodePriceData(xdr.ScVal.scvU32(1).toXDR("base64"))).toThrow();
  });
});

describe("toBtcPrice", () => {
  const now = 1_798_473_600;

  test("converts to whole dollars", () => {
    expect(toBtcPrice({ price: 4_512_225_107_108_376_000n, timestamp: BigInt(now) }, 14, now)).toEqual({
      usd: 45_122,
      timestamp: now,
    });
  });

  test("refuses a stale price", () => {
    const old = BigInt(now - MAX_PRICE_AGE_SECS - 1);
    expect(toBtcPrice({ price: 4_512_225_107_108_376_000n, timestamp: old }, 14, now)).toBeNull();
  });

  test("refuses a missing or non-positive price", () => {
    expect(toBtcPrice(null, 14, now)).toBeNull();
    expect(toBtcPrice({ price: 0n, timestamp: BigInt(now) }, 14, now)).toBeNull();
  });
});
