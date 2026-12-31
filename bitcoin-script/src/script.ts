/**
 * Bitcoin P2WSH redeem script construction.
 *
 * Implements the Writz Protocol locking script:
 *
 *   OP_IF
 *     <protocol_pubkey> OP_CHECKSIGVERIFY   ← path A: protocol co-signs release
 *     <user_pubkey>     OP_CHECKSIG
 *   OP_ELSE
 *     <timelock_height> OP_CHECKLOCKTIMEVERIFY OP_DROP
 *     <user_pubkey>     OP_CHECKSIG           ← path B: emergency recovery
 *   OP_ENDIF
 *
 * Path A is used for normal loan repayment - both the protocol and the user
 * sign the release transaction cooperatively.
 *
 * Path B is used if Writz becomes unavailable - after the timelock block height
 * is reached, the user can recover their BTC with their key alone, with no
 * Writz involvement.
 */

import * as bitcoin from 'bitcoinjs-lib';

/** Minimum block height timelock accepted by Writz (prevents obviously wrong values). */
export const MIN_TIMELOCK_HEIGHT = 100_000;

/**
 * From this value up, OP_CHECKLOCKTIMEVERIFY reads a timelock as a Unix time
 * instead of a block height (`LOCKTIME_THRESHOLD` in Bitcoin Core).
 */
export const LOCKTIME_THRESHOLD = 500_000_000;

/**
 * A deposit's timelock must be at least this many blocks (≈ 7 days) above the
 * block that confirms it (`MIN_TIMELOCK_MARGIN_BLOCKS` in the contract).
 */
export const MIN_TIMELOCK_MARGIN = 1_008;

/**
 * ...and at most this many blocks (≈ 2 years) above it
 * (`MAX_TIMELOCK_MARGIN_BLOCKS` in the contract).
 */
export const MAX_TIMELOCK_OFFSET = 105_000;

/**
 * True when `timelockHeight` lies within the window `writz-lend::deposit`
 * accepts above the block that confirmed the deposit, bounds inclusive
 * (`timelock_in_bounds` in `spv-types`).
 */
export function timelockInBounds(timelockHeight: number, confirmedHeight: number): boolean {
  if (!Number.isInteger(timelockHeight) || !Number.isInteger(confirmedHeight)) return false;
  return (
    timelockHeight >= confirmedHeight + MIN_TIMELOCK_MARGIN &&
    timelockHeight <= confirmedHeight + MAX_TIMELOCK_OFFSET
  );
}

/** True for a compressed secp256k1 public key encoding (`02`/`03` prefix). */
function isCompressedPubkey(key: Buffer): boolean {
  return key.length === 33 && (key[0] === 0x02 || key[0] === 0x03);
}

/**
 * Builds the Writz Protocol P2WSH redeem script.
 *
 * @param protocolPubkey - Writz co-signing public key (33 bytes, compressed).
 * @param userPubkey     - User's Bitcoin public key (33 bytes, compressed).
 * @param timelockHeight - Absolute block height for the emergency CLTV escape hatch.
 * @throws if `timelockHeight` is not an integer from `MIN_TIMELOCK_HEIGHT` to `LOCKTIME_THRESHOLD - 1`.
 */
export function buildRedeemScript(
  protocolPubkey: Buffer,
  userPubkey: Buffer,
  timelockHeight: number,
): Buffer {
  if (protocolPubkey.length !== 33) throw new Error('protocolPubkey must be 33-byte compressed');
  if (userPubkey.length !== 33)     throw new Error('userPubkey must be 33-byte compressed');
  // The same checks `writz-lend` applies before it accepts a deposit.
  if (!isCompressedPubkey(protocolPubkey)) throw new Error('protocolPubkey must start with 0x02 or 0x03');
  if (!isCompressedPubkey(userPubkey))     throw new Error('userPubkey must start with 0x02 or 0x03');
  if (userPubkey.equals(protocolPubkey))   throw new Error('userPubkey must differ from protocolPubkey');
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

/**
 * Builds the redeem script for a new deposit, refusing a timelock outside the
 * contract's window measured from `tipHeight + 1`, the earliest confirming block.
 * The deposit must still confirm by `timelockHeight - 1,008`, and a borrow also
 * needs the timelock more than 4,320 blocks above the tip at that time (not checked here).
 *
 * @param tipHeight - Current Bitcoin tip height.
 */
export function buildDepositRedeemScript(
  protocolPubkey: Buffer,
  userPubkey: Buffer,
  timelockHeight: number,
  tipHeight: number,
): Buffer {
  if (!timelockInBounds(timelockHeight, tipHeight + 1)) {
    throw new Error(
      `timelockHeight ${timelockHeight} is outside the deposit window for tip ${tipHeight}`,
    );
  }
  return buildRedeemScript(protocolPubkey, userPubkey, timelockHeight);
}

/**
 * Decompiles and returns the elements of a Writz redeem script for inspection.
 * Useful for debugging and off-chain verification.
 */
export function decompileRedeemScript(redeemScript: Buffer): (number | Buffer)[] {
  const items = bitcoin.script.decompile(redeemScript);
  if (!items) throw new Error('failed to decompile script');
  return items;
}

/**
 * Computes the timelock for a new deposit.
 *
 * @param depositBlockHeight - The block height at which the deposit was confirmed.
 * @param loanDurationBlocks - Loan duration in Bitcoin blocks (10 min/block).
 * @param safetyBufferBlocks - Extra blocks after loan expiry before user can self-recover.
 *                             Defaults to 1,008 blocks (≈7 days).
 * @throws if the result is outside the window the contract accepts.
 */
export function computeTimelock(
  depositBlockHeight: number,
  loanDurationBlocks: number,
  safetyBufferBlocks = MIN_TIMELOCK_MARGIN,
): number {
  const timelock = depositBlockHeight + loanDurationBlocks + safetyBufferBlocks;
  if (!timelockInBounds(timelock, depositBlockHeight)) {
    throw new Error(
      `timelock ${timelock} is outside the deposit window ` +
        `(${MIN_TIMELOCK_MARGIN}..=${MAX_TIMELOCK_OFFSET} blocks above ${depositBlockHeight})`,
    );
  }
  return timelock;
}
