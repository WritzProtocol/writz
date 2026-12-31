use soroban_sdk::{contractevent, Address, Bytes, BytesN, Vec};

use crate::types::LiquidationTrigger;

/// Emitted when a BTC deposit is registered via SPV proof.
#[contractevent(topics = ["deposit"])]
pub struct DepositEvent {
    #[topic]
    pub txid:             BytesN<32>,
    pub btc_satoshis:     u64,
    pub timelock_height:  u32,
    pub vout:             u32,
    pub maturity_height:  u32,
}

/// Emitted after `deposit` with the position's pre-signed liquidation
/// transactions. With the position and the protocol key, enough to rebuild
/// each rung and check its signature.
#[contractevent(topics = ["ladder_stored"])]
pub struct LadderStoredEvent {
    #[topic]
    pub txid:       BytesN<32>,
    pub vout:       u32,
    pub payout_spk: Bytes,
    pub keeper_spk: Bytes,
    pub rung_txids: Vec<BytesN<32>>,
    pub sigs:       Vec<BytesN<65>>,
}

/// Emitted when a borrower draws USDC against a BTC position.
#[contractevent(topics = ["borrow"])]
pub struct BorrowEvent {
    #[topic]
    pub txid:        BytesN<32>,
    pub borrower:    Address,
    pub usdc_amount: i128,
    pub vout:        u32,
}

/// Emitted when a repayment fully clears the outstanding debt.
///
/// The Writz backend monitors this event to co-sign the Bitcoin release
/// transaction (spending path A: protocol key + user key).
#[contractevent(topics = ["repay_full"])]
pub struct RepayFullEvent {
    #[topic]
    pub txid:                BytesN<32>,
    pub repayer:             Address,
    pub p2wsh_script_pubkey: Bytes,
    pub vout:                u32,
}

/// Emitted when a partial repayment reduces but does not clear the debt.
#[contractevent(topics = ["repay"])]
pub struct RepayEvent {
    #[topic]
    pub txid:        BytesN<32>,
    pub usdc_amount: i128,
    pub vout:        u32,
}

/// Emitted when the keeper opens a liquidation: its USDC is in escrow, and
/// the debt is pending until the selected rung is proven on Bitcoin.
#[contractevent(topics = ["liquidation_opened"])]
pub struct LiquidationOpenedEvent {
    #[topic]
    pub txid:        BytesN<32>,
    #[topic]
    pub keeper:      Address,
    pub vout:        u32,
    pub trigger:     LiquidationTrigger,
    /// Debt moved out of `total_borrowed`, interest included (stroops).
    pub debt:        i128,
    /// USDC the keeper has in escrow (stroops).
    pub keeper_pays: i128,
    /// Oracle price the rung was selected at, in USDC stroops per BTC.
    pub price:       i128,
    pub rung:        u32,
    /// Satoshis the rung pays the keeper.
    pub keeper_sats: u64,
    /// Txid of the rung, internal byte order.
    pub rung_txid:   BytesN<32>,
    pub tip_height:  u32,
    /// Tip height from which the escrow can be refunded (`refund_liquidation`).
    pub deadline_height: u32,
}

/// Emitted when the protocol's signature for the selected rung is stored
/// (`publish_rung_cosignature`). From here on `get_liquidation_tx` returns a
/// transaction anyone can broadcast.
#[contractevent(topics = ["rung_cosigned"])]
pub struct RungCosignedEvent {
    #[topic]
    pub txid:      BytesN<32>,
    pub vout:      u32,
    pub rung:      u32,
    /// Txid of the rung, internal byte order. Signing does not change it.
    pub rung_txid: BytesN<32>,
    /// `r || s || recovery_id`.
    pub sig:       BytesN<65>,
}

/// Emitted when a proof of the selected rung settles a liquidation.
///
/// The lenders can use `to_lenders` from here on. `shortfall` is the debt it
/// leaves uncovered, absorbed by the reserve and then the lenders.
#[contractevent(topics = ["liquidation_settled"])]
pub struct LiquidationSettledEvent {
    #[topic]
    pub txid:           BytesN<32>,
    pub vout:           u32,
    pub rung_txid:      BytesN<32>,
    pub block_hash:     BytesN<32>,
    pub block_height:   u32,
    pub confirmations:  u32,
    pub to_lenders:     i128,
    pub overshoot:      i128,
    pub shortfall:      i128,
    /// `false` when the depositor could not receive `overshoot`, which then
    /// waits for `claim_overshoot`. `true` when there was none.
    pub overshoot_paid: bool,
}

/// Emitted when an open liquidation is undone because its rung was not
/// co-signed in time (`refund_liquidation`). The position is `Active` again
/// with the debt the liquidation opened with.
#[contractevent(topics = ["liquidation_refunded"])]
pub struct LiquidationRefundedEvent {
    #[topic]
    pub txid:        BytesN<32>,
    #[topic]
    pub keeper:      Address,
    pub vout:        u32,
    /// `Escrow::keeper_pays`, whole.
    pub amount:      i128,
    /// The `bitcoin-spv` tip height the deadline was measured against.
    pub tip_height:  u32,
    /// `false` when the keeper could not receive `amount`, which then waits
    /// for `claim_keeper_refund`.
    pub refund_paid: bool,
}

/// Emitted when `claim_keeper_refund` pays a keeper what refunds could not.
#[contractevent(topics = ["keeper_refund_claimed"])]
pub struct KeeperRefundClaimedEvent {
    #[topic]
    pub keeper: Address,
    pub amount: i128,
}

/// Emitted when `claim_overshoot` pays the depositor what settlement could not.
#[contractevent(topics = ["overshoot_claimed"])]
pub struct OvershootClaimedEvent {
    #[topic]
    pub txid:      BytesN<32>,
    #[topic]
    pub depositor: Address,
    pub vout:      u32,
    pub amount:    i128,
}

/// Emitted when a defaulted position's debt is written off (`write_off`).
///
/// The three shares add up to `debt`: the reserve absorbs first, the lenders
/// next through the supply index, and any remainder is `unabsorbed`. A lender
/// balance changes by the ratio of `supply_index_after` to
/// `supply_index_before`. No USDC moves and the Bitcoin collateral is not
/// touched: the borrower can reclaim it through the timelock path.
#[contractevent(topics = ["written_off"])]
pub struct WrittenOffEvent {
    #[topic]
    pub txid:                BytesN<32>,
    /// Debt taken off the books, interest included, in USDC stroops.
    pub debt:                i128,
    pub from_reserve:        i128,
    pub from_lenders:        i128,
    /// Added to `ProtocolState::unabsorbed_loss`.
    pub unabsorbed:          i128,
    pub supply_index_before: i128,
    pub supply_index_after:  i128,
    /// The `bitcoin-spv` tip height the default was measured against.
    pub tip_height:          u32,
    pub vout:                u32,
    /// Whether the pool refuses new supply and borrows after this loss.
    pub impaired_after:      bool,
    /// The most a `cover_loss` can restore the supply index to, or `0` when
    /// no recovery is open (`ProtocolState::recovery_index`).
    pub recovery_index:      i128,
}

/// Emitted when `cover_loss` brings USDC into an impaired pool. `used` is
/// what the pool kept: `to_unabsorbed` paid against `unabsorbed_loss`, then
/// `to_lenders` raising `supply_index`. `refunded` is the rest of the amount
/// `from` signed for, sent back to them in the same call.
#[contractevent(topics = ["loss_covered"])]
pub struct LossCoveredEvent {
    #[topic]
    pub from:                Address,
    pub used:                i128,
    pub refunded:            i128,
    pub to_unabsorbed:       i128,
    pub to_lenders:          i128,
    pub supply_index_before: i128,
    pub supply_index_after:  i128,
    /// The target the index was restored to.
    pub recovery_index:      i128,
    pub unabsorbed_after:    i128,
    /// Whether the pool still refuses new supply and borrows.
    pub impaired_after:      bool,
}

/// Emitted when a lender supplies USDC to the pool.
///
/// Closes a gap noted in `docs/architecture/contract-migration-runbook.md`:
/// without this event, lenders could not be enumerated off-chain at all
/// (`get_supply_balance` requires already knowing the address).
#[contractevent(topics = ["supply"])]
pub struct SupplyEvent {
    #[topic]
    pub supplier:            Address,
    pub usdc_amount:         i128,
    /// Scaled units minted to the supplier: `usdc_amount * INDEX_ONE / supply_index`,
    /// rounded down. Summing them per supplier, minus the withdrawn ones,
    /// rebuilds `get_supply_balance` without reading the contract.
    pub scaled_amount:       i128,
    /// The supply index the amount was scaled at, after accrual.
    pub supply_index:        i128,
    /// Total lender assets after the supply, at that index.
    pub total_supply_assets: i128,
}

/// Emitted when a lender withdraws USDC from the pool.
#[contractevent(topics = ["withdraw"])]
pub struct WithdrawEvent {
    #[topic]
    pub supplier:            Address,
    pub usdc_amount:         i128,
    /// Scaled units burned from the supplier's balance.
    pub scaled_amount:       i128,
    /// The supply index the amount was scaled at, after accrual.
    pub supply_index:        i128,
    /// Total lender assets after the withdrawal, at that index.
    pub total_supply_assets: i128,
}

/// Emitted when the admin pauses or unpauses new deposits/borrows/supply.
/// Existing positions are never affected by a pause - see `Config::paused`.
#[contractevent(topics = ["paused_set"])]
pub struct PausedSetEvent {
    #[topic]
    pub admin:  Address,
    pub paused: bool,
}

/// Emitted when the admin changes the oracle contract address.
/// Since `get_btc_price_stroops` calls this address live for every
/// price-dependent operation, a change here is a change in real collateral
/// pricing and should be observable off-chain - see `set_oracle`.
#[contractevent(topics = ["oracle_set"])]
pub struct OracleSetEvent {
    #[topic]
    pub admin:      Address,
    pub new_oracle: Address,
}

/// Emitted when the admin changes the per-user entry window. It applies to
/// entries written or touched after the change; existing TTLs are left as
/// they are - see `set_entry_ttl`.
#[contractevent(topics = ["entry_ttl_set"])]
pub struct EntryTtlSetEvent {
    #[topic]
    pub admin:             Address,
    pub entry_ttl_ledgers: u32,
}

/// Emitted when the admin changes the cap on total outstanding borrows - see
/// `set_max_total_borrowed`.
#[contractevent(topics = ["max_total_borrowed_set"])]
pub struct MaxTotalBorrowedSetEvent {
    #[topic]
    pub admin:              Address,
    pub max_total_borrowed: i128,
}

/// Emitted when the admin changes how many Bitcoin blocks before its timelock
/// a position created from now on matures - see `set_borrow_timelock_margin`.
#[contractevent(topics = ["borrow_timelock_margin_set"])]
pub struct BorrowTimelockMarginSetEvent {
    #[topic]
    pub admin:                         Address,
    pub borrow_timelock_margin_blocks: u32,
}

/// Emitted when the admin changes how old the `bitcoin-spv` tip may be, in
/// seconds, for `borrow` and `liquidate` to rely on it - see `set_max_tip_age`.
#[contractevent(topics = ["max_tip_age_set"])]
pub struct MaxTipAgeSetEvent {
    #[topic]
    pub admin:            Address,
    pub max_tip_age_secs: u64,
}

/// Emitted when the admin changes the relayer allowed to call
/// `publish_release_psbt` - see `set_relayer`.
#[contractevent(topics = ["relayer_set"])]
pub struct RelayerSetEvent {
    #[topic]
    pub admin:       Address,
    pub new_relayer: Address,
}

/// Emitted when the admin changes the `bitcoin-spv` contract that verifies
/// deposits and liquidation settlements - see `set_spv_contract`.
#[contractevent(topics = ["spv_contract_set"])]
pub struct SpvContractSetEvent {
    #[topic]
    pub admin:            Address,
    pub new_spv_contract: Address,
}

/// Emitted when the admin sets, changes or clears (`None`) the guardian -
/// see `set_guardian`.
#[contractevent(topics = ["guardian_set"])]
pub struct GuardianSetEvent {
    #[topic]
    pub admin:    Address,
    pub guardian: Option<Address>,
}

/// Emitted when the guardian pauses the pool - see `guardian_pause`. Only
/// emitted when the call actually paused it: a call on an already paused
/// pool changes nothing and emits nothing.
#[contractevent(topics = ["guardian_paused"])]
pub struct GuardianPausedEvent {
    #[topic]
    pub guardian: Address,
}
