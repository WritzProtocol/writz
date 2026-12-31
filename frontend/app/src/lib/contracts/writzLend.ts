import { Buffer } from "buffer";
import { Address, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { Client, type PoolTotals, type Position as RawPosition, type ProtocolState } from "@/lib/contracts/writzLendGenerated";
import { config, requireContract } from "@/config";

/**
 * Helpers for the `writz-lend` contract, built on the generated bindings
 * (`writzLendGenerated.ts`). Positions are plaintext and keyed by the
 * collateral outpoint, so every read here is a plain contract call.
 */

/** Null account used only as the simulation source for read-only calls. */
export const READ_ONLY_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export const writzLendId = (): string => requireContract(config.contracts.writzLend, "writz-lend");

/** A client for `writz-lend`; `publicKey` is the transaction source for writes. */
export function writzLendClient(publicKey: string = READ_ONLY_SOURCE, contractId: string = writzLendId()): Client {
  return new Client({
    contractId,
    networkPassphrase: config.networkPassphrase,
    rpcUrl: config.rpcUrl,
    allowHttp: config.rpcUrl.startsWith("http://"),
    publicKey,
  });
}

// ── Txid byte order ──────────────────────────────────────────────────────

/** The contract stores txids in the internal (hashing) byte order; explorers show it reversed. */
export const internalTxid = (displayHex: string): Buffer => Buffer.from(displayHex, "hex").reverse();

/** The contract's key for the position at output `vout` of a display-order txid. */
export const positionOutpoint = (p: { txid: string; vout: number }) => ({ txid: internalTxid(p.txid), vout: p.vout });

export const displayTxid = (internal: Uint8Array): string => Buffer.from(internal).reverse().toString("hex");

// ── Interest, mirrored from contracts/contracts/writz-lend/src/rates.rs ──

export const INDEX_ONE = 10n ** 18n;
const BP_SCALE = 10_000n;
const U_OPTIMAL_BP = 7_500n;
const SLOPE1_BP = 800n;
const SLOPE2_BP = 20_000n;
const LEDGERS_PER_YEAR = 6_311_520n;

/** The fields of `ProtocolState` interest accrual reads. */
export type RateState = Pick<
  ProtocolState,
  "borrow_index" | "supply_index" | "index_ledger" | "total_borrowed" | "total_scaled_supply" | "total_pending_liquidation"
>;

export function totalSupplyAssets(p: Pick<RateState, "total_scaled_supply">, supplyIndex: bigint): bigint {
  return (p.total_scaled_supply * supplyIndex) / INDEX_ONE;
}

/** Annual borrow rate in basis points for a utilization, the contract's kinked model. */
export function borrowRateBp(totalBorrowed: bigint, supplyAssets: bigint): bigint {
  if (supplyAssets === 0n || totalBorrowed === 0n) return 0n;
  let u = (totalBorrowed * BP_SCALE) / supplyAssets;
  if (u > BP_SCALE) u = BP_SCALE;
  if (u <= U_OPTIMAL_BP) return (u * SLOPE1_BP) / U_OPTIMAL_BP;
  return SLOPE1_BP + ((u - U_OPTIMAL_BP) * SLOPE2_BP) / (BP_SCALE - U_OPTIMAL_BP);
}

/**
 * `rates::project`: the borrow index, supply index and total borrowed as the
 * contract would accrue them at `ledger`, without writing anything.
 */
export function projectRates(
  p: RateState,
  ledger: number,
): { borrowIndex: bigint; supplyIndex: bigint; totalBorrowed: bigint } {
  const elapsed = BigInt(Math.max(0, ledger - Number(p.index_ledger)));
  if (elapsed === 0n) return { borrowIndex: p.borrow_index, supplyIndex: p.supply_index, totalBorrowed: p.total_borrowed };
  const rate = borrowRateBp(p.total_borrowed, totalSupplyAssets(p, p.supply_index));
  const borrowIndex =
    rate > 0n ? p.borrow_index + (p.borrow_index * rate * elapsed) / (LEDGERS_PER_YEAR * BP_SCALE) : p.borrow_index;
  let supplyIndex = p.supply_index;
  let totalBorrowed = p.total_borrowed;
  if (p.total_borrowed > 0n && borrowIndex > p.borrow_index) {
    const delta = (p.total_borrowed * (borrowIndex - p.borrow_index)) / p.borrow_index;
    const lenders = delta - (delta * 1_500n) / BP_SCALE;
    totalBorrowed += delta;
    if (p.total_scaled_supply > 0n) supplyIndex += (lenders * INDEX_ONE) / p.total_scaled_supply;
  }
  return { borrowIndex, supplyIndex, totalBorrowed };
}

/** A position's debt at `borrowIndex`: `usdc_debt * borrow_index / debt_index`, as the contract accrues it. */
export function debtAt(p: Pick<RawPosition, "usdc_debt" | "debt_index">, borrowIndex: bigint): bigint {
  if (p.usdc_debt === 0n || p.debt_index <= 0n) return p.usdc_debt;
  return (p.usdc_debt * borrowIndex) / p.debt_index;
}

// ── Reads ────────────────────────────────────────────────────────────────

/** `liquidating`: the liquidator's USDC is in escrow until its transaction is proven on Bitcoin; the debt is frozen and cannot be repaid. `defaulted`: unpaid past the liquidation cutoff and written off; the debt is gone and the BTC is the borrower's to reclaim through the timelock. */
export type ChainPositionStatus = "active" | "closed" | "liquidating" | "liquidated" | "defaulted";

/** A `writz-lend` position as the chain holds it, with its debt brought up to the latest ledger. */
export interface ChainPosition {
  /** Bitcoin txid, display order. */
  txid: string;
  /** Index of the collateral output in `txid`. */
  vout: number;
  status: ChainPositionStatus;
  depositor: string;
  collateralSats: bigint;
  /** Outstanding USDC debt in stroops, interest included up to `ledger`. */
  debtStroops: bigint;
  /** `usdc_debt` as `get_position` returned it, accrued to the ledger the read ran at; the contract only accepts repayments up to the accrued figure. */
  storedDebtStroops: bigint;
  timelockHeight: number;
  /** Bitcoin height the loan is due at, fixed at deposit; `borrow` is refused once the light client's tip reaches it. */
  maturityHeight: number;
  /** The depositor's compressed Bitcoin public key, hex. */
  userPubkey: string;
  /** The deposit output's P2WSH scriptPubKey, hex. */
  scriptPubKey: string;
  /** The ledger the debt was projected to. */
  ledger: number;
}

const STATUS: Record<RawPosition["status"]["tag"], ChainPositionStatus> = {
  Active: "active",
  Closed: "closed",
  Liquidating: "liquidating",
  Liquidated: "liquidated",
  Defaulted: "defaulted",
};

/** Pure: shapes a raw `get_position` result, projecting an active loan's debt to `ledger`; no other earns interest. */
export function toChainPosition(raw: RawPosition, proto: RateState, ledger: number): ChainPosition {
  const status = STATUS[raw.status.tag];
  return {
    txid: displayTxid(raw.btc_txid),
    vout: raw.collateral_vout,
    status,
    depositor: raw.depositor,
    collateralSats: BigInt(raw.btc_satoshis),
    debtStroops: status === "active" ? debtAt(raw, projectRates(proto, ledger).borrowIndex) : raw.usdc_debt,
    storedDebtStroops: raw.usdc_debt,
    timelockHeight: raw.timelock_height,
    maturityHeight: raw.maturity_height,
    userPubkey: Buffer.from(raw.user_pubkey).toString("hex"),
    scriptPubKey: Buffer.from(raw.p2wsh_script_pubkey).toString("hex"),
    ledger,
  };
}

function server(): rpc.Server {
  return new rpc.Server(config.rpcUrl, { allowHttp: config.rpcUrl.startsWith("http://") });
}

export async function latestLedger(): Promise<number> {
  return (await server().getLatestLedger()).sequence;
}

type Simulated = { simulationData: { result: { retval: xdr.ScVal } } };

/**
 * `fields` of the struct a read returned, by name. The generated client
 * decodes a struct by position, so its `result` is wrong against a deployed
 * contract whose struct has other fields. `added` is zero where the contract
 * predates it; any other missing field is an error.
 */
function structByName<T>(tx: Simulated, fields: readonly (keyof T & string)[], added: keyof T & string): T {
  const raw = scValToNative(tx.simulationData.result.retval) as Record<string, unknown> | null;
  const value = (f: string) => {
    const v = raw?.[f] ?? (raw && f === added ? 0n : undefined);
    if (v === undefined) throw new Error(`writz-lend returned no ${f}`);
    return v;
  };
  return Object.fromEntries([...fields, added].map((f) => [f, value(f)])) as T;
}

/** The stored protocol state interest is projected from. */
export async function getProtocolState(client: Pick<Client, "get_protocol_state"> = writzLendClient()): Promise<RateState> {
  return structByName<RateState>(
    await client.get_protocol_state(),
    ["borrow_index", "supply_index", "index_ledger", "total_borrowed", "total_scaled_supply"],
    "total_pending_liquidation",
  );
}

// Outputs probed for a position known only by its txid: the most keys one
// `getLedgerEntries` request takes. A later issue removes the probe.
export const POSITION_PROBE_OUTPUTS = 200;

/** The ledger key `writz-lend` stores the position at output `vout` of a display-order txid under. */
export function positionLedgerKey(contractId: string, txidDisplay: string, vout: number): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol("Position"),
        xdr.ScVal.scvMap([
          new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("txid"), val: xdr.ScVal.scvBytes(internalTxid(txidDisplay)) }),
          new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("vout"), val: xdr.ScVal.scvU32(vout) }),
        ]),
      ]),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
}

/**
 * The lowest of the first `POSITION_PROBE_OUTPUTS` outputs of a display-order
 * txid that holds a position, or null. For reads that only show a position:
 * a transaction is built from the output a position itself records.
 */
export async function findPositionVout(
  txidDisplay: string,
  read: (...keys: xdr.LedgerKey[]) => Promise<{ entries: { val: xdr.LedgerEntryData }[] }> = (...keys) =>
    server().getLedgerEntries(...keys),
): Promise<number | null> {
  const contractId = writzLendId();
  const { entries } = await read(
    ...Array.from({ length: POSITION_PROBE_OUTPUTS }, (_, vout) => positionLedgerKey(contractId, txidDisplay, vout)),
  );
  const vouts = entries.map((e) => (scValToNative(e.val.contractData().val()) as RawPosition).collateral_vout);
  return vouts.length > 0 ? Math.min(...vouts) : null;
}

/** The reads `readPosition` makes; a test passes its own. */
export interface PositionReads {
  client: Pick<ReturnType<typeof writzLendClient>, "get_position" | "get_protocol_state">;
  latestLedger(): Promise<number>;
}

/**
 * `get_position(outpoint)` for output `vout` of a display-order txid, with
 * its debt up to date; null when there is none. An answer that records
 * another outpoint than the one asked for is refused with `PositionMismatch`.
 */
export async function readPosition(
  txidDisplay: string,
  vout: number,
  reads: PositionReads = { client: writzLendClient(), latestLedger },
): Promise<ChainPosition | null> {
  const [pos, proto, ledger] = await Promise.all([
    reads.client.get_position({ outpoint: positionOutpoint({ txid: txidDisplay, vout }) }),
    getProtocolState(reads.client),
    reads.latestLedger(),
  ]);
  if (!pos.result) return null;
  const chain = toChainPosition(pos.result, proto, ledger);
  if (chain.txid !== txidDisplay.toLowerCase() || chain.vout !== vout) throw new Error("PositionMismatch");
  return chain;
}

/**
 * The position found for a display-order txid whose output is not known,
 * or null. Only for showing a position: see `findPositionVout`.
 */
export async function findPosition(txidDisplay: string): Promise<ChainPosition | null> {
  const vout = await findPositionVout(txidDisplay);
  return vout === null ? null : readPosition(txidDisplay, vout);
}

export interface PoolState {
  /** USDC lenders hold claim to, interest included, in stroops. */
  totalSupplied: bigint;
  /** USDC borrowed across all open loans, interest included, in stroops. */
  totalBorrowed: bigint;
  /** Liquidity available to borrow (`supplied - borrowed`, less the debt pending in a liquidation), in stroops. */
  available: bigint;
}

/** Pure: pool totals from a protocol state, accrued to `ledger`. */
export function poolStateAt(proto: RateState, ledger: number): PoolState {
  const { supplyIndex, totalBorrowed } = projectRates(proto, ledger);
  const totalSupplied = totalSupplyAssets(proto, supplyIndex);
  const out = totalBorrowed + proto.total_pending_liquidation;
  const available = totalSupplied > out ? totalSupplied - out : 0n;
  return { totalSupplied, totalBorrowed, available };
}

export async function getPoolState(): Promise<PoolState> {
  const [proto, ledger] = await Promise.all([getProtocolState(), latestLedger()]);
  return poolStateAt(proto, ledger);
}

// ── Lender view ──────────────────────────────────────────────────────────

/** Pool totals from `get_pool_totals` and the borrow rate from `get_borrow_rate_bp`, both projected to the latest ledger. */
export interface LendPoolState extends PoolState {
  borrowRateBp: bigint;
}

export async function getLendPool(
  client: Pick<Client, "get_pool_totals" | "get_borrow_rate_bp"> = writzLendClient(),
): Promise<LendPoolState> {
  const [totals, rate] = await Promise.all([client.get_pool_totals(), client.get_borrow_rate_bp()]);
  const t = structByName<PoolTotals>(
    totals,
    ["total_supply_assets", "total_borrowed", "reserve_usdc", "available"],
    "pending_liquidation",
  );
  return { totalSupplied: t.total_supply_assets, totalBorrowed: t.total_borrowed, available: t.available, borrowRateBp: rate.result };
}

/** A lender's balance (stroops), interest included, from `get_supply_balance`. */
export async function getSupplyBalance(lender: string): Promise<bigint> {
  const { result } = await writzLendClient().get_supply_balance({ lender });
  return result;
}

/** A lender's balance in stroops, interest included, from `get_supply_position`. */
export async function getSupplyValue(lender: string): Promise<bigint> {
  return (await writzLendClient().get_supply_position({ lender })).result.value;
}

const RATE_SCALE = 10n ** 12n;

/**
 * The lenders' annual rate as a fraction: `borrow rate x utilization x 0.85`.
 * `get_supply_rate_bp` rounds to whole basis points and reads 0 at low
 * utilization while interest is still accruing, so the rate is derived here.
 */
export function supplyRate(borrowRateBp: bigint, totalBorrowed: bigint, totalSupplied: bigint): number {
  if (borrowRateBp <= 0n || totalBorrowed <= 0n || totalSupplied <= 0n) return 0;
  const borrowed = totalBorrowed > totalSupplied ? totalSupplied : totalBorrowed;
  const scaled = (borrowRateBp * borrowed * (BP_SCALE - 1_500n) * RATE_SCALE) / (totalSupplied * BP_SCALE * BP_SCALE);
  return Number(scaled) / Number(RATE_SCALE);
}

/** Five seconds a ledger, as `LEDGERS_PER_YEAR` assumes. */
const MS_PER_YEAR = LEDGERS_PER_YEAR * 5_000n;

/** `value` grown by `rate` (annual fraction) over `elapsedMs`, rounded down, as a lender accrues between reads. */
export function accrueBalance(value: bigint, rate: number, elapsedMs: number): bigint {
  if (value <= 0n || !(rate > 0) || !(elapsedMs > 0)) return value;
  const r = BigInt(Math.floor(rate * Number(RATE_SCALE)));
  return value + (value * r * BigInt(Math.floor(elapsedMs))) / (RATE_SCALE * MS_PER_YEAR);
}

/** The relayer's co-signed release PSBT for a repaid position, or null until it publishes one. */
export async function getReleasePsbt(txidDisplay: string, vout: number): Promise<Buffer | null> {
  const outpoint = positionOutpoint({ txid: txidDisplay, vout });
  const { result } = await writzLendClient().get_release_psbt({ outpoint });
  return result ? Buffer.from(result) : null;
}
