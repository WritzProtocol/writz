import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { buildRungs, inspectSigned, type Rung } from "./ladder";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Vector = { id: string; kind: string; input: any; expected: any };
const file = path.resolve(import.meta.dir, "../../../../../../../test-vectors/ladder/v1.json");
const vectors = (JSON.parse(readFileSync(file, "utf8")) as { vectors: Vector[] }).vectors;
const txs = vectors.filter((v) => v.kind === "ladder_tx");

const rungOf = (v: Vector): Rung =>
  buildRungs({
    txid: v.input.outpoint.txid_display,
    vout: v.input.outpoint.vout,
    valueSats: Number(v.input.collateral_sats),
    userPubkey: v.input.user_pubkey,
    protocolPubkey: v.input.protocol_pubkey,
    timelockHeight: v.input.timelock_height,
    keeperScript: v.input.keeper_spk,
    payoutScript: v.input.payout_spk,
  })[v.input.rung]!;

/** The rung's PSBT as a wallet would return it, with `rs` and `type` as its partial signature. */
function returned(rung: Rung, pubkey: string, rs: Buffer, type = 1): string {
  const psbt = bitcoin.Psbt.fromBase64(rung.psbtBase64);
  const der = bitcoin.script.signature.encode(rs, 1);
  der[der.length - 1] = type;
  psbt.data.updateInput(0, { partialSig: [{ pubkey: Buffer.from(pubkey, "hex"), signature: der }] });
  return psbt.toBase64();
}

describe("buildRungs", () => {
  test("has ladder_tx vectors to check", () => expect(txs.length).toBeGreaterThan(0));
  for (const v of txs) {
    test(`matches ${v.id}`, () => {
      const rung = rungOf(v);
      expect(rung.unsignedTx).toBe(v.expected.unsigned_tx);
      expect(rung.sighash).toBe(v.expected.sighash);
      expect(rung.txid).toBe(v.expected.txid_display);
      expect(Buffer.from(rung.psbtBase64, "base64").toString("hex")).toBe(v.expected.psbt);
    });
  }
});

describe("inspectSigned", () => {
  const v = txs.find((t) => t.id === "tx-main-rung-0")!;
  const sig = vectors.find((s) => s.id === "signature-main-rung-0-user")!.expected;
  const rung = rungOf(v);
  const rs = Buffer.from(sig.sig_65.slice(0, 128), "hex");

  test("accepts the vector signature and rebuilds its 65 bytes", () => {
    const r = inspectSigned(rung, returned(rung, sig.pubkey, rs), sig.pubkey);
    expect(r.problem).toBeNull();
    expect(r.ok).toBe(true);
    expect(r.sig65).toBe(sig.sig_65);
    expect(r.recoveryIds).toEqual([sig.recovery_id]);
  });

  test("reports a high-S signature", () => {
    const n = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
    const s = (n - BigInt(`0x${rs.toString("hex", 32, 64)}`)).toString(16).padStart(64, "0");
    const high = Buffer.concat([rs.subarray(0, 32), Buffer.from(s, "hex")]);
    const r = inspectSigned(rung, returned(rung, sig.pubkey, high), sig.pubkey);
    expect([r.ok, r.lowS, r.problem]).toEqual([false, false, "high S"]);
  });

  test("reports another sighash type", () => {
    const r = inspectSigned(rung, returned(rung, sig.pubkey, rs, 2), sig.pubkey);
    expect([r.ok, r.sighashByte]).toEqual([false, 2]);
  });

  test("reports a signature by another key", () => {
    const other = Buffer.from(ecc.sign(Buffer.from(rung.sighash, "hex"), Buffer.alloc(32, 7)));
    const r = inspectSigned(rung, returned(rung, sig.pubkey, other), sig.pubkey);
    expect([r.ok, r.verifies, r.recoveryIds.length]).toEqual([false, false, 0]);
  });

  test("reports an unsigned PSBT and one for another rung", () => {
    expect(inspectSigned(rung, rung.psbtBase64, sig.pubkey).problem).toBe("no partialSig by the connected key");
    const next = rungOf(txs.find((t) => t.id === "tx-main-rung-3")!);
    expect(inspectSigned(rung, next.psbtBase64, sig.pubkey).sameTx).toBe(false);
  });
});
