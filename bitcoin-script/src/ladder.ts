/**
 * Liquidation ladder: the 10 transactions a borrower signs at deposit, each
 * paying the keeper a larger share of the collateral and returning the rest to
 * the borrower.
 *
 * A rung spends the vault through the same cooperative branch as a release
 * (path A in `spend.ts`), so it needs the borrower's signature, made at
 * deposit, and the protocol's, made at liquidation. The borrower signs weeks
 * before a rung is used, so every field below is a constant the contract
 * shares: one byte of difference and the stored signatures do not spend.
 */

import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { deriveDepositAddress } from './address.js';
import { SECP256K1_N_HALF } from './keys.js';
import type { ProtocolSigner } from './keys.js';
import { decompileRedeemScript } from './script.js';

/** Share of the collateral each rung takes, in basis points. */
export const LADDER_RUNGS_BP = [2000, 3000, 4000, 5000, 6000, 7000, 8000, 8750, 9500, 10000] as const;

/**
 * Fee of every rung. The largest signed rung is 217 vbytes, so this is above
 * 1 sat/vbyte, the floor measured to relay on Signet on 2026-12-28; a zero-fee
 * rung is refused:
 * https://github.com/WritzProtocol/writz/issues/518#issuecomment-8157926559
 * Any further fee is added by a child spending the anchor.
 */
export const LADDER_BASE_FEE_SATS = 250n;

/** Value of the pay-to-anchor output: Bitcoin Core's dust limit for it. */
export const ANCHOR_SATS = 240n;

/** Pay-to-anchor scriptPubKey (BIP 433): anyone can spend it, with no signature. */
export const P2A_SCRIPT = Buffer.from('51024e73', 'hex');

/**
 * Version 3 (BIP 431). Measured on Signet on 2026-12-28: version 3
 * transactions with an anchor relay and confirm, and so does the child that
 * spends the anchor of an unconfirmed one:
 * https://github.com/WritzProtocol/writz/issues/518#issuecomment-8157926559
 */
export const LADDER_TX_VERSION = 3;
export const LADDER_SEQUENCE = 0xffff_fffd;
export const LADDER_LOCKTIME = 0;

/** Smallest value Bitcoin Core relays for each output type a rung can pay. */
export const LADDER_DUST_SATS = { p2wpkh: 294n, p2wsh: 330n, p2tr: 330n } as const;

const SIGHASH_ALL = bitcoin.Transaction.SIGHASH_ALL;

/** An output of some rung would be below the dust limit of its script. */
export class LadderAmountTooSmallError extends Error {
  override name = 'LadderAmountTooSmallError';
}

/** The keeper or payout script is not one a rung can pay. */
export class InvalidLadderScriptError extends Error {
  override name = 'InvalidLadderScriptError';
}

/** The submission is not the 10 rungs, in order. */
export class LadderLengthError extends Error {
  override name = 'LadderLengthError';
}

/** A signature uses a sighash type other than SIGHASH_ALL. */
export class LadderSighashError extends Error {
  override name = 'LadderSighashError';
}

/** A signature has s above n/2, which Bitcoin nodes do not relay. */
export class LadderHighSError extends Error {
  override name = 'LadderHighSError';
}

/** A signature is missing, malformed, or not by the expected key over this rung. */
export class LadderSignatureError extends Error {
  override name = 'LadderSignatureError';
}

/** Amounts of one rung, in satoshis. */
export interface RungAmounts {
  /** The rung's share of the collateral; the keeper pays the fee and the anchor from it. */
  grossSats: bigint;
  keeperSats: bigint;
  /** What returns to the borrower. 0 on the last rung, which has no such output. */
  remainderSats: bigint;
}

export interface LadderParams {
  /** Confirmed deposit transaction id, display (reversed) byte order. */
  txid: string;
  vout: number;
  /** Value of the deposit output in satoshis. */
  valueSats: bigint;
  /** 33-byte compressed public keys and height of the deposit script. */
  userPubkey: Buffer;
  protocolPubkey: Buffer;
  timelockHeight: number;
  /** Output script the keeper is paid to, from the contract's `get_keeper`. */
  keeperScript: Buffer;
  /** Output script the borrower's remainder is paid to (`payout_spk` in `deposit`). */
  payoutScript: Buffer;
  network: bitcoin.networks.Network;
}

export interface LadderRung {
  /** Position in the ladder, 0 to 9. */
  index: number;
  fractionBp: number;
  keeperSats: bigint;
  remainderSats: bigint;
  /** Unsigned as built; a wallet adds its partial signature to it. */
  psbt: bitcoin.Psbt;
  unsignedTx: bitcoin.Transaction;
  /** Display (reversed) byte order. Signing does not change it. */
  txid: string;
  /** BIP 143 digest both keys sign, with SIGHASH_ALL. */
  sighash: Buffer;
}

const isP2tr = (script: Buffer): boolean => script.length === 34 && script[0] === 0x51 && script[1] === 0x20;

/** Dust limit of a script a rung can pay, or null for any other script. */
function dustLimit(script: Buffer): bigint | null {
  if (script.length === 22 && script[0] === 0x00 && script[1] === 0x14) return LADDER_DUST_SATS.p2wpkh;
  if (script.length === 34 && script[0] === 0x00 && script[1] === 0x20) return LADDER_DUST_SATS.p2wsh;
  if (isP2tr(script)) return LADDER_DUST_SATS.p2tr;
  return null;
}

/**
 * Amounts of the 10 rungs for a collateral of `valueSats`.
 *
 * @throws {InvalidLadderScriptError} if a script is not P2WPKH, P2WSH or P2TR.
 * @throws {LadderAmountTooSmallError} if any rung has an output under its dust limit.
 */
export function ladderAmounts(valueSats: bigint, keeperScript: Buffer, payoutScript: Buffer): RungAmounts[] {
  const keeperDust = dustLimit(keeperScript);
  const payoutDust = dustLimit(payoutScript);
  if (keeperDust === null) throw new InvalidLadderScriptError('keeperScript must be P2WPKH, P2WSH or P2TR');
  if (payoutDust === null) throw new InvalidLadderScriptError('payoutScript must be P2WPKH, P2WSH or P2TR');

  return LADDER_RUNGS_BP.map((fractionBp, index) => {
    const grossSats = (valueSats * BigInt(fractionBp)) / 10_000n;
    const keeperSats = grossSats - LADDER_BASE_FEE_SATS - ANCHOR_SATS;
    const remainderSats = valueSats - grossSats;
    if (keeperSats < keeperDust) {
      throw new LadderAmountTooSmallError(`rung ${index}: keeper output of ${keeperSats} sats is under ${keeperDust}`);
    }
    if (fractionBp !== 10_000 && remainderSats < payoutDust) {
      throw new LadderAmountTooSmallError(`rung ${index}: remainder of ${remainderSats} sats is under ${payoutDust}`);
    }
    return { grossSats, keeperSats, remainderSats };
  });
}

/**
 * Builds the 10 unsigned rungs that spend a confirmed deposit.
 *
 * Outputs, in order: the keeper, the borrower's remainder (absent on the last
 * rung) and the anchor.
 */
export function buildLadder(params: LadderParams): LadderRung[] {
  const { txid, vout, valueSats, userPubkey, protocolPubkey, timelockHeight, keeperScript, payoutScript, network } = params;
  const { scriptPubKey, redeemScript } = deriveDepositAddress({ protocolPubkey, userPubkey, timelockHeight }, network);

  // The contract refuses both, and by then the BTC is already locked.
  if (payoutScript.equals(scriptPubKey)) throw new InvalidLadderScriptError('payoutScript must differ from the vault script');
  if (payoutScript.equals(keeperScript)) throw new InvalidLadderScriptError('payoutScript must differ from keeperScript');
  // The contract cannot check this one: BTC paid to a P2TR key that is not on the curve is lost.
  for (const script of [keeperScript, payoutScript]) {
    if (isP2tr(script) && !ecc.isXOnlyPoint(script.subarray(2))) {
      throw new InvalidLadderScriptError('a P2TR script must hold a valid public key');
    }
  }

  const value = Number(valueSats);

  return ladderAmounts(valueSats, keeperScript, payoutScript).map(({ keeperSats, remainderSats }, index) => {
    const psbt = new bitcoin.Psbt({ network });
    psbt.setVersion(LADDER_TX_VERSION);
    psbt.setLocktime(LADDER_LOCKTIME);
    psbt.addInput({
      hash: txid,
      index: vout,
      sequence: LADDER_SEQUENCE,
      witnessUtxo: { script: scriptPubKey, value },
      witnessScript: redeemScript,
      sighashType: SIGHASH_ALL,
    });
    psbt.addOutput({ script: keeperScript, value: Number(keeperSats) });
    if (remainderSats > 0n) psbt.addOutput({ script: payoutScript, value: Number(remainderSats) });
    psbt.addOutput({ script: P2A_SCRIPT, value: Number(ANCHOR_SATS) });

    const unsignedTx = bitcoin.Transaction.fromBuffer(psbt.data.getTransaction());
    return {
      index,
      fractionBp: LADDER_RUNGS_BP[index]!,
      keeperSats,
      remainderSats,
      psbt,
      unsignedTx,
      txid: unsignedTx.getId(),
      sighash: unsignedTx.hashForWitnessV0(0, redeemScript, value, SIGHASH_ALL),
    };
  });
}

/**
 * Turns the borrower's partial signatures into what `deposit` takes: one
 * 65-byte `r || s || recovery_id` per rung, in rung order.
 *
 * Every signature is checked against the sighash of the rung as built, so a
 * wallet that signed a different transaction is refused here.
 */
export function ladderSubmission(rungs: LadderRung[], userPubkey: Buffer): Buffer[] {
  if (rungs.length !== LADDER_RUNGS_BP.length || rungs.some((rung, i) => rung.index !== i)) {
    throw new LadderLengthError(`expected the ${LADDER_RUNGS_BP.length} rungs in order`);
  }
  return rungs.map(({ index, psbt, sighash }) => {
    const partial = psbt.data.inputs[0]?.partialSig?.find((ps) => ps.pubkey.equals(userPubkey));
    if (!partial) throw new LadderSignatureError(`rung ${index}: no signature by the borrower's key`);

    const sighashByte = partial.signature[partial.signature.length - 1];
    if (sighashByte !== SIGHASH_ALL) {
      throw new LadderSighashError(`rung ${index}: signed with sighash type ${sighashByte}, not SIGHASH_ALL`);
    }
    const rs = decodeDer(partial.signature, index);
    assertLowS(rs);
    for (let recoveryId = 0; recoveryId <= 3; recoveryId++) {
      const sig65 = Buffer.concat([rs, Buffer.from([recoveryId])]);
      if (recoversTo(sighash, sig65, userPubkey)) return sig65;
    }
    throw new LadderSignatureError(`rung ${index}: the signature is not by the borrower's key over this rung`);
  });
}

/**
 * The protocol's signature of one rung, as `publish_rung_cosignature` takes
 * it: 65 bytes, `r || s || recovery_id`.
 *
 * The signature is checked before it is returned: it must recover to the
 * signer's key, that key must be the protocol key of the vault script, and s
 * must be low, which the signers in `keys.ts` already ensure.
 */
export async function cosignRung(rung: LadderRung, signer: ProtocolSigner): Promise<Buffer> {
  const { witnessScript } = rung.psbt.data.inputs[0] ?? {};
  if (!witnessScript) throw new Error('witnessScript must be set on the rung');
  const [, protocolPubkey] = decompileRedeemScript(witnessScript);
  if (!signer.publicKey.equals(protocolPubkey as Buffer)) {
    throw new LadderSignatureError(`rung ${rung.index}: the signer is not the protocol key of the vault`);
  }
  const rs = Buffer.from(await signer.sign(rung.sighash));
  if (rs.length !== 64) throw new LadderSignatureError(`rung ${rung.index}: expected a 64-byte signature`);
  assertLowS(rs);
  for (const recoveryId of [0, 1]) {
    const sig65 = Buffer.concat([rs, Buffer.from([recoveryId])]);
    if (recoversTo(rung.sighash, sig65, signer.publicKey)) return sig65;
  }
  throw new LadderSignatureError(`rung ${rung.index}: the signature is not by the protocol key over this rung`);
}

/**
 * Witness stack of a co-signed rung, `[user_sig, protocol_sig, 0x01, witnessScript]`
 * as in `finalizePathA`, with each signature as strict DER plus the SIGHASH_ALL
 * byte. Only the encoding and low S are checked; `finalizeRung` also checks
 * that the signatures are valid.
 */
export function rungWitness(userSig65: Buffer, protocolSig65: Buffer, witnessScript: Buffer): Buffer[] {
  return [encodeDer(userSig65), encodeDer(protocolSig65), Buffer.from([0x01]), witnessScript];
}

/**
 * Assembles the broadcastable transaction of a co-signed rung. Refuses a
 * signature that is not by its key in the vault script over this rung.
 */
export function finalizeRung(rung: LadderRung, userSig65: Buffer, protocolSig65: Buffer): bitcoin.Transaction {
  const { witnessScript, witnessUtxo } = rung.psbt.data.inputs[0] ?? {};
  if (!witnessScript || !witnessUtxo) throw new Error('witnessScript and witnessUtxo must be set on the rung');
  // The PSBT may have been through a wallet, so tie its script to what was built.
  if (!rung.unsignedTx.hashForWitnessV0(0, witnessScript, witnessUtxo.value, SIGHASH_ALL).equals(rung.sighash)) {
    throw new Error(`rung ${rung.index}: the PSBT does not match the rung`);
  }

  const witness = rungWitness(userSig65, protocolSig65, witnessScript);
  // OP_IF <protocol> OP_CHECKSIGVERIFY <user> OP_CHECKSIG ...
  const [, protocolPubkey, , userPubkey] = decompileRedeemScript(witnessScript);
  if (!recoversTo(rung.sighash, userSig65, userPubkey as Buffer)) {
    throw new LadderSignatureError(`rung ${rung.index}: invalid borrower signature`);
  }
  if (!recoversTo(rung.sighash, protocolSig65, protocolPubkey as Buffer)) {
    throw new LadderSignatureError(`rung ${rung.index}: invalid protocol signature`);
  }

  const tx = rung.unsignedTx.clone();
  tx.setWitness(0, witness);
  return tx;
}

// ── Signature encoding ───────────────────────────────────────────────────────

/** `r || s` of a DER signature with its sighash byte. */
function decodeDer(signature: Buffer, index: number): Buffer {
  try {
    return bitcoin.script.signature.decode(signature).signature;
  } catch {
    throw new LadderSignatureError(`rung ${index}: the signature is not strict DER`);
  }
}

/** Strict DER plus the SIGHASH_ALL byte, from `r || s || recovery_id`. */
function encodeDer(sig65: Buffer): Buffer {
  if (sig65.length !== 65) throw new LadderSignatureError('a signature must be 65 bytes: r, s and the recovery id');
  assertLowS(sig65);
  return bitcoin.script.signature.encode(sig65.subarray(0, 64), SIGHASH_ALL);
}

/** `signature` starts with `r || s`. */
function assertLowS(signature: Buffer): void {
  if (BigInt(`0x${signature.toString('hex', 32, 64)}`) > SECP256K1_N_HALF) {
    throw new LadderHighSError('the signature has a high s value');
  }
}

/** True when `sig65` is a signature over `sighash` that recovers to `pubkey`. */
function recoversTo(sighash: Buffer, sig65: Buffer, pubkey: Buffer): boolean {
  const recoveryId = sig65[64]!;
  if (recoveryId > 3) return false;
  try {
    const recovered = ecc.recover(sighash, sig65.subarray(0, 64), recoveryId as 0 | 1 | 2 | 3, true);
    // ecc returns a Uint8Array, which the Buffer browsers use refuses to compare.
    return recovered !== null && Buffer.from(recovered).equals(pubkey);
  } catch {
    return false; // r or s out of range, or no point for this r and recovery id
  }
}
