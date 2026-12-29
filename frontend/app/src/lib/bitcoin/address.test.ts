import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as bitcoin from "bitcoinjs-lib";
import {
  deriveDepositP2WSH,
  deriveP2WSH,
  estimateReleaseFee,
  isAddressForNetwork,
  MAX_TIMELOCK_MARGIN,
  MIN_TIMELOCK_MARGIN,
  timelockInBounds,
} from "./address";

describe("isAddressForNetwork (non-mainnet build)", () => {
  test("accepts a testnet address", () => {
    expect(isAddressForNetwork("tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx")).toBe(true);
  });

  test("rejects a mainnet address and garbage", () => {
    expect(isAddressForNetwork("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4")).toBe(false);
    expect(isAddressForNetwork("not-an-address")).toBe(false);
    expect(isAddressForNetwork("")).toBe(false);
  });
});

// The vectors `writz-lend`'s `script_derivation_matches_the_typescript_builder`
// pins: protocol key G, user key 2G (secp256k1 generator multiples).
const G = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const G2 = "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
const VECTORS: Array<[number, string, string]> = [
  [
    900_000,
    "63210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798ad2102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac6703a0bb0db1752102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac68",
    "00205c98f3165dbd13c2cdbba2e08e7f0248ec137889b58979b2fb7ac58705fe37ba",
  ],
  [
    8_388_608,
    "63210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798ad2102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac670400008000b1752102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac68",
    "00209203bc0b2a102072fb51a5c655b32fc3f6e8a303b7fbf86c4d31f57691f2397d",
  ],
  [
    100_000,
    "63210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798ad2102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac6703a08601b1752102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac68",
    "00202f0918371e3189114a80a20b3e13694cd4610520ea13dcc344b6898d11013557",
  ],
];

describe("deriveP2WSH", () => {
  test.each(VECTORS)("timelock %d matches the on-chain derivation byte for byte", (timelock, script, spk) => {
    const lock = deriveP2WSH(G, G2, timelock);
    expect(lock.redeemScript.toString("hex")).toBe(script);
    expect(lock.scriptPubKey.toString("hex")).toBe(spk);
  });

  test("rejects a key whose prefix is not 0x02 or 0x03", () => {
    const uncompressedPrefix = "04" + G2.slice(2);
    expect(() => deriveP2WSH(G, uncompressedPrefix, 900_000)).toThrow(
      "userPubkey must start with 0x02 or 0x03",
    );
    expect(() => deriveP2WSH("04" + G.slice(2), G2, 900_000)).toThrow(
      "protocolPubkey must start with 0x02 or 0x03",
    );
  });

  test("rejects a user key equal to the protocol key", () => {
    expect(() => deriveP2WSH(G, G, 900_000)).toThrow("userPubkey must differ from protocolPubkey");
  });

  // The same two lists are in bitcoin-script/test/script.test.ts.
  test.each([NaN, Infinity, -Infinity, -1, 0, 99_999, 100_000.5, 899_999.99, 499_999_999.5, 500_000_000, 600_053_000, 2 ** 31, 2 ** 32])(
    "rejects timelock %p, which is not a block height",
    (timelock) => {
      expect(() => deriveP2WSH(G, G2, timelock)).toThrow(
        `timelockHeight must be a block height ≥ 100000 and < 500000000 (got ${timelock})`,
      );
    },
  );

  test.each([100_000, 100_001, 499_999_999])("accepts timelock %p and encodes it exactly", (timelock) => {
    const push = bitcoin.script.decompile(deriveP2WSH(G, G2, timelock).redeemScript)![6] as Buffer;
    expect(bitcoin.script.number.decode(push, 5)).toBe(timelock);
  });
});

describe("timelockInBounds", () => {
  test("mirrors the contract window, bounds inclusive", () => {
    expect(MIN_TIMELOCK_MARGIN).toBe(1_008);
    expect(MAX_TIMELOCK_MARGIN).toBe(105_000);
    const confirmed = 900_000;
    expect(timelockInBounds(confirmed + 1_007, confirmed)).toBe(false);
    expect(timelockInBounds(confirmed + 1_008, confirmed)).toBe(true);
    expect(timelockInBounds(confirmed + 105_000, confirmed)).toBe(true);
    expect(timelockInBounds(confirmed + 105_001, confirmed)).toBe(false);
  });

  test("rejects non-integer heights", () => {
    expect(timelockInBounds(950_000.5, 900_000)).toBe(false);
    expect(timelockInBounds(950_000, Number.NaN)).toBe(false);
  });
});

describe("deriveDepositP2WSH", () => {
  const tip = 900_000;

  test("measures the window from tip + 1, the earliest confirming block", () => {
    expect(() => deriveDepositP2WSH(G, G2, tip + 1_008, tip)).toThrow("outside the deposit window");
    expect(() => deriveDepositP2WSH(G, G2, tip + 105_002, tip)).toThrow("outside the deposit window");
    for (const timelock of [tip + 1_009, tip + 105_001]) {
      expect(deriveDepositP2WSH(G, G2, timelock, tip)).toEqual(deriveP2WSH(G, G2, timelock));
    }
  });

  test("applies the key checks", () => {
    expect(() => deriveDepositP2WSH(G, G, tip + 50_000, tip)).toThrow(
      "userPubkey must differ from protocolPubkey",
    );
  });
});

describe("estimateReleaseFee", () => {
  const answer = (body: string) => spyOn(globalThis, "fetch").mockImplementation((async () => new Response(body)) as never);
  afterEach(() => {
    (globalThis.fetch as unknown as { mockRestore?: () => void }).mockRestore?.();
  });

  test.each([['{"3":{}}'], ['{"3":"x"}'], ["{}"], ['{"3":null,"6":"7"}']])(
    "a rate that is not a number takes the fallback: %s",
    async (body) => {
      answer(body);
      expect(await estimateReleaseFee("https://fee.test/api")).toBe(300);
    },
  );

  test.each([['{"3":500}'], ['{"6":1.5}']])("a reported rate is capped at 2 sat/vB with a 300 sat floor: %s", async (body) => {
    answer(body);
    expect(await estimateReleaseFee("https://fee.test/api")).toBe(300);
  });
});
