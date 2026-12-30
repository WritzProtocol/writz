import { Buffer } from "buffer";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { deriveP2WSH, getBitcoinNetwork } from "@/lib/bitcoin/address";

// Spike #509, not for merge. The rungs mirror bitcoin-script/src/ladder.ts and are checked against test-vectors/ladder/v1.json.

const RUNGS_BP = [2000, 3000, 4000, 5000, 6000, 7000, 8000, 8750, 9500, 10000];
const FEE_SATS = 250n;
const ANCHOR_SATS = 240n;
const P2A_SCRIPT = Buffer.from("51024e73", "hex");
const SIGHASH_ALL = bitcoin.Transaction.SIGHASH_ALL;
const HALF_N = BigInt("0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0");

/** What a rung is built with. Anything but the default is only for finding out which part a wallet refuses. */
export interface Shape {
  version: 2 | 3;
  anchor: boolean;
}
export const LADDER_SHAPE: Shape = { version: 3, anchor: true };

export interface LadderInput {
  txid: string;
  vout: number;
  valueSats: number;
  userPubkey: string;
  protocolPubkey: string;
  timelockHeight: number;
  keeperScript: string;
  payoutScript: string;
}

export interface Rung {
  index: number;
  keeperSats: number;
  remainderSats: number;
  txid: string;
  unsignedTx: string;
  /** BIP-143 digest, computed here from the transaction as built and never from what the wallet returns. */
  sighash: string;
  psbtBase64: string;
}

export function buildRungs(input: LadderInput, shape: Shape = LADDER_SHAPE): Rung[] {
  const { scriptPubKey, redeemScript } = deriveP2WSH(input.protocolPubkey, input.userPubkey, input.timelockHeight);
  const value = BigInt(input.valueSats);
  return RUNGS_BP.map((bp, index) => {
    const gross = (value * BigInt(bp)) / 10_000n;
    const keeperSats = Number(gross - FEE_SATS - ANCHOR_SATS);
    const remainderSats = Number(value - gross);
    const psbt = new bitcoin.Psbt({ network: getBitcoinNetwork() });
    psbt.setVersion(shape.version);
    psbt.setLocktime(0);
    psbt.addInput({
      hash: input.txid,
      index: input.vout,
      sequence: 0xffff_fffd,
      witnessUtxo: { script: scriptPubKey, value: input.valueSats },
      witnessScript: redeemScript,
      sighashType: SIGHASH_ALL,
    });
    psbt.addOutput({ script: Buffer.from(input.keeperScript, "hex"), value: keeperSats });
    if (remainderSats > 0) psbt.addOutput({ script: Buffer.from(input.payoutScript, "hex"), value: remainderSats });
    if (shape.anchor) psbt.addOutput({ script: P2A_SCRIPT, value: Number(ANCHOR_SATS) });
    const tx = bitcoin.Transaction.fromBuffer(psbt.data.getTransaction());
    return {
      index,
      keeperSats,
      remainderSats,
      txid: tx.getId(),
      unsignedTx: tx.toHex(),
      sighash: tx.hashForWitnessV0(0, redeemScript, input.valueSats, SIGHASH_ALL).toString("hex"),
      psbtBase64: psbt.toBase64(),
    };
  });
}

/** What a wallet returned for one rung, as observed. */
export interface Inspection {
  ok: boolean;
  /** The first thing that is not what `writz-lend` needs, or null. */
  problem: string | null;
  finalized: boolean;
  sameTx: boolean;
  sighashByte: number | null;
  lowS: boolean | null;
  /** The signature verifies against our sighash and the connected key. */
  verifies: boolean | null;
  /** Every recovery id that gives back the connected key; exactly one is expected. */
  recoveryIds: number[];
  recoveredPubkey: string | null;
  /** `r || s || recid`, hex. */
  sig65: string | null;
}

export function inspectSigned(rung: Rung, signedPsbtBase64: string, userPubkey: string): Inspection {
  const out: Inspection = {
    ok: false,
    problem: null,
    finalized: false,
    sameTx: false,
    sighashByte: null,
    lowS: null,
    verifies: null,
    recoveryIds: [],
    recoveredPubkey: null,
    sig65: null,
  };
  const fail = (problem: string): Inspection => ({ ...out, problem });

  let psbt: bitcoin.Psbt;
  try {
    psbt = bitcoin.Psbt.fromBase64(signedPsbtBase64);
  } catch {
    return fail("the wallet did not return a readable PSBT");
  }
  const input = psbt.data.inputs[0];
  out.finalized = Boolean(input?.finalScriptWitness || input?.finalScriptSig);
  out.sameTx = bitcoin.Transaction.fromBuffer(psbt.data.getTransaction()).toHex() === rung.unsignedTx;
  if (!out.sameTx) return fail("the wallet changed the transaction");

  const pubkey = Buffer.from(userPubkey, "hex");
  const partial = input?.partialSig?.find((p) => Buffer.from(p.pubkey).equals(pubkey));
  if (!partial) return fail(out.finalized ? "the input came back finalized, with no partialSig" : "no partialSig by the connected key");

  const der = Buffer.from(partial.signature);
  out.sighashByte = der[der.length - 1] ?? null;
  let rs: Buffer;
  try {
    rs = bitcoin.script.signature.decode(der).signature;
  } catch {
    return fail("the signature is not strict DER");
  }
  const sighash = Buffer.from(rung.sighash, "hex");
  out.lowS = BigInt(`0x${rs.toString("hex", 32, 64)}`) <= HALF_N;
  // Strict mode is off so a high-S signature is still reported as valid or not; lowS says it apart.
  out.verifies = ecc.verify(sighash, pubkey, rs);
  for (const id of [0, 1, 2, 3] as const) {
    let recovered: Uint8Array | null = null;
    try {
      recovered = ecc.recover(sighash, rs, id, true);
    } catch {
      // No point for this r and recovery id.
    }
    // The browser's Buffer.equals throws on the plain Uint8Array that recover returns; Bun's and Node's do not.
    if (recovered && Buffer.from(recovered).equals(pubkey)) out.recoveryIds.push(id);
  }
  if (out.recoveryIds.length > 0) {
    out.recoveredPubkey = userPubkey;
    out.sig65 = Buffer.concat([rs, Buffer.from([out.recoveryIds[0]!])]).toString("hex");
  }

  if (out.sighashByte !== SIGHASH_ALL) return fail(`signed with sighash type ${out.sighashByte}, not 1`);
  if (!out.lowS) return fail("high S");
  if (!out.verifies) return fail("does not verify against our BIP-143 sighash");
  if (out.recoveryIds.length !== 1) return fail(`${out.recoveryIds.length} recovery ids give the connected key`);
  if (out.finalized) return fail("the input came back finalized");
  return { ...out, ok: true };
}
