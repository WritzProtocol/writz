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
   * The position is not in Active status (closed, being liquidated,
   * liquidated or written off as defaulted).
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
   * timelock against: `bitcoin-spv` has no tip yet, or, for `borrow`,
   * `liquidate` and `refund_liquidation`, its tip header is older than
   * `max_tip_age_secs`, or, for `write_off`, a chain switch is still
   * rewriting its height index.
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
   * The position was never liquidated, so it has no escrow.
   */
  39: {message:"EscrowNotFound"},
  /**
   * The position's escrow is already settled or refunded.
   */
  40: {message:"EscrowNotOpen"},
  /**
   * The transaction proven to `settle_liquidation` is not the rung the
   * liquidation selected.
   */
  41: {message:"SettlementTxMismatch"},
  /**
   * `liquidate` would cost the keeper more USDC than its `max_usdc_in`.
   */
  42: {message:"SlippageExceeded"},
  /**
   * `refund_liquidation` was called while the `bitcoin-spv` tip is still
   * below the escrow's `deadline_height`.
   */
  43: {message:"SettlementDeadlineNotReached"},
  /**
   * `refund_liquidation` was refused because the selected rung is
   * co-signed: it can confirm on Bitcoin, so only a settlement closes the
   * escrow.
   */
  44: {message:"RungCosigned"},
  /**
   * The constructor `keeper_script_pubkey` is not a P2WPKH, P2WSH or P2TR
   * scriptPubKey.
   */
  45: {message:"InvalidKeeperScript"},
  /**
   * `claim_overshoot` was called for an escrow that owes the depositor
   * nothing, or `claim_keeper_refund` for a keeper that is owed nothing.
   */
  46: {message:"NothingToClaim"},
  /**
   * `deposit` was called with no ladder signatures, or `borrow`,
   * `liquidate` or `quote_liquidation` for a position with no stored
   * ladder.
   */
  60: {message:"LadderMissing"},
  /**
   * The ladder does not have exactly one signature for each of the 10
   * rungs.
   */
  61: {message:"LadderLength"},
  /**
   * A ladder signature is not by `user_pubkey` over the rung the contract
   * rebuilds.
   */
  62: {message:"LadderSignatureInvalid"},
  /**
   * A ladder signature, or the co-signature of a rung, has an s value in the
   * upper half of the curve order, which Bitcoin nodes do not relay.
   */
  63: {message:"LadderSignatureHighS"},
  /**
   * The deposit is too small: an output of some rung would be below the
   * Bitcoin dust limit.
   */
  64: {message:"LadderAmountTooSmall"},
  /**
   * `payout_spk` is not a P2WPKH, P2WSH or P2TR scriptPubKey, or is the
   * deposit's own script or the keeper's.
   */
  65: {message:"InvalidPayoutScript"},
  /**
   * The transaction pays the deposit script in more than one output, so
   * the output to use as collateral is ambiguous.
   */
  66: {message:"VaultOutputAmbiguous"},
  /**
   * `publish_rung_cosignature` was called for a position with no open
   * liquidation: never liquidated, already settled or refunded.
   */
  67: {message:"CosignTargetNotOpen"},
  /**
   * The rung given to `publish_rung_cosignature` is not the one the
   * liquidation selected.
   */
  68: {message:"RungNotSelected"},
  /**
   * The co-signature is not by `Config::protocol_pubkey` over the selected
   * rung.
   */
  69: {message:"CosignatureInvalid"},
  /**
   * The liquidation already has its co-signature, which is never replaced.
   */
  70: {message:"AlreadyCosigned"},
  /**
   * `publish_release_psbt` was called for a position that is not
   * `Closed`: it still owes debt, was never closed, is being liquidated,
   * or was liquidated or written off.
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
   * `supply_usdc` or `borrow` was refused because uncollected debt has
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


/**
 * The liquidation of a position (`get_escrow`), on the terms it was opened
 * with. Kept after it settles or is refunded, as the record, until another
 * liquidation of the position replaces it. USDC amounts are in stroops.
 */
export interface Escrow {
  /**
 * `bitcoin-spv` tip height from which `refund_liquidation` accepts it,
 * while its rung is not co-signed.
 */
deadline_height: u32;
  debt: i128;
  keeper: string;
  /**
 * USDC the keeper put in.
 */
keeper_pays: i128;
  /**
 * Satoshis the rung pays the keeper.
 */
keeper_sats: u64;
  /**
 * `bitcoin-spv` tip height when it was opened.
 */
opened_tip: u32;
  /**
 * The part of `keeper_pays` above the debt, paid to the depositor at
 * settlement.
 */
overshoot: i128;
  /**
 * What the depositor can still collect with `claim_overshoot`. Non-zero
 * only once settled, when the payment of `overshoot` failed.
 */
overshoot_due: i128;
  /**
 * Oracle price the rung was selected at, per BTC.
 */
price: i128;
  rung: u32;
  /**
 * Txid of the rung, internal byte order: the transaction that settles it.
 */
rung_txid: Buffer;
  /**
 * The part of the debt above `keeper_pays`, absorbed at settlement.
 */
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


/**
 * A stored ladder with what its rungs are built from (`get_ladder`).
 */
export interface LadderView {
  /**
 * Value of that output.
 */
collateral_sats: u64;
  /**
 * Index of the output every rung spends.
 */
collateral_vout: u32;
  keeper_spk: Buffer;
  payout_spk: Buffer;
  /**
 * Txid of each rung, internal byte order, in rung order.
 */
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
 * `total_supply_assets - total_borrowed - pending_liquidation`, never
 * below zero.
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

/**
 * Where a liquidation escrow stands.
 */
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
 * back from lenders (`PROTOCOL_FEE_BP`). The first to absorb a loss, before
 * the lenders: a written-off debt or a liquidation's shortfall. Nothing
 * else takes from it.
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
 * Updated on every borrow, repay, accrual, liquidation and write-off.
 */
total_borrowed: i128;
  /**
 * Sum of the debt of every open liquidation escrow (stroops). It left
 * `total_borrowed` and earns no interest, and until it settles or is
 * refunded it is neither liquidity nor room under `Config::max_total_borrowed`.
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
 * Uncollected debt, in USDC stroops, that neither the reserve nor the
 * lenders' assets could absorb. While it is non-zero the pool refuses
 * new supply and new borrows (`PoolImpaired`). There is no admin
 * unfreeze: only `cover_loss`, which pays it first, lowers it.
 */
unabsorbed_loss: i128;
}

/**
 * Position lifecycle states.
 */
export type PositionStatus = {tag: "Active", values: void} | {tag: "Closed", values: void} | {tag: "Liquidated", values: void} | {tag: "Defaulted", values: void} | {tag: "Liquidating", values: void};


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


/**
 * The terms `liquidate` would accept now (`quote_liquidation`), with the
 * fields of [`LiquidationReceipt`].
 */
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


/**
 * The terms a liquidation was accepted on (`liquidate`). USDC amounts are in
 * stroops.
 */
export interface LiquidationReceipt {
  /**
 * `Escrow::deadline_height`.
 */
deadline_height: u32;
  /**
 * Outstanding debt, interest included.
 */
debt: i128;
  /**
 * What the keeper puts in escrow for that rung: its value less the bonus.
 */
keeper_pays: i128;
  /**
 * Satoshis that rung pays the keeper.
 */
keeper_sats: u64;
  /**
 * The part of `keeper_pays` above the debt, owed to the borrower.
 */
overshoot: i128;
  /**
 * The selected rung: the smallest whose keeper output covers the debt
 * plus the bonus at the oracle price, or the top one if none does.
 */
rung: u32;
  /**
 * Txid of that rung, internal byte order.
 */
rung_txid: Buffer;
  /**
 * Debt that `keeper_pays` leaves uncovered. Zero unless not even the top
 * rung covers.
 */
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
   * Only the depositor who created the position can borrow against it, and
   * only while its ladder is stored (`LadderMissing`).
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
   * and any borrow with `PoolImpaired` while the supply index is below o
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
   * 3. Parses the raw transaction on-chain to find the one P2WSH output
   * matching `p2wsh_script_pubkey` and read the deposited satoshi
   * amount.
   * 4. Rebuilds the 10 liquidation transactions of that output and requires
   * `ladder` to hold the depositor's signature over each.
   * 5. Records the output in the `bitcoin-spv` replay registry, so it can
   * never back a position in this or any other Writz pool again.
   * 6. Creates the `Position` and `Ladder` entries in persistent storage.
   * 
   * After this call succeeds the user can borrow USDC against the position.
   * 
   * The 
   */
  deposit: ({depositor, block_hash, merkle_proof, tx_index, raw_tx, p2wsh_script_pubkey, timelock_height, user_pubkey, key_sig, payout_spk, ladder}: {depositor: string, block_hash: Buffer, merkle_proof: Array<Buffer>, tx_index: u32, raw_tx: Buffer, p2wsh_script_pubkey: Buffer, timelock_height: u32, user_pubkey: Buffer, key_sig: Buffer, payout_spk: Buffer, ladder: Array<Buffer>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Outpoint>>>

  /**
   * Construct and simulate a liquidate transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Opens the liquidation of an unpaid position that is due or
   * undercollateralized, and holds the keeper's USDC in escrow until
   * `settle_liquidation` or `refund_liquidation`.
   * 
   * Two triggers make an `Active` position with debt liquidatable, and the
   * `liquidation_opened` event records which one applied:
   * - `Maturity`: the `bitcoin-spv` tip has reached the position's
   * `maturity_height`, whatever its health. Reported when both hold.
   * - `Price`: before that, its health ratio is below
   * `liquidation_threshold_bp` (120%).
   * 
   * Otherwise it is refused with `PositionHealthy`, with
   * `NothingToLiquidate` when the position owes nothing, or with
   * `PositionNotActive` when it is closed, being liquidated, liquidated or
   * written off. Both triggers need a fresh oracle price
   * (`OraclePriceStale`, `OraclePriceUnavailable`), and both work while the
   * pool is paused.
   * 
   * Phase 1: only the registered `config.keeper` may call this, whatever
   * its recent activity. Any other caller, the admin and the depositor
   * included, is refused with `NotKeeper` before anythi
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
   * The latest liquidation of a position on the terms it was opened with,
   * open, settled or refunded, or `None` if it was never liquidated.
   */
  get_escrow: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Escrow>>>

  /**
   * Construct and simulate a get_keeper transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The registered keeper's Stellar address and Bitcoin output script.
   */
  get_keeper: (options?: MethodOptions) => Promise<AssembledTransaction<Result<KeeperInfo>>>

  /**
   * Construct and simulate a get_ladder transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns the pre-signed liquidation transactions of a position, whatever
   * its status, or `None` if there is no such position.
   * 
   * Holds what each rung is built from except the vault script, which is
   * `spv_types::script::redeem_script` of the protocol key and the
   * position's `user_pubkey` and `timelock_height`.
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
   * `liquidate`, `publish_rung_cosignature`, `settle_liquidation`,
   * `refund_liquidation`, `claim_overshoot`, `claim_keeper_refund` and
   * `publish_release_psbt` all ignore `Config::paused` by
   * design, so users can always exit. This is an emergency brake on new
   * exposure, not a freeze - see `docs/architecture/contract-migration-runbook.md`.
   */
  set_paused: ({caller, paused}: {caller: string, paused: boolean}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_rung_tx transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns the unsigned serialization of rung `rung` (0 to 9) of a
   * position's ladder, or `None` if there is no such position or rung.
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
   * written-off debt or a liquidation's shortfall exceeds the reserve.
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
   * `Liquidating`, `Liquidated` and `Defaulted` positions are returned as
   * stored.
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
   * exactly its semantics: `repay`, `withdraw_supply`, `liquidate`,
   * `publish_rung_cosignature`, `settle_liquidation`, `refund_liquidation`,
   * `claim_overshoot`, `claim_keeper_refund` and `publish_release_psbt`
   * keep working and every user can still exit.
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
   * Construct and simulate a claim_overshoot transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Pays a position's depositor the overshoot its settlement could not
   * deliver, and returns the amount. Permissionless: anyone may call it, it
   * needs no signature, it works while the pool is paused, and it never
   * pays anyone but the depositor.
   * 
   * Refused with `EscrowNotFound` when the position was never liquidated,
   * and with `NothingToClaim` when nothing is owed: the escrow is still
   * open, was refunded, had no overshoot, or was already paid. While the
   * depositor's account still cannot receive USDC the call fails with the
   * token's error, and the amount stays owed.
   */
  claim_overshoot: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<Result<i128>>>

  /**
   * Construct and simulate a get_max_tip_age transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Oldest the `bitcoin-spv` tip may be, in seconds, for `borrow`,
   * `liquidate` and `refund_liquidation` to rely on it (see `set_max_tip_age`).
   */
  get_max_tip_age: (options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a get_pool_totals transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Pool totals projected to the current ledger, in USDC stroops.
   */
  get_pool_totals: (options?: MethodOptions) => Promise<AssembledTransaction<PoolTotals>>

  /**
   * Construct and simulate a set_max_tip_age transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Sets how old the `bitcoin-spv` tip may be, in seconds, for `borrow`,
   * `liquidate` and `refund_liquidation` to rely on it: its header time for
   * all, and for `borrow` also the ledger time it last changed. Admin only; 1 to 48
   * hours. The refund deadline counts from that tip, so a limit near a day
   * or above can leave a liquidation no time to be co-signed.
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
   * Whether the protocol's signature for the selected rung is stored.
   */
  is_rung_cosigned: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<boolean>>

  /**
   * Construct and simulate a set_spv_contract transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Updates the bitcoin-spv contract every later call reads: the proofs of
   * `deposit` and `settle_liquidation`, and the Bitcoin tip. Admin only.
   * Deposits already credited are not verified again.
   * 
   * An open escrow settles against the contract set when the proof is
   * submitted, not when it was opened, and a rung mined at or below the
   * new contract's checkpoint can never be proven there. Change it only
   * while `total_pending_liquidation` is zero; pointing back to the
   * previous contract makes the escrow provable again. The deadline of
   * `refund_liquidation` is measured on the contract set, too.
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
   * The terms `liquidate` would accept for a position now, on its debt with
   * interest accrued to the current ledger, or the error it would return.
   * Anyone may call it. It has no caller and no bound to check, so it never
   * returns `NotKeeper` or `SlippageExceeded`.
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
   * The rung a liquidation selected as a complete Bitcoin transaction, with
   * both signatures and ready to broadcast, or `None` until the protocol's
   * is stored (`publish_rung_cosignature`). Still returned after it settles.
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
   * Undoes an open liquidation whose selected rung was not co-signed in
   * time: the keeper gets its USDC back and the position its debt.
   * Permissionless: anyone may call it, it needs no signature, and it works
   * while the pool is paused.
   * 
   * Accepted from `Escrow::deadline_height` on, `SETTLEMENT_WINDOW_BLOCKS`
   * (144) above the tip the liquidation opened at, measured on a
   * `bitcoin-spv` tip whose header is no older than `max_tip_age_secs`,
   * and only while the rung is not co-signed. A co-signed rung can confirm
   * on Bitcoin at any time, so its escrow never goes back to the keeper.
   * 
   * A co-signature is public from the moment its transaction is submitted,
   * even if it lands after the refund: the co-signer must stop signing well
   * before `deadline_height`, measured on the higher of Bitcoin's own tip
   * and the light client's, and submit with short time bounds.
   * 
   * On success:
   * - `keeper_pays`, whole, is sent to the escrow's keeper. If that account
   * cannot receive USDC (no trustline, at its limit, not authorized), the
   * refund still goes ahead an
   */
  refund_liquidation: ({outpoint}: {outpoint: Outpoint}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a settle_liquidation transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Settles an open liquidation on an SPV proof that its selected rung
   * confirmed on Bitcoin. Permissionless: anyone may submit the proof, it
   * needs no signature, and it works while the pool is paused.
   * 
   * The proof is checked by `bitcoin-spv` exactly as `deposit`'s is, with
   * the same `min_confirmations`. The age of the tip is not checked: an old
   * tip gives fewer confirmations, never false ones. There is no height
   * limit either: a rung that confirmed settles its liquidation however
   * late the proof comes.
   * 
   * On success:
   * - The keeper's USDC, up to the debt, becomes liquidity of the lenders.
   * - `overshoot`, what the keeper paid above the debt, is sent to the
   * position's depositor. If that account cannot receive USDC (no
   * trustline, at its limit, not authorized), the settlement still goes
   * ahead and the amount waits in `Escrow::overshoot_due` for
   * `claim_overshoot`.
   * - `shortfall`, the debt not even the top rung covered, is absorbed by
   * `loss::absorb_loss`: the reserve first, then every lender. It is
   * known since `liquidate` but taken 
   */
  settle_liquidation: ({outpoint, block_hash, merkle_proof, tx_index, raw_tx}: {outpoint: Outpoint, block_hash: Buffer, merkle_proof: Array<Buffer>, tx_index: u32, raw_tx: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a claim_keeper_refund transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Pays a keeper every refund `refund_liquidation` could not deliver, in
   * one amount, and returns it. Permissionless: anyone may call it, it
   * needs no signature, it works while the pool is paused, and it never
   * pays anyone but `keeper`.
   * 
   * Refused with `NothingToClaim` when that keeper is owed nothing. While
   * its account still cannot receive USDC the call fails with the token's
   * error, and the amount stays owed.
   */
  claim_keeper_refund: ({keeper}: {keeper: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<i128>>>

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
   * repaying its debt or by the zero-debt close: an `Active`, `Liquidating`,
   * `Liquidated` or `Defaulted` position is refused with `PositionNotClosed`. A position
   * holds one release. Publishing the same bytes again succeeds without a
   * write, so a relayer retry is harmless, and different bytes are refused
   * with `ReleaseAlreadyPublished`, so a stored release is never replaced.
   */
  publish_release_psbt: ({relayer, outpoint, psbt}: {relayer: string, outpoint: Outpoint, psbt: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a refresh_position_ttl transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Extend the TTL of a position entry, and of its ladder, escrow and rung
   * co-signature, to the full `entry_ttl_ledgers` window (180 days on
   * mainnet).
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
   * Construct and simulate a get_keeper_refund_due transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * USDC stroops of refunds a keeper can still collect with
   * `claim_keeper_refund`. Zero unless a payment by `refund_liquidation`
   * failed.
   */
  get_keeper_refund_due: ({keeper}: {keeper: string}, options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a set_max_total_borrowed transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Sets the cap on total outstanding borrows, in USDC stroops. Admin only.
   */
  set_max_total_borrowed: ({caller, max}: {caller: string, max: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a publish_rung_cosignature transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Stores the protocol's signature for the rung an open liquidation
   * selected, which makes that rung a transaction anyone can broadcast
   * (`get_liquidation_tx`).
   * 
   * Anyone may submit it, and it works while the pool is paused. The
   * submitter signs the call but has no role: the authority is the
   * signature itself, checked against `protocol_pubkey` over the rung the
   * contract rebuilds from the position and its ladder. A liquidation takes
   * one co-signature, for one transaction, and never replaces it.
   * 
   * Refused, checked in this order, with:
   * - `PositionNotFound`, or `LadderMissing` for a position with no ladder;
   * - `CosignTargetNotOpen` when the position has no open liquidation;
   * - `RungNotSelected` when `rung` is not the selected one;
   * - `AlreadyCosigned`, whatever `sig` is;
   * - `LadderSignatureHighS`, or `CosignatureInvalid` when `sig` is not the
   * protocol key's over that rung with SIGHASH_ALL. Two malformed values
   * abort the call instead, with nothing written (see
   * `spv_types::sig::recovers_to`).
   * 
   * # Parameters
   * - `sig` - `r || s || re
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
        "AAAAAAAABABCb3Jyb3cgVVNEQyBhZ2FpbnN0IGFuIGV4aXN0aW5nIEJUQyBkZXBvc2l0LgoKVGhlIHJlc3VsdGluZyBkZWJ0IG11c3Qga2VlcCB0aGUgcG9zaXRpb24ncyBjb2xsYXRlcmFsIHJhdGlvIGF0IG9yIGFib3ZlCmBtaW5fY29sbGF0ZXJhbF9yYXRpb19icGAgKDE1MCUpLiAgSW50ZXJlc3Qgc3RhcnRzIGFjY3J1aW5nIGltbWVkaWF0ZWx5LgoKT25seSB0aGUgZGVwb3NpdG9yIHdobyBjcmVhdGVkIHRoZSBwb3NpdGlvbiBjYW4gYm9ycm93IGFnYWluc3QgaXQsIGFuZApvbmx5IHdoaWxlIGl0cyBsYWRkZXIgaXMgc3RvcmVkIChgTGFkZGVyTWlzc2luZ2ApLgoKRXZlcnkgYm9ycm93LCBpbmNsdWRpbmcgYSB0b3AtdXAgb2YgYW4gZXhpc3RpbmcgbG9hbiwgYWxzbyByZXF1aXJlcwp0aGUgYGJpdGNvaW4tc3B2YCB0aXAgdG8gYmUgYmVsb3cgdGhlIHBvc2l0aW9uJ3MgYG1hdHVyaXR5X2hlaWdodGAsCmZpeGVkIGF0IGRlcG9zaXQgKDQsMzIwIGJsb2NrcyBiZWZvcmUgdGhlIHRpbWVsb2NrIGhlaWdodCBIIGJ5CmRlZmF1bHQpLCBhbmQgdGhlIHRpcCB0byBiZSBhdCBtb3N0IGBtYXhfdGlwX2FnZV9zZWNzYCBvbGQgYnkgaXRzCmhlYWRlciB0aW1lIGFuZCBieSB0aGUgbGVkZ2VyIHRpbWUgaXQgbGFzdCBjaGFuZ2VkLiBPdGhlcndpc2UgaXQKZmFpbHMgd2l0aCBgVGltZWxvY2tUb29Tb29uYCwgYFN0YWxlQml0Y29pblRpcGAgKG5vIHRpcCwgb3IgYW4gb2xkCmhlYWRlcikgb3IgYEJpdGNvaW5UaXBOb3RVcGRhdGVkYCAobm8gbmV3IHRpcCBmb3IgdG9vIGxvbmcpLiBBCnBvc2l0aW9uIGRlcG9zaXRlZCBhdCBvciBhZnRlciBpdHMgbWF0dXJpdHkgY2FuIG5ldmVyIGJvcnJvdzsgaXRzCmRlcG9zaXRvciBjbG9zZXMgaXQgd2l0aCBhIHplcm8gYHJlcGF5YC4KCkEgemVybyBvciBuZWdhdGl2ZSBgdXNkY19hbW91bnRgIGlzIHJlZnVzZWQgd2l0aCBgSW52YWxpZEJvcnJvd0Ftb3VudGAsCmFuZCBhbnkgYm9ycm93IHdpdGggYFBvb2xJbXBhaXJlZGAgd2hpbGUgdGhlIHN1cHBseSBpbmRleCBpcyBiZWxvdyBvAAAABmJvcnJvdwAAAAAAAwAAAAAAAAAIYm9ycm93ZXIAAAATAAAAAAAAAAhvdXRwb2ludAAAB9AAAAAIT3V0cG9pbnQAAAAAAAAAC3VzZGNfYW1vdW50AAAAAAsAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAABABSZWdpc3RlciBhIEJUQyBkZXBvc2l0IGJ5IHN1Ym1pdHRpbmcgYW4gU1BWIHByb29mLgoKVGhlIGNvbnRyYWN0OgoxLiBSZWJ1aWxkcyB0aGUgV3JpdHogcmVkZWVtIHNjcmlwdCBmcm9tIHRoZSBjb25maWd1cmVkIHByb3RvY29sIGtleSwKYHVzZXJfcHVia2V5YCBhbmQgYHRpbWVsb2NrX2hlaWdodGAsIGFuZCByZXF1aXJlcwpgcDJ3c2hfc2NyaXB0X3B1YmtleWAgdG8gYmUgZXhhY3RseSBpdHMgUDJXU0ggLSBzbyB0aGUgY29sbGF0ZXJhbCBpcwpwcm92YWJseSBsb2NrZWQgdW5kZXIgdGhlIHByb3RvY29sJ3MgY28tc2lnbmluZyBrZXkuCjIuIENhbGxzIHRoZSBgYml0Y29pbi1zcHZgIGNvbnRyYWN0IHRvIHZlcmlmeSB0aGUgdHJhbnNhY3Rpb24gaW5jbHVzaW9uLAphbmQgcmVxdWlyZXMgdGhlIHRpbWVsb2NrIHRvIGxpZSAxLDAwOC4uPTEwNSwwMDAgYmxvY2tzIGFib3ZlIHRoZQpibG9jayB0aGF0IGNvbmZpcm1lZCB0aGUgZGVwb3NpdC4KMy4gUGFyc2VzIHRoZSByYXcgdHJhbnNhY3Rpb24gb24tY2hhaW4gdG8gZmluZCB0aGUgb25lIFAyV1NIIG91dHB1dAptYXRjaGluZyBgcDJ3c2hfc2NyaXB0X3B1YmtleWAgYW5kIHJlYWQgdGhlIGRlcG9zaXRlZCBzYXRvc2hpCmFtb3VudC4KNC4gUmVidWlsZHMgdGhlIDEwIGxpcXVpZGF0aW9uIHRyYW5zYWN0aW9ucyBvZiB0aGF0IG91dHB1dCBhbmQgcmVxdWlyZXMKYGxhZGRlcmAgdG8gaG9sZCB0aGUgZGVwb3NpdG9yJ3Mgc2lnbmF0dXJlIG92ZXIgZWFjaC4KNS4gUmVjb3JkcyB0aGUgb3V0cHV0IGluIHRoZSBgYml0Y29pbi1zcHZgIHJlcGxheSByZWdpc3RyeSwgc28gaXQgY2FuCm5ldmVyIGJhY2sgYSBwb3NpdGlvbiBpbiB0aGlzIG9yIGFueSBvdGhlciBXcml0eiBwb29sIGFnYWluLgo2LiBDcmVhdGVzIHRoZSBgUG9zaXRpb25gIGFuZCBgTGFkZGVyYCBlbnRyaWVzIGluIHBlcnNpc3RlbnQgc3RvcmFnZS4KCkFmdGVyIHRoaXMgY2FsbCBzdWNjZWVkcyB0aGUgdXNlciBjYW4gYm9ycm93IFVTREMgYWdhaW5zdCB0aGUgcG9zaXRpb24uCgpUaGUgAAAAB2RlcG9zaXQAAAAACwAAAAAAAAAJZGVwb3NpdG9yAAAAAAAAEwAAAAAAAAAKYmxvY2tfaGFzaAAAAAAD7gAAACAAAAAAAAAADG1lcmtsZV9wcm9vZgAAA+oAAAPuAAAAIAAAAAAAAAAIdHhfaW5kZXgAAAAEAAAAAAAAAAZyYXdfdHgAAAAAAA4AAAAAAAAAE3Ayd3NoX3NjcmlwdF9wdWJrZXkAAAAADgAAAAAAAAAPdGltZWxvY2tfaGVpZ2h0AAAAAAQAAAAAAAAAC3VzZXJfcHVia2V5AAAAA+4AAAAhAAAAAAAAAAdrZXlfc2lnAAAAA+4AAABBAAAAAAAAAApwYXlvdXRfc3BrAAAAAAAOAAAAAAAAAAZsYWRkZXIAAAAAA+oAAAPuAAAAQQAAAAEAAAPpAAAH0AAAAAhPdXRwb2ludAAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAABABPcGVucyB0aGUgbGlxdWlkYXRpb24gb2YgYW4gdW5wYWlkIHBvc2l0aW9uIHRoYXQgaXMgZHVlIG9yCnVuZGVyY29sbGF0ZXJhbGl6ZWQsIGFuZCBob2xkcyB0aGUga2VlcGVyJ3MgVVNEQyBpbiBlc2Nyb3cgdW50aWwKYHNldHRsZV9saXF1aWRhdGlvbmAgb3IgYHJlZnVuZF9saXF1aWRhdGlvbmAuCgpUd28gdHJpZ2dlcnMgbWFrZSBhbiBgQWN0aXZlYCBwb3NpdGlvbiB3aXRoIGRlYnQgbGlxdWlkYXRhYmxlLCBhbmQgdGhlCmBsaXF1aWRhdGlvbl9vcGVuZWRgIGV2ZW50IHJlY29yZHMgd2hpY2ggb25lIGFwcGxpZWQ6Ci0gYE1hdHVyaXR5YDogdGhlIGBiaXRjb2luLXNwdmAgdGlwIGhhcyByZWFjaGVkIHRoZSBwb3NpdGlvbidzCmBtYXR1cml0eV9oZWlnaHRgLCB3aGF0ZXZlciBpdHMgaGVhbHRoLiBSZXBvcnRlZCB3aGVuIGJvdGggaG9sZC4KLSBgUHJpY2VgOiBiZWZvcmUgdGhhdCwgaXRzIGhlYWx0aCByYXRpbyBpcyBiZWxvdwpgbGlxdWlkYXRpb25fdGhyZXNob2xkX2JwYCAoMTIwJSkuCgpPdGhlcndpc2UgaXQgaXMgcmVmdXNlZCB3aXRoIGBQb3NpdGlvbkhlYWx0aHlgLCB3aXRoCmBOb3RoaW5nVG9MaXF1aWRhdGVgIHdoZW4gdGhlIHBvc2l0aW9uIG93ZXMgbm90aGluZywgb3Igd2l0aApgUG9zaXRpb25Ob3RBY3RpdmVgIHdoZW4gaXQgaXMgY2xvc2VkLCBiZWluZyBsaXF1aWRhdGVkLCBsaXF1aWRhdGVkIG9yCndyaXR0ZW4gb2ZmLiBCb3RoIHRyaWdnZXJzIG5lZWQgYSBmcmVzaCBvcmFjbGUgcHJpY2UKKGBPcmFjbGVQcmljZVN0YWxlYCwgYE9yYWNsZVByaWNlVW5hdmFpbGFibGVgKSwgYW5kIGJvdGggd29yayB3aGlsZSB0aGUKcG9vbCBpcyBwYXVzZWQuCgpQaGFzZSAxOiBvbmx5IHRoZSByZWdpc3RlcmVkIGBjb25maWcua2VlcGVyYCBtYXkgY2FsbCB0aGlzLCB3aGF0ZXZlcgppdHMgcmVjZW50IGFjdGl2aXR5LiBBbnkgb3RoZXIgY2FsbGVyLCB0aGUgYWRtaW4gYW5kIHRoZSBkZXBvc2l0b3IKaW5jbHVkZWQsIGlzIHJlZnVzZWQgd2l0aCBgTm90S2VlcGVyYCBiZWZvcmUgYW55dGhpAAAACWxpcXVpZGF0ZQAAAAAAAAMAAAAAAAAABmtlZXBlcgAAAAAAEwAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAAAAAAttYXhfdXNkY19pbgAAAAALAAAAAQAAA+kAAAfQAAAAEkxpcXVpZGF0aW9uUmVjZWlwdAAAAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAABABXcml0ZXMgb2ZmIHRoZSBkZWJ0IG9mIGEgZGVmYXVsdGVkIHBvc2l0aW9uLiBQZXJtaXNzaW9ubGVzczogYW55b25lCm1heSBjYWxsIGl0LCBpdCBuZWVkcyBubyBzaWduYXR1cmUgYW5kIG1vdmVzIG5vIFVTREMsIGFuZCBpdCB3b3Jrcwp3aGlsZSB0aGUgcG9vbCBpcyBwYXVzZWQuCgpBIHBvc2l0aW9uIGlzIGluIGRlZmF1bHQgd2hlbiBpdCBpcyBgQWN0aXZlYCwgb3dlcyBkZWJ0LCBhbmQgdGhlCmBiaXRjb2luLXNwdmAgdGlwIGhhcyByZWFjaGVkIGl0cyB0aW1lbG9jayBoZWlnaHQgSCBtaW51cyAyODc6CmV4YWN0bHkgd2hlcmUgYGxpcXVpZGF0ZWAgc3RvcHMgKGBIID49IHRpcCArIExJUVVJREFUSU9OX0NVVE9GRl9CTE9DS1NgCm5vIGxvbmdlciBob2xkcyksIHNvIGZyb20gaXRzIG1hdHVyaXR5IG9uIGEgZGVidCBpcyBhbHdheXMgZWl0aGVyCmxpcXVpZGF0YWJsZSBvciB3cml0dGVuIG9mZiwgbmV2ZXIgYm90aC4gRnJvbSB0aGUgZGVmYXVsdCBvbiB0aGUKcHJvdG9jb2wgY2FuIG5vIGxvbmdlciBlbmZvcmNlIGNvbGxlY3Rpb246IGxpcXVpZGF0aW9uIGlzIGNsb3NlZCwgYW5kIHRoZSBib3Jyb3dlciBjYW4KcmVjbGFpbSB0aGUgQml0Y29pbiBhbG9uZSBmcm9tIGJsb2NrIEggKyAxLiBBIHZvbHVudGFyeSBgcmVwYXlgIGlzCnN0aWxsIGFjY2VwdGVkIHVudGlsIHNvbWVvbmUgd3JpdGVzIHRoZSBwb3NpdGlvbiBvZmY7IG9uY2UKYHdyaXRlX29mZmAgaXMgY2FsbGVkLCBpdCB3aW5zIGFuZCB0aGUgcG9zaXRpb24gY2FuIG5vIGxvbmdlciBiZQpyZXBhaWQuCgpUaGUgZGVidCwgd2l0aCBpbnRlcmVzdCBhY2NydWVkIHRvIHRoaXMgbGVkZ2VyLCBsZWF2ZXMKYHRvdGFsX2JvcnJvd2VkYCwgc28gaXQgc3RvcHMgYWNjcnVpbmcgaW50ZXJlc3QsIHN0b3BzIGNvdW50aW5nIGluCnV0aWxpemF0aW9uLCBhbmQgc3RvcHMgYmVpbmcgY3JlZGl0ZWQgdG8gdGhlIGxlbmRlcnMgYW5kIHRoZSByZXNlcnZlLgpUaGUgbG9zcyBpcyBhYnNvcmJlZCBieSBgbG9zczo6YWJzb3JiX2xvc3NgOiB0aGUgcmVzAAAACXdyaXRlX29mZgAAAAAAAAEAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAABABCcmluZ3MgVVNEQyBmcm9tIGBmcm9tYCBpbnRvIGFuIGltcGFpcmVkIHBvb2wgdG8gcmVwYWlyIGEgbG9zcyBpbgpmdWxsLCBhbmQgcmV0dXJucyBob3cgbXVjaCBpdCB1c2VkLiBQZXJtaXNzaW9ubGVzczogYGZyb21gIHNpZ25zIGFuZApwYXlzLCBubyBvdGhlciBhdXRob3JpemF0aW9uIGlzIG5lZWRlZCwgYW5kIGl0IHdvcmtzIHdoaWxlIHRoZSBwb29sCmlzIHBhdXNlZC4gQSBjb3ZlciBpcyB2b2x1bnRhcnk7IG5vdGhpbmcgaW4gdGhlIHByb3RvY29sIGNvbW1pdHMKYW55b25lIHRvIG1ha2Ugb25lLgoKQSBjb3ZlciBwYXlzIHRoZSB3aG9sZSBuZWVkIG9yIGlzIHJlZnVzZWQ6IGBhbW91bnRgIG11c3QgYmUgYXQgbGVhc3QKYGdldF9yZWNvdmVyeV9uZWVkYCBhdCBleGVjdXRpb24sIGFuZCBwYXllcnMgd2hvIHdhbnQgdG8gc2hhcmUgYSBjb3Zlcgpwb29sIHRoZWlyIGZ1bmRzIGZpcnN0LiBUaGUgbmVlZCBwYXlzIGB1bmFic29yYmVkX2xvc3NgIGZpcnN0LCB0aGVuCnJlc3RvcmVzIGBzdXBwbHlfaW5kZXhgIGZvciBldmVyeSBsZW5kZXIgYXQgb25jZSwgaW4gcHJvcG9ydGlvbiB0bwp0aGVpciBzY2FsZWQgYmFsYW5jZSwgdG8gYHJlY292ZXJ5X2luZGV4YCwgdGhlIGluZGV4IGp1c3QgYmVmb3JlIHRoZQpsb3NzIHRoYXQgaW1wYWlyZWQgdGhlIHBvb2wsIGFuZCBuZXZlciBhYm92ZSBpdC4gU28gZWFjaCBsZW5kZXIgaXMKcmVzdG9yZWQgdG8gYXQgbW9zdCB0aGUgdmFsdWUgdGhleSBoZWxkIGJlZm9yZSB0aGF0IGxvc3MsIGFuZCBsZW5kZXIKYXNzZXRzIHJpc2UgYnkgYXQgbW9zdCB0aGUgVVNEQyBicm91Z2h0IGluLiBUaGUgY292ZXIgY2xlYXJzCmByZWNvdmVyeV9pbmRleGAgYW5kIHJlb3BlbnMgdGhlIHBvb2wgdG8gc3VwcGx5IGFuZCBib3Jyb3dzLgoKVGhlIGNvbnRyYWN0IHB1bGxzIGV4YWN0bHkgYGFtb3VudGAsIHRoZSBhbW91bnQgYGZyb21gIHNpZ25lZCBmb3IsCmFuZCBzZW5kcyBiYWNrIGBhbW91bnQgLSB1c2VkYCBpbiB0aGUgc2FtZSBjYWxsLiBJbnRlcmVzdCBvbmx5IGxvAAAACmNvdmVyX2xvc3MAAAAAAAIAAAAAAAAABGZyb20AAAATAAAAAAAAAAZhbW91bnQAAAAAAAsAAAABAAAD6QAAAAsAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAIZUaGUgbGF0ZXN0IGxpcXVpZGF0aW9uIG9mIGEgcG9zaXRpb24gb24gdGhlIHRlcm1zIGl0IHdhcyBvcGVuZWQgd2l0aCwKb3Blbiwgc2V0dGxlZCBvciByZWZ1bmRlZCwgb3IgYE5vbmVgIGlmIGl0IHdhcyBuZXZlciBsaXF1aWRhdGVkLgAAAAAACmdldF9lc2Nyb3cAAAAAAAEAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAEAAAPoAAAH0AAAAAZFc2Nyb3cAAA==",
        "AAAAAAAAAEJUaGUgcmVnaXN0ZXJlZCBrZWVwZXIncyBTdGVsbGFyIGFkZHJlc3MgYW5kIEJpdGNvaW4gb3V0cHV0IHNjcmlwdC4AAAAAAApnZXRfa2VlcGVyAAAAAAAAAAAAAQAAA+kAAAfQAAAACktlZXBlckluZm8AAAAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAATBSZXR1cm5zIHRoZSBwcmUtc2lnbmVkIGxpcXVpZGF0aW9uIHRyYW5zYWN0aW9ucyBvZiBhIHBvc2l0aW9uLCB3aGF0ZXZlcgppdHMgc3RhdHVzLCBvciBgTm9uZWAgaWYgdGhlcmUgaXMgbm8gc3VjaCBwb3NpdGlvbi4KCkhvbGRzIHdoYXQgZWFjaCBydW5nIGlzIGJ1aWx0IGZyb20gZXhjZXB0IHRoZSB2YXVsdCBzY3JpcHQsIHdoaWNoIGlzCmBzcHZfdHlwZXM6OnNjcmlwdDo6cmVkZWVtX3NjcmlwdGAgb2YgdGhlIHByb3RvY29sIGtleSBhbmQgdGhlCnBvc2l0aW9uJ3MgYHVzZXJfcHVia2V5YCBhbmQgYHRpbWVsb2NrX2hlaWdodGAuAAAACmdldF9sYWRkZXIAAAAAAAEAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAEAAAPoAAAH0AAAAApMYWRkZXJWaWV3AAA=",
        "AAAAAAAAArJVcGRhdGVzIHRoZSBvcmFjbGUgY29udHJhY3QgYWRkcmVzcyB1c2VkIGZvciBCVEMvVVNEIHByaWNpbmcuIEFkbWluIG9ubHkuCgpBcyBvZiAyMDI2LTA5LTE3LCBgb3JhY2xlOjpnZXRfYnRjX3ByaWNlX3N0cm9vcHNgIGNhbGxzIHRoaXMgYWRkcmVzcwpsaXZlIHZpYSBSZWZsZWN0b3IncyBTRVAtNDAgaW50ZXJmYWNlIChgbGFzdHByaWNlYC9gZGVjaW1hbHNgKSAtIGl0IGlzCm5vIGxvbmdlciBhIHN0dWIsIGFuZCBjaGFuZ2luZyB0aGlzIGFkZHJlc3MgY2hhbmdlcyByZWFsIHByaWNpbmcKaW1tZWRpYXRlbHksIGluY2x1ZGluZyBmb3IgYW55IGBib3Jyb3dgL2BsaXF1aWRhdGVgLwpgZ2V0X2hlYWx0aF9yYXRpb19icGAgY2FsbCBhbHJlYWR5IGluIGZsaWdodCBpbiB0aGUgc2FtZSBsZWRnZXIuClBvaW50IHRoaXMgYXQgYSBjb250cmFjdCB0aGF0IGRvZXMgbm90IGdlbnVpbmVseSBzcGVhayBSZWZsZWN0b3IncwpgbGFzdHByaWNlYC9gZGVjaW1hbHNgIHNoYXBlIGFuZCBwcmljZS1kZXBlbmRlbnQgY2FsbHMgdHJhcCB3aXRoIGEKaG9zdCBlcnJvciAob3IgcmV0dXJuIGBPcmFjbGVQcmljZVVuYXZhaWxhYmxlYCBpZiB0aGUgY29udHJhY3QKZXhpc3RzIGJ1dCByZXBvcnRzIG5vIHByaWNlKSAtIGJvdGggZmFpbCBjbG9zZWQsIG5laXRoZXIgc2lsZW50bHkKbWlzcHJpY2luZyAtIHNlZSBgb3JhY2xlLnJzYC4AAAAAAApzZXRfb3JhY2xlAAAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAACm5ld19vcmFjbGUAAAAAABMAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAdNQYXVzZXMgb3IgdW5wYXVzZXMgbmV3IGRlcG9zaXRzL2JvcnJvd3MvVVNEQyBzdXBwbHkuIEFkbWluIG9ubHkuCgpBIHBhdXNlIG5ldmVyIGFmZmVjdHMgZXhpc3RpbmcgcG9zaXRpb25zOiBgcmVwYXlgLCBgd2l0aGRyYXdfc3VwcGx5YCwKYGxpcXVpZGF0ZWAsIGBwdWJsaXNoX3J1bmdfY29zaWduYXR1cmVgLCBgc2V0dGxlX2xpcXVpZGF0aW9uYCwKYHJlZnVuZF9saXF1aWRhdGlvbmAsIGBjbGFpbV9vdmVyc2hvb3RgLCBgY2xhaW1fa2VlcGVyX3JlZnVuZGAgYW5kCmBwdWJsaXNoX3JlbGVhc2VfcHNidGAgYWxsIGlnbm9yZSBgQ29uZmlnOjpwYXVzZWRgIGJ5CmRlc2lnbiwgc28gdXNlcnMgY2FuIGFsd2F5cyBleGl0LiBUaGlzIGlzIGFuIGVtZXJnZW5jeSBicmFrZSBvbiBuZXcKZXhwb3N1cmUsIG5vdCBhIGZyZWV6ZSAtIHNlZSBgZG9jcy9hcmNoaXRlY3R1cmUvY29udHJhY3QtbWlncmF0aW9uLXJ1bmJvb2subWRgLgAAAAAKc2V0X3BhdXNlZAAAAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAAZwYXVzZWQAAAAAAAEAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAIJSZXR1cm5zIHRoZSB1bnNpZ25lZCBzZXJpYWxpemF0aW9uIG9mIHJ1bmcgYHJ1bmdgICgwIHRvIDkpIG9mIGEKcG9zaXRpb24ncyBsYWRkZXIsIG9yIGBOb25lYCBpZiB0aGVyZSBpcyBubyBzdWNoIHBvc2l0aW9uIG9yIHJ1bmcuAAAAAAALZ2V0X3J1bmdfdHgAAAAAAgAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAAAAAARydW5nAAAABAAAAAEAAAPoAAAADg==",
        "AAAAAAAAAFJVcGRhdGVzIHRoZSByZWxheWVyIGFkZHJlc3MgYXV0aG9yaXplZCB0byBjYWxsIGBwdWJsaXNoX3JlbGVhc2VfcHNidGAuCkFkbWluIG9ubHkuAAAAAAALc2V0X3JlbGF5ZXIAAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAAtuZXdfcmVsYXllcgAAAAATAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAbFMZW5kZXIgc3VwcGxpZXMgVVNEQyB0byB0aGUgcG9vbCwgbWFraW5nIGl0IGF2YWlsYWJsZSBmb3IgYm9ycm93aW5nLgpUaGUgZGVwb3NpdCBpcyBzdG9yZWQgYXMgc2NhbGVkIHVuaXRzLCBzbyB0aGUgbGVuZGVyJ3MgYmFsYW5jZSBncm93cwp3aXRoIGBzdXBwbHlfaW5kZXhgIGFzIGJvcnJvd2VycyBwYXkgaW50ZXJlc3QsIGFuZCBmYWxscyB3aXRoIGl0IGlmIGEKd3JpdHRlbi1vZmYgZGVidCBvciBhIGxpcXVpZGF0aW9uJ3Mgc2hvcnRmYWxsIGV4Y2VlZHMgdGhlIHJlc2VydmUuCgpSZWZ1c2VkIHdpdGggYFBvb2xJbXBhaXJlZGAgd2hpbGUgdGhlIHN1cHBseSBpbmRleCBpcyBiZWxvdyBvbmUgdGVudGgKb2YgaXRzIHN0YXJ0aW5nIHZhbHVlIG9yIGEgbG9zcyB3YXMgbGVmdCB1bmFic29yYmVkIChzZWUgYHdyaXRlX29mZmAKYW5kIGBjb3Zlcl9sb3NzYCkuAAAAAAAAC3N1cHBseV91c2RjAAAAAAIAAAAAAAAACHN1cHBsaWVyAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAD1UaGUgY29uZmlndXJlZCBndWFyZGlhbiwgb3IgYE5vbmVgIHdoZW4gdGhlIHJvbGUgaXMgZGlzYWJsZWQuAAAAAAAADGdldF9ndWFyZGlhbgAAAAAAAAABAAAD6AAAABM=",
        "AAAAAAAAAZpSZXR1cm5zIHRoZSBwb3NpdGlvbiBmb3IgdGhlIGdpdmVuIGNvbGxhdGVyYWwgb3V0cG9pbnQsIG9yIGBOb25lYC4KCkFuIGBBY3RpdmVgIHBvc2l0aW9uIGNvbWVzIGJhY2sgd2l0aCBpbnRlcmVzdCBhY2NydWVkIHRvIHRoZSBjdXJyZW50CmxlZGdlciwgYXMgdGhlIG5leHQgd3JpdGUgd291bGQgY29tcHV0ZSBpdDogYHVzZGNfZGVidGAgaW5jbHVkZXMgaXQsCmFuZCBgZGVidF9pbmRleGAgYW5kIGBsYXN0X3VwZGF0ZV9sZWRnZXJgIGFyZSB0aGUgcHJvamVjdGVkIGJvcnJvdwppbmRleCBhbmQgdGhlIGN1cnJlbnQgbGVkZ2VyLiBOb3RoaW5nIGlzIHdyaXR0ZW4uIGBDbG9zZWRgLApgTGlxdWlkYXRpbmdgLCBgTGlxdWlkYXRlZGAgYW5kIGBEZWZhdWx0ZWRgIHBvc2l0aW9ucyBhcmUgcmV0dXJuZWQgYXMKc3RvcmVkLgAAAAAADGdldF9wb3NpdGlvbgAAAAEAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAEAAAPoAAAH0AAAAAhQb3NpdGlvbg==",
        "AAAAAAAAASFTZXRzIHRoZSBndWFyZGlhbiwgdGhlIG9uZSBhY2NvdW50IGJlc2lkZXMgdGhlIGFkbWluIHRoYXQgY2FuIHBhdXNlCnRoZSBwb29sLCBvciBkaXNhYmxlcyB0aGUgcm9sZSB3aXRoIGBOb25lYC4gQWRtaW4gb25seS4KClRoZSBndWFyZGlhbiBpcyBzZXQgYWZ0ZXIgZGVwbG95bWVudDogdGhlcmUgaXMgbm9uZSB1bnRpbCB0aGUgYWRtaW4KY2FsbHMgdGhpcy4gSXQgY2FuIG9ubHkgY2FsbCBgZ3VhcmRpYW5fcGF1c2VgOyBpdCBjYW5ub3QgdW5wYXVzZSwgYW5kCml0IGhhcyBubyBvdGhlciBwcml2aWxlZ2UuAAAAAAAADHNldF9ndWFyZGlhbgAAAAIAAAAAAAAABmNhbGxlcgAAAAAAEwAAAAAAAAAIZ3VhcmRpYW4AAAPoAAAAEwAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAABABSdW5zIGV4YWN0bHkgb25jZSwgYXRvbWljYWxseSwgYXMgcGFydCBvZiBkZXBsb3ltZW50IChgX19jb25zdHJ1Y3RvcmApOgpubyBzZXBhcmF0ZSBpbml0aWFsaXplIHRyYW5zYWN0aW9uIGV4aXN0cyBmb3IgYW55b25lIHRvIGZyb250LXJ1bgooR0hTQS00MjJtLWY3M3gtZmg1OCkuCgojIFBhcmFtZXRlcnMKLSBgYWRtaW5gICAgICAgICAgIC0gVGhlIG9ubHkgY2FsbGVyIHRoZSBhZG1pbiBzZXR0ZXJzIGFjY2VwdC4KLSBgc3B2X2NvbnRyYWN0YCAgIC0gRGVwbG95ZWQgYGJpdGNvaW4tc3B2YCBTb3JvYmFuIGNvbnRyYWN0IGFkZHJlc3MuCi0gYHVzZGNfdG9rZW5gICAgICAtIFVTREMgU3RlbGxhciBBc3NldCBDb250cmFjdCBhZGRyZXNzLgotIGBvcmFjbGVgICAgICAgICAgLSBSZWZsZWN0b3IncyBleHRlcm5hbC1wcmljZXMgU0VQLTQwIG9yYWNsZSBhZGRyZXNzCihzZWUgZG9jcy9yZXNlYXJjaC9vcmFjbGUtZGVzaWduLm1kKS4gUHl0aApjcm9zcy1jaGVjayBub3QgeWV0IHdpcmVkIC0gc2luZ2xlLXNvdXJjZSB1bnRpbAppdCBpcy4KLSBga2VlcGVyYCAgICAgICAgIC0gVHJ1c3RlZCBsaXF1aWRhdGlvbiBrZWVwZXIgKFBoYXNlIDEpLiBGaXhlZCBmb3IgdGhlCmNvbnRyYWN0J3MgbGlmZXRpbWUuCi0gYGtlZXBlcl9zY3JpcHRfcHVia2V5YCAtIEJpdGNvaW4gb3V0cHV0IHNjcmlwdCB0aGUga2VlcGVyIGlzIHBhaWQgdG86ClAyV1BLSCwgUDJXU0ggb3IgUDJUUiwgZWxzZQpgSW52YWxpZEtlZXBlclNjcmlwdGAuIEZpeGVkIGxpa2UgYGtlZXBlcmAsCmJlY2F1c2UgYm9ycm93ZXJzIHNpZ24gdHJhbnNhY3Rpb25zIHRoYXQgcGF5IGl0LgotIGByZWxheWVyYCAgICAgICAgLSBBdXRvLWNvc2lnbiByZWxheWVyIHdhdGNoZXIgYWRkcmVzcy4KLSBgcHJvdG9jb2xfcHVia2V5YC0gVGhlIHByb3RvY29sJ3MgMzMtYnl0ZSBjb21wcmVzc2VkIEJpdGNvaW4KY28tc2lnbmluZyBrZXk7IGV2ZXJ5IGRlcG9zaXQgbXVzdCBiZSBsb2NrZWQKdW5kZXIgYSBzY3JpcHQgdGhhdCBjb250YWlucyBpdC4KLSBgAAAADV9fY29uc3RydWN0b3IAAAAAAAALAAAAAAAAAAVhZG1pbgAAAAAAABMAAAAAAAAADHNwdl9jb250cmFjdAAAABMAAAAAAAAACnVzZGNfdG9rZW4AAAAAABMAAAAAAAAABm9yYWNsZQAAAAAAEwAAAAAAAAAGa2VlcGVyAAAAAAATAAAAAAAAABRrZWVwZXJfc2NyaXB0X3B1YmtleQAAAA4AAAAAAAAAB3JlbGF5ZXIAAAAAEwAAAAAAAAAPcHJvdG9jb2xfcHVia2V5AAAAA+4AAAAhAAAAAAAAABFtaW5fY29uZmlybWF0aW9ucwAAAAAAAAQAAAAAAAAAFG1pbl9kZXBvc2l0X3NhdG9zaGlzAAAABgAAAAAAAAARZW50cnlfdHRsX2xlZGdlcnMAAAAAAAAEAAAAAA==",
        "AAAAAAAAAfxTZXRzIGhvdyBsb25nIHBlci11c2VyIGVudHJpZXMgKHBvc2l0aW9ucywgc3VwcGx5IGJhbGFuY2VzLCByZWxlYXNlClBTQlRzKSBhcmUga2VwdCBsaXZlLCBpbiBsZWRnZXJzLiBBZG1pbiBvbmx5LiBTYW1lIGJvdW5kcyBhcyB0aGUKY29uc3RydWN0b3IncyBgZW50cnlfdHRsX2xlZGdlcnNgLgoKUmVudCBpcyBwcmljZWQgYXQgdGhlIGxlZGdlciB0aGF0IGNyZWF0ZXMgb3IgZXh0ZW5kcyBhbiBlbnRyeSwgYW5kIG9uCmEgbmV0d29yayB3aG9zZSBsaXZlIHN0YXRlIGlzIGFib3ZlIGl0cyB0YXJnZXQgc2l6ZSB0aGF0IHByaWNlIG1vdmVzCmJ5IHRoZSBob3VyOyB0aGlzIGxldHMgdGhlIHdpbmRvdyBmb2xsb3cgaXQgd2l0aG91dCBhIHJlZGVwbG95LiBJdAphcHBsaWVzIHRvIGVudHJpZXMgd3JpdHRlbiBvciB0b3VjaGVkIGFmdGVyIHRoZSBjaGFuZ2Ugb25seTogYW4KZXhpc3RpbmcgZW50cnkga2VlcHMgaXRzIFRUTCB1bnRpbCBhIGNhbGwgdG9wcyBpdCB1cCBvciByZWZyZXNoZXMgaXQuAAAADXNldF9lbnRyeV90dGwAAAAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAAEWVudHJ5X3R0bF9sZWRnZXJzAAAAAAAABAAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAwJQYXVzZXMgbmV3IGRlcG9zaXRzLCBib3Jyb3dzIGFuZCBVU0RDIHN1cHBseS4gR3VhcmRpYW4gb25seS4KClNldHMgdGhlIHNhbWUgYENvbmZpZzo6cGF1c2VkYCBmbGFnIGFzIGBzZXRfcGF1c2VkYCwgc28gdGhlIHBhdXNlIGhhcwpleGFjdGx5IGl0cyBzZW1hbnRpY3M6IGByZXBheWAsIGB3aXRoZHJhd19zdXBwbHlgLCBgbGlxdWlkYXRlYCwKYHB1Ymxpc2hfcnVuZ19jb3NpZ25hdHVyZWAsIGBzZXR0bGVfbGlxdWlkYXRpb25gLCBgcmVmdW5kX2xpcXVpZGF0aW9uYCwKYGNsYWltX292ZXJzaG9vdGAsIGBjbGFpbV9rZWVwZXJfcmVmdW5kYCBhbmQgYHB1Ymxpc2hfcmVsZWFzZV9wc2J0YAprZWVwIHdvcmtpbmcgYW5kIGV2ZXJ5IHVzZXIgY2FuIHN0aWxsIGV4aXQuClRoZSBndWFyZGlhbiBjYW5ub3QgdW5wYXVzZTsgb25seSB0aGUgYWRtaW4gY2FuLCB3aXRoIGBzZXRfcGF1c2VkYC4KQSBzdG9sZW4gZ3VhcmRpYW4ga2V5IGNhbiB0aGVyZWZvcmUgY2F1c2UgYSBwYXVzZSBhbmQgbm90aGluZyBtb3JlLgoKUmVmdXNlZCB3aXRoIGBVbmF1dGhvcml6ZWRgIHdoZW4gbm8gZ3VhcmRpYW4gaXMgc2V0IG9yIGBndWFyZGlhbmAgaXMKbm90IHRoZSBjb25maWd1cmVkIG9uZS4gT24gYSBwb29sIHRoYXQgaXMgYWxyZWFkeSBwYXVzZWQgdGhlIGNhbGwKc3VjY2VlZHMgd2l0aG91dCBhIHdyaXRlIG9yIGFuIGV2ZW50LCBzbyBgZ3VhcmRpYW5fcGF1c2VkYCBpcyBlbWl0dGVkCm9ubHkgd2hlbiB0aGUgZ3VhcmRpYW4gYWN0dWFsbHkgcGF1c2VkIHRoZSBwb29sLgAAAAAADmd1YXJkaWFuX3BhdXNlAAAAAAABAAAAAAAAAAhndWFyZGlhbgAAABMAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAi1QYXlzIGEgcG9zaXRpb24ncyBkZXBvc2l0b3IgdGhlIG92ZXJzaG9vdCBpdHMgc2V0dGxlbWVudCBjb3VsZCBub3QKZGVsaXZlciwgYW5kIHJldHVybnMgdGhlIGFtb3VudC4gUGVybWlzc2lvbmxlc3M6IGFueW9uZSBtYXkgY2FsbCBpdCwgaXQKbmVlZHMgbm8gc2lnbmF0dXJlLCBpdCB3b3JrcyB3aGlsZSB0aGUgcG9vbCBpcyBwYXVzZWQsIGFuZCBpdCBuZXZlcgpwYXlzIGFueW9uZSBidXQgdGhlIGRlcG9zaXRvci4KClJlZnVzZWQgd2l0aCBgRXNjcm93Tm90Rm91bmRgIHdoZW4gdGhlIHBvc2l0aW9uIHdhcyBuZXZlciBsaXF1aWRhdGVkLAphbmQgd2l0aCBgTm90aGluZ1RvQ2xhaW1gIHdoZW4gbm90aGluZyBpcyBvd2VkOiB0aGUgZXNjcm93IGlzIHN0aWxsCm9wZW4sIHdhcyByZWZ1bmRlZCwgaGFkIG5vIG92ZXJzaG9vdCwgb3Igd2FzIGFscmVhZHkgcGFpZC4gV2hpbGUgdGhlCmRlcG9zaXRvcidzIGFjY291bnQgc3RpbGwgY2Fubm90IHJlY2VpdmUgVVNEQyB0aGUgY2FsbCBmYWlscyB3aXRoIHRoZQp0b2tlbidzIGVycm9yLCBhbmQgdGhlIGFtb3VudCBzdGF5cyBvd2VkLgAAAAAAAA9jbGFpbV9vdmVyc2hvb3QAAAAAAQAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAQAAA+kAAAALAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAIpPbGRlc3QgdGhlIGBiaXRjb2luLXNwdmAgdGlwIG1heSBiZSwgaW4gc2Vjb25kcywgZm9yIGBib3Jyb3dgLApgbGlxdWlkYXRlYCBhbmQgYHJlZnVuZF9saXF1aWRhdGlvbmAgdG8gcmVseSBvbiBpdCAoc2VlIGBzZXRfbWF4X3RpcF9hZ2VgKS4AAAAAAA9nZXRfbWF4X3RpcF9hZ2UAAAAAAAAAAAEAAAPpAAAABgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAD1Qb29sIHRvdGFscyBwcm9qZWN0ZWQgdG8gdGhlIGN1cnJlbnQgbGVkZ2VyLCBpbiBVU0RDIHN0cm9vcHMuAAAAAAAAD2dldF9wb29sX3RvdGFscwAAAAAAAAAAAQAAB9AAAAAKUG9vbFRvdGFscwAA",
        "AAAAAAAAAV1TZXRzIGhvdyBvbGQgdGhlIGBiaXRjb2luLXNwdmAgdGlwIG1heSBiZSwgaW4gc2Vjb25kcywgZm9yIGBib3Jyb3dgLApgbGlxdWlkYXRlYCBhbmQgYHJlZnVuZF9saXF1aWRhdGlvbmAgdG8gcmVseSBvbiBpdDogaXRzIGhlYWRlciB0aW1lIGZvcgphbGwsIGFuZCBmb3IgYGJvcnJvd2AgYWxzbyB0aGUgbGVkZ2VyIHRpbWUgaXQgbGFzdCBjaGFuZ2VkLiBBZG1pbiBvbmx5OyAxIHRvIDQ4CmhvdXJzLiBUaGUgcmVmdW5kIGRlYWRsaW5lIGNvdW50cyBmcm9tIHRoYXQgdGlwLCBzbyBhIGxpbWl0IG5lYXIgYSBkYXkKb3IgYWJvdmUgY2FuIGxlYXZlIGEgbGlxdWlkYXRpb24gbm8gdGltZSB0byBiZSBjby1zaWduZWQuAAAAAAAAD3NldF9tYXhfdGlwX2FnZQAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAABHNlY3MAAAAGAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAHdMZW5kZXIgd2l0aGRyYXdzIFVTREMgZnJvbSB0aGUgcG9vbCwgdXAgdG8gdGhlIGN1cnJlbnQgdmFsdWUgb2YgdGhlaXIKc2NhbGVkIGJhbGFuY2UgKHByaW5jaXBhbCBwbHVzIGFjY3J1ZWQgaW50ZXJlc3QpLgAAAAAPd2l0aGRyYXdfc3VwcGx5AAAAAAIAAAAAAAAACHN1cHBsaWVyAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAEFUaGUgYm9ycm93IGluZGV4IHByb2plY3RlZCB0byB0aGUgY3VycmVudCBsZWRnZXIsIHNjYWxlZCBieSAxZTE4LgAAAAAAABBnZXRfYm9ycm93X2luZGV4AAAAAAAAAAEAAAAL",
        "AAAAAAAAAJZSZXR1cm5zIHRoZSByZWxheWVyLXB1Ymxpc2hlZCByZWxlYXNlIFBTQlQgZm9yIGEgcG9zaXRpb24sIG9yIGBOb25lYAppZiB0aGUgcmVsYXllciBoYXNuJ3QgcHVibGlzaGVkIG9uZSB5ZXQgKG9yIHRoZSBwb3NpdGlvbiB3YXMgbmV2ZXIKZnVsbHkgcmVwYWlkKS4AAAAAABBnZXRfcmVsZWFzZV9wc2J0AAAAAQAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAQAAA+gAAAAO",
        "AAAAAAAAAEFUaGUgc3VwcGx5IGluZGV4IHByb2plY3RlZCB0byB0aGUgY3VycmVudCBsZWRnZXIsIHNjYWxlZCBieSAxZTE4LgAAAAAAABBnZXRfc3VwcGx5X2luZGV4AAAAAAAAAAEAAAAL",
        "AAAAAAAAAEFXaGV0aGVyIHRoZSBwcm90b2NvbCdzIHNpZ25hdHVyZSBmb3IgdGhlIHNlbGVjdGVkIHJ1bmcgaXMgc3RvcmVkLgAAAAAAABBpc19ydW5nX2Nvc2lnbmVkAAAAAQAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAQAAAAE=",
        "AAAAAAAAAkZVcGRhdGVzIHRoZSBiaXRjb2luLXNwdiBjb250cmFjdCBldmVyeSBsYXRlciBjYWxsIHJlYWRzOiB0aGUgcHJvb2ZzIG9mCmBkZXBvc2l0YCBhbmQgYHNldHRsZV9saXF1aWRhdGlvbmAsIGFuZCB0aGUgQml0Y29pbiB0aXAuIEFkbWluIG9ubHkuCkRlcG9zaXRzIGFscmVhZHkgY3JlZGl0ZWQgYXJlIG5vdCB2ZXJpZmllZCBhZ2Fpbi4KCkFuIG9wZW4gZXNjcm93IHNldHRsZXMgYWdhaW5zdCB0aGUgY29udHJhY3Qgc2V0IHdoZW4gdGhlIHByb29mIGlzCnN1Ym1pdHRlZCwgbm90IHdoZW4gaXQgd2FzIG9wZW5lZCwgYW5kIGEgcnVuZyBtaW5lZCBhdCBvciBiZWxvdyB0aGUKbmV3IGNvbnRyYWN0J3MgY2hlY2twb2ludCBjYW4gbmV2ZXIgYmUgcHJvdmVuIHRoZXJlLiBDaGFuZ2UgaXQgb25seQp3aGlsZSBgdG90YWxfcGVuZGluZ19saXF1aWRhdGlvbmAgaXMgemVybzsgcG9pbnRpbmcgYmFjayB0byB0aGUKcHJldmlvdXMgY29udHJhY3QgbWFrZXMgdGhlIGVzY3JvdyBwcm92YWJsZSBhZ2Fpbi4gVGhlIGRlYWRsaW5lIG9mCmByZWZ1bmRfbGlxdWlkYXRpb25gIGlzIG1lYXN1cmVkIG9uIHRoZSBjb250cmFjdCBzZXQsIHRvby4AAAAAABBzZXRfc3B2X2NvbnRyYWN0AAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAABBuZXdfc3B2X2NvbnRyYWN0AAAAEwAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAZBUaGUgVVNEQywgaW4gc3Ryb29wcywgYSBgY292ZXJfbG9zc2Agd291bGQgdXNlIG5vdyB0byByZXBhaXIgdGhlIHBvb2wKaW4gZnVsbDogYW55IGB1bmFic29yYmVkX2xvc3NgIHBsdXMgd2hhdCByZXN0b3JlcyBgc3VwcGx5X2luZGV4YCB0bwpgcmVjb3ZlcnlfaW5kZXhgLCByb3VuZGVkIHVwLCBvbiB0aGUgc3RhdGUgcHJvamVjdGVkIHRvIHRoZSBjdXJyZW50CmxlZGdlciwgYW5kIHRoZSBsZWFzdCBhIGBjb3Zlcl9sb3NzYCBtdXN0IG9mZmVyLiBgMGAgd2hlbiB0aGUgcG9vbCBpcwpub3QgaW1wYWlyZWQsIG9yIHdoZW4gbm8gbGVuZGVyIGhvbGRzIGEgY2xhaW0gYW5kIG5vdGhpbmcgaXMKdW5hYnNvcmJlZC4gYE92ZXJmbG93YCB3aGVuIHRoZSBuZWVkIGRvZXMgbm90IGZpdCBpbiBhbiBgaTEyOGAuAAAAEWdldF9yZWNvdmVyeV9uZWVkAAAAAAAAAAAAAAEAAAPpAAAACwAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAQBUaGUgdGVybXMgYGxpcXVpZGF0ZWAgd291bGQgYWNjZXB0IGZvciBhIHBvc2l0aW9uIG5vdywgb24gaXRzIGRlYnQgd2l0aAppbnRlcmVzdCBhY2NydWVkIHRvIHRoZSBjdXJyZW50IGxlZGdlciwgb3IgdGhlIGVycm9yIGl0IHdvdWxkIHJldHVybi4KQW55b25lIG1heSBjYWxsIGl0LiBJdCBoYXMgbm8gY2FsbGVyIGFuZCBubyBib3VuZCB0byBjaGVjaywgc28gaXQgbmV2ZXIKcmV0dXJucyBgTm90S2VlcGVyYCBvciBgU2xpcHBhZ2VFeGNlZWRlZGAuAAAAEXF1b3RlX2xpcXVpZGF0aW9uAAAAAAAAAQAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAQAAA+kAAAfQAAAAEExpcXVpZGF0aW9uUXVvdGUAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAGdBbm51YWwgYm9ycm93IHJhdGUgaW4gYmFzaXMgcG9pbnRzIChlLmcuIDgwMCA9IDglKSwgb24gdGhlIHBvb2wgdG90YWxzCnByb2plY3RlZCB0byB0aGUgY3VycmVudCBsZWRnZXIuAAAAABJnZXRfYm9ycm93X3JhdGVfYnAAAAAAAAAAAAABAAAACw==",
        "AAAAAAAAANdUaGUgcnVuZyBhIGxpcXVpZGF0aW9uIHNlbGVjdGVkIGFzIGEgY29tcGxldGUgQml0Y29pbiB0cmFuc2FjdGlvbiwgd2l0aApib3RoIHNpZ25hdHVyZXMgYW5kIHJlYWR5IHRvIGJyb2FkY2FzdCwgb3IgYE5vbmVgIHVudGlsIHRoZSBwcm90b2NvbCdzCmlzIHN0b3JlZCAoYHB1Ymxpc2hfcnVuZ19jb3NpZ25hdHVyZWApLiBTdGlsbCByZXR1cm5lZCBhZnRlciBpdCBzZXR0bGVzLgAAAAASZ2V0X2xpcXVpZGF0aW9uX3R4AAAAAAABAAAAAAAAAAhvdXRwb2ludAAAB9AAAAAIT3V0cG9pbnQAAAABAAAD6AAAAA4=",
        "AAAAAAAAAQZUaGUgcHJvdG9jb2wgc3RhdGUgZXhhY3RseSBhcyBzdG9yZWQsIGFzIG9mIHRoZSBsYXN0IHdyaXRlOiBpdHMgaW5kZXhlcwphbmQgdG90YWxzIGRvIG5vdCBpbmNsdWRlIGludGVyZXN0IGFjY3J1ZWQgc2luY2UgYGluZGV4X2xlZGdlcmAuIEZvcgpjdXJyZW50IHZhbHVlcyB1c2UgdGhlIHByb2plY3RlZCB2aWV3cyAoYGdldF9wb29sX3RvdGFsc2AsCmBnZXRfc3VwcGx5X2luZGV4YCwgYGdldF9ib3Jyb3dfaW5kZXhgLCBgZ2V0X3N1cHBseV9iYWxhbmNlYCkuAAAAAAASZ2V0X3Byb3RvY29sX3N0YXRlAAAAAAAAAAAAAQAAB9AAAAANUHJvdG9jb2xTdGF0ZQAAAA==",
        "AAAAAAAAAM5BIGxlbmRlcidzIGN1cnJlbnQgVVNEQyB2YWx1ZSBpbiBzdHJvb3BzLCBpbnRlcmVzdCBpbmNsdWRlZDoKYGZsb29yKHNjYWxlZCAqIHN1cHBseV9pbmRleCAvIDFlMTgpYCBhdCB0aGUgc3VwcGx5IGluZGV4IHByb2plY3RlZCB0bwp0aGUgY3VycmVudCBsZWRnZXIsIHNvIGl0IGdyb3dzIGJldHdlZW4gd3JpdGVzIHdoaWxlIGFueXRoaW5nIGlzCmJvcnJvd2VkLgAAAAAAEmdldF9zdXBwbHlfYmFsYW5jZQAAAAAAAQAAAAAAAAAGbGVuZGVyAAAAAAATAAAAAQAAAAs=",
        "AAAAAAAAAFdBbm51YWwgc3VwcGx5IHJhdGUgaW4gYmFzaXMgcG9pbnRzLCBvbiB0aGUgcG9vbCB0b3RhbHMgcHJvamVjdGVkIHRvCnRoZSBjdXJyZW50IGxlZGdlci4AAAAAEmdldF9zdXBwbHlfcmF0ZV9icAAAAAAAAAAAAAEAAAAL",
        "AAAAAAAABABVbmRvZXMgYW4gb3BlbiBsaXF1aWRhdGlvbiB3aG9zZSBzZWxlY3RlZCBydW5nIHdhcyBub3QgY28tc2lnbmVkIGluCnRpbWU6IHRoZSBrZWVwZXIgZ2V0cyBpdHMgVVNEQyBiYWNrIGFuZCB0aGUgcG9zaXRpb24gaXRzIGRlYnQuClBlcm1pc3Npb25sZXNzOiBhbnlvbmUgbWF5IGNhbGwgaXQsIGl0IG5lZWRzIG5vIHNpZ25hdHVyZSwgYW5kIGl0IHdvcmtzCndoaWxlIHRoZSBwb29sIGlzIHBhdXNlZC4KCkFjY2VwdGVkIGZyb20gYEVzY3Jvdzo6ZGVhZGxpbmVfaGVpZ2h0YCBvbiwgYFNFVFRMRU1FTlRfV0lORE9XX0JMT0NLU2AKKDE0NCkgYWJvdmUgdGhlIHRpcCB0aGUgbGlxdWlkYXRpb24gb3BlbmVkIGF0LCBtZWFzdXJlZCBvbiBhCmBiaXRjb2luLXNwdmAgdGlwIHdob3NlIGhlYWRlciBpcyBubyBvbGRlciB0aGFuIGBtYXhfdGlwX2FnZV9zZWNzYCwKYW5kIG9ubHkgd2hpbGUgdGhlIHJ1bmcgaXMgbm90IGNvLXNpZ25lZC4gQSBjby1zaWduZWQgcnVuZyBjYW4gY29uZmlybQpvbiBCaXRjb2luIGF0IGFueSB0aW1lLCBzbyBpdHMgZXNjcm93IG5ldmVyIGdvZXMgYmFjayB0byB0aGUga2VlcGVyLgoKQSBjby1zaWduYXR1cmUgaXMgcHVibGljIGZyb20gdGhlIG1vbWVudCBpdHMgdHJhbnNhY3Rpb24gaXMgc3VibWl0dGVkLApldmVuIGlmIGl0IGxhbmRzIGFmdGVyIHRoZSByZWZ1bmQ6IHRoZSBjby1zaWduZXIgbXVzdCBzdG9wIHNpZ25pbmcgd2VsbApiZWZvcmUgYGRlYWRsaW5lX2hlaWdodGAsIG1lYXN1cmVkIG9uIHRoZSBoaWdoZXIgb2YgQml0Y29pbidzIG93biB0aXAKYW5kIHRoZSBsaWdodCBjbGllbnQncywgYW5kIHN1Ym1pdCB3aXRoIHNob3J0IHRpbWUgYm91bmRzLgoKT24gc3VjY2VzczoKLSBga2VlcGVyX3BheXNgLCB3aG9sZSwgaXMgc2VudCB0byB0aGUgZXNjcm93J3Mga2VlcGVyLiBJZiB0aGF0IGFjY291bnQKY2Fubm90IHJlY2VpdmUgVVNEQyAobm8gdHJ1c3RsaW5lLCBhdCBpdHMgbGltaXQsIG5vdCBhdXRob3JpemVkKSwgdGhlCnJlZnVuZCBzdGlsbCBnb2VzIGFoZWFkIGFuAAAAEnJlZnVuZF9saXF1aWRhdGlvbgAAAAAAAQAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAABABTZXR0bGVzIGFuIG9wZW4gbGlxdWlkYXRpb24gb24gYW4gU1BWIHByb29mIHRoYXQgaXRzIHNlbGVjdGVkIHJ1bmcKY29uZmlybWVkIG9uIEJpdGNvaW4uIFBlcm1pc3Npb25sZXNzOiBhbnlvbmUgbWF5IHN1Ym1pdCB0aGUgcHJvb2YsIGl0Cm5lZWRzIG5vIHNpZ25hdHVyZSwgYW5kIGl0IHdvcmtzIHdoaWxlIHRoZSBwb29sIGlzIHBhdXNlZC4KClRoZSBwcm9vZiBpcyBjaGVja2VkIGJ5IGBiaXRjb2luLXNwdmAgZXhhY3RseSBhcyBgZGVwb3NpdGAncyBpcywgd2l0aAp0aGUgc2FtZSBgbWluX2NvbmZpcm1hdGlvbnNgLiBUaGUgYWdlIG9mIHRoZSB0aXAgaXMgbm90IGNoZWNrZWQ6IGFuIG9sZAp0aXAgZ2l2ZXMgZmV3ZXIgY29uZmlybWF0aW9ucywgbmV2ZXIgZmFsc2Ugb25lcy4gVGhlcmUgaXMgbm8gaGVpZ2h0CmxpbWl0IGVpdGhlcjogYSBydW5nIHRoYXQgY29uZmlybWVkIHNldHRsZXMgaXRzIGxpcXVpZGF0aW9uIGhvd2V2ZXIKbGF0ZSB0aGUgcHJvb2YgY29tZXMuCgpPbiBzdWNjZXNzOgotIFRoZSBrZWVwZXIncyBVU0RDLCB1cCB0byB0aGUgZGVidCwgYmVjb21lcyBsaXF1aWRpdHkgb2YgdGhlIGxlbmRlcnMuCi0gYG92ZXJzaG9vdGAsIHdoYXQgdGhlIGtlZXBlciBwYWlkIGFib3ZlIHRoZSBkZWJ0LCBpcyBzZW50IHRvIHRoZQpwb3NpdGlvbidzIGRlcG9zaXRvci4gSWYgdGhhdCBhY2NvdW50IGNhbm5vdCByZWNlaXZlIFVTREMgKG5vCnRydXN0bGluZSwgYXQgaXRzIGxpbWl0LCBub3QgYXV0aG9yaXplZCksIHRoZSBzZXR0bGVtZW50IHN0aWxsIGdvZXMKYWhlYWQgYW5kIHRoZSBhbW91bnQgd2FpdHMgaW4gYEVzY3Jvdzo6b3ZlcnNob290X2R1ZWAgZm9yCmBjbGFpbV9vdmVyc2hvb3RgLgotIGBzaG9ydGZhbGxgLCB0aGUgZGVidCBub3QgZXZlbiB0aGUgdG9wIHJ1bmcgY292ZXJlZCwgaXMgYWJzb3JiZWQgYnkKYGxvc3M6OmFic29yYl9sb3NzYDogdGhlIHJlc2VydmUgZmlyc3QsIHRoZW4gZXZlcnkgbGVuZGVyLiBJdCBpcwprbm93biBzaW5jZSBgbGlxdWlkYXRlYCBidXQgdGFrZW4gAAAAEnNldHRsZV9saXF1aWRhdGlvbgAAAAAABQAAAAAAAAAIb3V0cG9pbnQAAAfQAAAACE91dHBvaW50AAAAAAAAAApibG9ja19oYXNoAAAAAAPuAAAAIAAAAAAAAAAMbWVya2xlX3Byb29mAAAD6gAAA+4AAAAgAAAAAAAAAAh0eF9pbmRleAAAAAQAAAAAAAAABnJhd190eAAAAAAADgAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAZVQYXlzIGEga2VlcGVyIGV2ZXJ5IHJlZnVuZCBgcmVmdW5kX2xpcXVpZGF0aW9uYCBjb3VsZCBub3QgZGVsaXZlciwgaW4Kb25lIGFtb3VudCwgYW5kIHJldHVybnMgaXQuIFBlcm1pc3Npb25sZXNzOiBhbnlvbmUgbWF5IGNhbGwgaXQsIGl0Cm5lZWRzIG5vIHNpZ25hdHVyZSwgaXQgd29ya3Mgd2hpbGUgdGhlIHBvb2wgaXMgcGF1c2VkLCBhbmQgaXQgbmV2ZXIKcGF5cyBhbnlvbmUgYnV0IGBrZWVwZXJgLgoKUmVmdXNlZCB3aXRoIGBOb3RoaW5nVG9DbGFpbWAgd2hlbiB0aGF0IGtlZXBlciBpcyBvd2VkIG5vdGhpbmcuIFdoaWxlCml0cyBhY2NvdW50IHN0aWxsIGNhbm5vdCByZWNlaXZlIFVTREMgdGhlIGNhbGwgZmFpbHMgd2l0aCB0aGUgdG9rZW4ncwplcnJvciwgYW5kIHRoZSBhbW91bnQgc3RheXMgb3dlZC4AAAAAAAATY2xhaW1fa2VlcGVyX3JlZnVuZAAAAAABAAAAAAAAAAZrZWVwZXIAAAAAABMAAAABAAAD6QAAAAsAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAO1SZXR1cm5zIHRoZSBoZWFsdGggcmF0aW8gKGluIGJhc2lzIHBvaW50cykgZm9yIGEgcG9zaXRpb24sIG9uIGl0cwpkZWJ0IHdpdGggaW50ZXJlc3QgYWNjcnVlZCB0byB0aGUgY3VycmVudCBsZWRnZXIgKHNlZSBgZ2V0X3Bvc2l0aW9uYCkuCgoxNV8wMDAgPSAxNTAlIChoZWFsdGh5KSwgMTJfMDAwID0gMTIwJSAobGlxdWlkYXRpb24gdGhyZXNob2xkKSwKYGkxMjg6Ok1BWGAgPSBwb3NpdGlvbiBoYXMgbm8gZGVidC4AAAAAAAATZ2V0X2hlYWx0aF9yYXRpb19icAAAAAABAAAAAAAAAAhvdXRwb2ludAAAB9AAAAAIT3V0cG9pbnQAAAABAAAD6QAAAAsAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAH9BIGxlbmRlcidzIHNjYWxlZCB1bml0cyBhcyBzdG9yZWQsIGFuZCB0aGVpciBjdXJyZW50IHZhbHVlIGluIFVTREMKc3Ryb29wcyBhdCB0aGUgc3VwcGx5IGluZGV4IHByb2plY3RlZCB0byB0aGUgY3VycmVudCBsZWRnZXIuAAAAABNnZXRfc3VwcGx5X3Bvc2l0aW9uAAAAAAEAAAAAAAAABmxlbmRlcgAAAAAAEwAAAAEAAAfQAAAADlN1cHBseVBvc2l0aW9uAAA=",
        "AAAAAAAAAxZQdWJsaXNoZXMgYSBjby1zaWduZWQgUGF0aCBBIHJlbGVhc2UgUFNCVCBmb3IgYSByZXBhaWQgcG9zaXRpb24uCgpDYWxsZWQgYnkgdGhlIHJlbGF5ZXIgd2F0Y2hlciBpbW1lZGlhdGVseSBhZnRlciBpdCBkZXRlY3RzIGEKYFJlcGF5RnVsbEV2ZW50YCwgYnVpbGRzIHRoZSByZWxlYXNlIHRyYW5zYWN0aW9uLCBhbmQgY28tc2lnbnMgaXQuClN0b3JpbmcgdGhlIFBTQlQKb24tY2hhaW4gKHJhdGhlciB0aGFuIGUuZy4gSVBGUykgbWVhbnMgdGhlIHVzZXIgY2FuIHJldHJpZXZlIGFuZApicm9hZGNhc3QgaXQgZXZlbiBpZiB0aGUgZW50aXJlIFdyaXR6IG9mZi1jaGFpbiBzdGFjayBpcyBkb3duLgpSZWxheWVyIG9ubHkuCgpPbmx5IGEgYENsb3NlZGAgcG9zaXRpb24gdGFrZXMgYSByZWxlYXNlLCB3aGV0aGVyIGl0IHdhcyBjbG9zZWQgYnkKcmVwYXlpbmcgaXRzIGRlYnQgb3IgYnkgdGhlIHplcm8tZGVidCBjbG9zZTogYW4gYEFjdGl2ZWAsIGBMaXF1aWRhdGluZ2AsCmBMaXF1aWRhdGVkYCBvciBgRGVmYXVsdGVkYCBwb3NpdGlvbiBpcyByZWZ1c2VkIHdpdGggYFBvc2l0aW9uTm90Q2xvc2VkYC4gQSBwb3NpdGlvbgpob2xkcyBvbmUgcmVsZWFzZS4gUHVibGlzaGluZyB0aGUgc2FtZSBieXRlcyBhZ2FpbiBzdWNjZWVkcyB3aXRob3V0IGEKd3JpdGUsIHNvIGEgcmVsYXllciByZXRyeSBpcyBoYXJtbGVzcywgYW5kIGRpZmZlcmVudCBieXRlcyBhcmUgcmVmdXNlZAp3aXRoIGBSZWxlYXNlQWxyZWFkeVB1Ymxpc2hlZGAsIHNvIGEgc3RvcmVkIHJlbGVhc2UgaXMgbmV2ZXIgcmVwbGFjZWQuAAAAAAAUcHVibGlzaF9yZWxlYXNlX3BzYnQAAAADAAAAAAAAAAdyZWxheWVyAAAAABMAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAAAAAAEcHNidAAAAA4AAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAdpFeHRlbmQgdGhlIFRUTCBvZiBhIHBvc2l0aW9uIGVudHJ5LCBhbmQgb2YgaXRzIGxhZGRlciwgZXNjcm93IGFuZCBydW5nCmNvLXNpZ25hdHVyZSwgdG8gdGhlIGZ1bGwgYGVudHJ5X3R0bF9sZWRnZXJzYCB3aW5kb3cgKDE4MCBkYXlzIG9uCm1haW5uZXQpLgoKQSBwb3NpdGlvbiBwYXN0IGl0cyB3aW5kb3cgaXMgYXJjaGl2ZWQsIG5vdCBkZWxldGVkOiB0aGUgZHVwbGljYXRlCmd1YXJkIHN0aWxsIGhvbGRzIGFuZCB0aGUgZW50cnkgaXMgcmVzdG9yZWQsIHVuY2hhbmdlZCwgYmVmb3JlIGFueQpjYWxsIGNhbiByZWFkIGl0LiBSZXN0b3JpbmcgY29zdHMgdGhlIGNhbGxlciByZW50LCBzbyB0aGUga2VlcGVyIG9yCmJvcnJvd2VyIHNob3VsZCBjYWxsIHRoaXMgYmVmb3JlIGFuIG9wZW4gbG9hbidzIHdpbmRvdyBydW5zIG91dC4KUmV0dXJucyBmYWxzZSBpZiBubyBwb3NpdGlvbiBleGlzdHMgZm9yIHRoZSBnaXZlbiBvdXRwb2ludC4AAAAAABRyZWZyZXNoX3Bvc2l0aW9uX3R0bAAAAAEAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAEAAAAB",
        "AAAAAAAAAI1FeHRlbmQgdGhlIFRUTCBvZiB0aGUgZ2xvYmFsIHByb3RvY29sIGFjY291bnRpbmcgZW50cnksIHRoZQpjb25maWd1cmF0aW9uLCBhbmQgdGhlIGNvbnRyYWN0IGluc3RhbmNlIGFuZCBjb2RlIHRvIHRoZWlyIGZ1bGwKd2luZG93ICg5MCBkYXlzKS4AAAAAAAAUcmVmcmVzaF9wcm90b2NvbF90dGwAAAAAAAAAAA==",
        "AAAAAAAAAIRVU0RDIHN0cm9vcHMgb2YgcmVmdW5kcyBhIGtlZXBlciBjYW4gc3RpbGwgY29sbGVjdCB3aXRoCmBjbGFpbV9rZWVwZXJfcmVmdW5kYC4gWmVybyB1bmxlc3MgYSBwYXltZW50IGJ5IGByZWZ1bmRfbGlxdWlkYXRpb25gCmZhaWxlZC4AAAAVZ2V0X2tlZXBlcl9yZWZ1bmRfZHVlAAAAAAAAAQAAAAAAAAAGa2VlcGVyAAAAAAATAAAAAQAAAAs=",
        "AAAAAAAAAEdTZXRzIHRoZSBjYXAgb24gdG90YWwgb3V0c3RhbmRpbmcgYm9ycm93cywgaW4gVVNEQyBzdHJvb3BzLiBBZG1pbiBvbmx5LgAAAAAWc2V0X21heF90b3RhbF9ib3Jyb3dlZAAAAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAANtYXgAAAAACwAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAABABTdG9yZXMgdGhlIHByb3RvY29sJ3Mgc2lnbmF0dXJlIGZvciB0aGUgcnVuZyBhbiBvcGVuIGxpcXVpZGF0aW9uCnNlbGVjdGVkLCB3aGljaCBtYWtlcyB0aGF0IHJ1bmcgYSB0cmFuc2FjdGlvbiBhbnlvbmUgY2FuIGJyb2FkY2FzdAooYGdldF9saXF1aWRhdGlvbl90eGApLgoKQW55b25lIG1heSBzdWJtaXQgaXQsIGFuZCBpdCB3b3JrcyB3aGlsZSB0aGUgcG9vbCBpcyBwYXVzZWQuIFRoZQpzdWJtaXR0ZXIgc2lnbnMgdGhlIGNhbGwgYnV0IGhhcyBubyByb2xlOiB0aGUgYXV0aG9yaXR5IGlzIHRoZQpzaWduYXR1cmUgaXRzZWxmLCBjaGVja2VkIGFnYWluc3QgYHByb3RvY29sX3B1YmtleWAgb3ZlciB0aGUgcnVuZyB0aGUKY29udHJhY3QgcmVidWlsZHMgZnJvbSB0aGUgcG9zaXRpb24gYW5kIGl0cyBsYWRkZXIuIEEgbGlxdWlkYXRpb24gdGFrZXMKb25lIGNvLXNpZ25hdHVyZSwgZm9yIG9uZSB0cmFuc2FjdGlvbiwgYW5kIG5ldmVyIHJlcGxhY2VzIGl0LgoKUmVmdXNlZCwgY2hlY2tlZCBpbiB0aGlzIG9yZGVyLCB3aXRoOgotIGBQb3NpdGlvbk5vdEZvdW5kYCwgb3IgYExhZGRlck1pc3NpbmdgIGZvciBhIHBvc2l0aW9uIHdpdGggbm8gbGFkZGVyOwotIGBDb3NpZ25UYXJnZXROb3RPcGVuYCB3aGVuIHRoZSBwb3NpdGlvbiBoYXMgbm8gb3BlbiBsaXF1aWRhdGlvbjsKLSBgUnVuZ05vdFNlbGVjdGVkYCB3aGVuIGBydW5nYCBpcyBub3QgdGhlIHNlbGVjdGVkIG9uZTsKLSBgQWxyZWFkeUNvc2lnbmVkYCwgd2hhdGV2ZXIgYHNpZ2AgaXM7Ci0gYExhZGRlclNpZ25hdHVyZUhpZ2hTYCwgb3IgYENvc2lnbmF0dXJlSW52YWxpZGAgd2hlbiBgc2lnYCBpcyBub3QgdGhlCnByb3RvY29sIGtleSdzIG92ZXIgdGhhdCBydW5nIHdpdGggU0lHSEFTSF9BTEwuIFR3byBtYWxmb3JtZWQgdmFsdWVzCmFib3J0IHRoZSBjYWxsIGluc3RlYWQsIHdpdGggbm90aGluZyB3cml0dGVuIChzZWUKYHNwdl90eXBlczo6c2lnOjpyZWNvdmVyc190b2ApLgoKIyBQYXJhbWV0ZXJzCi0gYHNpZ2AgLSBgciB8fCBzIHx8IHJlAAAAGHB1Ymxpc2hfcnVuZ19jb3NpZ25hdHVyZQAAAAQAAAAAAAAACXN1Ym1pdHRlcgAAAAAAABMAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAAAAAAEcnVuZwAAAAQAAAAAAAAAA3NpZwAAAAPuAAAAQQAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAadFeHRlbmQgdGhlIFRUTCBvZiBhIHB1Ymxpc2hlZCByZWxlYXNlIFBTQlQgdG8gYW5vdGhlciB3aW5kb3cuCgpBIHJlcGFpZCBwb3NpdGlvbidzIHJlbGVhc2UgUFNCVCBpcyBvdGhlcndpc2Ugb25seSBidW1wZWQgYXMgYSBzaWRlCmVmZmVjdCBvZiBmZXRjaGluZyBvciByZS1wdWJsaXNoaW5nIGl0LiBBIHVzZXIgd2hvIGhhcyByZXBhaWQgYnV0Cmhhc24ndCB5ZXQgYnJvYWRjYXN0IHRoZWlyIHJlbGVhc2UgdHJhbnNhY3Rpb24gc2hvdWxkIGNhbGwgdGhpcyAob3IKaGF2ZSB0aGVpciB3YWxsZXQgY2FsbCBpdCBwZXJpb2RpY2FsbHkpIHJhdGhlciB0aGFuIHJlbHkgb24gYWN0aXZpdHkKdGhhdCBtYXkgbm90IGhhcHBlbiBmb3IgYSB3aGlsZS4gUmV0dXJucyBmYWxzZSBpZiBubyBQU0JUIGlzIG9uCnJlY29yZCBmb3IgdGhpcyBvdXRwb2ludC4AAAAAGHJlZnJlc2hfcmVsZWFzZV9wc2J0X3R0bAAAAAEAAAAAAAAACG91dHBvaW50AAAH0AAAAAhPdXRwb2ludAAAAAEAAAAB",
        "AAAAAAAAAKNCbG9ja3MgYmVmb3JlIGl0cyB0aW1lbG9jayBoZWlnaHQgYXQgd2hpY2ggYSBwb3NpdGlvbiBjcmVhdGVkIG5vdwptYXR1cmVzIChzZWUgYHNldF9ib3Jyb3dfdGltZWxvY2tfbWFyZ2luYCkuIEFuIGV4aXN0aW5nIHBvc2l0aW9uIGtlZXBzCml0cyBvd24gYG1hdHVyaXR5X2hlaWdodGAuAAAAABpnZXRfYm9ycm93X3RpbWVsb2NrX21hcmdpbgAAAAAAAAAAAAEAAAPpAAAABAAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAARNFeHRlbmQgdGhlIFRUTCBvZiBhIGxlbmRlcidzIHN1cHBseSBiYWxhbmNlIGVudHJ5IHRvIHRoZSBmdWxsCmBlbnRyeV90dGxfbGVkZ2Vyc2Agd2luZG93LgoKQSBsZW5kZXIgd2hvIGRvZXMgbm90IGludGVyYWN0IGZvciBsb25nZXIgdGhhbiB0aGUgd2luZG93IGhhcyB0aGVpcgpiYWxhbmNlIGFyY2hpdmVkLCBhbmQgdGhlaXIgbmV4dCB3aXRoZHJhd2FsIHBheXMgdG8gcmVzdG9yZSBpdC4KUmV0dXJucyBmYWxzZSBpZiB0aGUgbGVuZGVyIGhhcyBubyByZWNvcmRlZCBiYWxhbmNlLgAAAAAacmVmcmVzaF9zdXBwbHlfYmFsYW5jZV90dGwAAAAAAAEAAAAAAAAABmxlbmRlcgAAAAAAEwAAAAEAAAAB",
        "AAAAAAAAAV9TZXRzIGhvdyBtYW55IEJpdGNvaW4gYmxvY2tzIGJlZm9yZSBpdHMgdGltZWxvY2sgaGVpZ2h0IGEgcG9zaXRpb24KbWF0dXJlcy4gQXBwbGllcyB0byBkZXBvc2l0cyBtYWRlIGFmdGVyIHRoZSBjaGFuZ2Ugb25seTogdGhlCmBtYXR1cml0eV9oZWlnaHRgIG9mIGFuIGV4aXN0aW5nIHBvc2l0aW9uIG5ldmVyIG1vdmVzLiBBZG1pbiBvbmx5LgpgREVGQVVMVF9CT1JST1dfVElNRUxPQ0tfTUFSR0lOX0JMT0NLU2AgKDQsMzIwKSB1cCB0byB0aGUgZGVwb3NpdAp3aW5kb3cncyBvd24gbWF4aW11bSAoMTA1LDAwMCk6IHRoZSBtYXJnaW4gY2FuIGJlIHJhaXNlZCwgbmV2ZXIKbG93ZXJlZCBiZWxvdyB0aGUgZGVmYXVsdC4AAAAAGnNldF9ib3Jyb3dfdGltZWxvY2tfbWFyZ2luAAAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAABmJsb2NrcwAAAAAABAAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAABAAAAAAAAAAAAAAADldyaXR6TGVuZEVycm9yAAAAAABCAAAAJkNvbnRyYWN0IGhhcyBhbHJlYWR5IGJlZW4gaW5pdGlhbGl6ZWQuAAAAAAASQWxyZWFkeUluaXRpYWxpemVkAAAAAAABAAAAJkNvbnRyYWN0IGhhcyBub3QgYmVlbiBpbml0aWFsaXplZCB5ZXQuAAAAAAAOTm90SW5pdGlhbGl6ZWQAAAAAAAIAAAB9Q2FsbGVyIGlzIG5vdCB0aGUgYWNjb3VudCB0aGUgZW50cnkgcG9pbnQgaXMgcmVzdHJpY3RlZCB0bzogdGhlCmFkbWluLCB0aGUgcmVsYXllciwgdGhlIGd1YXJkaWFuIG9yIHRoZSBwb3NpdGlvbidzIGRlcG9zaXRvci4AAAAAAAAMVW5hdXRob3JpemVkAAAAAwAAAD1UaGUgU1BWIHZlcmlmaWNhdGlvbiBjYWxsIHRvIHRoZSBiaXRjb2luLXNwdiBjb250cmFjdCBmYWlsZWQuAAAAAAAAFVNwdlZlcmlmaWNhdGlvbkZhaWxlZAAAAAAAAAQAAABQTm8gUDJXU0ggb3V0cHV0IG1hdGNoaW5nIHRoZSBwcm92aWRlZCBzY3JpcHRQdWJLZXkgd2FzIGZvdW5kIGluIHRoZSB0cmFuc2FjdGlvbi4AAAAOT3V0cHV0Tm90Rm91bmQAAAAAAAUAAAA1VGhlIEJUQyBkZXBvc2l0IGlzIGJlbG93IHRoZSBtaW5pbXVtIHJlcXVpcmVkIGFtb3VudC4AAAAAAAAPRGVwb3NpdFRvb1NtYWxsAAAAAAYAAAA3QSBwb3NpdGlvbiBhbHJlYWR5IGV4aXN0cyBmb3IgdGhpcyBjb2xsYXRlcmFsIG91dHBvaW50LgAAAAAVUG9zaXRpb25BbHJlYWR5RXhpc3RzAAAAAAAABwAAADRObyBwb3NpdGlvbiBmb3VuZCBmb3IgdGhlIGdpdmVuIGNvbGxhdGVyYWwgb3V0cG9pbnQuAAAAEFBvc2l0aW9uTm90Rm91bmQAAAAIAAAAaFRoZSBwb3NpdGlvbiBpcyBub3QgaW4gQWN0aXZlIHN0YXR1cyAoY2xvc2VkLCBiZWluZyBsaXF1aWRhdGVkLApsaXF1aWRhdGVkIG9yIHdyaXR0ZW4gb2ZmIGFzIGRlZmF1bHRlZCkuAAAAEVBvc2l0aW9uTm90QWN0aXZlAAAAAAAACQAAAD9UaGUgYm9ycm93IGFtb3VudCB3b3VsZCBleGNlZWQgdGhlIG1heGltdW0gbG9hbi10by12YWx1ZSByYXRpby4AAAAAFkV4Y2VlZHNDb2xsYXRlcmFsUmF0aW8AAAAAAAoAAAAmTm90IGVub3VnaCBVU0RDIGxpcXVpZGl0eSBpbiB0aGUgcG9vbC4AAAAAABVJbnN1ZmZpY2llbnRMaXF1aWRpdHkAAAAAAAALAAAALlJlcGF5bWVudCBhbW91bnQgZXhjZWVkcyB0aGUgb3V0c3RhbmRpbmcgZGVidC4AAAAAABBSZXBheUV4Y2VlZHNEZWJ0AAAADAAAADdXaXRoZHJhd2FsIHdvdWxkIHJlZHVjZSBwb29sIGJlbG93IHRoZSBib3Jyb3dlZCBhbW91bnQuAAAAABJJbnN1ZmZpY2llbnRTdXBwbHkAAAAAAA0AAAByVGhlIGxvYW4gaXMgbm90IGR1ZSB5ZXQgYW5kIGl0cyBoZWFsdGggcmF0aW8gaXMgYXQgb3IgYWJvdmUgdGhlCmxpcXVpZGF0aW9uIHRocmVzaG9sZCwgc28gaXQgY2Fubm90IGJlIGxpcXVpZGF0ZWQuAAAAAAAPUG9zaXRpb25IZWFsdGh5AAAAAA4AAAAuQW4gaW50ZWdlciBvdmVyZmxvdyBvciB1bmRlcmZsb3cgd2FzIGRldGVjdGVkLgAAAAAACE92ZXJmbG93AAAADwAAAERUaGUgcHJvdmlkZWQgc2NyaXB0UHViS2V5IGlzIG5vdCBhIHZhbGlkIDM0LWJ5dGUgUDJXU0ggc2NyaXB0UHViS2V5LgAAABNJbnZhbGlkU2NyaXB0UHViS2V5AAAAABAAAAC7VGhlIGNvbnRyYWN0IGlzIHBhdXNlZCAtIG5ldyBkZXBvc2l0cywgYm9ycm93cywgYW5kIFVTREMgc3VwcGx5IGFyZQpyZWZ1c2VkLiBFeGlzdGluZyBwb3NpdGlvbnMgY2FuIHN0aWxsIHJlcGF5LCB3aXRoZHJhdywgbGlxdWlkYXRlLCBhbmQKcmVsZWFzZSBCVEM7IGEgcGF1c2Ugb25seSBibG9ja3MgbmV3IHJpc2stdGFraW5nLgAAAAAGUGF1c2VkAAAAAAARAAAAblRoZSBvcmFjbGUgcmV0dXJuZWQgbm8gcHJpY2UgZm9yIEJUQy9VU0QsIG9yIGl0cyByYXcgcHJpY2UgY29udmVydGVkCnRvIGEgemVybyBvciBuZWdhdGl2ZSBVU0RDLXN0cm9vcHMgdmFsdWUuAAAAAAAWT3JhY2xlUHJpY2VVbmF2YWlsYWJsZQAAAAAAEgAAAFBUaGUgb3JhY2xlJ3MgbGFzdCBwcmljZSB1cGRhdGUgaXMgb2xkZXIgdGhhbgpgb3JhY2xlOjpNQVhfUFJJQ0VfU1RBTEVORVNTX1NFQ1NgLgAAABBPcmFjbGVQcmljZVN0YWxlAAAAEwAAAEBgdXNlcl9wdWJrZXlgIGlzIG5vdCBhIGNvbXByZXNzZWQgc2VjcDI1NmsxIHB1YmxpYyBrZXkgZW5jb2RpbmcuAAAAEUludmFsaWRVc2VyUHVia2V5AAAAAAAAFAAAAMNUaGUgc3VwcGxpZWQgc2NyaXB0UHViS2V5IGlzIG5vdCB0aGUgUDJXU0ggb2YgdGhlIFdyaXR6IHJlZGVlbSBzY3JpcHQKZGVyaXZlZCBmcm9tIHRoZSBwcm90b2NvbCBrZXksIGB1c2VyX3B1YmtleWAgYW5kIGB0aW1lbG9ja19oZWlnaHRgLApzbyB0aGUgb3V0cHV0IGlzIG5vdCBsb2NrZWQgdW5kZXIgdGhlIHByb3RvY29sJ3MgY29udHJvbC4AAAAAFFNjcmlwdFB1YktleU1pc21hdGNoAAAAFQAAAIdgdGltZWxvY2tfaGVpZ2h0YCBpcyBub3Qgd2l0aGluIHRoZSBhbGxvd2VkIHdpbmRvdyBhYm92ZSB0aGUgZGVwb3NpdApibG9jazogdG9vIHNvb24gKGFuIGluc3RhbnQgZXhpdCBmb3IgYSBmcmVzaCBwb3NpdGlvbikgb3IgdG9vIGZhci4AAAAAD0ludmFsaWRUaW1lbG9jawAAAAAWAAAAVVRoZSBjb25maWd1cmVkIHByb3RvY29sIHB1YmxpYyBrZXkgaXMgbm90IGEgY29tcHJlc3NlZCBzZWNwMjU2azEKcHVibGljIGtleSBlbmNvZGluZy4AAAAAAAAVSW52YWxpZFByb3RvY29sUHVia2V5AAAAAAAAFwAAAF5UaGUgYm9ycm93IHdvdWxkIHRha2UgdGhlIHBvb2wgcGFzdCBpdHMgdG90YWwgZXhwb3N1cmUgY2FwIChzZWUgYENvbmZpZzo6bWF4X3RvdGFsX2JvcnJvd2VkYCkuAAAAAAATRXhwb3N1cmVDYXBFeGNlZWRlZAAAAAAYAAAAiGBrZXlfc2lnYCBpcyBub3QgYSBCaXRjb2luIHNpZ25lZCBtZXNzYWdlIGJ5IGB1c2VyX3B1YmtleWAgb3ZlciB0aGlzCmNvbnRyYWN0LCB0aGUgZGVwb3NpdG9yIGFuZCB0aGUgZGVwb3NpdCB0eGlkIChHSFNBLTg2MmctNzM5cS14Nmg4KS4AAAAPSW52YWxpZEtleVByb29mAAAAABkAAABtVGhlIGFtb3VudCBpcyB0b28gc21hbGwgdG8gbWludCBvciBidXJuIGEgc2luZ2xlIHNjYWxlZCB1bml0IGF0IHRoZQpjdXJyZW50IHN1cHBseSBpbmRleCwgb3IgaXMgbm90IHBvc2l0aXZlLgAAAAAAAA9aZXJvU2hhcmVBbW91bnQAAAAAGgAAAIVBIGNvbnN0cnVjdG9yIGBtaW5fY29uZmlybWF0aW9uc2AgaXMgMCBvciBhYm92ZQpgTUFYX01JTl9DT05GSVJNQVRJT05TYCwgb3IgYG1pbl9kZXBvc2l0X3NhdG9zaGlzYCBpcyBiZWxvdwpgTUlOX0RFUE9TSVRfRkxPT1JfU0FUU2AuAAAAAAAAFEludmFsaWREZXBvc2l0UGFyYW1zAAAAGwAAAHBBIGNvbnN0cnVjdG9yIG9yIGBzZXRfZW50cnlfdHRsYCBgZW50cnlfdHRsX2xlZGdlcnNgIGlzIG91dHNpZGUKYE1JTl9FTlRSWV9UVExfTEVER0VSUy4uPU1BWF9FTlRSWV9UVExfTEVER0VSU2AuAAAAD0ludmFsaWRFbnRyeVR0bAAAAAAcAAAArGB1c2VyX3B1YmtleWAgZXF1YWxzIHRoZSBwcm90b2NvbCdzIGNvLXNpZ25pbmcga2V5LiBFdmVyeSBrZXkgaW4gdGhlCldyaXR6IHNjcmlwdCBtdXN0IGJlIGRpc3RpbmN0LCBvciB0aGUgaG9sZGVyIG9mIHRoYXQgb25lIGtleSBjb3VsZApjb21wbGV0ZSB0aGUgY29vcGVyYXRpdmUgcGF0aCBhbG9uZS4AAAAUVXNlcktleUlzUHJvdG9jb2xLZXkAAAAdAAAAslRoZSBgYml0Y29pbi1zcHZgIHRpcCBoYXMgcmVhY2hlZCB0aGUgcG9zaXRpb24ncyBgbWF0dXJpdHlfaGVpZ2h0YAooNCwzMjAgYmxvY2tzIGJlZm9yZSBpdHMgdGltZWxvY2sgaGVpZ2h0IGJ5IGRlZmF1bHQpLCBzbyBub3QgZW5vdWdoCnRpbWUgaXMgbGVmdCBiZWZvcmUgdGhlIHRpbWVsb2NrIHRvIGJvcnJvdy4AAAAAAA9UaW1lbG9ja1Rvb1Nvb24AAAAAHgAAASJUaGUgY3VycmVudCBCaXRjb2luIGhlaWdodCBpcyBub3Qga25vd24gd2VsbCBlbm91Z2ggdG8gbWVhc3VyZSBhCnRpbWVsb2NrIGFnYWluc3Q6IGBiaXRjb2luLXNwdmAgaGFzIG5vIHRpcCB5ZXQsIG9yLCBmb3IgYGJvcnJvd2AsCmBsaXF1aWRhdGVgIGFuZCBgcmVmdW5kX2xpcXVpZGF0aW9uYCwgaXRzIHRpcCBoZWFkZXIgaXMgb2xkZXIgdGhhbgpgbWF4X3RpcF9hZ2Vfc2Vjc2AsIG9yLCBmb3IgYHdyaXRlX29mZmAsIGEgY2hhaW4gc3dpdGNoIGlzIHN0aWxsCnJld3JpdGluZyBpdHMgaGVpZ2h0IGluZGV4LgAAAAAAD1N0YWxlQml0Y29pblRpcAAAAAAfAAAA2EZld2VyIHRoYW4gYExJUVVJREFUSU9OX0NVVE9GRl9CTE9DS1NgICgyODgpIGJsb2NrcyByZW1haW4gYmV0d2VlbiB0aGUKYGJpdGNvaW4tc3B2YCB0aXAgYW5kIHRoZSBwb3NpdGlvbidzIHRpbWVsb2NrIGhlaWdodCwgc28gdGhlCmJvcnJvd2VyJ3MgdW5pbGF0ZXJhbCBleGl0IGlzIGFib3V0IHRvIG9wZW4gYW5kIGEgbGlxdWlkYXRpb24gaXMgbm8KbG9uZ2VyIGFjY2VwdGVkLgAAABdMaXF1aWRhdGlvbldpbmRvd0Nsb3NlZAAAAAAgAAAAV0EgYHNldF9ib3Jyb3dfdGltZWxvY2tfbWFyZ2luYCBvciBgc2V0X21heF90aXBfYWdlYCB2YWx1ZSBpcyBvdXRzaWRlCml0cyBhbGxvd2VkIHJhbmdlLgAAAAAVSW52YWxpZFRpbWVsb2NrUGFyYW1zAAAAAAAAIQAAAE5UaGUgYHJlcGF5YCBhbW91bnQgaXMgbmVnYXRpdmUsIG9yIGlzIHplcm8gd2hpbGUgdGhlIHBvc2l0aW9uIHN0aWxsCm93ZXMgZGVidC4AAAAAABJJbnZhbGlkUmVwYXlBbW91bnQAAAAAACIAAAB/QSB6ZXJvLWFtb3VudCBgcmVwYXlgLCB3aGljaCBjbG9zZXMgYSBwb3NpdGlvbiB0aGF0IG93ZXMgbm90aGluZywgd2FzCmNhbGxlZCBieSBhbiBhY2NvdW50IG90aGVyIHRoYW4gdGhlIHBvc2l0aW9uJ3MgZGVwb3NpdG9yLgAAAAAQTm90UG9zaXRpb25Pd25lcgAAACMAAAAoVGhlIGBib3Jyb3dgIGFtb3VudCBpcyB6ZXJvIG9yIG5lZ2F0aXZlLgAAABNJbnZhbGlkQm9ycm93QW1vdW50AAAAACQAAABGYGxpcXVpZGF0ZWAgd2FzIGNhbGxlZCBieSBhbiBhY2NvdW50IG90aGVyIHRoYW4gdGhlIHJlZ2lzdGVyZWQga2VlcGVyLgAAAAAACU5vdEtlZXBlcgAAAAAAACUAAAA8VGhlIHBvc2l0aW9uIG93ZXMgbm90aGluZywgc28gdGhlcmUgaXMgbm90aGluZyB0byBsaXF1aWRhdGUuAAAAEk5vdGhpbmdUb0xpcXVpZGF0ZQAAAAAAJgAAADdUaGUgcG9zaXRpb24gd2FzIG5ldmVyIGxpcXVpZGF0ZWQsIHNvIGl0IGhhcyBubyBlc2Nyb3cuAAAAAA5Fc2Nyb3dOb3RGb3VuZAAAAAAAJwAAADVUaGUgcG9zaXRpb24ncyBlc2Nyb3cgaXMgYWxyZWFkeSBzZXR0bGVkIG9yIHJlZnVuZGVkLgAAAAAAAA1Fc2Nyb3dOb3RPcGVuAAAAAAAAKAAAAFhUaGUgdHJhbnNhY3Rpb24gcHJvdmVuIHRvIGBzZXR0bGVfbGlxdWlkYXRpb25gIGlzIG5vdCB0aGUgcnVuZyB0aGUKbGlxdWlkYXRpb24gc2VsZWN0ZWQuAAAAFFNldHRsZW1lbnRUeE1pc21hdGNoAAAAKQAAAENgbGlxdWlkYXRlYCB3b3VsZCBjb3N0IHRoZSBrZWVwZXIgbW9yZSBVU0RDIHRoYW4gaXRzIGBtYXhfdXNkY19pbmAuAAAAABBTbGlwcGFnZUV4Y2VlZGVkAAAAKgAAAGpgcmVmdW5kX2xpcXVpZGF0aW9uYCB3YXMgY2FsbGVkIHdoaWxlIHRoZSBgYml0Y29pbi1zcHZgIHRpcCBpcyBzdGlsbApiZWxvdyB0aGUgZXNjcm93J3MgYGRlYWRsaW5lX2hlaWdodGAuAAAAAAAcU2V0dGxlbWVudERlYWRsaW5lTm90UmVhY2hlZAAAACsAAACLYHJlZnVuZF9saXF1aWRhdGlvbmAgd2FzIHJlZnVzZWQgYmVjYXVzZSB0aGUgc2VsZWN0ZWQgcnVuZyBpcwpjby1zaWduZWQ6IGl0IGNhbiBjb25maXJtIG9uIEJpdGNvaW4sIHNvIG9ubHkgYSBzZXR0bGVtZW50IGNsb3NlcyB0aGUKZXNjcm93LgAAAAAMUnVuZ0Nvc2lnbmVkAAAALAAAAFNUaGUgY29uc3RydWN0b3IgYGtlZXBlcl9zY3JpcHRfcHVia2V5YCBpcyBub3QgYSBQMldQS0gsIFAyV1NIIG9yIFAyVFIKc2NyaXB0UHViS2V5LgAAAAATSW52YWxpZEtlZXBlclNjcmlwdAAAAAAtAAAAh2BjbGFpbV9vdmVyc2hvb3RgIHdhcyBjYWxsZWQgZm9yIGFuIGVzY3JvdyB0aGF0IG93ZXMgdGhlIGRlcG9zaXRvcgpub3RoaW5nLCBvciBgY2xhaW1fa2VlcGVyX3JlZnVuZGAgZm9yIGEga2VlcGVyIHRoYXQgaXMgb3dlZCBub3RoaW5nLgAAAAAOTm90aGluZ1RvQ2xhaW0AAAAAAC4AAACFYGRlcG9zaXRgIHdhcyBjYWxsZWQgd2l0aCBubyBsYWRkZXIgc2lnbmF0dXJlcywgb3IgYGJvcnJvd2AsCmBsaXF1aWRhdGVgIG9yIGBxdW90ZV9saXF1aWRhdGlvbmAgZm9yIGEgcG9zaXRpb24gd2l0aCBubyBzdG9yZWQKbGFkZGVyLgAAAAAAAA1MYWRkZXJNaXNzaW5nAAAAAAAAPAAAAEhUaGUgbGFkZGVyIGRvZXMgbm90IGhhdmUgZXhhY3RseSBvbmUgc2lnbmF0dXJlIGZvciBlYWNoIG9mIHRoZSAxMApydW5ncy4AAAAMTGFkZGVyTGVuZ3RoAAAAPQAAAE9BIGxhZGRlciBzaWduYXR1cmUgaXMgbm90IGJ5IGB1c2VyX3B1YmtleWAgb3ZlciB0aGUgcnVuZyB0aGUgY29udHJhY3QKcmVidWlsZHMuAAAAABZMYWRkZXJTaWduYXR1cmVJbnZhbGlkAAAAAAA+AAAAiUEgbGFkZGVyIHNpZ25hdHVyZSwgb3IgdGhlIGNvLXNpZ25hdHVyZSBvZiBhIHJ1bmcsIGhhcyBhbiBzIHZhbHVlIGluIHRoZQp1cHBlciBoYWxmIG9mIHRoZSBjdXJ2ZSBvcmRlciwgd2hpY2ggQml0Y29pbiBub2RlcyBkbyBub3QgcmVsYXkuAAAAAAAAFExhZGRlclNpZ25hdHVyZUhpZ2hTAAAAPwAAAFdUaGUgZGVwb3NpdCBpcyB0b28gc21hbGw6IGFuIG91dHB1dCBvZiBzb21lIHJ1bmcgd291bGQgYmUgYmVsb3cgdGhlCkJpdGNvaW4gZHVzdCBsaW1pdC4AAAAAFExhZGRlckFtb3VudFRvb1NtYWxsAAAAQAAAAGlgcGF5b3V0X3Nwa2AgaXMgbm90IGEgUDJXUEtILCBQMldTSCBvciBQMlRSIHNjcmlwdFB1YktleSwgb3IgaXMgdGhlCmRlcG9zaXQncyBvd24gc2NyaXB0IG9yIHRoZSBrZWVwZXIncy4AAAAAAAATSW52YWxpZFBheW91dFNjcmlwdAAAAABBAAAAcVRoZSB0cmFuc2FjdGlvbiBwYXlzIHRoZSBkZXBvc2l0IHNjcmlwdCBpbiBtb3JlIHRoYW4gb25lIG91dHB1dCwgc28KdGhlIG91dHB1dCB0byB1c2UgYXMgY29sbGF0ZXJhbCBpcyBhbWJpZ3VvdXMuAAAAAAAAFFZhdWx0T3V0cHV0QW1iaWd1b3VzAAAAQgAAAH1gcHVibGlzaF9ydW5nX2Nvc2lnbmF0dXJlYCB3YXMgY2FsbGVkIGZvciBhIHBvc2l0aW9uIHdpdGggbm8gb3BlbgpsaXF1aWRhdGlvbjogbmV2ZXIgbGlxdWlkYXRlZCwgYWxyZWFkeSBzZXR0bGVkIG9yIHJlZnVuZGVkLgAAAAAAABNDb3NpZ25UYXJnZXROb3RPcGVuAAAAAEMAAABVVGhlIHJ1bmcgZ2l2ZW4gdG8gYHB1Ymxpc2hfcnVuZ19jb3NpZ25hdHVyZWAgaXMgbm90IHRoZSBvbmUgdGhlCmxpcXVpZGF0aW9uIHNlbGVjdGVkLgAAAAAAAA9SdW5nTm90U2VsZWN0ZWQAAAAARAAAAExUaGUgY28tc2lnbmF0dXJlIGlzIG5vdCBieSBgQ29uZmlnOjpwcm90b2NvbF9wdWJrZXlgIG92ZXIgdGhlIHNlbGVjdGVkCnJ1bmcuAAAAEkNvc2lnbmF0dXJlSW52YWxpZAAAAAAARQAAAEZUaGUgbGlxdWlkYXRpb24gYWxyZWFkeSBoYXMgaXRzIGNvLXNpZ25hdHVyZSwgd2hpY2ggaXMgbmV2ZXIgcmVwbGFjZWQuAAAAAAAPQWxyZWFkeUNvc2lnbmVkAAAAAEYAAACjYHB1Ymxpc2hfcmVsZWFzZV9wc2J0YCB3YXMgY2FsbGVkIGZvciBhIHBvc2l0aW9uIHRoYXQgaXMgbm90CmBDbG9zZWRgOiBpdCBzdGlsbCBvd2VzIGRlYnQsIHdhcyBuZXZlciBjbG9zZWQsIGlzIGJlaW5nIGxpcXVpZGF0ZWQsCm9yIHdhcyBsaXF1aWRhdGVkIG9yIHdyaXR0ZW4gb2ZmLgAAAAARUG9zaXRpb25Ob3RDbG9zZWQAAAAAAABQAAAAumBwdWJsaXNoX3JlbGVhc2VfcHNidGAgd2FzIGNhbGxlZCB3aXRoIGEgUFNCVCB0aGF0IGRpZmZlcnMgZnJvbSB0aGUKcmVsZWFzZSBhbHJlYWR5IHN0b3JlZCBmb3IgdGhlIHBvc2l0aW9uLiBBIHN0b3JlZCByZWxlYXNlIGlzIG5ldmVyCnJlcGxhY2VkOyBwdWJsaXNoaW5nIHRoZSBzYW1lIGJ5dGVzIGFnYWluIHN1Y2NlZWRzLgAAAAAAF1JlbGVhc2VBbHJlYWR5UHVibGlzaGVkAAAAAFEAAADFYGJvcnJvd2Agd2FzIHJlZnVzZWQgYmVjYXVzZSB0aGUgYGJpdGNvaW4tc3B2YCB0aXAgbGFzdCBjaGFuZ2VkIG1vcmUKdGhhbiBgbWF4X3RpcF9hZ2Vfc2Vjc2Agb2YgbGVkZ2VyIHRpbWUgYWdvOiB0aGUgbGlnaHQgY2xpZW50IGhhcwpzdG9wcGVkIHJlY2VpdmluZyBoZWFkZXJzLCB3aGF0ZXZlciB0aW1lIGl0cyB0aXAgaGVhZGVyIGNsYWltcy4AAAAAAAAUQml0Y29pblRpcE5vdFVwZGF0ZWQAAABSAAAAy2B3cml0ZV9vZmZgIHdhcyByZWZ1c2VkIGJlY2F1c2UgdGhlIHBvc2l0aW9uIGlzIG5vdCBpbiBkZWZhdWx0OiBpdApvd2VzIG5vdGhpbmcsIG9yIHRoZSBgYml0Y29pbi1zcHZgIHRpcCBpcyBzdGlsbCBtb3JlIHRoYW4gMjg3IGJsb2NrcwpiZWxvdyBpdHMgdGltZWxvY2sgaGVpZ2h0LCBzbyBpdCBjYW4gc3RpbGwgYmUgcmVwYWlkIG9yIGxpcXVpZGF0ZWQuAAAAAAxOb3REZWZhdWx0ZWQAAABTAAABGmBzdXBwbHlfdXNkY2Agb3IgYGJvcnJvd2Agd2FzIHJlZnVzZWQgYmVjYXVzZSB1bmNvbGxlY3RlZCBkZWJ0IGhhcwppbXBhaXJlZCB0aGUgcG9vbDogdGhlIHN1cHBseSBpbmRleCBpcyBiZWxvdyBvbmUgdGVudGggb2YgaXRzIHN0YXJ0aW5nCnZhbHVlLCBvciBzb21lIGxvc3MgZXhjZWVkZWQgd2hhdCB0aGUgcmVzZXJ2ZSBhbmQgdGhlIGxlbmRlcnMgY291bGQKYWJzb3JiLiBSZXBheSwgd2l0aGRyYXcsIGxpcXVpZGF0ZSwgd3JpdGUtb2ZmIGFuZCBgY292ZXJfbG9zc2Aga2VlcAp3b3JraW5nLgAAAAAADFBvb2xJbXBhaXJlZAAAAFQAAAAsVGhlIGBjb3Zlcl9sb3NzYCBhbW91bnQgaXMgemVybyBvciBuZWdhdGl2ZS4AAAASSW52YWxpZENvdmVyQW1vdW50AAAAAABVAAAAlGBjb3Zlcl9sb3NzYCB3YXMgcmVmdXNlZCBiZWNhdXNlIHRoZSBwb29sIGlzIG5vdCBpbXBhaXJlZDogaXQgYWNjZXB0cwpuZXcgc3VwcGx5LCBzbyBhIGNvdmVyIGNvdWxkIGJlIHNoYXJlZCB3aXRoIGxlbmRlcnMgd2hvIGpvaW5lZCBhZnRlcgp0aGUgbG9zcy4AAAAPUG9vbE5vdEltcGFpcmVkAAAAAFYAAACEYGNvdmVyX2xvc3NgIHdhcyByZWZ1c2VkIGJlY2F1c2UgdGhlIHBvb2wgaXMgaW1wYWlyZWQgYnV0IGl0cyBuZWVkCmlzIHplcm86IG5vIGxlbmRlciBob2xkcyBhIGNsYWltIG9uIGl0IGFuZCBubyBsb3NzIGlzIHVuYWJzb3JiZWQuAAAADk5vdGhpbmdUb0NvdmVyAAAAAABXAAAAwGBjb3Zlcl9sb3NzYCB3YXMgcmVmdXNlZCBiZWNhdXNlIGBhbW91bnRgIGlzIGxlc3MgdGhhbiB0aGUgd2hvbGUKbmVlZCAoYGdldF9yZWNvdmVyeV9uZWVkYCkuIEEgY292ZXIgcGF5cyB0aGUgd2hvbGUgbmVlZCBvciBpcwpyZWZ1c2VkOyBwYXllcnMgd2hvIHdhbnQgdG8gc2hhcmUgYSBjb3ZlciBwb29sIHRoZWlyIGZ1bmRzIGZpcnN0LgAAAA5Db3ZlckJlbG93TmVlZAAAAAAAWA==",
        "AAAAAQAAANdUaGUgbGlxdWlkYXRpb24gb2YgYSBwb3NpdGlvbiAoYGdldF9lc2Nyb3dgKSwgb24gdGhlIHRlcm1zIGl0IHdhcyBvcGVuZWQKd2l0aC4gS2VwdCBhZnRlciBpdCBzZXR0bGVzIG9yIGlzIHJlZnVuZGVkLCBhcyB0aGUgcmVjb3JkLCB1bnRpbCBhbm90aGVyCmxpcXVpZGF0aW9uIG9mIHRoZSBwb3NpdGlvbiByZXBsYWNlcyBpdC4gVVNEQyBhbW91bnRzIGFyZSBpbiBzdHJvb3BzLgAAAAAAAAAABkVzY3JvdwAAAAAADgAAAGVgYml0Y29pbi1zcHZgIHRpcCBoZWlnaHQgZnJvbSB3aGljaCBgcmVmdW5kX2xpcXVpZGF0aW9uYCBhY2NlcHRzIGl0LAp3aGlsZSBpdHMgcnVuZyBpcyBub3QgY28tc2lnbmVkLgAAAAAAAA9kZWFkbGluZV9oZWlnaHQAAAAABAAAAAAAAAAEZGVidAAAAAsAAAAAAAAABmtlZXBlcgAAAAAAEwAAABdVU0RDIHRoZSBrZWVwZXIgcHV0IGluLgAAAAALa2VlcGVyX3BheXMAAAAACwAAACJTYXRvc2hpcyB0aGUgcnVuZyBwYXlzIHRoZSBrZWVwZXIuAAAAAAALa2VlcGVyX3NhdHMAAAAABgAAACxgYml0Y29pbi1zcHZgIHRpcCBoZWlnaHQgd2hlbiBpdCB3YXMgb3BlbmVkLgAAAApvcGVuZWRfdGlwAAAAAAAEAAAATlRoZSBwYXJ0IG9mIGBrZWVwZXJfcGF5c2AgYWJvdmUgdGhlIGRlYnQsIHBhaWQgdG8gdGhlIGRlcG9zaXRvciBhdApzZXR0bGVtZW50LgAAAAAACW92ZXJzaG9vdAAAAAAAAAsAAACAV2hhdCB0aGUgZGVwb3NpdG9yIGNhbiBzdGlsbCBjb2xsZWN0IHdpdGggYGNsYWltX292ZXJzaG9vdGAuIE5vbi16ZXJvCm9ubHkgb25jZSBzZXR0bGVkLCB3aGVuIHRoZSBwYXltZW50IG9mIGBvdmVyc2hvb3RgIGZhaWxlZC4AAAANb3ZlcnNob290X2R1ZQAAAAAAAAsAAAAvT3JhY2xlIHByaWNlIHRoZSBydW5nIHdhcyBzZWxlY3RlZCBhdCwgcGVyIEJUQy4AAAAABXByaWNlAAAAAAAACwAAAAAAAAAEcnVuZwAAAAQAAABHVHhpZCBvZiB0aGUgcnVuZywgaW50ZXJuYWwgYnl0ZSBvcmRlcjogdGhlIHRyYW5zYWN0aW9uIHRoYXQgc2V0dGxlcyBpdC4AAAAACXJ1bmdfdHhpZAAAAAAAA+4AAAAgAAAAQVRoZSBwYXJ0IG9mIHRoZSBkZWJ0IGFib3ZlIGBrZWVwZXJfcGF5c2AsIGFic29yYmVkIGF0IHNldHRsZW1lbnQuAAAAAAAACXNob3J0ZmFsbAAAAAAAAAsAAAAAAAAABnN0YXR1cwAAAAAH0AAAAAxFc2Nyb3dTdGF0dXMAAAAAAAAAB3RyaWdnZXIAAAAH0AAAABJMaXF1aWRhdGlvblRyaWdnZXIAAA==",
        "AAAAAQAAAOpBIHNpbmdsZSBCVEMtY29sbGF0ZXJhbGl6ZWQgbGVuZGluZyBwb3NpdGlvbi4KClN0b3JlZCBpbiBwZXItZW50cnkgcGVyc2lzdGVudCBzdG9yYWdlIGtleWVkIGJ5IHRoZSBjb2xsYXRlcmFsIG91dHBvaW50LgpOZXZlciBzdG9yZWQgaW4gYSBncm93aW5nIGNvbGxlY3Rpb24gb24gdGhlIGluc3RhbmNlIC0gc2VlIENlcnRpSyB3YXJuaW5nCmFib3V0IHVuYm91bmRlZCBpbnN0YW5jZSBzdG9yYWdlIGdyb3d0aC4AAAAAAAAAAAAIUG9zaXRpb24AAAAMAAAARFNhdG9zaGlzIGxvY2tlZCBpbiB0aGUgUDJXU0ggb3V0cHV0IC0gdmVyaWZpZWQgb24tY2hhaW4gZnJvbSByYXdfdHguAAAADGJ0Y19zYXRvc2hpcwAAAAYAAABFQml0Y29pbiB0cmFuc2FjdGlvbiBJRCAoMzIgYnl0ZXMsIGludGVybmFsL2xpdHRsZS1lbmRpYW4gYnl0ZSBvcmRlcikuAAAAAAAACGJ0Y190eGlkAAAD7gAAACAAAAAtSW5kZXggb2YgdGhlIGNvbGxhdGVyYWwgb3V0cHV0IGluIGBidGNfdHhpZGAuAAAAAAAAD2NvbGxhdGVyYWxfdm91dAAAAAAEAAAAhGBQcm90b2NvbFN0YXRlOjpib3Jyb3dfaW5kZXhgIHdoZW4gYHVzZGNfZGVidGAgd2FzIGxhc3QgYnJvdWdodCB1cCB0bwpkYXRlLiBDdXJyZW50IGRlYnQgaXMgYHVzZGNfZGVidCAqIGJvcnJvd19pbmRleCAvIGRlYnRfaW5kZXhgLgAAAApkZWJ0X2luZGV4AAAAAAALAAAAQ1RoZSBkZXBvc2l0b3IncyBTdGVsbGFyIGFkZHJlc3MgKG11c3QgcmVwYXkgdG8gY2xvc2UgdGhlIHBvc2l0aW9uKS4AAAAACWRlcG9zaXRvcgAAAAAAABMAAAA8U3RlbGxhciBsZWRnZXIgc2VxdWVuY2UgbnVtYmVyIGF0IHRoZSBsYXN0IGludGVyZXN0IGFjY3J1YWwuAAAAEmxhc3RfdXBkYXRlX2xlZGdlcgAAAAAABAAAAQ9CaXRjb2luIGhlaWdodCBhdCB3aGljaCB0aGUgbG9hbiBpcyBkdWU6IGB0aW1lbG9ja19oZWlnaHRgIG1pbnVzIHRoZQpgYm9ycm93X3RpbWVsb2NrX21hcmdpbl9ibG9ja3NgIGluIGZvcmNlIGF0IHRoZSBkZXBvc2l0LCBvciB6ZXJvIGlmCnRoZSBtYXJnaW4gaXMgbGFyZ2VyLiBOZXZlciBjaGFuZ2VzOyBmcm9tIHRoaXMgaGVpZ2h0IG9uIGBib3Jyb3dgIGlzCnJlZnVzZWQgYW5kIGFuIHVucGFpZCBsb2FuIGNhbiBiZSBsaXF1aWRhdGVkIHdoYXRldmVyIGl0cyBoZWFsdGguAAAAAA9tYXR1cml0eV9oZWlnaHQAAAAABAAAAI9UaGUgMzQtYnl0ZSBQMldTSCBzY3JpcHRQdWJLZXkgKE9QXzAgKyAzMi1ieXRlIHNjcmlwdCBoYXNoKSBvZiB0aGlzIGRlcG9zaXQuClVzZWQgYnkgdGhlIGJhY2tlbmQgdG8gaWRlbnRpZnkgd2hpY2ggVVRYTyB0byBjby1zaWduIGZvciByZWxlYXNlLgAAAAATcDJ3c2hfc2NyaXB0X3B1YmtleQAAAAAOAAAAAAAAAAZzdGF0dXMAAAAAB9AAAAAOUG9zaXRpb25TdGF0dXMAAAAAAEJBYnNvbHV0ZSBCaXRjb2luIGJsb2NrIGhlaWdodCBmb3IgdGhlIENMVFYgZW1lcmdlbmN5IGVzY2FwZSBoYXRjaC4AAAAAAA90aW1lbG9ja19oZWlnaHQAAAAABAAAAGFPdXRzdGFuZGluZyBVU0RDIGRlYnQgaW4gc3Ryb29wcyAoMSBVU0RDID0gMTBfMDAwXzAwMCBzdHJvb3BzKS4KR3Jvd3Mgd2l0aCBlYWNoIGludGVyZXN0IGFjY3J1YWwuAAAAAAAACXVzZGNfZGVidAAAAAAAAAsAAAGgVGhlIGRlcG9zaXRvcidzIDMzLWJ5dGUgY29tcHJlc3NlZCBCaXRjb2luIHB1YmxpYyBrZXkuCkFscmVhZHkgcHVibGljIGluZm9ybWF0aW9uIC0gaXQncyByZXZlYWxlZCB0aGUgbW9tZW50IGVpdGhlcgpzcGVuZGluZyBwYXRoIGlzIHVzZWQgLSBzbyBzdG9yaW5nIGl0IHBsYWludGV4dCBpcyBub3QgYSBuZXcgcHJpdmFjeQpsZWFrLiBMZXRzIHRoZSBhdXRvLWNvc2lnbiByZWxheWVyIHdhdGNoZXIgcmVjb25zdHJ1Y3QgdGhlIHJlZGVlbQpzY3JpcHQgYW5kIHRoZSB1c2VyJ3MgZGVmYXVsdCByZXR1cm4gYWRkcmVzcyAoYSBQMldQS0ggYWRkcmVzcwpkZXJpdmVkIGZyb20gdGhpcyBrZXkpIGZyb20gb24tY2hhaW4gc3RhdGUgYWxvbmUsIHdpdGhvdXQgYSBzZXBhcmF0ZQpvZmYtY2hhaW4gInJldHVybiBhZGRyZXNzIiBzdG9yZS4AAAALdXNlcl9wdWJrZXkAAAAD7gAAACE=",
        "AAAAAQAAACVUaGUgcmVnaXN0ZXJlZCBrZWVwZXIgKGBnZXRfa2VlcGVyYCkuAAAAAAAAAAAAAApLZWVwZXJJbmZvAAAAAAACAAAAIFN0ZWxsYXIgYWRkcmVzcyB0aGF0IGxpcXVpZGF0ZXMuAAAAB2FkZHJlc3MAAAAAEwAAADlCaXRjb2luIG91dHB1dCBzY3JpcHQgdGhhdCByZWNlaXZlcyB0aGUga2VlcGVyJ3MgcGF5bWVudC4AAAAAAAANc2NyaXB0X3B1YmtleQAAAAAAAA4=",
        "AAAAAQAAAEJBIHN0b3JlZCBsYWRkZXIgd2l0aCB3aGF0IGl0cyBydW5ncyBhcmUgYnVpbHQgZnJvbSAoYGdldF9sYWRkZXJgKS4AAAAAAAAAAAAKTGFkZGVyVmlldwAAAAAABgAAABVWYWx1ZSBvZiB0aGF0IG91dHB1dC4AAAAAAAAPY29sbGF0ZXJhbF9zYXRzAAAAAAYAAAAmSW5kZXggb2YgdGhlIG91dHB1dCBldmVyeSBydW5nIHNwZW5kcy4AAAAAAA9jb2xsYXRlcmFsX3ZvdXQAAAAABAAAAAAAAAAKa2VlcGVyX3NwawAAAAAADgAAAAAAAAAKcGF5b3V0X3NwawAAAAAADgAAADZUeGlkIG9mIGVhY2ggcnVuZywgaW50ZXJuYWwgYnl0ZSBvcmRlciwgaW4gcnVuZyBvcmRlci4AAAAAAApydW5nX3R4aWRzAAAAAAPqAAAD7gAAACAAAAAAAAAABHNpZ3MAAAPqAAAD7gAAAEE=",
        "AAAAAQAAAFVQb29sIHRvdGFscyBwcm9qZWN0ZWQgdG8gdGhlIGN1cnJlbnQgbGVkZ2VyIChgZ2V0X3Bvb2xfdG90YWxzYCksIGFsbCBpbgpVU0RDIHN0cm9vcHMuAAAAAAAAAAAAAApQb29sVG90YWxzAAAAAAAFAAAAiUxpcXVpZGl0eSBhIGxlbmRlciBjb3VsZCB3aXRoZHJhdyBvciBhIGJvcnJvd2VyIGRyYXcgbm93OgpgdG90YWxfc3VwcGx5X2Fzc2V0cyAtIHRvdGFsX2JvcnJvd2VkIC0gcGVuZGluZ19saXF1aWRhdGlvbmAsIG5ldmVyCmJlbG93IHplcm8uAAAAAAAACWF2YWlsYWJsZQAAAAAAAAsAAAAmRGVidCBvZiBldmVyeSBvcGVuIGxpcXVpZGF0aW9uIGVzY3Jvdy4AAAAAABNwZW5kaW5nX2xpcXVpZGF0aW9uAAAAAAsAAAAlVGhlIHByb3RvY29sJ3Mgc2hhcmUgb2YgdGhlIGludGVyZXN0LgAAAAAAAAxyZXNlcnZlX3VzZGMAAAALAAAAJE91dHN0YW5kaW5nIGRlYnQsIGludGVyZXN0IGluY2x1ZGVkLgAAAA50b3RhbF9ib3Jyb3dlZAAAAAAACwAAADhVU0RDIHRoZSBsZW5kZXJzIGhvbGQgY2xhaW0gdG8sIHByaW5jaXBhbCBwbHVzIGludGVyZXN0LgAAABN0b3RhbF9zdXBwbHlfYXNzZXRzAAAAAAs=",
        "AAAAAgAAACJXaGVyZSBhIGxpcXVpZGF0aW9uIGVzY3JvdyBzdGFuZHMuAAAAAAAAAAAADEVzY3Jvd1N0YXR1cwAAAAMAAAAAAAAAR1RoZSBrZWVwZXIncyBVU0RDIGlzIGhlbGQgdW50aWwgdGhlIHNlbGVjdGVkIHJ1bmcgaXMgcHJvdmVuIG9uIEJpdGNvaW4uAAAAAARPcGVuAAAAAAAAADlUaGUgcnVuZyB3YXMgcHJvdmVuIGFuZCB0aGUgVVNEQyByZWxlYXNlZCB0byB0aGUgbGVuZGVycy4AAAAAAAAHU2V0dGxlZAAAAAAAAAAAk1RoZSBydW5nIHdhcyBub3QgY28tc2lnbmVkIGJ5IHRoZSBkZWFkbGluZTogdGhlIHBvc2l0aW9uIGlzIGBBY3RpdmVgCmFnYWluIGFuZCB0aGUgVVNEQyBpcyB0aGUga2VlcGVyJ3MsIHBhaWQgb3Igd2FpdGluZyBmb3IKYGNsYWltX2tlZXBlcl9yZWZ1bmRgLgAAAAAIUmVmdW5kZWQ=",
        "AAAAAQAAAFBHbG9iYWwgcHJvdG9jb2wgYWNjb3VudGluZy4KCkEgc2luZ2xlIGluc3RhbmNlIHN0b3JlZCB1bmRlciBgRGF0YUtleTo6UHJvdG9jb2xgLgAAAAAAAAANUHJvdG9jb2xTdGF0ZQAAAAAAAAkAAAEgQ3VtdWxhdGl2ZSBib3Jyb3cgaW5kZXgsIHNjYWxlZCBieSBgcmF0ZXM6OklOREVYX09ORWAuIEl0IGdyb3dzIGF0IHRoZQpib3Jyb3cgcmF0ZSBpbiBmb3JjZSBvdmVyIGVhY2ggaW50ZXJ2YWwgYW5kIGlzIGJyb3VnaHQgdXAgdG8gZGF0ZQpiZWZvcmUgYW55dGhpbmcgY2hhbmdlcyB1dGlsaXphdGlvbiwgc28gYSBwYXN0IGludGVydmFsIGlzIGFsd2F5cwpwcmljZWQgYXQgdGhlIHJhdGUgdGhhdCBhcHBsaWVkIGR1cmluZyBpdCAoR0hTQS1jOWdnLWM0NzYtOXZjOCwKR0hTQS1mcmo1LTV3bXYtd3ZtMykuAAAADGJvcnJvd19pbmRleAAAAAsAAAA1TGVkZ2VyIGBib3Jyb3dfaW5kZXhgIHdhcyBsYXN0IGJyb3VnaHQgdXAgdG8gZGF0ZSBhdC4AAAAAAAAMaW5kZXhfbGVkZ2VyAAAABAAAAg5UaGUgc3VwcGx5IGluZGV4IGp1c3QgYmVmb3JlIHRoZSBsb3NzIHRoYXQgaW1wYWlyZWQgdGhlIHBvb2w6IHRoZQptb3N0IGEgYGNvdmVyX2xvc3NgIGNhbiByZXN0b3JlIHRoZSBpbmRleCB0bywgc28gYSBjb3ZlciBuZXZlciBsaWZ0cwphIGxlbmRlciBhYm92ZSB0aGUgdmFsdWUgdGhleSBoZWxkIGJlZm9yZSB0aGF0IGxvc3MuIGAwYCB3aGVuIG5vCnJlY292ZXJ5IGlzIG9wZW4uIFNldCBieSBgbG9zczo6YWJzb3JiX2xvc3NgIHdoZW4gYSBsb3NzIG1vdmVzIHRoZQpwb29sIGZyb20gbm90IGltcGFpcmVkIHRvIGltcGFpcmVkLCBrZXB0IGJ5IGxhdGVyIGxvc3NlcyB3aGlsZSBpdApzdGF5cyBpbXBhaXJlZCwgYW5kIGNsZWFyZWQgb25jZSB0aGUgcG9vbCBpcyBubyBsb25nZXIgaW1wYWlyZWQ6CmJ5IHRoZSBjb3ZlciB0aGF0IHJlcGFpcnMgaXQsIG9yIGJ5IHRoZSBmaXJzdCBhY2NydWFsIGFmdGVyIGludGVyZXN0CmxpZnRzIHRoZSBpbmRleCBiYWNrIHRvIG9uZSB0ZW50aCwgd2hpY2ggZW5kcyB0aGUgcmVjb3ZlcnkuAAAAAAAOcmVjb3ZlcnlfaW5kZXgAAAAAAAsAAADqUHJvdG9jb2wgcmVzZXJ2ZSBpbiBVU0RDIChzdHJvb3BzKTogdGhlIHNoYXJlIG9mIGFjY3J1ZWQgaW50ZXJlc3Qga2VwdApiYWNrIGZyb20gbGVuZGVycyAoYFBST1RPQ09MX0ZFRV9CUGApLiBUaGUgZmlyc3QgdG8gYWJzb3JiIGEgbG9zcywgYmVmb3JlCnRoZSBsZW5kZXJzOiBhIHdyaXR0ZW4tb2ZmIGRlYnQgb3IgYSBsaXF1aWRhdGlvbidzIHNob3J0ZmFsbC4gTm90aGluZwplbHNlIHRha2VzIGZyb20gaXQuAAAAAAAMcmVzZXJ2ZV91c2RjAAAACwAAARRDdW11bGF0aXZlIHN1cHBseSBpbmRleCwgc2NhbGVkIGJ5IGByYXRlczo6SU5ERVhfT05FYC4gR3Jvd3MgYnkgdGhlCmxlbmRlcnMnIDg1JSBzaGFyZSBvZiB0aGUgaW50ZXJlc3QgZWFjaCBhY2NydWFsIGFkZHMgdG8KYHRvdGFsX2JvcnJvd2VkYCwgYW5kIGZhbGxzIHdoZW4gYSBsb3NzIGV4Y2VlZHMgdGhlIHJlc2VydmUKKGBsb3NzOjphYnNvcmJfbG9zc2ApLCBzbyBhIGxlbmRlcidzIGJhbGFuY2UgY2FuIGdvIGRvd24uIFRoZQpjb3VudGVycGFydCBvZiBgYm9ycm93X2luZGV4YC4AAAAMc3VwcGx5X2luZGV4AAAACwAAAIlUb3RhbCBvdXRzdGFuZGluZyBVU0RDIGRlYnQgYWNyb3NzIGFsbCBhY3RpdmUgcG9zaXRpb25zIChpbiBzdHJvb3BzKS4KVXBkYXRlZCBvbiBldmVyeSBib3Jyb3csIHJlcGF5LCBhY2NydWFsLCBsaXF1aWRhdGlvbiBhbmQgd3JpdGUtb2ZmLgAAAAAAAA50b3RhbF9ib3Jyb3dlZAAAAAAACwAAANRTdW0gb2YgdGhlIGRlYnQgb2YgZXZlcnkgb3BlbiBsaXF1aWRhdGlvbiBlc2Nyb3cgKHN0cm9vcHMpLiBJdCBsZWZ0CmB0b3RhbF9ib3Jyb3dlZGAgYW5kIGVhcm5zIG5vIGludGVyZXN0LCBhbmQgdW50aWwgaXQgc2V0dGxlcyBvciBpcwpyZWZ1bmRlZCBpdCBpcyBuZWl0aGVyIGxpcXVpZGl0eSBub3Igcm9vbSB1bmRlciBgQ29uZmlnOjptYXhfdG90YWxfYm9ycm93ZWRgLgAAABl0b3RhbF9wZW5kaW5nX2xpcXVpZGF0aW9uAAAAAAAACwAAAPhTdW0gb2YgZXZlcnkgbGVuZGVyJ3Mgc2NhbGVkIGJhbGFuY2UuIEEgbGVuZGVyJ3MgVVNEQyB2YWx1ZSBpcwpgc2NhbGVkICogc3VwcGx5X2luZGV4IC8gSU5ERVhfT05FYCwgc28gaW50ZXJlc3QgcmVhY2hlcyBsZW5kZXJzIGJ5Cmdyb3dpbmcgYHN1cHBseV9pbmRleGAsIG5ldmVyIGJ5IHRvdWNoaW5nIGEgcGVyLWxlbmRlciBlbnRyeS4gVXNlCmB0b3RhbF9zdXBwbHlfYXNzZXRzYCBmb3IgdGhlIHBvb2wncyBzdXBwbGllZCBVU0RDLgAAABN0b3RhbF9zY2FsZWRfc3VwcGx5AAAAAAsAAAEDVW5jb2xsZWN0ZWQgZGVidCwgaW4gVVNEQyBzdHJvb3BzLCB0aGF0IG5laXRoZXIgdGhlIHJlc2VydmUgbm9yIHRoZQpsZW5kZXJzJyBhc3NldHMgY291bGQgYWJzb3JiLiBXaGlsZSBpdCBpcyBub24temVybyB0aGUgcG9vbCByZWZ1c2VzCm5ldyBzdXBwbHkgYW5kIG5ldyBib3Jyb3dzIChgUG9vbEltcGFpcmVkYCkuIFRoZXJlIGlzIG5vIGFkbWluCnVuZnJlZXplOiBvbmx5IGBjb3Zlcl9sb3NzYCwgd2hpY2ggcGF5cyBpdCBmaXJzdCwgbG93ZXJzIGl0LgAAAAAPdW5hYnNvcmJlZF9sb3NzAAAAAAs=",
        "AAAAAgAAABpQb3NpdGlvbiBsaWZlY3ljbGUgc3RhdGVzLgAAAAAAAAAAAA5Qb3NpdGlvblN0YXR1cwAAAAAABQAAAAAAAAAAAAAABkFjdGl2ZQAAAAAAAAAAAEpMb2FuIGZ1bGx5IHJlcGFpZDsgcHJvdG9jb2wgY28tc2lnbmF0dXJlIGZvciBCVEMgcmVsZWFzZSBoYXMgYmVlbiBlbWl0dGVkLgAAAAAABkNsb3NlZAAAAAAAAAAAAIlVbnBhaWQgYXQgaXRzIG1hdHVyaXR5LCBvciB1bmRlcmNvbGxhdGVyYWxpemVkIGJlZm9yZSBpdCwgYW5kCmxpcXVpZGF0ZWQ6IHRoZSBzZWxlY3RlZCBydW5nIHdhcyBwcm92ZW4gb24gQml0Y29pbiBhbmQgdGhlIGVzY3JvdwpzZXR0bGVkLgAAAAAAAApMaXF1aWRhdGVkAAAAAAAAAAABgFRoZSBsb2FuIHdhcyBub3QgcmVwYWlkIHdoaWxlIGl0IGNvdWxkIHN0aWxsIGJlIGxpcXVpZGF0ZWQ6IHRoZQpCaXRjb2luIHRpcCByZWFjaGVkIDI4NyBibG9ja3MgYmVmb3JlIHRoZSB0aW1lbG9jayBoZWlnaHQgd2l0aCBkZWJ0Cm91dHN0YW5kaW5nLCBhbmQgYHdyaXRlX29mZmAgdG9vayB0aGF0IGRlYnQgb2ZmIHRoZSBib29rcywgYWJzb3JiZWQKYnkgdGhlIHJlc2VydmUgYW5kIHRoZW4gYnkgdGhlIGxlbmRlcnMuIGB1c2RjX2RlYnRgIGlzIHplcm87IHRoZQp3cml0dGVuLW9mZiBhbW91bnQgaXMgaW4gdGhlIGB3cml0dGVuX29mZmAgZXZlbnQuIFRlcm1pbmFsOiBpdCBpcwpuZXZlciByZXBhaWQsIGxpcXVpZGF0ZWQgb3IgcmVsZWFzZWQgYnkgdGhlIHByb3RvY29sLgAAAAlEZWZhdWx0ZWQAAAAAAAAAAAAAnVRoZSBrZWVwZXIncyBVU0RDIGlzIGluIGVzY3JvdyB1bnRpbCB0aGUgc2VsZWN0ZWQgcnVuZyBpcyBwcm92ZW4gb24KQml0Y29pbi4gYHVzZGNfZGVidGAgc3RheXMgYXQgdGhlIGRlYnQgdGhlIGxpcXVpZGF0aW9uIG9wZW5lZCB3aXRoIGFuZAplYXJucyBubyBpbnRlcmVzdC4AAAAAAAALTGlxdWlkYXRpbmcA",
        "AAAAAQAAAEtBIGxlbmRlcidzIHN1cHBseSwgcHJvamVjdGVkIHRvIHRoZSBjdXJyZW50IGxlZGdlciAoYGdldF9zdXBwbHlfcG9zaXRpb25gKS4AAAAAAAAAAA5TdXBwbHlQb3NpdGlvbgAAAAAAAgAAAEBTY2FsZWQgdW5pdHMgdGhlIGxlbmRlciBob2xkcywgYXMgc3RvcmVkLiBVbmNoYW5nZWQgYnkgaW50ZXJlc3QuAAAABnNjYWxlZAAAAAAACwAAAGJUaGVpciBjdXJyZW50IHZhbHVlIGluIFVTREMgc3Ryb29wczoKYGZsb29yKHNjYWxlZCAqIHN1cHBseV9pbmRleCAvIDFlMTgpYCBhdCB0aGUgcHJvamVjdGVkIGluZGV4LgAAAAAABXZhbHVlAAAAAAAACw==",
        "AAAAAQAAAGhUaGUgdGVybXMgYGxpcXVpZGF0ZWAgd291bGQgYWNjZXB0IG5vdyAoYHF1b3RlX2xpcXVpZGF0aW9uYCksIHdpdGggdGhlCmZpZWxkcyBvZiBbYExpcXVpZGF0aW9uUmVjZWlwdGBdLgAAAAAAAAAQTGlxdWlkYXRpb25RdW90ZQAAAAkAAAAAAAAAD2RlYWRsaW5lX2hlaWdodAAAAAAEAAAAAAAAAARkZWJ0AAAACwAAAAAAAAALa2VlcGVyX3BheXMAAAAACwAAAAAAAAALa2VlcGVyX3NhdHMAAAAABgAAAAAAAAAJb3ZlcnNob290AAAAAAAACwAAAAAAAAAEcnVuZwAAAAQAAAAAAAAACXJ1bmdfdHhpZAAAAAAAA+4AAAAgAAAAAAAAAAlzaG9ydGZhbGwAAAAAAAALAAAAAAAAAAd0cmlnZ2VyAAAAB9AAAAASTGlxdWlkYXRpb25UcmlnZ2VyAAA=",
        "AAAAAQAAAFNUaGUgdGVybXMgYSBsaXF1aWRhdGlvbiB3YXMgYWNjZXB0ZWQgb24gKGBsaXF1aWRhdGVgKS4gVVNEQyBhbW91bnRzIGFyZSBpbgpzdHJvb3BzLgAAAAAAAAAAEkxpcXVpZGF0aW9uUmVjZWlwdAAAAAAACQAAABpgRXNjcm93OjpkZWFkbGluZV9oZWlnaHRgLgAAAAAAD2RlYWRsaW5lX2hlaWdodAAAAAAEAAAAJE91dHN0YW5kaW5nIGRlYnQsIGludGVyZXN0IGluY2x1ZGVkLgAAAARkZWJ0AAAACwAAAEdXaGF0IHRoZSBrZWVwZXIgcHV0cyBpbiBlc2Nyb3cgZm9yIHRoYXQgcnVuZzogaXRzIHZhbHVlIGxlc3MgdGhlIGJvbnVzLgAAAAALa2VlcGVyX3BheXMAAAAACwAAACNTYXRvc2hpcyB0aGF0IHJ1bmcgcGF5cyB0aGUga2VlcGVyLgAAAAALa2VlcGVyX3NhdHMAAAAABgAAAD9UaGUgcGFydCBvZiBga2VlcGVyX3BheXNgIGFib3ZlIHRoZSBkZWJ0LCBvd2VkIHRvIHRoZSBib3Jyb3dlci4AAAAACW92ZXJzaG9vdAAAAAAAAAsAAACEVGhlIHNlbGVjdGVkIHJ1bmc6IHRoZSBzbWFsbGVzdCB3aG9zZSBrZWVwZXIgb3V0cHV0IGNvdmVycyB0aGUgZGVidApwbHVzIHRoZSBib251cyBhdCB0aGUgb3JhY2xlIHByaWNlLCBvciB0aGUgdG9wIG9uZSBpZiBub25lIGRvZXMuAAAABHJ1bmcAAAAEAAAAJ1R4aWQgb2YgdGhhdCBydW5nLCBpbnRlcm5hbCBieXRlIG9yZGVyLgAAAAAJcnVuZ190eGlkAAAAAAAD7gAAACAAAABTRGVidCB0aGF0IGBrZWVwZXJfcGF5c2AgbGVhdmVzIHVuY292ZXJlZC4gWmVybyB1bmxlc3Mgbm90IGV2ZW4gdGhlIHRvcApydW5nIGNvdmVycy4AAAAACXNob3J0ZmFsbAAAAAAAAAsAAAAAAAAAB3RyaWdnZXIAAAAH0AAAABJMaXF1aWRhdGlvblRyaWdnZXIAAA==",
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
        "AAAABQAAAK1FbWl0dGVkIGFmdGVyIGBkZXBvc2l0YCB3aXRoIHRoZSBwb3NpdGlvbidzIHByZS1zaWduZWQgbGlxdWlkYXRpb24KdHJhbnNhY3Rpb25zLiBXaXRoIHRoZSBwb3NpdGlvbiBhbmQgdGhlIHByb3RvY29sIGtleSwgZW5vdWdoIHRvIHJlYnVpbGQKZWFjaCBydW5nIGFuZCBjaGVjayBpdHMgc2lnbmF0dXJlLgAAAAAAAAAAAAARTGFkZGVyU3RvcmVkRXZlbnQAAAAAAAABAAAADWxhZGRlcl9zdG9yZWQAAAAAAAAGAAAAAAAAAAR0eGlkAAAD7gAAACAAAAABAAAAAAAAAAR2b3V0AAAABAAAAAAAAAAAAAAACnBheW91dF9zcGsAAAAAAA4AAAAAAAAAAAAAAAprZWVwZXJfc3BrAAAAAAAOAAAAAAAAAAAAAAAKcnVuZ190eGlkcwAAAAAD6gAAA+4AAAAgAAAAAAAAAAAAAAAEc2lncwAAA+oAAAPuAAAAQQAAAAAAAAAC",
        "AAAABQAAAJRFbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgaG93IG9sZCB0aGUgYGJpdGNvaW4tc3B2YCB0aXAgbWF5IGJlLCBpbgpzZWNvbmRzLCBmb3IgYGJvcnJvd2AgYW5kIGBsaXF1aWRhdGVgIHRvIHJlbHkgb24gaXQgLSBzZWUgYHNldF9tYXhfdGlwX2FnZWAuAAAAAAAAABFNYXhUaXBBZ2VTZXRFdmVudAAAAAAAAAEAAAAPbWF4X3RpcF9hZ2Vfc2V0AAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAAAAAAEG1heF90aXBfYWdlX3NlY3MAAAAGAAAAAAAAAAI=",
        "AAAABQAAALFFbWl0dGVkIHdoZW4gdGhlIHByb3RvY29sJ3Mgc2lnbmF0dXJlIGZvciB0aGUgc2VsZWN0ZWQgcnVuZyBpcyBzdG9yZWQKKGBwdWJsaXNoX3J1bmdfY29zaWduYXR1cmVgKS4gRnJvbSBoZXJlIG9uIGBnZXRfbGlxdWlkYXRpb25fdHhgIHJldHVybnMgYQp0cmFuc2FjdGlvbiBhbnlvbmUgY2FuIGJyb2FkY2FzdC4AAAAAAAAAAAAAEVJ1bmdDb3NpZ25lZEV2ZW50AAAAAAAAAQAAAA1ydW5nX2Nvc2lnbmVkAAAAAAAABQAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAQAAAAAAAAAEdm91dAAAAAQAAAAAAAAAAAAAAARydW5nAAAABAAAAAAAAABCVHhpZCBvZiB0aGUgcnVuZywgaW50ZXJuYWwgYnl0ZSBvcmRlci4gU2lnbmluZyBkb2VzIG5vdCBjaGFuZ2UgaXQuAAAAAAAJcnVuZ190eGlkAAAAAAAD7gAAACAAAAAAAAAAGGByIHx8IHMgfHwgcmVjb3ZlcnlfaWRgLgAAAANzaWcAAAAD7gAAAEEAAAAAAAAAAg==",
        "AAAABQAAALRFbWl0dGVkIHdoZW4gdGhlIGd1YXJkaWFuIHBhdXNlcyB0aGUgcG9vbCAtIHNlZSBgZ3VhcmRpYW5fcGF1c2VgLiBPbmx5CmVtaXR0ZWQgd2hlbiB0aGUgY2FsbCBhY3R1YWxseSBwYXVzZWQgaXQ6IGEgY2FsbCBvbiBhbiBhbHJlYWR5IHBhdXNlZApwb29sIGNoYW5nZXMgbm90aGluZyBhbmQgZW1pdHMgbm90aGluZy4AAAAAAAAAE0d1YXJkaWFuUGF1c2VkRXZlbnQAAAAAAQAAAA9ndWFyZGlhbl9wYXVzZWQAAAAAAQAAAAAAAAAIZ3VhcmRpYW4AAAATAAAAAQAAAAI=",
        "AAAABQAAAIZFbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgdGhlIGBiaXRjb2luLXNwdmAgY29udHJhY3QgdGhhdCB2ZXJpZmllcwpkZXBvc2l0cyBhbmQgbGlxdWlkYXRpb24gc2V0dGxlbWVudHMgLSBzZWUgYHNldF9zcHZfY29udHJhY3RgLgAAAAAAAAAAABNTcHZDb250cmFjdFNldEV2ZW50AAAAAAEAAAAQc3B2X2NvbnRyYWN0X3NldAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAAAAAAEG5ld19zcHZfY29udHJhY3QAAAATAAAAAAAAAAI=",
        "AAAABQAAAExFbWl0dGVkIHdoZW4gYGNsYWltX292ZXJzaG9vdGAgcGF5cyB0aGUgZGVwb3NpdG9yIHdoYXQgc2V0dGxlbWVudCBjb3VsZCBub3QuAAAAAAAAABVPdmVyc2hvb3RDbGFpbWVkRXZlbnQAAAAAAAABAAAAEW92ZXJzaG9vdF9jbGFpbWVkAAAAAAAABAAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAQAAAAAAAAAJZGVwb3NpdG9yAAAAAAAAEwAAAAEAAAAAAAAABHZvdXQAAAAEAAAAAAAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAI=",
        "AAAABQAAAIlFbWl0dGVkIHdoZW4gdGhlIGtlZXBlciBvcGVucyBhIGxpcXVpZGF0aW9uOiBpdHMgVVNEQyBpcyBpbiBlc2Nyb3csIGFuZAp0aGUgZGVidCBpcyBwZW5kaW5nIHVudGlsIHRoZSBzZWxlY3RlZCBydW5nIGlzIHByb3ZlbiBvbiBCaXRjb2luLgAAAAAAAAAAAAAWTGlxdWlkYXRpb25PcGVuZWRFdmVudAAAAAAAAQAAABJsaXF1aWRhdGlvbl9vcGVuZWQAAAAAAAwAAAAAAAAABHR4aWQAAAPuAAAAIAAAAAEAAAAAAAAABmtlZXBlcgAAAAAAEwAAAAEAAAAAAAAABHZvdXQAAAAEAAAAAAAAAAAAAAAHdHJpZ2dlcgAAAAfQAAAAEkxpcXVpZGF0aW9uVHJpZ2dlcgAAAAAAAAAAAEBEZWJ0IG1vdmVkIG91dCBvZiBgdG90YWxfYm9ycm93ZWRgLCBpbnRlcmVzdCBpbmNsdWRlZCAoc3Ryb29wcykuAAAABGRlYnQAAAALAAAAAAAAAChVU0RDIHRoZSBrZWVwZXIgaGFzIGluIGVzY3JvdyAoc3Ryb29wcykuAAAAC2tlZXBlcl9wYXlzAAAAAAsAAAAAAAAAP09yYWNsZSBwcmljZSB0aGUgcnVuZyB3YXMgc2VsZWN0ZWQgYXQsIGluIFVTREMgc3Ryb29wcyBwZXIgQlRDLgAAAAAFcHJpY2UAAAAAAAALAAAAAAAAAAAAAAAEcnVuZwAAAAQAAAAAAAAAIlNhdG9zaGlzIHRoZSBydW5nIHBheXMgdGhlIGtlZXBlci4AAAAAAAtrZWVwZXJfc2F0cwAAAAAGAAAAAAAAACZUeGlkIG9mIHRoZSBydW5nLCBpbnRlcm5hbCBieXRlIG9yZGVyLgAAAAAACXJ1bmdfdHhpZAAAAAAAA+4AAAAgAAAAAAAAAAAAAAAKdGlwX2hlaWdodAAAAAAABAAAAAAAAABIVGlwIGhlaWdodCBmcm9tIHdoaWNoIHRoZSBlc2Nyb3cgY2FuIGJlIHJlZnVuZGVkIChgcmVmdW5kX2xpcXVpZGF0aW9uYCkuAAAAD2RlYWRsaW5lX2hlaWdodAAAAAAEAAAAAAAAAAI=",
        "AAAABQAAAMtFbWl0dGVkIHdoZW4gYSBwcm9vZiBvZiB0aGUgc2VsZWN0ZWQgcnVuZyBzZXR0bGVzIGEgbGlxdWlkYXRpb24uCgpUaGUgbGVuZGVycyBjYW4gdXNlIGB0b19sZW5kZXJzYCBmcm9tIGhlcmUgb24uIGBzaG9ydGZhbGxgIGlzIHRoZSBkZWJ0IGl0CmxlYXZlcyB1bmNvdmVyZWQsIGFic29yYmVkIGJ5IHRoZSByZXNlcnZlIGFuZCB0aGVuIHRoZSBsZW5kZXJzLgAAAAAAAAAAF0xpcXVpZGF0aW9uU2V0dGxlZEV2ZW50AAAAAAEAAAATbGlxdWlkYXRpb25fc2V0dGxlZAAAAAAKAAAAAAAAAAR0eGlkAAAD7gAAACAAAAABAAAAAAAAAAR2b3V0AAAABAAAAAAAAAAAAAAACXJ1bmdfdHhpZAAAAAAAA+4AAAAgAAAAAAAAAAAAAAAKYmxvY2tfaGFzaAAAAAAD7gAAACAAAAAAAAAAAAAAAAxibG9ja19oZWlnaHQAAAAEAAAAAAAAAAAAAAANY29uZmlybWF0aW9ucwAAAAAAAAQAAAAAAAAAAAAAAAp0b19sZW5kZXJzAAAAAAALAAAAAAAAAAAAAAAJb3ZlcnNob290AAAAAAAACwAAAAAAAAAAAAAACXNob3J0ZmFsbAAAAAAAAAsAAAAAAAAAfWBmYWxzZWAgd2hlbiB0aGUgZGVwb3NpdG9yIGNvdWxkIG5vdCByZWNlaXZlIGBvdmVyc2hvb3RgLCB3aGljaCB0aGVuCndhaXRzIGZvciBgY2xhaW1fb3ZlcnNob290YC4gYHRydWVgIHdoZW4gdGhlcmUgd2FzIG5vbmUuAAAAAAAADm92ZXJzaG9vdF9wYWlkAAAAAAABAAAAAAAAAAI=",
        "AAAABQAAAEhFbWl0dGVkIHdoZW4gYGNsYWltX2tlZXBlcl9yZWZ1bmRgIHBheXMgYSBrZWVwZXIgd2hhdCByZWZ1bmRzIGNvdWxkIG5vdC4AAAAAAAAAGEtlZXBlclJlZnVuZENsYWltZWRFdmVudAAAAAEAAAAVa2VlcGVyX3JlZnVuZF9jbGFpbWVkAAAAAAAAAgAAAAAAAAAGa2VlcGVyAAAAAAATAAAAAQAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAI=",
        "AAAABQAAALdFbWl0dGVkIHdoZW4gYW4gb3BlbiBsaXF1aWRhdGlvbiBpcyB1bmRvbmUgYmVjYXVzZSBpdHMgcnVuZyB3YXMgbm90CmNvLXNpZ25lZCBpbiB0aW1lIChgcmVmdW5kX2xpcXVpZGF0aW9uYCkuIFRoZSBwb3NpdGlvbiBpcyBgQWN0aXZlYCBhZ2Fpbgp3aXRoIHRoZSBkZWJ0IHRoZSBsaXF1aWRhdGlvbiBvcGVuZWQgd2l0aC4AAAAAAAAAABhMaXF1aWRhdGlvblJlZnVuZGVkRXZlbnQAAAABAAAAFGxpcXVpZGF0aW9uX3JlZnVuZGVkAAAABgAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAQAAAAAAAAAGa2VlcGVyAAAAAAATAAAAAQAAAAAAAAAEdm91dAAAAAQAAAAAAAAAHWBFc2Nyb3c6OmtlZXBlcl9wYXlzYCwgd2hvbGUuAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAA/VGhlIGBiaXRjb2luLXNwdmAgdGlwIGhlaWdodCB0aGUgZGVhZGxpbmUgd2FzIG1lYXN1cmVkIGFnYWluc3QuAAAAAAp0aXBfaGVpZ2h0AAAAAAAEAAAAAAAAAF9gZmFsc2VgIHdoZW4gdGhlIGtlZXBlciBjb3VsZCBub3QgcmVjZWl2ZSBgYW1vdW50YCwgd2hpY2ggdGhlbiB3YWl0cwpmb3IgYGNsYWltX2tlZXBlcl9yZWZ1bmRgLgAAAAALcmVmdW5kX3BhaWQAAAAAAQAAAAAAAAAC",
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
        claim_overshoot: this.txFromJSON<Result<i128>>,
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
        claim_keeper_refund: this.txFromJSON<Result<i128>>,
        get_health_ratio_bp: this.txFromJSON<Result<i128>>,
        get_supply_position: this.txFromJSON<SupplyPosition>,
        publish_release_psbt: this.txFromJSON<Result<void>>,
        refresh_position_ttl: this.txFromJSON<boolean>,
        refresh_protocol_ttl: this.txFromJSON<null>,
        get_keeper_refund_due: this.txFromJSON<i128>,
        set_max_total_borrowed: this.txFromJSON<Result<void>>,
        publish_rung_cosignature: this.txFromJSON<Result<void>>,
        refresh_release_psbt_ttl: this.txFromJSON<boolean>,
        get_borrow_timelock_margin: this.txFromJSON<Result<u32>>,
        refresh_supply_balance_ttl: this.txFromJSON<boolean>,
        set_borrow_timelock_margin: this.txFromJSON<Result<void>>
  }
}