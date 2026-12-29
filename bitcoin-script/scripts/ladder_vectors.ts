/**
 * Generates test-vectors/ladder/v1.json, the ladder vectors the TypeScript and
 * Rust suites both read.
 *
 *   bun run vectors           write the file
 *   bun run vectors --check   fail if the committed file differs
 *
 * The output is the same on every machine: signatures use RFC 6979 nonces with
 * no extra entropy, and every other value comes from a label. No private key is
 * written: a test key is sha256(seed_label).
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { deriveDepositAddress } from '../src/address.js';
import { keyPairFromPrivkey } from '../src/keys.js';
import {
  buildLadder,
  finalizeRung,
  ladderAmounts,
  ANCHOR_SATS,
  LADDER_BASE_FEE_SATS,
  LADDER_DUST_SATS,
  LADDER_LOCKTIME,
  LADDER_RUNGS_BP,
  LADDER_SEQUENCE,
  LADDER_TX_VERSION,
  P2A_SCRIPT,
} from '../src/ladder.js';
import type { LadderRung } from '../src/ladder.js';

export const VECTORS_PATH = join(import.meta.dir, '../../test-vectors/ladder/v1.json');

// ── File format ──────────────────────────────────────────────────────────────

/** `rust_error` is a `WritzLendError` name. `ts_error` is null when only the contract can tell. */
export interface VectorError {
  rust_error: string;
  ts_error: string | null;
}

export interface AmountsVector {
  kind: 'ladder_amounts';
  input: { collateral_sats: string; keeper_spk: string; payout_spk: string };
  expected: { rungs: { gross: string; keeper: string; remainder: string }[] } | { error: VectorError };
}

export interface LadderTxVector {
  kind: 'ladder_tx';
  input: {
    outpoint: { txid_display: string; txid_internal: string; vout: number };
    collateral_sats: string;
    user_pubkey: string;
    protocol_pubkey: string;
    timelock_height: number;
    keeper_spk: string;
    payout_spk: string;
    rung: number;
  };
  expected: {
    witness_script: string;
    unsigned_tx: string;
    txid_display: string;
    txid_internal: string;
    sighash: string;
    /** The unsigned PSBT, as `buildLadder` returns it. */
    psbt: string;
  };
}

export interface SignatureVector {
  kind: 'signature';
  input: { sighash: string; seed_label: string };
  /** `sig_der` has no sighash byte. */
  expected: { sig_der: string; sig_65: string; recovery_id: number; pubkey: string };
}

export interface WitnessVector {
  kind: 'witness';
  input: { ladder_tx: string; user_seed_label: string; protocol_seed_label: string };
  expected: { witness_items: string[]; signed_tx: string; vsize: number };
}

/** The one field changed from the base vector, with its new value. */
export type Change = Partial<{
  sighash_type: number;
  locktime: number;
  sequence: string;
  version: number;
  /** Value of the vault output the signature commits to. */
  collateral_sats: string;
  /** Values of the keeper and remainder outputs. */
  output_sats: [string, string];
  txid_internal: string;
  vout: number;
  output_order: ('keeper' | 'remainder' | 'anchor')[];
  payout_spk: string;
  keeper_spk: string;
  seed_label: string;
  s: string;
  recovery_id: number;
  signature_count: number;
  vault_outputs: number;
}>;

/**
 * `target` says what the vector exercises:
 * - `rung_signature`: `sig_65` is submitted for the base `ladder_tx`. It signs
 *   `signed_sighash`, the digest of that rung with `change` applied.
 * - `ladder_submission`: `sigs_65` is submitted for the position of the base.
 * - `ladder_amounts`, `output_script`: the inputs of the base with `change` applied.
 * - `funding_tx`: `raw_tx` is the deposit transaction, `vault_spk` its script.
 */
export interface NegativeVector {
  kind: 'negative';
  input: { base: string; mutation: string; change: Change } & (
    | { target: 'rung_signature'; signed_sighash: string; sig_65: string }
    | { target: 'ladder_submission'; sigs_65: string[] }
    | { target: 'ladder_amounts' }
    | { target: 'output_script' }
    | { target: 'funding_tx'; raw_tx: string; vault_spk: string }
  );
  expected: VectorError;
}

export type Vector = { id: string; description: string } & (
  | AmountsVector
  | LadderTxVector
  | SignatureVector
  | WitnessVector
  | NegativeVector
);

export interface VectorFile {
  schema: string;
  generator: { package: string; script: string };
  params: {
    rungs_bp: number[];
    ladder_base_fee_sats: string;
    anchor_sats: string;
    anchor_spk: string;
    version: number;
    sequence: string;
    locktime: number;
    dust: { p2wpkh: string; p2wsh: string; p2tr: string };
  };
  vectors: Vector[];
}

// ── Keys, scripts and signatures ─────────────────────────────────────────────

const network = bitcoin.networks.regtest;
const { SIGHASH_ALL, SIGHASH_NONE, SIGHASH_SINGLE, SIGHASH_ANYONECANPAY } = bitcoin.Transaction;
const CURVE_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const USER = 'writz ladder test user';
const PROTOCOL = 'writz ladder test protocol';
const STRANGER = 'writz ladder test stranger';

const hex = (buffer: Uint8Array): string => Buffer.from(buffer).toString('hex');
const sha256 = (text: string): Buffer => bitcoin.crypto.sha256(Buffer.from(text));
const reversed = (buffer: Buffer): Buffer => Buffer.from(buffer).reverse();
const seedKey = (label: string) => keyPairFromPrivkey(sha256(label), network);

const SCRIPT_TYPES = ['p2wpkh', 'p2wsh', 'p2tr'] as const;
type ScriptType = (typeof SCRIPT_TYPES)[number];

function outputScript(type: ScriptType, label: string): Buffer {
  const { publicKey } = seedKey(label);
  const program = {
    p2wpkh: () => bitcoin.crypto.hash160(publicKey),
    p2wsh: () => bitcoin.crypto.sha256(bitcoin.script.compile([publicKey, bitcoin.opcodes.OP_CHECKSIG])),
    p2tr: () => publicKey.subarray(1),
  }[type]();
  return bitcoin.script.compile([type === 'p2tr' ? bitcoin.opcodes.OP_1 : bitcoin.opcodes.OP_0, program]);
}

const keeperScript = (type: ScriptType): Buffer => outputScript(type, 'writz ladder test keeper');
const payoutScript = (type: ScriptType): Buffer => outputScript(type, 'writz ladder test payout');

function sign(label: string, digest: Buffer): { sig65: Buffer; recoveryId: number } {
  const { signature, recoveryId } = ecc.signRecoverable(digest, sha256(label));
  return { sig65: Buffer.concat([signature, Buffer.from([recoveryId])]), recoveryId };
}

/** Strict DER of `r || s`, without the sighash byte. */
const der = (sig65: Buffer): Buffer =>
  bitcoin.script.signature.encode(sig65.subarray(0, 64), SIGHASH_ALL).subarray(0, -1);

// ── Positions ────────────────────────────────────────────────────────────────

interface Position {
  name: string;
  collateral: bigint;
  keeper: ScriptType;
  payout: ScriptType;
  timelockHeight: number;
  vout: number;
}

/** Every rung of this position has a vector. Negative vectors start from its rung 3. */
const MAIN: Position = {
  name: 'main',
  collateral: 100_000n,
  keeper: 'p2wsh',
  payout: 'p2wpkh',
  timelockHeight: 900_000,
  vout: 1,
};

/** The longest outputs at the smallest collateral they support. */
const SMALLEST: Position = { ...MAIN, name: 'smallest', collateral: 6_581n, payout: 'p2tr', vout: 0 };

/** 8,388,608 is 0x800000: its script number needs a zero pad byte. */
const PADDED: Position = { ...MAIN, name: 'padded-timelock', payout: 'p2tr', timelockHeight: 8_388_608, vout: 261 };

/** Amounts above 2^32 sats, which a 32-bit field would truncate. */
const LARGE: Position = { ...MAIN, name: 'large', collateral: 4_500_000_000n, vout: 0 };

const SCRIPT_PAIRS: Position[] = SCRIPT_TYPES.flatMap((keeper) =>
  SCRIPT_TYPES.map((payout) => ({
    ...MAIN,
    name: `${keeper}-to-${payout}`,
    collateral: 2_000_000n,
    keeper,
    payout,
  })),
);

function positionParams(position: Position) {
  return {
    txid: hex(sha256(`writz ladder test outpoint ${position.name}`)),
    vout: position.vout,
    valueSats: position.collateral,
    userPubkey: seedKey(USER).publicKey,
    protocolPubkey: seedKey(PROTOCOL).publicKey,
    timelockHeight: position.timelockHeight,
    keeperScript: keeperScript(position.keeper),
    payoutScript: payoutScript(position.payout),
    network,
  };
}

const txId = (position: Position, rung: number): string => `tx-${position.name}-rung-${rung}`;

function witnessScriptOf(rung: LadderRung): Buffer {
  const script = rung.psbt.data.inputs[0]?.witnessScript;
  if (!script) throw new Error('the rung has no witness script');
  return script;
}

// ── Vectors ──────────────────────────────────────────────────────────────────

const TOO_SMALL: VectorError = { rust_error: 'LadderAmountTooSmall', ts_error: 'LadderAmountTooSmallError' };

function amountsVectors(): Vector[] {
  const cases: [bigint, ScriptType, ScriptType, string][] = [
    [6_581n, 'p2wsh', 'p2tr', 'Smallest collateral with a P2WSH or P2TR payout.'],
    [100_000n, 'p2wsh', 'p2wpkh', 'Every division is exact.'],
    [2_000_000n, 'p2tr', 'p2wsh', 'Large collateral.'],
    [4_500_000_000n, 'p2wsh', 'p2wpkh', 'Collateral above 2^32 sats.'],
    [5_861n, 'p2wpkh', 'p2wpkh', 'Smallest collateral with a P2WPKH payout.'],
    [5_860n, 'p2wpkh', 'p2wpkh', 'One sat short: the 9,500 bp remainder is 293 sats, under 294.'],
    [6_580n, 'p2tr', 'p2wsh', 'One sat short: the 9,500 bp remainder is 329 sats, under 330.'],
    [5_000n, 'p2wpkh', 'p2wpkh', 'The 9,500 bp remainder is 250 sats, under 294.'],
    [1_000n, 'p2wpkh', 'p2wpkh', 'The 2,000 bp share does not cover the fee and the anchor, so the keeper amount is negative.'],
  ];
  return cases.map(([collateral, keeper, payout, description]) => {
    const scripts = [keeperScript(keeper), payoutScript(payout)] as const;
    // Stated here, not derived from what the builder throws.
    const refused = collateral < (payout === 'p2wpkh' ? 5_861n : 6_581n);
    return {
      id: `amounts-${collateral}-${keeper}-to-${payout}`,
      description,
      kind: 'ladder_amounts',
      input: { collateral_sats: `${collateral}`, keeper_spk: hex(scripts[0]), payout_spk: hex(scripts[1]) },
      expected: refused
        ? { error: TOO_SMALL }
        : {
            rungs: ladderAmounts(collateral, ...scripts).map(({ grossSats, keeperSats, remainderSats }) => ({
              gross: `${grossSats}`,
              keeper: `${keeperSats}`,
              remainder: `${remainderSats}`,
            })),
          },
    };
  });
}

/** The `ladder_tx` and `witness` vectors of one rung. */
function rungVectors(position: Position, index: number, description: string): Vector[] {
  const params = positionParams(position);
  const rung = buildLadder(params)[index]!;
  const signed = finalizeRung(rung, sign(USER, rung.sighash).sig65, sign(PROTOCOL, rung.sighash).sig65);
  const id = txId(position, index);
  return [
    {
      id,
      description,
      kind: 'ladder_tx',
      input: {
        outpoint: {
          txid_display: params.txid,
          txid_internal: hex(reversed(Buffer.from(params.txid, 'hex'))),
          vout: params.vout,
        },
        collateral_sats: `${params.valueSats}`,
        user_pubkey: hex(params.userPubkey),
        protocol_pubkey: hex(params.protocolPubkey),
        timelock_height: params.timelockHeight,
        keeper_spk: hex(params.keeperScript),
        payout_spk: hex(params.payoutScript),
        rung: index,
      },
      expected: {
        witness_script: hex(witnessScriptOf(rung)),
        unsigned_tx: rung.unsignedTx.toHex(),
        txid_display: rung.txid,
        txid_internal: hex(reversed(Buffer.from(rung.txid, 'hex'))),
        sighash: hex(rung.sighash),
        psbt: rung.psbt.toHex(),
      },
    },
    {
      id: id.replace(/^tx-/, 'witness-'),
      description: `${id} signed by both keys.`,
      kind: 'witness',
      input: { ladder_tx: id, user_seed_label: USER, protocol_seed_label: PROTOCOL },
      expected: {
        witness_items: signed.ins[0]!.witness.map(hex),
        signed_tx: signed.toHex(),
        vsize: signed.virtualSize(),
      },
    },
  ];
}

function signatureVector(id: string, label: string, digest: Buffer, description: string): Vector {
  const { sig65, recoveryId } = sign(label, digest);
  return {
    id,
    description,
    kind: 'signature',
    input: { sighash: hex(digest), seed_label: label },
    expected: {
      sig_der: hex(der(sig65)),
      sig_65: hex(sig65),
      recovery_id: recoveryId,
      pubkey: hex(seedKey(label).publicKey),
    },
  };
}

/** Lengths of the r and s integers in a DER signature: 33 has the zero pad, 31 or less is short. */
export function derIntegerLengths(signature: Buffer): [number, number] {
  const rLength = signature[3]!;
  return [rLength, signature[5 + rLength]!];
}

function signatureVectors(): Vector[] {
  const vectors: Vector[] = [];
  const roles = [['user', USER], ['protocol', PROTOCOL]] as const;
  for (const rung of buildLadder(positionParams(MAIN))) {
    for (const [role, label] of roles) {
      const of = `Signature by the ${role} key over ${txId(MAIN, rung.index)}.`;
      vectors.push(signatureVector(`signature-main-rung-${rung.index}-${role}`, label, rung.sighash, of));
    }
  }
  // About one r in 512, and one low s in 256, needs fewer than 32 bytes.
  for (const [role, label] of roles) {
    for (const [part, name] of ['r', 's'].entries()) {
      for (let n = 0; ; n++) {
        const digest = sha256(`writz ladder test digest ${n}`);
        if (derIntegerLengths(der(sign(label, digest).sig65))[part]! > 31) continue;
        const description = `The ${name} value starts with a zero byte, which DER drops.`;
        vectors.push(signatureVector(`signature-short-${name}-${role}`, label, digest, description));
        break;
      }
    }
  }
  return vectors;
}

function negativeVectors(): Vector[] {
  const params = positionParams(MAIN);
  const ladder = buildLadder(params);
  const rung = ladder[3]!;
  const base = txId(MAIN, rung.index);
  const good = sign(USER, rung.sighash).sig65;
  const vectors: Vector[] = [];

  const add = (id: string, description: string, input: NegativeVector['input'], expected: VectorError) =>
    vectors.push({ id: `negative-${id}`, description, kind: 'negative', input, expected });

  // Signatures over the base rung with one field changed.
  const signedOver = (
    id: string,
    mutation: string,
    change: Change,
    mutate: (tx: bitcoin.Transaction) => void,
    { type = SIGHASH_ALL, collateral = params.valueSats, label = USER } = {},
  ) => {
    const tx = rung.unsignedTx.clone();
    mutate(tx);
    const digest = tx.hashForWitnessV0(0, witnessScriptOf(rung), Number(collateral), type);
    add(
      id,
      'The signature is valid for the changed rung, not for the one the contract rebuilds.',
      { base, mutation, change, target: 'rung_signature', signed_sighash: hex(digest), sig_65: hex(sign(label, digest).sig65) },
      {
        rust_error: 'LadderSignatureInvalid',
        ts_error: type === SIGHASH_ALL ? 'LadderSignatureError' : 'LadderSighashError',
      },
    );
  };
  const unchanged = () => {};

  for (const [mutation, type] of [
    ['sighash_none', SIGHASH_NONE],
    ['sighash_single', SIGHASH_SINGLE],
    ['sighash_all_acp', SIGHASH_ALL | SIGHASH_ANYONECANPAY],
  ] as const) {
    signedOver(mutation.replaceAll('_', '-'), mutation, { sighash_type: type }, unchanged, { type });
  }
  signedOver('locktime', 'locktime', { locktime: 1 }, (tx) => (tx.locktime = 1));
  signedOver('sequence', 'sequence', { sequence: `${0xffff_fffe}` }, (tx) => (tx.ins[0]!.sequence = 0xffff_fffe));
  signedOver('version', 'version', { version: 2 }, (tx) => (tx.version = 2));

  const moreCollateral = params.valueSats + 1n;
  signedOver('amount-collateral', 'amount', { collateral_sats: `${moreCollateral}` }, unchanged, {
    collateral: moreCollateral,
  });
  const outputSats: [string, string] = [`${rung.keeperSats - 1n}`, `${rung.remainderSats + 1n}`];
  signedOver('amount-outputs', 'amount', { output_sats: outputSats }, (tx) => {
    tx.outs[0]!.value = Number(outputSats[0]);
    tx.outs[1]!.value = Number(outputSats[1]);
  });

  const otherTxid = sha256('writz ladder test outpoint other');
  signedOver('outpoint-txid', 'outpoint', { txid_internal: hex(otherTxid) }, (tx) => (tx.ins[0]!.hash = otherTxid));
  signedOver('outpoint-vout', 'outpoint', { vout: params.vout + 1 }, (tx) => (tx.ins[0]!.index = params.vout + 1));
  signedOver('output-order', 'output_order', { output_order: ['remainder', 'keeper', 'anchor'] }, (tx) => {
    tx.outs = [tx.outs[1]!, tx.outs[0]!, tx.outs[2]!];
  });
  const otherPayout = payoutScript('p2tr');
  signedOver('payout', 'payout', { payout_spk: hex(otherPayout) }, (tx) => (tx.outs[1]!.script = otherPayout));
  const otherKeeper = keeperScript('p2tr');
  signedOver('keeper-script', 'keeper_script', { keeper_spk: hex(otherKeeper) }, (tx) => (tx.outs[0]!.script = otherKeeper));
  signedOver('wrong-key', 'wrong_key', { seed_label: STRANGER }, unchanged, { label: STRANGER });

  // The borrower's valid signature, altered.
  const altered = (id: string, mutation: string, change: Change, sig65: Buffer, description: string, error: VectorError) =>
    add(
      id,
      description,
      { base, mutation, change, target: 'rung_signature', signed_sighash: hex(rung.sighash), sig_65: hex(sig65) },
      error,
    );
  const highS = (CURVE_N - BigInt(`0x${hex(good.subarray(32, 64))}`)).toString(16).padStart(64, '0');
  altered(
    'high-s',
    'high_s',
    { s: highS },
    Buffer.concat([good.subarray(0, 32), Buffer.from(highS, 'hex'), Buffer.from([good[64]! ^ 1])]),
    's replaced by n - s and the recovery id flipped: it recovers to the key but is not relayed.',
    { rust_error: 'LadderSignatureHighS', ts_error: 'LadderHighSError' },
  );
  for (const [id, recoveryId, description] of [
    ['bad-recovery-id', good[64]! ^ 1, 'The other recovery id recovers another key.'],
    ['recovery-id-out-of-range', 4, 'Recovery ids go from 0 to 3.'],
  ] as const) {
    altered(
      id,
      'bad_recovery_id',
      { recovery_id: recoveryId },
      Buffer.concat([good.subarray(0, 64), Buffer.from([recoveryId])]),
      description,
      { rust_error: 'LadderSignatureInvalid', ts_error: 'LadderSignatureError' },
    );
  }

  // Submissions with the wrong number of signatures.
  const sigs = ladder.map(({ sighash }) => hex(sign(USER, sighash).sig65));
  for (const [id, mutation, list, rustError] of [
    ['missing-rung', 'missing_rung', sigs.slice(0, 9), 'LadderLength'],
    ['no-rungs', 'missing_rung', [], 'LadderMissing'],
    ['extra-rung', 'extra_rung', [...sigs, sigs[9]!], 'LadderLength'],
  ] as const) {
    add(
      id,
      `${list.length} signatures instead of 10.`,
      { base, mutation, change: { signature_count: list.length }, target: 'ladder_submission', sigs_65: [...list] },
      { rust_error: rustError, ts_error: 'LadderLengthError' },
    );
  }

  // Amounts and scripts refused before anything is signed.
  add(
    'dust',
    'One sat under the smallest collateral of these scripts.',
    {
      base: 'amounts-6581-p2wsh-to-p2tr',
      mutation: 'dust',
      change: { collateral_sats: '6580' },
      target: 'ladder_amounts',
    },
    TOO_SMALL,
  );
  const { scriptPubKey: vault } = deriveDepositAddress(params, network);
  const p2pkh = bitcoin.payments.p2pkh({ pubkey: seedKey(USER).publicKey }).output!;
  for (const [id, script, description] of [
    ['payout-p2pkh', p2pkh, 'A P2PKH payout script.'],
    ['payout-vault', vault, 'The payout script is the vault script.'],
    ['payout-keeper', params.keeperScript, 'The payout script is the keeper script.'],
  ] as const) {
    add(
      id,
      description,
      { base, mutation: 'payout', change: { payout_spk: hex(script) }, target: 'output_script' },
      { rust_error: 'InvalidPayoutScript', ts_error: 'InvalidLadderScriptError' },
    );
  }
  add(
    'keeper-p2pkh',
    'A P2PKH keeper script.',
    { base, mutation: 'keeper_script', change: { keeper_spk: hex(p2pkh) }, target: 'output_script' },
    { rust_error: 'InvalidKeeperScript', ts_error: 'InvalidLadderScriptError' },
  );

  // Only the contract sees the deposit transaction.
  const funding = new bitcoin.Transaction();
  funding.version = 2;
  funding.addInput(sha256('writz ladder test funding input'), 0);
  funding.addOutput(vault, Number(params.valueSats));
  funding.addOutput(vault, Number(params.valueSats));
  add(
    'two-vault-outputs',
    'A deposit transaction with two outputs to the vault script.',
    {
      base,
      mutation: 'two_vault_outputs',
      change: { vault_outputs: 2 },
      target: 'funding_tx',
      raw_tx: funding.toHex(),
      vault_spk: hex(vault),
    },
    { rust_error: 'VaultOutputAmbiguous', ts_error: null },
  );
  return vectors;
}

export function buildVectorFile(): VectorFile {
  return {
    schema: 'writz-ladder-vectors/1',
    generator: { package: '@writz/bitcoin-script', script: 'bitcoin-script/scripts/ladder_vectors.ts' },
    params: {
      rungs_bp: [...LADDER_RUNGS_BP],
      ladder_base_fee_sats: `${LADDER_BASE_FEE_SATS}`,
      anchor_sats: `${ANCHOR_SATS}`,
      anchor_spk: hex(P2A_SCRIPT),
      version: LADDER_TX_VERSION,
      sequence: `${LADDER_SEQUENCE}`,
      locktime: LADDER_LOCKTIME,
      dust: {
        p2wpkh: `${LADDER_DUST_SATS.p2wpkh}`,
        p2wsh: `${LADDER_DUST_SATS.p2wsh}`,
        p2tr: `${LADDER_DUST_SATS.p2tr}`,
      },
    },
    vectors: [
      ...amountsVectors(),
      ...LADDER_RUNGS_BP.flatMap((bp, i) => rungVectors(MAIN, i, `The ${bp} bp rung of one position.`)),
      ...SCRIPT_PAIRS.flatMap((p) => rungVectors(p, 3, `${p.keeper} keeper script, ${p.payout} payout script.`)),
      ...rungVectors(SMALLEST, 0, 'Smallest keeper output of the smallest collateral.'),
      ...rungVectors(SMALLEST, 8, 'Smallest remainder of the smallest collateral, at the dust limit.'),
      ...rungVectors(PADDED, 0, 'The timelock script number needs a zero pad byte, and the output index two bytes.'),
      ...rungVectors(LARGE, 0, 'Collateral above 2^32 sats, both outputs below.'),
      ...rungVectors(LARGE, 9, 'Collateral and keeper output above 2^32 sats.'),
      ...signatureVectors(),
      ...negativeVectors(),
    ],
  };
}

if (import.meta.main) {
  const generated = `${JSON.stringify(buildVectorFile(), null, 2)}\n`;
  if (process.argv.includes('--check')) {
    if (readFileSync(VECTORS_PATH, 'utf8') !== generated) {
      console.error('test-vectors/ladder/v1.json differs from the builder. Run `bun run vectors` and review the diff.');
      process.exit(1);
    }
    console.log('test-vectors/ladder/v1.json matches the builder');
  } else {
    mkdirSync(dirname(VECTORS_PATH), { recursive: true });
    writeFileSync(VECTORS_PATH, generated);
    console.log('wrote test-vectors/ladder/v1.json');
  }
  console.log(`sha256 ${hex(bitcoin.crypto.sha256(Buffer.from(generated)))}`);
}
