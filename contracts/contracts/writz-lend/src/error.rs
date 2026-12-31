use soroban_sdk::contracterror;

// Code ranges: 1 to 36 are general; 37 to 59 are maturity, keeper and escrow;
// 60 to 79 are the ladder and its co-signature; 80 and above are other work.

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum WritzLendError {
    /// Contract has already been initialized.
    AlreadyInitialized = 1,
    /// Contract has not been initialized yet.
    NotInitialized = 2,
    /// Caller is not the account the entry point is restricted to: the
    /// admin, the relayer, the guardian or the position's depositor.
    Unauthorized = 3,
    /// The SPV verification call to the bitcoin-spv contract failed.
    SpvVerificationFailed = 4,
    /// No P2WSH output matching the provided scriptPubKey was found in the transaction.
    OutputNotFound = 5,
    /// The BTC deposit is below the minimum required amount.
    DepositTooSmall = 6,
    /// A position already exists for this collateral outpoint.
    PositionAlreadyExists = 7,
    /// No position found for the given collateral outpoint.
    PositionNotFound = 8,
    /// The position is not in Active status (closed, being liquidated,
    /// liquidated or written off as defaulted).
    PositionNotActive = 9,
    /// The borrow amount would exceed the maximum loan-to-value ratio.
    ExceedsCollateralRatio = 10,
    /// Not enough USDC liquidity in the pool.
    InsufficientLiquidity = 11,
    /// Repayment amount exceeds the outstanding debt.
    RepayExceedsDebt = 12,
    /// Withdrawal would reduce pool below the borrowed amount.
    InsufficientSupply = 13,
    /// The loan is not due yet and its health ratio is at or above the
    /// liquidation threshold, so it cannot be liquidated.
    PositionHealthy = 14,
    /// An integer overflow or underflow was detected.
    Overflow = 15,
    /// The provided scriptPubKey is not a valid 34-byte P2WSH scriptPubKey.
    InvalidScriptPubKey = 16,
    /// The contract is paused - new deposits, borrows, and USDC supply are
    /// refused. Existing positions can still repay, withdraw, liquidate, and
    /// release BTC; a pause only blocks new risk-taking.
    Paused = 17,
    /// The oracle returned no price for BTC/USD, or its raw price converted
    /// to a zero or negative USDC-stroops value.
    OraclePriceUnavailable = 18,
    /// The oracle's last price update is older than
    /// `oracle::MAX_PRICE_STALENESS_SECS`.
    OraclePriceStale = 19,
    /// `user_pubkey` is not a compressed secp256k1 public key encoding.
    InvalidUserPubkey = 20,
    /// The supplied scriptPubKey is not the P2WSH of the Writz redeem script
    /// derived from the protocol key, `user_pubkey` and `timelock_height`,
    /// so the output is not locked under the protocol's control.
    ScriptPubKeyMismatch = 21,
    /// `timelock_height` is not within the allowed window above the deposit
    /// block: too soon (an instant exit for a fresh position) or too far.
    InvalidTimelock = 22,
    /// The configured protocol public key is not a compressed secp256k1
    /// public key encoding.
    InvalidProtocolPubkey = 23,
    /// The borrow would take the pool past its total exposure cap (see `Config::max_total_borrowed`).
    ExposureCapExceeded = 24,
    /// `key_sig` is not a Bitcoin signed message by `user_pubkey` over this
    /// contract, the depositor and the deposit txid (GHSA-862g-739q-x6h8).
    InvalidKeyProof = 25,
    /// The amount is too small to mint or burn a single scaled unit at the
    /// current supply index, or is not positive.
    ZeroShareAmount = 26,
    /// A constructor `min_confirmations` is 0 or above
    /// `MAX_MIN_CONFIRMATIONS`, or `min_deposit_satoshis` is below
    /// `MIN_DEPOSIT_FLOOR_SATS`.
    InvalidDepositParams = 27,
    /// A constructor or `set_entry_ttl` `entry_ttl_ledgers` is outside
    /// `MIN_ENTRY_TTL_LEDGERS..=MAX_ENTRY_TTL_LEDGERS`.
    InvalidEntryTtl = 28,
    /// `user_pubkey` equals the protocol's co-signing key. Every key in the
    /// Writz script must be distinct, or the holder of that one key could
    /// complete the cooperative path alone.
    UserKeyIsProtocolKey = 29,
    /// The `bitcoin-spv` tip has reached the position's `maturity_height`
    /// (4,320 blocks before its timelock height by default), so not enough
    /// time is left before the timelock to borrow.
    TimelockTooSoon = 30,
    /// The current Bitcoin height is not known well enough to measure a
    /// timelock against: `bitcoin-spv` has no tip yet, or, for `borrow`,
    /// `liquidate` and `refund_liquidation`, its tip header is older than
    /// `max_tip_age_secs`, or, for `write_off`, a chain switch is still
    /// rewriting its height index.
    StaleBitcoinTip = 31,
    /// Fewer than `LIQUIDATION_CUTOFF_BLOCKS` (288) blocks remain between the
    /// `bitcoin-spv` tip and the position's timelock height, so the
    /// borrower's unilateral exit is about to open and a liquidation is no
    /// longer accepted.
    LiquidationWindowClosed = 32,
    /// A `set_borrow_timelock_margin` or `set_max_tip_age` value is outside
    /// its allowed range.
    InvalidTimelockParams = 33,
    /// The `repay` amount is negative, or is zero while the position still
    /// owes debt.
    InvalidRepayAmount = 34,
    /// A zero-amount `repay`, which closes a position that owes nothing, was
    /// called by an account other than the position's depositor.
    NotPositionOwner = 35,
    /// The `borrow` amount is zero or negative.
    InvalidBorrowAmount = 36,
    /// `liquidate` was called by an account other than the registered keeper.
    NotKeeper = 37,
    /// The position owes nothing, so there is nothing to liquidate.
    NothingToLiquidate = 38,
    /// The position was never liquidated, so it has no escrow.
    EscrowNotFound = 39,
    /// The position's escrow is already settled or refunded.
    EscrowNotOpen = 40,
    /// The transaction proven to `settle_liquidation` is not the rung the
    /// liquidation selected.
    SettlementTxMismatch = 41,
    /// `liquidate` would cost the keeper more USDC than its `max_usdc_in`.
    SlippageExceeded = 42,
    /// `refund_liquidation` was called while the `bitcoin-spv` tip is still
    /// below the escrow's `deadline_height`.
    SettlementDeadlineNotReached = 43,
    /// `refund_liquidation` was refused because the selected rung is
    /// co-signed: it can confirm on Bitcoin, so only a settlement closes the
    /// escrow.
    RungCosigned = 44,
    /// The constructor `keeper_script_pubkey` is not a P2WPKH, P2WSH or P2TR
    /// scriptPubKey.
    InvalidKeeperScript = 45,
    /// `claim_overshoot` was called for an escrow that owes the depositor
    /// nothing, or `claim_keeper_refund` for a keeper that is owed nothing.
    NothingToClaim = 46,
    /// `deposit` was called with no ladder signatures, or `borrow`,
    /// `liquidate` or `quote_liquidation` for a position with no stored
    /// ladder.
    LadderMissing = 60,
    /// The ladder does not have exactly one signature for each of the 10
    /// rungs.
    LadderLength = 61,
    /// A ladder signature is not by `user_pubkey` over the rung the contract
    /// rebuilds.
    LadderSignatureInvalid = 62,
    /// A ladder signature, or the co-signature of a rung, has an s value in the
    /// upper half of the curve order, which Bitcoin nodes do not relay.
    LadderSignatureHighS = 63,
    /// The deposit is too small: an output of some rung would be below the
    /// Bitcoin dust limit.
    LadderAmountTooSmall = 64,
    /// `payout_spk` is not a P2WPKH, P2WSH or P2TR scriptPubKey, or is the
    /// deposit's own script or the keeper's.
    InvalidPayoutScript = 65,
    /// The transaction pays the deposit script in more than one output, so
    /// the output to use as collateral is ambiguous.
    VaultOutputAmbiguous = 66,
    /// `publish_rung_cosignature` was called for a position with no open
    /// liquidation: never liquidated, already settled or refunded.
    CosignTargetNotOpen = 67,
    /// The rung given to `publish_rung_cosignature` is not the one the
    /// liquidation selected.
    RungNotSelected = 68,
    /// The co-signature is not by `Config::protocol_pubkey` over the selected
    /// rung.
    CosignatureInvalid = 69,
    /// The liquidation already has its co-signature, which is never replaced.
    AlreadyCosigned = 70,
    /// `publish_release_psbt` was called for a position that is not
    /// `Closed`: it still owes debt, was never closed, is being liquidated,
    /// or was liquidated or written off.
    PositionNotClosed = 80,
    /// `publish_release_psbt` was called with a PSBT that differs from the
    /// release already stored for the position. A stored release is never
    /// replaced; publishing the same bytes again succeeds.
    ReleaseAlreadyPublished = 81,
    /// `borrow` was refused because the `bitcoin-spv` tip last changed more
    /// than `max_tip_age_secs` of ledger time ago: the light client has
    /// stopped receiving headers, whatever time its tip header claims.
    BitcoinTipNotUpdated = 82,
    /// `write_off` was refused because the position is not in default: it
    /// owes nothing, or the `bitcoin-spv` tip is still more than 287 blocks
    /// below its timelock height, so it can still be repaid or liquidated.
    NotDefaulted = 83,
    /// `supply_usdc` or `borrow` was refused because uncollected debt has
    /// impaired the pool: the supply index is below one tenth of its starting
    /// value, or some loss exceeded what the reserve and the lenders could
    /// absorb. Repay, withdraw, liquidate, write-off and `cover_loss` keep
    /// working.
    PoolImpaired = 84,
    /// The `cover_loss` amount is zero or negative.
    InvalidCoverAmount = 85,
    /// `cover_loss` was refused because the pool is not impaired: it accepts
    /// new supply, so a cover could be shared with lenders who joined after
    /// the loss.
    PoolNotImpaired = 86,
    /// `cover_loss` was refused because the pool is impaired but its need
    /// is zero: no lender holds a claim on it and no loss is unabsorbed.
    NothingToCover = 87,
    /// `cover_loss` was refused because `amount` is less than the whole
    /// need (`get_recovery_need`). A cover pays the whole need or is
    /// refused; payers who want to share a cover pool their funds first.
    CoverBelowNeed = 88,
}
