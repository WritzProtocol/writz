import * as bitcoin from "bitcoinjs-lib";
import type { PsbtInput } from "bip174/src/lib/interfaces";
import * as ecc from "@bitcoinerlab/secp256k1";
import { esploraFetch } from "./esplora";

bitcoin.initEccLib(ecc);

export function getBitcoinNetwork(): bitcoin.networks.Network {
  return process.env.NEXT_PUBLIC_BITCOIN_NETWORK === "mainnet"
    ? bitcoin.networks.bitcoin
    : bitcoin.networks.testnet;
}

/**
 * Deposit timelock window: `writz-lend::deposit` accepts a CLTV height only
 * within MIN..=MAX_TIMELOCK_MARGIN blocks above the block that confirms the
 * deposit (`spv-types::script::timelock_in_bounds`). Mirrored in
 * bitcoin-script/src/script.ts.
 */
export const MIN_TIMELOCK_MARGIN = 1_008;
export const MAX_TIMELOCK_MARGIN = 105_000;

/** True when `timelockHeight` is in the contract's window above `confirmedHeight`, bounds inclusive. */
export function timelockInBounds(timelockHeight: number, confirmedHeight: number): boolean {
  if (!Number.isInteger(timelockHeight) || !Number.isInteger(confirmedHeight)) return false;
  return (
    timelockHeight >= confirmedHeight + MIN_TIMELOCK_MARGIN &&
    timelockHeight <= confirmedHeight + MAX_TIMELOCK_MARGIN
  );
}

/**
 * Heights a lock script can hold: an integer from MIN_TIMELOCK_HEIGHT to
 * LOCKTIME_THRESHOLD - 1. From LOCKTIME_THRESHOLD up, Bitcoin reads the value
 * as a Unix time instead of a height. Mirrored in bitcoin-script/src/script.ts.
 */
const MIN_TIMELOCK_HEIGHT = 100_000;
const LOCKTIME_THRESHOLD = 500_000_000;

/** True for a compressed secp256k1 public key encoding (`02`/`03` prefix). */
function isCompressedPubkey(key: Buffer): boolean {
  return key.length === 33 && (key[0] === 0x02 || key[0] === 0x03);
}

/**
 * Builds the Writz P2WSH redeem script.
 *
 * Canonical implementation lives in bitcoin-script/src/script.ts.
 * Both MUST produce identical output for the same inputs - any change here
 * must be mirrored there and vice versa.
 *
 *   OP_IF   <protocol_pubkey> OP_CHECKSIGVERIFY <user_pubkey> OP_CHECKSIG
 *   OP_ELSE <timelock> OP_CHECKLOCKTIMEVERIFY OP_DROP <user_pubkey> OP_CHECKSIG
 *   OP_ENDIF
 */
function buildRedeemScript(
  protocolPubkey: Buffer,
  userPubkey: Buffer,
  timelockHeight: number,
): Buffer {
  if (protocolPubkey.length !== 33) {
    throw new Error("protocolPubkey must be a 33-byte compressed public key");
  }
  if (userPubkey.length !== 33) {
    throw new Error("userPubkey must be a 33-byte compressed public key");
  }
  // The same checks `writz-lend` applies before it accepts a deposit.
  if (!isCompressedPubkey(protocolPubkey)) {
    throw new Error("protocolPubkey must start with 0x02 or 0x03");
  }
  if (!isCompressedPubkey(userPubkey)) {
    throw new Error("userPubkey must start with 0x02 or 0x03");
  }
  if (userPubkey.equals(protocolPubkey)) {
    throw new Error("userPubkey must differ from protocolPubkey");
  }
  if (!Number.isInteger(timelockHeight) || timelockHeight < MIN_TIMELOCK_HEIGHT || timelockHeight >= LOCKTIME_THRESHOLD) {
    throw new Error(
      `timelockHeight must be a block height ≥ ${MIN_TIMELOCK_HEIGHT} and < ${LOCKTIME_THRESHOLD} (got ${timelockHeight})`,
    );
  }
  return bitcoin.script.compile([
    bitcoin.opcodes.OP_IF,
    protocolPubkey,
    bitcoin.opcodes.OP_CHECKSIGVERIFY,
    userPubkey,
    bitcoin.opcodes.OP_CHECKSIG,
    bitcoin.opcodes.OP_ELSE,
    bitcoin.script.number.encode(timelockHeight),
    bitcoin.opcodes.OP_CHECKLOCKTIMEVERIFY,
    bitcoin.opcodes.OP_DROP,
    userPubkey,
    bitcoin.opcodes.OP_CHECKSIG,
    bitcoin.opcodes.OP_ENDIF,
  ]);
}

export interface P2WSHAddress {
  address: string;
  scriptPubKey: Buffer;
  redeemScript: Buffer;
}

/**
 * Derives the unique P2WSH deposit address for this user + protocol + timelock.
 * Deterministic: same inputs always produce the same address.
 */
export function deriveP2WSH(
  protocolPubkeyHex: string,
  userPubkeyHex: string,
  timelockHeight: number,
): P2WSHAddress {
  const network = getBitcoinNetwork();
  const protocolPubkey = Buffer.from(protocolPubkeyHex, "hex");
  const userPubkey = Buffer.from(userPubkeyHex, "hex");

  const redeemScript = buildRedeemScript(protocolPubkey, userPubkey, timelockHeight);
  const payment = bitcoin.payments.p2wsh({
    redeem: { output: redeemScript, network },
    network,
  });

  if (!payment.address || !payment.output) {
    throw new Error("Failed to derive P2WSH address");
  }

  return {
    address: payment.address,
    scriptPubKey: payment.output,
    redeemScript,
  };
}

/**
 * `deriveP2WSH` for a new deposit, refusing a timelock outside the contract's
 * window measured from `tipHeight + 1`, the earliest confirming block.
 * The deposit must still confirm by `timelockHeight - 1,008`, and a borrow also
 * needs the timelock more than 4,320 blocks above the tip at that time (not checked here).
 */
export function deriveDepositP2WSH(
  protocolPubkeyHex: string,
  userPubkeyHex: string,
  timelockHeight: number,
  tipHeight: number,
): P2WSHAddress {
  if (!timelockInBounds(timelockHeight, tipHeight + 1)) {
    throw new Error(
      `timelockHeight ${timelockHeight} is outside the deposit window for tip ${tipHeight}`,
    );
  }
  return deriveP2WSH(protocolPubkeyHex, userPubkeyHex, timelockHeight);
}

/**
 * Finalizes a Path A PSBT after both the user (via Xverse) and the protocol
 * (the relayer, published on `writz-lend`) have signed. Returns the
 * hex-encoded broadcast-ready tx.
 */
export function finalizePathA(
  protocolSignedPsbtBase64: string,
  userSignedPsbtBase64: string,
  protocolPubkeyHex: string,
  userPubkeyHex: string,
): string {
  const network = getBitcoinNetwork();
  const userPsbt = bitcoin.Psbt.fromBase64(userSignedPsbtBase64, { network });

  // Merge partial signatures from both PSBTs into one.
  const merged = bitcoin.Psbt.fromBase64(protocolSignedPsbtBase64, { network });
  const userSigs = userPsbt.data.inputs[0]?.partialSig ?? [];
  for (const sig of userSigs) {
    merged.data.inputs[0]!.partialSig ??= [];
    merged.data.inputs[0]!.partialSig.push(sig);
  }

  const protocolPubkey = Buffer.from(protocolPubkeyHex, "hex");
  const userPubkey = Buffer.from(userPubkeyHex, "hex");

  merged.finalizeInput(0, (_idx: number, input: PsbtInput) => {
    const protocolEntry = input.partialSig?.find((ps) =>
      ps.pubkey.equals(protocolPubkey),
    );
    const userEntry = input.partialSig?.find((ps) =>
      ps.pubkey.equals(userPubkey),
    );
    if (!protocolEntry) throw new Error("Protocol signature not found");
    if (!userEntry) throw new Error("User signature not found");
    if (!input.witnessScript) throw new Error("witnessScript not set");

    return {
      finalScriptSig: undefined,
      finalScriptWitness: serializeWitness([
        userEntry.signature,
        protocolEntry.signature,
        Buffer.from([0x01]),
        input.witnessScript,
      ]),
    };
  });

  return merged.extractTransaction().toHex();
}

function serializeWitness(items: Buffer[]): Buffer {
  const parts: Buffer[] = [encodeVarInt(items.length)];
  for (const item of items) {
    parts.push(encodeVarInt(item.length), item);
  }
  return Buffer.concat(parts);
}

function encodeVarInt(n: number): Buffer {
  if (n < 0) throw new RangeError(`witness item length must be non-negative, got ${n}`);
  if (n < 0xfd) return Buffer.from([n]);
  if (n > 0xffff) throw new RangeError(`witness item too large: ${n} bytes (max 65535)`);
  const b = Buffer.allocUnsafe(3);
  b[0] = 0xfd;
  b.writeUInt16LE(n, 1);
  return b;
}

/**
 * Estimates the miner fee for a Path A cooperative release transaction.
 *
 * Queries the Esplora fee-estimates endpoint for the sat/vbyte rate at the
 * requested confirmation target and multiplies by the fixed P2WSH Path A
 * transaction size (~150 vbytes). Falls back to `fallbackSatPerVbyte` if the
 * API is unreachable.
 */
export async function estimateReleaseFee(
  apiUrl: string,
  confirmationTarget = 3,
  fallbackSatPerVbyte = 2,
): Promise<number> {
  // P2WSH cooperative release: 1 input + 1 P2WPKH output ≈ 150 vbytes
  const TX_VBYTES = 150;
  // Signet has no real fee market - Esplora's /fee-estimates often returns
  // hundreds of sat/vB, which would exceed small collateral and produce a
  // negative output. Cap the rate so the fee stays sane on signet/testnet.
  const MAX_SAT_PER_VBYTE = 2;
  try {
    const res = await esploraFetch(`${apiUrl}/fee-estimates`);
    if (res.ok) {
      const estimates = (await res.json()) as Record<string, unknown>;
      const reported = estimates[String(confirmationTarget)] ?? estimates["6"];
      // Anything but a finite number takes the fallback rate, so the fee never comes out NaN.
      const rate = typeof reported === "number" && Number.isFinite(reported) ? reported : fallbackSatPerVbyte;
      const capped = Math.min(rate, MAX_SAT_PER_VBYTE);
      return Math.max(Math.ceil(capped * TX_VBYTES), 300); // floor 300 sats (> P2WPKH dust)
    }
  } catch {
    // network error - use fallback
  }
  return fallbackSatPerVbyte * TX_VBYTES;
}

/** True when `address` is a valid address on the configured Bitcoin network. */
export function isAddressForNetwork(address: string): boolean {
  try {
    bitcoin.address.toOutputScript(address, getBitcoinNetwork());
    return true;
  } catch {
    return false;
  }
}
