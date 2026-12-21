import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { StellarReader } from "./rpc.ts";

/**
 * Typed reads of the bitcoin-spv read entry points, through plain simulation.
 *
 * bitcoin-spv stores every block hash as the raw SHA256d digest, which is
 * Bitcoin's internal byte order. Explorers and every Bitcoin source of the
 * watchtower show the same hash byte-reversed (display order). The conversion
 * happens here and nowhere else: every hash leaving this module is lowercase
 * hex in display order, comparable as is with what a source reports.
 */

export interface SpvCheckpoint {
  /** Display order. */
  hash: string;
  height: number;
  bits: number;
  time: number;
  /** Time of the first block of the checkpoint's 2016-block difficulty period. */
  periodStartTime: number;
  setAtLedger: number;
}

export interface SpvTip {
  /** Display order. */
  hash: string;
  height: number;
  chainwork: bigint;
}

/** The persistent storage key of bitcoin-spv's configuration (`DataKey::Config`). */
export const SPV_CONFIG_KEY: xdr.ScVal = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Config")]);

/** The persistent storage key of bitcoin-spv's best tip (`DataKey::BestTip`). */
export const BEST_TIP_KEY: xdr.ScVal = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("BestTip")]);

/** A 32-byte hash in internal byte order, as bitcoin-spv stores it, to display-order hex. */
export function displayHash(internal: unknown, what: string): string {
  if (!(internal instanceof Uint8Array) || internal.length !== 32) throw new TypeError(`${what} is not 32 bytes`);
  return Buffer.from(internal).reverse().toString("hex");
}

/** A display-order hash back to the internal byte order bitcoin-spv stores. */
export function internalHash(display: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(display)) throw new TypeError("hash must be 64 lowercase hex characters");
  return Uint8Array.from(Buffer.from(display, "hex").reverse());
}

function u32(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new TypeError(`${what} is not a u32`);
  return value;
}

function struct(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value) || value instanceof Uint8Array) throw new TypeError(`${what} is not a struct`);
  return value as Record<string, unknown>;
}

/** `get_checkpoint`, or `null` when the contract has none. */
export async function readCheckpoint(stellar: StellarReader, spvId: string): Promise<SpvCheckpoint | null> {
  const raw = await stellar.simulateRead(spvId, "get_checkpoint");
  if (raw === null || raw === undefined) return null;
  const c = struct(raw, "checkpoint");
  return {
    hash: displayHash(c.block_hash, "checkpoint block_hash"),
    height: u32(c.height, "checkpoint height"),
    bits: u32(c.bits, "checkpoint bits"),
    time: u32(c.time, "checkpoint time"),
    periodStartTime: u32(c.period_start_time, "checkpoint period_start_time"),
    setAtLedger: u32(c.set_at_ledger, "checkpoint set_at_ledger"),
  };
}

/** `get_best_tip`, or `null` before the checkpoint is set. */
export async function readBestTip(stellar: StellarReader, spvId: string): Promise<SpvTip | null> {
  const raw = await stellar.simulateRead(spvId, "get_best_tip");
  if (raw === null || raw === undefined) return null;
  const t = struct(raw, "best tip");
  if (typeof t.chainwork !== "bigint" || t.chainwork < 0n) throw new TypeError("best tip chainwork is not a U256");
  return { hash: displayHash(t.hash, "best tip hash"), height: u32(t.height, "best tip height"), chainwork: t.chainwork };
}

/**
 * `get_canonical_hash(height)`: the contract's most-work chain hash at a
 * height, or `null` above its tip and, while a chain switch is pending, at
 * heights the switch has not rewritten yet.
 */
export async function readCanonicalHash(stellar: StellarReader, spvId: string, height: number): Promise<string | null> {
  const raw = await stellar.simulateRead(spvId, "get_canonical_hash", [nativeToScVal(u32(height, "height"), { type: "u32" })]);
  if (raw === null || raw === undefined) return null;
  return displayHash(raw, `canonical hash at ${height}`);
}

export interface SpvHeader {
  /** Display order. */
  prevHash: string;
  height: number;
  bits: number;
  /** Cumulative work since the checkpoint, whose own entry holds 0. */
  chainwork: bigint;
}

/** `get_header(hash)`, or `null` when the contract holds no header with that hash. */
export async function readHeader(stellar: StellarReader, spvId: string, hash: string): Promise<SpvHeader | null> {
  const raw = await stellar.simulateRead(spvId, "get_header", [xdr.ScVal.scvBytes(Buffer.from(internalHash(hash)))]);
  if (raw === null || raw === undefined) return null;
  const h = struct(raw, "header");
  if (typeof h.chainwork !== "bigint" || h.chainwork < 0n) throw new TypeError("header chainwork is not a U256");
  return { prevHash: displayHash(h.prev, "header prev"), height: u32(h.height, "header height"), bits: u32(h.bits, "header bits"), chainwork: h.chainwork };
}
