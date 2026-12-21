/**
 * The work a block's compact target (`bits`) stands for, as Bitcoin Core
 * counts it (`GetBlockProof`): `2^256 / (target + 1)`, rounded down.
 *
 * Written here on purpose rather than imported: the watchtower checks the
 * light client's arithmetic and must not share its code. It reads `bits` as a
 * number a source decoded, never raw header bytes.
 */

const TWO_256 = 1n << 256n;

/** The target a compact `bits` value encodes. Throws for a negative, zero or overflowing encoding, which no valid block has. */
export function targetFromBits(bits: number): bigint {
  if (!Number.isInteger(bits) || bits < 0 || bits > 0xffffffff) throw new TypeError("bits is not a 32-bit unsigned integer");
  const exponent = bits >>> 24;
  const mantissa = bits & 0x007fffff;
  if (mantissa === 0) throw new TypeError("bits encodes a zero target");
  if ((bits & 0x00800000) !== 0) throw new TypeError("bits encodes a negative target");
  const target = exponent <= 3 ? BigInt(mantissa) >> BigInt(8 * (3 - exponent)) : BigInt(mantissa) << BigInt(8 * (exponent - 3));
  if (target === 0n) throw new TypeError("bits encodes a zero target");
  if (target >= TWO_256) throw new TypeError("bits encodes a target above 256 bits");
  return target;
}

/** The work of one block with this `bits`. */
export function workFromBits(bits: number): bigint {
  return TWO_256 / (targetFromBits(bits) + 1n);
}
