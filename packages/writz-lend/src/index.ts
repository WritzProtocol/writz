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
   * admin, the keeper, the relayer, the guardian or the position's
   * depositor.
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
   * A position already exists for this Bitcoin txid.
   */
  7: {message:"PositionAlreadyExists"},
  /**
   * No position found for the given Bitcoin txid.
   */
  8: {message:"PositionNotFound"},
  /**
   * The position is not in Active status (already closed or liquidated).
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
   * The position is healthy and cannot be liquidated yet.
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
   * The borrow would leave fewer than `borrow_timelock_margin_blocks`
   * (4,320 by default) between the `bitcoin-spv` tip and the position's
   * timelock height.
   */
  30: {message:"TimelockTooSoon"},
  /**
   * `bitcoin-spv` has no tip yet, or its tip header is older than
   * `max_tip_age_secs`, so the current Bitcoin height is not known well
   * enough to measure a timelock against.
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
   * `publish_release_psbt` was called for a position that is not
   * `Closed`: it still owes debt, was never closed, or was liquidated.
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
  82: {message:"BitcoinTipNotUpdated"}
}


/**
 * A single BTC-collateralized lending position.
 * 
 * Stored in per-entry persistent storage keyed by Bitcoin txid.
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
 * Ledger timestamp of the most recent successful liquidation by the
 * designated `config.keeper`. Used to detect a stale/absent
 * keeper and open liquidation to any caller with a valid
 * undercollateralization check after `config.keeper_stale_after_secs`.
 * Explicit `keeper_heartbeat` calls also update this.
 */
last_keeper_heartbeat: u64;
  /**
 * Protocol reserve in USDC (stroops): the share of accrued interest kept
 * back from lenders (`PROTOCOL_FEE_BP`). Pays the keeper's liquidation
 * bonus, so the bonus never comes from BTC and never from lender principal
 * beyond this reserve (GHSA-5rxp-7f9g-r66x, #193).
 */
reserve_usdc: i128;
  /**
 * Cumulative supply index, scaled by `rates::INDEX_ONE`. Grows by the
 * lenders' 85% share of the interest each accrual adds to
 * `total_borrowed`. The counterpart of `borrow_index`.
 */
supply_index: i128;
  /**
 * Total outstanding USDC debt across all active positions (in stroops).
 * Updated on every borrow, repay, accrual, and liquidation.
 */
total_borrowed: i128;
  /**
 * Sum of every lender's scaled balance. A lender's USDC value is
 * `scaled * supply_index / INDEX_ONE`, so interest reaches lenders by
 * growing `supply_index`, never by touching a per-lender entry. Use
 * `total_supply_assets` for the pool's supplied USDC.
 */
total_scaled_supply: i128;
}

/**
 * Position lifecycle states.
 */
export type PositionStatus = {tag: "Active", values: void} | {tag: "Closed", values: void} | {tag: "Liquidated", values: void};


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
  repay: ({repayer, txid, usdc_amount}: {repayer: string, txid: Buffer, usdc_amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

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
   * the position's timelock height H to be at least
   * `borrow_timelock_margin_blocks` (4,320 by default) above the
   * `bitcoin-spv` tip, and the tip to be at most `max_tip_age_secs` old
   * by its header time and by the ledger time it last changed. Otherwise
   * it fails with `TimelockTooSoon`, `StaleBitcoinTip` (no tip, or an old
   * header) or `BitcoinTipNotUpdated` (no new tip for too long). This
   * keeps the borrower's unilateral exit at least the margin away from
   * any loan.
   * 
   * A zero or negative `usdc_amount` is refused with `InvalidBorrowAmount`.
   */
  borrow: ({borrower, txid, usdc_amount}: {borrower: string, txid: Buffer, usdc_amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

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
  deposit: ({depositor, block_hash, merkle_proof, tx_index, raw_tx, p2wsh_script_pubkey, timelock_height, user_pubkey, key_sig}: {depositor: string, block_hash: Buffer, merkle_proof: Array<Buffer>, tx_index: u32, raw_tx: Buffer, p2wsh_script_pubkey: Buffer, timelock_height: u32, user_pubkey: Buffer, key_sig: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Buffer>>>

  /**
   * Construct and simulate a liquidate transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Liquidate an undercollateralized position.
   * 
   * Phase 1: only the authorized `keeper` may call this - *unless* the
   * keeper has gone stale (no successful liquidation or explicit
   * `keeper_heartbeat` in `config.keeper_stale_after_secs`, default 24h),
   * in which case any caller with a genuinely undercollateralized
   * position may liquidate it. This is a liveness/censorship
   * fallback, not a privacy mechanism - `writz-lend` positions are
   * already plaintext. Safety is unaffected by who calls: the
   * undercollateralization check below is independent of caller identity.
   * 
   * The caller must have pre-approved a USDC transfer of at least
   * `pos.usdc_debt` (after accrual) to this contract.
   * 
   * On success:
   * - The caller's USDC covers the outstanding debt.
   * - The position is marked `Liquidated`.
   * - A `liquidate` event is emitted with the position txid and the
   * caller's address. It does not release any Bitcoin: the collateral
   * stays under the user's script (GHSA-5rxp-7f9g-r66x).
   * - If the caller is the designated keeper, `last_keeper_heartbeat` is
   * refres
   */
  liquidate: ({keeper, txid}: {keeper: string, txid: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a set_keeper transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  set_keeper: ({caller, new_keeper}: {caller: string, new_keeper: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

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
   * Construct and simulate a set_relayer transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Updates the relayer address authorized to call `publish_release_psbt`.
   * Admin only.
   */
  set_relayer: ({caller, new_relayer}: {caller: string, new_relayer: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a supply_usdc transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Lender supplies USDC to the pool, making it available for borrowing.
   * The deposit is stored as scaled units, so the lender's balance grows
   * with `supply_index` as borrowers pay interest.
   */
  supply_usdc: ({supplier, amount}: {supplier: string, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_guardian transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The configured guardian, or `None` when the role is disabled.
   */
  get_guardian: (options?: MethodOptions) => Promise<AssembledTransaction<Option<string>>>

  /**
   * Construct and simulate a get_position transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns the position for the given Bitcoin txid, or `None`.
   * 
   * An `Active` position comes back with interest accrued to the current
   * ledger, as the next write would compute it: `usdc_debt` includes it,
   * and `debt_index` and `last_update_ledger` are the projected borrow
   * index and the current ledger. Nothing is written. `Closed` and
   * `Liquidated` positions are returned as stored.
   */
  get_position: ({txid}: {txid: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Position>>>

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
  get_release_psbt: ({txid}: {txid: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Buffer>>>

  /**
   * Construct and simulate a get_supply_index transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The supply index projected to the current ledger, scaled by 1e18.
   */
  get_supply_index: (options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a keeper_heartbeat transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Explicit liveness signal from the designated keeper.
   * 
   * Lets the keeper reset the stale-window clock even when there is
   * nothing to liquidate right now (`liquidate` itself also refreshes
   * this on every successful call - this entrypoint covers idle periods).
   */
  keeper_heartbeat: ({keeper}: {keeper: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a set_spv_contract transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Updates the bitcoin-spv contract address used for deposit verification.
   * Admin only. Changing this mid-flight affects only deposits submitted
   * after the change - an in-flight deposit's SPV proof was already
   * verified against the previous contract by the time this would run.
   */
  set_spv_contract: ({caller, new_spv_contract}: {caller: string, new_spv_contract: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_borrow_rate_bp transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Annual borrow rate in basis points (e.g. 800 = 8%), on the pool totals
   * projected to the current ledger.
   */
  get_borrow_rate_bp: (options?: MethodOptions) => Promise<AssembledTransaction<i128>>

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
   * Construct and simulate a get_health_ratio_bp transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns the health ratio (in basis points) for a position, on its
   * debt with interest accrued to the current ledger (see `get_position`).
   * 
   * 15_000 = 150% (healthy), 12_000 = 120% (liquidation threshold),
   * `i128::MAX` = position has no debt.
   */
  get_health_ratio_bp: ({txid}: {txid: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<i128>>>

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
   * repaying its debt or by the zero-debt close: an `Active` or
   * `Liquidated` position is refused with `PositionNotClosed`. A position
   * holds one release. Publishing the same bytes again succeeds without a
   * write, so a relayer retry is harmless, and different bytes are refused
   * with `ReleaseAlreadyPublished`, so a stored release is never replaced.
   */
  publish_release_psbt: ({relayer, txid, psbt}: {relayer: string, txid: Buffer, psbt: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a refresh_position_ttl transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Extend the TTL of a position entry to the full `entry_ttl_ledgers`
   * window (180 days on mainnet).
   * 
   * A position past its window is archived, not deleted: the duplicate
   * guard still holds and the entry is restored, unchanged, before any
   * call can read it. Restoring costs the caller rent, so the keeper or
   * borrower should call this before an open loan's window runs out.
   * Returns false if no position exists for the given txid.
   */
  refresh_position_ttl: ({txid}: {txid: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<boolean>>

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
   * Construct and simulate a set_keeper_stale_window transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Updates how many seconds of keeper inactivity before liquidation
   * opens to any caller.  Admin only.
   */
  set_keeper_stale_window: ({caller, secs}: {caller: string, secs: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a refresh_release_psbt_ttl transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Extend the TTL of a published release PSBT to another window.
   * 
   * A repaid position's release PSBT is otherwise only bumped as a side
   * effect of fetching or re-publishing it. A user who has repaid but
   * hasn't yet broadcast their release transaction should call this (or
   * have their wallet call it periodically) rather than rely on activity
   * that may not happen for a while. Returns false if no PSBT is on
   * record for this txid.
   */
  refresh_release_psbt_ttl: ({txid}: {txid: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<boolean>>

  /**
   * Construct and simulate a get_borrow_timelock_margin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Blocks a borrow must leave between the `bitcoin-spv` tip and the
   * position's timelock height.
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
   * Sets how many Bitcoin blocks a borrow must leave between the
   * `bitcoin-spv` tip and the position's timelock height. Admin only.
   * `DEFAULT_BORROW_TIMELOCK_MARGIN_BLOCKS` (4,320) up to the deposit
   * window's own maximum (105,000): the margin can be raised, never
   * lowered below the default.
   */
  set_borrow_timelock_margin: ({caller, blocks}: {caller: string, blocks: u32}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

}
export class Client extends ContractClient {
  static async deploy<T = Client>(
        /** Constructor/Initialization Args for the contract's `__constructor` method */
        {admin, spv_contract, usdc_token, oracle, keeper, relayer, protocol_pubkey, min_confirmations, min_deposit_satoshis, entry_ttl_ledgers}: {admin: string, spv_contract: string, usdc_token: string, oracle: string, keeper: string, relayer: string, protocol_pubkey: Buffer, min_confirmations: u32, min_deposit_satoshis: u64, entry_ttl_ledgers: u32},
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
    return ContractClient.deploy({admin, spv_contract, usdc_token, oracle, keeper, relayer, protocol_pubkey, min_confirmations, min_deposit_satoshis, entry_ttl_ledgers}, options)
  }
  constructor(public readonly options: ContractClientOptions) {
    super(
      new ContractSpec([ "AAAAAAAAAupSZXBheSBzb21lIG9yIGFsbCBvZiB0aGUgVVNEQyBkZWJ0IG9uIGEgcG9zaXRpb24uCgpJZiB0aGUgcmVwYXltZW50IGNvdmVycyB0aGUgZnVsbCBvdXRzdGFuZGluZyBkZWJ0IChhZnRlciBhY2NydWluZwppbnRlcmVzdCksIHRoZSBwb3NpdGlvbiBpcyBtYXJrZWQgYXMgYENsb3NlZGAgYW5kIGEgYHJlcGF5X2Z1bGxgCmV2ZW50IGlzIGVtaXR0ZWQuICBUaGUgV3JpdHogYmFja2VuZCBsaXN0ZW5zIGZvciB0aGlzIGV2ZW50IGFuZApjby1zaWducyB0aGUgQml0Y29pbiByZWxlYXNlIHRyYW5zYWN0aW9uIChzcGVuZGluZyBwYXRoIEEpLgoKQW1vdW50IGFuZCBjYWxsZXIgcnVsZXMsIGNoZWNrZWQgYWdhaW5zdCB0aGUgZGVidCBhZnRlciBhY2NydWFsOgotIGEgbmVnYXRpdmUgYHVzZGNfYW1vdW50YCBpcyByZWZ1c2VkIHdpdGggYEludmFsaWRSZXBheUFtb3VudGA7Ci0gYSBwb3NpdGl2ZSBgdXNkY19hbW91bnRgIHVwIHRvIHRoZSBkZWJ0IG1heSBjb21lIGZyb20gYW55IGFjY291bnQsCnNvIGFueW9uZSBjYW4gcmVwYXkgYSBwb3NpdGlvbidzIGRlYnQ7Ci0gYSB6ZXJvIGB1c2RjX2Ftb3VudGAgaXMgcmVmdXNlZCB3aXRoIGBJbnZhbGlkUmVwYXlBbW91bnRgIHdoaWxlCmRlYnQgaXMgb3V0c3RhbmRpbmcsIGFuZCB3aGVuIG5vdGhpbmcgaXMgb3dlZCBpdCBjbG9zZXMgdGhlCnBvc2l0aW9uIG9ubHkgaWYgYHJlcGF5ZXJgIGlzIHRoZSBkZXBvc2l0b3IgKGBOb3RQb3NpdGlvbk93bmVyYApvdGhlcndpc2UpLgAAAAAABXJlcGF5AAAAAAAAAwAAAAAAAAAHcmVwYXllcgAAAAATAAAAAAAAAAR0eGlkAAAD7gAAACAAAAAAAAAAC3VzZGNfYW1vdW50AAAAAAsAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAA1xCb3Jyb3cgVVNEQyBhZ2FpbnN0IGFuIGV4aXN0aW5nIEJUQyBkZXBvc2l0LgoKVGhlIHJlc3VsdGluZyBkZWJ0IG11c3Qga2VlcCB0aGUgcG9zaXRpb24ncyBjb2xsYXRlcmFsIHJhdGlvIGF0IG9yIGFib3ZlCmBtaW5fY29sbGF0ZXJhbF9yYXRpb19icGAgKDE1MCUpLiAgSW50ZXJlc3Qgc3RhcnRzIGFjY3J1aW5nIGltbWVkaWF0ZWx5LgoKT25seSB0aGUgZGVwb3NpdG9yIHdobyBjcmVhdGVkIHRoZSBwb3NpdGlvbiBjYW4gYm9ycm93IGFnYWluc3QgaXQuCgpFdmVyeSBib3Jyb3csIGluY2x1ZGluZyBhIHRvcC11cCBvZiBhbiBleGlzdGluZyBsb2FuLCBhbHNvIHJlcXVpcmVzCnRoZSBwb3NpdGlvbidzIHRpbWVsb2NrIGhlaWdodCBIIHRvIGJlIGF0IGxlYXN0CmBib3Jyb3dfdGltZWxvY2tfbWFyZ2luX2Jsb2Nrc2AgKDQsMzIwIGJ5IGRlZmF1bHQpIGFib3ZlIHRoZQpgYml0Y29pbi1zcHZgIHRpcCwgYW5kIHRoZSB0aXAgdG8gYmUgYXQgbW9zdCBgbWF4X3RpcF9hZ2Vfc2Vjc2Agb2xkCmJ5IGl0cyBoZWFkZXIgdGltZSBhbmQgYnkgdGhlIGxlZGdlciB0aW1lIGl0IGxhc3QgY2hhbmdlZC4gT3RoZXJ3aXNlCml0IGZhaWxzIHdpdGggYFRpbWVsb2NrVG9vU29vbmAsIGBTdGFsZUJpdGNvaW5UaXBgIChubyB0aXAsIG9yIGFuIG9sZApoZWFkZXIpIG9yIGBCaXRjb2luVGlwTm90VXBkYXRlZGAgKG5vIG5ldyB0aXAgZm9yIHRvbyBsb25nKS4gVGhpcwprZWVwcyB0aGUgYm9ycm93ZXIncyB1bmlsYXRlcmFsIGV4aXQgYXQgbGVhc3QgdGhlIG1hcmdpbiBhd2F5IGZyb20KYW55IGxvYW4uCgpBIHplcm8gb3IgbmVnYXRpdmUgYHVzZGNfYW1vdW50YCBpcyByZWZ1c2VkIHdpdGggYEludmFsaWRCb3Jyb3dBbW91bnRgLgAAAAZib3Jyb3cAAAAAAAMAAAAAAAAACGJvcnJvd2VyAAAAEwAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAAAAAAt1c2RjX2Ftb3VudAAAAAALAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAABABSZWdpc3RlciBhIEJUQyBkZXBvc2l0IGJ5IHN1Ym1pdHRpbmcgYW4gU1BWIHByb29mLgoKVGhlIGNvbnRyYWN0OgoxLiBSZWJ1aWxkcyB0aGUgV3JpdHogcmVkZWVtIHNjcmlwdCBmcm9tIHRoZSBjb25maWd1cmVkIHByb3RvY29sIGtleSwKYHVzZXJfcHVia2V5YCBhbmQgYHRpbWVsb2NrX2hlaWdodGAsIGFuZCByZXF1aXJlcwpgcDJ3c2hfc2NyaXB0X3B1YmtleWAgdG8gYmUgZXhhY3RseSBpdHMgUDJXU0ggLSBzbyB0aGUgY29sbGF0ZXJhbCBpcwpwcm92YWJseSBsb2NrZWQgdW5kZXIgdGhlIHByb3RvY29sJ3MgY28tc2lnbmluZyBrZXkuCjIuIENhbGxzIHRoZSBgYml0Y29pbi1zcHZgIGNvbnRyYWN0IHRvIHZlcmlmeSB0aGUgdHJhbnNhY3Rpb24gaW5jbHVzaW9uLAphbmQgcmVxdWlyZXMgdGhlIHRpbWVsb2NrIHRvIGxpZSAxLDAwOC4uPTEwNSwwMDAgYmxvY2tzIGFib3ZlIHRoZQpibG9jayB0aGF0IGNvbmZpcm1lZCB0aGUgZGVwb3NpdC4KMy4gUGFyc2VzIHRoZSByYXcgdHJhbnNhY3Rpb24gb24tY2hhaW4gdG8gZmluZCB0aGUgUDJXU0ggb3V0cHV0IG1hdGNoaW5nCmBwMndzaF9zY3JpcHRfcHVia2V5YCBhbmQgcmVhZCB0aGUgZGVwb3NpdGVkIHNhdG9zaGkgYW1vdW50LCB0aGVuCnJlY29yZHMgdGhhdCBvdXRwdXQgaW4gdGhlIGBiaXRjb2luLXNwdmAgcmVwbGF5IHJlZ2lzdHJ5LCBzbyBpdCBjYW4KbmV2ZXIgYmFjayBhIHBvc2l0aW9uIGluIHRoaXMgb3IgYW55IG90aGVyIFdyaXR6IHBvb2wgYWdhaW4uCjQuIENyZWF0ZXMgYSBgUG9zaXRpb25gIGVudHJ5IGluIHBlcnNpc3RlbnQgc3RvcmFnZS4KCkFmdGVyIHRoaXMgY2FsbCBzdWNjZWVkcyB0aGUgdXNlciBjYW4gYm9ycm93IFVTREMgYWdhaW5zdCB0aGUgcG9zaXRpb24uCgojIFBhcmFtZXRlcnMKLSBgZGVwb3NpdG9yYCAgICAgICAgICAtIFN0ZWxsYXIgYWRkcmVzcyBvZiB0aGUgZGVwb3NpdG9yIChtdXN0IGF1dGhvcml6ZSkuCi0gYGJsb2NrX2hhc2hgICAgICAgICAgLSBIYXNoIG9mIHRoZSBCaXRjb2luIGJsb2NrIGhvbGRpbmcgAAAAB2RlcG9zaXQAAAAACQAAAAAAAAAJZGVwb3NpdG9yAAAAAAAAEwAAAAAAAAAKYmxvY2tfaGFzaAAAAAAD7gAAACAAAAAAAAAADG1lcmtsZV9wcm9vZgAAA+oAAAPuAAAAIAAAAAAAAAAIdHhfaW5kZXgAAAAEAAAAAAAAAAZyYXdfdHgAAAAAAA4AAAAAAAAAE3Ayd3NoX3NjcmlwdF9wdWJrZXkAAAAADgAAAAAAAAAPdGltZWxvY2tfaGVpZ2h0AAAAAAQAAAAAAAAAC3VzZXJfcHVia2V5AAAAA+4AAAAhAAAAAAAAAAdrZXlfc2lnAAAAA+4AAABBAAAAAQAAA+kAAAPuAAAAIAAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAABABMaXF1aWRhdGUgYW4gdW5kZXJjb2xsYXRlcmFsaXplZCBwb3NpdGlvbi4KClBoYXNlIDE6IG9ubHkgdGhlIGF1dGhvcml6ZWQgYGtlZXBlcmAgbWF5IGNhbGwgdGhpcyAtICp1bmxlc3MqIHRoZQprZWVwZXIgaGFzIGdvbmUgc3RhbGUgKG5vIHN1Y2Nlc3NmdWwgbGlxdWlkYXRpb24gb3IgZXhwbGljaXQKYGtlZXBlcl9oZWFydGJlYXRgIGluIGBjb25maWcua2VlcGVyX3N0YWxlX2FmdGVyX3NlY3NgLCBkZWZhdWx0IDI0aCksCmluIHdoaWNoIGNhc2UgYW55IGNhbGxlciB3aXRoIGEgZ2VudWluZWx5IHVuZGVyY29sbGF0ZXJhbGl6ZWQKcG9zaXRpb24gbWF5IGxpcXVpZGF0ZSBpdC4gVGhpcyBpcyBhIGxpdmVuZXNzL2NlbnNvcnNoaXAKZmFsbGJhY2ssIG5vdCBhIHByaXZhY3kgbWVjaGFuaXNtIC0gYHdyaXR6LWxlbmRgIHBvc2l0aW9ucyBhcmUKYWxyZWFkeSBwbGFpbnRleHQuIFNhZmV0eSBpcyB1bmFmZmVjdGVkIGJ5IHdobyBjYWxsczogdGhlCnVuZGVyY29sbGF0ZXJhbGl6YXRpb24gY2hlY2sgYmVsb3cgaXMgaW5kZXBlbmRlbnQgb2YgY2FsbGVyIGlkZW50aXR5LgoKVGhlIGNhbGxlciBtdXN0IGhhdmUgcHJlLWFwcHJvdmVkIGEgVVNEQyB0cmFuc2ZlciBvZiBhdCBsZWFzdApgcG9zLnVzZGNfZGVidGAgKGFmdGVyIGFjY3J1YWwpIHRvIHRoaXMgY29udHJhY3QuCgpPbiBzdWNjZXNzOgotIFRoZSBjYWxsZXIncyBVU0RDIGNvdmVycyB0aGUgb3V0c3RhbmRpbmcgZGVidC4KLSBUaGUgcG9zaXRpb24gaXMgbWFya2VkIGBMaXF1aWRhdGVkYC4KLSBBIGBsaXF1aWRhdGVgIGV2ZW50IGlzIGVtaXR0ZWQgd2l0aCB0aGUgcG9zaXRpb24gdHhpZCBhbmQgdGhlCmNhbGxlcidzIGFkZHJlc3MuIEl0IGRvZXMgbm90IHJlbGVhc2UgYW55IEJpdGNvaW46IHRoZSBjb2xsYXRlcmFsCnN0YXlzIHVuZGVyIHRoZSB1c2VyJ3Mgc2NyaXB0IChHSFNBLTVyeHAtN2Y5Zy1yNjZ4KS4KLSBJZiB0aGUgY2FsbGVyIGlzIHRoZSBkZXNpZ25hdGVkIGtlZXBlciwgYGxhc3Rfa2VlcGVyX2hlYXJ0YmVhdGAgaXMKcmVmcmVzAAAACWxpcXVpZGF0ZQAAAAAAAAIAAAAAAAAABmtlZXBlcgAAAAAAEwAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAAAAAAAKc2V0X2tlZXBlcgAAAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAApuZXdfa2VlcGVyAAAAAAATAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAArJVcGRhdGVzIHRoZSBvcmFjbGUgY29udHJhY3QgYWRkcmVzcyB1c2VkIGZvciBCVEMvVVNEIHByaWNpbmcuIEFkbWluIG9ubHkuCgpBcyBvZiAyMDI2LTA5LTE3LCBgb3JhY2xlOjpnZXRfYnRjX3ByaWNlX3N0cm9vcHNgIGNhbGxzIHRoaXMgYWRkcmVzcwpsaXZlIHZpYSBSZWZsZWN0b3IncyBTRVAtNDAgaW50ZXJmYWNlIChgbGFzdHByaWNlYC9gZGVjaW1hbHNgKSAtIGl0IGlzCm5vIGxvbmdlciBhIHN0dWIsIGFuZCBjaGFuZ2luZyB0aGlzIGFkZHJlc3MgY2hhbmdlcyByZWFsIHByaWNpbmcKaW1tZWRpYXRlbHksIGluY2x1ZGluZyBmb3IgYW55IGBib3Jyb3dgL2BsaXF1aWRhdGVgLwpgZ2V0X2hlYWx0aF9yYXRpb19icGAgY2FsbCBhbHJlYWR5IGluIGZsaWdodCBpbiB0aGUgc2FtZSBsZWRnZXIuClBvaW50IHRoaXMgYXQgYSBjb250cmFjdCB0aGF0IGRvZXMgbm90IGdlbnVpbmVseSBzcGVhayBSZWZsZWN0b3IncwpgbGFzdHByaWNlYC9gZGVjaW1hbHNgIHNoYXBlIGFuZCBwcmljZS1kZXBlbmRlbnQgY2FsbHMgdHJhcCB3aXRoIGEKaG9zdCBlcnJvciAob3IgcmV0dXJuIGBPcmFjbGVQcmljZVVuYXZhaWxhYmxlYCBpZiB0aGUgY29udHJhY3QKZXhpc3RzIGJ1dCByZXBvcnRzIG5vIHByaWNlKSAtIGJvdGggZmFpbCBjbG9zZWQsIG5laXRoZXIgc2lsZW50bHkKbWlzcHJpY2luZyAtIHNlZSBgb3JhY2xlLnJzYC4AAAAAAApzZXRfb3JhY2xlAAAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAACm5ld19vcmFjbGUAAAAAABMAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAWJQYXVzZXMgb3IgdW5wYXVzZXMgbmV3IGRlcG9zaXRzL2JvcnJvd3MvVVNEQyBzdXBwbHkuIEFkbWluIG9ubHkuCgpBIHBhdXNlIG5ldmVyIGFmZmVjdHMgZXhpc3RpbmcgcG9zaXRpb25zOiBgcmVwYXlgLCBgd2l0aGRyYXdfc3VwcGx5YCwKYGxpcXVpZGF0ZWAsIGFuZCBgcHVibGlzaF9yZWxlYXNlX3BzYnRgIGFsbCBpZ25vcmUgYENvbmZpZzo6cGF1c2VkYCBieQpkZXNpZ24sIHNvIHVzZXJzIGNhbiBhbHdheXMgZXhpdC4gVGhpcyBpcyBhbiBlbWVyZ2VuY3kgYnJha2Ugb24gbmV3CmV4cG9zdXJlLCBub3QgYSBmcmVlemUgLSBzZWUgYGRvY3MvYXJjaGl0ZWN0dXJlL2NvbnRyYWN0LW1pZ3JhdGlvbi1ydW5ib29rLm1kYC4AAAAAAApzZXRfcGF1c2VkAAAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAABnBhdXNlZAAAAAAAAQAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAFJVcGRhdGVzIHRoZSByZWxheWVyIGFkZHJlc3MgYXV0aG9yaXplZCB0byBjYWxsIGBwdWJsaXNoX3JlbGVhc2VfcHNidGAuCkFkbWluIG9ubHkuAAAAAAALc2V0X3JlbGF5ZXIAAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAAtuZXdfcmVsYXllcgAAAAATAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAALhMZW5kZXIgc3VwcGxpZXMgVVNEQyB0byB0aGUgcG9vbCwgbWFraW5nIGl0IGF2YWlsYWJsZSBmb3IgYm9ycm93aW5nLgpUaGUgZGVwb3NpdCBpcyBzdG9yZWQgYXMgc2NhbGVkIHVuaXRzLCBzbyB0aGUgbGVuZGVyJ3MgYmFsYW5jZSBncm93cwp3aXRoIGBzdXBwbHlfaW5kZXhgIGFzIGJvcnJvd2VycyBwYXkgaW50ZXJlc3QuAAAAC3N1cHBseV91c2RjAAAAAAIAAAAAAAAACHN1cHBsaWVyAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAD1UaGUgY29uZmlndXJlZCBndWFyZGlhbiwgb3IgYE5vbmVgIHdoZW4gdGhlIHJvbGUgaXMgZGlzYWJsZWQuAAAAAAAADGdldF9ndWFyZGlhbgAAAAAAAAABAAAD6AAAABM=",
        "AAAAAAAAAXdSZXR1cm5zIHRoZSBwb3NpdGlvbiBmb3IgdGhlIGdpdmVuIEJpdGNvaW4gdHhpZCwgb3IgYE5vbmVgLgoKQW4gYEFjdGl2ZWAgcG9zaXRpb24gY29tZXMgYmFjayB3aXRoIGludGVyZXN0IGFjY3J1ZWQgdG8gdGhlIGN1cnJlbnQKbGVkZ2VyLCBhcyB0aGUgbmV4dCB3cml0ZSB3b3VsZCBjb21wdXRlIGl0OiBgdXNkY19kZWJ0YCBpbmNsdWRlcyBpdCwKYW5kIGBkZWJ0X2luZGV4YCBhbmQgYGxhc3RfdXBkYXRlX2xlZGdlcmAgYXJlIHRoZSBwcm9qZWN0ZWQgYm9ycm93CmluZGV4IGFuZCB0aGUgY3VycmVudCBsZWRnZXIuIE5vdGhpbmcgaXMgd3JpdHRlbi4gYENsb3NlZGAgYW5kCmBMaXF1aWRhdGVkYCBwb3NpdGlvbnMgYXJlIHJldHVybmVkIGFzIHN0b3JlZC4AAAAADGdldF9wb3NpdGlvbgAAAAEAAAAAAAAABHR4aWQAAAPuAAAAIAAAAAEAAAPoAAAH0AAAAAhQb3NpdGlvbg==",
        "AAAAAAAAASFTZXRzIHRoZSBndWFyZGlhbiwgdGhlIG9uZSBhY2NvdW50IGJlc2lkZXMgdGhlIGFkbWluIHRoYXQgY2FuIHBhdXNlCnRoZSBwb29sLCBvciBkaXNhYmxlcyB0aGUgcm9sZSB3aXRoIGBOb25lYC4gQWRtaW4gb25seS4KClRoZSBndWFyZGlhbiBpcyBzZXQgYWZ0ZXIgZGVwbG95bWVudDogdGhlcmUgaXMgbm9uZSB1bnRpbCB0aGUgYWRtaW4KY2FsbHMgdGhpcy4gSXQgY2FuIG9ubHkgY2FsbCBgZ3VhcmRpYW5fcGF1c2VgOyBpdCBjYW5ub3QgdW5wYXVzZSwgYW5kCml0IGhhcyBubyBvdGhlciBwcml2aWxlZ2UuAAAAAAAADHNldF9ndWFyZGlhbgAAAAIAAAAAAAAABmNhbGxlcgAAAAAAEwAAAAAAAAAIZ3VhcmRpYW4AAAPoAAAAEwAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAABABSdW5zIGV4YWN0bHkgb25jZSwgYXRvbWljYWxseSwgYXMgcGFydCBvZiBkZXBsb3ltZW50IChgX19jb25zdHJ1Y3RvcmApOgpubyBzZXBhcmF0ZSBpbml0aWFsaXplIHRyYW5zYWN0aW9uIGV4aXN0cyBmb3IgYW55b25lIHRvIGZyb250LXJ1bgooR0hTQS00MjJtLWY3M3gtZmg1OCkuCgojIFBhcmFtZXRlcnMKLSBgYWRtaW5gICAgICAgICAgIC0gQWRkcmVzcyB0aGF0IGNhbiB1cGRhdGUgdGhlIGtlZXBlci4KLSBgc3B2X2NvbnRyYWN0YCAgIC0gRGVwbG95ZWQgYGJpdGNvaW4tc3B2YCBTb3JvYmFuIGNvbnRyYWN0IGFkZHJlc3MuCi0gYHVzZGNfdG9rZW5gICAgICAtIFVTREMgU3RlbGxhciBBc3NldCBDb250cmFjdCBhZGRyZXNzLgotIGBvcmFjbGVgICAgICAgICAgLSBSZWZsZWN0b3IncyBleHRlcm5hbC1wcmljZXMgU0VQLTQwIG9yYWNsZSBhZGRyZXNzCihzZWUgZG9jcy9yZXNlYXJjaC9vcmFjbGUtZGVzaWduLm1kKS4gUHl0aApjcm9zcy1jaGVjayBub3QgeWV0IHdpcmVkIC0gc2luZ2xlLXNvdXJjZSB1bnRpbAppdCBpcy4KLSBga2VlcGVyYCAgICAgICAgIC0gVHJ1c3RlZCBsaXF1aWRhdGlvbiBrZWVwZXIgKFBoYXNlIDEpLgotIGByZWxheWVyYCAgICAgICAgLSBBdXRvLWNvc2lnbiByZWxheWVyIHdhdGNoZXIgYWRkcmVzcy4KLSBgcHJvdG9jb2xfcHVia2V5YC0gVGhlIHByb3RvY29sJ3MgMzMtYnl0ZSBjb21wcmVzc2VkIEJpdGNvaW4KY28tc2lnbmluZyBrZXk7IGV2ZXJ5IGRlcG9zaXQgbXVzdCBiZSBsb2NrZWQKdW5kZXIgYSBzY3JpcHQgdGhhdCBjb250YWlucyBpdC4KLSBgbWluX2NvbmZpcm1hdGlvbnNgIC0gQml0Y29pbiBjb25maXJtYXRpb25zIGEgZGVwb3NpdCBuZWVkcyBiZWZvcmUKYGJpdGNvaW4tc3B2YCBhY2NlcHRzIGl0ICg2IG9uIG1haW5uZXQpLgoxLi49YE1BWF9NSU5fQ09ORklSTUFUSU9OU2AuCi0gYG1pbl9kZXBvc2l0X3NhdG9zaGlzYCAtIFNtYWxsZXN0IGRlcG9zaXQgb3V0cHV0IGFjY2VwdGVkICgxMDAsMDAwCm9uIG1haW5uZXQpLiBBdCBsZWFzdCBgTUlOX0RFAAAADV9fY29uc3RydWN0b3IAAAAAAAAKAAAAAAAAAAVhZG1pbgAAAAAAABMAAAAAAAAADHNwdl9jb250cmFjdAAAABMAAAAAAAAACnVzZGNfdG9rZW4AAAAAABMAAAAAAAAABm9yYWNsZQAAAAAAEwAAAAAAAAAGa2VlcGVyAAAAAAATAAAAAAAAAAdyZWxheWVyAAAAABMAAAAAAAAAD3Byb3RvY29sX3B1YmtleQAAAAPuAAAAIQAAAAAAAAARbWluX2NvbmZpcm1hdGlvbnMAAAAAAAAEAAAAAAAAABRtaW5fZGVwb3NpdF9zYXRvc2hpcwAAAAYAAAAAAAAAEWVudHJ5X3R0bF9sZWRnZXJzAAAAAAAABAAAAAA=",
        "AAAAAAAAAfxTZXRzIGhvdyBsb25nIHBlci11c2VyIGVudHJpZXMgKHBvc2l0aW9ucywgc3VwcGx5IGJhbGFuY2VzLCByZWxlYXNlClBTQlRzKSBhcmUga2VwdCBsaXZlLCBpbiBsZWRnZXJzLiBBZG1pbiBvbmx5LiBTYW1lIGJvdW5kcyBhcyB0aGUKY29uc3RydWN0b3IncyBgZW50cnlfdHRsX2xlZGdlcnNgLgoKUmVudCBpcyBwcmljZWQgYXQgdGhlIGxlZGdlciB0aGF0IGNyZWF0ZXMgb3IgZXh0ZW5kcyBhbiBlbnRyeSwgYW5kIG9uCmEgbmV0d29yayB3aG9zZSBsaXZlIHN0YXRlIGlzIGFib3ZlIGl0cyB0YXJnZXQgc2l6ZSB0aGF0IHByaWNlIG1vdmVzCmJ5IHRoZSBob3VyOyB0aGlzIGxldHMgdGhlIHdpbmRvdyBmb2xsb3cgaXQgd2l0aG91dCBhIHJlZGVwbG95LiBJdAphcHBsaWVzIHRvIGVudHJpZXMgd3JpdHRlbiBvciB0b3VjaGVkIGFmdGVyIHRoZSBjaGFuZ2Ugb25seTogYW4KZXhpc3RpbmcgZW50cnkga2VlcHMgaXRzIFRUTCB1bnRpbCBhIGNhbGwgdG9wcyBpdCB1cCBvciByZWZyZXNoZXMgaXQuAAAADXNldF9lbnRyeV90dGwAAAAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAAEWVudHJ5X3R0bF9sZWRnZXJzAAAAAAAABAAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAApBQYXVzZXMgbmV3IGRlcG9zaXRzLCBib3Jyb3dzIGFuZCBVU0RDIHN1cHBseS4gR3VhcmRpYW4gb25seS4KClNldHMgdGhlIHNhbWUgYENvbmZpZzo6cGF1c2VkYCBmbGFnIGFzIGBzZXRfcGF1c2VkYCwgc28gdGhlIHBhdXNlIGhhcwpleGFjdGx5IGl0cyBzZW1hbnRpY3M6IGByZXBheWAsIGB3aXRoZHJhd19zdXBwbHlgLCBgbGlxdWlkYXRlYCBhbmQKYHB1Ymxpc2hfcmVsZWFzZV9wc2J0YCBrZWVwIHdvcmtpbmcgYW5kIGV2ZXJ5IHVzZXIgY2FuIHN0aWxsIGV4aXQuClRoZSBndWFyZGlhbiBjYW5ub3QgdW5wYXVzZTsgb25seSB0aGUgYWRtaW4gY2FuLCB3aXRoIGBzZXRfcGF1c2VkYC4KQSBzdG9sZW4gZ3VhcmRpYW4ga2V5IGNhbiB0aGVyZWZvcmUgY2F1c2UgYSBwYXVzZSBhbmQgbm90aGluZyBtb3JlLgoKUmVmdXNlZCB3aXRoIGBVbmF1dGhvcml6ZWRgIHdoZW4gbm8gZ3VhcmRpYW4gaXMgc2V0IG9yIGBndWFyZGlhbmAgaXMKbm90IHRoZSBjb25maWd1cmVkIG9uZS4gT24gYSBwb29sIHRoYXQgaXMgYWxyZWFkeSBwYXVzZWQgdGhlIGNhbGwKc3VjY2VlZHMgd2l0aG91dCBhIHdyaXRlIG9yIGFuIGV2ZW50LCBzbyBgZ3VhcmRpYW5fcGF1c2VkYCBpcyBlbWl0dGVkCm9ubHkgd2hlbiB0aGUgZ3VhcmRpYW4gYWN0dWFsbHkgcGF1c2VkIHRoZSBwb29sLgAAAA5ndWFyZGlhbl9wYXVzZQAAAAAAAQAAAAAAAAAIZ3VhcmRpYW4AAAATAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAHRPbGRlc3QgdGhlIGBiaXRjb2luLXNwdmAgdGlwIG1heSBiZSwgaW4gc2Vjb25kcywgZm9yIGBib3Jyb3dgIGFuZApgbGlxdWlkYXRlYCB0byByZWx5IG9uIGl0IChzZWUgYHNldF9tYXhfdGlwX2FnZWApLgAAAA9nZXRfbWF4X3RpcF9hZ2UAAAAAAAAAAAEAAAPpAAAABgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAD1Qb29sIHRvdGFscyBwcm9qZWN0ZWQgdG8gdGhlIGN1cnJlbnQgbGVkZ2VyLCBpbiBVU0RDIHN0cm9vcHMuAAAAAAAAD2dldF9wb29sX3RvdGFscwAAAAAAAAAAAQAAB9AAAAAKUG9vbFRvdGFscwAA",
        "AAAAAAAAAM5TZXRzIGhvdyBvbGQgdGhlIGBiaXRjb2luLXNwdmAgdGlwIG1heSBiZSwgaW4gc2Vjb25kcywgZm9yIGBib3Jyb3dgCmFuZCBgbGlxdWlkYXRlYCB0byByZWx5IG9uIGl0OiBpdHMgaGVhZGVyIHRpbWUgZm9yIGJvdGgsIGFuZCBmb3IKYGJvcnJvd2AgYWxzbyB0aGUgbGVkZ2VyIHRpbWUgaXQgbGFzdCBjaGFuZ2VkLiBBZG1pbiBvbmx5OyAxIHRvIDQ4CmhvdXJzLgAAAAAAD3NldF9tYXhfdGlwX2FnZQAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAABHNlY3MAAAAGAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAHdMZW5kZXIgd2l0aGRyYXdzIFVTREMgZnJvbSB0aGUgcG9vbCwgdXAgdG8gdGhlIGN1cnJlbnQgdmFsdWUgb2YgdGhlaXIKc2NhbGVkIGJhbGFuY2UgKHByaW5jaXBhbCBwbHVzIGFjY3J1ZWQgaW50ZXJlc3QpLgAAAAAPd2l0aGRyYXdfc3VwcGx5AAAAAAIAAAAAAAAACHN1cHBsaWVyAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAEFUaGUgYm9ycm93IGluZGV4IHByb2plY3RlZCB0byB0aGUgY3VycmVudCBsZWRnZXIsIHNjYWxlZCBieSAxZTE4LgAAAAAAABBnZXRfYm9ycm93X2luZGV4AAAAAAAAAAEAAAAL",
        "AAAAAAAAAJZSZXR1cm5zIHRoZSByZWxheWVyLXB1Ymxpc2hlZCByZWxlYXNlIFBTQlQgZm9yIGEgcG9zaXRpb24sIG9yIGBOb25lYAppZiB0aGUgcmVsYXllciBoYXNuJ3QgcHVibGlzaGVkIG9uZSB5ZXQgKG9yIHRoZSBwb3NpdGlvbiB3YXMgbmV2ZXIKZnVsbHkgcmVwYWlkKS4AAAAAABBnZXRfcmVsZWFzZV9wc2J0AAAAAQAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAQAAA+gAAAAO",
        "AAAAAAAAAEFUaGUgc3VwcGx5IGluZGV4IHByb2plY3RlZCB0byB0aGUgY3VycmVudCBsZWRnZXIsIHNjYWxlZCBieSAxZTE4LgAAAAAAABBnZXRfc3VwcGx5X2luZGV4AAAAAAAAAAEAAAAL",
        "AAAAAAAAAP1FeHBsaWNpdCBsaXZlbmVzcyBzaWduYWwgZnJvbSB0aGUgZGVzaWduYXRlZCBrZWVwZXIuCgpMZXRzIHRoZSBrZWVwZXIgcmVzZXQgdGhlIHN0YWxlLXdpbmRvdyBjbG9jayBldmVuIHdoZW4gdGhlcmUgaXMKbm90aGluZyB0byBsaXF1aWRhdGUgcmlnaHQgbm93IChgbGlxdWlkYXRlYCBpdHNlbGYgYWxzbyByZWZyZXNoZXMKdGhpcyBvbiBldmVyeSBzdWNjZXNzZnVsIGNhbGwgLSB0aGlzIGVudHJ5cG9pbnQgY292ZXJzIGlkbGUgcGVyaW9kcykuAAAAAAAAEGtlZXBlcl9oZWFydGJlYXQAAAABAAAAAAAAAAZrZWVwZXIAAAAAABMAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAQ9VcGRhdGVzIHRoZSBiaXRjb2luLXNwdiBjb250cmFjdCBhZGRyZXNzIHVzZWQgZm9yIGRlcG9zaXQgdmVyaWZpY2F0aW9uLgpBZG1pbiBvbmx5LiBDaGFuZ2luZyB0aGlzIG1pZC1mbGlnaHQgYWZmZWN0cyBvbmx5IGRlcG9zaXRzIHN1Ym1pdHRlZAphZnRlciB0aGUgY2hhbmdlIC0gYW4gaW4tZmxpZ2h0IGRlcG9zaXQncyBTUFYgcHJvb2Ygd2FzIGFscmVhZHkKdmVyaWZpZWQgYWdhaW5zdCB0aGUgcHJldmlvdXMgY29udHJhY3QgYnkgdGhlIHRpbWUgdGhpcyB3b3VsZCBydW4uAAAAABBzZXRfc3B2X2NvbnRyYWN0AAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAABBuZXdfc3B2X2NvbnRyYWN0AAAAEwAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAGdBbm51YWwgYm9ycm93IHJhdGUgaW4gYmFzaXMgcG9pbnRzIChlLmcuIDgwMCA9IDglKSwgb24gdGhlIHBvb2wgdG90YWxzCnByb2plY3RlZCB0byB0aGUgY3VycmVudCBsZWRnZXIuAAAAABJnZXRfYm9ycm93X3JhdGVfYnAAAAAAAAAAAAABAAAACw==",
        "AAAAAAAAAQZUaGUgcHJvdG9jb2wgc3RhdGUgZXhhY3RseSBhcyBzdG9yZWQsIGFzIG9mIHRoZSBsYXN0IHdyaXRlOiBpdHMgaW5kZXhlcwphbmQgdG90YWxzIGRvIG5vdCBpbmNsdWRlIGludGVyZXN0IGFjY3J1ZWQgc2luY2UgYGluZGV4X2xlZGdlcmAuIEZvcgpjdXJyZW50IHZhbHVlcyB1c2UgdGhlIHByb2plY3RlZCB2aWV3cyAoYGdldF9wb29sX3RvdGFsc2AsCmBnZXRfc3VwcGx5X2luZGV4YCwgYGdldF9ib3Jyb3dfaW5kZXhgLCBgZ2V0X3N1cHBseV9iYWxhbmNlYCkuAAAAAAASZ2V0X3Byb3RvY29sX3N0YXRlAAAAAAAAAAAAAQAAB9AAAAANUHJvdG9jb2xTdGF0ZQAAAA==",
        "AAAAAAAAAM5BIGxlbmRlcidzIGN1cnJlbnQgVVNEQyB2YWx1ZSBpbiBzdHJvb3BzLCBpbnRlcmVzdCBpbmNsdWRlZDoKYGZsb29yKHNjYWxlZCAqIHN1cHBseV9pbmRleCAvIDFlMTgpYCBhdCB0aGUgc3VwcGx5IGluZGV4IHByb2plY3RlZCB0bwp0aGUgY3VycmVudCBsZWRnZXIsIHNvIGl0IGdyb3dzIGJldHdlZW4gd3JpdGVzIHdoaWxlIGFueXRoaW5nIGlzCmJvcnJvd2VkLgAAAAAAEmdldF9zdXBwbHlfYmFsYW5jZQAAAAAAAQAAAAAAAAAGbGVuZGVyAAAAAAATAAAAAQAAAAs=",
        "AAAAAAAAAFdBbm51YWwgc3VwcGx5IHJhdGUgaW4gYmFzaXMgcG9pbnRzLCBvbiB0aGUgcG9vbCB0b3RhbHMgcHJvamVjdGVkIHRvCnRoZSBjdXJyZW50IGxlZGdlci4AAAAAEmdldF9zdXBwbHlfcmF0ZV9icAAAAAAAAAAAAAEAAAAL",
        "AAAAAAAAAO1SZXR1cm5zIHRoZSBoZWFsdGggcmF0aW8gKGluIGJhc2lzIHBvaW50cykgZm9yIGEgcG9zaXRpb24sIG9uIGl0cwpkZWJ0IHdpdGggaW50ZXJlc3QgYWNjcnVlZCB0byB0aGUgY3VycmVudCBsZWRnZXIgKHNlZSBgZ2V0X3Bvc2l0aW9uYCkuCgoxNV8wMDAgPSAxNTAlIChoZWFsdGh5KSwgMTJfMDAwID0gMTIwJSAobGlxdWlkYXRpb24gdGhyZXNob2xkKSwKYGkxMjg6Ok1BWGAgPSBwb3NpdGlvbiBoYXMgbm8gZGVidC4AAAAAAAATZ2V0X2hlYWx0aF9yYXRpb19icAAAAAABAAAAAAAAAAR0eGlkAAAD7gAAACAAAAABAAAD6QAAAAsAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAH9BIGxlbmRlcidzIHNjYWxlZCB1bml0cyBhcyBzdG9yZWQsIGFuZCB0aGVpciBjdXJyZW50IHZhbHVlIGluIFVTREMKc3Ryb29wcyBhdCB0aGUgc3VwcGx5IGluZGV4IHByb2plY3RlZCB0byB0aGUgY3VycmVudCBsZWRnZXIuAAAAABNnZXRfc3VwcGx5X3Bvc2l0aW9uAAAAAAEAAAAAAAAABmxlbmRlcgAAAAAAEwAAAAEAAAfQAAAADlN1cHBseVBvc2l0aW9uAAA=",
        "AAAAAAAAAvpQdWJsaXNoZXMgYSBjby1zaWduZWQgUGF0aCBBIHJlbGVhc2UgUFNCVCBmb3IgYSByZXBhaWQgcG9zaXRpb24uCgpDYWxsZWQgYnkgdGhlIHJlbGF5ZXIgd2F0Y2hlciBpbW1lZGlhdGVseSBhZnRlciBpdCBkZXRlY3RzIGEKYFJlcGF5RnVsbEV2ZW50YCwgYnVpbGRzIHRoZSByZWxlYXNlIHRyYW5zYWN0aW9uLCBhbmQgY28tc2lnbnMgaXQuClN0b3JpbmcgdGhlIFBTQlQKb24tY2hhaW4gKHJhdGhlciB0aGFuIGUuZy4gSVBGUykgbWVhbnMgdGhlIHVzZXIgY2FuIHJldHJpZXZlIGFuZApicm9hZGNhc3QgaXQgZXZlbiBpZiB0aGUgZW50aXJlIFdyaXR6IG9mZi1jaGFpbiBzdGFjayBpcyBkb3duLgpSZWxheWVyIG9ubHkuCgpPbmx5IGEgYENsb3NlZGAgcG9zaXRpb24gdGFrZXMgYSByZWxlYXNlLCB3aGV0aGVyIGl0IHdhcyBjbG9zZWQgYnkKcmVwYXlpbmcgaXRzIGRlYnQgb3IgYnkgdGhlIHplcm8tZGVidCBjbG9zZTogYW4gYEFjdGl2ZWAgb3IKYExpcXVpZGF0ZWRgIHBvc2l0aW9uIGlzIHJlZnVzZWQgd2l0aCBgUG9zaXRpb25Ob3RDbG9zZWRgLiBBIHBvc2l0aW9uCmhvbGRzIG9uZSByZWxlYXNlLiBQdWJsaXNoaW5nIHRoZSBzYW1lIGJ5dGVzIGFnYWluIHN1Y2NlZWRzIHdpdGhvdXQgYQp3cml0ZSwgc28gYSByZWxheWVyIHJldHJ5IGlzIGhhcm1sZXNzLCBhbmQgZGlmZmVyZW50IGJ5dGVzIGFyZSByZWZ1c2VkCndpdGggYFJlbGVhc2VBbHJlYWR5UHVibGlzaGVkYCwgc28gYSBzdG9yZWQgcmVsZWFzZSBpcyBuZXZlciByZXBsYWNlZC4AAAAAABRwdWJsaXNoX3JlbGVhc2VfcHNidAAAAAMAAAAAAAAAB3JlbGF5ZXIAAAAAEwAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAAAAAARwc2J0AAAADgAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAaRFeHRlbmQgdGhlIFRUTCBvZiBhIHBvc2l0aW9uIGVudHJ5IHRvIHRoZSBmdWxsIGBlbnRyeV90dGxfbGVkZ2Vyc2AKd2luZG93ICgxODAgZGF5cyBvbiBtYWlubmV0KS4KCkEgcG9zaXRpb24gcGFzdCBpdHMgd2luZG93IGlzIGFyY2hpdmVkLCBub3QgZGVsZXRlZDogdGhlIGR1cGxpY2F0ZQpndWFyZCBzdGlsbCBob2xkcyBhbmQgdGhlIGVudHJ5IGlzIHJlc3RvcmVkLCB1bmNoYW5nZWQsIGJlZm9yZSBhbnkKY2FsbCBjYW4gcmVhZCBpdC4gUmVzdG9yaW5nIGNvc3RzIHRoZSBjYWxsZXIgcmVudCwgc28gdGhlIGtlZXBlciBvcgpib3Jyb3dlciBzaG91bGQgY2FsbCB0aGlzIGJlZm9yZSBhbiBvcGVuIGxvYW4ncyB3aW5kb3cgcnVucyBvdXQuClJldHVybnMgZmFsc2UgaWYgbm8gcG9zaXRpb24gZXhpc3RzIGZvciB0aGUgZ2l2ZW4gdHhpZC4AAAAUcmVmcmVzaF9wb3NpdGlvbl90dGwAAAABAAAAAAAAAAR0eGlkAAAD7gAAACAAAAABAAAAAQ==",
        "AAAAAAAAAI1FeHRlbmQgdGhlIFRUTCBvZiB0aGUgZ2xvYmFsIHByb3RvY29sIGFjY291bnRpbmcgZW50cnksIHRoZQpjb25maWd1cmF0aW9uLCBhbmQgdGhlIGNvbnRyYWN0IGluc3RhbmNlIGFuZCBjb2RlIHRvIHRoZWlyIGZ1bGwKd2luZG93ICg5MCBkYXlzKS4AAAAAAAAUcmVmcmVzaF9wcm90b2NvbF90dGwAAAAAAAAAAA==",
        "AAAAAAAAAEdTZXRzIHRoZSBjYXAgb24gdG90YWwgb3V0c3RhbmRpbmcgYm9ycm93cywgaW4gVVNEQyBzdHJvb3BzLiBBZG1pbiBvbmx5LgAAAAAWc2V0X21heF90b3RhbF9ib3Jyb3dlZAAAAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAANtYXgAAAAACwAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAGJVcGRhdGVzIGhvdyBtYW55IHNlY29uZHMgb2Yga2VlcGVyIGluYWN0aXZpdHkgYmVmb3JlIGxpcXVpZGF0aW9uCm9wZW5zIHRvIGFueSBjYWxsZXIuICBBZG1pbiBvbmx5LgAAAAAAF3NldF9rZWVwZXJfc3RhbGVfd2luZG93AAAAAAIAAAAAAAAABmNhbGxlcgAAAAAAEwAAAAAAAAAEc2VjcwAAAAYAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAaNFeHRlbmQgdGhlIFRUTCBvZiBhIHB1Ymxpc2hlZCByZWxlYXNlIFBTQlQgdG8gYW5vdGhlciB3aW5kb3cuCgpBIHJlcGFpZCBwb3NpdGlvbidzIHJlbGVhc2UgUFNCVCBpcyBvdGhlcndpc2Ugb25seSBidW1wZWQgYXMgYSBzaWRlCmVmZmVjdCBvZiBmZXRjaGluZyBvciByZS1wdWJsaXNoaW5nIGl0LiBBIHVzZXIgd2hvIGhhcyByZXBhaWQgYnV0Cmhhc24ndCB5ZXQgYnJvYWRjYXN0IHRoZWlyIHJlbGVhc2UgdHJhbnNhY3Rpb24gc2hvdWxkIGNhbGwgdGhpcyAob3IKaGF2ZSB0aGVpciB3YWxsZXQgY2FsbCBpdCBwZXJpb2RpY2FsbHkpIHJhdGhlciB0aGFuIHJlbHkgb24gYWN0aXZpdHkKdGhhdCBtYXkgbm90IGhhcHBlbiBmb3IgYSB3aGlsZS4gUmV0dXJucyBmYWxzZSBpZiBubyBQU0JUIGlzIG9uCnJlY29yZCBmb3IgdGhpcyB0eGlkLgAAAAAYcmVmcmVzaF9yZWxlYXNlX3BzYnRfdHRsAAAAAQAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAQAAAAE=",
        "AAAAAAAAAFxCbG9ja3MgYSBib3Jyb3cgbXVzdCBsZWF2ZSBiZXR3ZWVuIHRoZSBgYml0Y29pbi1zcHZgIHRpcCBhbmQgdGhlCnBvc2l0aW9uJ3MgdGltZWxvY2sgaGVpZ2h0LgAAABpnZXRfYm9ycm93X3RpbWVsb2NrX21hcmdpbgAAAAAAAAAAAAEAAAPpAAAABAAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAARNFeHRlbmQgdGhlIFRUTCBvZiBhIGxlbmRlcidzIHN1cHBseSBiYWxhbmNlIGVudHJ5IHRvIHRoZSBmdWxsCmBlbnRyeV90dGxfbGVkZ2Vyc2Agd2luZG93LgoKQSBsZW5kZXIgd2hvIGRvZXMgbm90IGludGVyYWN0IGZvciBsb25nZXIgdGhhbiB0aGUgd2luZG93IGhhcyB0aGVpcgpiYWxhbmNlIGFyY2hpdmVkLCBhbmQgdGhlaXIgbmV4dCB3aXRoZHJhd2FsIHBheXMgdG8gcmVzdG9yZSBpdC4KUmV0dXJucyBmYWxzZSBpZiB0aGUgbGVuZGVyIGhhcyBubyByZWNvcmRlZCBiYWxhbmNlLgAAAAAacmVmcmVzaF9zdXBwbHlfYmFsYW5jZV90dGwAAAAAAAEAAAAAAAAABmxlbmRlcgAAAAAAEwAAAAEAAAAB",
        "AAAAAAAAARtTZXRzIGhvdyBtYW55IEJpdGNvaW4gYmxvY2tzIGEgYm9ycm93IG11c3QgbGVhdmUgYmV0d2VlbiB0aGUKYGJpdGNvaW4tc3B2YCB0aXAgYW5kIHRoZSBwb3NpdGlvbidzIHRpbWVsb2NrIGhlaWdodC4gQWRtaW4gb25seS4KYERFRkFVTFRfQk9SUk9XX1RJTUVMT0NLX01BUkdJTl9CTE9DS1NgICg0LDMyMCkgdXAgdG8gdGhlIGRlcG9zaXQKd2luZG93J3Mgb3duIG1heGltdW0gKDEwNSwwMDApOiB0aGUgbWFyZ2luIGNhbiBiZSByYWlzZWQsIG5ldmVyCmxvd2VyZWQgYmVsb3cgdGhlIGRlZmF1bHQuAAAAABpzZXRfYm9ycm93X3RpbWVsb2NrX21hcmdpbgAAAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAAZibG9ja3MAAAAAAAQAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAABAAAAAAAAAAAAAAADldyaXR6TGVuZEVycm9yAAAAAAAnAAAAJkNvbnRyYWN0IGhhcyBhbHJlYWR5IGJlZW4gaW5pdGlhbGl6ZWQuAAAAAAASQWxyZWFkeUluaXRpYWxpemVkAAAAAAABAAAAJkNvbnRyYWN0IGhhcyBub3QgYmVlbiBpbml0aWFsaXplZCB5ZXQuAAAAAAAOTm90SW5pdGlhbGl6ZWQAAAAAAAIAAACJQ2FsbGVyIGlzIG5vdCB0aGUgYWNjb3VudCB0aGUgZW50cnkgcG9pbnQgaXMgcmVzdHJpY3RlZCB0bzogdGhlCmFkbWluLCB0aGUga2VlcGVyLCB0aGUgcmVsYXllciwgdGhlIGd1YXJkaWFuIG9yIHRoZSBwb3NpdGlvbidzCmRlcG9zaXRvci4AAAAAAAAMVW5hdXRob3JpemVkAAAAAwAAAD1UaGUgU1BWIHZlcmlmaWNhdGlvbiBjYWxsIHRvIHRoZSBiaXRjb2luLXNwdiBjb250cmFjdCBmYWlsZWQuAAAAAAAAFVNwdlZlcmlmaWNhdGlvbkZhaWxlZAAAAAAAAAQAAABQTm8gUDJXU0ggb3V0cHV0IG1hdGNoaW5nIHRoZSBwcm92aWRlZCBzY3JpcHRQdWJLZXkgd2FzIGZvdW5kIGluIHRoZSB0cmFuc2FjdGlvbi4AAAAOT3V0cHV0Tm90Rm91bmQAAAAAAAUAAAA1VGhlIEJUQyBkZXBvc2l0IGlzIGJlbG93IHRoZSBtaW5pbXVtIHJlcXVpcmVkIGFtb3VudC4AAAAAAAAPRGVwb3NpdFRvb1NtYWxsAAAAAAYAAAAwQSBwb3NpdGlvbiBhbHJlYWR5IGV4aXN0cyBmb3IgdGhpcyBCaXRjb2luIHR4aWQuAAAAFVBvc2l0aW9uQWxyZWFkeUV4aXN0cwAAAAAAAAcAAAAtTm8gcG9zaXRpb24gZm91bmQgZm9yIHRoZSBnaXZlbiBCaXRjb2luIHR4aWQuAAAAAAAAEFBvc2l0aW9uTm90Rm91bmQAAAAIAAAARFRoZSBwb3NpdGlvbiBpcyBub3QgaW4gQWN0aXZlIHN0YXR1cyAoYWxyZWFkeSBjbG9zZWQgb3IgbGlxdWlkYXRlZCkuAAAAEVBvc2l0aW9uTm90QWN0aXZlAAAAAAAACQAAAD9UaGUgYm9ycm93IGFtb3VudCB3b3VsZCBleGNlZWQgdGhlIG1heGltdW0gbG9hbi10by12YWx1ZSByYXRpby4AAAAAFkV4Y2VlZHNDb2xsYXRlcmFsUmF0aW8AAAAAAAoAAAAmTm90IGVub3VnaCBVU0RDIGxpcXVpZGl0eSBpbiB0aGUgcG9vbC4AAAAAABVJbnN1ZmZpY2llbnRMaXF1aWRpdHkAAAAAAAALAAAALlJlcGF5bWVudCBhbW91bnQgZXhjZWVkcyB0aGUgb3V0c3RhbmRpbmcgZGVidC4AAAAAABBSZXBheUV4Y2VlZHNEZWJ0AAAADAAAADdXaXRoZHJhd2FsIHdvdWxkIHJlZHVjZSBwb29sIGJlbG93IHRoZSBib3Jyb3dlZCBhbW91bnQuAAAAABJJbnN1ZmZpY2llbnRTdXBwbHkAAAAAAA0AAAA1VGhlIHBvc2l0aW9uIGlzIGhlYWx0aHkgYW5kIGNhbm5vdCBiZSBsaXF1aWRhdGVkIHlldC4AAAAAAAAPUG9zaXRpb25IZWFsdGh5AAAAAA4AAAAuQW4gaW50ZWdlciBvdmVyZmxvdyBvciB1bmRlcmZsb3cgd2FzIGRldGVjdGVkLgAAAAAACE92ZXJmbG93AAAADwAAAERUaGUgcHJvdmlkZWQgc2NyaXB0UHViS2V5IGlzIG5vdCBhIHZhbGlkIDM0LWJ5dGUgUDJXU0ggc2NyaXB0UHViS2V5LgAAABNJbnZhbGlkU2NyaXB0UHViS2V5AAAAABAAAAC7VGhlIGNvbnRyYWN0IGlzIHBhdXNlZCAtIG5ldyBkZXBvc2l0cywgYm9ycm93cywgYW5kIFVTREMgc3VwcGx5IGFyZQpyZWZ1c2VkLiBFeGlzdGluZyBwb3NpdGlvbnMgY2FuIHN0aWxsIHJlcGF5LCB3aXRoZHJhdywgbGlxdWlkYXRlLCBhbmQKcmVsZWFzZSBCVEM7IGEgcGF1c2Ugb25seSBibG9ja3MgbmV3IHJpc2stdGFraW5nLgAAAAAGUGF1c2VkAAAAAAARAAAAblRoZSBvcmFjbGUgcmV0dXJuZWQgbm8gcHJpY2UgZm9yIEJUQy9VU0QsIG9yIGl0cyByYXcgcHJpY2UgY29udmVydGVkCnRvIGEgemVybyBvciBuZWdhdGl2ZSBVU0RDLXN0cm9vcHMgdmFsdWUuAAAAAAAWT3JhY2xlUHJpY2VVbmF2YWlsYWJsZQAAAAAAEgAAAFBUaGUgb3JhY2xlJ3MgbGFzdCBwcmljZSB1cGRhdGUgaXMgb2xkZXIgdGhhbgpgb3JhY2xlOjpNQVhfUFJJQ0VfU1RBTEVORVNTX1NFQ1NgLgAAABBPcmFjbGVQcmljZVN0YWxlAAAAEwAAAEBgdXNlcl9wdWJrZXlgIGlzIG5vdCBhIGNvbXByZXNzZWQgc2VjcDI1NmsxIHB1YmxpYyBrZXkgZW5jb2RpbmcuAAAAEUludmFsaWRVc2VyUHVia2V5AAAAAAAAFAAAAMNUaGUgc3VwcGxpZWQgc2NyaXB0UHViS2V5IGlzIG5vdCB0aGUgUDJXU0ggb2YgdGhlIFdyaXR6IHJlZGVlbSBzY3JpcHQKZGVyaXZlZCBmcm9tIHRoZSBwcm90b2NvbCBrZXksIGB1c2VyX3B1YmtleWAgYW5kIGB0aW1lbG9ja19oZWlnaHRgLApzbyB0aGUgb3V0cHV0IGlzIG5vdCBsb2NrZWQgdW5kZXIgdGhlIHByb3RvY29sJ3MgY29udHJvbC4AAAAAFFNjcmlwdFB1YktleU1pc21hdGNoAAAAFQAAAIdgdGltZWxvY2tfaGVpZ2h0YCBpcyBub3Qgd2l0aGluIHRoZSBhbGxvd2VkIHdpbmRvdyBhYm92ZSB0aGUgZGVwb3NpdApibG9jazogdG9vIHNvb24gKGFuIGluc3RhbnQgZXhpdCBmb3IgYSBmcmVzaCBwb3NpdGlvbikgb3IgdG9vIGZhci4AAAAAD0ludmFsaWRUaW1lbG9jawAAAAAWAAAAVVRoZSBjb25maWd1cmVkIHByb3RvY29sIHB1YmxpYyBrZXkgaXMgbm90IGEgY29tcHJlc3NlZCBzZWNwMjU2azEKcHVibGljIGtleSBlbmNvZGluZy4AAAAAAAAVSW52YWxpZFByb3RvY29sUHVia2V5AAAAAAAAFwAAAF5UaGUgYm9ycm93IHdvdWxkIHRha2UgdGhlIHBvb2wgcGFzdCBpdHMgdG90YWwgZXhwb3N1cmUgY2FwIChzZWUgYENvbmZpZzo6bWF4X3RvdGFsX2JvcnJvd2VkYCkuAAAAAAATRXhwb3N1cmVDYXBFeGNlZWRlZAAAAAAYAAAAiGBrZXlfc2lnYCBpcyBub3QgYSBCaXRjb2luIHNpZ25lZCBtZXNzYWdlIGJ5IGB1c2VyX3B1YmtleWAgb3ZlciB0aGlzCmNvbnRyYWN0LCB0aGUgZGVwb3NpdG9yIGFuZCB0aGUgZGVwb3NpdCB0eGlkIChHSFNBLTg2MmctNzM5cS14Nmg4KS4AAAAPSW52YWxpZEtleVByb29mAAAAABkAAABtVGhlIGFtb3VudCBpcyB0b28gc21hbGwgdG8gbWludCBvciBidXJuIGEgc2luZ2xlIHNjYWxlZCB1bml0IGF0IHRoZQpjdXJyZW50IHN1cHBseSBpbmRleCwgb3IgaXMgbm90IHBvc2l0aXZlLgAAAAAAAA9aZXJvU2hhcmVBbW91bnQAAAAAGgAAAIVBIGNvbnN0cnVjdG9yIGBtaW5fY29uZmlybWF0aW9uc2AgaXMgMCBvciBhYm92ZQpgTUFYX01JTl9DT05GSVJNQVRJT05TYCwgb3IgYG1pbl9kZXBvc2l0X3NhdG9zaGlzYCBpcyBiZWxvdwpgTUlOX0RFUE9TSVRfRkxPT1JfU0FUU2AuAAAAAAAAFEludmFsaWREZXBvc2l0UGFyYW1zAAAAGwAAAHBBIGNvbnN0cnVjdG9yIG9yIGBzZXRfZW50cnlfdHRsYCBgZW50cnlfdHRsX2xlZGdlcnNgIGlzIG91dHNpZGUKYE1JTl9FTlRSWV9UVExfTEVER0VSUy4uPU1BWF9FTlRSWV9UVExfTEVER0VSU2AuAAAAD0ludmFsaWRFbnRyeVR0bAAAAAAcAAAArGB1c2VyX3B1YmtleWAgZXF1YWxzIHRoZSBwcm90b2NvbCdzIGNvLXNpZ25pbmcga2V5LiBFdmVyeSBrZXkgaW4gdGhlCldyaXR6IHNjcmlwdCBtdXN0IGJlIGRpc3RpbmN0LCBvciB0aGUgaG9sZGVyIG9mIHRoYXQgb25lIGtleSBjb3VsZApjb21wbGV0ZSB0aGUgY29vcGVyYXRpdmUgcGF0aCBhbG9uZS4AAAAUVXNlcktleUlzUHJvdG9jb2xLZXkAAAAdAAAAllRoZSBib3Jyb3cgd291bGQgbGVhdmUgZmV3ZXIgdGhhbiBgYm9ycm93X3RpbWVsb2NrX21hcmdpbl9ibG9ja3NgCig0LDMyMCBieSBkZWZhdWx0KSBiZXR3ZWVuIHRoZSBgYml0Y29pbi1zcHZgIHRpcCBhbmQgdGhlIHBvc2l0aW9uJ3MKdGltZWxvY2sgaGVpZ2h0LgAAAAAAD1RpbWVsb2NrVG9vU29vbgAAAAAeAAAAp2BiaXRjb2luLXNwdmAgaGFzIG5vIHRpcCB5ZXQsIG9yIGl0cyB0aXAgaGVhZGVyIGlzIG9sZGVyIHRoYW4KYG1heF90aXBfYWdlX3NlY3NgLCBzbyB0aGUgY3VycmVudCBCaXRjb2luIGhlaWdodCBpcyBub3Qga25vd24gd2VsbAplbm91Z2ggdG8gbWVhc3VyZSBhIHRpbWVsb2NrIGFnYWluc3QuAAAAAA9TdGFsZUJpdGNvaW5UaXAAAAAAHwAAANhGZXdlciB0aGFuIGBMSVFVSURBVElPTl9DVVRPRkZfQkxPQ0tTYCAoMjg4KSBibG9ja3MgcmVtYWluIGJldHdlZW4gdGhlCmBiaXRjb2luLXNwdmAgdGlwIGFuZCB0aGUgcG9zaXRpb24ncyB0aW1lbG9jayBoZWlnaHQsIHNvIHRoZQpib3Jyb3dlcidzIHVuaWxhdGVyYWwgZXhpdCBpcyBhYm91dCB0byBvcGVuIGFuZCBhIGxpcXVpZGF0aW9uIGlzIG5vCmxvbmdlciBhY2NlcHRlZC4AAAAXTGlxdWlkYXRpb25XaW5kb3dDbG9zZWQAAAAAIAAAAFdBIGBzZXRfYm9ycm93X3RpbWVsb2NrX21hcmdpbmAgb3IgYHNldF9tYXhfdGlwX2FnZWAgdmFsdWUgaXMgb3V0c2lkZQppdHMgYWxsb3dlZCByYW5nZS4AAAAAFUludmFsaWRUaW1lbG9ja1BhcmFtcwAAAAAAACEAAABOVGhlIGByZXBheWAgYW1vdW50IGlzIG5lZ2F0aXZlLCBvciBpcyB6ZXJvIHdoaWxlIHRoZSBwb3NpdGlvbiBzdGlsbApvd2VzIGRlYnQuAAAAAAASSW52YWxpZFJlcGF5QW1vdW50AAAAAAAiAAAAf0EgemVyby1hbW91bnQgYHJlcGF5YCwgd2hpY2ggY2xvc2VzIGEgcG9zaXRpb24gdGhhdCBvd2VzIG5vdGhpbmcsIHdhcwpjYWxsZWQgYnkgYW4gYWNjb3VudCBvdGhlciB0aGFuIHRoZSBwb3NpdGlvbidzIGRlcG9zaXRvci4AAAAAEE5vdFBvc2l0aW9uT3duZXIAAAAjAAAAKFRoZSBgYm9ycm93YCBhbW91bnQgaXMgemVybyBvciBuZWdhdGl2ZS4AAAATSW52YWxpZEJvcnJvd0Ftb3VudAAAAAAkAAAAf2BwdWJsaXNoX3JlbGVhc2VfcHNidGAgd2FzIGNhbGxlZCBmb3IgYSBwb3NpdGlvbiB0aGF0IGlzIG5vdApgQ2xvc2VkYDogaXQgc3RpbGwgb3dlcyBkZWJ0LCB3YXMgbmV2ZXIgY2xvc2VkLCBvciB3YXMgbGlxdWlkYXRlZC4AAAAAEVBvc2l0aW9uTm90Q2xvc2VkAAAAAAAAUAAAALpgcHVibGlzaF9yZWxlYXNlX3BzYnRgIHdhcyBjYWxsZWQgd2l0aCBhIFBTQlQgdGhhdCBkaWZmZXJzIGZyb20gdGhlCnJlbGVhc2UgYWxyZWFkeSBzdG9yZWQgZm9yIHRoZSBwb3NpdGlvbi4gQSBzdG9yZWQgcmVsZWFzZSBpcyBuZXZlcgpyZXBsYWNlZDsgcHVibGlzaGluZyB0aGUgc2FtZSBieXRlcyBhZ2FpbiBzdWNjZWVkcy4AAAAAABdSZWxlYXNlQWxyZWFkeVB1Ymxpc2hlZAAAAABRAAAAxWBib3Jyb3dgIHdhcyByZWZ1c2VkIGJlY2F1c2UgdGhlIGBiaXRjb2luLXNwdmAgdGlwIGxhc3QgY2hhbmdlZCBtb3JlCnRoYW4gYG1heF90aXBfYWdlX3NlY3NgIG9mIGxlZGdlciB0aW1lIGFnbzogdGhlIGxpZ2h0IGNsaWVudCBoYXMKc3RvcHBlZCByZWNlaXZpbmcgaGVhZGVycywgd2hhdGV2ZXIgdGltZSBpdHMgdGlwIGhlYWRlciBjbGFpbXMuAAAAAAAAFEJpdGNvaW5UaXBOb3RVcGRhdGVkAAAAUg==",
        "AAAAAQAAAN9BIHNpbmdsZSBCVEMtY29sbGF0ZXJhbGl6ZWQgbGVuZGluZyBwb3NpdGlvbi4KClN0b3JlZCBpbiBwZXItZW50cnkgcGVyc2lzdGVudCBzdG9yYWdlIGtleWVkIGJ5IEJpdGNvaW4gdHhpZC4KTmV2ZXIgc3RvcmVkIGluIGEgZ3Jvd2luZyBjb2xsZWN0aW9uIG9uIHRoZSBpbnN0YW5jZSAtIHNlZSBDZXJ0aUsgd2FybmluZwphYm91dCB1bmJvdW5kZWQgaW5zdGFuY2Ugc3RvcmFnZSBncm93dGguAAAAAAAAAAAIUG9zaXRpb24AAAAKAAAARFNhdG9zaGlzIGxvY2tlZCBpbiB0aGUgUDJXU0ggb3V0cHV0IC0gdmVyaWZpZWQgb24tY2hhaW4gZnJvbSByYXdfdHguAAAADGJ0Y19zYXRvc2hpcwAAAAYAAABFQml0Y29pbiB0cmFuc2FjdGlvbiBJRCAoMzIgYnl0ZXMsIGludGVybmFsL2xpdHRsZS1lbmRpYW4gYnl0ZSBvcmRlcikuAAAAAAAACGJ0Y190eGlkAAAD7gAAACAAAACEYFByb3RvY29sU3RhdGU6OmJvcnJvd19pbmRleGAgd2hlbiBgdXNkY19kZWJ0YCB3YXMgbGFzdCBicm91Z2h0IHVwIHRvCmRhdGUuIEN1cnJlbnQgZGVidCBpcyBgdXNkY19kZWJ0ICogYm9ycm93X2luZGV4IC8gZGVidF9pbmRleGAuAAAACmRlYnRfaW5kZXgAAAAAAAsAAABDVGhlIGRlcG9zaXRvcidzIFN0ZWxsYXIgYWRkcmVzcyAobXVzdCByZXBheSB0byBjbG9zZSB0aGUgcG9zaXRpb24pLgAAAAAJZGVwb3NpdG9yAAAAAAAAEwAAADxTdGVsbGFyIGxlZGdlciBzZXF1ZW5jZSBudW1iZXIgYXQgdGhlIGxhc3QgaW50ZXJlc3QgYWNjcnVhbC4AAAASbGFzdF91cGRhdGVfbGVkZ2VyAAAAAAAEAAAAj1RoZSAzNC1ieXRlIFAyV1NIIHNjcmlwdFB1YktleSAoT1BfMCArIDMyLWJ5dGUgc2NyaXB0IGhhc2gpIG9mIHRoaXMgZGVwb3NpdC4KVXNlZCBieSB0aGUgYmFja2VuZCB0byBpZGVudGlmeSB3aGljaCBVVFhPIHRvIGNvLXNpZ24gZm9yIHJlbGVhc2UuAAAAABNwMndzaF9zY3JpcHRfcHVia2V5AAAAAA4AAAAAAAAABnN0YXR1cwAAAAAH0AAAAA5Qb3NpdGlvblN0YXR1cwAAAAAAQkFic29sdXRlIEJpdGNvaW4gYmxvY2sgaGVpZ2h0IGZvciB0aGUgQ0xUViBlbWVyZ2VuY3kgZXNjYXBlIGhhdGNoLgAAAAAAD3RpbWVsb2NrX2hlaWdodAAAAAAEAAAAYU91dHN0YW5kaW5nIFVTREMgZGVidCBpbiBzdHJvb3BzICgxIFVTREMgPSAxMF8wMDBfMDAwIHN0cm9vcHMpLgpHcm93cyB3aXRoIGVhY2ggaW50ZXJlc3QgYWNjcnVhbC4AAAAAAAAJdXNkY19kZWJ0AAAAAAAACwAAAaBUaGUgZGVwb3NpdG9yJ3MgMzMtYnl0ZSBjb21wcmVzc2VkIEJpdGNvaW4gcHVibGljIGtleS4KQWxyZWFkeSBwdWJsaWMgaW5mb3JtYXRpb24gLSBpdCdzIHJldmVhbGVkIHRoZSBtb21lbnQgZWl0aGVyCnNwZW5kaW5nIHBhdGggaXMgdXNlZCAtIHNvIHN0b3JpbmcgaXQgcGxhaW50ZXh0IGlzIG5vdCBhIG5ldyBwcml2YWN5CmxlYWsuIExldHMgdGhlIGF1dG8tY29zaWduIHJlbGF5ZXIgd2F0Y2hlciByZWNvbnN0cnVjdCB0aGUgcmVkZWVtCnNjcmlwdCBhbmQgdGhlIHVzZXIncyBkZWZhdWx0IHJldHVybiBhZGRyZXNzIChhIFAyV1BLSCBhZGRyZXNzCmRlcml2ZWQgZnJvbSB0aGlzIGtleSkgZnJvbSBvbi1jaGFpbiBzdGF0ZSBhbG9uZSwgd2l0aG91dCBhIHNlcGFyYXRlCm9mZi1jaGFpbiAicmV0dXJuIGFkZHJlc3MiIHN0b3JlLgAAAAt1c2VyX3B1YmtleQAAAAPuAAAAIQ==",
        "AAAAAQAAAFVQb29sIHRvdGFscyBwcm9qZWN0ZWQgdG8gdGhlIGN1cnJlbnQgbGVkZ2VyIChgZ2V0X3Bvb2xfdG90YWxzYCksIGFsbCBpbgpVU0RDIHN0cm9vcHMuAAAAAAAAAAAAAApQb29sVG90YWxzAAAAAAAEAAAAc0xpcXVpZGl0eSBhIGxlbmRlciBjb3VsZCB3aXRoZHJhdyBvciBhIGJvcnJvd2VyIGRyYXcgbm93OgpgdG90YWxfc3VwcGx5X2Fzc2V0cyAtIHRvdGFsX2JvcnJvd2VkYCwgbmV2ZXIgYmVsb3cgemVyby4AAAAACWF2YWlsYWJsZQAAAAAAAAsAAAAlVGhlIHByb3RvY29sJ3Mgc2hhcmUgb2YgdGhlIGludGVyZXN0LgAAAAAAAAxyZXNlcnZlX3VzZGMAAAALAAAAJE91dHN0YW5kaW5nIGRlYnQsIGludGVyZXN0IGluY2x1ZGVkLgAAAA50b3RhbF9ib3Jyb3dlZAAAAAAACwAAADhVU0RDIHRoZSBsZW5kZXJzIGhvbGQgY2xhaW0gdG8sIHByaW5jaXBhbCBwbHVzIGludGVyZXN0LgAAABN0b3RhbF9zdXBwbHlfYXNzZXRzAAAAAAs=",
        "AAAAAQAAAFBHbG9iYWwgcHJvdG9jb2wgYWNjb3VudGluZy4KCkEgc2luZ2xlIGluc3RhbmNlIHN0b3JlZCB1bmRlciBgRGF0YUtleTo6UHJvdG9jb2xgLgAAAAAAAAANUHJvdG9jb2xTdGF0ZQAAAAAAAAcAAAEgQ3VtdWxhdGl2ZSBib3Jyb3cgaW5kZXgsIHNjYWxlZCBieSBgcmF0ZXM6OklOREVYX09ORWAuIEl0IGdyb3dzIGF0IHRoZQpib3Jyb3cgcmF0ZSBpbiBmb3JjZSBvdmVyIGVhY2ggaW50ZXJ2YWwgYW5kIGlzIGJyb3VnaHQgdXAgdG8gZGF0ZQpiZWZvcmUgYW55dGhpbmcgY2hhbmdlcyB1dGlsaXphdGlvbiwgc28gYSBwYXN0IGludGVydmFsIGlzIGFsd2F5cwpwcmljZWQgYXQgdGhlIHJhdGUgdGhhdCBhcHBsaWVkIGR1cmluZyBpdCAoR0hTQS1jOWdnLWM0NzYtOXZjOCwKR0hTQS1mcmo1LTV3bXYtd3ZtMykuAAAADGJvcnJvd19pbmRleAAAAAsAAAA1TGVkZ2VyIGBib3Jyb3dfaW5kZXhgIHdhcyBsYXN0IGJyb3VnaHQgdXAgdG8gZGF0ZSBhdC4AAAAAAAAMaW5kZXhfbGVkZ2VyAAAABAAAAStMZWRnZXIgdGltZXN0YW1wIG9mIHRoZSBtb3N0IHJlY2VudCBzdWNjZXNzZnVsIGxpcXVpZGF0aW9uIGJ5IHRoZQpkZXNpZ25hdGVkIGBjb25maWcua2VlcGVyYC4gVXNlZCB0byBkZXRlY3QgYSBzdGFsZS9hYnNlbnQKa2VlcGVyIGFuZCBvcGVuIGxpcXVpZGF0aW9uIHRvIGFueSBjYWxsZXIgd2l0aCBhIHZhbGlkCnVuZGVyY29sbGF0ZXJhbGl6YXRpb24gY2hlY2sgYWZ0ZXIgYGNvbmZpZy5rZWVwZXJfc3RhbGVfYWZ0ZXJfc2Vjc2AuCkV4cGxpY2l0IGBrZWVwZXJfaGVhcnRiZWF0YCBjYWxscyBhbHNvIHVwZGF0ZSB0aGlzLgAAAAAVbGFzdF9rZWVwZXJfaGVhcnRiZWF0AAAAAAAABgAAAQVQcm90b2NvbCByZXNlcnZlIGluIFVTREMgKHN0cm9vcHMpOiB0aGUgc2hhcmUgb2YgYWNjcnVlZCBpbnRlcmVzdCBrZXB0CmJhY2sgZnJvbSBsZW5kZXJzIChgUFJPVE9DT0xfRkVFX0JQYCkuIFBheXMgdGhlIGtlZXBlcidzIGxpcXVpZGF0aW9uCmJvbnVzLCBzbyB0aGUgYm9udXMgbmV2ZXIgY29tZXMgZnJvbSBCVEMgYW5kIG5ldmVyIGZyb20gbGVuZGVyIHByaW5jaXBhbApiZXlvbmQgdGhpcyByZXNlcnZlIChHSFNBLTVyeHAtN2Y5Zy1yNjZ4LCAjMTkzKS4AAAAAAAAMcmVzZXJ2ZV91c2RjAAAACwAAALBDdW11bGF0aXZlIHN1cHBseSBpbmRleCwgc2NhbGVkIGJ5IGByYXRlczo6SU5ERVhfT05FYC4gR3Jvd3MgYnkgdGhlCmxlbmRlcnMnIDg1JSBzaGFyZSBvZiB0aGUgaW50ZXJlc3QgZWFjaCBhY2NydWFsIGFkZHMgdG8KYHRvdGFsX2JvcnJvd2VkYC4gVGhlIGNvdW50ZXJwYXJ0IG9mIGBib3Jyb3dfaW5kZXhgLgAAAAxzdXBwbHlfaW5kZXgAAAALAAAAf1RvdGFsIG91dHN0YW5kaW5nIFVTREMgZGVidCBhY3Jvc3MgYWxsIGFjdGl2ZSBwb3NpdGlvbnMgKGluIHN0cm9vcHMpLgpVcGRhdGVkIG9uIGV2ZXJ5IGJvcnJvdywgcmVwYXksIGFjY3J1YWwsIGFuZCBsaXF1aWRhdGlvbi4AAAAADnRvdGFsX2JvcnJvd2VkAAAAAAALAAAA+FN1bSBvZiBldmVyeSBsZW5kZXIncyBzY2FsZWQgYmFsYW5jZS4gQSBsZW5kZXIncyBVU0RDIHZhbHVlIGlzCmBzY2FsZWQgKiBzdXBwbHlfaW5kZXggLyBJTkRFWF9PTkVgLCBzbyBpbnRlcmVzdCByZWFjaGVzIGxlbmRlcnMgYnkKZ3Jvd2luZyBgc3VwcGx5X2luZGV4YCwgbmV2ZXIgYnkgdG91Y2hpbmcgYSBwZXItbGVuZGVyIGVudHJ5LiBVc2UKYHRvdGFsX3N1cHBseV9hc3NldHNgIGZvciB0aGUgcG9vbCdzIHN1cHBsaWVkIFVTREMuAAAAE3RvdGFsX3NjYWxlZF9zdXBwbHkAAAAACw==",
        "AAAAAgAAABpQb3NpdGlvbiBsaWZlY3ljbGUgc3RhdGVzLgAAAAAAAAAAAA5Qb3NpdGlvblN0YXR1cwAAAAAAAwAAAAAAAAAAAAAABkFjdGl2ZQAAAAAAAAAAAEpMb2FuIGZ1bGx5IHJlcGFpZDsgcHJvdG9jb2wgY28tc2lnbmF0dXJlIGZvciBCVEMgcmVsZWFzZSBoYXMgYmVlbiBlbWl0dGVkLgAAAAAABkNsb3NlZAAAAAAAAAAAAD5Qb3NpdGlvbiB3YXMgdW5kZXJjb2xsYXRlcmFsaXplZCBhbmQgbGlxdWlkYXRlZCBieSB0aGUga2VlcGVyLgAAAAAACkxpcXVpZGF0ZWQAAA==",
        "AAAAAQAAAEtBIGxlbmRlcidzIHN1cHBseSwgcHJvamVjdGVkIHRvIHRoZSBjdXJyZW50IGxlZGdlciAoYGdldF9zdXBwbHlfcG9zaXRpb25gKS4AAAAAAAAAAA5TdXBwbHlQb3NpdGlvbgAAAAAAAgAAAEBTY2FsZWQgdW5pdHMgdGhlIGxlbmRlciBob2xkcywgYXMgc3RvcmVkLiBVbmNoYW5nZWQgYnkgaW50ZXJlc3QuAAAABnNjYWxlZAAAAAAACwAAAGJUaGVpciBjdXJyZW50IHZhbHVlIGluIFVTREMgc3Ryb29wczoKYGZsb29yKHNjYWxlZCAqIHN1cHBseV9pbmRleCAvIDFlMTgpYCBhdCB0aGUgcHJvamVjdGVkIGluZGV4LgAAAAAABXZhbHVlAAAAAAAACw==",
        "AAAABQAAAEVFbWl0dGVkIHdoZW4gYSBwYXJ0aWFsIHJlcGF5bWVudCByZWR1Y2VzIGJ1dCBkb2VzIG5vdCBjbGVhciB0aGUgZGVidC4AAAAAAAAAAAAAClJlcGF5RXZlbnQAAAAAAAEAAAAFcmVwYXkAAAAAAAACAAAAAAAAAAR0eGlkAAAD7gAAACAAAAABAAAAAAAAAAt1c2RjX2Ftb3VudAAAAAALAAAAAAAAAAI=",
        "AAAABQAAADpFbWl0dGVkIHdoZW4gYSBib3Jyb3dlciBkcmF3cyBVU0RDIGFnYWluc3QgYSBCVEMgcG9zaXRpb24uAAAAAAAAAAAAC0JvcnJvd0V2ZW50AAAAAAEAAAAGYm9ycm93AAAAAAADAAAAAAAAAAR0eGlkAAAD7gAAACAAAAABAAAAAAAAAAhib3Jyb3dlcgAAABMAAAAAAAAAAAAAAAt1c2RjX2Ftb3VudAAAAAALAAAAAAAAAAI=",
        "AAAABQAAAPxFbWl0dGVkIHdoZW4gYSBsZW5kZXIgc3VwcGxpZXMgVVNEQyB0byB0aGUgcG9vbC4KCkNsb3NlcyBhIGdhcCBub3RlZCBpbiBgZG9jcy9hcmNoaXRlY3R1cmUvY29udHJhY3QtbWlncmF0aW9uLXJ1bmJvb2subWRgOgp3aXRob3V0IHRoaXMgZXZlbnQsIGxlbmRlcnMgY291bGQgbm90IGJlIGVudW1lcmF0ZWQgb2ZmLWNoYWluIGF0IGFsbAooYGdldF9zdXBwbHlfYmFsYW5jZWAgcmVxdWlyZXMgYWxyZWFkeSBrbm93aW5nIHRoZSBhZGRyZXNzKS4AAAAAAAAAC1N1cHBseUV2ZW50AAAAAAEAAAAGc3VwcGx5AAAAAAAFAAAAAAAAAAhzdXBwbGllcgAAABMAAAABAAAAAAAAAAt1c2RjX2Ftb3VudAAAAAALAAAAAAAAAM1TY2FsZWQgdW5pdHMgbWludGVkIHRvIHRoZSBzdXBwbGllcjogYHVzZGNfYW1vdW50ICogSU5ERVhfT05FIC8gc3VwcGx5X2luZGV4YCwKcm91bmRlZCBkb3duLiBTdW1taW5nIHRoZW0gcGVyIHN1cHBsaWVyLCBtaW51cyB0aGUgd2l0aGRyYXduIG9uZXMsCnJlYnVpbGRzIGBnZXRfc3VwcGx5X2JhbGFuY2VgIHdpdGhvdXQgcmVhZGluZyB0aGUgY29udHJhY3QuAAAAAAAADXNjYWxlZF9hbW91bnQAAAAAAAALAAAAAAAAADlUaGUgc3VwcGx5IGluZGV4IHRoZSBhbW91bnQgd2FzIHNjYWxlZCBhdCwgYWZ0ZXIgYWNjcnVhbC4AAAAAAAAMc3VwcGx5X2luZGV4AAAACwAAAAAAAAA0VG90YWwgbGVuZGVyIGFzc2V0cyBhZnRlciB0aGUgc3VwcGx5LCBhdCB0aGF0IGluZGV4LgAAABN0b3RhbF9zdXBwbHlfYXNzZXRzAAAAAAsAAAAAAAAAAg==",
        "AAAABQAAADdFbWl0dGVkIHdoZW4gYSBCVEMgZGVwb3NpdCBpcyByZWdpc3RlcmVkIHZpYSBTUFYgcHJvb2YuAAAAAAAAAAAMRGVwb3NpdEV2ZW50AAAAAQAAAAdkZXBvc2l0AAAAAAMAAAAAAAAABHR4aWQAAAPuAAAAIAAAAAEAAAAAAAAADGJ0Y19zYXRvc2hpcwAAAAYAAAAAAAAAAAAAAA90aW1lbG9ja19oZWlnaHQAAAAABAAAAAAAAAAC",
        "AAAABQAAADNFbWl0dGVkIHdoZW4gYSBsZW5kZXIgd2l0aGRyYXdzIFVTREMgZnJvbSB0aGUgcG9vbC4AAAAAAAAAAA1XaXRoZHJhd0V2ZW50AAAAAAAAAQAAAAh3aXRoZHJhdwAAAAUAAAAAAAAACHN1cHBsaWVyAAAAEwAAAAEAAAAAAAAAC3VzZGNfYW1vdW50AAAAAAsAAAAAAAAAMFNjYWxlZCB1bml0cyBidXJuZWQgZnJvbSB0aGUgc3VwcGxpZXIncyBiYWxhbmNlLgAAAA1zY2FsZWRfYW1vdW50AAAAAAAACwAAAAAAAAA5VGhlIHN1cHBseSBpbmRleCB0aGUgYW1vdW50IHdhcyBzY2FsZWQgYXQsIGFmdGVyIGFjY3J1YWwuAAAAAAAADHN1cHBseV9pbmRleAAAAAsAAAAAAAAAOFRvdGFsIGxlbmRlciBhc3NldHMgYWZ0ZXIgdGhlIHdpdGhkcmF3YWwsIGF0IHRoYXQgaW5kZXguAAAAE3RvdGFsX3N1cHBseV9hc3NldHMAAAAACwAAAAAAAAAC",
        "AAAABQAAARhFbWl0dGVkIHdoZW4gYSBrZWVwZXIgbGlxdWlkYXRlcyBhbiB1bmRlcmNvbGxhdGVyYWxpemVkIHBvc2l0aW9uLgoKUmVjb3JkcyB0aGF0IHRoZSBkZWJ0IHdhcyByZXBhaWQgYW5kIHRoZSBrZWVwZXIgYm9udXMgcGFpZCBmcm9tIHRoZSByZXNlcnZlLiBJdCBtYWtlcyBubyBwcm9taXNlIGFib3V0IEJpdGNvaW46IHRoZQpjb2xsYXRlcmFsIHN0YXlzIHVuZGVyIHRoZSB1c2VyJ3Mgc2NyaXB0IGFuZCB0aGUgcHJvdG9jb2wgZG9lcyBub3QgbW92ZSBpdAooR0hTQS01cnhwLTdmOWctcjY2eCkuAAAAAAAAAA5MaXF1aWRhdGVFdmVudAAAAAAAAQAAAAlsaXF1aWRhdGUAAAAAAAADAAAAAAAAAAR0eGlkAAAD7gAAACAAAAABAAAAAAAAAAZrZWVwZXIAAAAAABMAAAAAAAAAQlVTREMgYm9udXMgcGFpZCB0byB0aGUga2VlcGVyIGZyb20gdGhlIHByb3RvY29sIHJlc2VydmUgKHN0cm9vcHMpLgAAAAAACmJvbnVzX3BhaWQAAAAAAAsAAAAAAAAAAg==",
        "AAAABQAAAQJFbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgdGhlIG9yYWNsZSBjb250cmFjdCBhZGRyZXNzLgpTaW5jZSBgZ2V0X2J0Y19wcmljZV9zdHJvb3BzYCBjYWxscyB0aGlzIGFkZHJlc3MgbGl2ZSBmb3IgZXZlcnkKcHJpY2UtZGVwZW5kZW50IG9wZXJhdGlvbiwgYSBjaGFuZ2UgaGVyZSBpcyBhIGNoYW5nZSBpbiByZWFsIGNvbGxhdGVyYWwKcHJpY2luZyBhbmQgc2hvdWxkIGJlIG9ic2VydmFibGUgb2ZmLWNoYWluIC0gc2VlIGBzZXRfb3JhY2xlYC4AAAAAAAAAAAAOT3JhY2xlU2V0RXZlbnQAAAAAAAEAAAAKb3JhY2xlX3NldAAAAAAAAgAAAAAAAAAFYWRtaW4AAAAAAAATAAAAAQAAAAAAAAAKbmV3X29yYWNsZQAAAAAAEwAAAAAAAAAC",
        "AAAABQAAAI9FbWl0dGVkIHdoZW4gdGhlIGFkbWluIHBhdXNlcyBvciB1bnBhdXNlcyBuZXcgZGVwb3NpdHMvYm9ycm93cy9zdXBwbHkuCkV4aXN0aW5nIHBvc2l0aW9ucyBhcmUgbmV2ZXIgYWZmZWN0ZWQgYnkgYSBwYXVzZSAtIHNlZSBgQ29uZmlnOjpwYXVzZWRgLgAAAAAAAAAADlBhdXNlZFNldEV2ZW50AAAAAAABAAAACnBhdXNlZF9zZXQAAAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAAAAAABnBhdXNlZAAAAAAAAQAAAAAAAAAC",
        "AAAABQAAALlFbWl0dGVkIHdoZW4gYSByZXBheW1lbnQgZnVsbHkgY2xlYXJzIHRoZSBvdXRzdGFuZGluZyBkZWJ0LgoKVGhlIFdyaXR6IGJhY2tlbmQgbW9uaXRvcnMgdGhpcyBldmVudCB0byBjby1zaWduIHRoZSBCaXRjb2luIHJlbGVhc2UKdHJhbnNhY3Rpb24gKHNwZW5kaW5nIHBhdGggQTogcHJvdG9jb2wga2V5ICsgdXNlciBrZXkpLgAAAAAAAAAAAAAOUmVwYXlGdWxsRXZlbnQAAAAAAAEAAAAKcmVwYXlfZnVsbAAAAAAAAwAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAQAAAAAAAAAHcmVwYXllcgAAAAATAAAAAAAAAAAAAAATcDJ3c2hfc2NyaXB0X3B1YmtleQAAAAAOAAAAAAAAAAI=",
        "AAAABQAAAGZFbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgdGhlIHJlbGF5ZXIgYWxsb3dlZCB0byBjYWxsCmBwdWJsaXNoX3JlbGVhc2VfcHNidGAgLSBzZWUgYHNldF9yZWxheWVyYC4AAAAAAAAAAAAPUmVsYXllclNldEV2ZW50AAAAAAEAAAALcmVsYXllcl9zZXQAAAAAAgAAAAAAAAAFYWRtaW4AAAAAAAATAAAAAQAAAAAAAAALbmV3X3JlbGF5ZXIAAAAAEwAAAAAAAAAC",
        "AAAABQAAAK5FbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgdGhlIHBlci11c2VyIGVudHJ5IHdpbmRvdy4gSXQgYXBwbGllcyB0bwplbnRyaWVzIHdyaXR0ZW4gb3IgdG91Y2hlZCBhZnRlciB0aGUgY2hhbmdlOyBleGlzdGluZyBUVExzIGFyZSBsZWZ0IGFzCnRoZXkgYXJlIC0gc2VlIGBzZXRfZW50cnlfdHRsYC4AAAAAAAAAAAAQRW50cnlUdGxTZXRFdmVudAAAAAEAAAANZW50cnlfdHRsX3NldAAAAAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAAAAAAEWVudHJ5X3R0bF9sZWRnZXJzAAAAAAAABAAAAAAAAAAC",
        "AAAABQAAAFpFbWl0dGVkIHdoZW4gdGhlIGFkbWluIHNldHMsIGNoYW5nZXMgb3IgY2xlYXJzIChgTm9uZWApIHRoZSBndWFyZGlhbiAtCnNlZSBgc2V0X2d1YXJkaWFuYC4AAAAAAAAAAAAQR3VhcmRpYW5TZXRFdmVudAAAAAEAAAAMZ3VhcmRpYW5fc2V0AAAAAgAAAAAAAAAFYWRtaW4AAAAAAAATAAAAAQAAAAAAAAAIZ3VhcmRpYW4AAAPoAAAAEwAAAAAAAAAC",
        "AAAABQAAAJRFbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgaG93IG9sZCB0aGUgYGJpdGNvaW4tc3B2YCB0aXAgbWF5IGJlLCBpbgpzZWNvbmRzLCBmb3IgYGJvcnJvd2AgYW5kIGBsaXF1aWRhdGVgIHRvIHJlbHkgb24gaXQgLSBzZWUgYHNldF9tYXhfdGlwX2FnZWAuAAAAAAAAABFNYXhUaXBBZ2VTZXRFdmVudAAAAAAAAAEAAAAPbWF4X3RpcF9hZ2Vfc2V0AAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAAAAAAEG1heF90aXBfYWdlX3NlY3MAAAAGAAAAAAAAAAI=",
        "AAAABQAAALRFbWl0dGVkIHdoZW4gdGhlIGd1YXJkaWFuIHBhdXNlcyB0aGUgcG9vbCAtIHNlZSBgZ3VhcmRpYW5fcGF1c2VgLiBPbmx5CmVtaXR0ZWQgd2hlbiB0aGUgY2FsbCBhY3R1YWxseSBwYXVzZWQgaXQ6IGEgY2FsbCBvbiBhbiBhbHJlYWR5IHBhdXNlZApwb29sIGNoYW5nZXMgbm90aGluZyBhbmQgZW1pdHMgbm90aGluZy4AAAAAAAAAE0d1YXJkaWFuUGF1c2VkRXZlbnQAAAAAAQAAAA9ndWFyZGlhbl9wYXVzZWQAAAAAAQAAAAAAAAAIZ3VhcmRpYW4AAAATAAAAAQAAAAI=",
        "AAAABQAAAGpFbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgdGhlIGBiaXRjb2luLXNwdmAgY29udHJhY3QgdGhhdCB2ZXJpZmllcwpkZXBvc2l0cyAtIHNlZSBgc2V0X3Nwdl9jb250cmFjdGAuAAAAAAAAAAAAE1NwdkNvbnRyYWN0U2V0RXZlbnQAAAAAAQAAABBzcHZfY29udHJhY3Rfc2V0AAAAAgAAAAAAAAAFYWRtaW4AAAAAAAATAAAAAQAAAAAAAAAQbmV3X3Nwdl9jb250cmFjdAAAABMAAAAAAAAAAg==",
        "AAAABQAAAGNFbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgdGhlIGNhcCBvbiB0b3RhbCBvdXRzdGFuZGluZyBib3Jyb3dzIC0gc2VlCmBzZXRfbWF4X3RvdGFsX2JvcnJvd2VkYC4AAAAAAAAAABhNYXhUb3RhbEJvcnJvd2VkU2V0RXZlbnQAAAABAAAAFm1heF90b3RhbF9ib3Jyb3dlZF9zZXQAAAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAAAAAAEm1heF90b3RhbF9ib3Jyb3dlZAAAAAAACwAAAAAAAAAC",
        "AAAABQAAAI1FbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgaG93IG1hbnkgQml0Y29pbiBibG9ja3MgYSBib3Jyb3cgbXVzdApsZWF2ZSBiZWZvcmUgdGhlIHBvc2l0aW9uJ3MgdGltZWxvY2sgLSBzZWUgYHNldF9ib3Jyb3dfdGltZWxvY2tfbWFyZ2luYC4AAAAAAAAAAAAAHEJvcnJvd1RpbWVsb2NrTWFyZ2luU2V0RXZlbnQAAAABAAAAGmJvcnJvd190aW1lbG9ja19tYXJnaW5fc2V0AAAAAAACAAAAAAAAAAVhZG1pbgAAAAAAABMAAAABAAAAAAAAAB1ib3Jyb3dfdGltZWxvY2tfbWFyZ2luX2Jsb2NrcwAAAAAAAAQAAAAAAAAAAg==" ]),
      options
    )
  }
  public readonly fromJSON = {
    repay: this.txFromJSON<Result<void>>,
        borrow: this.txFromJSON<Result<void>>,
        deposit: this.txFromJSON<Result<Buffer>>,
        liquidate: this.txFromJSON<Result<void>>,
        set_keeper: this.txFromJSON<Result<void>>,
        set_oracle: this.txFromJSON<Result<void>>,
        set_paused: this.txFromJSON<Result<void>>,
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
        keeper_heartbeat: this.txFromJSON<Result<void>>,
        set_spv_contract: this.txFromJSON<Result<void>>,
        get_borrow_rate_bp: this.txFromJSON<i128>,
        get_protocol_state: this.txFromJSON<ProtocolState>,
        get_supply_balance: this.txFromJSON<i128>,
        get_supply_rate_bp: this.txFromJSON<i128>,
        get_health_ratio_bp: this.txFromJSON<Result<i128>>,
        get_supply_position: this.txFromJSON<SupplyPosition>,
        publish_release_psbt: this.txFromJSON<Result<void>>,
        refresh_position_ttl: this.txFromJSON<boolean>,
        refresh_protocol_ttl: this.txFromJSON<null>,
        set_max_total_borrowed: this.txFromJSON<Result<void>>,
        set_keeper_stale_window: this.txFromJSON<Result<void>>,
        refresh_release_psbt_ttl: this.txFromJSON<boolean>,
        get_borrow_timelock_margin: this.txFromJSON<Result<u32>>,
        refresh_supply_balance_ttl: this.txFromJSON<boolean>,
        set_borrow_timelock_margin: this.txFromJSON<Result<void>>
  }
}