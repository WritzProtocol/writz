import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { displayHash, internalHash, readBestTip, readCanonicalHash, readCheckpoint } from "../src/stellar/spv.ts";
import { FakeStellar, SIGNET_BLOCK_1, SPV_ID } from "./helpers.ts";

/**
 * Signet block 1, its 80-byte header as served by public Signet Esplora
 * (`/block/<hash>/header`). Its SHA256d digest is the block hash in internal
 * byte order: the bytes bitcoin-spv stores and returns.
 */
const SIGNET_BLOCK_1_HEADER =
  "00000020f61eee3b63a380a477a063af32b2bbc97c9ff9f01f2c4225e973988108000000f575c83235984e7dc4afc1f30944c170462e84437ab6f2d52e16878a79e4678bd1914d5fae77031eccf40700";

const sha256d = (bytes: Buffer) => createHash("sha256").update(createHash("sha256").update(bytes).digest()).digest();

describe("block hash byte order", () => {
  const internal = sha256d(Buffer.from(SIGNET_BLOCK_1_HEADER, "hex"));

  test("the digest of a real Signet header, as the contract stores it, reads as the explorer hash", () => {
    expect(displayHash(internal, "hash")).toBe(SIGNET_BLOCK_1);
    // The digest's own order is not what any explorer or source shows.
    expect(internal.toString("hex")).not.toBe(SIGNET_BLOCK_1);
    expect(internal.toString("hex")).toBe("533b53ded9bff4adc94101d32400a144c54edc5ed492a3b26c63b2d686000000");
  });

  test("internalHash is the inverse", () => {
    expect(Buffer.from(internalHash(SIGNET_BLOCK_1)).equals(internal)).toBe(true);
    expect(displayHash(internalHash(SIGNET_BLOCK_1), "hash")).toBe(SIGNET_BLOCK_1);
  });

  test("anything but 32 bytes is refused", () => {
    expect(() => displayHash(Buffer.alloc(31), "hash")).toThrow("hash is not 32 bytes");
    expect(() => displayHash(SIGNET_BLOCK_1, "hash")).toThrow("hash is not 32 bytes");
    expect(() => internalHash(SIGNET_BLOCK_1.toUpperCase())).toThrow();
  });
});

describe("bitcoin-spv reads", () => {
  const internal = sha256d(Buffer.from(SIGNET_BLOCK_1_HEADER, "hex"));

  test("get_checkpoint is typed with its hash in display order", async () => {
    const stellar = new FakeStellar();
    stellar.reads.set(`${SPV_ID}.get_checkpoint`, { block_hash: internal, height: 1, bits: 503543726, time: 1598918400, period_start_time: 1598918400, set_at_ledger: 7 });
    expect(await readCheckpoint(stellar, SPV_ID)).toEqual({ hash: SIGNET_BLOCK_1, height: 1, bits: 503543726, time: 1598918400, periodStartTime: 1598918400, setAtLedger: 7 });
  });

  test("an absent checkpoint, tip or canonical hash reads as null", async () => {
    const stellar = new FakeStellar();
    stellar.reads.set(`${SPV_ID}.get_checkpoint`, null);
    stellar.reads.set(`${SPV_ID}.get_best_tip`, undefined);
    stellar.reads.set(`${SPV_ID}.get_canonical_hash(5)`, null);
    expect(await readCheckpoint(stellar, SPV_ID)).toBeNull();
    expect(await readBestTip(stellar, SPV_ID)).toBeNull();
    expect(await readCanonicalHash(stellar, SPV_ID, 5)).toBeNull();
  });

  test("get_best_tip and get_canonical_hash are typed with display-order hashes", async () => {
    const stellar = new FakeStellar();
    stellar.reads.set(`${SPV_ID}.get_best_tip`, { hash: internal, height: 1, chainwork: 5n });
    stellar.reads.set(`${SPV_ID}.get_canonical_hash(1)`, internal);
    expect(await readBestTip(stellar, SPV_ID)).toEqual({ hash: SIGNET_BLOCK_1, height: 1, chainwork: 5n });
    expect(await readCanonicalHash(stellar, SPV_ID, 1)).toBe(SIGNET_BLOCK_1);
  });

  test("a malformed answer is refused, never read as a value", async () => {
    const stellar = new FakeStellar();
    stellar.reads.set(`${SPV_ID}.get_checkpoint`, { block_hash: internal, height: -1, bits: 1, time: 1, period_start_time: 1, set_at_ledger: 1 });
    stellar.reads.set(`${SPV_ID}.get_best_tip`, { hash: internal, height: 1, chainwork: 5 });
    await expect(readCheckpoint(stellar, SPV_ID)).rejects.toThrow("checkpoint height is not a u32");
    await expect(readBestTip(stellar, SPV_ID)).rejects.toThrow("chainwork");
  });
});
