import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { bytesToHex, hexToBytes, isHash } from "./hex.js";
import { ContractCaller, type ContractClientOptions } from "./soroban.js";
import type { Outpoint, Position, PositionStatus, ProtocolState } from "./types.js";

type Raw = Record<string, unknown>;
const big = (v: unknown) => BigInt(v as bigint);
const hexOf = (v: unknown) => bytesToHex(v as Uint8Array);
const address = (a: string) => new Address(a).toScVal();
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });

function outpointArg(outpoint: Outpoint) {
  const { txid, vout } = outpoint ?? {};
  if (typeof txid !== "string" || !isHash(txid)) throw new TypeError("txid must be 64 hex characters, internal byte order");
  if (!Number.isInteger(vout) || vout < 0 || vout > 0xffffffff) throw new TypeError("vout must be an unsigned 32-bit integer");
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("txid"), val: nativeToScVal(hexToBytes(txid)) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("vout"), val: xdr.ScVal.scvU32(vout) }),
  ]);
}

function positiveAmount(amount: bigint): bigint {
  if (typeof amount !== "bigint" || amount <= 0n) throw new RangeError("amount must be a positive bigint of USDC stroops");
  return amount;
}

export function decodeProtocolState(v: unknown): ProtocolState {
  const r = v as Raw;
  return {
    totalScaledSupply: big(r.total_scaled_supply),
    supplyIndex: big(r.supply_index),
    totalBorrowed: big(r.total_borrowed),
    reserveUsdc: big(r.reserve_usdc),
    borrowIndex: big(r.borrow_index),
    indexLedger: Number(r.index_ledger),
    unabsorbedLoss: r.unabsorbed_loss === undefined ? 0n : big(r.unabsorbed_loss),
    recoveryIndex: r.recovery_index === undefined ? 0n : big(r.recovery_index),
    totalPendingLiquidation: r.total_pending_liquidation === undefined ? 0n : big(r.total_pending_liquidation),
  };
}

export function decodePosition(v: unknown): Position {
  const r = v as Raw;
  const status = (Array.isArray(r.status) ? r.status[0] : r.status) as PositionStatus;
  return {
    btcTxid: hexOf(r.btc_txid),
    btcSatoshis: big(r.btc_satoshis),
    usdcDebt: big(r.usdc_debt),
    p2wshScriptPubkey: hexOf(r.p2wsh_script_pubkey),
    timelockHeight: Number(r.timelock_height),
    lastUpdateLedger: Number(r.last_update_ledger),
    debtIndex: big(r.debt_index),
    depositor: String(r.depositor),
    status,
    userPubkey: hexOf(r.user_pubkey),
    collateralVout: Number(r.collateral_vout),
    maturityHeight: Number(r.maturity_height),
  };
}

/**
 * Client for the `writz-lend` pool: simulated reads, and unsigned lender
 * transactions (`supply_usdc`, `withdraw_supply`) for a wallet to sign.
 * USDC amounts are bigint stroops (7 decimals: 10_000_000n is 1 USDC).
 */
export class WritzLendClient {
  private readonly c: ContractCaller;

  constructor(opts: ContractClientOptions) {
    this.c = new ContractCaller("writz-lend", opts.contractId ?? opts.network.contracts.writzLend, opts);
  }

  get contractId(): string {
    return this.c.contractId;
  }

  async getProtocolState(): Promise<ProtocolState> {
    return decodeProtocolState(await this.c.read("get_protocol_state"));
  }

  /** Annual borrow rate in basis points (800 is 8%). */
  async getBorrowRateBp(): Promise<number> {
    return Number(await this.c.read("get_borrow_rate_bp"));
  }

  /** Annual supply rate in basis points. */
  async getSupplyRateBp(): Promise<number> {
    return Number(await this.c.read("get_supply_rate_bp"));
  }

  /** A lender's supplied USDC including accrued interest, in stroops. */
  async getSupplyBalance(lender: string): Promise<bigint> {
    return big(await this.c.read("get_supply_balance", address(lender)));
  }

  /**
   * A position by its collateral outpoint (txid in internal byte order), or
   * `null`. An active position's `usdcDebt` includes the interest accrued to
   * the current ledger, and its `debtIndex` is the borrow index at that ledger.
   */
  async getPosition(outpoint: Outpoint): Promise<Position | null> {
    const r = await this.c.read("get_position", outpointArg(outpoint));
    return r ? decodePosition(r) : null;
  }

  /**
   * Health ratio in basis points on the debt with interest accrued to the
   * current ledger (15000 is 150%; liquidation below 12000, or at any
   * ratio once the loan is unpaid at `maturityHeight`). A
   * position without debt returns the i128 maximum. Throws `ContractError`
   * 8 PositionNotFound for an unknown outpoint.
   */
  async getHealthRatioBp(outpoint: Outpoint): Promise<bigint> {
    return big(await this.c.read("get_health_ratio_bp", outpointArg(outpoint)));
  }

  /**
   * An unsigned `supply_usdc` transaction (base64 XDR): `supplier` lends
   * `amount` USDC stroops to the pool and earns the supply rate. The
   * supplier signs; it needs a USDC trustline and the balance.
   */
  async buildSupplyUsdc(supplier: string, amount: bigint): Promise<string> {
    return this.c.prepare(supplier, "supply_usdc", address(supplier), i128(positiveAmount(amount)));
  }

  /** An unsigned `withdraw_supply` transaction (base64 XDR) for `amount` USDC stroops. */
  async buildWithdrawSupply(supplier: string, amount: bigint): Promise<string> {
    return this.c.prepare(supplier, "withdraw_supply", address(supplier), i128(positiveAmount(amount)));
  }
}
