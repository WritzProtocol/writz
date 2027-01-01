/**
 * Liquidation ladder tests: amounts, the fields every rung fixes, and the path
 * from wallet signatures to a broadcastable transaction. The same rungs are
 * checked against Bitcoin Core by `bun run vectors:regtest`.
 */

import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import {
  buildLadder,
  cosignRung,
  finalizeRung,
  ladderAmounts,
  ladderSubmission,
  rungWitness,
  InvalidLadderScriptError,
  LadderAmountTooSmallError,
  LadderHighSError,
  LadderLengthError,
  LadderSighashError,
  LadderSignatureError,
} from '../src/ladder.js';
import type { LadderRung } from '../src/ladder.js';
import { deriveDepositAddress } from '../src/address.js';
import { keyPairFromPrivkey } from '../src/keys.js';
import { deserializeWitness, finalizePathA } from '../src/spend.js';

const network = bitcoin.networks.regtest;
const { SIGHASH_ALL, SIGHASH_NONE, SIGHASH_SINGLE, SIGHASH_ANYONECANPAY } = bitcoin.Transaction;
const CURVE_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const testKey = (label: string) => keyPairFromPrivkey(bitcoin.crypto.sha256(Buffer.from(label)), network);
const user = testKey('ladder test user');
const protocol = testKey('ladder test protocol');
const stranger = testKey('ladder test stranger');

const p2wpkh = (byte: number) => Buffer.concat([Buffer.from('0014', 'hex'), Buffer.alloc(20, byte)]);
const p2wsh = (byte: number) => Buffer.concat([Buffer.from('0020', 'hex'), Buffer.alloc(32, byte)]);
const p2tr = (byte: number) =>
  Buffer.concat([Buffer.from('5120', 'hex'), testKey(`ladder test taproot ${byte}`).publicKey.subarray(1)]);
/** 0x05 repeated is not the x coordinate of any curve point. */
const P2TR_OFF_CURVE = Buffer.from(`5120${'05'.repeat(32)}`, 'hex');
const P2PKH = Buffer.from(`76a914${'11'.repeat(20)}88ac`, 'hex');

const params = {
  txid: 'de'.repeat(32),
  vout: 1,
  valueSats: 100_000n,
  userPubkey: user.publicKey,
  protocolPubkey: protocol.publicKey,
  timelockHeight: 900_000,
  keeperScript: p2wsh(0x22),
  payoutScript: p2wpkh(0x33),
  network,
};

const signedLadder = (): LadderRung[] =>
  buildLadder(params).map((rung) => {
    rung.psbt.signInput(0, user.signer);
    return rung;
  });

/** A ladder whose rung 0 carries `signature` as the borrower's partial signature. */
function withFirstSignature(signature: Buffer): LadderRung[] {
  const rungs = signedLadder();
  rungs[0] = buildLadder(params)[0]!;
  rungs[0].psbt.updateInput(0, { partialSig: [{ pubkey: user.publicKey, signature }] });
  return rungs;
}

/** 65-byte signature over `sighash` by `key`. */
function sign65(key: typeof user, sighash: Buffer): Buffer {
  const { signature, recoveryId } = ecc.signRecoverable(sighash, key.signer.privateKey!);
  return Buffer.concat([signature, Buffer.from([recoveryId])]);
}

/** The other valid form of a signature: s replaced by n - s. */
function highS(sig65: Buffer): Buffer {
  const s = CURVE_N - BigInt(`0x${sig65.toString('hex', 32, 64)}`);
  return Buffer.concat([
    sig65.subarray(0, 32),
    Buffer.from(s.toString(16).padStart(64, '0'), 'hex'),
    Buffer.from([sig65[64]! ^ 1]),
  ]);
}

describe('ladder amounts', () => {
  test('amounts follow the formula', () => {
    const shares = [2000n, 3000n, 4000n, 5000n, 6000n, 7000n, 8000n, 8750n, 9500n, 10000n];
    for (const valueSats of [6_581n, 100_000n, 1_000_000n]) {
      const amounts = ladderAmounts(valueSats, p2wsh(1), p2tr(2));
      const rungs = buildLadder({ ...params, valueSats, keeperScript: p2wsh(1), payoutScript: p2tr(2) });
      expect(amounts).toHaveLength(10);
      expect(rungs).toHaveLength(10);

      rungs.forEach((rung, i) => {
        const gross = (valueSats * shares[i]!) / 10_000n;
        expect(amounts[i]).toEqual({ grossSats: gross, keeperSats: gross - 490n, remainderSats: valueSats - gross });
        expect(rung.keeperSats).toBe(gross - 490n);
        expect(rung.remainderSats).toBe(valueSats - gross);
        expect(rung.fractionBp).toBe(Number(shares[i]));

        const paid = rung.unsignedTx.outs.reduce((sum, out) => sum + BigInt(out.value), 0n);
        expect(paid + 250n).toBe(valueSats);
      });
      expect(rungs[9]!.unsignedTx.outs).toHaveLength(2);
      expect(rungs[9]!.remainderSats).toBe(0n);
    }
  });

  test('rejects dust', () => {
    // The 2,000 bp keeper output: 20% of 3,900 less 490 is 290, under 294.
    expect(() => ladderAmounts(3_900n, p2wpkh(1), p2wpkh(2))).toThrow(LadderAmountTooSmallError);
    expect(() => ladderAmounts(3_900n, p2wpkh(1), p2wpkh(2))).toThrow(/rung 0: keeper output of 290/);
    expect(() => buildLadder({ ...params, valueSats: 5_000n })).toThrow(LadderAmountTooSmallError);
  });

  test('the smallest collateral is set by the dust limit of the scripts', () => {
    expect(() => ladderAmounts(5_860n, p2wpkh(1), p2wpkh(2))).toThrow(LadderAmountTooSmallError);
    expect(ladderAmounts(5_861n, p2wpkh(1), p2wpkh(2))[8]!.remainderSats).toBe(294n);
    for (const [keeper, payout] of [[p2wsh(1), p2tr(2)], [p2tr(1), p2wsh(2)]] as const) {
      expect(() => ladderAmounts(6_580n, keeper, payout)).toThrow(LadderAmountTooSmallError);
      expect(ladderAmounts(6_581n, keeper, payout)[8]!.remainderSats).toBe(330n);
    }
  });

  test('rejects scripts', () => {
    const { scriptPubKey } = deriveDepositAddress(params, network);
    const refused = [
      { payoutScript: scriptPubKey },
      { payoutScript: params.keeperScript },
      { payoutScript: P2PKH },
      { payoutScript: P2TR_OFF_CURVE },
      { payoutScript: Buffer.alloc(0) },
      { keeperScript: P2PKH },
      { keeperScript: P2TR_OFF_CURVE },
      { keeperScript: Buffer.from('51024e73', 'hex') },
      { keeperScript: p2wsh(1).subarray(0, 33) },
    ];
    for (const change of refused) {
      expect(() => buildLadder({ ...params, ...change })).toThrow(InvalidLadderScriptError);
    }
  });
});

describe('ladder transactions', () => {
  test('fixed fields', () => {
    const { scriptPubKey, redeemScript } = deriveDepositAddress(params, network);
    for (const { index, unsignedTx, psbt, txid } of buildLadder(params)) {
      expect(unsignedTx.version).toBe(3);
      expect(unsignedTx.locktime).toBe(0);
      expect(unsignedTx.ins).toHaveLength(1);
      expect(unsignedTx.ins[0]!.sequence).toBe(0xfffffffd);
      expect(unsignedTx.ins[0]!.index).toBe(1);
      expect(Buffer.from(unsignedTx.ins[0]!.hash).reverse().toString('hex')).toBe(params.txid);

      const remainder = index === 9 ? [] : [params.payoutScript.toString('hex')];
      expect(unsignedTx.outs.map((out) => out.script.toString('hex'))).toEqual([
        params.keeperScript.toString('hex'),
        ...remainder,
        '51024e73',
      ]);
      expect(unsignedTx.outs.at(-1)!.value).toBe(240);

      const input = psbt.data.inputs[0]!;
      expect(input.witnessUtxo).toEqual({ script: scriptPubKey, value: 100_000 });
      expect(input.witnessScript).toEqual(redeemScript);
      expect(input.sighashType).toBe(SIGHASH_ALL);
      expect(txid).toBe(unsignedTx.getId());
    }
  });

  test('signed rung validates', () => {
    for (const rung of buildLadder(params)) {
      rung.psbt.signInput(0, user.signer);
      rung.psbt.signInput(0, protocol.signer);
      expect(rung.psbt.validateSignaturesOfInput(0, (pubkey, hash, sig) => ecc.verify(hash, pubkey, sig))).toBe(true);

      const tx = finalizeRung(rung, sign65(user, rung.sighash), sign65(protocol, rung.sighash));
      finalizePathA(rung.psbt, 0, user.publicKey, protocol.publicKey);
      expect(tx.ins[0]!.witness).toEqual(deserializeWitness(rung.psbt.data.inputs[0]!.finalScriptWitness!));
      expect(tx.toHex()).toBe(rung.psbt.extractTransaction().toHex());
      expect(tx.getId()).toBe(rung.txid);
    }
  });

  test('the fee covers 1 sat/vbyte of the largest signed rung', () => {
    // Longest outputs, a 4-byte timelock push and two 72-byte signatures.
    const rung = buildLadder({ ...params, payoutScript: p2tr(4), timelockHeight: 8_388_608 })[0]!;
    const tx = rung.unsignedTx.clone();
    tx.setWitness(0, [
      Buffer.alloc(72),
      Buffer.alloc(72),
      Buffer.from([1]),
      rung.psbt.data.inputs[0]!.witnessScript!,
    ]);
    expect(tx.virtualSize()).toBe(217);
    expect(rung.psbt.data.inputs[0]!.witnessUtxo!.value - tx.outs.reduce((sum, out) => sum + out.value, 0)).toBe(250);
  });
});

describe('ladder signatures', () => {
  test('recovery id recovers the user key', () => {
    const rungs = signedLadder();
    const submission = ladderSubmission(rungs, user.publicKey);
    expect(submission).toHaveLength(10);
    submission.forEach((sig, i) => {
      expect(sig).toHaveLength(65);
      expect(sig).toEqual(sign65(user, rungs[i]!.sighash));
      const recovered = ecc.recover(rungs[i]!.sighash, sig.subarray(0, 64), sig[64] as 0 | 1 | 2 | 3, true);
      expect(Buffer.from(recovered!)).toEqual(user.publicKey);
    });
  });

  test("signatures are accepted with a browser's Buffer, whose equals takes only a Buffer", () => {
    const { equals } = Buffer.prototype;
    Buffer.prototype.equals = function (other: Uint8Array) {
      if (!Buffer.isBuffer(other)) throw new TypeError('Argument must be a Buffer');
      return equals.call(this, other);
    };
    try {
      expect(ladderSubmission(signedLadder(), user.publicKey)).toHaveLength(10);
    } finally {
      Buffer.prototype.equals = equals;
    }
  });

  test('submission refuses non-ALL and high-S', () => {
    const { unsignedTx, psbt, sighash } = buildLadder(params)[0]!;
    const script = psbt.data.inputs[0]!.witnessScript!;
    for (const type of [SIGHASH_NONE, SIGHASH_SINGLE, SIGHASH_ALL | SIGHASH_ANYONECANPAY]) {
      const digest = unsignedTx.hashForWitnessV0(0, script, 100_000, type);
      const signature = bitcoin.script.signature.encode(user.signer.sign(digest), type);
      expect(() => ladderSubmission(withFirstSignature(signature), user.publicKey)).toThrow(LadderSighashError);
    }
    const high = bitcoin.script.signature.encode(highS(sign65(user, sighash)).subarray(0, 64), SIGHASH_ALL);
    expect(() => ladderSubmission(withFirstSignature(high), user.publicKey)).toThrow(LadderHighSError);
  });

  test('submission refuses a signature that is missing, malformed, by another key or over another rung', () => {
    const rungs = buildLadder(params);
    const encoded = (key: typeof user, digest: Buffer) =>
      bitcoin.script.signature.encode(key.signer.sign(digest), SIGHASH_ALL);

    expect(() => ladderSubmission(rungs, user.publicKey)).toThrow(LadderSignatureError);
    for (const signature of [encoded(stranger, rungs[0]!.sighash), encoded(user, rungs[1]!.sighash)]) {
      expect(() => ladderSubmission(withFirstSignature(signature), user.publicKey)).toThrow(LadderSignatureError);
    }

    const malformed = signedLadder();
    malformed[0]!.psbt.data.inputs[0]!.partialSig![0]!.signature = Buffer.from('300101', 'hex');
    expect(() => ladderSubmission(malformed, user.publicKey)).toThrow(LadderSignatureError);
  });

  test('submission refuses anything but the 10 rungs in order', () => {
    const rungs = signedLadder();
    const swapped = [rungs[1]!, rungs[0]!, ...rungs.slice(2)];
    for (const list of [[], rungs.slice(0, 9), [...rungs, rungs[9]!], swapped]) {
      expect(() => ladderSubmission(list, user.publicKey)).toThrow(LadderLengthError);
    }
  });

  test('a high-S signature by either key is refused', () => {
    const rung = buildLadder(params)[3]!;
    const script = rung.psbt.data.inputs[0]!.witnessScript!;
    const good = [sign65(user, rung.sighash), sign65(protocol, rung.sighash)] as const;
    const pairs = [[highS(good[0]), good[1]], [good[0], highS(good[1])]] as const;
    for (const [userSig, protocolSig] of pairs) {
      expect(() => rungWitness(userSig, protocolSig, script)).toThrow(LadderHighSError);
      expect(() => finalizeRung(rung, userSig, protocolSig)).toThrow(LadderHighSError);
    }
  });

  test('finalizeRung refuses a signature that does not recover to its key', () => {
    const rung = buildLadder(params)[3]!;
    const userSig = sign65(user, rung.sighash);
    const protocolSig = sign65(protocol, rung.sighash);
    const withRecoveryId = (sig: Buffer, id: number) => Buffer.concat([sig.subarray(0, 64), Buffer.from([id])]);

    const pairs: [Buffer, Buffer][] = [
      [protocolSig, userSig], // swapped
      [sign65(stranger, rung.sighash), protocolSig],
      [userSig, sign65(stranger, rung.sighash)],
      [withRecoveryId(userSig, userSig[64]! ^ 1), protocolSig],
      [userSig, withRecoveryId(protocolSig, 4)],
      [Buffer.alloc(65), protocolSig],
      [userSig.subarray(0, 64), protocolSig],
    ];
    for (const [a, b] of pairs) expect(() => finalizeRung(rung, a, b)).toThrow(LadderSignatureError);
    expect(() => finalizeRung(rung, userSig, protocolSig)).not.toThrow();
  });

  test('finalizeRung refuses a rung whose PSBT is another one', () => {
    const rung = buildLadder(params)[3]!;
    const other = buildLadder({ ...params, timelockHeight: params.timelockHeight + 1 })[3]!;
    const signatures = [sign65(user, rung.sighash), sign65(protocol, rung.sighash)] as const;
    expect(() => finalizeRung({ ...rung, psbt: other.psbt }, ...signatures)).toThrow(/does not match the rung/);
  });
});

describe('cosignRung', () => {
  const [rung] = buildLadder(params);
  const signerOf = (sign: (hash: Buffer) => Buffer, publicKey = protocol.publicKey) => ({
    publicKey,
    sign: async (hash: Buffer) => sign(hash),
  });

  it('returns the protocol signature that completes a rung', async () => {
    for (const r of signedLadder()) {
      const sig = await cosignRung(r, protocol.signer);
      expect(sig).toHaveLength(65);
      const [userSig] = ladderSubmission(signedLadder(), user.publicKey).slice(r.index);
      expect(finalizeRung(r, userSig!, sig).getId()).toBe(r.txid);
    }
  });

  it('refuses a signer that is not the protocol key of the vault', async () => {
    await expect(cosignRung(rung!, stranger.signer)).rejects.toThrow(LadderSignatureError);
  });

  it('refuses a signature by another key than the signer claims', async () => {
    await expect(cosignRung(rung!, signerOf((h) => Buffer.from(stranger.signer.sign(h))))).rejects.toThrow(LadderSignatureError);
  });

  it('refuses a high-S signature instead of normalizing it', async () => {
    const highS = signerOf((hash) => {
      const sig = Buffer.from(protocol.signer.sign(hash));
      const s = CURVE_N - BigInt(`0x${sig.toString('hex', 32, 64)}`);
      return Buffer.concat([sig.subarray(0, 32), Buffer.from(s.toString(16).padStart(64, '0'), 'hex')]);
    });
    await expect(cosignRung(rung!, highS)).rejects.toThrow(LadderHighSError);
  });

  it('refuses a signature that is not 64 bytes', async () => {
    await expect(cosignRung(rung!, signerOf(() => Buffer.alloc(63, 1)))).rejects.toThrow(LadderSignatureError);
  });
});
