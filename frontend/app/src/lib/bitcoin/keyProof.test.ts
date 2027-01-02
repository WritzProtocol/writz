import { describe, expect, it } from "bun:test";
import { createHash, randomBytes } from "crypto";
import * as ecc from "@bitcoinerlab/secp256k1";
import { depositKeyMessage, parseMessageSignature, signedMessageFrame } from "./keyProof";

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest();

/** Shared with spv-types/src/key_proof.rs tests: both sides must produce this digest. */
export const VECTOR = {
  contract: "CAQBLCAPGXXCZTJDAJLY7E4PTJYGR6CY4YWH4JSJKFXYIHW3GANP6RFM",
  depositor: "GB2BSYQS3FRJ5LZSSIDF3ZCSG5MKWJT5SZ3OZO4QRCAMCR357YAVPTWT",
  txid: "e80765d874d4e31da59b6f30617cf7018fe635f836a892dc671d77bcb7c1ee24",
};

describe("depositKeyMessage", () => {
  it("names the contract, the depositor and the display txid, in that order", () => {
    expect(depositKeyMessage(VECTOR.contract, VECTOR.depositor, VECTOR.txid.toUpperCase())).toBe(
      `Writz deposit\ncontract:${VECTOR.contract}\ndepositor:${VECTOR.depositor}\ntxid:${VECTOR.txid}`,
    );
  });

  it("frames and hashes like a Bitcoin signed message, matching the contract", () => {
    const msg = depositKeyMessage(VECTOR.contract, VECTOR.depositor, VECTOR.txid);
    const digest = sha256(sha256(signedMessageFrame(msg))).toString("hex");
    expect(digest).toBe(EXPECTED_DIGEST);
  });
});

describe("parseMessageSignature", () => {
  it("accepts a 65-byte compressed-key signature", () => {
    const sig = Buffer.alloc(65, 1);
    sig[0] = 39; // native segwit P2WPKH
    expect(parseMessageSignature(sig.toString("base64")).length).toBe(65);
  });

  it("refuses BIP-322 blobs and uncompressed-key headers", () => {
    expect(() => parseMessageSignature(Buffer.alloc(80).toString("base64"))).toThrow(/ECDSA/);
    const uncompressed = Buffer.alloc(65, 1);
    uncompressed[0] = 27;
    expect(() => parseMessageSignature(uncompressed.toString("base64"))).toThrow(/uncompressed/);
  });
});

describe("parseMessageSignature with a high s", () => {
  // Written out instead of taken from `keyProof`, so a wrong bound there shows here.
  const ORDER = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
  const HALF_ORDER = BigInt("0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0");
  const HEADERS = { P2PKH: 31, "P2SH-P2WPKH": 35, P2WPKH: 39 };

  const digest = sha256(sha256(signedMessageFrame("Writz deposit")));
  const word = (n: bigint) => Buffer.from(n.toString(16).padStart(64, "0"), "hex");
  const signature = (header: number, r: Uint8Array, s: bigint) => Buffer.concat([Buffer.from([header]), r, word(s)]);
  const parse = (sig: Buffer) => parseMessageSignature(sig.toString("base64")).toString("hex");
  const recover = (sig: Buffer) => {
    const recoveryId = ((sig[0] - 27) & 3) as 0 | 1 | 2 | 3;
    return Buffer.from(ecc.recover(digest, sig.subarray(1), recoveryId, true)!).toString("hex");
  };

  /** A low-s signature of `digest` by a new key, with this recovery id. */
  function sign(recoveryId: number) {
    for (;;) {
      const key = randomBytes(32);
      const signed = ecc.signRecoverable(digest, key);
      if (signed.recoveryId !== recoveryId) continue;
      const [r, s] = [signed.signature.slice(0, 32), signed.signature.slice(32)];
      const pubkey = Buffer.from(ecc.pointFromScalar(key, true)!).toString("hex");
      return { r, s: BigInt(`0x${Buffer.from(s).toString("hex")}`), pubkey };
    }
  }

  for (const [type, first] of Object.entries(HEADERS)) {
    for (const recoveryId of [0, 1]) {
      it(`returns the low-s signature of the same key: ${type}, recovery id ${recoveryId}`, () => {
        const { r, s, pubkey } = sign(recoveryId);
        const low = signature(first + recoveryId, r, s);
        const high = signature(first + (recoveryId ^ 1), r, ORDER - s);
        expect(recover(high)).toBe(pubkey);

        expect(parse(high)).toBe(low.toString("hex"));
        expect(recover(low)).toBe(pubkey);
        expect(parse(low)).toBe(low.toString("hex"));
      });
    }
  }

  // No signer reaches these ids, so r is picked: r + n is on the curve for r = 2.
  it("swaps recovery ids 2 and 3", () => {
    for (const first of Object.values(HEADERS)) {
      for (const [from, to] of [[2, 3], [3, 2]]) {
        const high = signature(first + from, word(2n), ORDER - 1n);
        const low = signature(first + to, word(2n), 1n);
        expect(parse(high)).toBe(low.toString("hex"));
        expect(recover(low)).toBe(recover(high));
      }
    }
  });

  it("starts right above half the order", () => {
    const { r } = sign(0);
    const half = signature(39, r, HALF_ORDER);
    expect(parse(half)).toBe(half.toString("hex"));
    expect(parse(signature(40, r, HALF_ORDER + 1n))).toBe(half.toString("hex"));
  });

  it("leaves an s out of range for the contract to refuse", () => {
    const { r } = sign(0);
    for (const s of [0n, ORDER, ORDER + 1n, 2n ** 256n - 1n]) {
      const malformed = signature(39, r, s);
      expect(parse(malformed)).toBe(malformed.toString("hex"));
    }
  });
});

const EXPECTED_DIGEST = "0125d670b399e17a6b05d0a323ec534376f94b089e5470a14bc25687e42099ee";
