import { StrKey, xdr } from "@stellar/stellar-sdk";
import type { StellarReader } from "./rpc.ts";
import { displayHash, internalHash } from "./spv.ts";

/**
 * Typed reads of writz-lend through plain simulation and ledger entries.
 * Position txids are display-order hex here; `spv.ts` converts them to the
 * internal byte order of the outpoint the contract keys positions by.
 */

/**
 * `Liquidating`: the keeper's USDC is in escrow until its rung is proven on Bitcoin.
 * `Defaulted`: unpaid past the liquidation cutoff and written off; the borrower may reclaim the collateral through the timelock path.
 */
export type PositionStatus = "Active" | "Closed" | "Liquidating" | "Liquidated" | "Defaulted";

const POSITION_STATUSES: readonly PositionStatus[] = ["Active", "Closed", "Liquidating", "Liquidated", "Defaulted"];

export interface LendPosition {
  /** Lowercase hex. */
  scriptPubKey: string;
  btcSatoshis: bigint;
  timelockHeight: number;
  /** Light-client height at which the loan is due, fixed at deposit. */
  maturityHeight: number;
  /** Debt in USDC stroops, with interest to the current ledger: `get_position` projects it. */
  usdcDebt: bigint;
  depositor: string;
  status: PositionStatus;
}

export interface LendConfig {
  minConfirmations: number;
  /** In USDC stroops. */
  maxTotalBorrowed: bigint;
}

/** writz-lend's persistent configuration entry (`DataKey::Config`). The contract has no getter for it. */
export const LEND_CONFIG_KEY: xdr.ScVal = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Config")]);

function struct(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value) || value instanceof Uint8Array) throw new TypeError(`${what} is not a struct`);
  return value as Record<string, unknown>;
}

function u32(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new TypeError(`${what} is not a u32`);
  return value;
}

function nonNegative(value: unknown, what: string): bigint {
  if (typeof value !== "bigint" || value < 0n) throw new TypeError(`${what} is not a non-negative integer`);
  return value;
}

/** The `Outpoint` argument of writz-lend for a display-order txid and its output index. */
export function outpointArg(txid: string, vout: number): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("txid"), val: xdr.ScVal.scvBytes(Buffer.from(internalHash(txid))) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("vout"), val: xdr.ScVal.scvU32(u32(vout, "position vout")) }),
  ]);
}

/** `get_position(outpoint)`, or `null` when writz-lend has no position for that output. */
export async function readPosition(stellar: StellarReader, lendId: string, txid: string, vout: number): Promise<LendPosition | null> {
  const raw = await stellar.simulateRead(lendId, "get_position", [outpointArg(txid, vout)]);
  if (raw === null || raw === undefined) return null;
  const p = struct(raw, "position");
  if (u32(p.collateral_vout, "position collateral_vout") !== vout) throw new TypeError("position collateral_vout is not the output asked for");
  if (!(p.p2wsh_script_pubkey instanceof Uint8Array)) throw new TypeError("position p2wsh_script_pubkey is not bytes");
  const status = POSITION_STATUSES.find((s) => Array.isArray(p.status) && p.status[0] === s);
  if (status === undefined) throw new TypeError("position status is not a known variant");
  if (typeof p.depositor !== "string" || !(StrKey.isValidEd25519PublicKey(p.depositor) || StrKey.isValidContract(p.depositor))) {
    throw new TypeError("position depositor is not an address");
  }
  return {
    scriptPubKey: Buffer.from(p.p2wsh_script_pubkey).toString("hex"),
    btcSatoshis: nonNegative(p.btc_satoshis, "position btc_satoshis"),
    timelockHeight: u32(p.timelock_height, "position timelock_height"),
    maturityHeight: u32(p.maturity_height, "position maturity_height"),
    usdcDebt: nonNegative(p.usdc_debt, "position usdc_debt"),
    depositor: p.depositor,
    status,
  };
}

/**
 * The transaction a position's liquidation selected, the only one that may
 * spend its collateral, as a display-order txid, or `null` when the position
 * was never liquidated.
 */
export async function readSelectedRung(stellar: StellarReader, lendId: string, txid: string, vout: number): Promise<string | null> {
  const raw = await stellar.simulateRead(lendId, "get_escrow", [outpointArg(txid, vout)]);
  if (raw === null || raw === undefined) return null;
  return displayHash(struct(raw, "escrow").rung_txid, "escrow rung_txid");
}

/** `Refunded` has no entry point in writz-lend yet. */
export type EscrowStatus = "Open" | "Settled" | "Refunded";

const ESCROW_STATUSES: readonly EscrowStatus[] = ["Open", "Settled", "Refunded"];

/** The latest liquidation of a position. */
export interface Escrow {
  status: EscrowStatus;
  /** The transaction that settles it, as a display-order txid. */
  rungTxid: string;
  /** Light-client tip height when it was opened. */
  openedTip: number;
  /** In USDC stroops. */
  debt: bigint;
  /** What the keeper put in, in USDC stroops. */
  keeperPays: bigint;
}

/** `get_escrow(outpoint)`, or `null` when the position was never liquidated. */
export async function readEscrow(stellar: StellarReader, lendId: string, txid: string, vout: number): Promise<Escrow | null> {
  const raw = await stellar.simulateRead(lendId, "get_escrow", [outpointArg(txid, vout)]);
  if (raw === null || raw === undefined) return null;
  const e = struct(raw, "escrow");
  const status = ESCROW_STATUSES.find((s) => Array.isArray(e.status) && e.status[0] === s);
  if (status === undefined) throw new TypeError("escrow status is not a known variant");
  return {
    status,
    rungTxid: displayHash(e.rung_txid, "escrow rung_txid"),
    openedTip: u32(e.opened_tip, "escrow opened_tip"),
    debt: nonNegative(e.debt, "escrow debt"),
    keeperPays: nonNegative(e.keeper_pays, "escrow keeper_pays"),
  };
}

/** `is_rung_cosigned(outpoint)`: whether writz-lend holds the protocol's signature for the transaction the liquidation selected. */
export async function isRungCosigned(stellar: StellarReader, lendId: string, txid: string, vout: number): Promise<boolean> {
  const raw = await stellar.simulateRead(lendId, "is_rung_cosigned", [outpointArg(txid, vout)]);
  if (typeof raw !== "boolean") throw new TypeError("is_rung_cosigned is not a boolean");
  return raw;
}

/** The fields of writz-lend's configuration the checks need. */
export async function readLendConfig(stellar: StellarReader, lendId: string): Promise<LendConfig> {
  const c = await configEntry(stellar, lendId);
  const minConfirmations = u32(c.min_confirmations, "min_confirmations");
  if (minConfirmations === 0) throw new TypeError("min_confirmations is zero");
  return { minConfirmations, maxTotalBorrowed: nonNegative(c.max_total_borrowed, "max_total_borrowed") };
}

async function configEntry(stellar: StellarReader, lendId: string): Promise<Record<string, unknown>> {
  const raw = await stellar.contractData(lendId, LEND_CONFIG_KEY);
  if (raw === null || raw === undefined) throw new Error("writz-lend has no configuration entry");
  return struct(raw, "writz-lend configuration");
}

function address(value: unknown, what: string): string {
  if (typeof value !== "string" || !(StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value))) throw new TypeError(`${what} is not an address`);
  return value;
}

/** writz-lend's admin, read from its configuration entry. */
export async function readLendAdmin(stellar: StellarReader, lendId: string): Promise<string> {
  return address((await configEntry(stellar, lendId)).admin, "writz-lend configuration admin");
}

/** writz-lend's admin, designated keeper and relayer, read from its configuration entry. */
export async function readLendRoles(stellar: StellarReader, lendId: string): Promise<{ admin: string; keeper: string; relayer: string }> {
  const c = await configEntry(stellar, lendId);
  return {
    admin: address(c.admin, "writz-lend configuration admin"),
    keeper: address(c.keeper, "writz-lend configuration keeper"),
    relayer: address(c.relayer, "writz-lend configuration relayer"),
  };
}

/** What ties a writz-lend deployment to its deposits: its protocol key, whether it is paused, and its light client. */
export interface PoolIdentity {
  /** `protocol_pubkey`, the 33-byte compressed Bitcoin key in every redeem script, as lowercase hex. */
  protocolKey: string;
  paused: boolean;
  /** `spv_contract`, the bitcoin-spv instance it verifies deposits and records outputs with. */
  lightClient: string;
}

/** A writz-lend's protocol key, paused flag and light client, read from its configuration entry (it has no getter). */
export async function readPoolIdentity(stellar: StellarReader, lendId: string): Promise<PoolIdentity> {
  const c = await configEntry(stellar, lendId);
  if (!(c.protocol_pubkey instanceof Uint8Array) || c.protocol_pubkey.length !== 33) throw new TypeError("writz-lend configuration protocol_pubkey is not 33 bytes");
  if (typeof c.paused !== "boolean") throw new TypeError("writz-lend configuration paused is not a boolean");
  if (typeof c.spv_contract !== "string" || !StrKey.isValidContract(c.spv_contract)) throw new TypeError("writz-lend configuration spv_contract is not a contract address");
  return { protocolKey: Buffer.from(c.protocol_pubkey).toString("hex"), paused: c.paused, lightClient: c.spv_contract };
}

/** `total_borrowed` of `get_pool_totals`, in USDC stroops. */
export async function readTotalBorrowed(stellar: StellarReader, lendId: string): Promise<bigint> {
  return nonNegative(struct(await stellar.simulateRead(lendId, "get_pool_totals"), "pool totals").total_borrowed, "total_borrowed");
}

/** USDC stroops as a decimal amount, for summaries. */
export function usdc(stroops: bigint): string {
  const sign = stroops < 0n ? "-" : "";
  const abs = stroops < 0n ? -stroops : stroops;
  const frac = (abs % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return `${sign}${abs / 10_000_000n}${frac ? `.${frac}` : ""} USDC`;
}
