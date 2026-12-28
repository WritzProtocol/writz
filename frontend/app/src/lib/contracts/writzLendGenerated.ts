import { Buffer } from "buffer";
import { Address } from "@stellar/stellar-sdk";
import {
  AssembledTransaction,
  Client as ContractClient,
  ClientOptions as ContractClientOptions,
  MethodOptions,
  Result,
  Spec as ContractSpec,
} from "@stellar/stellar-sdk/contract";
import type {
  u32,
  i32,
  u64,
  i64,
  u128,
  i128,
  u256,
  i256,
  Option,
  Timepoint,
  Duration,
} from "@stellar/stellar-sdk/contract";
export * from "@stellar/stellar-sdk";
export * as contract from "@stellar/stellar-sdk/contract";
export * as rpc from "@stellar/stellar-sdk/rpc";

if (typeof window !== "undefined") {
  //@ts-ignore Buffer exists
  window.Buffer = window.Buffer || Buffer;
}




export const WritzLendError = {
  /**
   * Contract has already been initialized.
   */
  1: {message:"AlreadyInitialized"},
  /**
   * Contract has not been initialized yet.
   */
  2: {message:"NotInitialized"},
  /**
   * Caller is not the account the entry point is restricted to: the
   * admin, the relayer, the guardian or the position's depositor.
   */
  3: {message:"Unauthorized"},
  /**
   * The SPV verification call to the bitcoin-spv contract failed.
   */
  4: {message:"SpvVerificationFailed"},
  /**
   * No P2WSH output matching the provided scriptPubKey was found in the transaction.
   */
  5: {message:"OutputNotFound"},
  /**
   * The BTC deposit is below the minimum required amount.
   */
  6: {message:"DepositTooSmall"},
  /**
   * A position already exists for this collateral outpoint.
   */
  7: {message:"PositionAlreadyExists"},
  /**
   * No position found for the given collateral outpoint.
   */
  8: {message:"PositionNotFound"},
  /**
   * The position is not in Active status (closed, liquidated or written
   * off as defaulted).
   */
  9: {message:"PositionNotActive"},
  /**
   * The borrow amount would exceed the maximum loan-to-value ratio.
   */
  10: {message:"ExceedsCollateralRatio"},
  /**
   * Not enough USDC liquidity in the pool.
   */
  11: {message:"InsufficientLiquidity"},
  /**
   * Repayment amount exceeds the outstanding debt.
   */
  12: {message:"RepayExceedsDebt"},
  /**
   * Withdrawal would reduce pool below the borrowed amount.
   */
  13: {message:"InsufficientSupply"},
  /**
   * The loan is not due yet and its health ratio is at or above the
   * liquidation threshold, so it cannot be liquidated.
   */
  14: {message:"PositionHealthy"},
  /**
   * An integer overflow or underflow was detected.
   */
  15: {message:"Overflow"},
  /**
   * The provided scriptPubKey is not a valid 34-byte P2WSH scriptPubKey.
   */
  16: {message:"InvalidScriptPubKey"},
  /**
   * The contract is paused - new deposits, borrows, and USDC supply are
   * refused. Existing positions can still repay, withdraw, liquidate, and
   * release BTC; a pause only blocks new risk-taking.
   */
  17: {message:"Paused"},
  /**
   * The oracle returned no price for BTC/USD, or its raw price converted
   * to a zero or negative USDC-stroops value.
   */
  18: {message:"OraclePriceUnavailable"},
  /**
   * The oracle's last price update is older than
   * `oracle::MAX_PRICE_STALENESS_SECS`.
   */
  19: {message:"OraclePriceStale"},
  /**
   * `user_pubkey` is not a compressed secp256k1 public key encoding.
   */
  20: {message:"InvalidUserPubkey"},
  /**
   * The supplied scriptPubKey is not the P2WSH of the Writz redeem script
   * derived from the protocol key, `user_pubkey` and `timelock_height`,
   * so the output is not locked under the protocol's control.
   */
  21: {message:"ScriptPubKeyMismatch"},
  /**
   * `timelock_height` is not within the allowed window above the deposit
   * block: too soon (an instant exit for a fresh position) or too far.
   */
  22: {message:"InvalidTimelock"},
  /**
   * The configured protocol public key is not a compressed secp256k1
   * public key encoding.
   */
  23: {message:"InvalidProtocolPubkey"},
  /**
   * The borrow would take the pool past its total exposure cap (see `Config::max_total_borrowed`).
   */
  24: {message:"ExposureCapExceeded"},
  /**
   * `key_sig` is not a Bitcoin signed message by `user_pubkey` over this
   * contract, the depositor and the deposit txid (GHSA-862g-739q-x6h8).
   */
  25: {message:"InvalidKeyProof"},
  /**
   * The amount is too small to mint or burn a single scaled unit at the
   * current supply index, or is not positive.
   */
  26: {message:"ZeroShareAmount"},
  /**
   * A constructor `min_confirmations` is 0 or above
   * `MAX_MIN_CONFIRMATIONS`, or `min_deposit_satoshis` is below
   * `MIN_DEPOSIT_FLOOR_SATS`.
   */
  27: {message:"InvalidDepositParams"},
  /**
   * A constructor or `set_entry_ttl` `entry_ttl_ledgers` is outside
   * `MIN_ENTRY_TTL_LEDGERS..=MAX_ENTRY_TTL_LEDGERS`.
   */
  28: {message:"InvalidEntryTtl"},
  /**
   * `user_pubkey` equals the protocol's co-signing key. Every key in the
   * Writz script must be distinct, or the holder of that one key could
   * complete the cooperative path alone.
   */
  29: {message:"UserKeyIsProtocolKey"},
  /**
   * The `bitcoin-spv` tip has reached the position's `maturity_height`
   * (4,320 blocks before its timelock height by default), so not enough
   * time is left before the timelock to borrow.
   */
  30: {message:"TimelockTooSoon"},
  /**
   * The current Bitcoin height is not known well enough to measure a
   * timelock against: `bitcoin-spv` has no tip yet, or, for `borrow` and
   * `liquidate`, its tip header is older than `max_tip_age_secs`, or, for
   * `write_off`, a chain switch is still rewriting its height index.
   */
  31: {message:"StaleBitcoinTip"},
  /**
   * Fewer than `LIQUIDATION_CUTOFF_BLOCKS` (288) blocks remain between the
   * `bitcoin-spv` tip and the position's timelock height, so the
   * borrower's unilateral exit is about to open and a liquidation is no
   * longer accepted.
   */
  32: {message:"LiquidationWindowClosed"},
  /**
   * A `set_borrow_timelock_margin` or `set_max_tip_age` value is outside
   * its allowed range.
   */
  33: {message:"InvalidTimelockParams"},
  /**
   * The `repay` amount is negative, or is zero while the position still
   * owes debt.
   */
  34: {message:"InvalidRepayAmount"},
  /**
   * A zero-amount `repay`, which closes a position that owes nothing, was
   * called by an account other than the position's depositor.
   */
  35: {message:"NotPositionOwner"},
  /**
   * The `borrow` amount is zero or negative.
   */
  36: {message:"InvalidBorrowAmount"},
  /**
   * `liquidate` was called by an account other than the registered keeper.
   */
  37: {message:"NotKeeper"},
  /**
   * The position owes nothing, so there is nothing to liquidate.
   */
  38: {message:"NothingToLiquidate"},
  /**
   * The position has no liquidation escrow.
   */
  39: {message:"EscrowNotFound"},
  /**
   * The escrow was already settled or refunded.
   */
  40: {message:"EscrowNotOpen"},
  /**
   * The proven Bitcoin transaction is not the rung selected at liquidation.
   */
  41: {message:"SettlementTxMismatch"},
  /**
   * The keeper would pay more than its `max_usdc_in`.
   */
  42: {message:"SlippageExceeded"},
  /**
   * `refund_liquidation` was called before the escrow's deadline height.
   */
  43: {message:"SettlementDeadlineNotReached"},
  /**
   * The selected rung is co-signed, so the escrow can no longer be refunded.
   */
  44: {message:"RungCosigned"},
  /**
   * The constructor `keeper_script_pubkey` is not a P2WPKH, P2WSH or P2TR
   * scriptPubKey.
   */
  45: {message:"InvalidKeeperScript"},
  /**
   * The position has no stored ladder.
   */
  60: {message:"LadderMissing"},
  /**
   * The ladder does not carry one signature per rung.
   */
  61: {message:"LadderLength"},
  /**
   * A ladder signature does not recover to the depositor's Bitcoin key.
   */
  62: {message:"LadderSignatureInvalid"},
  /**
   * A ladder or co-signature has a high S value.
   */
  63: {message:"LadderSignatureHighS"},
  /**
   * The collateral is too small for the rungs to be standard transactions.
   */
  64: {message:"LadderAmountTooSmall"},
  /**
   * The borrower's payout script is not a supported output script.
   */
  65: {message:"InvalidPayoutScript"},
  /**
   * More than one output of the transaction pays the deposit script.
   */
  66: {message:"VaultOutputAmbiguous"},
  /**
   * The position has no open liquidation escrow to co-sign for.
   */
  67: {message:"CosignTargetNotOpen"},
  /**
   * The co-signature is for a rung other than the selected one.
   */
  68: {message:"RungNotSelected"},
  /**
   * The co-signature does not recover to the protocol key.
   */
  69: {message:"CosignatureInvalid"},
  /**
   * The selected rung already has a co-signature.
   */
  70: {message:"AlreadyCosigned"},
  /**
   * `publish_release_psbt` was called for a position that is not
   * `Closed`: it still owes debt, was never closed, or was liquidated or
   * written off.
   */
  80: {message:"PositionNotClosed"},
  /**
   * `publish_release_psbt` was called with a PSBT that differs from the
   * release already stored for the position. A stored release is never
   * replaced; publishing the same bytes again succeeds.
   */
  81: {message:"ReleaseAlreadyPublished"},
  /**
   * `borrow` was refused because the `bitcoin-spv` tip last changed more
   * than `max_tip_age_secs` of ledger time ago: the light client has
   * stopped receiving headers, whatever time its tip header claims.
   */
  82: {message:"BitcoinTipNotUpdated"},
  /**
   * `write_off` was refused because the position is not in default: it
   * owes nothing, or the `bitcoin-spv` tip is still more than 287 blocks
   * below its timelock height, so it can still be repaid or liquidated.
   */
  83: {message:"NotDefaulted"},
  /**
   * `supply_usdc` or `borrow` was refused because written-off debt has
   * impaired the pool: the supply index is below one tenth of its starting
   * value, or some loss exceeded what the reserve and the lenders could
   * absorb. Repay, withdraw, liquidate, write-off and `cover_loss` keep
   * working.
   */
  84: {message:"PoolImpaired"},
  /**
   * The `cover_loss` amount is zero or negative.
   */
  85: {message:"InvalidCoverAmount"},
  /**
   * `cover_loss` was refused because the pool is not impaired: it accepts
   * new supply, so a cover could be shared with lenders who joined after
   * the loss.
   */
  86: {message:"PoolNotImpaired"},
  /**
   * `cover_loss` was refused because the pool is impaired but its need
   * is zero: no lender holds a claim on it and no loss is unabsorbed.
   */
  87: {message:"NothingToCover"},
  /**
   * `cover_loss` was refused because `amount` is less than the whole
   * need (`get_recovery_need`). A cover pays the whole need or is
   * refused; payers who want to share a cover pool their funds first.
   */
  88: {message:"CoverBelowNeed"}
}


export interface Escrow {
  deadline_height: u32;
  debt: i128;
  keeper: string;
  keeper_pays: i128;
  keeper_sats: u64;
  opened_tip: u32;
  overshoot: i128;
  price: i128;
  rung: u32;
  rung_txid: Buffer;
  shortfall: i128;
  status: EscrowStatus;
  trigger: LiquidationTrigger;
}


/**
 * A single BTC-collateralized lending position.
 * 
 * Stored in per-entry persistent storage keyed by the collateral outpoint.
 * Never stored in a growing collection on the instance - see CertiK warning
 * about unbounded instance storage growth.
 */
export interface Position {
  /**
 * Satoshis locked in the P2WSH output - verified on-chain from raw_tx.
 */
btc_satoshis: u64;
  /**
 * Bitcoin transaction ID (32 bytes, internal/little-endian byte order).
 */
btc_txid: Buffer;
  /**
 * Index of the collateral output in `btc_txid`.
 */
collateral_vout: u32;
  /**
 * `ProtocolState::borrow_index` when `usdc_debt` was last brought up to
 * date. Current debt is `usdc_debt * borrow_index / debt_index`.
 */
debt_index: i128;
  /**
 * The depositor's Stellar address (must repay to close the position).
 */
depositor: string;
  /**
 * Stellar ledger sequence number at the last interest accrual.
 */
last_update_ledger: u32;
  /**
 * Bitcoin height at which the loan is due: `timelock_height` minus the
 * `borrow_timelock_margin_blocks` in force at the deposit, or zero if
 * the margin is larger. Never changes; from this height on `borrow` is
 * refused and an unpaid loan can be liquidated whatever its health.
 */
maturity_height: u32;
  /**
 * The 34-byte P2WSH scriptPubKey (OP_0 + 32-byte script hash) of this deposit.
 * Used by the backend to identify which UTXO to co-sign for release.
 */
p2wsh_script_pubkey: Buffer;
  status: PositionStatus;
  /**
 * Absolute Bitcoin block height for the CLTV emergency escape hatch.
 */
timelock_height: u32;
  /**
 * Outstanding USDC debt in stroops (1 USDC = 10_000_000 stroops).
 * Grows with each interest accrual.
 */
usdc_debt: i128;
  /**
 * The depositor's 33-byte compressed Bitcoin public key.
 * Already public information - it's revealed the moment either
 * spending path is used - so storing it plaintext is not a new privacy
 * leak. Lets the auto-cosign relayer watcher reconstruct the redeem
 * script and the user's default return address (a P2WPKH address
 * derived from this key) from on-chain state alone, without a separate
 * off-chain "return address" store.
 */
user_pubkey: Buffer;
}


/**
 * The registered keeper (`get_keeper`).
 */
export interface KeeperInfo {
  /**
 * Stellar address that liquidates.
 */
address: string;
  /**
 * Bitcoin output script that receives the keeper's payment.
 */
script_pubkey: Buffer;
}


export interface LadderView {
  collateral_sats: u64;
  collateral_vout: u32;
  keeper_spk: Buffer;
  payout_spk: Buffer;
  rung_txids: Array<Buffer>;
  sigs: Array<Buffer>;
}


/**
 * Pool totals projected to the current ledger (`get_pool_totals`), all in
 * USDC stroops.
 */
export interface PoolTotals {
  /**
 * Liquidity a lender could withdraw or a borrower draw now:
 * `total_supply_assets - total_borrowed`, never below zero.
 */
available: i128;
  /**
 * Debt of every open liquidation escrow.
 */
pending_liquidation: i128;
  /**
 * The protocol's share of the interest.
 */
reserve_usdc: i128;
  /**
 * Outstanding debt, interest included.
 */
total_borrowed: i128;
  /**
 * USDC the lenders hold claim to, principal plus interest.
 */
total_supply_assets: i128;
}

export type EscrowStatus = {tag: "Open", values: void} | {tag: "Settled", values: void} | {tag: "Refunded", values: void};


/**
 * Global protocol accounting.
 * 
 * A single instance stored under `DataKey::Protocol`.
 */
export interface ProtocolState {
  /**
 * Cumulative borrow index, scaled by `rates::INDEX_ONE`. It grows at the
 * borrow rate in force over each interval and is brought up to date
 * before anything changes utilization, so a past interval is always
 * priced at the rate that applied during it (GHSA-c9gg-c476-9vc8,
 * GHSA-frj5-5wmv-wvm3).
 */
borrow_index: i128;
  /**
 * Ledger `borrow_index` was last brought up to date at.
 */
index_ledger: u32;
  /**
 * The supply index just before the loss that impaired the pool: the
 * most a `cover_loss` can restore the index to, so a cover never lifts
 * a lender above the value they held before that loss. `0` when no
 * recovery is open. Set by `loss::absorb_loss` when a loss moves the
 * pool from not impaired to impaired, kept by later losses while it
 * stays impaired, and cleared once the pool is no longer impaired:
 * by the cover that repairs it, or by the first accrual after interest
 * lifts the index back to one tenth, which ends the recovery.
 */
recovery_index: i128;
  /**
 * Protocol reserve in USDC (stroops): the share of accrued interest kept
 * back from lenders (`PROTOCOL_FEE_BP`). Pays the keeper's liquidation
 * bonus, so the bonus never comes from BTC and never from lender principal
 * beyond this reserve (GHSA-5rxp-7f9g-r66x, #193).
 * It is also the first to absorb a written-off debt, before the lenders.
 */
reserve_usdc: i128;
  /**
 * Cumulative supply index, scaled by `rates::INDEX_ONE`. Grows by the
 * lenders' 85% share of the interest each accrual adds to
 * `total_borrowed`, and falls when a loss exceeds the reserve
 * (`loss::absorb_loss`), so a lender's balance can go down. The
 * counterpart of `borrow_index`.
 */
supply_index: i128;
  /**
 * Total outstanding USDC debt across all active positions (in stroops).
 * Updated on every borrow, repay, accrual, and liquidation.
 */
total_borrowed: i128;
  /**
 * Sum of the debt of every open liquidation escrow.
 */
total_pending_liquidation: i128;
  /**
 * Sum of every lender's scaled balance. A lender's USDC value is
 * `scaled * supply_index / INDEX_ONE`, so interest reaches lenders by
 * growing `supply_index`, never by touching a per-lender entry. Use
 * `total_supply_assets` for the pool's supplied USDC.
 */
total_scaled_supply: i128;
  /**
 * Written-off debt, in USDC stroops, that neither the reserve nor the
 * lenders' assets could absorb. While it is non-zero the pool refuses
 * new supply and new borrows (`PoolImpaired`). There is no admin
 * unfreeze: only `cover_loss`, which pays it first, lowers it.
 */
unabsorbed_loss: i128;
}

/**
 * Position lifecycle states.
 */
export type PositionStatus = {tag: "Active", values: void} | {tag: "Closed", values: void} | {tag: "Liquidated", values: void} | {tag: "Liquidating", values: void} | {tag: "Defaulted", values: void};


/**
 * A lender's supply, projected to the current ledger (`get_supply_position`).
 */
export interface SupplyPosition {
  /**
 * Scaled units the lender holds, as stored. Unchanged by interest.
 */
scaled: i128;
  /**
 * Their current value in USDC stroops:
 * `floor(scaled * supply_index / 1e18)` at the projected index.
 */
value: i128;
}


export interface LiquidationQuote {
  deadline_height: u32;
  debt: i128;
  keeper_pays: i128;
  keeper_sats: u64;
  overshoot: i128;
  rung: u32;
  rung_txid: Buffer;
  shortfall: i128;
  trigger: LiquidationTrigger;
}


export interface LiquidationReceipt {
  deadline_height: u32;
  debt: i128;
  keeper_pays: i128;
  keeper_sats: u64;
  overshoot: i128;
  rung: u32;
  rung_txid: Buffer;
  shortfall: i128;
  trigger: LiquidationTrigger;
}

/**
 * Why a position can be liquidated.
 */
export type LiquidationTrigger = {tag: "Maturity", values: void} | {tag: "Price", values: void};




















/**
 * A Bitcoin transaction output: the identity of a `writz-lend` position.
 */
export interface Outpoint {
  txid: Buffer;
  vout: u32;
}

export interface Client {
  /**
   * Construct and simulate a repay transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Repay some or all of the USDC debt on a position.
   * 
   * If the repayment covers the full outstanding debt (after accruing
   * interest), the position is marked as `Closed` and a `repay_full`
   * event is emitted.  The Writz backend listens for this event and
   * co-signs the Bitcoin release transaction (spending path A).
   * 
   * Amount and caller rules, checked against the debt after accrual:
   * - a negative `usdc_amount` is refused with `InvalidRepayAmount`;
   * - a positive `usdc_amount` up to the debt may come from any account,
   * so anyone can repay a position's debt;
   * - a zero `usdc_amount` is refused with `InvalidRepayAmount` while
   * debt is outstanding, and when nothing is owed it closes the
   * position only if `repayer` is the depositor (`NotPositionOwner`
   * otherwise).
   */
  repay: ({repayer, outpoint, usdc_amount}: {repayer: string, outpoint: Outpoint, usdc_amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a borrow transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Borrow USDC against an existing BTC deposit.
   * 
   * The resulting debt must keep the position's collateral ratio at or above
   * `min_collateral_ratio_bp` (150%).  Interest starts accruing immediately.
   * 
   * Only the depositor who created the position can borrow against it.
   * 
   * Every borrow, including a top-up of an existing loan, also requires
   * the `bitcoin-spv` tip to be below the position's `maturity_height`,
   * fixed at deposit (4,320 blocks before the timelock height H by
   * default), and the tip to be at most `max_tip_age_secs` old by its
   * header time and by the ledger time it last changed. Otherwise it
   * fails with `TimelockTooSoon`, `StaleBitcoinTip` (no tip, or an old
   * header) or `BitcoinTipNotUpdated` (no new tip for too long). A
   * position deposited at or after its maturity can never borrow; its
   * depositor closes it with a zero `repay`.
   * 
   * A zero or negative `usdc_amount` is refused with `InvalidBorrowAmount`,
   * and any borrow with `PoolImpaired` while the supply index is below one
   * tenth of its starting value or a loss was left unabs
   */
  borrow: ({borrower, outpoint, usdc_amount}: {borrower: string, outpoint: Outpoint, usdc_amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a deposit transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Register a BTC deposit by submitting an SPV proof.
   * 
   * The contract:
   * 1. Rebuilds the Writz redeem script from the configured protocol key,
   * `user_pubkey` and `timelock_height`, and requires
   * `p2wsh_script_pubkey` to be exactly its P2WSH - so the collateral is
   * provably locked under the protocol's co-signing key.
   * 2. Calls the `bitcoin-spv` contract to verify the transaction inclusion,
   * and requires the timelock to lie 1,008..=105,000 blocks above the
   * block that confirmed the deposit.
   * 3. Parses the raw transaction on-chain to find the P2WSH output matching
   * `p2wsh_script_pubkey` and read the deposited satoshi amount, then
   * records that output in the `bitcoin-spv` replay registry, so it can
   * never back a position in this or any other Writz pool again.
   * 4. Creates a `Position` entry in persistent storage.
   * 
   * After this call succeeds the user can borrow USDC against the position.
   * 
   * # Parameters
   * - `depositor`          - Stellar address of the depositor (must authorize).
   * - `block_hash`         - Hash of the Bitcoin block holding 
   */
  deposit: ({depositor, block_hash, merkle_proof, tx_index, raw_tx, p2wsh_script_pubkey, timelock_height, user_pubkey, key_sig, payout_spk, ladder}: {depositor: string, block_hash: Buffer, merkle_proof: Array<Buffer>, tx_index: u32, raw_tx: Buffer, p2wsh_script_pubkey: Buffer, timelock_height: u32, user_pubkey: Buffer, key_sig: Buffer, payout_spk: Buffer, ladder: Array<Buffer>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Outpoint>>>

  /**
   * Construct and simulate a liquidate transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Opens a liquidation: the registered keeper pays for the smallest
   * pre-signed rung that covers the debt, and its USDC is held in escrow.
   */
  liquidate: ({keeper, outpoint, max_usdc_in}: {keeper: string, outpoint: Outpoint, max_usdc_in: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<LiquidationReceipt>>>

  /**
   * Construct and simulate a write_off transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Writes off the debt of a defaulted position. Permissionless: anyone
   * may call it, it needs no signature and moves no USDC, and it works
   * while the pool is paused.
   * 
   * A position is in default when it is `Active`, owes debt, and the
   * `bitcoin-spv` tip has reached its timelock height H minus 287:
   * exactly where `liquidate` stops (`H >= tip + LIQUIDATION_CUTOFF_BLOCKS`
   * no longer holds), so from its maturity on a debt is always either
   * liquidatable or written off, never both. From the default on the
   * protocol can no longer enforce collection: liquidation is closed, and the borrower can
   * reclaim the Bitcoin alone from block H + 1. A voluntary `repay` is
   * still accepted until someone writes the position off; once
   * `write_off` is called, it wins and the position can no longer be
   * repaid.
   * 
   * The debt, with interest accrued to this ledger, leaves
   * `total_borrowed`, so it stops accruing interest, stops counting in
   * utilization, and stops being credited to the lenders and the reserve.
   * The loss is absorbed by `loss::absorb_loss`: the res
   */
  write_off: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a cover_loss transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Brings USDC from `from` into an impaired pool to repair a loss in
   * full, and returns how much it used. Permissionless: `from` signs and
   * pays, no other authorization is needed, and it works while the pool
   * is paused. A cover is voluntary; nothing in the protocol commits
   * anyone to make one.
   * 
   * A cover pays the whole need or is refused: `amount` must be at least
   * `get_recovery_need` at execution, and payers who want to share a cover
   * pool their funds first. The need pays `unabsorbed_loss` first, then
   * restores `supply_index` for every lender at once, in proportion to
   * their scaled balance, to `recovery_index`, the index just before the
   * loss that impaired the pool, and never above it. So each lender is
   * restored to at most the value they held before that loss, and lender
   * assets rise by at most the USDC brought in. The cover clears
   * `recovery_index` and reopens the pool to supply and borrows.
   * 
   * The contract pulls exactly `amount`, the amount `from` signed for,
   * and sends back `amount - used` in the same call. Interest only lo
   */
  cover_loss: ({from, amount}: {from: string, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<i128>>>

  /**
   * Construct and simulate a get_escrow transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The liquidation escrow of a position, kept after it settles or refunds.
   */
  get_escrow: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Escrow>>>

  /**
   * Construct and simulate a get_keeper transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The registered keeper's Stellar address and Bitcoin output script.
   */
  get_keeper: (options?: MethodOptions) => Promise<AssembledTransaction<Result<KeeperInfo>>>

  /**
   * Construct and simulate a get_ladder transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The pre-signed liquidation transactions stored for a position.
   */
  get_ladder: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<Option<LadderView>>>

  /**
   * Construct and simulate a set_oracle transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Updates the oracle contract address used for BTC/USD pricing. Admin only.
   * 
   * As of 2026-09-17, `oracle::get_btc_price_stroops` calls this address
   * live via Reflector's SEP-40 interface (`lastprice`/`decimals`) - it is
   * no longer a stub, and changing this address changes real pricing
   * immediately, including for any `borrow`/`liquidate`/
   * `get_health_ratio_bp` call already in flight in the same ledger.
   * Point this at a contract that does not genuinely speak Reflector's
   * `lastprice`/`decimals` shape and price-dependent calls trap with a
   * host error (or return `OraclePriceUnavailable` if the contract
   * exists but reports no price) - both fail closed, neither silently
   * mispricing - see `oracle.rs`.
   */
  set_oracle: ({caller, new_oracle}: {caller: string, new_oracle: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a set_paused transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Pauses or unpauses new deposits/borrows/USDC supply. Admin only.
   * 
   * A pause never affects existing positions: `repay`, `withdraw_supply`,
   * `liquidate`, and `publish_release_psbt` all ignore `Config::paused` by
   * design, so users can always exit. This is an emergency brake on new
   * exposure, not a freeze - see `docs/architecture/contract-migration-runbook.md`.
   */
  set_paused: ({caller, paused}: {caller: string, paused: boolean}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_rung_tx transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Unsigned serialization of one rung of a position's ladder.
   */
  get_rung_tx: ({outpoint, rung}: {outpoint: Outpoint, rung: u32}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Buffer>>>

  /**
   * Construct and simulate a set_relayer transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Updates the relayer address authorized to call `publish_release_psbt`.
   * Admin only.
   */
  set_relayer: ({caller, new_relayer}: {caller: string, new_relayer: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a supply_usdc transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Lender supplies USDC to the pool, making it available for borrowing.
   * The deposit is stored as scaled units, so the lender's balance grows
   * with `supply_index` as borrowers pay interest, and falls with it if a
   * written-off debt exceeds the reserve.
   * 
   * Refused with `PoolImpaired` while the supply index is below one tenth
   * of its starting value or a loss was left unabsorbed (see `write_off`
   * and `cover_loss`).
   */
  supply_usdc: ({supplier, amount}: {supplier: string, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_guardian transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The configured guardian, or `None` when the role is disabled.
   */
  get_guardian: (options?: MethodOptions) => Promise<AssembledTransaction<Option<string>>>

  /**
   * Construct and simulate a get_position transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns the position for the given collateral outpoint, or `None`.
   * 
   * An `Active` position comes back with interest accrued to the current
   * ledger, as the next write would compute it: `usdc_debt` includes it,
   * and `debt_index` and `last_update_ledger` are the projected borrow
   * index and the current ledger. Nothing is written. `Closed`,
   * `Liquidated` and `Defaulted` positions are returned as stored.
   */
  get_position: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Position>>>

  /**
   * Construct and simulate a set_guardian transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Sets the guardian, the one account besides the admin that can pause
   * the pool, or disables the role with `None`. Admin only.
   * 
   * The guardian is set after deployment: there is none until the admin
   * calls this. It can only call `guardian_pause`; it cannot unpause, and
   * it has no other privilege.
   */
  set_guardian: ({caller, guardian}: {caller: string, guardian: Option<string>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a set_entry_ttl transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Sets how long per-user entries (positions, supply balances, release
   * PSBTs) are kept live, in ledgers. Admin only. Same bounds as the
   * constructor's `entry_ttl_ledgers`.
   * 
   * Rent is priced at the ledger that creates or extends an entry, and on
   * a network whose live state is above its target size that price moves
   * by the hour; this lets the window follow it without a redeploy. It
   * applies to entries written or touched after the change only: an
   * existing entry keeps its TTL until a call tops it up or refreshes it.
   */
  set_entry_ttl: ({caller, entry_ttl_ledgers}: {caller: string, entry_ttl_ledgers: u32}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a guardian_pause transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Pauses new deposits, borrows and USDC supply. Guardian only.
   * 
   * Sets the same `Config::paused` flag as `set_paused`, so the pause has
   * exactly its semantics: `repay`, `withdraw_supply`, `liquidate` and
   * `publish_release_psbt` keep working and every user can still exit.
   * The guardian cannot unpause; only the admin can, with `set_paused`.
   * A stolen guardian key can therefore cause a pause and nothing more.
   * 
   * Refused with `Unauthorized` when no guardian is set or `guardian` is
   * not the configured one. On a pool that is already paused the call
   * succeeds without a write or an event, so `guardian_paused` is emitted
   * only when the guardian actually paused the pool.
   */
  guardian_pause: ({guardian}: {guardian: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_max_tip_age transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Oldest the `bitcoin-spv` tip may be, in seconds, for `borrow` and
   * `liquidate` to rely on it (see `set_max_tip_age`).
   */
  get_max_tip_age: (options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a get_pool_totals transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Pool totals projected to the current ledger, in USDC stroops.
   */
  get_pool_totals: (options?: MethodOptions) => Promise<AssembledTransaction<PoolTotals>>

  /**
   * Construct and simulate a set_max_tip_age transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Sets how old the `bitcoin-spv` tip may be, in seconds, for `borrow`
   * and `liquidate` to rely on it: its header time for both, and for
   * `borrow` also the ledger time it last changed. Admin only; 1 to 48
   * hours.
   */
  set_max_tip_age: ({caller, secs}: {caller: string, secs: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a withdraw_supply transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Lender withdraws USDC from the pool, up to the current value of their
   * scaled balance (principal plus accrued interest).
   */
  withdraw_supply: ({supplier, amount}: {supplier: string, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_borrow_index transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The borrow index projected to the current ledger, scaled by 1e18.
   */
  get_borrow_index: (options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a get_release_psbt transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns the relayer-published release PSBT for a position, or `None`
   * if the relayer hasn't published one yet (or the position was never
   * fully repaid).
   */
  get_release_psbt: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Buffer>>>

  /**
   * Construct and simulate a get_supply_index transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The supply index projected to the current ledger, scaled by 1e18.
   */
  get_supply_index: (options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a is_rung_cosigned transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Whether the selected rung of a position has a co-signature.
   */
  is_rung_cosigned: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<boolean>>

  /**
   * Construct and simulate a set_spv_contract transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Updates the bitcoin-spv contract address used for deposit verification.
   * Admin only. Changing this mid-flight affects only deposits submitted
   * after the change - an in-flight deposit's SPV proof was already
   * verified against the previous contract by the time this would run.
   */
  set_spv_contract: ({caller, new_spv_contract}: {caller: string, new_spv_contract: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_recovery_need transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The USDC, in stroops, a `cover_loss` would use now to repair the pool
   * in full: any `unabsorbed_loss` plus what restores `supply_index` to
   * `recovery_index`, rounded up, on the state projected to the current
   * ledger, and the least a `cover_loss` must offer. `0` when the pool is
   * not impaired, or when no lender holds a claim and nothing is
   * unabsorbed. `Overflow` when the need does not fit in an `i128`.
   */
  get_recovery_need: (options?: MethodOptions) => Promise<AssembledTransaction<Result<i128>>>

  /**
   * Construct and simulate a quote_liquidation transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * What `liquidate` would do for this position now, without writing.
   */
  quote_liquidation: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<Result<LiquidationQuote>>>

  /**
   * Construct and simulate a get_borrow_rate_bp transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Annual borrow rate in basis points (e.g. 800 = 8%), on the pool totals
   * projected to the current ledger.
   */
  get_borrow_rate_bp: (options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a get_liquidation_tx transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The complete co-signed transaction of the selected rung, once co-signed.
   */
  get_liquidation_tx: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Buffer>>>

  /**
   * Construct and simulate a get_protocol_state transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The protocol state exactly as stored, as of the last write: its indexes
   * and totals do not include interest accrued since `index_ledger`. For
   * current values use the projected views (`get_pool_totals`,
   * `get_supply_index`, `get_borrow_index`, `get_supply_balance`).
   */
  get_protocol_state: (options?: MethodOptions) => Promise<AssembledTransaction<ProtocolState>>

  /**
   * Construct and simulate a get_supply_balance transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * A lender's current USDC value in stroops, interest included:
   * `floor(scaled * supply_index / 1e18)` at the supply index projected to
   * the current ledger, so it grows between writes while anything is
   * borrowed.
   */
  get_supply_balance: ({lender}: {lender: string}, options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a get_supply_rate_bp transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Annual supply rate in basis points, on the pool totals projected to
   * the current ledger.
   */
  get_supply_rate_bp: (options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a refund_liquidation transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns the escrow to the keeper after its deadline, only while the
   * selected rung has no co-signature. Anyone may call it.
   */
  refund_liquidation: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a settle_liquidation transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Releases the escrow to the lenders on an SPV proof that the selected
   * rung confirmed on Bitcoin. Anyone may call it.
   */
  settle_liquidation: ({outpoint, block_hash, merkle_proof, tx_index, raw_tx}: {outpoint: Outpoint, block_hash: Buffer, merkle_proof: Array<Buffer>, tx_index: u32, raw_tx: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_health_ratio_bp transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns the health ratio (in basis points) for a position, on its
   * debt with interest accrued to the current ledger (see `get_position`).
   * 
   * 15_000 = 150% (healthy), 12_000 = 120% (liquidation threshold),
   * `i128::MAX` = position has no debt.
   */
  get_health_ratio_bp: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<Result<i128>>>

  /**
   * Construct and simulate a get_supply_position transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * A lender's scaled units as stored, and their current value in USDC
   * stroops at the supply index projected to the current ledger.
   */
  get_supply_position: ({lender}: {lender: string}, options?: MethodOptions) => Promise<AssembledTransaction<SupplyPosition>>

  /**
   * Construct and simulate a publish_release_psbt transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Publishes a co-signed Path A release PSBT for a repaid position.
   * 
   * Called by the relayer watcher immediately after it detects a
   * `RepayFullEvent`, builds the release transaction, and co-signs it.
   * Storing the PSBT
   * on-chain (rather than e.g. IPFS) means the user can retrieve and
   * broadcast it even if the entire Writz off-chain stack is down.
   * Relayer only.
   * 
   * Only a `Closed` position takes a release, whether it was closed by
   * repaying its debt or by the zero-debt close: an `Active`, `Liquidated`
   * or `Defaulted` position is refused with `PositionNotClosed`. A position
   * holds one release. Publishing the same bytes again succeeds without a
   * write, so a relayer retry is harmless, and different bytes are refused
   * with `ReleaseAlreadyPublished`, so a stored release is never replaced.
   */
  publish_release_psbt: ({relayer, outpoint, psbt}: {relayer: string, outpoint: Outpoint, psbt: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a refresh_position_ttl transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Extend the TTL of a position entry to the full `entry_ttl_ledgers`
   * window (180 days on mainnet).
   * 
   * A position past its window is archived, not deleted: the duplicate
   * guard still holds and the entry is restored, unchanged, before any
   * call can read it. Restoring costs the caller rent, so the keeper or
   * borrower should call this before an open loan's window runs out.
   * Returns false if no position exists for the given outpoint.
   */
  refresh_position_ttl: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<boolean>>

  /**
   * Construct and simulate a refresh_protocol_ttl transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Extend the TTL of the global protocol accounting entry, the
   * configuration, and the contract instance and code to their full
   * window (90 days).
   */
  refresh_protocol_ttl: (options?: MethodOptions) => Promise<AssembledTransaction<null>>

  /**
   * Construct and simulate a set_max_total_borrowed transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Sets the cap on total outstanding borrows, in USDC stroops. Admin only.
   */
  set_max_total_borrowed: ({caller, max}: {caller: string, max: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a publish_rung_cosignature transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Stores the protocol co-signature of the selected rung. Any submitter:
   * the signature is the authority.
   */
  publish_rung_cosignature: ({submitter, outpoint, rung, sig}: {submitter: string, outpoint: Outpoint, rung: u32, sig: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a refresh_release_psbt_ttl transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Extend the TTL of a published release PSBT to another window.
   * 
   * A repaid position's release PSBT is otherwise only bumped as a side
   * effect of fetching or re-publishing it. A user who has repaid but
   * hasn't yet broadcast their release transaction should call this (or
   * have their wallet call it periodically) rather than rely on activity
   * that may not happen for a while. Returns false if no PSBT is on
   * record for this outpoint.
   */
  refresh_release_psbt_ttl: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<boolean>>

  /**
   * Construct and simulate a get_borrow_timelock_margin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Blocks before its timelock height at which a position created now
   * matures (see `set_borrow_timelock_margin`). An existing position keeps
   * its own `maturity_height`.
   */
  get_borrow_timelock_margin: (options?: MethodOptions) => Promise<AssembledTransaction<Result<u32>>>

  /**
   * Construct and simulate a refresh_supply_balance_ttl transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Extend the TTL of a lender's supply balance entry to the full
   * `entry_ttl_ledgers` window.
   * 
   * A lender who does not interact for longer than the window has their
   * balance archived, and their next withdrawal pays to restore it.
   * Returns false if the lender has no recorded balance.
   */
  refresh_supply_balance_ttl: ({lender}: {lender: string}, options?: MethodOptions) => Promise<AssembledTransaction<boolean>>

  /**
   * Construct and simulate a set_borrow_timelock_margin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Sets how many Bitcoin blocks before its timelock height a position
   * matures. Applies to deposits made after the change only: the
   * `maturity_height` of an existing position never moves. Admin only.
   * `DEFAULT_BORROW_TIMELOCK_MARGIN_BLOCKS` (4,320) up to the deposit
   * window's own maximum (105,000): the margin can be raised, never
   * lowered below the default.
   */
  set_borrow_timelock_margin: ({caller, blocks}: {caller: string, blocks: u32}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

}
export class Client extends ContractClient {
  static async deploy<T = Client>(
        /** Constructor/Initialization Args for the contract's `__constructor` method */
        {admin, spv_contract, usdc_token, oracle, keeper, keeper_script_pubkey, relayer, protocol_pubkey, min_confirmations, min_deposit_satoshis, entry_ttl_ledgers}: {admin: string, spv_contract: string, usdc_token: string, oracle: string, keeper: string, keeper_script_pubkey: Buffer, relayer: string, protocol_pubkey: Buffer, min_confirmations: u32, min_deposit_satoshis: u64, entry_ttl_ledgers: u32},
    /** Options for initializing a Client as well as for calling a method, with extras specific to deploying. */
    options: MethodOptions &
      Omit<ContractClientOptions, "contractId"> & {
        /** The hash of the Wasm blob, which must already be installed on-chain. */
        wasmHash: Buffer | string;
        /** Salt used to generate the contract's ID. Passed through to {@link Operation.createCustomContract}. Default: random. */
        salt?: Buffer | Uint8Array;
        /** The format used to decode `wasmHash`, if it's provided as a string. */
        format?: "hex" | "base64";
      }
  ): Promise<AssembledTransaction<T>> {
    return ContractClient.deploy({admin, spv_contract, usdc_token, oracle, keeper, keeper_script_pubkey, relayer, protocol_pubkey, min_confirmations, min_deposit_satoshis, entry_ttl_ledgers}, options)
  }
  constructor(public readonly options: ContractClientOptions) {
    super(
      new ContractSpec([ "AAAAAAAAAupSZXBheSBzb21lIG9yIGFsbCBvZiB0aGUgVVNEQyBkZWJ0IG9uIGEgcG9zaXRpb24uCgpJZiB0aGUgcmVwYXltZW50IGNvdmVycyB0aGUgZnVsbCBvdXRzdGFuZGluZyBkZWJ0IChhZnRlciBhY2NydWluZwppbnRlcmVzdCksIHRoZSBwb3NpdGlvbiBpcyBtYXJrZWQgYXMgYENsb3NlZGAgYW5kIGEgYHJlcGF5X2Z1bGxgCmV2ZW50IGlzIGVtaXR0ZWQuICBUaGUgV3JpdHogYmFja2VuZCBsaXN0ZW5zIGZvciB0aGlzIGV2ZW50IGFuZApjby1zaWducyB0aGUgQml0Y29pbiByZWxlYXNlIHRyYW5zYWN0aW9uIChzcGVuZGluZyBwYXRoIEEpLgoKQW1vdW50IGFuZCBjYWxsZXIgcnVsZXMsIGNoZWNrZWQgYWdhaW5zdCB0aGUgZGVidCBhZnRlciBhY2NydWFsOgotIGEgbmVnYXRpdmUgYHVzZGNfYW1vdW50YCBpcyByZWZ1c2VkIHdpdGggYEludmFsaWRSZXBheUFtb3VudGA7Ci0gYSBwb3NpdGl2ZSBgdXNkY19hbW91bnRgIHVwIHRvIHRoZSBkZWJ0IG1heSBjb21lIGZyb20gYW55IGFjY291bnQsCnNvIGFueW9uZSBjYW4gcmVwYXkgYSBwb3NpdGlvbidzIGRlYnQ7Ci0gYSB6ZXJvIGB1c2RjX2Ftb3VudGAgaXMgcmVmdXNlZCB3aXRoIGBJbnZhbGlkUmVwYXlBbW91bnRgIHdoaWxlCmRlYnQgaXMgb3V0c3RhbmRpbmcsIGFuZCB3aGVuIG5vdGhpbmcgaXMgb3dlZCBpdCBjbG9zZXMgdGhlCnBvc2l0aW9uIG9ubHkgaWYgYHJlcGF5ZXJgIGlzIHRoZSBkZXBvc2l0b3IgKGBOb3RQb3NpdGlvbk93bmVyYApvdGhlcndpc2UpLgAAAAAABXJlcGF5AAAAAAAAAwAAAAAAAAAHcmVwYXllcgAAAAATAAAAAAAAAAhvdXRwb2ludAAAB9AAAAAIT3V0cG9pbnQAAAAAAAAAC3VzZGNfYW1vdW50AAAAAAsAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAABABCb3Jyb3cgVVNEQyBhZ2FpbnN0IGFuIGV4aXN0aW5nIEJUQyBkZXBvc2l0LgoKVGhlIHJlc3VsdGluZyBkZWJ0IG11c3Qga2VlcCB0aGUgcG9zaXRpb24ncyBjb2xsYXRlcmFsIHJhdGlvIGF0IG9yIGFib3ZlCmBtaW5fY29sbGF0ZXJhbF9yYXRpb19icGAgKDE1MCUpLiAgSW50ZXJlc3Qgc3RhcnRzIGFjY3J1aW5nIGltbWVkaWF0ZWx5LgoKT25seSB0aGUgZGVwb3NpdG9yIHdobyBjcmVhdGVkIHRoZSBwb3NpdGlvbiBjYW4gYm9ycm93IGFnYWluc3QgaXQuCgpFdmVyeSBib3Jyb3csIGluY2x1ZGluZyBhIHRvcC11cCBvZiBhbiBleGlzdGluZyBsb2FuLCBhbHNvIHJlcXVpcmVzCnRoZSBgYml0Y29pbi1zcHZgIHRpcCB0byBiZSBiZWxvdyB0aGUgcG9zaXRpb24ncyBgbWF0dXJpdHlfaGVpZ2h0YCwKZml4ZWQgYXQgZGVwb3NpdCAoNCwzMjAgYmxvY2tzIGJlZm9yZSB0aGUgdGltZWxvY2sgaGVpZ2h0IEggYnkKZGVmYXVsdCksIGFuZCB0aGUgdGlwIHRvIGJlIGF0IG1vc3QgYG1heF90aXBfYWdlX3NlY3NgIG9sZCBieSBpdHMKaGVhZGVyIHRpbWUgYW5kIGJ5IHRoZSBsZWRnZXIgdGltZSBpdCBsYXN0IGNoYW5nZWQuIE90aGVyd2lzZSBpdApmYWlscyB3aXRoIGBUaW1lbG9ja1Rvb1Nvb25gLCBgU3RhbGVCaXRjb2luVGlwYCAobm8gdGlwLCBvciBhbiBvbGQKaGVhZGVyKSBvciBgQml0Y29pblRpcE5vdFVwZGF0ZWRgIChubyBuZXcgdGlwIGZvciB0b28gbG9uZykuIEEKcG9zaXRpb24gZGVwb3NpdGVkIGF0IG9yIGFmdGVyIGl0cyBtYXR1cml0eSBjYW4gbmV2ZXIgYm9ycm93OyBpdHMKZGVwb3NpdG9yIGNsb3NlcyBpdCB3aXRoIGEgemVybyBgcmVwYXlgLgoKQSB6ZXJvIG9yIG5lZ2F0aXZlIGB1c2RjX2Ftb3VudGAgaXMgcmVmdXNlZCB3aXRoIGBJbnZhbGlkQm9ycm93QW1vdW50YCwKYW5kIGFueSBib3Jyb3cgd2l0aCBgUG9vbEltcGFpcmVkYCB3aGlsZSB0aGUgc3VwcGx5IGluZGV4IGlzIGJlbG93IG9uZQp0ZW50aCBvZiBpdHMgc3RhcnRpbmcgdmFsdWUgb3IgYSBsb3NzIHdhcyBsZWZ0IHVuYWJzAAAABmJvcnJvdwAAAAAAAwAAAAAAAAAIYm9ycm93ZXIAAAATAAAAAAAAAAhvdXRwb2ludAAAB9AAAAAIT3V0cG9pbnQAAAAAAAAAC3VzZGNfYW1vdW50AAAAAAsAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAABABSZWdpc3RlciBhIEJUQyBkZXBvc2l0IGJ5IHN1Ym1pdHRpbmcgYW4gU1BWIHByb29mLgoKVGhlIGNvbnRyYWN0OgoxLiBSZWJ1aWxkcyB0aGUgV3JpdHogcmVkZWVtIHNjcmlwdCBmcm9tIHRoZSBjb25maWd1cmVkIHByb3RvY29sIGtleSwKYHVzZXJfcHVia2V5YCBhbmQgYHRpbWVsb2NrX2hlaWdodGAsIGFuZCByZXF1aXJlcwpgcDJ3c2hfc2NyaXB0X3B1YmtleWAgdG8gYmUgZXhhY3RseSBpdHMgUDJXU0ggLSBzbyB0aGUgY29sbGF0ZXJhbCBpcwpwcm92YWJseSBsb2NrZWQgdW5kZXIgdGhlIHByb3RvY29sJ3MgY28tc2lnbmluZyBrZXkuCjIuIENhbGxzIHRoZSBgYml0Y29pbi1zcHZgIGNvbnRyYWN0IHRvIHZlcmlmeSB0aGUgdHJhbnNhY3Rpb24gaW5jbHVzaW9uLAphbmQgcmVxdWlyZXMgdGhlIHRpbWVsb2NrIHRvIGxpZSAxLDAwOC4uPTEwNSwwMDAgYmxvY2tzIGFib3ZlIHRoZQpibG9jayB0aGF0IGNvbmZpcm1lZCB0aGUgZGVwb3NpdC4KMy4gUGFyc2VzIHRoZSByYXcgdHJhbnNhY3Rpb24gb24tY2hhaW4gdG8gZmluZCB0aGUgUDJXU0ggb3V0cHV0IG1hdGNoaW5nCmBwMndzaF9zY3JpcHRfcHVia2V5YCBhbmQgcmVhZCB0aGUgZGVwb3NpdGVkIHNhdG9zaGkgYW1vdW50LCB0aGVuCnJlY29yZHMgdGhhdCBvdXRwdXQgaW4gdGhlIGBiaXRjb2luLXNwdmAgcmVwbGF5IHJlZ2lzdHJ5LCBzbyBpdCBjYW4KbmV2ZXIgYmFjayBhIHBvc2l0aW9uIGluIHRoaXMgb3IgYW55IG90aGVyIFdyaXR6IHBvb2wgYWdhaW4uCjQuIENyZWF0ZXMgYSBgUG9zaXRpb25gIGVudHJ5IGluIHBlcnNpc3RlbnQgc3RvcmFnZS4KCkFmdGVyIHRoaXMgY2FsbCBzdWNjZWVkcyB0aGUgdXNlciBjYW4gYm9ycm93IFVTREMgYWdhaW5zdCB0aGUgcG9zaXRpb24uCgojIFBhcmFtZXRlcnMKLSBgZGVwb3NpdG9yYCAgICAgICAgICAtIFN0ZWxsYXIgYWRkcmVzcyBvZiB0aGUgZGVwb3NpdG9yIChtdXN0IGF1dGhvcml6ZSkuCi0gYGJsb2NrX2hhc2hgICAgICAgICAgLSBIYXNoIG9mIHRoZSBCaXRjb2luIGJsb2NrIGhvbGRpbmcgAAAAB2RlcG9zaXQAAAAACwAAAAAAAAAJZGVwb3NpdG9yAAAAAAAAEwAAAAAAAAAKYmxvY2tfaGFzaAAAAAAD7gAAACAAAAAAAAAADG1lcmtsZV9wcm9vZgAAA+oAAAPuAAAAIAAAAAAAAAAIdHhfaW5kZXgAAAAEAAAAAAAAAAZyYXdfdHgAAAAAAA4AAAAAAAAAE3Ayd3NoX3NjcmlwdF9wdWJrZXkAAAAADgAAAAAAAAAPdGltZWxvY2tfaGVpZ2h0AAAAAAQAAAAAAAAAC3VzZXJfcHVia2V5AAAAA+4AAAAhAAAAAAAAAAdrZXlfc2lnAAAAA+4AAABBAAAAAAAAAApwYXlvdXRfc3BrAAAAAAAOAAAAAAAAAAZsYWRkZXIAAAAAA+oAAAPuAAAAQQAAAAEAAAPpAAAH0AAAAAhPdXRwb2ludAAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAIZPcGVucyBhIGxpcXVpZGF0aW9uOiB0aGUgcmVnaXN0ZXJlZCBrZWVwZXIgcGF5cyBmb3IgdGhlIHNtYWxsZXN0CnByZS1zaWduZWQgcnVuZyB0aGF0IGNvdmVycyB0aGUgZGVidCwgYW5kIGl0cyBVU0RDIGlzIGhlbGQgaW4gZXNjcm93LgAAAAAACWxpcXVpZGF0ZQAAAAAAAAMAAAAAAAAABmtlZXBlcgAAAAAAEwAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAAAAAAttYXhfdXNkY19pbgAAAAALAAAAAQAAA+kAAAfQAAAAEkxpcXVpZGF0aW9uUmVjZWlwdAAAAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAABABXcml0ZXMgb2ZmIHRoZSBkZWJ0IG9mIGEgZGVmYXVsdGVkIHBvc2l0aW9uLiBQZXJtaXNzaW9ubGVzczogYW55b25lCm1heSBjYWxsIGl0LCBpdCBuZWVkcyBubyBzaWduYXR1cmUgYW5kIG1vdmVzIG5vIFVTREMsIGFuZCBpdCB3b3Jrcwp3aGlsZSB0aGUgcG9vbCBpcyBwYXVzZWQuCgpBIHBvc2l0aW9uIGlzIGluIGRlZmF1bHQgd2hlbiBpdCBpcyBgQWN0aXZlYCwgb3dlcyBkZWJ0LCBhbmQgdGhlCmBiaXRjb2luLXNwdmAgdGlwIGhhcyByZWFjaGVkIGl0cyB0aW1lbG9jayBoZWlnaHQgSCBtaW51cyAyODc6CmV4YWN0bHkgd2hlcmUgYGxpcXVpZGF0ZWAgc3RvcHMgKGBIID49IHRpcCArIExJUVVJREFUSU9OX0NVVE9GRl9CTE9DS1NgCm5vIGxvbmdlciBob2xkcyksIHNvIGZyb20gaXRzIG1hdHVyaXR5IG9uIGEgZGVidCBpcyBhbHdheXMgZWl0aGVyCmxpcXVpZGF0YWJsZSBvciB3cml0dGVuIG9mZiwgbmV2ZXIgYm90aC4gRnJvbSB0aGUgZGVmYXVsdCBvbiB0aGUKcHJvdG9jb2wgY2FuIG5vIGxvbmdlciBlbmZvcmNlIGNvbGxlY3Rpb246IGxpcXVpZGF0aW9uIGlzIGNsb3NlZCwgYW5kIHRoZSBib3Jyb3dlciBjYW4KcmVjbGFpbSB0aGUgQml0Y29pbiBhbG9uZSBmcm9tIGJsb2NrIEggKyAxLiBBIHZvbHVudGFyeSBgcmVwYXlgIGlzCnN0aWxsIGFjY2VwdGVkIHVudGlsIHNvbWVvbmUgd3JpdGVzIHRoZSBwb3NpdGlvbiBvZmY7IG9uY2UKYHdyaXRlX29mZmAgaXMgY2FsbGVkLCBpdCB3aW5zIGFuZCB0aGUgcG9zaXRpb24gY2FuIG5vIGxvbmdlciBiZQpyZXBhaWQuCgpUaGUgZGVidCwgd2l0aCBpbnRlcmVzdCBhY2NydWVkIHRvIHRoaXMgbGVkZ2VyLCBsZWF2ZXMKYHRvdGFsX2JvcnJvd2VkYCwgc28gaXQgc3RvcHMgYWNjcnVpbmcgaW50ZXJlc3QsIHN0b3BzIGNvdW50aW5nIGluCnV0aWxpemF0aW9uLCBhbmQgc3RvcHMgYmVpbmcgY3JlZGl0ZWQgdG8gdGhlIGxlbmRlcnMgYW5kIHRoZSByZXNlcnZlLgpUaGUgbG9zcyBpcyBhYnNvcmJlZCBieSBgbG9zczo6YWJzb3JiX2xvc3NgOiB0aGUgcmVzAAAACXdyaXRlX29mZgAAAAAAAAEAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAABABCcmluZ3MgVVNEQyBmcm9tIGBmcm9tYCBpbnRvIGFuIGltcGFpcmVkIHBvb2wgdG8gcmVwYWlyIGEgbG9zcyBpbgpmdWxsLCBhbmQgcmV0dXJucyBob3cgbXVjaCBpdCB1c2VkLiBQZXJtaXNzaW9ubGVzczogYGZyb21gIHNpZ25zIGFuZApwYXlzLCBubyBvdGhlciBhdXRob3JpemF0aW9uIGlzIG5lZWRlZCwgYW5kIGl0IHdvcmtzIHdoaWxlIHRoZSBwb29sCmlzIHBhdXNlZC4gQSBjb3ZlciBpcyB2b2x1bnRhcnk7IG5vdGhpbmcgaW4gdGhlIHByb3RvY29sIGNvbW1pdHMKYW55b25lIHRvIG1ha2Ugb25lLgoKQSBjb3ZlciBwYXlzIHRoZSB3aG9sZSBuZWVkIG9yIGlzIHJlZnVzZWQ6IGBhbW91bnRgIG11c3QgYmUgYXQgbGVhc3QKYGdldF9yZWNvdmVyeV9uZWVkYCBhdCBleGVjdXRpb24sIGFuZCBwYXllcnMgd2hvIHdhbnQgdG8gc2hhcmUgYSBjb3Zlcgpwb29sIHRoZWlyIGZ1bmRzIGZpcnN0LiBUaGUgbmVlZCBwYXlzIGB1bmFic29yYmVkX2xvc3NgIGZpcnN0LCB0aGVuCnJlc3RvcmVzIGBzdXBwbHlfaW5kZXhgIGZvciBldmVyeSBsZW5kZXIgYXQgb25jZSwgaW4gcHJvcG9ydGlvbiB0bwp0aGVpciBzY2FsZWQgYmFsYW5jZSwgdG8gYHJlY292ZXJ5X2luZGV4YCwgdGhlIGluZGV4IGp1c3QgYmVmb3JlIHRoZQpsb3NzIHRoYXQgaW1wYWlyZWQgdGhlIHBvb2wsIGFuZCBuZXZlciBhYm92ZSBpdC4gU28gZWFjaCBsZW5kZXIgaXMKcmVzdG9yZWQgdG8gYXQgbW9zdCB0aGUgdmFsdWUgdGhleSBoZWxkIGJlZm9yZSB0aGF0IGxvc3MsIGFuZCBsZW5kZXIKYXNzZXRzIHJpc2UgYnkgYXQgbW9zdCB0aGUgVVNEQyBicm91Z2h0IGluLiBUaGUgY292ZXIgY2xlYXJzCmByZWNvdmVyeV9pbmRleGAgYW5kIHJlb3BlbnMgdGhlIHBvb2wgdG8gc3VwcGx5IGFuZCBib3Jyb3dzLgoKVGhlIGNvbnRyYWN0IHB1bGxzIGV4YWN0bHkgYGFtb3VudGAsIHRoZSBhbW91bnQgYGZyb21gIHNpZ25lZCBmb3IsCmFuZCBzZW5kcyBiYWNrIGBhbW91bnQgLSB1c2VkYCBpbiB0aGUgc2FtZSBjYWxsLiBJbnRlcmVzdCBvbmx5IGxvAAAACmNvdmVyX2xvc3MAAAAAAAIAAAAAAAAABGZyb20AAAATAAAAAAAAAAZhbW91bnQAAAAAAAsAAAABAAAD6QAAAAsAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAEdUaGUgbGlxdWlkYXRpb24gZXNjcm93IG9mIGEgcG9zaXRpb24sIGtlcHQgYWZ0ZXIgaXQgc2V0dGxlcyBvciByZWZ1bmRzLgAAAAAKZ2V0X2VzY3JvdwAAAAAAAQAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAQAAA+gAAAfQAAAABkVzY3JvdwAA",
        "AAAAAAAAAEJUaGUgcmVnaXN0ZXJlZCBrZWVwZXIncyBTdGVsbGFyIGFkZHJlc3MgYW5kIEJpdGNvaW4gb3V0cHV0IHNjcmlwdC4AAAAAAApnZXRfa2VlcGVyAAAAAAAAAAAAAQAAA+kAAAfQAAAACktlZXBlckluZm8AAAAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAD5UaGUgcHJlLXNpZ25lZCBsaXF1aWRhdGlvbiB0cmFuc2FjdGlvbnMgc3RvcmVkIGZvciBhIHBvc2l0aW9uLgAAAAAACmdldF9sYWRkZXIAAAAAAAEAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAEAAAPoAAAH0AAAAApMYWRkZXJWaWV3AAA=",
        "AAAAAAAAArJVcGRhdGVzIHRoZSBvcmFjbGUgY29udHJhY3QgYWRkcmVzcyB1c2VkIGZvciBCVEMvVVNEIHByaWNpbmcuIEFkbWluIG9ubHkuCgpBcyBvZiAyMDI2LTA5LTE3LCBgb3JhY2xlOjpnZXRfYnRjX3ByaWNlX3N0cm9vcHNgIGNhbGxzIHRoaXMgYWRkcmVzcwpsaXZlIHZpYSBSZWZsZWN0b3IncyBTRVAtNDAgaW50ZXJmYWNlIChgbGFzdHByaWNlYC9gZGVjaW1hbHNgKSAtIGl0IGlzCm5vIGxvbmdlciBhIHN0dWIsIGFuZCBjaGFuZ2luZyB0aGlzIGFkZHJlc3MgY2hhbmdlcyByZWFsIHByaWNpbmcKaW1tZWRpYXRlbHksIGluY2x1ZGluZyBmb3IgYW55IGBib3Jyb3dgL2BsaXF1aWRhdGVgLwpgZ2V0X2hlYWx0aF9yYXRpb19icGAgY2FsbCBhbHJlYWR5IGluIGZsaWdodCBpbiB0aGUgc2FtZSBsZWRnZXIuClBvaW50IHRoaXMgYXQgYSBjb250cmFjdCB0aGF0IGRvZXMgbm90IGdlbnVpbmVseSBzcGVhayBSZWZsZWN0b3IncwpgbGFzdHByaWNlYC9gZGVjaW1hbHNgIHNoYXBlIGFuZCBwcmljZS1kZXBlbmRlbnQgY2FsbHMgdHJhcCB3aXRoIGEKaG9zdCBlcnJvciAob3IgcmV0dXJuIGBPcmFjbGVQcmljZVVuYXZhaWxhYmxlYCBpZiB0aGUgY29udHJhY3QKZXhpc3RzIGJ1dCByZXBvcnRzIG5vIHByaWNlKSAtIGJvdGggZmFpbCBjbG9zZWQsIG5laXRoZXIgc2lsZW50bHkKbWlzcHJpY2luZyAtIHNlZSBgb3JhY2xlLnJzYC4AAAAAAApzZXRfb3JhY2xlAAAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAACm5ld19vcmFjbGUAAAAAABMAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAWJQYXVzZXMgb3IgdW5wYXVzZXMgbmV3IGRlcG9zaXRzL2JvcnJvd3MvVVNEQyBzdXBwbHkuIEFkbWluIG9ubHkuCgpBIHBhdXNlIG5ldmVyIGFmZmVjdHMgZXhpc3RpbmcgcG9zaXRpb25zOiBgcmVwYXlgLCBgd2l0aGRyYXdfc3VwcGx5YCwKYGxpcXVpZGF0ZWAsIGFuZCBgcHVibGlzaF9yZWxlYXNlX3BzYnRgIGFsbCBpZ25vcmUgYENvbmZpZzo6cGF1c2VkYCBieQpkZXNpZ24sIHNvIHVzZXJzIGNhbiBhbHdheXMgZXhpdC4gVGhpcyBpcyBhbiBlbWVyZ2VuY3kgYnJha2Ugb24gbmV3CmV4cG9zdXJlLCBub3QgYSBmcmVlemUgLSBzZWUgYGRvY3MvYXJjaGl0ZWN0dXJlL2NvbnRyYWN0LW1pZ3JhdGlvbi1ydW5ib29rLm1kYC4AAAAAAApzZXRfcGF1c2VkAAAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAABnBhdXNlZAAAAAAAAQAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAADpVbnNpZ25lZCBzZXJpYWxpemF0aW9uIG9mIG9uZSBydW5nIG9mIGEgcG9zaXRpb24ncyBsYWRkZXIuAAAAAAALZ2V0X3J1bmdfdHgAAAAAAgAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAAAAAARydW5nAAAABAAAAAEAAAPoAAAADg==",
        "AAAAAAAAAFJVcGRhdGVzIHRoZSByZWxheWVyIGFkZHJlc3MgYXV0aG9yaXplZCB0byBjYWxsIGBwdWJsaXNoX3JlbGVhc2VfcHNidGAuCkFkbWluIG9ubHkuAAAAAAALc2V0X3JlbGF5ZXIAAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAAtuZXdfcmVsYXllcgAAAAATAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAZRMZW5kZXIgc3VwcGxpZXMgVVNEQyB0byB0aGUgcG9vbCwgbWFraW5nIGl0IGF2YWlsYWJsZSBmb3IgYm9ycm93aW5nLgpUaGUgZGVwb3NpdCBpcyBzdG9yZWQgYXMgc2NhbGVkIHVuaXRzLCBzbyB0aGUgbGVuZGVyJ3MgYmFsYW5jZSBncm93cwp3aXRoIGBzdXBwbHlfaW5kZXhgIGFzIGJvcnJvd2VycyBwYXkgaW50ZXJlc3QsIGFuZCBmYWxscyB3aXRoIGl0IGlmIGEKd3JpdHRlbi1vZmYgZGVidCBleGNlZWRzIHRoZSByZXNlcnZlLgoKUmVmdXNlZCB3aXRoIGBQb29sSW1wYWlyZWRgIHdoaWxlIHRoZSBzdXBwbHkgaW5kZXggaXMgYmVsb3cgb25lIHRlbnRoCm9mIGl0cyBzdGFydGluZyB2YWx1ZSBvciBhIGxvc3Mgd2FzIGxlZnQgdW5hYnNvcmJlZCAoc2VlIGB3cml0ZV9vZmZgCmFuZCBgY292ZXJfbG9zc2ApLgAAAAtzdXBwbHlfdXNkYwAAAAACAAAAAAAAAAhzdXBwbGllcgAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAD1UaGUgY29uZmlndXJlZCBndWFyZGlhbiwgb3IgYE5vbmVgIHdoZW4gdGhlIHJvbGUgaXMgZGlzYWJsZWQuAAAAAAAADGdldF9ndWFyZGlhbgAAAAAAAAABAAAD6AAAABM=",
        "AAAAAAAAAYtSZXR1cm5zIHRoZSBwb3NpdGlvbiBmb3IgdGhlIGdpdmVuIGNvbGxhdGVyYWwgb3V0cG9pbnQsIG9yIGBOb25lYC4KCkFuIGBBY3RpdmVgIHBvc2l0aW9uIGNvbWVzIGJhY2sgd2l0aCBpbnRlcmVzdCBhY2NydWVkIHRvIHRoZSBjdXJyZW50CmxlZGdlciwgYXMgdGhlIG5leHQgd3JpdGUgd291bGQgY29tcHV0ZSBpdDogYHVzZGNfZGVidGAgaW5jbHVkZXMgaXQsCmFuZCBgZGVidF9pbmRleGAgYW5kIGBsYXN0X3VwZGF0ZV9sZWRnZXJgIGFyZSB0aGUgcHJvamVjdGVkIGJvcnJvdwppbmRleCBhbmQgdGhlIGN1cnJlbnQgbGVkZ2VyLiBOb3RoaW5nIGlzIHdyaXR0ZW4uIGBDbG9zZWRgLApgTGlxdWlkYXRlZGAgYW5kIGBEZWZhdWx0ZWRgIHBvc2l0aW9ucyBhcmUgcmV0dXJuZWQgYXMgc3RvcmVkLgAAAAAMZ2V0X3Bvc2l0aW9uAAAAAQAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAQAAA+gAAAfQAAAACFBvc2l0aW9u",
        "AAAAAAAAASFTZXRzIHRoZSBndWFyZGlhbiwgdGhlIG9uZSBhY2NvdW50IGJlc2lkZXMgdGhlIGFkbWluIHRoYXQgY2FuIHBhdXNlCnRoZSBwb29sLCBvciBkaXNhYmxlcyB0aGUgcm9sZSB3aXRoIGBOb25lYC4gQWRtaW4gb25seS4KClRoZSBndWFyZGlhbiBpcyBzZXQgYWZ0ZXIgZGVwbG95bWVudDogdGhlcmUgaXMgbm9uZSB1bnRpbCB0aGUgYWRtaW4KY2FsbHMgdGhpcy4gSXQgY2FuIG9ubHkgY2FsbCBgZ3VhcmRpYW5fcGF1c2VgOyBpdCBjYW5ub3QgdW5wYXVzZSwgYW5kCml0IGhhcyBubyBvdGhlciBwcml2aWxlZ2UuAAAAAAAADHNldF9ndWFyZGlhbgAAAAIAAAAAAAAABmNhbGxlcgAAAAAAEwAAAAAAAAAIZ3VhcmRpYW4AAAPoAAAAEwAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAABABSdW5zIGV4YWN0bHkgb25jZSwgYXRvbWljYWxseSwgYXMgcGFydCBvZiBkZXBsb3ltZW50IChgX19jb25zdHJ1Y3RvcmApOgpubyBzZXBhcmF0ZSBpbml0aWFsaXplIHRyYW5zYWN0aW9uIGV4aXN0cyBmb3IgYW55b25lIHRvIGZyb250LXJ1bgooR0hTQS00MjJtLWY3M3gtZmg1OCkuCgojIFBhcmFtZXRlcnMKLSBgYWRtaW5gICAgICAgICAgIC0gVGhlIG9ubHkgY2FsbGVyIHRoZSBhZG1pbiBzZXR0ZXJzIGFjY2VwdC4KLSBgc3B2X2NvbnRyYWN0YCAgIC0gRGVwbG95ZWQgYGJpdGNvaW4tc3B2YCBTb3JvYmFuIGNvbnRyYWN0IGFkZHJlc3MuCi0gYHVzZGNfdG9rZW5gICAgICAtIFVTREMgU3RlbGxhciBBc3NldCBDb250cmFjdCBhZGRyZXNzLgotIGBvcmFjbGVgICAgICAgICAgLSBSZWZsZWN0b3IncyBleHRlcm5hbC1wcmljZXMgU0VQLTQwIG9yYWNsZSBhZGRyZXNzCihzZWUgZG9jcy9yZXNlYXJjaC9vcmFjbGUtZGVzaWduLm1kKS4gUHl0aApjcm9zcy1jaGVjayBub3QgeWV0IHdpcmVkIC0gc2luZ2xlLXNvdXJjZSB1bnRpbAppdCBpcy4KLSBga2VlcGVyYCAgICAgICAgIC0gVHJ1c3RlZCBsaXF1aWRhdGlvbiBrZWVwZXIgKFBoYXNlIDEpLiBGaXhlZCBmb3IgdGhlCmNvbnRyYWN0J3MgbGlmZXRpbWUuCi0gYGtlZXBlcl9zY3JpcHRfcHVia2V5YCAtIEJpdGNvaW4gb3V0cHV0IHNjcmlwdCB0aGUga2VlcGVyIGlzIHBhaWQgdG86ClAyV1BLSCwgUDJXU0ggb3IgUDJUUiwgZWxzZQpgSW52YWxpZEtlZXBlclNjcmlwdGAuIEZpeGVkIGxpa2UgYGtlZXBlcmAsCmJlY2F1c2UgYm9ycm93ZXJzIHNpZ24gdHJhbnNhY3Rpb25zIHRoYXQgcGF5IGl0LgotIGByZWxheWVyYCAgICAgICAgLSBBdXRvLWNvc2lnbiByZWxheWVyIHdhdGNoZXIgYWRkcmVzcy4KLSBgcHJvdG9jb2xfcHVia2V5YC0gVGhlIHByb3RvY29sJ3MgMzMtYnl0ZSBjb21wcmVzc2VkIEJpdGNvaW4KY28tc2lnbmluZyBrZXk7IGV2ZXJ5IGRlcG9zaXQgbXVzdCBiZSBsb2NrZWQKdW5kZXIgYSBzY3JpcHQgdGhhdCBjb250YWlucyBpdC4KLSBgAAAADV9fY29uc3RydWN0b3IAAAAAAAALAAAAAAAAAAVhZG1pbgAAAAAAABMAAAAAAAAADHNwdl9jb250cmFjdAAAABMAAAAAAAAACnVzZGNfdG9rZW4AAAAAABMAAAAAAAAABm9yYWNsZQAAAAAAEwAAAAAAAAAGa2VlcGVyAAAAAAATAAAAAAAAABRrZWVwZXJfc2NyaXB0X3B1YmtleQAAAA4AAAAAAAAAB3JlbGF5ZXIAAAAAEwAAAAAAAAAPcHJvdG9jb2xfcHVia2V5AAAAA+4AAAAhAAAAAAAAABFtaW5fY29uZmlybWF0aW9ucwAAAAAAAAQAAAAAAAAAFG1pbl9kZXBvc2l0X3NhdG9zaGlzAAAABgAAAAAAAAARZW50cnlfdHRsX2xlZGdlcnMAAAAAAAAEAAAAAA==",
        "AAAAAAAAAfxTZXRzIGhvdyBsb25nIHBlci11c2VyIGVudHJpZXMgKHBvc2l0aW9ucywgc3VwcGx5IGJhbGFuY2VzLCByZWxlYXNlClBTQlRzKSBhcmUga2VwdCBsaXZlLCBpbiBsZWRnZXJzLiBBZG1pbiBvbmx5LiBTYW1lIGJvdW5kcyBhcyB0aGUKY29uc3RydWN0b3IncyBgZW50cnlfdHRsX2xlZGdlcnNgLgoKUmVudCBpcyBwcmljZWQgYXQgdGhlIGxlZGdlciB0aGF0IGNyZWF0ZXMgb3IgZXh0ZW5kcyBhbiBlbnRyeSwgYW5kIG9uCmEgbmV0d29yayB3aG9zZSBsaXZlIHN0YXRlIGlzIGFib3ZlIGl0cyB0YXJnZXQgc2l6ZSB0aGF0IHByaWNlIG1vdmVzCmJ5IHRoZSBob3VyOyB0aGlzIGxldHMgdGhlIHdpbmRvdyBmb2xsb3cgaXQgd2l0aG91dCBhIHJlZGVwbG95LiBJdAphcHBsaWVzIHRvIGVudHJpZXMgd3JpdHRlbiBvciB0b3VjaGVkIGFmdGVyIHRoZSBjaGFuZ2Ugb25seTogYW4KZXhpc3RpbmcgZW50cnkga2VlcHMgaXRzIFRUTCB1bnRpbCBhIGNhbGwgdG9wcyBpdCB1cCBvciByZWZyZXNoZXMgaXQuAAAADXNldF9lbnRyeV90dGwAAAAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAAEWVudHJ5X3R0bF9sZWRnZXJzAAAAAAAABAAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAApBQYXVzZXMgbmV3IGRlcG9zaXRzLCBib3Jyb3dzIGFuZCBVU0RDIHN1cHBseS4gR3VhcmRpYW4gb25seS4KClNldHMgdGhlIHNhbWUgYENvbmZpZzo6cGF1c2VkYCBmbGFnIGFzIGBzZXRfcGF1c2VkYCwgc28gdGhlIHBhdXNlIGhhcwpleGFjdGx5IGl0cyBzZW1hbnRpY3M6IGByZXBheWAsIGB3aXRoZHJhd19zdXBwbHlgLCBgbGlxdWlkYXRlYCBhbmQKYHB1Ymxpc2hfcmVsZWFzZV9wc2J0YCBrZWVwIHdvcmtpbmcgYW5kIGV2ZXJ5IHVzZXIgY2FuIHN0aWxsIGV4aXQuClRoZSBndWFyZGlhbiBjYW5ub3QgdW5wYXVzZTsgb25seSB0aGUgYWRtaW4gY2FuLCB3aXRoIGBzZXRfcGF1c2VkYC4KQSBzdG9sZW4gZ3VhcmRpYW4ga2V5IGNhbiB0aGVyZWZvcmUgY2F1c2UgYSBwYXVzZSBhbmQgbm90aGluZyBtb3JlLgoKUmVmdXNlZCB3aXRoIGBVbmF1dGhvcml6ZWRgIHdoZW4gbm8gZ3VhcmRpYW4gaXMgc2V0IG9yIGBndWFyZGlhbmAgaXMKbm90IHRoZSBjb25maWd1cmVkIG9uZS4gT24gYSBwb29sIHRoYXQgaXMgYWxyZWFkeSBwYXVzZWQgdGhlIGNhbGwKc3VjY2VlZHMgd2l0aG91dCBhIHdyaXRlIG9yIGFuIGV2ZW50LCBzbyBgZ3VhcmRpYW5fcGF1c2VkYCBpcyBlbWl0dGVkCm9ubHkgd2hlbiB0aGUgZ3VhcmRpYW4gYWN0dWFsbHkgcGF1c2VkIHRoZSBwb29sLgAAAA5ndWFyZGlhbl9wYXVzZQAAAAAAAQAAAAAAAAAIZ3VhcmRpYW4AAAATAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAHRPbGRlc3QgdGhlIGBiaXRjb2luLXNwdmAgdGlwIG1heSBiZSwgaW4gc2Vjb25kcywgZm9yIGBib3Jyb3dgIGFuZApgbGlxdWlkYXRlYCB0byByZWx5IG9uIGl0IChzZWUgYHNldF9tYXhfdGlwX2FnZWApLgAAAA9nZXRfbWF4X3RpcF9hZ2UAAAAAAAAAAAEAAAPpAAAABgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAD1Qb29sIHRvdGFscyBwcm9qZWN0ZWQgdG8gdGhlIGN1cnJlbnQgbGVkZ2VyLCBpbiBVU0RDIHN0cm9vcHMuAAAAAAAAD2dldF9wb29sX3RvdGFscwAAAAAAAAAAAQAAB9AAAAAKUG9vbFRvdGFscwAA",
        "AAAAAAAAAM5TZXRzIGhvdyBvbGQgdGhlIGBiaXRjb2luLXNwdmAgdGlwIG1heSBiZSwgaW4gc2Vjb25kcywgZm9yIGBib3Jyb3dgCmFuZCBgbGlxdWlkYXRlYCB0byByZWx5IG9uIGl0OiBpdHMgaGVhZGVyIHRpbWUgZm9yIGJvdGgsIGFuZCBmb3IKYGJvcnJvd2AgYWxzbyB0aGUgbGVkZ2VyIHRpbWUgaXQgbGFzdCBjaGFuZ2VkLiBBZG1pbiBvbmx5OyAxIHRvIDQ4CmhvdXJzLgAAAAAAD3NldF9tYXhfdGlwX2FnZQAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAABHNlY3MAAAAGAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAHdMZW5kZXIgd2l0aGRyYXdzIFVTREMgZnJvbSB0aGUgcG9vbCwgdXAgdG8gdGhlIGN1cnJlbnQgdmFsdWUgb2YgdGhlaXIKc2NhbGVkIGJhbGFuY2UgKHByaW5jaXBhbCBwbHVzIGFjY3J1ZWQgaW50ZXJlc3QpLgAAAAAPd2l0aGRyYXdfc3VwcGx5AAAAAAIAAAAAAAAACHN1cHBsaWVyAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAEFUaGUgYm9ycm93IGluZGV4IHByb2plY3RlZCB0byB0aGUgY3VycmVudCBsZWRnZXIsIHNjYWxlZCBieSAxZTE4LgAAAAAAABBnZXRfYm9ycm93X2luZGV4AAAAAAAAAAEAAAAL",
        "AAAAAAAAAJZSZXR1cm5zIHRoZSByZWxheWVyLXB1Ymxpc2hlZCByZWxlYXNlIFBTQlQgZm9yIGEgcG9zaXRpb24sIG9yIGBOb25lYAppZiB0aGUgcmVsYXllciBoYXNuJ3QgcHVibGlzaGVkIG9uZSB5ZXQgKG9yIHRoZSBwb3NpdGlvbiB3YXMgbmV2ZXIKZnVsbHkgcmVwYWlkKS4AAAAAABBnZXRfcmVsZWFzZV9wc2J0AAAAAQAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAQAAA+gAAAAO",
        "AAAAAAAAAEFUaGUgc3VwcGx5IGluZGV4IHByb2plY3RlZCB0byB0aGUgY3VycmVudCBsZWRnZXIsIHNjYWxlZCBieSAxZTE4LgAAAAAAABBnZXRfc3VwcGx5X2luZGV4AAAAAAAAAAEAAAAL",
        "AAAAAAAAADtXaGV0aGVyIHRoZSBzZWxlY3RlZCBydW5nIG9mIGEgcG9zaXRpb24gaGFzIGEgY28tc2lnbmF0dXJlLgAAAAAQaXNfcnVuZ19jb3NpZ25lZAAAAAEAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAEAAAAB",
        "AAAAAAAAAQ9VcGRhdGVzIHRoZSBiaXRjb2luLXNwdiBjb250cmFjdCBhZGRyZXNzIHVzZWQgZm9yIGRlcG9zaXQgdmVyaWZpY2F0aW9uLgpBZG1pbiBvbmx5LiBDaGFuZ2luZyB0aGlzIG1pZC1mbGlnaHQgYWZmZWN0cyBvbmx5IGRlcG9zaXRzIHN1Ym1pdHRlZAphZnRlciB0aGUgY2hhbmdlIC0gYW4gaW4tZmxpZ2h0IGRlcG9zaXQncyBTUFYgcHJvb2Ygd2FzIGFscmVhZHkKdmVyaWZpZWQgYWdhaW5zdCB0aGUgcHJldmlvdXMgY29udHJhY3QgYnkgdGhlIHRpbWUgdGhpcyB3b3VsZCBydW4uAAAAABBzZXRfc3B2X2NvbnRyYWN0AAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAABBuZXdfc3B2X2NvbnRyYWN0AAAAEwAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAZBUaGUgVVNEQywgaW4gc3Ryb29wcywgYSBgY292ZXJfbG9zc2Agd291bGQgdXNlIG5vdyB0byByZXBhaXIgdGhlIHBvb2wKaW4gZnVsbDogYW55IGB1bmFic29yYmVkX2xvc3NgIHBsdXMgd2hhdCByZXN0b3JlcyBgc3VwcGx5X2luZGV4YCB0bwpgcmVjb3ZlcnlfaW5kZXhgLCByb3VuZGVkIHVwLCBvbiB0aGUgc3RhdGUgcHJvamVjdGVkIHRvIHRoZSBjdXJyZW50CmxlZGdlciwgYW5kIHRoZSBsZWFzdCBhIGBjb3Zlcl9sb3NzYCBtdXN0IG9mZmVyLiBgMGAgd2hlbiB0aGUgcG9vbCBpcwpub3QgaW1wYWlyZWQsIG9yIHdoZW4gbm8gbGVuZGVyIGhvbGRzIGEgY2xhaW0gYW5kIG5vdGhpbmcgaXMKdW5hYnNvcmJlZC4gYE92ZXJmbG93YCB3aGVuIHRoZSBuZWVkIGRvZXMgbm90IGZpdCBpbiBhbiBgaTEyOGAuAAAAEWdldF9yZWNvdmVyeV9uZWVkAAAAAAAAAAAAAAEAAAPpAAAACwAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAEFXaGF0IGBsaXF1aWRhdGVgIHdvdWxkIGRvIGZvciB0aGlzIHBvc2l0aW9uIG5vdywgd2l0aG91dCB3cml0aW5nLgAAAAAAABFxdW90ZV9saXF1aWRhdGlvbgAAAAAAAAEAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAEAAAPpAAAH0AAAABBMaXF1aWRhdGlvblF1b3RlAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAGdBbm51YWwgYm9ycm93IHJhdGUgaW4gYmFzaXMgcG9pbnRzIChlLmcuIDgwMCA9IDglKSwgb24gdGhlIHBvb2wgdG90YWxzCnByb2plY3RlZCB0byB0aGUgY3VycmVudCBsZWRnZXIuAAAAABJnZXRfYm9ycm93X3JhdGVfYnAAAAAAAAAAAAABAAAACw==",
        "AAAAAAAAAEhUaGUgY29tcGxldGUgY28tc2lnbmVkIHRyYW5zYWN0aW9uIG9mIHRoZSBzZWxlY3RlZCBydW5nLCBvbmNlIGNvLXNpZ25lZC4AAAASZ2V0X2xpcXVpZGF0aW9uX3R4AAAAAAABAAAAAAAAAAhvdXRwb2ludAAAB9AAAAAIT3V0cG9pbnQAAAABAAAD6AAAAA4=",
        "AAAAAAAAAQZUaGUgcHJvdG9jb2wgc3RhdGUgZXhhY3RseSBhcyBzdG9yZWQsIGFzIG9mIHRoZSBsYXN0IHdyaXRlOiBpdHMgaW5kZXhlcwphbmQgdG90YWxzIGRvIG5vdCBpbmNsdWRlIGludGVyZXN0IGFjY3J1ZWQgc2luY2UgYGluZGV4X2xlZGdlcmAuIEZvcgpjdXJyZW50IHZhbHVlcyB1c2UgdGhlIHByb2plY3RlZCB2aWV3cyAoYGdldF9wb29sX3RvdGFsc2AsCmBnZXRfc3VwcGx5X2luZGV4YCwgYGdldF9ib3Jyb3dfaW5kZXhgLCBgZ2V0X3N1cHBseV9iYWxhbmNlYCkuAAAAAAASZ2V0X3Byb3RvY29sX3N0YXRlAAAAAAAAAAAAAQAAB9AAAAANUHJvdG9jb2xTdGF0ZQAAAA==",
        "AAAAAAAAAM5BIGxlbmRlcidzIGN1cnJlbnQgVVNEQyB2YWx1ZSBpbiBzdHJvb3BzLCBpbnRlcmVzdCBpbmNsdWRlZDoKYGZsb29yKHNjYWxlZCAqIHN1cHBseV9pbmRleCAvIDFlMTgpYCBhdCB0aGUgc3VwcGx5IGluZGV4IHByb2plY3RlZCB0bwp0aGUgY3VycmVudCBsZWRnZXIsIHNvIGl0IGdyb3dzIGJldHdlZW4gd3JpdGVzIHdoaWxlIGFueXRoaW5nIGlzCmJvcnJvd2VkLgAAAAAAEmdldF9zdXBwbHlfYmFsYW5jZQAAAAAAAQAAAAAAAAAGbGVuZGVyAAAAAAATAAAAAQAAAAs=",
        "AAAAAAAAAFdBbm51YWwgc3VwcGx5IHJhdGUgaW4gYmFzaXMgcG9pbnRzLCBvbiB0aGUgcG9vbCB0b3RhbHMgcHJvamVjdGVkIHRvCnRoZSBjdXJyZW50IGxlZGdlci4AAAAAEmdldF9zdXBwbHlfcmF0ZV9icAAAAAAAAAAAAAEAAAAL",
        "AAAAAAAAAHpSZXR1cm5zIHRoZSBlc2Nyb3cgdG8gdGhlIGtlZXBlciBhZnRlciBpdHMgZGVhZGxpbmUsIG9ubHkgd2hpbGUgdGhlCnNlbGVjdGVkIHJ1bmcgaGFzIG5vIGNvLXNpZ25hdHVyZS4gQW55b25lIG1heSBjYWxsIGl0LgAAAAAAEnJlZnVuZF9saXF1aWRhdGlvbgAAAAAAAQAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAHNSZWxlYXNlcyB0aGUgZXNjcm93IHRvIHRoZSBsZW5kZXJzIG9uIGFuIFNQViBwcm9vZiB0aGF0IHRoZSBzZWxlY3RlZApydW5nIGNvbmZpcm1lZCBvbiBCaXRjb2luLiBBbnlvbmUgbWF5IGNhbGwgaXQuAAAAABJzZXR0bGVfbGlxdWlkYXRpb24AAAAAAAUAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAAAAAAKYmxvY2tfaGFzaAAAAAAD7gAAACAAAAAAAAAADG1lcmtsZV9wcm9vZgAAA+oAAAPuAAAAIAAAAAAAAAAIdHhfaW5kZXgAAAAEAAAAAAAAAAZyYXdfdHgAAAAAAA4AAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAO1SZXR1cm5zIHRoZSBoZWFsdGggcmF0aW8gKGluIGJhc2lzIHBvaW50cykgZm9yIGEgcG9zaXRpb24sIG9uIGl0cwpkZWJ0IHdpdGggaW50ZXJlc3QgYWNjcnVlZCB0byB0aGUgY3VycmVudCBsZWRnZXIgKHNlZSBgZ2V0X3Bvc2l0aW9uYCkuCgoxNV8wMDAgPSAxNTAlIChoZWFsdGh5KSwgMTJfMDAwID0gMTIwJSAobGlxdWlkYXRpb24gdGhyZXNob2xkKSwKYGkxMjg6Ok1BWGAgPSBwb3NpdGlvbiBoYXMgbm8gZGVidC4AAAAAAAATZ2V0X2hlYWx0aF9yYXRpb19icAAAAAABAAAAAAAAAAhvdXRwb2ludAAAB9AAAAAIT3V0cG9pbnQAAAABAAAD6QAAAAsAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAH9BIGxlbmRlcidzIHNjYWxlZCB1bml0cyBhcyBzdG9yZWQsIGFuZCB0aGVpciBjdXJyZW50IHZhbHVlIGluIFVTREMKc3Ryb29wcyBhdCB0aGUgc3VwcGx5IGluZGV4IHByb2plY3RlZCB0byB0aGUgY3VycmVudCBsZWRnZXIuAAAAABNnZXRfc3VwcGx5X3Bvc2l0aW9uAAAAAAEAAAAAAAAABmxlbmRlcgAAAAAAEwAAAAEAAAfQAAAADlN1cHBseVBvc2l0aW9uAAA=",
        "AAAAAAAAAwdQdWJsaXNoZXMgYSBjby1zaWduZWQgUGF0aCBBIHJlbGVhc2UgUFNCVCBmb3IgYSByZXBhaWQgcG9zaXRpb24uCgpDYWxsZWQgYnkgdGhlIHJlbGF5ZXIgd2F0Y2hlciBpbW1lZGlhdGVseSBhZnRlciBpdCBkZXRlY3RzIGEKYFJlcGF5RnVsbEV2ZW50YCwgYnVpbGRzIHRoZSByZWxlYXNlIHRyYW5zYWN0aW9uLCBhbmQgY28tc2lnbnMgaXQuClN0b3JpbmcgdGhlIFBTQlQKb24tY2hhaW4gKHJhdGhlciB0aGFuIGUuZy4gSVBGUykgbWVhbnMgdGhlIHVzZXIgY2FuIHJldHJpZXZlIGFuZApicm9hZGNhc3QgaXQgZXZlbiBpZiB0aGUgZW50aXJlIFdyaXR6IG9mZi1jaGFpbiBzdGFjayBpcyBkb3duLgpSZWxheWVyIG9ubHkuCgpPbmx5IGEgYENsb3NlZGAgcG9zaXRpb24gdGFrZXMgYSByZWxlYXNlLCB3aGV0aGVyIGl0IHdhcyBjbG9zZWQgYnkKcmVwYXlpbmcgaXRzIGRlYnQgb3IgYnkgdGhlIHplcm8tZGVidCBjbG9zZTogYW4gYEFjdGl2ZWAsIGBMaXF1aWRhdGVkYApvciBgRGVmYXVsdGVkYCBwb3NpdGlvbiBpcyByZWZ1c2VkIHdpdGggYFBvc2l0aW9uTm90Q2xvc2VkYC4gQSBwb3NpdGlvbgpob2xkcyBvbmUgcmVsZWFzZS4gUHVibGlzaGluZyB0aGUgc2FtZSBieXRlcyBhZ2FpbiBzdWNjZWVkcyB3aXRob3V0IGEKd3JpdGUsIHNvIGEgcmVsYXllciByZXRyeSBpcyBoYXJtbGVzcywgYW5kIGRpZmZlcmVudCBieXRlcyBhcmUgcmVmdXNlZAp3aXRoIGBSZWxlYXNlQWxyZWFkeVB1Ymxpc2hlZGAsIHNvIGEgc3RvcmVkIHJlbGVhc2UgaXMgbmV2ZXIgcmVwbGFjZWQuAAAAABRwdWJsaXNoX3JlbGVhc2VfcHNidAAAAAMAAAAAAAAAB3JlbGF5ZXIAAAAAEwAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAAAAAARwc2J0AAAADgAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAahFeHRlbmQgdGhlIFRUTCBvZiBhIHBvc2l0aW9uIGVudHJ5IHRvIHRoZSBmdWxsIGBlbnRyeV90dGxfbGVkZ2Vyc2AKd2luZG93ICgxODAgZGF5cyBvbiBtYWlubmV0KS4KCkEgcG9zaXRpb24gcGFzdCBpdHMgd2luZG93IGlzIGFyY2hpdmVkLCBub3QgZGVsZXRlZDogdGhlIGR1cGxpY2F0ZQpndWFyZCBzdGlsbCBob2xkcyBhbmQgdGhlIGVudHJ5IGlzIHJlc3RvcmVkLCB1bmNoYW5nZWQsIGJlZm9yZSBhbnkKY2FsbCBjYW4gcmVhZCBpdC4gUmVzdG9yaW5nIGNvc3RzIHRoZSBjYWxsZXIgcmVudCwgc28gdGhlIGtlZXBlciBvcgpib3Jyb3dlciBzaG91bGQgY2FsbCB0aGlzIGJlZm9yZSBhbiBvcGVuIGxvYW4ncyB3aW5kb3cgcnVucyBvdXQuClJldHVybnMgZmFsc2UgaWYgbm8gcG9zaXRpb24gZXhpc3RzIGZvciB0aGUgZ2l2ZW4gb3V0cG9pbnQuAAAAFHJlZnJlc2hfcG9zaXRpb25fdHRsAAAAAQAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAQAAAAE=",
        "AAAAAAAAAI1FeHRlbmQgdGhlIFRUTCBvZiB0aGUgZ2xvYmFsIHByb3RvY29sIGFjY291bnRpbmcgZW50cnksIHRoZQpjb25maWd1cmF0aW9uLCBhbmQgdGhlIGNvbnRyYWN0IGluc3RhbmNlIGFuZCBjb2RlIHRvIHRoZWlyIGZ1bGwKd2luZG93ICg5MCBkYXlzKS4AAAAAAAAUcmVmcmVzaF9wcm90b2NvbF90dGwAAAAAAAAAAA==",
        "AAAAAAAAAEdTZXRzIHRoZSBjYXAgb24gdG90YWwgb3V0c3RhbmRpbmcgYm9ycm93cywgaW4gVVNEQyBzdHJvb3BzLiBBZG1pbiBvbmx5LgAAAAAWc2V0X21heF90b3RhbF9ib3Jyb3dlZAAAAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAANtYXgAAAAACwAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAGVTdG9yZXMgdGhlIHByb3RvY29sIGNvLXNpZ25hdHVyZSBvZiB0aGUgc2VsZWN0ZWQgcnVuZy4gQW55IHN1Ym1pdHRlcjoKdGhlIHNpZ25hdHVyZSBpcyB0aGUgYXV0aG9yaXR5LgAAAAAAABhwdWJsaXNoX3J1bmdfY29zaWduYXR1cmUAAAAEAAAAAAAAAAlzdWJtaXR0ZXIAAAAAAAATAAAAAAAAAAhvdXRwb2ludAAAB9AAAAAIT3V0cG9pbnQAAAAAAAAABHJ1bmcAAAAEAAAAAAAAAANzaWcAAAAD7gAAAEEAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAadFeHRlbmQgdGhlIFRUTCBvZiBhIHB1Ymxpc2hlZCByZWxlYXNlIFBTQlQgdG8gYW5vdGhlciB3aW5kb3cuCgpBIHJlcGFpZCBwb3NpdGlvbidzIHJlbGVhc2UgUFNCVCBpcyBvdGhlcndpc2Ugb25seSBidW1wZWQgYXMgYSBzaWRlCmVmZmVjdCBvZiBmZXRjaGluZyBvciByZS1wdWJsaXNoaW5nIGl0LiBBIHVzZXIgd2hvIGhhcyByZXBhaWQgYnV0Cmhhc24ndCB5ZXQgYnJvYWRjYXN0IHRoZWlyIHJlbGVhc2UgdHJhbnNhY3Rpb24gc2hvdWxkIGNhbGwgdGhpcyAob3IKaGF2ZSB0aGVpciB3YWxsZXQgY2FsbCBpdCBwZXJpb2RpY2FsbHkpIHJhdGhlciB0aGFuIHJlbHkgb24gYWN0aXZpdHkKdGhhdCBtYXkgbm90IGhhcHBlbiBmb3IgYSB3aGlsZS4gUmV0dXJucyBmYWxzZSBpZiBubyBQU0JUIGlzIG9uCnJlY29yZCBmb3IgdGhpcyBvdXRwb2ludC4AAAAAGHJlZnJlc2hfcmVsZWFzZV9wc2J0X3R0bAAAAAEAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAEAAAAB",
        "AAAAAAAAAKNCbG9ja3MgYmVmb3JlIGl0cyB0aW1lbG9jayBoZWlnaHQgYXQgd2hpY2ggYSBwb3NpdGlvbiBjcmVhdGVkIG5vdwptYXR1cmVzIChzZWUgYHNldF9ib3Jyb3dfdGltZWxvY2tfbWFyZ2luYCkuIEFuIGV4aXN0aW5nIHBvc2l0aW9uIGtlZXBzCml0cyBvd24gYG1hdHVyaXR5X2hlaWdodGAuAAAAABpnZXRfYm9ycm93X3RpbWVsb2NrX21hcmdpbgAAAAAAAAAAAAEAAAPpAAAABAAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAARNFeHRlbmQgdGhlIFRUTCBvZiBhIGxlbmRlcidzIHN1cHBseSBiYWxhbmNlIGVudHJ5IHRvIHRoZSBmdWxsCmBlbnRyeV90dGxfbGVkZ2Vyc2Agd2luZG93LgoKQSBsZW5kZXIgd2hvIGRvZXMgbm90IGludGVyYWN0IGZvciBsb25nZXIgdGhhbiB0aGUgd2luZG93IGhhcyB0aGVpcgpiYWxhbmNlIGFyY2hpdmVkLCBhbmQgdGhlaXIgbmV4dCB3aXRoZHJhd2FsIHBheXMgdG8gcmVzdG9yZSBpdC4KUmV0dXJucyBmYWxzZSBpZiB0aGUgbGVuZGVyIGhhcyBubyByZWNvcmRlZCBiYWxhbmNlLgAAAAAacmVmcmVzaF9zdXBwbHlfYmFsYW5jZV90dGwAAAAAAAEAAAAAAAAABmxlbmRlcgAAAAAAEwAAAAEAAAAB",
        "AAAAAAAAAV9TZXRzIGhvdyBtYW55IEJpdGNvaW4gYmxvY2tzIGJlZm9yZSBpdHMgdGltZWxvY2sgaGVpZ2h0IGEgcG9zaXRpb24KbWF0dXJlcy4gQXBwbGllcyB0byBkZXBvc2l0cyBtYWRlIGFmdGVyIHRoZSBjaGFuZ2Ugb25seTogdGhlCmBtYXR1cml0eV9oZWlnaHRgIG9mIGFuIGV4aXN0aW5nIHBvc2l0aW9uIG5ldmVyIG1vdmVzLiBBZG1pbiBvbmx5LgpgREVGQVVMVF9CT1JST1dfVElNRUxPQ0tfTUFSR0lOX0JMT0NLU2AgKDQsMzIwKSB1cCB0byB0aGUgZGVwb3NpdAp3aW5kb3cncyBvd24gbWF4aW11bSAoMTA1LDAwMCk6IHRoZSBtYXJnaW4gY2FuIGJlIHJhaXNlZCwgbmV2ZXIKbG93ZXJlZCBiZWxvdyB0aGUgZGVmYXVsdC4AAAAAGnNldF9ib3Jyb3dfdGltZWxvY2tfbWFyZ2luAAAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAABmJsb2NrcwAAAAAABAAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAABAAAAAAAAAAAAAAADldyaXR6TGVuZEVycm9yAAAAAABBAAAAJkNvbnRyYWN0IGhhcyBhbHJlYWR5IGJlZW4gaW5pdGlhbGl6ZWQuAAAAAAASQWxyZWFkeUluaXRpYWxpemVkAAAAAAABAAAAJkNvbnRyYWN0IGhhcyBub3QgYmVlbiBpbml0aWFsaXplZCB5ZXQuAAAAAAAOTm90SW5pdGlhbGl6ZWQAAAAAAAIAAAB9Q2FsbGVyIGlzIG5vdCB0aGUgYWNjb3VudCB0aGUgZW50cnkgcG9pbnQgaXMgcmVzdHJpY3RlZCB0bzogdGhlCmFkbWluLCB0aGUgcmVsYXllciwgdGhlIGd1YXJkaWFuIG9yIHRoZSBwb3NpdGlvbidzIGRlcG9zaXRvci4AAAAAAAAMVW5hdXRob3JpemVkAAAAAwAAAD1UaGUgU1BWIHZlcmlmaWNhdGlvbiBjYWxsIHRvIHRoZSBiaXRjb2luLXNwdiBjb250cmFjdCBmYWlsZWQuAAAAAAAAFVNwdlZlcmlmaWNhdGlvbkZhaWxlZAAAAAAAAAQAAABQTm8gUDJXU0ggb3V0cHV0IG1hdGNoaW5nIHRoZSBwcm92aWRlZCBzY3JpcHRQdWJLZXkgd2FzIGZvdW5kIGluIHRoZSB0cmFuc2FjdGlvbi4AAAAOT3V0cHV0Tm90Rm91bmQAAAAAAAUAAAA1VGhlIEJUQyBkZXBvc2l0IGlzIGJlbG93IHRoZSBtaW5pbXVtIHJlcXVpcmVkIGFtb3VudC4AAAAAAAAPRGVwb3NpdFRvb1NtYWxsAAAAAAYAAAA3QSBwb3NpdGlvbiBhbHJlYWR5IGV4aXN0cyBmb3IgdGhpcyBjb2xsYXRlcmFsIG91dHBvaW50LgAAAAAVUG9zaXRpb25BbHJlYWR5RXhpc3RzAAAAAAAABwAAADRObyBwb3NpdGlvbiBmb3VuZCBmb3IgdGhlIGdpdmVuIGNvbGxhdGVyYWwgb3V0cG9pbnQuAAAAEFBvc2l0aW9uTm90Rm91bmQAAAAIAAAAVlRoZSBwb3NpdGlvbiBpcyBub3QgaW4gQWN0aXZlIHN0YXR1cyAoY2xvc2VkLCBsaXF1aWRhdGVkIG9yIHdyaXR0ZW4Kb2ZmIGFzIGRlZmF1bHRlZCkuAAAAAAARUG9zaXRpb25Ob3RBY3RpdmUAAAAAAAAJAAAAP1RoZSBib3Jyb3cgYW1vdW50IHdvdWxkIGV4Y2VlZCB0aGUgbWF4aW11bSBsb2FuLXRvLXZhbHVlIHJhdGlvLgAAAAAWRXhjZWVkc0NvbGxhdGVyYWxSYXRpbwAAAAAACgAAACZOb3QgZW5vdWdoIFVTREMgbGlxdWlkaXR5IGluIHRoZSBwb29sLgAAAAAAFUluc3VmZmljaWVudExpcXVpZGl0eQAAAAAAAAsAAAAuUmVwYXltZW50IGFtb3VudCBleGNlZWRzIHRoZSBvdXRzdGFuZGluZyBkZWJ0LgAAAAAAEFJlcGF5RXhjZWVkc0RlYnQAAAAMAAAAN1dpdGhkcmF3YWwgd291bGQgcmVkdWNlIHBvb2wgYmVsb3cgdGhlIGJvcnJvd2VkIGFtb3VudC4AAAAAEkluc3VmZmljaWVudFN1cHBseQAAAAAADQAAAHJUaGUgbG9hbiBpcyBub3QgZHVlIHlldCBhbmQgaXRzIGhlYWx0aCByYXRpbyBpcyBhdCBvciBhYm92ZSB0aGUKbGlxdWlkYXRpb24gdGhyZXNob2xkLCBzbyBpdCBjYW5ub3QgYmUgbGlxdWlkYXRlZC4AAAAAAA9Qb3NpdGlvbkhlYWx0aHkAAAAADgAAAC5BbiBpbnRlZ2VyIG92ZXJmbG93IG9yIHVuZGVyZmxvdyB3YXMgZGV0ZWN0ZWQuAAAAAAAIT3ZlcmZsb3cAAAAPAAAARFRoZSBwcm92aWRlZCBzY3JpcHRQdWJLZXkgaXMgbm90IGEgdmFsaWQgMzQtYnl0ZSBQMldTSCBzY3JpcHRQdWJLZXkuAAAAE0ludmFsaWRTY3JpcHRQdWJLZXkAAAAAEAAAALtUaGUgY29udHJhY3QgaXMgcGF1c2VkIC0gbmV3IGRlcG9zaXRzLCBib3Jyb3dzLCBhbmQgVVNEQyBzdXBwbHkgYXJlCnJlZnVzZWQuIEV4aXN0aW5nIHBvc2l0aW9ucyBjYW4gc3RpbGwgcmVwYXksIHdpdGhkcmF3LCBsaXF1aWRhdGUsIGFuZApyZWxlYXNlIEJUQzsgYSBwYXVzZSBvbmx5IGJsb2NrcyBuZXcgcmlzay10YWtpbmcuAAAAAAZQYXVzZWQAAAAAABEAAABuVGhlIG9yYWNsZSByZXR1cm5lZCBubyBwcmljZSBmb3IgQlRDL1VTRCwgb3IgaXRzIHJhdyBwcmljZSBjb252ZXJ0ZWQKdG8gYSB6ZXJvIG9yIG5lZ2F0aXZlIFVTREMtc3Ryb29wcyB2YWx1ZS4AAAAAABZPcmFjbGVQcmljZVVuYXZhaWxhYmxlAAAAAAASAAAAUFRoZSBvcmFjbGUncyBsYXN0IHByaWNlIHVwZGF0ZSBpcyBvbGRlciB0aGFuCmBvcmFjbGU6Ok1BWF9QUklDRV9TVEFMRU5FU1NfU0VDU2AuAAAAEE9yYWNsZVByaWNlU3RhbGUAAAATAAAAQGB1c2VyX3B1YmtleWAgaXMgbm90IGEgY29tcHJlc3NlZCBzZWNwMjU2azEgcHVibGljIGtleSBlbmNvZGluZy4AAAARSW52YWxpZFVzZXJQdWJrZXkAAAAAAAAUAAAAw1RoZSBzdXBwbGllZCBzY3JpcHRQdWJLZXkgaXMgbm90IHRoZSBQMldTSCBvZiB0aGUgV3JpdHogcmVkZWVtIHNjcmlwdApkZXJpdmVkIGZyb20gdGhlIHByb3RvY29sIGtleSwgYHVzZXJfcHVia2V5YCBhbmQgYHRpbWVsb2NrX2hlaWdodGAsCnNvIHRoZSBvdXRwdXQgaXMgbm90IGxvY2tlZCB1bmRlciB0aGUgcHJvdG9jb2wncyBjb250cm9sLgAAAAAUU2NyaXB0UHViS2V5TWlzbWF0Y2gAAAAVAAAAh2B0aW1lbG9ja19oZWlnaHRgIGlzIG5vdCB3aXRoaW4gdGhlIGFsbG93ZWQgd2luZG93IGFib3ZlIHRoZSBkZXBvc2l0CmJsb2NrOiB0b28gc29vbiAoYW4gaW5zdGFudCBleGl0IGZvciBhIGZyZXNoIHBvc2l0aW9uKSBvciB0b28gZmFyLgAAAAAPSW52YWxpZFRpbWVsb2NrAAAAABYAAABVVGhlIGNvbmZpZ3VyZWQgcHJvdG9jb2wgcHVibGljIGtleSBpcyBub3QgYSBjb21wcmVzc2VkIHNlY3AyNTZrMQpwdWJsaWMga2V5IGVuY29kaW5nLgAAAAAAABVJbnZhbGlkUHJvdG9jb2xQdWJrZXkAAAAAAAAXAAAAXlRoZSBib3Jyb3cgd291bGQgdGFrZSB0aGUgcG9vbCBwYXN0IGl0cyB0b3RhbCBleHBvc3VyZSBjYXAgKHNlZSBgQ29uZmlnOjptYXhfdG90YWxfYm9ycm93ZWRgKS4AAAAAABNFeHBvc3VyZUNhcEV4Y2VlZGVkAAAAABgAAACIYGtleV9zaWdgIGlzIG5vdCBhIEJpdGNvaW4gc2lnbmVkIG1lc3NhZ2UgYnkgYHVzZXJfcHVia2V5YCBvdmVyIHRoaXMKY29udHJhY3QsIHRoZSBkZXBvc2l0b3IgYW5kIHRoZSBkZXBvc2l0IHR4aWQgKEdIU0EtODYyZy03MzlxLXg2aDgpLgAAAA9JbnZhbGlkS2V5UHJvb2YAAAAAGQAAAG1UaGUgYW1vdW50IGlzIHRvbyBzbWFsbCB0byBtaW50IG9yIGJ1cm4gYSBzaW5nbGUgc2NhbGVkIHVuaXQgYXQgdGhlCmN1cnJlbnQgc3VwcGx5IGluZGV4LCBvciBpcyBub3QgcG9zaXRpdmUuAAAAAAAAD1plcm9TaGFyZUFtb3VudAAAAAAaAAAAhUEgY29uc3RydWN0b3IgYG1pbl9jb25maXJtYXRpb25zYCBpcyAwIG9yIGFib3ZlCmBNQVhfTUlOX0NPTkZJUk1BVElPTlNgLCBvciBgbWluX2RlcG9zaXRfc2F0b3NoaXNgIGlzIGJlbG93CmBNSU5fREVQT1NJVF9GTE9PUl9TQVRTYC4AAAAAAAAUSW52YWxpZERlcG9zaXRQYXJhbXMAAAAbAAAAcEEgY29uc3RydWN0b3Igb3IgYHNldF9lbnRyeV90dGxgIGBlbnRyeV90dGxfbGVkZ2Vyc2AgaXMgb3V0c2lkZQpgTUlOX0VOVFJZX1RUTF9MRURHRVJTLi49TUFYX0VOVFJZX1RUTF9MRURHRVJTYC4AAAAPSW52YWxpZEVudHJ5VHRsAAAAABwAAACsYHVzZXJfcHVia2V5YCBlcXVhbHMgdGhlIHByb3RvY29sJ3MgY28tc2lnbmluZyBrZXkuIEV2ZXJ5IGtleSBpbiB0aGUKV3JpdHogc2NyaXB0IG11c3QgYmUgZGlzdGluY3QsIG9yIHRoZSBob2xkZXIgb2YgdGhhdCBvbmUga2V5IGNvdWxkCmNvbXBsZXRlIHRoZSBjb29wZXJhdGl2ZSBwYXRoIGFsb25lLgAAABRVc2VyS2V5SXNQcm90b2NvbEtleQAAAB0AAACyVGhlIGBiaXRjb2luLXNwdmAgdGlwIGhhcyByZWFjaGVkIHRoZSBwb3NpdGlvbidzIGBtYXR1cml0eV9oZWlnaHRgCig0LDMyMCBibG9ja3MgYmVmb3JlIGl0cyB0aW1lbG9jayBoZWlnaHQgYnkgZGVmYXVsdCksIHNvIG5vdCBlbm91Z2gKdGltZSBpcyBsZWZ0IGJlZm9yZSB0aGUgdGltZWxvY2sgdG8gYm9ycm93LgAAAAAAD1RpbWVsb2NrVG9vU29vbgAAAAAeAAABDFRoZSBjdXJyZW50IEJpdGNvaW4gaGVpZ2h0IGlzIG5vdCBrbm93biB3ZWxsIGVub3VnaCB0byBtZWFzdXJlIGEKdGltZWxvY2sgYWdhaW5zdDogYGJpdGNvaW4tc3B2YCBoYXMgbm8gdGlwIHlldCwgb3IsIGZvciBgYm9ycm93YCBhbmQKYGxpcXVpZGF0ZWAsIGl0cyB0aXAgaGVhZGVyIGlzIG9sZGVyIHRoYW4gYG1heF90aXBfYWdlX3NlY3NgLCBvciwgZm9yCmB3cml0ZV9vZmZgLCBhIGNoYWluIHN3aXRjaCBpcyBzdGlsbCByZXdyaXRpbmcgaXRzIGhlaWdodCBpbmRleC4AAAAPU3RhbGVCaXRjb2luVGlwAAAAAB8AAADYRmV3ZXIgdGhhbiBgTElRVUlEQVRJT05fQ1VUT0ZGX0JMT0NLU2AgKDI4OCkgYmxvY2tzIHJlbWFpbiBiZXR3ZWVuIHRoZQpgYml0Y29pbi1zcHZgIHRpcCBhbmQgdGhlIHBvc2l0aW9uJ3MgdGltZWxvY2sgaGVpZ2h0LCBzbyB0aGUKYm9ycm93ZXIncyB1bmlsYXRlcmFsIGV4aXQgaXMgYWJvdXQgdG8gb3BlbiBhbmQgYSBsaXF1aWRhdGlvbiBpcyBubwpsb25nZXIgYWNjZXB0ZWQuAAAAF0xpcXVpZGF0aW9uV2luZG93Q2xvc2VkAAAAACAAAABXQSBgc2V0X2JvcnJvd190aW1lbG9ja19tYXJnaW5gIG9yIGBzZXRfbWF4X3RpcF9hZ2VgIHZhbHVlIGlzIG91dHNpZGUKaXRzIGFsbG93ZWQgcmFuZ2UuAAAAABVJbnZhbGlkVGltZWxvY2tQYXJhbXMAAAAAAAAhAAAATlRoZSBgcmVwYXlgIGFtb3VudCBpcyBuZWdhdGl2ZSwgb3IgaXMgemVybyB3aGlsZSB0aGUgcG9zaXRpb24gc3RpbGwKb3dlcyBkZWJ0LgAAAAAAEkludmFsaWRSZXBheUFtb3VudAAAAAAAIgAAAH9BIHplcm8tYW1vdW50IGByZXBheWAsIHdoaWNoIGNsb3NlcyBhIHBvc2l0aW9uIHRoYXQgb3dlcyBub3RoaW5nLCB3YXMKY2FsbGVkIGJ5IGFuIGFjY291bnQgb3RoZXIgdGhhbiB0aGUgcG9zaXRpb24ncyBkZXBvc2l0b3IuAAAAABBOb3RQb3NpdGlvbk93bmVyAAAAIwAAAChUaGUgYGJvcnJvd2AgYW1vdW50IGlzIHplcm8gb3IgbmVnYXRpdmUuAAAAE0ludmFsaWRCb3Jyb3dBbW91bnQAAAAAJAAAAEZgbGlxdWlkYXRlYCB3YXMgY2FsbGVkIGJ5IGFuIGFjY291bnQgb3RoZXIgdGhhbiB0aGUgcmVnaXN0ZXJlZCBrZWVwZXIuAAAAAAAJTm90S2VlcGVyAAAAAAAAJQAAADxUaGUgcG9zaXRpb24gb3dlcyBub3RoaW5nLCBzbyB0aGVyZSBpcyBub3RoaW5nIHRvIGxpcXVpZGF0ZS4AAAASTm90aGluZ1RvTGlxdWlkYXRlAAAAAAAmAAAAJ1RoZSBwb3NpdGlvbiBoYXMgbm8gbGlxdWlkYXRpb24gZXNjcm93LgAAAAAORXNjcm93Tm90Rm91bmQAAAAAACcAAAArVGhlIGVzY3JvdyB3YXMgYWxyZWFkeSBzZXR0bGVkIG9yIHJlZnVuZGVkLgAAAAANRXNjcm93Tm90T3BlbgAAAAAAACgAAABHVGhlIHByb3ZlbiBCaXRjb2luIHRyYW5zYWN0aW9uIGlzIG5vdCB0aGUgcnVuZyBzZWxlY3RlZCBhdCBsaXF1aWRhdGlvbi4AAAAAFFNldHRsZW1lbnRUeE1pc21hdGNoAAAAKQAAADFUaGUga2VlcGVyIHdvdWxkIHBheSBtb3JlIHRoYW4gaXRzIGBtYXhfdXNkY19pbmAuAAAAAAAAEFNsaXBwYWdlRXhjZWVkZWQAAAAqAAAARGByZWZ1bmRfbGlxdWlkYXRpb25gIHdhcyBjYWxsZWQgYmVmb3JlIHRoZSBlc2Nyb3cncyBkZWFkbGluZSBoZWlnaHQuAAAAHFNldHRsZW1lbnREZWFkbGluZU5vdFJlYWNoZWQAAAArAAAASFRoZSBzZWxlY3RlZCBydW5nIGlzIGNvLXNpZ25lZCwgc28gdGhlIGVzY3JvdyBjYW4gbm8gbG9uZ2VyIGJlIHJlZnVuZGVkLgAAAAxSdW5nQ29zaWduZWQAAAAsAAAAU1RoZSBjb25zdHJ1Y3RvciBga2VlcGVyX3NjcmlwdF9wdWJrZXlgIGlzIG5vdCBhIFAyV1BLSCwgUDJXU0ggb3IgUDJUUgpzY3JpcHRQdWJLZXkuAAAAABNJbnZhbGlkS2VlcGVyU2NyaXB0AAAAAC0AAAAiVGhlIHBvc2l0aW9uIGhhcyBubyBzdG9yZWQgbGFkZGVyLgAAAAAADUxhZGRlck1pc3NpbmcAAAAAAAA8AAAAMVRoZSBsYWRkZXIgZG9lcyBub3QgY2Fycnkgb25lIHNpZ25hdHVyZSBwZXIgcnVuZy4AAAAAAAAMTGFkZGVyTGVuZ3RoAAAAPQAAAENBIGxhZGRlciBzaWduYXR1cmUgZG9lcyBub3QgcmVjb3ZlciB0byB0aGUgZGVwb3NpdG9yJ3MgQml0Y29pbiBrZXkuAAAAABZMYWRkZXJTaWduYXR1cmVJbnZhbGlkAAAAAAA+AAAALEEgbGFkZGVyIG9yIGNvLXNpZ25hdHVyZSBoYXMgYSBoaWdoIFMgdmFsdWUuAAAAFExhZGRlclNpZ25hdHVyZUhpZ2hTAAAAPwAAAEZUaGUgY29sbGF0ZXJhbCBpcyB0b28gc21hbGwgZm9yIHRoZSBydW5ncyB0byBiZSBzdGFuZGFyZCB0cmFuc2FjdGlvbnMuAAAAAAAUTGFkZGVyQW1vdW50VG9vU21hbGwAAABAAAAAPlRoZSBib3Jyb3dlcidzIHBheW91dCBzY3JpcHQgaXMgbm90IGEgc3VwcG9ydGVkIG91dHB1dCBzY3JpcHQuAAAAAAATSW52YWxpZFBheW91dFNjcmlwdAAAAABBAAAAQE1vcmUgdGhhbiBvbmUgb3V0cHV0IG9mIHRoZSB0cmFuc2FjdGlvbiBwYXlzIHRoZSBkZXBvc2l0IHNjcmlwdC4AAAAUVmF1bHRPdXRwdXRBbWJpZ3VvdXMAAABCAAAAO1RoZSBwb3NpdGlvbiBoYXMgbm8gb3BlbiBsaXF1aWRhdGlvbiBlc2Nyb3cgdG8gY28tc2lnbiBmb3IuAAAAABNDb3NpZ25UYXJnZXROb3RPcGVuAAAAAEMAAAA7VGhlIGNvLXNpZ25hdHVyZSBpcyBmb3IgYSBydW5nIG90aGVyIHRoYW4gdGhlIHNlbGVjdGVkIG9uZS4AAAAAD1J1bmdOb3RTZWxlY3RlZAAAAABEAAAANlRoZSBjby1zaWduYXR1cmUgZG9lcyBub3QgcmVjb3ZlciB0byB0aGUgcHJvdG9jb2wga2V5LgAAAAAAEkNvc2lnbmF0dXJlSW52YWxpZAAAAAAARQAAAC1UaGUgc2VsZWN0ZWQgcnVuZyBhbHJlYWR5IGhhcyBhIGNvLXNpZ25hdHVyZS4AAAAAAAAPQWxyZWFkeUNvc2lnbmVkAAAAAEYAAACOYHB1Ymxpc2hfcmVsZWFzZV9wc2J0YCB3YXMgY2FsbGVkIGZvciBhIHBvc2l0aW9uIHRoYXQgaXMgbm90CmBDbG9zZWRgOiBpdCBzdGlsbCBvd2VzIGRlYnQsIHdhcyBuZXZlciBjbG9zZWQsIG9yIHdhcyBsaXF1aWRhdGVkIG9yCndyaXR0ZW4gb2ZmLgAAAAAAEVBvc2l0aW9uTm90Q2xvc2VkAAAAAAAAUAAAALpgcHVibGlzaF9yZWxlYXNlX3BzYnRgIHdhcyBjYWxsZWQgd2l0aCBhIFBTQlQgdGhhdCBkaWZmZXJzIGZyb20gdGhlCnJlbGVhc2UgYWxyZWFkeSBzdG9yZWQgZm9yIHRoZSBwb3NpdGlvbi4gQSBzdG9yZWQgcmVsZWFzZSBpcyBuZXZlcgpyZXBsYWNlZDsgcHVibGlzaGluZyB0aGUgc2FtZSBieXRlcyBhZ2FpbiBzdWNjZWVkcy4AAAAAABdSZWxlYXNlQWxyZWFkeVB1Ymxpc2hlZAAAAABRAAAAxWBib3Jyb3dgIHdhcyByZWZ1c2VkIGJlY2F1c2UgdGhlIGBiaXRjb2luLXNwdmAgdGlwIGxhc3QgY2hhbmdlZCBtb3JlCnRoYW4gYG1heF90aXBfYWdlX3NlY3NgIG9mIGxlZGdlciB0aW1lIGFnbzogdGhlIGxpZ2h0IGNsaWVudCBoYXMKc3RvcHBlZCByZWNlaXZpbmcgaGVhZGVycywgd2hhdGV2ZXIgdGltZSBpdHMgdGlwIGhlYWRlciBjbGFpbXMuAAAAAAAAFEJpdGNvaW5UaXBOb3RVcGRhdGVkAAAAUgAAAMtgd3JpdGVfb2ZmYCB3YXMgcmVmdXNlZCBiZWNhdXNlIHRoZSBwb3NpdGlvbiBpcyBub3QgaW4gZGVmYXVsdDogaXQKb3dlcyBub3RoaW5nLCBvciB0aGUgYGJpdGNvaW4tc3B2YCB0aXAgaXMgc3RpbGwgbW9yZSB0aGFuIDI4NyBibG9ja3MKYmVsb3cgaXRzIHRpbWVsb2NrIGhlaWdodCwgc28gaXQgY2FuIHN0aWxsIGJlIHJlcGFpZCBvciBsaXF1aWRhdGVkLgAAAAAMTm90RGVmYXVsdGVkAAAAUwAAARpgc3VwcGx5X3VzZGNgIG9yIGBib3Jyb3dgIHdhcyByZWZ1c2VkIGJlY2F1c2Ugd3JpdHRlbi1vZmYgZGVidCBoYXMKaW1wYWlyZWQgdGhlIHBvb2w6IHRoZSBzdXBwbHkgaW5kZXggaXMgYmVsb3cgb25lIHRlbnRoIG9mIGl0cyBzdGFydGluZwp2YWx1ZSwgb3Igc29tZSBsb3NzIGV4Y2VlZGVkIHdoYXQgdGhlIHJlc2VydmUgYW5kIHRoZSBsZW5kZXJzIGNvdWxkCmFic29yYi4gUmVwYXksIHdpdGhkcmF3LCBsaXF1aWRhdGUsIHdyaXRlLW9mZiBhbmQgYGNvdmVyX2xvc3NgIGtlZXAKd29ya2luZy4AAAAAAAxQb29sSW1wYWlyZWQAAABUAAAALFRoZSBgY292ZXJfbG9zc2AgYW1vdW50IGlzIHplcm8gb3IgbmVnYXRpdmUuAAAAEkludmFsaWRDb3ZlckFtb3VudAAAAAAAVQAAAJRgY292ZXJfbG9zc2Agd2FzIHJlZnVzZWQgYmVjYXVzZSB0aGUgcG9vbCBpcyBub3QgaW1wYWlyZWQ6IGl0IGFjY2VwdHMKbmV3IHN1cHBseSwgc28gYSBjb3ZlciBjb3VsZCBiZSBzaGFyZWQgd2l0aCBsZW5kZXJzIHdobyBqb2luZWQgYWZ0ZXIKdGhlIGxvc3MuAAAAD1Bvb2xOb3RJbXBhaXJlZAAAAABWAAAAhGBjb3Zlcl9sb3NzYCB3YXMgcmVmdXNlZCBiZWNhdXNlIHRoZSBwb29sIGlzIGltcGFpcmVkIGJ1dCBpdHMgbmVlZAppcyB6ZXJvOiBubyBsZW5kZXIgaG9sZHMgYSBjbGFpbSBvbiBpdCBhbmQgbm8gbG9zcyBpcyB1bmFic29yYmVkLgAAAA5Ob3RoaW5nVG9Db3ZlcgAAAAAAVwAAAMBgY292ZXJfbG9zc2Agd2FzIHJlZnVzZWQgYmVjYXVzZSBgYW1vdW50YCBpcyBsZXNzIHRoYW4gdGhlIHdob2xlCm5lZWQgKGBnZXRfcmVjb3ZlcnlfbmVlZGApLiBBIGNvdmVyIHBheXMgdGhlIHdob2xlIG5lZWQgb3IgaXMKcmVmdXNlZDsgcGF5ZXJzIHdobyB3YW50IHRvIHNoYXJlIGEgY292ZXIgcG9vbCB0aGVpciBmdW5kcyBmaXJzdC4AAAAOQ292ZXJCZWxvd05lZWQAAAAAAFg=",
        "AAAAAQAAAAAAAAAAAAAABkVzY3JvdwAAAAAADQAAAAAAAAAPZGVhZGxpbmVfaGVpZ2h0AAAAAAQAAAAAAAAABGRlYnQAAAALAAAAAAAAAAZrZWVwZXIAAAAAABMAAAAAAAAAC2tlZXBlcl9wYXlzAAAAAAsAAAAAAAAAC2tlZXBlcl9zYXRzAAAAAAYAAAAAAAAACm9wZW5lZF90aXAAAAAAAAQAAAAAAAAACW92ZXJzaG9vdAAAAAAAAAsAAAAAAAAABXByaWNlAAAAAAAACwAAAAAAAAAEcnVuZwAAAAQAAAAAAAAACXJ1bmdfdHhpZAAAAAAAA+4AAAAgAAAAAAAAAAlzaG9ydGZhbGwAAAAAAAALAAAAAAAAAAZzdGF0dXMAAAAAB9AAAAAMRXNjcm93U3RhdHVzAAAAAAAAAAd0cmlnZ2VyAAAAB9AAAAASTGlxdWlkYXRpb25UcmlnZ2VyAAA=",
        "AAAAAQAAAOpBIHNpbmdsZSBCVEMtY29sbGF0ZXJhbGl6ZWQgbGVuZGluZyBwb3NpdGlvbi4KClN0b3JlZCBpbiBwZXItZW50cnkgcGVyc2lzdGVudCBzdG9yYWdlIGtleWVkIGJ5IHRoZSBjb2xsYXRlcmFsIG91dHBvaW50LgpOZXZlciBzdG9yZWQgaW4gYSBncm93aW5nIGNvbGxlY3Rpb24gb24gdGhlIGluc3RhbmNlIC0gc2VlIENlcnRpSyB3YXJuaW5nCmFib3V0IHVuYm91bmRlZCBpbnN0YW5jZSBzdG9yYWdlIGdyb3d0aC4AAAAAAAAAAAAIUG9zaXRpb24AAAAMAAAARFNhdG9zaGlzIGxvY2tlZCBpbiB0aGUgUDJXU0ggb3V0cHV0IC0gdmVyaWZpZWQgb24tY2hhaW4gZnJvbSByYXdfdHguAAAADGJ0Y19zYXRvc2hpcwAAAAYAAABFQml0Y29pbiB0cmFuc2FjdGlvbiBJRCAoMzIgYnl0ZXMsIGludGVybmFsL2xpdHRsZS1lbmRpYW4gYnl0ZSBvcmRlcikuAAAAAAAACGJ0Y190eGlkAAAD7gAAACAAAAAtSW5kZXggb2YgdGhlIGNvbGxhdGVyYWwgb3V0cHV0IGluIGBidGNfdHhpZGAuAAAAAAAAD2NvbGxhdGVyYWxfdm91dAAAAAAEAAAAhGBQcm90b2NvbFN0YXRlOjpib3Jyb3dfaW5kZXhgIHdoZW4gYHVzZGNfZGVidGAgd2FzIGxhc3QgYnJvdWdodCB1cCB0bwpkYXRlLiBDdXJyZW50IGRlYnQgaXMgYHVzZGNfZGVidCAqIGJvcnJvd19pbmRleCAvIGRlYnRfaW5kZXhgLgAAAApkZWJ0X2luZGV4AAAAAAALAAAAQ1RoZSBkZXBvc2l0b3IncyBTdGVsbGFyIGFkZHJlc3MgKG11c3QgcmVwYXkgdG8gY2xvc2UgdGhlIHBvc2l0aW9uKS4AAAAACWRlcG9zaXRvcgAAAAAAABMAAAA8U3RlbGxhciBsZWRnZXIgc2VxdWVuY2UgbnVtYmVyIGF0IHRoZSBsYXN0IGludGVyZXN0IGFjY3J1YWwuAAAAEmxhc3RfdXBkYXRlX2xlZGdlcgAAAAAABAAAAQ9CaXRjb2luIGhlaWdodCBhdCB3aGljaCB0aGUgbG9hbiBpcyBkdWU6IGB0aW1lbG9ja19oZWlnaHRgIG1pbnVzIHRoZQpgYm9ycm93X3RpbWVsb2NrX21hcmdpbl9ibG9ja3NgIGluIGZvcmNlIGF0IHRoZSBkZXBvc2l0LCBvciB6ZXJvIGlmCnRoZSBtYXJnaW4gaXMgbGFyZ2VyLiBOZXZlciBjaGFuZ2VzOyBmcm9tIHRoaXMgaGVpZ2h0IG9uIGBib3Jyb3dgIGlzCnJlZnVzZWQgYW5kIGFuIHVucGFpZCBsb2FuIGNhbiBiZSBsaXF1aWRhdGVkIHdoYXRldmVyIGl0cyBoZWFsdGguAAAAAA9tYXR1cml0eV9oZWlnaHQAAAAABAAAAI9UaGUgMzQtYnl0ZSBQMldTSCBzY3JpcHRQdWJLZXkgKE9QXzAgKyAzMi1ieXRlIHNjcmlwdCBoYXNoKSBvZiB0aGlzIGRlcG9zaXQuClVzZWQgYnkgdGhlIGJhY2tlbmQgdG8gaWRlbnRpZnkgd2hpY2ggVVRYTyB0byBjby1zaWduIGZvciByZWxlYXNlLgAAAAATcDJ3c2hfc2NyaXB0X3B1YmtleQAAAAAOAAAAAAAAAAZzdGF0dXMAAAAAB9AAAAAOUG9zaXRpb25TdGF0dXMAAAAAAEJBYnNvbHV0ZSBCaXRjb2luIGJsb2NrIGhlaWdodCBmb3IgdGhlIENMVFYgZW1lcmdlbmN5IGVzY2FwZSBoYXRjaC4AAAAAAA90aW1lbG9ja19oZWlnaHQAAAAABAAAAGFPdXRzdGFuZGluZyBVU0RDIGRlYnQgaW4gc3Ryb29wcyAoMSBVU0RDID0gMTBfMDAwXzAwMCBzdHJvb3BzKS4KR3Jvd3Mgd2l0aCBlYWNoIGludGVyZXN0IGFjY3J1YWwuAAAAAAAACXVzZGNfZGVidAAAAAAAAAsAAAGgVGhlIGRlcG9zaXRvcidzIDMzLWJ5dGUgY29tcHJlc3NlZCBCaXRjb2luIHB1YmxpYyBrZXkuCkFscmVhZHkgcHVibGljIGluZm9ybWF0aW9uIC0gaXQncyByZXZlYWxlZCB0aGUgbW9tZW50IGVpdGhlcgpzcGVuZGluZyBwYXRoIGlzIHVzZWQgLSBzbyBzdG9yaW5nIGl0IHBsYWludGV4dCBpcyBub3QgYSBuZXcgcHJpdmFjeQpsZWFrLiBMZXRzIHRoZSBhdXRvLWNvc2lnbiByZWxheWVyIHdhdGNoZXIgcmVjb25zdHJ1Y3QgdGhlIHJlZGVlbQpzY3JpcHQgYW5kIHRoZSB1c2VyJ3MgZGVmYXVsdCByZXR1cm4gYWRkcmVzcyAoYSBQMldQS0ggYWRkcmVzcwpkZXJpdmVkIGZyb20gdGhpcyBrZXkpIGZyb20gb24tY2hhaW4gc3RhdGUgYWxvbmUsIHdpdGhvdXQgYSBzZXBhcmF0ZQpvZmYtY2hhaW4gInJldHVybiBhZGRyZXNzIiBzdG9yZS4AAAALdXNlcl9wdWJrZXkAAAAD7gAAACE=",
        "AAAAAQAAACVUaGUgcmVnaXN0ZXJlZCBrZWVwZXIgKGBnZXRfa2VlcGVyYCkuAAAAAAAAAAAAAApLZWVwZXJJbmZvAAAAAAACAAAAIFN0ZWxsYXIgYWRkcmVzcyB0aGF0IGxpcXVpZGF0ZXMuAAAAB2FkZHJlc3MAAAAAEwAAADlCaXRjb2luIG91dHB1dCBzY3JpcHQgdGhhdCByZWNlaXZlcyB0aGUga2VlcGVyJ3MgcGF5bWVudC4AAAAAAAANc2NyaXB0X3B1YmtleQAAAAAAAA4=",
        "AAAAAQAAAAAAAAAAAAAACkxhZGRlclZpZXcAAAAAAAYAAAAAAAAAD2NvbGxhdGVyYWxfc2F0cwAAAAAGAAAAAAAAAA9jb2xsYXRlcmFsX3ZvdXQAAAAABAAAAAAAAAAKa2VlcGVyX3NwawAAAAAADgAAAAAAAAAKcGF5b3V0X3NwawAAAAAADgAAAAAAAAAKcnVuZ190eGlkcwAAAAAD6gAAA+4AAAAgAAAAAAAAAARzaWdzAAAD6gAAA+4AAABB",
        "AAAAAQAAAFVQb29sIHRvdGFscyBwcm9qZWN0ZWQgdG8gdGhlIGN1cnJlbnQgbGVkZ2VyIChgZ2V0X3Bvb2xfdG90YWxzYCksIGFsbCBpbgpVU0RDIHN0cm9vcHMuAAAAAAAAAAAAAApQb29sVG90YWxzAAAAAAAFAAAAc0xpcXVpZGl0eSBhIGxlbmRlciBjb3VsZCB3aXRoZHJhdyBvciBhIGJvcnJvd2VyIGRyYXcgbm93OgpgdG90YWxfc3VwcGx5X2Fzc2V0cyAtIHRvdGFsX2JvcnJvd2VkYCwgbmV2ZXIgYmVsb3cgemVyby4AAAAACWF2YWlsYWJsZQAAAAAAAAsAAAAmRGVidCBvZiBldmVyeSBvcGVuIGxpcXVpZGF0aW9uIGVzY3Jvdy4AAAAAABNwZW5kaW5nX2xpcXVpZGF0aW9uAAAAAAsAAAAlVGhlIHByb3RvY29sJ3Mgc2hhcmUgb2YgdGhlIGludGVyZXN0LgAAAAAAAAxyZXNlcnZlX3VzZGMAAAALAAAAJE91dHN0YW5kaW5nIGRlYnQsIGludGVyZXN0IGluY2x1ZGVkLgAAAA50b3RhbF9ib3Jyb3dlZAAAAAAACwAAADhVU0RDIHRoZSBsZW5kZXJzIGhvbGQgY2xhaW0gdG8sIHByaW5jaXBhbCBwbHVzIGludGVyZXN0LgAAABN0b3RhbF9zdXBwbHlfYXNzZXRzAAAAAAs=",
        "AAAAAgAAAAAAAAAAAAAADEVzY3Jvd1N0YXR1cwAAAAMAAAAAAAAAAAAAAARPcGVuAAAAAAAAAAAAAAAHU2V0dGxlZAAAAAAAAAAAAAAAAAhSZWZ1bmRlZA==",
        "AAAAAQAAAFBHbG9iYWwgcHJvdG9jb2wgYWNjb3VudGluZy4KCkEgc2luZ2xlIGluc3RhbmNlIHN0b3JlZCB1bmRlciBgRGF0YUtleTo6UHJvdG9jb2xgLgAAAAAAAAANUHJvdG9jb2xTdGF0ZQAAAAAAAAkAAAEgQ3VtdWxhdGl2ZSBib3Jyb3cgaW5kZXgsIHNjYWxlZCBieSBgcmF0ZXM6OklOREVYX09ORWAuIEl0IGdyb3dzIGF0IHRoZQpib3Jyb3cgcmF0ZSBpbiBmb3JjZSBvdmVyIGVhY2ggaW50ZXJ2YWwgYW5kIGlzIGJyb3VnaHQgdXAgdG8gZGF0ZQpiZWZvcmUgYW55dGhpbmcgY2hhbmdlcyB1dGlsaXphdGlvbiwgc28gYSBwYXN0IGludGVydmFsIGlzIGFsd2F5cwpwcmljZWQgYXQgdGhlIHJhdGUgdGhhdCBhcHBsaWVkIGR1cmluZyBpdCAoR0hTQS1jOWdnLWM0NzYtOXZjOCwKR0hTQS1mcmo1LTV3bXYtd3ZtMykuAAAADGJvcnJvd19pbmRleAAAAAsAAAA1TGVkZ2VyIGBib3Jyb3dfaW5kZXhgIHdhcyBsYXN0IGJyb3VnaHQgdXAgdG8gZGF0ZSBhdC4AAAAAAAAMaW5kZXhfbGVkZ2VyAAAABAAAAg5UaGUgc3VwcGx5IGluZGV4IGp1c3QgYmVmb3JlIHRoZSBsb3NzIHRoYXQgaW1wYWlyZWQgdGhlIHBvb2w6IHRoZQptb3N0IGEgYGNvdmVyX2xvc3NgIGNhbiByZXN0b3JlIHRoZSBpbmRleCB0bywgc28gYSBjb3ZlciBuZXZlciBsaWZ0cwphIGxlbmRlciBhYm92ZSB0aGUgdmFsdWUgdGhleSBoZWxkIGJlZm9yZSB0aGF0IGxvc3MuIGAwYCB3aGVuIG5vCnJlY292ZXJ5IGlzIG9wZW4uIFNldCBieSBgbG9zczo6YWJzb3JiX2xvc3NgIHdoZW4gYSBsb3NzIG1vdmVzIHRoZQpwb29sIGZyb20gbm90IGltcGFpcmVkIHRvIGltcGFpcmVkLCBrZXB0IGJ5IGxhdGVyIGxvc3NlcyB3aGlsZSBpdApzdGF5cyBpbXBhaXJlZCwgYW5kIGNsZWFyZWQgb25jZSB0aGUgcG9vbCBpcyBubyBsb25nZXIgaW1wYWlyZWQ6CmJ5IHRoZSBjb3ZlciB0aGF0IHJlcGFpcnMgaXQsIG9yIGJ5IHRoZSBmaXJzdCBhY2NydWFsIGFmdGVyIGludGVyZXN0CmxpZnRzIHRoZSBpbmRleCBiYWNrIHRvIG9uZSB0ZW50aCwgd2hpY2ggZW5kcyB0aGUgcmVjb3ZlcnkuAAAAAAAOcmVjb3ZlcnlfaW5kZXgAAAAAAAsAAAFMUHJvdG9jb2wgcmVzZXJ2ZSBpbiBVU0RDIChzdHJvb3BzKTogdGhlIHNoYXJlIG9mIGFjY3J1ZWQgaW50ZXJlc3Qga2VwdApiYWNrIGZyb20gbGVuZGVycyAoYFBST1RPQ09MX0ZFRV9CUGApLiBQYXlzIHRoZSBrZWVwZXIncyBsaXF1aWRhdGlvbgpib251cywgc28gdGhlIGJvbnVzIG5ldmVyIGNvbWVzIGZyb20gQlRDIGFuZCBuZXZlciBmcm9tIGxlbmRlciBwcmluY2lwYWwKYmV5b25kIHRoaXMgcmVzZXJ2ZSAoR0hTQS01cnhwLTdmOWctcjY2eCwgIzE5MykuCkl0IGlzIGFsc28gdGhlIGZpcnN0IHRvIGFic29yYiBhIHdyaXR0ZW4tb2ZmIGRlYnQsIGJlZm9yZSB0aGUgbGVuZGVycy4AAAAMcmVzZXJ2ZV91c2RjAAAACwAAARRDdW11bGF0aXZlIHN1cHBseSBpbmRleCwgc2NhbGVkIGJ5IGByYXRlczo6SU5ERVhfT05FYC4gR3Jvd3MgYnkgdGhlCmxlbmRlcnMnIDg1JSBzaGFyZSBvZiB0aGUgaW50ZXJlc3QgZWFjaCBhY2NydWFsIGFkZHMgdG8KYHRvdGFsX2JvcnJvd2VkYCwgYW5kIGZhbGxzIHdoZW4gYSBsb3NzIGV4Y2VlZHMgdGhlIHJlc2VydmUKKGBsb3NzOjphYnNvcmJfbG9zc2ApLCBzbyBhIGxlbmRlcidzIGJhbGFuY2UgY2FuIGdvIGRvd24uIFRoZQpjb3VudGVycGFydCBvZiBgYm9ycm93X2luZGV4YC4AAAAMc3VwcGx5X2luZGV4AAAACwAAAH9Ub3RhbCBvdXRzdGFuZGluZyBVU0RDIGRlYnQgYWNyb3NzIGFsbCBhY3RpdmUgcG9zaXRpb25zIChpbiBzdHJvb3BzKS4KVXBkYXRlZCBvbiBldmVyeSBib3Jyb3csIHJlcGF5LCBhY2NydWFsLCBhbmQgbGlxdWlkYXRpb24uAAAAAA50b3RhbF9ib3Jyb3dlZAAAAAAACwAAADFTdW0gb2YgdGhlIGRlYnQgb2YgZXZlcnkgb3BlbiBsaXF1aWRhdGlvbiBlc2Nyb3cuAAAAAAAAGXRvdGFsX3BlbmRpbmdfbGlxdWlkYXRpb24AAAAAAAALAAAA+FN1bSBvZiBldmVyeSBsZW5kZXIncyBzY2FsZWQgYmFsYW5jZS4gQSBsZW5kZXIncyBVU0RDIHZhbHVlIGlzCmBzY2FsZWQgKiBzdXBwbHlfaW5kZXggLyBJTkRFWF9PTkVgLCBzbyBpbnRlcmVzdCByZWFjaGVzIGxlbmRlcnMgYnkKZ3Jvd2luZyBgc3VwcGx5X2luZGV4YCwgbmV2ZXIgYnkgdG91Y2hpbmcgYSBwZXItbGVuZGVyIGVudHJ5LiBVc2UKYHRvdGFsX3N1cHBseV9hc3NldHNgIGZvciB0aGUgcG9vbCdzIHN1cHBsaWVkIFVTREMuAAAAE3RvdGFsX3NjYWxlZF9zdXBwbHkAAAAACwAAAQNXcml0dGVuLW9mZiBkZWJ0LCBpbiBVU0RDIHN0cm9vcHMsIHRoYXQgbmVpdGhlciB0aGUgcmVzZXJ2ZSBub3IgdGhlCmxlbmRlcnMnIGFzc2V0cyBjb3VsZCBhYnNvcmIuIFdoaWxlIGl0IGlzIG5vbi16ZXJvIHRoZSBwb29sIHJlZnVzZXMKbmV3IHN1cHBseSBhbmQgbmV3IGJvcnJvd3MgKGBQb29sSW1wYWlyZWRgKS4gVGhlcmUgaXMgbm8gYWRtaW4KdW5mcmVlemU6IG9ubHkgYGNvdmVyX2xvc3NgLCB3aGljaCBwYXlzIGl0IGZpcnN0LCBsb3dlcnMgaXQuAAAAAA91bmFic29yYmVkX2xvc3MAAAAACw==",
        "AAAAAgAAABpQb3NpdGlvbiBsaWZlY3ljbGUgc3RhdGVzLgAAAAAAAAAAAA5Qb3NpdGlvblN0YXR1cwAAAAAABQAAAAAAAAAAAAAABkFjdGl2ZQAAAAAAAAAAAEpMb2FuIGZ1bGx5IHJlcGFpZDsgcHJvdG9jb2wgY28tc2lnbmF0dXJlIGZvciBCVEMgcmVsZWFzZSBoYXMgYmVlbiBlbWl0dGVkLgAAAAAABkNsb3NlZAAAAAAAAAAAAFdVbnBhaWQgYXQgaXRzIG1hdHVyaXR5LCBvciB1bmRlcmNvbGxhdGVyYWxpemVkIGJlZm9yZSBpdCwgYW5kCmxpcXVpZGF0ZWQgYnkgdGhlIGtlZXBlci4AAAAACkxpcXVpZGF0ZWQAAAAAAAAAAABmVGhlIGtlZXBlcidzIFVTREMgaXMgaW4gZXNjcm93IHVudGlsIHRoZSBzZWxlY3RlZCBydW5nIGlzIHByb3ZlbiBvbgpCaXRjb2luIG9yIHRoZSBlc2Nyb3cgaXMgcmVmdW5kZWQuAAAAAAALTGlxdWlkYXRpbmcAAAAAAAAAAYBUaGUgbG9hbiB3YXMgbm90IHJlcGFpZCB3aGlsZSBpdCBjb3VsZCBzdGlsbCBiZSBsaXF1aWRhdGVkOiB0aGUKQml0Y29pbiB0aXAgcmVhY2hlZCAyODcgYmxvY2tzIGJlZm9yZSB0aGUgdGltZWxvY2sgaGVpZ2h0IHdpdGggZGVidApvdXRzdGFuZGluZywgYW5kIGB3cml0ZV9vZmZgIHRvb2sgdGhhdCBkZWJ0IG9mZiB0aGUgYm9va3MsIGFic29yYmVkCmJ5IHRoZSByZXNlcnZlIGFuZCB0aGVuIGJ5IHRoZSBsZW5kZXJzLiBgdXNkY19kZWJ0YCBpcyB6ZXJvOyB0aGUKd3JpdHRlbi1vZmYgYW1vdW50IGlzIGluIHRoZSBgd3JpdHRlbl9vZmZgIGV2ZW50LiBUZXJtaW5hbDogaXQgaXMKbmV2ZXIgcmVwYWlkLCBsaXF1aWRhdGVkIG9yIHJlbGVhc2VkIGJ5IHRoZSBwcm90b2NvbC4AAAAJRGVmYXVsdGVkAAAA",
        "AAAAAQAAAEtBIGxlbmRlcidzIHN1cHBseSwgcHJvamVjdGVkIHRvIHRoZSBjdXJyZW50IGxlZGdlciAoYGdldF9zdXBwbHlfcG9zaXRpb25gKS4AAAAAAAAAAA5TdXBwbHlQb3NpdGlvbgAAAAAAAgAAAEBTY2FsZWQgdW5pdHMgdGhlIGxlbmRlciBob2xkcywgYXMgc3RvcmVkLiBVbmNoYW5nZWQgYnkgaW50ZXJlc3QuAAAABnNjYWxlZAAAAAAACwAAAGJUaGVpciBjdXJyZW50IHZhbHVlIGluIFVTREMgc3Ryb29wczoKYGZsb29yKHNjYWxlZCAqIHN1cHBseV9pbmRleCAvIDFlMTgpYCBhdCB0aGUgcHJvamVjdGVkIGluZGV4LgAAAAAABXZhbHVlAAAAAAAACw==",
        "AAAAAQAAAAAAAAAAAAAAEExpcXVpZGF0aW9uUXVvdGUAAAAJAAAAAAAAAA9kZWFkbGluZV9oZWlnaHQAAAAABAAAAAAAAAAEZGVidAAAAAsAAAAAAAAAC2tlZXBlcl9wYXlzAAAAAAsAAAAAAAAAC2tlZXBlcl9zYXRzAAAAAAYAAAAAAAAACW92ZXJzaG9vdAAAAAAAAAsAAAAAAAAABHJ1bmcAAAAEAAAAAAAAAAlydW5nX3R4aWQAAAAAAAPuAAAAIAAAAAAAAAAJc2hvcnRmYWxsAAAAAAAACwAAAAAAAAAHdHJpZ2dlcgAAAAfQAAAAEkxpcXVpZGF0aW9uVHJpZ2dlcgAA",
        "AAAAAQAAAAAAAAAAAAAAEkxpcXVpZGF0aW9uUmVjZWlwdAAAAAAACQAAAAAAAAAPZGVhZGxpbmVfaGVpZ2h0AAAAAAQAAAAAAAAABGRlYnQAAAALAAAAAAAAAAtrZWVwZXJfcGF5cwAAAAALAAAAAAAAAAtrZWVwZXJfc2F0cwAAAAAGAAAAAAAAAAlvdmVyc2hvb3QAAAAAAAALAAAAAAAAAARydW5nAAAABAAAAAAAAAAJcnVuZ190eGlkAAAAAAAD7gAAACAAAAAAAAAACXNob3J0ZmFsbAAAAAAAAAsAAAAAAAAAB3RyaWdnZXIAAAAH0AAAABJMaXF1aWRhdGlvblRyaWdnZXIAAA==",
        "AAAAAgAAACFXaHkgYSBwb3NpdGlvbiBjYW4gYmUgbGlxdWlkYXRlZC4AAAAAAAAAAAAAEkxpcXVpZGF0aW9uVHJpZ2dlcgAAAAAAAgAAAAAAAACAVGhlIGxvYW4gaXMgdW5wYWlkIGFuZCB0aGUgYGJpdGNvaW4tc3B2YCB0aXAgaGFzIHJlYWNoZWQgaXRzCmBtYXR1cml0eV9oZWlnaHRgLiBSZXBvcnRlZCB3aGVuZXZlciBpdCBob2xkcywgd2hhdGV2ZXIgdGhlIGhlYWx0aC4AAAAITWF0dXJpdHkAAAAAAAAAWlRoZSBsb2FuIGlzIG5vdCBkdWUgeWV0LCBidXQgaXRzIGhlYWx0aCByYXRpbyBpcyBiZWxvdwpgQ29uZmlnOjpsaXF1aWRhdGlvbl90aHJlc2hvbGRfYnBgLgAAAAAABVByaWNlAAAA",
        "AAAABQAAAEVFbWl0dGVkIHdoZW4gYSBwYXJ0aWFsIHJlcGF5bWVudCByZWR1Y2VzIGJ1dCBkb2VzIG5vdCBjbGVhciB0aGUgZGVidC4AAAAAAAAAAAAAClJlcGF5RXZlbnQAAAAAAAEAAAAFcmVwYXkAAAAAAAADAAAAAAAAAAR0eGlkAAAD7gAAACAAAAABAAAAAAAAAAt1c2RjX2Ftb3VudAAAAAALAAAAAAAAAAAAAAAEdm91dAAAAAQAAAAAAAAAAg==",
        "AAAABQAAADpFbWl0dGVkIHdoZW4gYSBib3Jyb3dlciBkcmF3cyBVU0RDIGFnYWluc3QgYSBCVEMgcG9zaXRpb24uAAAAAAAAAAAAC0JvcnJvd0V2ZW50AAAAAAEAAAAGYm9ycm93AAAAAAAEAAAAAAAAAAR0eGlkAAAD7gAAACAAAAABAAAAAAAAAAhib3Jyb3dlcgAAABMAAAAAAAAAAAAAAAt1c2RjX2Ftb3VudAAAAAALAAAAAAAAAAAAAAAEdm91dAAAAAQAAAAAAAAAAg==",
        "AAAABQAAAPxFbWl0dGVkIHdoZW4gYSBsZW5kZXIgc3VwcGxpZXMgVVNEQyB0byB0aGUgcG9vbC4KCkNsb3NlcyBhIGdhcCBub3RlZCBpbiBgZG9jcy9hcmNoaXRlY3R1cmUvY29udHJhY3QtbWlncmF0aW9uLXJ1bmJvb2subWRgOgp3aXRob3V0IHRoaXMgZXZlbnQsIGxlbmRlcnMgY291bGQgbm90IGJlIGVudW1lcmF0ZWQgb2ZmLWNoYWluIGF0IGFsbAooYGdldF9zdXBwbHlfYmFsYW5jZWAgcmVxdWlyZXMgYWxyZWFkeSBrbm93aW5nIHRoZSBhZGRyZXNzKS4AAAAAAAAAC1N1cHBseUV2ZW50AAAAAAEAAAAGc3VwcGx5AAAAAAAFAAAAAAAAAAhzdXBwbGllcgAAABMAAAABAAAAAAAAAAt1c2RjX2Ftb3VudAAAAAALAAAAAAAAAM1TY2FsZWQgdW5pdHMgbWludGVkIHRvIHRoZSBzdXBwbGllcjogYHVzZGNfYW1vdW50ICogSU5ERVhfT05FIC8gc3VwcGx5X2luZGV4YCwKcm91bmRlZCBkb3duLiBTdW1taW5nIHRoZW0gcGVyIHN1cHBsaWVyLCBtaW51cyB0aGUgd2l0aGRyYXduIG9uZXMsCnJlYnVpbGRzIGBnZXRfc3VwcGx5X2JhbGFuY2VgIHdpdGhvdXQgcmVhZGluZyB0aGUgY29udHJhY3QuAAAAAAAADXNjYWxlZF9hbW91bnQAAAAAAAALAAAAAAAAADlUaGUgc3VwcGx5IGluZGV4IHRoZSBhbW91bnQgd2FzIHNjYWxlZCBhdCwgYWZ0ZXIgYWNjcnVhbC4AAAAAAAAMc3VwcGx5X2luZGV4AAAACwAAAAAAAAA0VG90YWwgbGVuZGVyIGFzc2V0cyBhZnRlciB0aGUgc3VwcGx5LCBhdCB0aGF0IGluZGV4LgAAABN0b3RhbF9zdXBwbHlfYXNzZXRzAAAAAAsAAAAAAAAAAg==",
        "AAAABQAAADdFbWl0dGVkIHdoZW4gYSBCVEMgZGVwb3NpdCBpcyByZWdpc3RlcmVkIHZpYSBTUFYgcHJvb2YuAAAAAAAAAAAMRGVwb3NpdEV2ZW50AAAAAQAAAAdkZXBvc2l0AAAAAAUAAAAAAAAABHR4aWQAAAPuAAAAIAAAAAEAAAAAAAAADGJ0Y19zYXRvc2hpcwAAAAYAAAAAAAAAAAAAAA90aW1lbG9ja19oZWlnaHQAAAAABAAAAAAAAAAAAAAABHZvdXQAAAAEAAAAAAAAAAAAAAAPbWF0dXJpdHlfaGVpZ2h0AAAAAAQAAAAAAAAAAg==",
        "AAAABQAAADNFbWl0dGVkIHdoZW4gYSBsZW5kZXIgd2l0aGRyYXdzIFVTREMgZnJvbSB0aGUgcG9vbC4AAAAAAAAAAA1XaXRoZHJhd0V2ZW50AAAAAAAAAQAAAAh3aXRoZHJhdwAAAAUAAAAAAAAACHN1cHBsaWVyAAAAEwAAAAEAAAAAAAAAC3VzZGNfYW1vdW50AAAAAAsAAAAAAAAAMFNjYWxlZCB1bml0cyBidXJuZWQgZnJvbSB0aGUgc3VwcGxpZXIncyBiYWxhbmNlLgAAAA1zY2FsZWRfYW1vdW50AAAAAAAACwAAAAAAAAA5VGhlIHN1cHBseSBpbmRleCB0aGUgYW1vdW50IHdhcyBzY2FsZWQgYXQsIGFmdGVyIGFjY3J1YWwuAAAAAAAADHN1cHBseV9pbmRleAAAAAsAAAAAAAAAOFRvdGFsIGxlbmRlciBhc3NldHMgYWZ0ZXIgdGhlIHdpdGhkcmF3YWwsIGF0IHRoYXQgaW5kZXguAAAAE3RvdGFsX3N1cHBseV9hc3NldHMAAAAACwAAAAAAAAAC",
        "AAAABQAAAQJFbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgdGhlIG9yYWNsZSBjb250cmFjdCBhZGRyZXNzLgpTaW5jZSBgZ2V0X2J0Y19wcmljZV9zdHJvb3BzYCBjYWxscyB0aGlzIGFkZHJlc3MgbGl2ZSBmb3IgZXZlcnkKcHJpY2UtZGVwZW5kZW50IG9wZXJhdGlvbiwgYSBjaGFuZ2UgaGVyZSBpcyBhIGNoYW5nZSBpbiByZWFsIGNvbGxhdGVyYWwKcHJpY2luZyBhbmQgc2hvdWxkIGJlIG9ic2VydmFibGUgb2ZmLWNoYWluIC0gc2VlIGBzZXRfb3JhY2xlYC4AAAAAAAAAAAAOT3JhY2xlU2V0RXZlbnQAAAAAAAEAAAAKb3JhY2xlX3NldAAAAAAAAgAAAAAAAAAFYWRtaW4AAAAAAAATAAAAAQAAAAAAAAAKbmV3X29yYWNsZQAAAAAAEwAAAAAAAAAC",
        "AAAABQAAAI9FbWl0dGVkIHdoZW4gdGhlIGFkbWluIHBhdXNlcyBvciB1bnBhdXNlcyBuZXcgZGVwb3NpdHMvYm9ycm93cy9zdXBwbHkuCkV4aXN0aW5nIHBvc2l0aW9ucyBhcmUgbmV2ZXIgYWZmZWN0ZWQgYnkgYSBwYXVzZSAtIHNlZSBgQ29uZmlnOjpwYXVzZWRgLgAAAAAAAAAADlBhdXNlZFNldEV2ZW50AAAAAAABAAAACnBhdXNlZF9zZXQAAAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAAAAAABnBhdXNlZAAAAAAAAQAAAAAAAAAC",
        "AAAABQAAALlFbWl0dGVkIHdoZW4gYSByZXBheW1lbnQgZnVsbHkgY2xlYXJzIHRoZSBvdXRzdGFuZGluZyBkZWJ0LgoKVGhlIFdyaXR6IGJhY2tlbmQgbW9uaXRvcnMgdGhpcyBldmVudCB0byBjby1zaWduIHRoZSBCaXRjb2luIHJlbGVhc2UKdHJhbnNhY3Rpb24gKHNwZW5kaW5nIHBhdGggQTogcHJvdG9jb2wga2V5ICsgdXNlciBrZXkpLgAAAAAAAAAAAAAOUmVwYXlGdWxsRXZlbnQAAAAAAAEAAAAKcmVwYXlfZnVsbAAAAAAABAAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAQAAAAAAAAAHcmVwYXllcgAAAAATAAAAAAAAAAAAAAATcDJ3c2hfc2NyaXB0X3B1YmtleQAAAAAOAAAAAAAAAAAAAAAEdm91dAAAAAQAAAAAAAAAAg==",
        "AAAABQAAAGZFbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgdGhlIHJlbGF5ZXIgYWxsb3dlZCB0byBjYWxsCmBwdWJsaXNoX3JlbGVhc2VfcHNidGAgLSBzZWUgYHNldF9yZWxheWVyYC4AAAAAAAAAAAAPUmVsYXllclNldEV2ZW50AAAAAAEAAAALcmVsYXllcl9zZXQAAAAAAgAAAAAAAAAFYWRtaW4AAAAAAAATAAAAAQAAAAAAAAALbmV3X3JlbGF5ZXIAAAAAEwAAAAAAAAAC",
        "AAAABQAAAZtFbWl0dGVkIHdoZW4gYSBkZWZhdWx0ZWQgcG9zaXRpb24ncyBkZWJ0IGlzIHdyaXR0ZW4gb2ZmIChgd3JpdGVfb2ZmYCkuCgpUaGUgdGhyZWUgc2hhcmVzIGFkZCB1cCB0byBgZGVidGA6IHRoZSByZXNlcnZlIGFic29yYnMgZmlyc3QsIHRoZSBsZW5kZXJzCm5leHQgdGhyb3VnaCB0aGUgc3VwcGx5IGluZGV4LCBhbmQgYW55IHJlbWFpbmRlciBpcyBgdW5hYnNvcmJlZGAuIEEgbGVuZGVyCmJhbGFuY2UgY2hhbmdlcyBieSB0aGUgcmF0aW8gb2YgYHN1cHBseV9pbmRleF9hZnRlcmAgdG8KYHN1cHBseV9pbmRleF9iZWZvcmVgLiBObyBVU0RDIG1vdmVzIGFuZCB0aGUgQml0Y29pbiBjb2xsYXRlcmFsIGlzIG5vdAp0b3VjaGVkOiB0aGUgYm9ycm93ZXIgY2FuIHJlY2xhaW0gaXQgdGhyb3VnaCB0aGUgdGltZWxvY2sgcGF0aC4AAAAAAAAAAA9Xcml0dGVuT2ZmRXZlbnQAAAAAAQAAAAt3cml0dGVuX29mZgAAAAALAAAAAAAAAAR0eGlkAAAD7gAAACAAAAABAAAAPURlYnQgdGFrZW4gb2ZmIHRoZSBib29rcywgaW50ZXJlc3QgaW5jbHVkZWQsIGluIFVTREMgc3Ryb29wcy4AAAAAAAAEZGVidAAAAAsAAAAAAAAAAAAAAAxmcm9tX3Jlc2VydmUAAAALAAAAAAAAAAAAAAAMZnJvbV9sZW5kZXJzAAAACwAAAAAAAAAqQWRkZWQgdG8gYFByb3RvY29sU3RhdGU6OnVuYWJzb3JiZWRfbG9zc2AuAAAAAAAKdW5hYnNvcmJlZAAAAAAACwAAAAAAAAAAAAAAE3N1cHBseV9pbmRleF9iZWZvcmUAAAAACwAAAAAAAAAAAAAAEnN1cHBseV9pbmRleF9hZnRlcgAAAAAACwAAAAAAAAA+VGhlIGBiaXRjb2luLXNwdmAgdGlwIGhlaWdodCB0aGUgZGVmYXVsdCB3YXMgbWVhc3VyZWQgYWdhaW5zdC4AAAAAAAp0aXBfaGVpZ2h0AAAAAAAEAAAAAAAAAAAAAAAEdm91dAAAAAQAAAAAAAAAQFdoZXRoZXIgdGhlIHBvb2wgcmVmdXNlcyBuZXcgc3VwcGx5IGFuZCBib3Jyb3dzIGFmdGVyIHRoaXMgbG9zcy4AAAAOaW1wYWlyZWRfYWZ0ZXIAAAAAAAEAAAAAAAAAe1RoZSBtb3N0IGEgYGNvdmVyX2xvc3NgIGNhbiByZXN0b3JlIHRoZSBzdXBwbHkgaW5kZXggdG8sIG9yIGAwYCB3aGVuCm5vIHJlY292ZXJ5IGlzIG9wZW4gKGBQcm90b2NvbFN0YXRlOjpyZWNvdmVyeV9pbmRleGApLgAAAAAOcmVjb3ZlcnlfaW5kZXgAAAAAAAsAAAAAAAAAAg==",
        "AAAABQAAAK5FbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgdGhlIHBlci11c2VyIGVudHJ5IHdpbmRvdy4gSXQgYXBwbGllcyB0bwplbnRyaWVzIHdyaXR0ZW4gb3IgdG91Y2hlZCBhZnRlciB0aGUgY2hhbmdlOyBleGlzdGluZyBUVExzIGFyZSBsZWZ0IGFzCnRoZXkgYXJlIC0gc2VlIGBzZXRfZW50cnlfdHRsYC4AAAAAAAAAAAAQRW50cnlUdGxTZXRFdmVudAAAAAEAAAANZW50cnlfdHRsX3NldAAAAAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAAAAAAEWVudHJ5X3R0bF9sZWRnZXJzAAAAAAAABAAAAAAAAAAC",
        "AAAABQAAAFpFbWl0dGVkIHdoZW4gdGhlIGFkbWluIHNldHMsIGNoYW5nZXMgb3IgY2xlYXJzIChgTm9uZWApIHRoZSBndWFyZGlhbiAtCnNlZSBgc2V0X2d1YXJkaWFuYC4AAAAAAAAAAAAQR3VhcmRpYW5TZXRFdmVudAAAAAEAAAAMZ3VhcmRpYW5fc2V0AAAAAgAAAAAAAAAFYWRtaW4AAAAAAAATAAAAAQAAAAAAAAAIZ3VhcmRpYW4AAAPoAAAAEwAAAAAAAAAC",
        "AAAABQAAARBFbWl0dGVkIHdoZW4gYGNvdmVyX2xvc3NgIGJyaW5ncyBVU0RDIGludG8gYW4gaW1wYWlyZWQgcG9vbC4gYHVzZWRgIGlzCndoYXQgdGhlIHBvb2wga2VwdDogYHRvX3VuYWJzb3JiZWRgIHBhaWQgYWdhaW5zdCBgdW5hYnNvcmJlZF9sb3NzYCwgdGhlbgpgdG9fbGVuZGVyc2AgcmFpc2luZyBgc3VwcGx5X2luZGV4YC4gYHJlZnVuZGVkYCBpcyB0aGUgcmVzdCBvZiB0aGUgYW1vdW50CmBmcm9tYCBzaWduZWQgZm9yLCBzZW50IGJhY2sgdG8gdGhlbSBpbiB0aGUgc2FtZSBjYWxsLgAAAAAAAAAQTG9zc0NvdmVyZWRFdmVudAAAAAEAAAAMbG9zc19jb3ZlcmVkAAAACgAAAAAAAAAEZnJvbQAAABMAAAABAAAAAAAAAAR1c2VkAAAACwAAAAAAAAAAAAAACHJlZnVuZGVkAAAACwAAAAAAAAAAAAAADXRvX3VuYWJzb3JiZWQAAAAAAAALAAAAAAAAAAAAAAAKdG9fbGVuZGVycwAAAAAACwAAAAAAAAAAAAAAE3N1cHBseV9pbmRleF9iZWZvcmUAAAAACwAAAAAAAAAAAAAAEnN1cHBseV9pbmRleF9hZnRlcgAAAAAACwAAAAAAAAAlVGhlIHRhcmdldCB0aGUgaW5kZXggd2FzIHJlc3RvcmVkIHRvLgAAAAAAAA5yZWNvdmVyeV9pbmRleAAAAAAACwAAAAAAAAAAAAAAEHVuYWJzb3JiZWRfYWZ0ZXIAAAALAAAAAAAAADZXaGV0aGVyIHRoZSBwb29sIHN0aWxsIHJlZnVzZXMgbmV3IHN1cHBseSBhbmQgYm9ycm93cy4AAAAAAA5pbXBhaXJlZF9hZnRlcgAAAAAAAQAAAAAAAAAC",
        "AAAABQAAAJRFbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgaG93IG9sZCB0aGUgYGJpdGNvaW4tc3B2YCB0aXAgbWF5IGJlLCBpbgpzZWNvbmRzLCBmb3IgYGJvcnJvd2AgYW5kIGBsaXF1aWRhdGVgIHRvIHJlbHkgb24gaXQgLSBzZWUgYHNldF9tYXhfdGlwX2FnZWAuAAAAAAAAABFNYXhUaXBBZ2VTZXRFdmVudAAAAAAAAAEAAAAPbWF4X3RpcF9hZ2Vfc2V0AAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAAAAAAEG1heF90aXBfYWdlX3NlY3MAAAAGAAAAAAAAAAI=",
        "AAAABQAAALRFbWl0dGVkIHdoZW4gdGhlIGd1YXJkaWFuIHBhdXNlcyB0aGUgcG9vbCAtIHNlZSBgZ3VhcmRpYW5fcGF1c2VgLiBPbmx5CmVtaXR0ZWQgd2hlbiB0aGUgY2FsbCBhY3R1YWxseSBwYXVzZWQgaXQ6IGEgY2FsbCBvbiBhbiBhbHJlYWR5IHBhdXNlZApwb29sIGNoYW5nZXMgbm90aGluZyBhbmQgZW1pdHMgbm90aGluZy4AAAAAAAAAE0d1YXJkaWFuUGF1c2VkRXZlbnQAAAAAAQAAAA9ndWFyZGlhbl9wYXVzZWQAAAAAAQAAAAAAAAAIZ3VhcmRpYW4AAAATAAAAAQAAAAI=",
        "AAAABQAAAGpFbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgdGhlIGBiaXRjb2luLXNwdmAgY29udHJhY3QgdGhhdCB2ZXJpZmllcwpkZXBvc2l0cyAtIHNlZSBgc2V0X3Nwdl9jb250cmFjdGAuAAAAAAAAAAAAE1NwdkNvbnRyYWN0U2V0RXZlbnQAAAAAAQAAABBzcHZfY29udHJhY3Rfc2V0AAAAAgAAAAAAAAAFYWRtaW4AAAAAAAATAAAAAQAAAAAAAAAQbmV3X3Nwdl9jb250cmFjdAAAABMAAAAAAAAAAg==",
        "AAAABQAAAGNFbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgdGhlIGNhcCBvbiB0b3RhbCBvdXRzdGFuZGluZyBib3Jyb3dzIC0gc2VlCmBzZXRfbWF4X3RvdGFsX2JvcnJvd2VkYC4AAAAAAAAAABhNYXhUb3RhbEJvcnJvd2VkU2V0RXZlbnQAAAABAAAAFm1heF90b3RhbF9ib3Jyb3dlZF9zZXQAAAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAAAAAAEm1heF90b3RhbF9ib3Jyb3dlZAAAAAAACwAAAAAAAAAC",
        "AAAABQAAAJVFbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgaG93IG1hbnkgQml0Y29pbiBibG9ja3MgYmVmb3JlIGl0cyB0aW1lbG9jawphIHBvc2l0aW9uIGNyZWF0ZWQgZnJvbSBub3cgb24gbWF0dXJlcyAtIHNlZSBgc2V0X2JvcnJvd190aW1lbG9ja19tYXJnaW5gLgAAAAAAAAAAAAAcQm9ycm93VGltZWxvY2tNYXJnaW5TZXRFdmVudAAAAAEAAAAaYm9ycm93X3RpbWVsb2NrX21hcmdpbl9zZXQAAAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAAAAAAHWJvcnJvd190aW1lbG9ja19tYXJnaW5fYmxvY2tzAAAAAAAABAAAAAAAAAAC",
        "AAAAAQAAAEZBIEJpdGNvaW4gdHJhbnNhY3Rpb24gb3V0cHV0OiB0aGUgaWRlbnRpdHkgb2YgYSBgd3JpdHotbGVuZGAgcG9zaXRpb24uAAAAAAAAAAAACE91dHBvaW50AAAAAgAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAAAAAAR2b3V0AAAABA==" ]),
      options
    )
  }
  public readonly fromJSON = {
    repay: this.txFromJSON<Result<void>>,
        borrow: this.txFromJSON<Result<void>>,
        deposit: this.txFromJSON<Result<Outpoint>>,
        liquidate: this.txFromJSON<Result<LiquidationReceipt>>,
        write_off: this.txFromJSON<Result<void>>,
        cover_loss: this.txFromJSON<Result<i128>>,
        get_escrow: this.txFromJSON<Option<Escrow>>,
        get_keeper: this.txFromJSON<Result<KeeperInfo>>,
        get_ladder: this.txFromJSON<Option<LadderView>>,
        set_oracle: this.txFromJSON<Result<void>>,
        set_paused: this.txFromJSON<Result<void>>,
        get_rung_tx: this.txFromJSON<Option<Buffer>>,
        set_relayer: this.txFromJSON<Result<void>>,
        supply_usdc: this.txFromJSON<Result<void>>,
        get_guardian: this.txFromJSON<Option<string>>,
        get_position: this.txFromJSON<Option<Position>>,
        set_guardian: this.txFromJSON<Result<void>>,
        set_entry_ttl: this.txFromJSON<Result<void>>,
        guardian_pause: this.txFromJSON<Result<void>>,
        get_max_tip_age: this.txFromJSON<Result<u64>>,
        get_pool_totals: this.txFromJSON<PoolTotals>,
        set_max_tip_age: this.txFromJSON<Result<void>>,
        withdraw_supply: this.txFromJSON<Result<void>>,
        get_borrow_index: this.txFromJSON<i128>,
        get_release_psbt: this.txFromJSON<Option<Buffer>>,
        get_supply_index: this.txFromJSON<i128>,
        is_rung_cosigned: this.txFromJSON<boolean>,
        set_spv_contract: this.txFromJSON<Result<void>>,
        get_recovery_need: this.txFromJSON<Result<i128>>,
        quote_liquidation: this.txFromJSON<Result<LiquidationQuote>>,
        get_borrow_rate_bp: this.txFromJSON<i128>,
        get_liquidation_tx: this.txFromJSON<Option<Buffer>>,
        get_protocol_state: this.txFromJSON<ProtocolState>,
        get_supply_balance: this.txFromJSON<i128>,
        get_supply_rate_bp: this.txFromJSON<i128>,
        refund_liquidation: this.txFromJSON<Result<void>>,
        settle_liquidation: this.txFromJSON<Result<void>>,
        get_health_ratio_bp: this.txFromJSON<Result<i128>>,
        get_supply_position: this.txFromJSON<SupplyPosition>,
        publish_release_psbt: this.txFromJSON<Result<void>>,
        refresh_position_ttl: this.txFromJSON<boolean>,
        refresh_protocol_ttl: this.txFromJSON<null>,
        set_max_total_borrowed: this.txFromJSON<Result<void>>,
        publish_rung_cosignature: this.txFromJSON<Result<void>>,
        refresh_release_psbt_ttl: this.txFromJSON<boolean>,
        get_borrow_timelock_margin: this.txFromJSON<Result<u32>>,
        refresh_supply_balance_ttl: this.txFromJSON<boolean>,
        set_borrow_timelock_margin: this.txFromJSON<Result<void>>
  }
}