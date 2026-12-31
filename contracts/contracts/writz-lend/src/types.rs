use soroban_sdk::{contracttype, Address, Bytes, BytesN, Vec};

/// Position lifecycle states.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum PositionStatus {
    Active,
    /// Loan fully repaid; protocol co-signature for BTC release has been emitted.
    Closed,
    /// Unpaid at its maturity, or undercollateralized before it, and
    /// liquidated: the selected rung was proven on Bitcoin and the escrow
    /// settled.
    Liquidated,
    /// The loan was not repaid while it could still be liquidated: the
    /// Bitcoin tip reached 287 blocks before the timelock height with debt
    /// outstanding, and `write_off` took that debt off the books, absorbed
    /// by the reserve and then by the lenders. `usdc_debt` is zero; the
    /// written-off amount is in the `written_off` event. Terminal: it is
    /// never repaid, liquidated or released by the protocol.
    Defaulted,
    /// The keeper's USDC is in escrow until the selected rung is proven on
    /// Bitcoin. `usdc_debt` stays at the debt the liquidation opened with and
    /// earns no interest.
    Liquidating,
}

/// A single BTC-collateralized lending position.
///
/// Stored in per-entry persistent storage keyed by the collateral outpoint.
/// Never stored in a growing collection on the instance - see CertiK warning
/// about unbounded instance storage growth.
#[contracttype]
#[derive(Clone, Debug)]
pub struct Position {
    /// Bitcoin transaction ID (32 bytes, internal/little-endian byte order).
    pub btc_txid: BytesN<32>,
    /// Satoshis locked in the P2WSH output - verified on-chain from raw_tx.
    pub btc_satoshis: u64,
    /// Outstanding USDC debt in stroops (1 USDC = 10_000_000 stroops).
    /// Grows with each interest accrual.
    pub usdc_debt: i128,
    /// The 34-byte P2WSH scriptPubKey (OP_0 + 32-byte script hash) of this deposit.
    /// Used by the backend to identify which UTXO to co-sign for release.
    pub p2wsh_script_pubkey: Bytes,
    /// Absolute Bitcoin block height for the CLTV emergency escape hatch.
    pub timelock_height: u32,
    /// Stellar ledger sequence number at the last interest accrual.
    pub last_update_ledger: u32,
    /// `ProtocolState::borrow_index` when `usdc_debt` was last brought up to
    /// date. Current debt is `usdc_debt * borrow_index / debt_index`.
    pub debt_index: i128,
    /// The depositor's Stellar address (must repay to close the position).
    pub depositor: Address,
    pub status: PositionStatus,
    /// The depositor's 33-byte compressed Bitcoin public key.
    /// Already public information - it's revealed the moment either
    /// spending path is used - so storing it plaintext is not a new privacy
    /// leak. Lets the auto-cosign relayer watcher reconstruct the redeem
    /// script and the user's default return address (a P2WPKH address
    /// derived from this key) from on-chain state alone, without a separate
    /// off-chain "return address" store.
    pub user_pubkey: BytesN<33>,
    /// Index of the collateral output in `btc_txid`.
    pub collateral_vout: u32,
    /// Bitcoin height at which the loan is due: `timelock_height` minus the
    /// `borrow_timelock_margin_blocks` in force at the deposit, or zero if
    /// the margin is larger. Never changes; from this height on `borrow` is
    /// refused and an unpaid loan can be liquidated whatever its health.
    pub maturity_height: u32,
}

/// The pre-signed liquidation transactions of a position, stored beside it
/// for as long as it is.
///
/// With the position, enough to rebuild every rung (`spv_types::ladder`) and
/// check its signature again.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ladder {
    /// Bitcoin output script that receives the borrower's remainder.
    pub payout_spk: Bytes,
    /// `Config::keeper_script_pubkey`, which every rung pays the keeper to.
    pub keeper_spk: Bytes,
    /// The borrower's signature for each rung, `r || s || recovery_id`, in
    /// rung order.
    pub sigs: Vec<BytesN<65>>,
}

/// A stored ladder with what its rungs are built from (`get_ladder`).
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LadderView {
    /// Index of the output every rung spends.
    pub collateral_vout: u32,
    /// Value of that output.
    pub collateral_sats: u64,
    pub payout_spk: Bytes,
    pub keeper_spk: Bytes,
    pub sigs: Vec<BytesN<65>>,
    /// Txid of each rung, internal byte order, in rung order.
    pub rung_txids: Vec<BytesN<32>>,
}

/// Global protocol accounting.
///
/// A single instance stored under `DataKey::Protocol`.
#[contracttype]
#[derive(Clone, Debug)]
pub struct ProtocolState {
    /// Sum of every lender's scaled balance. A lender's USDC value is
    /// `scaled * supply_index / INDEX_ONE`, so interest reaches lenders by
    /// growing `supply_index`, never by touching a per-lender entry. Use
    /// `total_supply_assets` for the pool's supplied USDC.
    pub total_scaled_supply: i128,
    /// Cumulative supply index, scaled by `rates::INDEX_ONE`. Grows by the
    /// lenders' 85% share of the interest each accrual adds to
    /// `total_borrowed`, and falls when a loss exceeds the reserve
    /// (`loss::absorb_loss`), so a lender's balance can go down. The
    /// counterpart of `borrow_index`.
    pub supply_index: i128,
    /// Total outstanding USDC debt across all active positions (in stroops).
    /// Updated on every borrow, repay, accrual, liquidation and write-off.
    pub total_borrowed: i128,
    /// Protocol reserve in USDC (stroops): the share of accrued interest kept
    /// back from lenders (`PROTOCOL_FEE_BP`). The first to absorb a loss, before
    /// the lenders: a written-off debt or a liquidation's shortfall. Nothing
    /// else takes from it.
    pub reserve_usdc: i128,
    /// Cumulative borrow index, scaled by `rates::INDEX_ONE`. It grows at the
    /// borrow rate in force over each interval and is brought up to date
    /// before anything changes utilization, so a past interval is always
    /// priced at the rate that applied during it (GHSA-c9gg-c476-9vc8,
    /// GHSA-frj5-5wmv-wvm3).
    pub borrow_index: i128,
    /// Ledger `borrow_index` was last brought up to date at.
    pub index_ledger: u32,
    /// Uncollected debt, in USDC stroops, that neither the reserve nor the
    /// lenders' assets could absorb. While it is non-zero the pool refuses
    /// new supply and new borrows (`PoolImpaired`). There is no admin
    /// unfreeze: only `cover_loss`, which pays it first, lowers it.
    pub unabsorbed_loss: i128,
    /// The supply index just before the loss that impaired the pool: the
    /// most a `cover_loss` can restore the index to, so a cover never lifts
    /// a lender above the value they held before that loss. `0` when no
    /// recovery is open. Set by `loss::absorb_loss` when a loss moves the
    /// pool from not impaired to impaired, kept by later losses while it
    /// stays impaired, and cleared once the pool is no longer impaired:
    /// by the cover that repairs it, or by the first accrual after interest
    /// lifts the index back to one tenth, which ends the recovery.
    pub recovery_index: i128,
    /// Sum of the debt of every open liquidation escrow (stroops). It left
    /// `total_borrowed` and earns no interest, and until it settles or is
    /// refunded it is neither liquidity nor room under `Config::max_total_borrowed`.
    pub total_pending_liquidation: i128,
}

/// A lender's supply, projected to the current ledger (`get_supply_position`).
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SupplyPosition {
    /// Scaled units the lender holds, as stored. Unchanged by interest.
    pub scaled: i128,
    /// Their current value in USDC stroops:
    /// `floor(scaled * supply_index / 1e18)` at the projected index.
    pub value: i128,
}

/// Pool totals projected to the current ledger (`get_pool_totals`), all in
/// USDC stroops.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PoolTotals {
    /// USDC the lenders hold claim to, principal plus interest.
    pub total_supply_assets: i128,
    /// Outstanding debt, interest included.
    pub total_borrowed: i128,
    /// The protocol's share of the interest.
    pub reserve_usdc: i128,
    /// Liquidity a lender could withdraw or a borrower draw now:
    /// `total_supply_assets - total_borrowed - pending_liquidation`, never
    /// below zero.
    pub available: i128,
    /// Debt of every open liquidation escrow.
    pub pending_liquidation: i128,
}

/// Why a position can be liquidated.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LiquidationTrigger {
    /// The loan is unpaid and the `bitcoin-spv` tip has reached its
    /// `maturity_height`. Reported whenever it holds, whatever the health.
    Maturity,
    /// The loan is not due yet, but its health ratio is below
    /// `Config::liquidation_threshold_bp`.
    Price,
}

/// The terms a liquidation was accepted on (`liquidate`). USDC amounts are in
/// stroops.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LiquidationReceipt {
    pub trigger: LiquidationTrigger,
    /// Outstanding debt, interest included.
    pub debt: i128,
    /// The selected rung: the smallest whose keeper output covers the debt
    /// plus the bonus at the oracle price, or the top one if none does.
    pub rung: u32,
    /// Satoshis that rung pays the keeper.
    pub keeper_sats: u64,
    /// What the keeper puts in escrow for that rung: its value less the bonus.
    pub keeper_pays: i128,
    /// The part of `keeper_pays` above the debt, owed to the borrower.
    pub overshoot: i128,
    /// Debt that `keeper_pays` leaves uncovered. Zero unless not even the top
    /// rung covers.
    pub shortfall: i128,
    /// Txid of that rung, internal byte order.
    pub rung_txid: BytesN<32>,
    /// `Escrow::deadline_height`.
    pub deadline_height: u32,
}

/// The terms `liquidate` would accept now (`quote_liquidation`), with the
/// fields of [`LiquidationReceipt`].
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LiquidationQuote {
    pub trigger: LiquidationTrigger,
    pub debt: i128,
    pub rung: u32,
    pub keeper_sats: u64,
    pub keeper_pays: i128,
    pub overshoot: i128,
    pub shortfall: i128,
    pub rung_txid: BytesN<32>,
    pub deadline_height: u32,
}

/// Where a liquidation escrow stands.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EscrowStatus {
    /// The keeper's USDC is held until the selected rung is proven on Bitcoin.
    Open,
    /// The rung was proven and the USDC released to the lenders.
    Settled,
    /// The rung was not co-signed by the deadline: the position is `Active`
    /// again and the USDC is the keeper's, paid or waiting for
    /// `claim_keeper_refund`.
    Refunded,
}

/// The liquidation of a position (`get_escrow`), on the terms it was opened
/// with. Kept after it settles or is refunded, as the record, until another
/// liquidation of the position replaces it. USDC amounts are in stroops.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Escrow {
    pub keeper: Address,
    pub trigger: LiquidationTrigger,
    pub debt: i128,
    /// USDC the keeper put in.
    pub keeper_pays: i128,
    /// The part of `keeper_pays` above the debt, paid to the depositor at
    /// settlement.
    pub overshoot: i128,
    /// The part of the debt above `keeper_pays`, absorbed at settlement.
    pub shortfall: i128,
    /// Oracle price the rung was selected at, per BTC.
    pub price: i128,
    pub rung: u32,
    /// Satoshis the rung pays the keeper.
    pub keeper_sats: u64,
    /// Txid of the rung, internal byte order: the transaction that settles it.
    pub rung_txid: BytesN<32>,
    /// `bitcoin-spv` tip height when it was opened.
    pub opened_tip: u32,
    /// What the depositor can still collect with `claim_overshoot`. Non-zero
    /// only once settled, when the payment of `overshoot` failed.
    pub overshoot_due: i128,
    /// `bitcoin-spv` tip height from which `refund_liquidation` accepts it,
    /// while its rung is not co-signed.
    pub deadline_height: u32,
    pub status: EscrowStatus,
}

/// The protocol's signature for the rung a liquidation selected.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RungCosignature {
    pub rung: u32,
    /// `r || s || recovery_id`, as the signatures of a [`Ladder`].
    pub sig: BytesN<65>,
}

/// The registered keeper (`get_keeper`).
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeeperInfo {
    /// Stellar address that liquidates.
    pub address: Address,
    /// Bitcoin output script that receives the keeper's payment.
    pub script_pubkey: Bytes,
}

/// Protocol configuration, set at initialization. Most fields are fixed for
/// the contract's lifetime; `relayer`, `borrow_timelock_margin_blocks`,
/// `max_tip_age_secs` and `paused` are admin-mutable via their own setters -
/// see `lib.rs`.
///
/// Stored under `DataKey::Config` in persistent storage.
#[contracttype]
#[derive(Clone, Debug)]
pub struct Config {
    /// Admin address - the only caller the admin setters accept.
    pub admin: Address,
    /// Address of the deployed `bitcoin-spv` Soroban contract.
    pub spv_contract: Address,
    /// Address of the USDC Stellar Asset Contract on this network.
    pub usdc_token: Address,
    /// Address of Reflector's external-prices SEP-40 BTC/USD oracle (see
    /// docs/research/oracle-design.md). Pyth cross-check not yet wired -
    /// single-source until it is.
    pub oracle: Address,
    /// The only address `liquidate` accepts (Phase 1). Fixed for the
    /// contract's lifetime, together with `keeper_script_pubkey`.
    pub keeper: Address,
    /// Bitcoin output script every pre-signed liquidation transaction pays
    /// the keeper to: P2WPKH, P2WSH or P2TR.
    pub keeper_script_pubkey: Bytes,
    /// Address authorized to publish a co-signed release PSBT via
    /// `publish_release_psbt` (the auto-cosign relayer watcher).
    pub relayer: Address,
    /// The protocol's 33-byte compressed Bitcoin co-signing public key - the
    /// key embedded in every Writz redeem script (path A). `deposit` derives
    /// the expected scriptPubKey from it, so it is fixed for the contract's
    /// lifetime; rotating it means deploying a new contract.
    pub protocol_pubkey: BytesN<33>,
    /// Minimum BTC deposit in satoshis, set at deployment (100_000 = 0.001 BTC on mainnet).
    pub min_deposit_satoshis: u64,
    /// Minimum collateral ratio in basis points (15_000 = 150%).
    pub min_collateral_ratio_bp: u32,
    /// Health ratio below which a position can be liquidated before its
    /// maturity (12_000 = 120%).
    pub liquidation_threshold_bp: u32,
    /// Bonus the keeper earns in BTC, on what it pays (1_000 = 10%).
    pub liquidation_bonus_bp: u32,
    /// Minimum SPV confirmation depth before a deposit is accepted, set at deployment (6 on mainnet).
    pub min_confirmations: u32,
    /// When true, `deposit`/`borrow`/`supply_usdc` (new risk-taking actions)
    /// are refused. `repay`/`withdraw_supply`/`liquidate`/
    /// `publish_rung_cosignature`/`settle_liquidation`/`refund_liquidation`/
    /// `claim_overshoot`/`claim_keeper_refund`/`write_off`/
    /// `publish_release_psbt` stay open so users can still exit - a pause is an emergency brake on
    /// new exposure, not a freeze on existing positions. Admin-gated via
    /// `set_paused`. See `docs/architecture/contract-migration-runbook.md`,
    /// Track 2, for why this exists.
    pub paused: bool,
    /// Ceiling on total USDC the pool may have borrowed out, in stroops, debt
    /// pending in a liquidation included. A cap bounds how much bad debt a
    /// price crash can leave behind.
    pub max_total_borrowed: i128,
    /// How long each per-user entry (`Position`, supply balance, release
    /// PSBT) is kept live, in ledgers, from when it is written or last topped
    /// up. Set at deployment: 3,110,400 (180 days) on mainnet, short where
    /// rent is priced high.
    pub entry_ttl_ledgers: u32,
    /// Bitcoin blocks between a new position's maturity and its timelock
    /// height (4,320, about 30 days, by default; never lower). Read only at
    /// deposit, so a change never moves an existing maturity. Admin-mutable
    /// via `set_borrow_timelock_margin`.
    pub borrow_timelock_margin_blocks: u32,
    /// Oldest the `bitcoin-spv` tip may be, in seconds of ledger time, for
    /// `borrow`, `liquidate` and `refund_liquidation` to rely on it (6 hours
    /// by default): its header time for all, and for `borrow` also the ledger
    /// time it last changed. Admin-mutable via `set_max_tip_age`.
    pub max_tip_age_secs: u64,
}

// The cross-contract SPV verification call's return type, `SpvVerificationResult`,
// lives in the shared `spv-types` crate - see that crate's doc comment for why.
