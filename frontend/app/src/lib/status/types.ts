import type { ChainPosition } from "@/lib/contracts/writzLend";
import type { PendingDeposit } from "@/lib/flow/pendingDeposit";
import type { PendingTx } from "@/lib/flow/pendingTx";
import type { Position } from "@/lib/position/types";

/**
 * Position status: derive(local record, chain reads, relayer index). Local
 * data is a hint, `writz-lend`'s `get_position` decides, and a missing read
 * yields `checking` rather than a guess.
 */

/** What this device knows. Never sufficient on its own. */
export interface LocalInputs {
  /** The local note once the deposit has a position. */
  position: Position | null;
  /** The deposit in progress, before it is a usable position. */
  pendingDeposit: PendingDeposit | null;
  /** Stellar txs from this device touching this position, not yet reconciled. */
  pendingTxs?: PendingTx[];
}

export type BtcTxView = { seen: false } | { seen: true; blockHeight: number | null };

export type Outspend = { spent: false } | { spent: true; txid: string; confirmed: boolean };

/** Every field is undefined until read successfully. `null` means read and empty. */
export interface ChainReads {
  /** `get_position(outpoint)` on `writz-lend`, debt accrued to the latest ledger. */
  position?: ChainPosition | null;
  /** `get_release_psbt(outpoint)` is set: the relayer co-signed the release. Read only for a closed position. */
  releasePsbtReady?: boolean;
  /** Oracle BTC price in USDC stroops per BTC. */
  oraclePriceStroops?: bigint;
  /** Esplora tip height. */
  btcTipHeight?: number;
  /** Esplora view of the deposit transaction. */
  depositTx?: BtcTxView;
  /** Esplora outspend of the lock output. */
  lockOutspend?: Outspend;
}

export type LiquidationLookup =
  | { found: true; txHash: string }
  /** `complete` is false when the lookup cannot see back to the position's creation. */
  | { found: false; complete: boolean };

/**
 * Relayer-indexed fields. Filled by the relayer
 * `/status` endpoints once they exist, by client fallbacks until then.
 */
export interface RelayerIndex {
  /** Relayer `min_confirmations`. */
  minConfirmations?: number;
  /** Confirmations the relayer has seen for the deposit. */
  confirmations?: number;
  liquidation?: LiquidationLookup;
}

export interface StatusParams {
  /** Config denominator, used when the relayer reports none. */
  minConfirmations: number;
  now: number;
}

export interface StatusInputs {
  local: LocalInputs;
  chain: ChainReads;
  relayer: RelayerIndex | null;
  params: StatusParams;
}

export type StatusInput =
  | "position"
  | "release_psbt"
  | "oracle_price"
  | "btc_tip"
  | "deposit_tx"
  | "outspend"
  | "liquidation"
  | "local_tx";

export type HealthBand = "healthy" | "below_limit";

export type PositionStatus =
  | { kind: "checking"; missing: StatusInput[] }
  | { kind: "btc_sent" }
  | { kind: "btc_unseen" }
  | { kind: "confirming"; n: number; m: number; relayerBehind: boolean }
  | { kind: "ready_to_register" }
  | { kind: "registering" }
  | { kind: "active"; ratioBp: bigint; band: HealthBand }
  | { kind: "at_risk"; ratioBp: bigint }
  | { kind: "liquidatable"; ratioBp: bigint }
  | { kind: "repaid_locked"; neverBorrowed: boolean; missingBtcDetails: boolean }
  | { kind: "releasing"; btcTxid: string | null }
  | { kind: "released"; btcTxid: string }
  /** `txHash` is null while the liquidation transaction has not been found (older than the RPC event window). */
  | { kind: "liquidated"; txHash: string | null }
  /** The liquidator's USDC is in escrow and the outcome is open: no debt to repay, nothing to borrow against. */
  | { kind: "liquidating" }
  /** Not repaid by 287 Bitcoin blocks before the timelock: the debt was written off, and only the timelock path can move the BTC. */
  | { kind: "defaulted" };

export type PositionStatusKind = PositionStatus["kind"];

export interface Timelock {
  height: number;
  /** Null while the tip height is unknown. */
  blocksLeft: number | null;
}

export interface DerivedStatus {
  status: PositionStatus;
  /** Overlay: tip at or past the timelock and the lock output unspent. */
  reclaimable: boolean;
  timelock: Timelock | null;
  /** Overlay: the loan is repaid on chain and the relayer has not co-signed its release yet. */
  syncing: boolean;
  /** The position's amounts as `writz-lend` holds them, debt with interest; null until read. */
  onChain: { collateralSats: bigint; debtStroops: bigint } | null;
}
