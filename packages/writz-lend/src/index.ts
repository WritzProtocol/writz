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
   * Caller is not the admin.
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
  36: {message:"InvalidBorrowAmount"}
}


/**
 * Protocol configuration, set at initialization. Most fields are fixed for
 * the contract's lifetime; `keeper`, `relayer`, `keeper_stale_after_secs`,
 * `borrow_timelock_margin_blocks`, `max_tip_age_secs` and `paused` are
 * admin-mutable via their own setters - see `lib.rs`.
 * 
 * Stored under `DataKey::Config` in persistent storage.
 */
export interface Config {
  /**
 * Admin address - can update the keeper address.
 */
admin: string;
  /**
 * Bitcoin blocks a borrow must leave between the `bitcoin-spv` tip and
 * the position's timelock height (4,320, about 30 days, by default;
 * never lower). Admin-mutable via `set_borrow_timelock_margin`.
 */
borrow_timelock_margin_blocks: u32;
  /**
 * How long each per-user entry (`Position`, supply balance, release
 * PSBT) is kept live, in ledgers, from when it is written or last topped
 * up. Set at deployment: 3,110,400 (180 days) on mainnet, short where
 * rent is priced high.
 */
entry_ttl_ledgers: u32;
  /**
 * Trusted keeper address for Phase 1 liquidations.
 */
keeper: string;
  /**
 * Seconds of keeper inactivity after which liquidation opens to any
 * caller, not just `keeper` (default: 86_400 = 24h). This is a
 * liveness/censorship fallback, not a privacy mechanism (this contract
 * has no ZK privacy).
 */
keeper_stale_after_secs: u64;
  /**
 * Bonus the liquidator earns expressed as additional BTC % (1_000 = 10%).
 */
liquidation_bonus_bp: u32;
  /**
 * Health ratio below which a position can be liquidated (12_000 = 120%).
 */
liquidation_threshold_bp: u32;
  /**
 * Oldest the `bitcoin-spv` tip header may be, in seconds of ledger
 * time, for `borrow` and `liquidate` to measure a timelock against it
 * (6 hours by default). Admin-mutable via `set_max_tip_age`.
 */
max_tip_age_secs: u64;
  /**
 * Ceiling on total USDC the pool may have borrowed out, in stroops. A
 * cap bounds how much bad debt a price crash can leave behind when
 * liquidation cannot release BTC (GHSA-5rxp-7f9g-r66x, #193).
 */
max_total_borrowed: i128;
  /**
 * Minimum collateral ratio in basis points (15_000 = 150%).
 */
min_collateral_ratio_bp: u32;
  /**
 * Minimum SPV confirmation depth before a deposit is accepted, set at deployment (6 on mainnet).
 */
min_confirmations: u32;
  /**
 * Minimum BTC deposit in satoshis, set at deployment (100_000 = 0.001 BTC on mainnet).
 */
min_deposit_satoshis: u64;
  /**
 * Address of Reflector's external-prices SEP-40 BTC/USD oracle (see
 * docs/research/oracle-design.md). Pyth cross-check not yet wired -
 * single-source until it is.
 */
oracle: string;
  /**
 * When true, `deposit`/`borrow`/`supply_usdc` (new risk-taking actions)
 * are refused. `repay`/`withdraw_supply`/`liquidate`/`publish_release_psbt`
 * stay open so users can still exit - a pause is an emergency brake on
 * new exposure, not a freeze on existing positions. Admin-gated via
 * `set_paused`. See `docs/architecture/contract-migration-runbook.md`,
 * Track 2, for why this exists.
 */
paused: boolean;
  /**
 * The protocol's 33-byte compressed Bitcoin co-signing public key - the
 * key embedded in every Writz redeem script (path A). `deposit` derives
 * the expected scriptPubKey from it, so it is fixed for the contract's
 * lifetime; rotating it means deploying a new contract.
 */
protocol_pubkey: Buffer;
  /**
 * Address authorized to publish a co-signed release PSBT via
 * `publish_release_psbt` (the auto-cosign relayer watcher).
 */
relayer: string;
  /**
 * Address of the deployed `bitcoin-spv` Soroban contract.
 */
spv_contract: string;
  /**
 * Address of the USDC Stellar Asset Contract on this network.
 */
usdc_token: string;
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











/**
 * SEP-40 asset identifier. Field/variant shape must match Reflector's own
 * `Asset` enum exactly for XDR decoding to work - the Rust type name here
 * does not need to match, only the on-the-wire shape.
 */
export type Asset = {tag: "Stellar", values: readonly [string]} | {tag: "Other", values: readonly [string]};


/**
 * SEP-40 price record. Shape must match Reflector's own `PriceData` struct
 * exactly (same reasoning as `Asset` above).
 */
export interface PriceData {
  price: i128;
  timestamp: u64;
}

/**
 * Storage keys - each variant maps to an isolated persistent storage entry.
 * 
 * Using per-entry keying (not a single growing map) prevents unbounded
 * instance storage growth, which is the #1 Soroban vulnerability class
 * identified by the Stellar Audit Bank (CertiK, OtterSec, Zellic).
 */
export type DataKey = {tag: "Config", values: void} | {tag: "Protocol", values: void} | {tag: "Position", values: readonly [Buffer]} | {tag: "SupplyBalance", values: readonly [string]} | {tag: "ReleasePsbt", values: readonly [Buffer]};


/**
 * The tip of the most-work chain `bitcoin-spv` knows about.
 */
export interface BestTip {
  chainwork: u256;
  hash: Buffer;
  height: u32;
}


/**
 * A header accepted into `bitcoin-spv`, keyed by its block hash. Shared so
 * `writz-lend` can read the tip's timestamp (#212).
 */
export interface HeaderEntry {
  bits: u32;
  /**
 * Cumulative work since the checkpoint (the checkpoint itself is 0).
 */
chainwork: u256;
  height: u32;
  merkle_root: Buffer;
  /**
 * Timestamp of the first block of this header's difficulty period.
 */
period_start_time: u32;
  prev: Buffer;
  time: u32;
}


export interface SpvVerificationResult {
  /**
 * The hash (SHA256d) of the block that contains the transaction.
 */
block_hash: Buffer;
  /**
 * Bitcoin height of the block that contains the transaction.
 */
block_height: u32;
  /**
 * The block's depth below the best chain tip (the tip itself is 1).
 */
confirmations: u32;
  /**
 * The transaction identifier: SHA256d of the non-witness serialization.
 */
txid: Buffer;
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
   * `bitcoin-spv` tip, read from a tip header no older than
   * `max_tip_age_secs`. Otherwise it fails with `TimelockTooSoon`, or with
   * `StaleBitcoinTip` when the tip is missing or too old. This keeps the
   * borrower's unilateral exit at least the margin away from any loan.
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
   * `p2wsh_script_pubkey` and read the deposited satoshi amount.
   * 4. Creates a `Position` entry in persistent storage.
   * 
   * After this call succeeds the user can borrow USDC against the position.
   * 
   * # Parameters
   * - `depositor`          - Stellar address of the depositor (must authorize).
   * - `block_hash`         - Hash of the Bitcoin block holding the deposit; it must
   * already be stored and on the best chain in `bitcoin-spv`.
   * - `merkle_proof`       - Sibling hashes for the Merkle 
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
   * Construct and simulate a get_max_tip_age transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Oldest the `bitcoin-spv` tip header may be, in seconds, for `borrow`
   * and `liquidate` to rely on it.
   */
  get_max_tip_age: (options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a get_pool_totals transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Pool totals projected to the current ledger, in USDC stroops.
   */
  get_pool_totals: (options?: MethodOptions) => Promise<AssembledTransaction<PoolTotals>>

  /**
   * Construct and simulate a set_max_tip_age transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Sets how old the `bitcoin-spv` tip header may be, in seconds, for
   * `borrow` and `liquidate` to rely on it. Admin only; 1 to 48 hours.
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
   * Update the keeper address.  Admin only.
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
        "AAAAAAAAAwVCb3Jyb3cgVVNEQyBhZ2FpbnN0IGFuIGV4aXN0aW5nIEJUQyBkZXBvc2l0LgoKVGhlIHJlc3VsdGluZyBkZWJ0IG11c3Qga2VlcCB0aGUgcG9zaXRpb24ncyBjb2xsYXRlcmFsIHJhdGlvIGF0IG9yIGFib3ZlCmBtaW5fY29sbGF0ZXJhbF9yYXRpb19icGAgKDE1MCUpLiAgSW50ZXJlc3Qgc3RhcnRzIGFjY3J1aW5nIGltbWVkaWF0ZWx5LgoKT25seSB0aGUgZGVwb3NpdG9yIHdobyBjcmVhdGVkIHRoZSBwb3NpdGlvbiBjYW4gYm9ycm93IGFnYWluc3QgaXQuCgpFdmVyeSBib3Jyb3csIGluY2x1ZGluZyBhIHRvcC11cCBvZiBhbiBleGlzdGluZyBsb2FuLCBhbHNvIHJlcXVpcmVzCnRoZSBwb3NpdGlvbidzIHRpbWVsb2NrIGhlaWdodCBIIHRvIGJlIGF0IGxlYXN0CmBib3Jyb3dfdGltZWxvY2tfbWFyZ2luX2Jsb2Nrc2AgKDQsMzIwIGJ5IGRlZmF1bHQpIGFib3ZlIHRoZQpgYml0Y29pbi1zcHZgIHRpcCwgcmVhZCBmcm9tIGEgdGlwIGhlYWRlciBubyBvbGRlciB0aGFuCmBtYXhfdGlwX2FnZV9zZWNzYC4gT3RoZXJ3aXNlIGl0IGZhaWxzIHdpdGggYFRpbWVsb2NrVG9vU29vbmAsIG9yIHdpdGgKYFN0YWxlQml0Y29pblRpcGAgd2hlbiB0aGUgdGlwIGlzIG1pc3Npbmcgb3IgdG9vIG9sZC4gVGhpcyBrZWVwcyB0aGUKYm9ycm93ZXIncyB1bmlsYXRlcmFsIGV4aXQgYXQgbGVhc3QgdGhlIG1hcmdpbiBhd2F5IGZyb20gYW55IGxvYW4uCgpBIHplcm8gb3IgbmVnYXRpdmUgYHVzZGNfYW1vdW50YCBpcyByZWZ1c2VkIHdpdGggYEludmFsaWRCb3Jyb3dBbW91bnRgLgAAAAAAAAZib3Jyb3cAAAAAAAMAAAAAAAAACGJvcnJvd2VyAAAAEwAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAAAAAAt1c2RjX2Ftb3VudAAAAAALAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAABABSZWdpc3RlciBhIEJUQyBkZXBvc2l0IGJ5IHN1Ym1pdHRpbmcgYW4gU1BWIHByb29mLgoKVGhlIGNvbnRyYWN0OgoxLiBSZWJ1aWxkcyB0aGUgV3JpdHogcmVkZWVtIHNjcmlwdCBmcm9tIHRoZSBjb25maWd1cmVkIHByb3RvY29sIGtleSwKYHVzZXJfcHVia2V5YCBhbmQgYHRpbWVsb2NrX2hlaWdodGAsIGFuZCByZXF1aXJlcwpgcDJ3c2hfc2NyaXB0X3B1YmtleWAgdG8gYmUgZXhhY3RseSBpdHMgUDJXU0ggLSBzbyB0aGUgY29sbGF0ZXJhbCBpcwpwcm92YWJseSBsb2NrZWQgdW5kZXIgdGhlIHByb3RvY29sJ3MgY28tc2lnbmluZyBrZXkuCjIuIENhbGxzIHRoZSBgYml0Y29pbi1zcHZgIGNvbnRyYWN0IHRvIHZlcmlmeSB0aGUgdHJhbnNhY3Rpb24gaW5jbHVzaW9uLAphbmQgcmVxdWlyZXMgdGhlIHRpbWVsb2NrIHRvIGxpZSAxLDAwOC4uPTEwNSwwMDAgYmxvY2tzIGFib3ZlIHRoZQpibG9jayB0aGF0IGNvbmZpcm1lZCB0aGUgZGVwb3NpdC4KMy4gUGFyc2VzIHRoZSByYXcgdHJhbnNhY3Rpb24gb24tY2hhaW4gdG8gZmluZCB0aGUgUDJXU0ggb3V0cHV0IG1hdGNoaW5nCmBwMndzaF9zY3JpcHRfcHVia2V5YCBhbmQgcmVhZCB0aGUgZGVwb3NpdGVkIHNhdG9zaGkgYW1vdW50Lgo0LiBDcmVhdGVzIGEgYFBvc2l0aW9uYCBlbnRyeSBpbiBwZXJzaXN0ZW50IHN0b3JhZ2UuCgpBZnRlciB0aGlzIGNhbGwgc3VjY2VlZHMgdGhlIHVzZXIgY2FuIGJvcnJvdyBVU0RDIGFnYWluc3QgdGhlIHBvc2l0aW9uLgoKIyBQYXJhbWV0ZXJzCi0gYGRlcG9zaXRvcmAgICAgICAgICAgLSBTdGVsbGFyIGFkZHJlc3Mgb2YgdGhlIGRlcG9zaXRvciAobXVzdCBhdXRob3JpemUpLgotIGBibG9ja19oYXNoYCAgICAgICAgIC0gSGFzaCBvZiB0aGUgQml0Y29pbiBibG9jayBob2xkaW5nIHRoZSBkZXBvc2l0OyBpdCBtdXN0CmFscmVhZHkgYmUgc3RvcmVkIGFuZCBvbiB0aGUgYmVzdCBjaGFpbiBpbiBgYml0Y29pbi1zcHZgLgotIGBtZXJrbGVfcHJvb2ZgICAgICAgIC0gU2libGluZyBoYXNoZXMgZm9yIHRoZSBNZXJrbGUgAAAAB2RlcG9zaXQAAAAACQAAAAAAAAAJZGVwb3NpdG9yAAAAAAAAEwAAAAAAAAAKYmxvY2tfaGFzaAAAAAAD7gAAACAAAAAAAAAADG1lcmtsZV9wcm9vZgAAA+oAAAPuAAAAIAAAAAAAAAAIdHhfaW5kZXgAAAAEAAAAAAAAAAZyYXdfdHgAAAAAAA4AAAAAAAAAE3Ayd3NoX3NjcmlwdF9wdWJrZXkAAAAADgAAAAAAAAAPdGltZWxvY2tfaGVpZ2h0AAAAAAQAAAAAAAAAC3VzZXJfcHVia2V5AAAAA+4AAAAhAAAAAAAAAAdrZXlfc2lnAAAAA+4AAABBAAAAAQAAA+kAAAPuAAAAIAAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAABABMaXF1aWRhdGUgYW4gdW5kZXJjb2xsYXRlcmFsaXplZCBwb3NpdGlvbi4KClBoYXNlIDE6IG9ubHkgdGhlIGF1dGhvcml6ZWQgYGtlZXBlcmAgbWF5IGNhbGwgdGhpcyAtICp1bmxlc3MqIHRoZQprZWVwZXIgaGFzIGdvbmUgc3RhbGUgKG5vIHN1Y2Nlc3NmdWwgbGlxdWlkYXRpb24gb3IgZXhwbGljaXQKYGtlZXBlcl9oZWFydGJlYXRgIGluIGBjb25maWcua2VlcGVyX3N0YWxlX2FmdGVyX3NlY3NgLCBkZWZhdWx0IDI0aCksCmluIHdoaWNoIGNhc2UgYW55IGNhbGxlciB3aXRoIGEgZ2VudWluZWx5IHVuZGVyY29sbGF0ZXJhbGl6ZWQKcG9zaXRpb24gbWF5IGxpcXVpZGF0ZSBpdC4gVGhpcyBpcyBhIGxpdmVuZXNzL2NlbnNvcnNoaXAKZmFsbGJhY2ssIG5vdCBhIHByaXZhY3kgbWVjaGFuaXNtIC0gYHdyaXR6LWxlbmRgIHBvc2l0aW9ucyBhcmUKYWxyZWFkeSBwbGFpbnRleHQuIFNhZmV0eSBpcyB1bmFmZmVjdGVkIGJ5IHdobyBjYWxsczogdGhlCnVuZGVyY29sbGF0ZXJhbGl6YXRpb24gY2hlY2sgYmVsb3cgaXMgaW5kZXBlbmRlbnQgb2YgY2FsbGVyIGlkZW50aXR5LgoKVGhlIGNhbGxlciBtdXN0IGhhdmUgcHJlLWFwcHJvdmVkIGEgVVNEQyB0cmFuc2ZlciBvZiBhdCBsZWFzdApgcG9zLnVzZGNfZGVidGAgKGFmdGVyIGFjY3J1YWwpIHRvIHRoaXMgY29udHJhY3QuCgpPbiBzdWNjZXNzOgotIFRoZSBjYWxsZXIncyBVU0RDIGNvdmVycyB0aGUgb3V0c3RhbmRpbmcgZGVidC4KLSBUaGUgcG9zaXRpb24gaXMgbWFya2VkIGBMaXF1aWRhdGVkYC4KLSBBIGBsaXF1aWRhdGVgIGV2ZW50IGlzIGVtaXR0ZWQgd2l0aCB0aGUgcG9zaXRpb24gdHhpZCBhbmQgdGhlCmNhbGxlcidzIGFkZHJlc3MuIEl0IGRvZXMgbm90IHJlbGVhc2UgYW55IEJpdGNvaW46IHRoZSBjb2xsYXRlcmFsCnN0YXlzIHVuZGVyIHRoZSB1c2VyJ3Mgc2NyaXB0IChHSFNBLTVyeHAtN2Y5Zy1yNjZ4KS4KLSBJZiB0aGUgY2FsbGVyIGlzIHRoZSBkZXNpZ25hdGVkIGtlZXBlciwgYGxhc3Rfa2VlcGVyX2hlYXJ0YmVhdGAgaXMKcmVmcmVzAAAACWxpcXVpZGF0ZQAAAAAAAAIAAAAAAAAABmtlZXBlcgAAAAAAEwAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAAAAAAAKc2V0X2tlZXBlcgAAAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAApuZXdfa2VlcGVyAAAAAAATAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAArJVcGRhdGVzIHRoZSBvcmFjbGUgY29udHJhY3QgYWRkcmVzcyB1c2VkIGZvciBCVEMvVVNEIHByaWNpbmcuIEFkbWluIG9ubHkuCgpBcyBvZiAyMDI2LTA5LTE3LCBgb3JhY2xlOjpnZXRfYnRjX3ByaWNlX3N0cm9vcHNgIGNhbGxzIHRoaXMgYWRkcmVzcwpsaXZlIHZpYSBSZWZsZWN0b3IncyBTRVAtNDAgaW50ZXJmYWNlIChgbGFzdHByaWNlYC9gZGVjaW1hbHNgKSAtIGl0IGlzCm5vIGxvbmdlciBhIHN0dWIsIGFuZCBjaGFuZ2luZyB0aGlzIGFkZHJlc3MgY2hhbmdlcyByZWFsIHByaWNpbmcKaW1tZWRpYXRlbHksIGluY2x1ZGluZyBmb3IgYW55IGBib3Jyb3dgL2BsaXF1aWRhdGVgLwpgZ2V0X2hlYWx0aF9yYXRpb19icGAgY2FsbCBhbHJlYWR5IGluIGZsaWdodCBpbiB0aGUgc2FtZSBsZWRnZXIuClBvaW50IHRoaXMgYXQgYSBjb250cmFjdCB0aGF0IGRvZXMgbm90IGdlbnVpbmVseSBzcGVhayBSZWZsZWN0b3IncwpgbGFzdHByaWNlYC9gZGVjaW1hbHNgIHNoYXBlIGFuZCBwcmljZS1kZXBlbmRlbnQgY2FsbHMgdHJhcCB3aXRoIGEKaG9zdCBlcnJvciAob3IgcmV0dXJuIGBPcmFjbGVQcmljZVVuYXZhaWxhYmxlYCBpZiB0aGUgY29udHJhY3QKZXhpc3RzIGJ1dCByZXBvcnRzIG5vIHByaWNlKSAtIGJvdGggZmFpbCBjbG9zZWQsIG5laXRoZXIgc2lsZW50bHkKbWlzcHJpY2luZyAtIHNlZSBgb3JhY2xlLnJzYC4AAAAAAApzZXRfb3JhY2xlAAAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAACm5ld19vcmFjbGUAAAAAABMAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAWJQYXVzZXMgb3IgdW5wYXVzZXMgbmV3IGRlcG9zaXRzL2JvcnJvd3MvVVNEQyBzdXBwbHkuIEFkbWluIG9ubHkuCgpBIHBhdXNlIG5ldmVyIGFmZmVjdHMgZXhpc3RpbmcgcG9zaXRpb25zOiBgcmVwYXlgLCBgd2l0aGRyYXdfc3VwcGx5YCwKYGxpcXVpZGF0ZWAsIGFuZCBgcHVibGlzaF9yZWxlYXNlX3BzYnRgIGFsbCBpZ25vcmUgYENvbmZpZzo6cGF1c2VkYCBieQpkZXNpZ24sIHNvIHVzZXJzIGNhbiBhbHdheXMgZXhpdC4gVGhpcyBpcyBhbiBlbWVyZ2VuY3kgYnJha2Ugb24gbmV3CmV4cG9zdXJlLCBub3QgYSBmcmVlemUgLSBzZWUgYGRvY3MvYXJjaGl0ZWN0dXJlL2NvbnRyYWN0LW1pZ3JhdGlvbi1ydW5ib29rLm1kYC4AAAAAAApzZXRfcGF1c2VkAAAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAABnBhdXNlZAAAAAAAAQAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAFJVcGRhdGVzIHRoZSByZWxheWVyIGFkZHJlc3MgYXV0aG9yaXplZCB0byBjYWxsIGBwdWJsaXNoX3JlbGVhc2VfcHNidGAuCkFkbWluIG9ubHkuAAAAAAALc2V0X3JlbGF5ZXIAAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAAtuZXdfcmVsYXllcgAAAAATAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAALhMZW5kZXIgc3VwcGxpZXMgVVNEQyB0byB0aGUgcG9vbCwgbWFraW5nIGl0IGF2YWlsYWJsZSBmb3IgYm9ycm93aW5nLgpUaGUgZGVwb3NpdCBpcyBzdG9yZWQgYXMgc2NhbGVkIHVuaXRzLCBzbyB0aGUgbGVuZGVyJ3MgYmFsYW5jZSBncm93cwp3aXRoIGBzdXBwbHlfaW5kZXhgIGFzIGJvcnJvd2VycyBwYXkgaW50ZXJlc3QuAAAAC3N1cHBseV91c2RjAAAAAAIAAAAAAAAACHN1cHBsaWVyAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAXdSZXR1cm5zIHRoZSBwb3NpdGlvbiBmb3IgdGhlIGdpdmVuIEJpdGNvaW4gdHhpZCwgb3IgYE5vbmVgLgoKQW4gYEFjdGl2ZWAgcG9zaXRpb24gY29tZXMgYmFjayB3aXRoIGludGVyZXN0IGFjY3J1ZWQgdG8gdGhlIGN1cnJlbnQKbGVkZ2VyLCBhcyB0aGUgbmV4dCB3cml0ZSB3b3VsZCBjb21wdXRlIGl0OiBgdXNkY19kZWJ0YCBpbmNsdWRlcyBpdCwKYW5kIGBkZWJ0X2luZGV4YCBhbmQgYGxhc3RfdXBkYXRlX2xlZGdlcmAgYXJlIHRoZSBwcm9qZWN0ZWQgYm9ycm93CmluZGV4IGFuZCB0aGUgY3VycmVudCBsZWRnZXIuIE5vdGhpbmcgaXMgd3JpdHRlbi4gYENsb3NlZGAgYW5kCmBMaXF1aWRhdGVkYCBwb3NpdGlvbnMgYXJlIHJldHVybmVkIGFzIHN0b3JlZC4AAAAADGdldF9wb3NpdGlvbgAAAAEAAAAAAAAABHR4aWQAAAPuAAAAIAAAAAEAAAPoAAAH0AAAAAhQb3NpdGlvbg==",
        "AAAAAAAABABSdW5zIGV4YWN0bHkgb25jZSwgYXRvbWljYWxseSwgYXMgcGFydCBvZiBkZXBsb3ltZW50IChgX19jb25zdHJ1Y3RvcmApOgpubyBzZXBhcmF0ZSBpbml0aWFsaXplIHRyYW5zYWN0aW9uIGV4aXN0cyBmb3IgYW55b25lIHRvIGZyb250LXJ1bgooR0hTQS00MjJtLWY3M3gtZmg1OCkuCgojIFBhcmFtZXRlcnMKLSBgYWRtaW5gICAgICAgICAgIC0gQWRkcmVzcyB0aGF0IGNhbiB1cGRhdGUgdGhlIGtlZXBlci4KLSBgc3B2X2NvbnRyYWN0YCAgIC0gRGVwbG95ZWQgYGJpdGNvaW4tc3B2YCBTb3JvYmFuIGNvbnRyYWN0IGFkZHJlc3MuCi0gYHVzZGNfdG9rZW5gICAgICAtIFVTREMgU3RlbGxhciBBc3NldCBDb250cmFjdCBhZGRyZXNzLgotIGBvcmFjbGVgICAgICAgICAgLSBSZWZsZWN0b3IncyBleHRlcm5hbC1wcmljZXMgU0VQLTQwIG9yYWNsZSBhZGRyZXNzCihzZWUgZG9jcy9yZXNlYXJjaC9vcmFjbGUtZGVzaWduLm1kKS4gUHl0aApjcm9zcy1jaGVjayBub3QgeWV0IHdpcmVkIC0gc2luZ2xlLXNvdXJjZSB1bnRpbAppdCBpcy4KLSBga2VlcGVyYCAgICAgICAgIC0gVHJ1c3RlZCBsaXF1aWRhdGlvbiBrZWVwZXIgKFBoYXNlIDEpLgotIGByZWxheWVyYCAgICAgICAgLSBBdXRvLWNvc2lnbiByZWxheWVyIHdhdGNoZXIgYWRkcmVzcy4KLSBgcHJvdG9jb2xfcHVia2V5YC0gVGhlIHByb3RvY29sJ3MgMzMtYnl0ZSBjb21wcmVzc2VkIEJpdGNvaW4KY28tc2lnbmluZyBrZXk7IGV2ZXJ5IGRlcG9zaXQgbXVzdCBiZSBsb2NrZWQKdW5kZXIgYSBzY3JpcHQgdGhhdCBjb250YWlucyBpdC4KLSBgbWluX2NvbmZpcm1hdGlvbnNgIC0gQml0Y29pbiBjb25maXJtYXRpb25zIGEgZGVwb3NpdCBuZWVkcyBiZWZvcmUKYGJpdGNvaW4tc3B2YCBhY2NlcHRzIGl0ICg2IG9uIG1haW5uZXQpLgoxLi49YE1BWF9NSU5fQ09ORklSTUFUSU9OU2AuCi0gYG1pbl9kZXBvc2l0X3NhdG9zaGlzYCAtIFNtYWxsZXN0IGRlcG9zaXQgb3V0cHV0IGFjY2VwdGVkICgxMDAsMDAwCm9uIG1haW5uZXQpLiBBdCBsZWFzdCBgTUlOX0RFAAAADV9fY29uc3RydWN0b3IAAAAAAAAKAAAAAAAAAAVhZG1pbgAAAAAAABMAAAAAAAAADHNwdl9jb250cmFjdAAAABMAAAAAAAAACnVzZGNfdG9rZW4AAAAAABMAAAAAAAAABm9yYWNsZQAAAAAAEwAAAAAAAAAGa2VlcGVyAAAAAAATAAAAAAAAAAdyZWxheWVyAAAAABMAAAAAAAAAD3Byb3RvY29sX3B1YmtleQAAAAPuAAAAIQAAAAAAAAARbWluX2NvbmZpcm1hdGlvbnMAAAAAAAAEAAAAAAAAABRtaW5fZGVwb3NpdF9zYXRvc2hpcwAAAAYAAAAAAAAAEWVudHJ5X3R0bF9sZWRnZXJzAAAAAAAABAAAAAA=",
        "AAAAAAAAAfxTZXRzIGhvdyBsb25nIHBlci11c2VyIGVudHJpZXMgKHBvc2l0aW9ucywgc3VwcGx5IGJhbGFuY2VzLCByZWxlYXNlClBTQlRzKSBhcmUga2VwdCBsaXZlLCBpbiBsZWRnZXJzLiBBZG1pbiBvbmx5LiBTYW1lIGJvdW5kcyBhcyB0aGUKY29uc3RydWN0b3IncyBgZW50cnlfdHRsX2xlZGdlcnNgLgoKUmVudCBpcyBwcmljZWQgYXQgdGhlIGxlZGdlciB0aGF0IGNyZWF0ZXMgb3IgZXh0ZW5kcyBhbiBlbnRyeSwgYW5kIG9uCmEgbmV0d29yayB3aG9zZSBsaXZlIHN0YXRlIGlzIGFib3ZlIGl0cyB0YXJnZXQgc2l6ZSB0aGF0IHByaWNlIG1vdmVzCmJ5IHRoZSBob3VyOyB0aGlzIGxldHMgdGhlIHdpbmRvdyBmb2xsb3cgaXQgd2l0aG91dCBhIHJlZGVwbG95LiBJdAphcHBsaWVzIHRvIGVudHJpZXMgd3JpdHRlbiBvciB0b3VjaGVkIGFmdGVyIHRoZSBjaGFuZ2Ugb25seTogYW4KZXhpc3RpbmcgZW50cnkga2VlcHMgaXRzIFRUTCB1bnRpbCBhIGNhbGwgdG9wcyBpdCB1cCBvciByZWZyZXNoZXMgaXQuAAAADXNldF9lbnRyeV90dGwAAAAAAAACAAAAAAAAAAZjYWxsZXIAAAAAABMAAAAAAAAAEWVudHJ5X3R0bF9sZWRnZXJzAAAAAAAABAAAAAEAAAPpAAAAAgAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAAGNPbGRlc3QgdGhlIGBiaXRjb2luLXNwdmAgdGlwIGhlYWRlciBtYXkgYmUsIGluIHNlY29uZHMsIGZvciBgYm9ycm93YAphbmQgYGxpcXVpZGF0ZWAgdG8gcmVseSBvbiBpdC4AAAAAD2dldF9tYXhfdGlwX2FnZQAAAAAAAAAAAQAAA+kAAAAGAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAD1Qb29sIHRvdGFscyBwcm9qZWN0ZWQgdG8gdGhlIGN1cnJlbnQgbGVkZ2VyLCBpbiBVU0RDIHN0cm9vcHMuAAAAAAAAD2dldF9wb29sX3RvdGFscwAAAAAAAAAAAQAAB9AAAAAKUG9vbFRvdGFscwAA",
        "AAAAAAAAAIRTZXRzIGhvdyBvbGQgdGhlIGBiaXRjb2luLXNwdmAgdGlwIGhlYWRlciBtYXkgYmUsIGluIHNlY29uZHMsIGZvcgpgYm9ycm93YCBhbmQgYGxpcXVpZGF0ZWAgdG8gcmVseSBvbiBpdC4gQWRtaW4gb25seTsgMSB0byA0OCBob3Vycy4AAAAPc2V0X21heF90aXBfYWdlAAAAAAIAAAAAAAAABmNhbGxlcgAAAAAAEwAAAAAAAAAEc2VjcwAAAAYAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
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
        "AAAAAAAAAWBQdWJsaXNoZXMgYSBjby1zaWduZWQgUGF0aCBBIHJlbGVhc2UgUFNCVCBmb3IgYSByZXBhaWQgcG9zaXRpb24uCgpDYWxsZWQgYnkgdGhlIHJlbGF5ZXIgd2F0Y2hlciBpbW1lZGlhdGVseSBhZnRlciBpdCBkZXRlY3RzIGEKYFJlcGF5RnVsbEV2ZW50YCwgYnVpbGRzIHRoZSByZWxlYXNlIHRyYW5zYWN0aW9uLCBhbmQgY28tc2lnbnMgaXQuClN0b3JpbmcgdGhlIFBTQlQKb24tY2hhaW4gKHJhdGhlciB0aGFuIGUuZy4gSVBGUykgbWVhbnMgdGhlIHVzZXIgY2FuIHJldHJpZXZlIGFuZApicm9hZGNhc3QgaXQgZXZlbiBpZiB0aGUgZW50aXJlIFdyaXR6IG9mZi1jaGFpbiBzdGFjayBpcyBkb3duLgpSZWxheWVyIG9ubHkuAAAAFHB1Ymxpc2hfcmVsZWFzZV9wc2J0AAAAAwAAAAAAAAAHcmVsYXllcgAAAAATAAAAAAAAAAR0eGlkAAAD7gAAACAAAAAAAAAABHBzYnQAAAAOAAAAAQAAA+kAAAACAAAH0AAAAA5Xcml0ekxlbmRFcnJvcgAA",
        "AAAAAAAAAaRFeHRlbmQgdGhlIFRUTCBvZiBhIHBvc2l0aW9uIGVudHJ5IHRvIHRoZSBmdWxsIGBlbnRyeV90dGxfbGVkZ2Vyc2AKd2luZG93ICgxODAgZGF5cyBvbiBtYWlubmV0KS4KCkEgcG9zaXRpb24gcGFzdCBpdHMgd2luZG93IGlzIGFyY2hpdmVkLCBub3QgZGVsZXRlZDogdGhlIGR1cGxpY2F0ZQpndWFyZCBzdGlsbCBob2xkcyBhbmQgdGhlIGVudHJ5IGlzIHJlc3RvcmVkLCB1bmNoYW5nZWQsIGJlZm9yZSBhbnkKY2FsbCBjYW4gcmVhZCBpdC4gUmVzdG9yaW5nIGNvc3RzIHRoZSBjYWxsZXIgcmVudCwgc28gdGhlIGtlZXBlciBvcgpib3Jyb3dlciBzaG91bGQgY2FsbCB0aGlzIGJlZm9yZSBhbiBvcGVuIGxvYW4ncyB3aW5kb3cgcnVucyBvdXQuClJldHVybnMgZmFsc2UgaWYgbm8gcG9zaXRpb24gZXhpc3RzIGZvciB0aGUgZ2l2ZW4gdHhpZC4AAAAUcmVmcmVzaF9wb3NpdGlvbl90dGwAAAABAAAAAAAAAAR0eGlkAAAD7gAAACAAAAABAAAAAQ==",
        "AAAAAAAAAI1FeHRlbmQgdGhlIFRUTCBvZiB0aGUgZ2xvYmFsIHByb3RvY29sIGFjY291bnRpbmcgZW50cnksIHRoZQpjb25maWd1cmF0aW9uLCBhbmQgdGhlIGNvbnRyYWN0IGluc3RhbmNlIGFuZCBjb2RlIHRvIHRoZWlyIGZ1bGwKd2luZG93ICg5MCBkYXlzKS4AAAAAAAAUcmVmcmVzaF9wcm90b2NvbF90dGwAAAAAAAAAAA==",
        "AAAAAAAAACdVcGRhdGUgdGhlIGtlZXBlciBhZGRyZXNzLiAgQWRtaW4gb25seS4AAAAAFnNldF9tYXhfdG90YWxfYm9ycm93ZWQAAAAAAAIAAAAAAAAABmNhbGxlcgAAAAAAEwAAAAAAAAADbWF4AAAAAAsAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAGJVcGRhdGVzIGhvdyBtYW55IHNlY29uZHMgb2Yga2VlcGVyIGluYWN0aXZpdHkgYmVmb3JlIGxpcXVpZGF0aW9uCm9wZW5zIHRvIGFueSBjYWxsZXIuICBBZG1pbiBvbmx5LgAAAAAAF3NldF9rZWVwZXJfc3RhbGVfd2luZG93AAAAAAIAAAAAAAAABmNhbGxlcgAAAAAAEwAAAAAAAAAEc2VjcwAAAAYAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAAAAAAAaNFeHRlbmQgdGhlIFRUTCBvZiBhIHB1Ymxpc2hlZCByZWxlYXNlIFBTQlQgdG8gYW5vdGhlciB3aW5kb3cuCgpBIHJlcGFpZCBwb3NpdGlvbidzIHJlbGVhc2UgUFNCVCBpcyBvdGhlcndpc2Ugb25seSBidW1wZWQgYXMgYSBzaWRlCmVmZmVjdCBvZiBmZXRjaGluZyBvciByZS1wdWJsaXNoaW5nIGl0LiBBIHVzZXIgd2hvIGhhcyByZXBhaWQgYnV0Cmhhc24ndCB5ZXQgYnJvYWRjYXN0IHRoZWlyIHJlbGVhc2UgdHJhbnNhY3Rpb24gc2hvdWxkIGNhbGwgdGhpcyAob3IKaGF2ZSB0aGVpciB3YWxsZXQgY2FsbCBpdCBwZXJpb2RpY2FsbHkpIHJhdGhlciB0aGFuIHJlbHkgb24gYWN0aXZpdHkKdGhhdCBtYXkgbm90IGhhcHBlbiBmb3IgYSB3aGlsZS4gUmV0dXJucyBmYWxzZSBpZiBubyBQU0JUIGlzIG9uCnJlY29yZCBmb3IgdGhpcyB0eGlkLgAAAAAYcmVmcmVzaF9yZWxlYXNlX3BzYnRfdHRsAAAAAQAAAAAAAAAEdHhpZAAAA+4AAAAgAAAAAQAAAAE=",
        "AAAAAAAAAFxCbG9ja3MgYSBib3Jyb3cgbXVzdCBsZWF2ZSBiZXR3ZWVuIHRoZSBgYml0Y29pbi1zcHZgIHRpcCBhbmQgdGhlCnBvc2l0aW9uJ3MgdGltZWxvY2sgaGVpZ2h0LgAAABpnZXRfYm9ycm93X3RpbWVsb2NrX21hcmdpbgAAAAAAAAAAAAEAAAPpAAAABAAAB9AAAAAOV3JpdHpMZW5kRXJyb3IAAA==",
        "AAAAAAAAARNFeHRlbmQgdGhlIFRUTCBvZiBhIGxlbmRlcidzIHN1cHBseSBiYWxhbmNlIGVudHJ5IHRvIHRoZSBmdWxsCmBlbnRyeV90dGxfbGVkZ2Vyc2Agd2luZG93LgoKQSBsZW5kZXIgd2hvIGRvZXMgbm90IGludGVyYWN0IGZvciBsb25nZXIgdGhhbiB0aGUgd2luZG93IGhhcyB0aGVpcgpiYWxhbmNlIGFyY2hpdmVkLCBhbmQgdGhlaXIgbmV4dCB3aXRoZHJhd2FsIHBheXMgdG8gcmVzdG9yZSBpdC4KUmV0dXJucyBmYWxzZSBpZiB0aGUgbGVuZGVyIGhhcyBubyByZWNvcmRlZCBiYWxhbmNlLgAAAAAacmVmcmVzaF9zdXBwbHlfYmFsYW5jZV90dGwAAAAAAAEAAAAAAAAABmxlbmRlcgAAAAAAEwAAAAEAAAAB",
        "AAAAAAAAARtTZXRzIGhvdyBtYW55IEJpdGNvaW4gYmxvY2tzIGEgYm9ycm93IG11c3QgbGVhdmUgYmV0d2VlbiB0aGUKYGJpdGNvaW4tc3B2YCB0aXAgYW5kIHRoZSBwb3NpdGlvbidzIHRpbWVsb2NrIGhlaWdodC4gQWRtaW4gb25seS4KYERFRkFVTFRfQk9SUk9XX1RJTUVMT0NLX01BUkdJTl9CTE9DS1NgICg0LDMyMCkgdXAgdG8gdGhlIGRlcG9zaXQKd2luZG93J3Mgb3duIG1heGltdW0gKDEwNSwwMDApOiB0aGUgbWFyZ2luIGNhbiBiZSByYWlzZWQsIG5ldmVyCmxvd2VyZWQgYmVsb3cgdGhlIGRlZmF1bHQuAAAAABpzZXRfYm9ycm93X3RpbWVsb2NrX21hcmdpbgAAAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAAZibG9ja3MAAAAAAAQAAAABAAAD6QAAAAIAAAfQAAAADldyaXR6TGVuZEVycm9yAAA=",
        "AAAABAAAAAAAAAAAAAAADldyaXR6TGVuZEVycm9yAAAAAAAkAAAAJkNvbnRyYWN0IGhhcyBhbHJlYWR5IGJlZW4gaW5pdGlhbGl6ZWQuAAAAAAASQWxyZWFkeUluaXRpYWxpemVkAAAAAAABAAAAJkNvbnRyYWN0IGhhcyBub3QgYmVlbiBpbml0aWFsaXplZCB5ZXQuAAAAAAAOTm90SW5pdGlhbGl6ZWQAAAAAAAIAAAAYQ2FsbGVyIGlzIG5vdCB0aGUgYWRtaW4uAAAADFVuYXV0aG9yaXplZAAAAAMAAAA9VGhlIFNQViB2ZXJpZmljYXRpb24gY2FsbCB0byB0aGUgYml0Y29pbi1zcHYgY29udHJhY3QgZmFpbGVkLgAAAAAAABVTcHZWZXJpZmljYXRpb25GYWlsZWQAAAAAAAAEAAAAUE5vIFAyV1NIIG91dHB1dCBtYXRjaGluZyB0aGUgcHJvdmlkZWQgc2NyaXB0UHViS2V5IHdhcyBmb3VuZCBpbiB0aGUgdHJhbnNhY3Rpb24uAAAADk91dHB1dE5vdEZvdW5kAAAAAAAFAAAANVRoZSBCVEMgZGVwb3NpdCBpcyBiZWxvdyB0aGUgbWluaW11bSByZXF1aXJlZCBhbW91bnQuAAAAAAAAD0RlcG9zaXRUb29TbWFsbAAAAAAGAAAAMEEgcG9zaXRpb24gYWxyZWFkeSBleGlzdHMgZm9yIHRoaXMgQml0Y29pbiB0eGlkLgAAABVQb3NpdGlvbkFscmVhZHlFeGlzdHMAAAAAAAAHAAAALU5vIHBvc2l0aW9uIGZvdW5kIGZvciB0aGUgZ2l2ZW4gQml0Y29pbiB0eGlkLgAAAAAAABBQb3NpdGlvbk5vdEZvdW5kAAAACAAAAERUaGUgcG9zaXRpb24gaXMgbm90IGluIEFjdGl2ZSBzdGF0dXMgKGFscmVhZHkgY2xvc2VkIG9yIGxpcXVpZGF0ZWQpLgAAABFQb3NpdGlvbk5vdEFjdGl2ZQAAAAAAAAkAAAA/VGhlIGJvcnJvdyBhbW91bnQgd291bGQgZXhjZWVkIHRoZSBtYXhpbXVtIGxvYW4tdG8tdmFsdWUgcmF0aW8uAAAAABZFeGNlZWRzQ29sbGF0ZXJhbFJhdGlvAAAAAAAKAAAAJk5vdCBlbm91Z2ggVVNEQyBsaXF1aWRpdHkgaW4gdGhlIHBvb2wuAAAAAAAVSW5zdWZmaWNpZW50TGlxdWlkaXR5AAAAAAAACwAAAC5SZXBheW1lbnQgYW1vdW50IGV4Y2VlZHMgdGhlIG91dHN0YW5kaW5nIGRlYnQuAAAAAAAQUmVwYXlFeGNlZWRzRGVidAAAAAwAAAA3V2l0aGRyYXdhbCB3b3VsZCByZWR1Y2UgcG9vbCBiZWxvdyB0aGUgYm9ycm93ZWQgYW1vdW50LgAAAAASSW5zdWZmaWNpZW50U3VwcGx5AAAAAAANAAAANVRoZSBwb3NpdGlvbiBpcyBoZWFsdGh5IGFuZCBjYW5ub3QgYmUgbGlxdWlkYXRlZCB5ZXQuAAAAAAAAD1Bvc2l0aW9uSGVhbHRoeQAAAAAOAAAALkFuIGludGVnZXIgb3ZlcmZsb3cgb3IgdW5kZXJmbG93IHdhcyBkZXRlY3RlZC4AAAAAAAhPdmVyZmxvdwAAAA8AAABEVGhlIHByb3ZpZGVkIHNjcmlwdFB1YktleSBpcyBub3QgYSB2YWxpZCAzNC1ieXRlIFAyV1NIIHNjcmlwdFB1YktleS4AAAATSW52YWxpZFNjcmlwdFB1YktleQAAAAAQAAAAu1RoZSBjb250cmFjdCBpcyBwYXVzZWQgLSBuZXcgZGVwb3NpdHMsIGJvcnJvd3MsIGFuZCBVU0RDIHN1cHBseSBhcmUKcmVmdXNlZC4gRXhpc3RpbmcgcG9zaXRpb25zIGNhbiBzdGlsbCByZXBheSwgd2l0aGRyYXcsIGxpcXVpZGF0ZSwgYW5kCnJlbGVhc2UgQlRDOyBhIHBhdXNlIG9ubHkgYmxvY2tzIG5ldyByaXNrLXRha2luZy4AAAAABlBhdXNlZAAAAAAAEQAAAG5UaGUgb3JhY2xlIHJldHVybmVkIG5vIHByaWNlIGZvciBCVEMvVVNELCBvciBpdHMgcmF3IHByaWNlIGNvbnZlcnRlZAp0byBhIHplcm8gb3IgbmVnYXRpdmUgVVNEQy1zdHJvb3BzIHZhbHVlLgAAAAAAFk9yYWNsZVByaWNlVW5hdmFpbGFibGUAAAAAABIAAABQVGhlIG9yYWNsZSdzIGxhc3QgcHJpY2UgdXBkYXRlIGlzIG9sZGVyIHRoYW4KYG9yYWNsZTo6TUFYX1BSSUNFX1NUQUxFTkVTU19TRUNTYC4AAAAQT3JhY2xlUHJpY2VTdGFsZQAAABMAAABAYHVzZXJfcHVia2V5YCBpcyBub3QgYSBjb21wcmVzc2VkIHNlY3AyNTZrMSBwdWJsaWMga2V5IGVuY29kaW5nLgAAABFJbnZhbGlkVXNlclB1YmtleQAAAAAAABQAAADDVGhlIHN1cHBsaWVkIHNjcmlwdFB1YktleSBpcyBub3QgdGhlIFAyV1NIIG9mIHRoZSBXcml0eiByZWRlZW0gc2NyaXB0CmRlcml2ZWQgZnJvbSB0aGUgcHJvdG9jb2wga2V5LCBgdXNlcl9wdWJrZXlgIGFuZCBgdGltZWxvY2tfaGVpZ2h0YCwKc28gdGhlIG91dHB1dCBpcyBub3QgbG9ja2VkIHVuZGVyIHRoZSBwcm90b2NvbCdzIGNvbnRyb2wuAAAAABRTY3JpcHRQdWJLZXlNaXNtYXRjaAAAABUAAACHYHRpbWVsb2NrX2hlaWdodGAgaXMgbm90IHdpdGhpbiB0aGUgYWxsb3dlZCB3aW5kb3cgYWJvdmUgdGhlIGRlcG9zaXQKYmxvY2s6IHRvbyBzb29uIChhbiBpbnN0YW50IGV4aXQgZm9yIGEgZnJlc2ggcG9zaXRpb24pIG9yIHRvbyBmYXIuAAAAAA9JbnZhbGlkVGltZWxvY2sAAAAAFgAAAFVUaGUgY29uZmlndXJlZCBwcm90b2NvbCBwdWJsaWMga2V5IGlzIG5vdCBhIGNvbXByZXNzZWQgc2VjcDI1NmsxCnB1YmxpYyBrZXkgZW5jb2RpbmcuAAAAAAAAFUludmFsaWRQcm90b2NvbFB1YmtleQAAAAAAABcAAABeVGhlIGJvcnJvdyB3b3VsZCB0YWtlIHRoZSBwb29sIHBhc3QgaXRzIHRvdGFsIGV4cG9zdXJlIGNhcCAoc2VlIGBDb25maWc6Om1heF90b3RhbF9ib3Jyb3dlZGApLgAAAAAAE0V4cG9zdXJlQ2FwRXhjZWVkZWQAAAAAGAAAAIhga2V5X3NpZ2AgaXMgbm90IGEgQml0Y29pbiBzaWduZWQgbWVzc2FnZSBieSBgdXNlcl9wdWJrZXlgIG92ZXIgdGhpcwpjb250cmFjdCwgdGhlIGRlcG9zaXRvciBhbmQgdGhlIGRlcG9zaXQgdHhpZCAoR0hTQS04NjJnLTczOXEteDZoOCkuAAAAD0ludmFsaWRLZXlQcm9vZgAAAAAZAAAAbVRoZSBhbW91bnQgaXMgdG9vIHNtYWxsIHRvIG1pbnQgb3IgYnVybiBhIHNpbmdsZSBzY2FsZWQgdW5pdCBhdCB0aGUKY3VycmVudCBzdXBwbHkgaW5kZXgsIG9yIGlzIG5vdCBwb3NpdGl2ZS4AAAAAAAAPWmVyb1NoYXJlQW1vdW50AAAAABoAAACFQSBjb25zdHJ1Y3RvciBgbWluX2NvbmZpcm1hdGlvbnNgIGlzIDAgb3IgYWJvdmUKYE1BWF9NSU5fQ09ORklSTUFUSU9OU2AsIG9yIGBtaW5fZGVwb3NpdF9zYXRvc2hpc2AgaXMgYmVsb3cKYE1JTl9ERVBPU0lUX0ZMT09SX1NBVFNgLgAAAAAAABRJbnZhbGlkRGVwb3NpdFBhcmFtcwAAABsAAABwQSBjb25zdHJ1Y3RvciBvciBgc2V0X2VudHJ5X3R0bGAgYGVudHJ5X3R0bF9sZWRnZXJzYCBpcyBvdXRzaWRlCmBNSU5fRU5UUllfVFRMX0xFREdFUlMuLj1NQVhfRU5UUllfVFRMX0xFREdFUlNgLgAAAA9JbnZhbGlkRW50cnlUdGwAAAAAHAAAAKxgdXNlcl9wdWJrZXlgIGVxdWFscyB0aGUgcHJvdG9jb2wncyBjby1zaWduaW5nIGtleS4gRXZlcnkga2V5IGluIHRoZQpXcml0eiBzY3JpcHQgbXVzdCBiZSBkaXN0aW5jdCwgb3IgdGhlIGhvbGRlciBvZiB0aGF0IG9uZSBrZXkgY291bGQKY29tcGxldGUgdGhlIGNvb3BlcmF0aXZlIHBhdGggYWxvbmUuAAAAFFVzZXJLZXlJc1Byb3RvY29sS2V5AAAAHQAAAJZUaGUgYm9ycm93IHdvdWxkIGxlYXZlIGZld2VyIHRoYW4gYGJvcnJvd190aW1lbG9ja19tYXJnaW5fYmxvY2tzYAooNCwzMjAgYnkgZGVmYXVsdCkgYmV0d2VlbiB0aGUgYGJpdGNvaW4tc3B2YCB0aXAgYW5kIHRoZSBwb3NpdGlvbidzCnRpbWVsb2NrIGhlaWdodC4AAAAAAA9UaW1lbG9ja1Rvb1Nvb24AAAAAHgAAAKdgYml0Y29pbi1zcHZgIGhhcyBubyB0aXAgeWV0LCBvciBpdHMgdGlwIGhlYWRlciBpcyBvbGRlciB0aGFuCmBtYXhfdGlwX2FnZV9zZWNzYCwgc28gdGhlIGN1cnJlbnQgQml0Y29pbiBoZWlnaHQgaXMgbm90IGtub3duIHdlbGwKZW5vdWdoIHRvIG1lYXN1cmUgYSB0aW1lbG9jayBhZ2FpbnN0LgAAAAAPU3RhbGVCaXRjb2luVGlwAAAAAB8AAADYRmV3ZXIgdGhhbiBgTElRVUlEQVRJT05fQ1VUT0ZGX0JMT0NLU2AgKDI4OCkgYmxvY2tzIHJlbWFpbiBiZXR3ZWVuIHRoZQpgYml0Y29pbi1zcHZgIHRpcCBhbmQgdGhlIHBvc2l0aW9uJ3MgdGltZWxvY2sgaGVpZ2h0LCBzbyB0aGUKYm9ycm93ZXIncyB1bmlsYXRlcmFsIGV4aXQgaXMgYWJvdXQgdG8gb3BlbiBhbmQgYSBsaXF1aWRhdGlvbiBpcyBubwpsb25nZXIgYWNjZXB0ZWQuAAAAF0xpcXVpZGF0aW9uV2luZG93Q2xvc2VkAAAAACAAAABXQSBgc2V0X2JvcnJvd190aW1lbG9ja19tYXJnaW5gIG9yIGBzZXRfbWF4X3RpcF9hZ2VgIHZhbHVlIGlzIG91dHNpZGUKaXRzIGFsbG93ZWQgcmFuZ2UuAAAAABVJbnZhbGlkVGltZWxvY2tQYXJhbXMAAAAAAAAhAAAATlRoZSBgcmVwYXlgIGFtb3VudCBpcyBuZWdhdGl2ZSwgb3IgaXMgemVybyB3aGlsZSB0aGUgcG9zaXRpb24gc3RpbGwKb3dlcyBkZWJ0LgAAAAAAEkludmFsaWRSZXBheUFtb3VudAAAAAAAIgAAAH9BIHplcm8tYW1vdW50IGByZXBheWAsIHdoaWNoIGNsb3NlcyBhIHBvc2l0aW9uIHRoYXQgb3dlcyBub3RoaW5nLCB3YXMKY2FsbGVkIGJ5IGFuIGFjY291bnQgb3RoZXIgdGhhbiB0aGUgcG9zaXRpb24ncyBkZXBvc2l0b3IuAAAAABBOb3RQb3NpdGlvbk93bmVyAAAAIwAAAChUaGUgYGJvcnJvd2AgYW1vdW50IGlzIHplcm8gb3IgbmVnYXRpdmUuAAAAE0ludmFsaWRCb3Jyb3dBbW91bnQAAAAAJA==",
        "AAAAAQAAAUFQcm90b2NvbCBjb25maWd1cmF0aW9uLCBzZXQgYXQgaW5pdGlhbGl6YXRpb24uIE1vc3QgZmllbGRzIGFyZSBmaXhlZCBmb3IKdGhlIGNvbnRyYWN0J3MgbGlmZXRpbWU7IGBrZWVwZXJgLCBgcmVsYXllcmAsIGBrZWVwZXJfc3RhbGVfYWZ0ZXJfc2Vjc2AsCmBib3Jyb3dfdGltZWxvY2tfbWFyZ2luX2Jsb2Nrc2AsIGBtYXhfdGlwX2FnZV9zZWNzYCBhbmQgYHBhdXNlZGAgYXJlCmFkbWluLW11dGFibGUgdmlhIHRoZWlyIG93biBzZXR0ZXJzIC0gc2VlIGBsaWIucnNgLgoKU3RvcmVkIHVuZGVyIGBEYXRhS2V5OjpDb25maWdgIGluIHBlcnNpc3RlbnQgc3RvcmFnZS4AAAAAAAAAAAAABkNvbmZpZwAAAAAAEgAAAC5BZG1pbiBhZGRyZXNzIC0gY2FuIHVwZGF0ZSB0aGUga2VlcGVyIGFkZHJlc3MuAAAAAAAFYWRtaW4AAAAAAAATAAAAxEJpdGNvaW4gYmxvY2tzIGEgYm9ycm93IG11c3QgbGVhdmUgYmV0d2VlbiB0aGUgYGJpdGNvaW4tc3B2YCB0aXAgYW5kCnRoZSBwb3NpdGlvbidzIHRpbWVsb2NrIGhlaWdodCAoNCwzMjAsIGFib3V0IDMwIGRheXMsIGJ5IGRlZmF1bHQ7Cm5ldmVyIGxvd2VyKS4gQWRtaW4tbXV0YWJsZSB2aWEgYHNldF9ib3Jyb3dfdGltZWxvY2tfbWFyZ2luYC4AAAAdYm9ycm93X3RpbWVsb2NrX21hcmdpbl9ibG9ja3MAAAAAAAAEAAAA4UhvdyBsb25nIGVhY2ggcGVyLXVzZXIgZW50cnkgKGBQb3NpdGlvbmAsIHN1cHBseSBiYWxhbmNlLCByZWxlYXNlClBTQlQpIGlzIGtlcHQgbGl2ZSwgaW4gbGVkZ2VycywgZnJvbSB3aGVuIGl0IGlzIHdyaXR0ZW4gb3IgbGFzdCB0b3BwZWQKdXAuIFNldCBhdCBkZXBsb3ltZW50OiAzLDExMCw0MDAgKDE4MCBkYXlzKSBvbiBtYWlubmV0LCBzaG9ydCB3aGVyZQpyZW50IGlzIHByaWNlZCBoaWdoLgAAAAAAABFlbnRyeV90dGxfbGVkZ2VycwAAAAAAAAQAAAAwVHJ1c3RlZCBrZWVwZXIgYWRkcmVzcyBmb3IgUGhhc2UgMSBsaXF1aWRhdGlvbnMuAAAABmtlZXBlcgAAAAAAEwAAANdTZWNvbmRzIG9mIGtlZXBlciBpbmFjdGl2aXR5IGFmdGVyIHdoaWNoIGxpcXVpZGF0aW9uIG9wZW5zIHRvIGFueQpjYWxsZXIsIG5vdCBqdXN0IGBrZWVwZXJgIChkZWZhdWx0OiA4Nl80MDAgPSAyNGgpLiBUaGlzIGlzIGEKbGl2ZW5lc3MvY2Vuc29yc2hpcCBmYWxsYmFjaywgbm90IGEgcHJpdmFjeSBtZWNoYW5pc20gKHRoaXMgY29udHJhY3QKaGFzIG5vIFpLIHByaXZhY3kpLgAAAAAXa2VlcGVyX3N0YWxlX2FmdGVyX3NlY3MAAAAABgAAAEdCb251cyB0aGUgbGlxdWlkYXRvciBlYXJucyBleHByZXNzZWQgYXMgYWRkaXRpb25hbCBCVEMgJSAoMV8wMDAgPSAxMCUpLgAAAAAUbGlxdWlkYXRpb25fYm9udXNfYnAAAAAEAAAARkhlYWx0aCByYXRpbyBiZWxvdyB3aGljaCBhIHBvc2l0aW9uIGNhbiBiZSBsaXF1aWRhdGVkICgxMl8wMDAgPSAxMjAlKS4AAAAAABhsaXF1aWRhdGlvbl90aHJlc2hvbGRfYnAAAAAEAAAAv09sZGVzdCB0aGUgYGJpdGNvaW4tc3B2YCB0aXAgaGVhZGVyIG1heSBiZSwgaW4gc2Vjb25kcyBvZiBsZWRnZXIKdGltZSwgZm9yIGBib3Jyb3dgIGFuZCBgbGlxdWlkYXRlYCB0byBtZWFzdXJlIGEgdGltZWxvY2sgYWdhaW5zdCBpdAooNiBob3VycyBieSBkZWZhdWx0KS4gQWRtaW4tbXV0YWJsZSB2aWEgYHNldF9tYXhfdGlwX2FnZWAuAAAAABBtYXhfdGlwX2FnZV9zZWNzAAAABgAAAMBDZWlsaW5nIG9uIHRvdGFsIFVTREMgdGhlIHBvb2wgbWF5IGhhdmUgYm9ycm93ZWQgb3V0LCBpbiBzdHJvb3BzLiBBCmNhcCBib3VuZHMgaG93IG11Y2ggYmFkIGRlYnQgYSBwcmljZSBjcmFzaCBjYW4gbGVhdmUgYmVoaW5kIHdoZW4KbGlxdWlkYXRpb24gY2Fubm90IHJlbGVhc2UgQlRDIChHSFNBLTVyeHAtN2Y5Zy1yNjZ4LCAjMTkzKS4AAAASbWF4X3RvdGFsX2JvcnJvd2VkAAAAAAALAAAAOU1pbmltdW0gY29sbGF0ZXJhbCByYXRpbyBpbiBiYXNpcyBwb2ludHMgKDE1XzAwMCA9IDE1MCUpLgAAAAAAABdtaW5fY29sbGF0ZXJhbF9yYXRpb19icAAAAAAEAAAAXk1pbmltdW0gU1BWIGNvbmZpcm1hdGlvbiBkZXB0aCBiZWZvcmUgYSBkZXBvc2l0IGlzIGFjY2VwdGVkLCBzZXQgYXQgZGVwbG95bWVudCAoNiBvbiBtYWlubmV0KS4AAAAAABFtaW5fY29uZmlybWF0aW9ucwAAAAAAAAQAAABUTWluaW11bSBCVEMgZGVwb3NpdCBpbiBzYXRvc2hpcywgc2V0IGF0IGRlcGxveW1lbnQgKDEwMF8wMDAgPSAwLjAwMSBCVEMgb24gbWFpbm5ldCkuAAAAFG1pbl9kZXBvc2l0X3NhdG9zaGlzAAAABgAAAJ5BZGRyZXNzIG9mIFJlZmxlY3RvcidzIGV4dGVybmFsLXByaWNlcyBTRVAtNDAgQlRDL1VTRCBvcmFjbGUgKHNlZQpkb2NzL3Jlc2VhcmNoL29yYWNsZS1kZXNpZ24ubWQpLiBQeXRoIGNyb3NzLWNoZWNrIG5vdCB5ZXQgd2lyZWQgLQpzaW5nbGUtc291cmNlIHVudGlsIGl0IGlzLgAAAAAABm9yYWNsZQAAAAAAEwAAAXlXaGVuIHRydWUsIGBkZXBvc2l0YC9gYm9ycm93YC9gc3VwcGx5X3VzZGNgIChuZXcgcmlzay10YWtpbmcgYWN0aW9ucykKYXJlIHJlZnVzZWQuIGByZXBheWAvYHdpdGhkcmF3X3N1cHBseWAvYGxpcXVpZGF0ZWAvYHB1Ymxpc2hfcmVsZWFzZV9wc2J0YApzdGF5IG9wZW4gc28gdXNlcnMgY2FuIHN0aWxsIGV4aXQgLSBhIHBhdXNlIGlzIGFuIGVtZXJnZW5jeSBicmFrZSBvbgpuZXcgZXhwb3N1cmUsIG5vdCBhIGZyZWV6ZSBvbiBleGlzdGluZyBwb3NpdGlvbnMuIEFkbWluLWdhdGVkIHZpYQpgc2V0X3BhdXNlZGAuIFNlZSBgZG9jcy9hcmNoaXRlY3R1cmUvY29udHJhY3QtbWlncmF0aW9uLXJ1bmJvb2subWRgLApUcmFjayAyLCBmb3Igd2h5IHRoaXMgZXhpc3RzLgAAAAAAAAZwYXVzZWQAAAAAAAEAAAEGVGhlIHByb3RvY29sJ3MgMzMtYnl0ZSBjb21wcmVzc2VkIEJpdGNvaW4gY28tc2lnbmluZyBwdWJsaWMga2V5IC0gdGhlCmtleSBlbWJlZGRlZCBpbiBldmVyeSBXcml0eiByZWRlZW0gc2NyaXB0IChwYXRoIEEpLiBgZGVwb3NpdGAgZGVyaXZlcwp0aGUgZXhwZWN0ZWQgc2NyaXB0UHViS2V5IGZyb20gaXQsIHNvIGl0IGlzIGZpeGVkIGZvciB0aGUgY29udHJhY3QncwpsaWZldGltZTsgcm90YXRpbmcgaXQgbWVhbnMgZGVwbG95aW5nIGEgbmV3IGNvbnRyYWN0LgAAAAAAD3Byb3RvY29sX3B1YmtleQAAAAPuAAAAIQAAAHRBZGRyZXNzIGF1dGhvcml6ZWQgdG8gcHVibGlzaCBhIGNvLXNpZ25lZCByZWxlYXNlIFBTQlQgdmlhCmBwdWJsaXNoX3JlbGVhc2VfcHNidGAgKHRoZSBhdXRvLWNvc2lnbiByZWxheWVyIHdhdGNoZXIpLgAAAAdyZWxheWVyAAAAABMAAAA3QWRkcmVzcyBvZiB0aGUgZGVwbG95ZWQgYGJpdGNvaW4tc3B2YCBTb3JvYmFuIGNvbnRyYWN0LgAAAAAMc3B2X2NvbnRyYWN0AAAAEwAAADtBZGRyZXNzIG9mIHRoZSBVU0RDIFN0ZWxsYXIgQXNzZXQgQ29udHJhY3Qgb24gdGhpcyBuZXR3b3JrLgAAAAAKdXNkY190b2tlbgAAAAAAEw==",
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
        "AAAABQAAAK5FbWl0dGVkIHdoZW4gdGhlIGFkbWluIGNoYW5nZXMgdGhlIHBlci11c2VyIGVudHJ5IHdpbmRvdy4gSXQgYXBwbGllcyB0bwplbnRyaWVzIHdyaXR0ZW4gb3IgdG91Y2hlZCBhZnRlciB0aGUgY2hhbmdlOyBleGlzdGluZyBUVExzIGFyZSBsZWZ0IGFzCnRoZXkgYXJlIC0gc2VlIGBzZXRfZW50cnlfdHRsYC4AAAAAAAAAAAAQRW50cnlUdGxTZXRFdmVudAAAAAEAAAANZW50cnlfdHRsX3NldAAAAAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAAAAAAEWVudHJ5X3R0bF9sZWRnZXJzAAAAAAAABAAAAAAAAAAC",
        "AAAAAgAAAMNTRVAtNDAgYXNzZXQgaWRlbnRpZmllci4gRmllbGQvdmFyaWFudCBzaGFwZSBtdXN0IG1hdGNoIFJlZmxlY3RvcidzIG93bgpgQXNzZXRgIGVudW0gZXhhY3RseSBmb3IgWERSIGRlY29kaW5nIHRvIHdvcmsgLSB0aGUgUnVzdCB0eXBlIG5hbWUgaGVyZQpkb2VzIG5vdCBuZWVkIHRvIG1hdGNoLCBvbmx5IHRoZSBvbi10aGUtd2lyZSBzaGFwZS4AAAAAAAAAAAVBc3NldAAAAAAAAAIAAAABAAAAAAAAAAdTdGVsbGFyAAAAAAEAAAATAAAAAQAAAAAAAAAFT3RoZXIAAAAAAAABAAAAEQ==",
        "AAAAAQAAAHNTRVAtNDAgcHJpY2UgcmVjb3JkLiBTaGFwZSBtdXN0IG1hdGNoIFJlZmxlY3RvcidzIG93biBgUHJpY2VEYXRhYCBzdHJ1Y3QKZXhhY3RseSAoc2FtZSByZWFzb25pbmcgYXMgYEFzc2V0YCBhYm92ZSkuAAAAAAAAAAAJUHJpY2VEYXRhAAAAAAAAAgAAAAAAAAAFcHJpY2UAAAAAAAALAAAAAAAAAAl0aW1lc3RhbXAAAAAAAAAG",
        "AAAAAgAAARVTdG9yYWdlIGtleXMgLSBlYWNoIHZhcmlhbnQgbWFwcyB0byBhbiBpc29sYXRlZCBwZXJzaXN0ZW50IHN0b3JhZ2UgZW50cnkuCgpVc2luZyBwZXItZW50cnkga2V5aW5nIChub3QgYSBzaW5nbGUgZ3Jvd2luZyBtYXApIHByZXZlbnRzIHVuYm91bmRlZAppbnN0YW5jZSBzdG9yYWdlIGdyb3d0aCwgd2hpY2ggaXMgdGhlICMxIFNvcm9iYW4gdnVsbmVyYWJpbGl0eSBjbGFzcwppZGVudGlmaWVkIGJ5IHRoZSBTdGVsbGFyIEF1ZGl0IEJhbmsgKENlcnRpSywgT3R0ZXJTZWMsIFplbGxpYykuAAAAAAAAAAAAAAdEYXRhS2V5AAAAAAUAAAAAAAAAP1NpbmdsZXRvbjogcHJvdG9jb2wgY29uZmlndXJhdGlvbiAoc2V0IG9uY2UgYXQgaW5pdGlhbGl6YXRpb24pLgAAAAAGQ29uZmlnAAAAAAAAAAAAPlNpbmdsZXRvbjogZ2xvYmFsIGFjY291bnRpbmcgc3RhdGUgKGJvcnJvd2VkL3N1cHBsaWVkIHRvdGFscykuAAAAAAAIUHJvdG9jb2wAAAABAAAAMFBlci1kZXBvc2l0IHBvc2l0aW9uLCBrZXllZCBieSB0aGUgQml0Y29pbiB0eGlkLgAAAAhQb3NpdGlvbgAAAAEAAAPuAAAAIAAAAAEAAABZUGVyLWxlbmRlciBzdXBwbHkgYmFsYW5jZSwgKipzY2FsZWQqKjogVVNEQyB2YWx1ZSBpcwpgc2NhbGVkICogc3VwcGx5X2luZGV4IC8gSU5ERVhfT05FYC4AAAAAAAANU3VwcGx5QmFsYW5jZQAAAAAAAAEAAAATAAAAAQAAANBUaGUgcmVsYXllci1wdWJsaXNoZWQsIGNvLXNpZ25lZCBQYXRoIEEgcmVsZWFzZSBQU0JUIGZvciBhIGZ1bGx5CnJlcGFpZCBwb3NpdGlvbiwga2V5ZWQgYnkgQml0Y29pbiB0eGlkLiBMZXRzIGEgdXNlcgpyZXRyaWV2ZSBhbmQgYnJvYWRjYXN0IHRoZWlyIHJlbGVhc2UgdHJhbnNhY3Rpb24gZXZlbiBpZiB0aGUgV3JpdHoKZnJvbnRlbmQgaXMgdW5hdmFpbGFibGUuAAAAC1JlbGVhc2VQc2J0AAAAAAEAAAPuAAAAIA==",
        "AAAAAQAAADlUaGUgdGlwIG9mIHRoZSBtb3N0LXdvcmsgY2hhaW4gYGJpdGNvaW4tc3B2YCBrbm93cyBhYm91dC4AAAAAAAAAAAAAB0Jlc3RUaXAAAAAAAwAAAAAAAAAJY2hhaW53b3JrAAAAAAAADAAAAAAAAAAEaGFzaAAAA+4AAAAgAAAAAAAAAAZoZWlnaHQAAAAAAAQ=",
        "AAAAAQAAAHpBIGhlYWRlciBhY2NlcHRlZCBpbnRvIGBiaXRjb2luLXNwdmAsIGtleWVkIGJ5IGl0cyBibG9jayBoYXNoLiBTaGFyZWQgc28KYHdyaXR6LWxlbmRgIGNhbiByZWFkIHRoZSB0aXAncyB0aW1lc3RhbXAgKCMyMTIpLgAAAAAAAAAAAAtIZWFkZXJFbnRyeQAAAAAHAAAAAAAAAARiaXRzAAAABAAAAEJDdW11bGF0aXZlIHdvcmsgc2luY2UgdGhlIGNoZWNrcG9pbnQgKHRoZSBjaGVja3BvaW50IGl0c2VsZiBpcyAwKS4AAAAAAAljaGFpbndvcmsAAAAAAAAMAAAAAAAAAAZoZWlnaHQAAAAAAAQAAAAAAAAAC21lcmtsZV9yb290AAAAA+4AAAAgAAAAQFRpbWVzdGFtcCBvZiB0aGUgZmlyc3QgYmxvY2sgb2YgdGhpcyBoZWFkZXIncyBkaWZmaWN1bHR5IHBlcmlvZC4AAAARcGVyaW9kX3N0YXJ0X3RpbWUAAAAAAAAEAAAAAAAAAARwcmV2AAAD7gAAACAAAAAAAAAABHRpbWUAAAAE",
        "AAAAAQAAAAAAAAAAAAAAFVNwdlZlcmlmaWNhdGlvblJlc3VsdAAAAAAAAAQAAAA+VGhlIGhhc2ggKFNIQTI1NmQpIG9mIHRoZSBibG9jayB0aGF0IGNvbnRhaW5zIHRoZSB0cmFuc2FjdGlvbi4AAAAAAApibG9ja19oYXNoAAAAAAPuAAAAIAAAADpCaXRjb2luIGhlaWdodCBvZiB0aGUgYmxvY2sgdGhhdCBjb250YWlucyB0aGUgdHJhbnNhY3Rpb24uAAAAAAAMYmxvY2tfaGVpZ2h0AAAABAAAAEFUaGUgYmxvY2sncyBkZXB0aCBiZWxvdyB0aGUgYmVzdCBjaGFpbiB0aXAgKHRoZSB0aXAgaXRzZWxmIGlzIDEpLgAAAAAAAA1jb25maXJtYXRpb25zAAAAAAAABAAAAEVUaGUgdHJhbnNhY3Rpb24gaWRlbnRpZmllcjogU0hBMjU2ZCBvZiB0aGUgbm9uLXdpdG5lc3Mgc2VyaWFsaXphdGlvbi4AAAAAAAAEdHhpZAAAA+4AAAAg" ]),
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
        get_position: this.txFromJSON<Option<Position>>,
        set_entry_ttl: this.txFromJSON<Result<void>>,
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