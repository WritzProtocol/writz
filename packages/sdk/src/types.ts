/** Everything needed to talk to one Writz deployment. */
export interface NetworkPreset {
  readonly network: "testnet";
  readonly networkPassphrase: string;
  readonly rpcUrl: string;
  readonly relayerUrl: string;
  /** The Bitcoin network the light client tracks. */
  readonly bitcoinNetwork: "signet";
  /** Only blocks above this Bitcoin height can be proven. */
  readonly spvCheckpointHeight: number;
  readonly contracts: {
    readonly bitcoinSpv: string;
    readonly writzLend: string;
    /** Test USDC, Stellar Asset Contract, 7 decimals. */
    readonly usdc: string;
    /** BTC/USD oracle `writz-lend` reads (Reflector). */
    readonly oracle: string;
  };
}

/**
 * The five arguments of `verify_transaction`, exactly as the relayer returns
 * them in `sorobanArgs`: hex strings in internal byte order.
 */
export interface SorobanArgs {
  block_hash: string;
  merkle_proof: string[];
  tx_index: number;
  raw_tx: string;
  min_confirmations: number;
}

/** 200 body of `GET /spv-proof/:txid`. */
export interface SpvProof {
  /** Display byte order, as explorers show it. */
  txid: string;
  rawTxNoWitness: string;
  blockHash: string;
  txIndex: number;
  merkleProof: string[];
  /** Raw 80-byte headers from the block onwards; `verify_transaction` does not take them. */
  headers: string[];
  blockHeight: number;
  /** The minimum you asked for, not the block's actual depth. */
  confirmations: number;
  sorobanArgs: SorobanArgs;
}

/** Result of `verify_transaction`. Hashes are hex. */
export interface VerificationResult {
  /** SHA256d of `raw_tx`, internal byte order (as the contract returns it). */
  txid: string;
  /** The same txid in display order, as explorers show it. */
  txidDisplay: string;
  /** Internal byte order. */
  blockHash: string;
  blockHeight: number;
  /** The block's actual depth below the light client's tip (tip = 1). */
  confirmations: number;
}

export interface BestTip {
  /** Internal byte order. */
  hash: string;
  height: number;
  chainwork: bigint;
}

/** Freshness of the best tip, from `bitcoin-spv` `get_tip_status`. */
export interface TipStatus {
  height: number;
  /** Internal byte order. */
  hash: string;
  /** Unix seconds in the tip's Bitcoin header, set by its miner: up to two hours ahead of ledger time. */
  headerTime: number;
  /** Unix seconds of ledger time when the tip last changed. */
  updatedAt: number;
}

export interface HeaderEntry {
  prev: string;
  merkleRoot: string;
  height: number;
  bits: number;
  time: number;
  periodStartTime: number;
  chainwork: bigint;
}

export interface Checkpoint {
  height: number;
  /** Internal byte order. */
  blockHash: string;
  bits: number;
  time: number;
  periodStartTime: number;
  setAtLedger: number;
}

/** `writz-lend` global state. USDC amounts in stroops (7 decimals), indexes scaled by 10^18. */
export interface ProtocolState {
  totalScaledSupply: bigint;
  supplyIndex: bigint;
  totalBorrowed: bigint;
  reserveUsdc: bigint;
  borrowIndex: bigint;
  indexLedger: number;
  /**
   * Written-off debt neither the reserve nor the lenders could absorb. While
   * it is non-zero the pool refuses new supply and borrows; only
   * `cover_loss` lowers it. `0n` on contracts deployed before the write-off
   * existed.
   */
  unabsorbedLoss: bigint;
  /**
   * The supply index just before the loss that impaired the pool, the most a
   * `cover_loss` can restore it to; `0n` when no recovery is open, and on
   * contracts deployed before `cover_loss` existed.
   */
  recoveryIndex: bigint;
  /**
   * Debt of every open liquidation escrow. It left `totalBorrowed`, earns no
   * interest, and is not liquidity until its liquidation settles or is refunded. `0n` on
   * contracts deployed before the escrow existed.
   */
  totalPendingLiquidation: bigint;
}

/**
 * `Liquidating`: the keeper's USDC is in escrow until its liquidation
 * transaction is proven on Bitcoin; the debt no longer earns interest. A
 * refunded liquidation makes the position `Active` again.
 * `Defaulted`: unpaid past the liquidation cutoff and written off (`write_off`).
 */
export type PositionStatus = "Active" | "Closed" | "Liquidating" | "Liquidated" | "Defaulted";

/** The Bitcoin output that identifies a `writz-lend` position. */
export interface Outpoint {
  /** Internal byte order. */
  txid: string;
  vout: number;
}

/** A `writz-lend` position, keyed by its collateral outpoint. */
export interface Position {
  /** Internal byte order. */
  btcTxid: string;
  btcSatoshis: bigint;
  /** Stroops, as last accrued. */
  usdcDebt: bigint;
  p2wshScriptPubkey: string;
  timelockHeight: number;
  lastUpdateLedger: number;
  debtIndex: bigint;
  depositor: string;
  status: PositionStatus;
  userPubkey: string;
  /** Index of the collateral output in `btcTxid`. */
  collateralVout: number;
  /** Bitcoin height at which the loan is due, fixed at deposit; from it on `borrow` is refused and an unpaid loan can be liquidated. */
  maturityHeight: number;
}
