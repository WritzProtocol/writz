#![no_std]

mod error;
mod events;
mod ladder;
mod liquidation;
mod loss;
mod oracle;
mod rates;
mod storage;
mod types;

#[cfg(test)]
mod test;

use error::WritzLendError;
use events::{
    BorrowEvent, BorrowTimelockMarginSetEvent, DepositEvent, EntryTtlSetEvent, GuardianPausedEvent,
    GuardianSetEvent, KeeperRefundClaimedEvent, LadderStoredEvent, LiquidationOpenedEvent,
    LiquidationRefundedEvent, LiquidationSettledEvent,
    LossCoveredEvent, MaxTipAgeSetEvent, MaxTotalBorrowedSetEvent, OracleSetEvent,
    OvershootClaimedEvent, PausedSetEvent, RelayerSetEvent, RepayEvent, RepayFullEvent, RungCosignedEvent,
    SpvContractSetEvent, SupplyEvent, WithdrawEvent, WrittenOffEvent,
};
use oracle::{collateral_value_stroops, get_btc_price_stroops, health_ratio_bp};
use rates::{borrow_rate_bp, supply_rate_bp, total_supply_assets};
use soroban_sdk::{
    contract, contractimpl, panic_with_error, token, Address, Bytes, BytesN, Env, IntoVal, Symbol, Val,
    Vec,
};
use spv_types::{btc_parser, key_proof, script, Outpoint, SpvVerificationResult, TipStatus};
use storage::{create_position, get_config, get_escrow, get_ladder, get_position, get_protocol, get_release_psbt,
               get_rung_cosignature, get_supply_balance, has_ladder, ladder_window, set_config, set_escrow,
               set_position, set_protocol, set_release_psbt, set_rung_cosignature, set_supply_balance};
use types::{Config, Escrow, EscrowStatus, KeeperInfo, Ladder, LadderView, LiquidationQuote, LiquidationReceipt,
            LiquidationTrigger, PoolTotals, Position, PositionStatus, ProtocolState, RungCosignature, SupplyPosition};

/// Highest `min_confirmations` the constructor accepts (the relayer serves
/// SPV proofs for 1 to 20 confirmations).
pub const MAX_MIN_CONFIRMATIONS: u32 = 20;
/// Lowest `min_deposit_satoshis` the constructor accepts: the smallest deposit
/// whose 10 liquidation transactions keep every output above the dust limit,
/// whatever script the borrower is paid to. A lower minimum would accept
/// Bitcoin into a script that `deposit` then refuses.
pub const MIN_DEPOSIT_FLOOR_SATS: u64 = 6_581;
pub use storage::{LEDGERS_PER_DAY, MAX_ENTRY_TTL_LEDGERS, MIN_ENTRY_TTL_LEDGERS};

// Time ordering between a loan and its Bitcoin timelock H. The recovery path
// of the Writz script can be mined from block H + 1, so from a tip T there
// are H - T blocks left in which anything the protocol does on Bitcoin can
// still confirm before the borrower can exit alone.

/// Blocks (about 30 days) between a position's maturity and its timelock
/// height: `deposit` stores `maturity_height = H - borrow_timelock_margin_blocks`
/// and `borrow` requires `tip < maturity_height`, the height from which
/// `liquidate` accepts an unpaid loan whatever its health. Also the lowest
/// value `set_borrow_timelock_margin` accepts, so the margin can be raised,
/// never lowered below this.
pub const DEFAULT_BORROW_TIMELOCK_MARGIN_BLOCKS: u32 = 4_320;
/// Blocks (about 2 days) before the timelock height after which no
/// liquidation is accepted: `liquidate` requires
/// `H >= tip + LIQUIDATION_CUTOFF_BLOCKS`.
pub const LIQUIDATION_CUTOFF_BLOCKS: u32 = 288;
/// Blocks (about 1 day) after a liquidation opens from which
/// `refund_liquidation` accepts it, if its rung is still not co-signed.
/// Below `LIQUIDATION_CUTOFF_BLOCKS`, so the deadline is always at least 144
/// blocks before the timelock height.
pub const SETTLEMENT_WINDOW_BLOCKS: u32 = 144;
/// Default oldest age, in seconds, of the `bitcoin-spv` tip that `borrow`,
/// `liquidate` and `refund_liquidation` will rely on: of its header time for
/// all, and for `borrow` also of the ledger time the tip last changed.
pub const DEFAULT_MAX_TIP_AGE_SECS: u64 = 6 * 60 * 60;
/// Bounds of `set_max_tip_age`: 1 to 48 hours.
pub const MIN_MAX_TIP_AGE_SECS: u64 = 60 * 60;
pub const MAX_MAX_TIP_AGE_SECS: u64 = 48 * 60 * 60;

#[contract]
pub struct WritzLendContract;

#[contractimpl]
impl WritzLendContract {
    // ── Initialization ────────────────────────────────────────────────────────

    /// Runs exactly once, atomically, as part of deployment (`__constructor`):
    /// no separate initialize transaction exists for anyone to front-run
    /// (GHSA-422m-f73x-fh58).
    ///
    /// # Parameters
    /// - `admin`          - The only caller the admin setters accept.
    /// - `spv_contract`   - Deployed `bitcoin-spv` Soroban contract address.
    /// - `usdc_token`     - USDC Stellar Asset Contract address.
    /// - `oracle`         - Reflector's external-prices SEP-40 oracle address
    ///                       (see docs/research/oracle-design.md). Pyth
    ///                       cross-check not yet wired - single-source until
    ///                       it is.
    /// - `keeper`         - Trusted liquidation keeper (Phase 1). Fixed for the
    ///                       contract's lifetime.
    /// - `keeper_script_pubkey` - Bitcoin output script the keeper is paid to:
    ///                       P2WPKH, P2WSH or P2TR, else
    ///                       `InvalidKeeperScript`. Fixed like `keeper`,
    ///                       because borrowers sign transactions that pay it.
    /// - `relayer`        - Auto-cosign relayer watcher address.
    /// - `protocol_pubkey`- The protocol's 33-byte compressed Bitcoin
    ///                       co-signing key; every deposit must be locked
    ///                       under a script that contains it.
    /// - `min_confirmations` - Bitcoin confirmations a deposit needs before
    ///                       `bitcoin-spv` accepts it (6 on mainnet).
    ///                       1..=`MAX_MIN_CONFIRMATIONS`.
    /// - `min_deposit_satoshis` - Smallest deposit output accepted (100,000
    ///                       on mainnet). At least `MIN_DEPOSIT_FLOOR_SATS`,
    ///                       so every liquidation transaction can be built.
    /// - `entry_ttl_ledgers` - How long each per-user entry (a deposit's
    ///                       `Position`, a lender's supply balance, a release
    ///                       PSBT) is kept live, in ledgers, from when it is
    ///                       written or last topped up. The creating
    ///                       transaction pays rent for this window. 3,110,400
    ///                       (180 days, the network maximum) on mainnet; a
    ///                       short window where rent is priced high (testnet).
    ///                       `MIN_ENTRY_TTL_LEDGERS..=MAX_ENTRY_TTL_LEDGERS`.
    ///                       An entry that outlives its window is archived,
    ///                       not deleted, and is restored before any call can
    ///                       read it again.
    pub fn __constructor(
        env: Env,
        admin: Address,
        spv_contract: Address,
        usdc_token: Address,
        oracle: Address,
        keeper: Address,
        keeper_script_pubkey: Bytes,
        relayer: Address,
        protocol_pubkey: BytesN<33>,
        min_confirmations: u32,
        min_deposit_satoshis: u64,
        entry_ttl_ledgers: u32,
    ) {
        if !script::is_compressed_pubkey(&protocol_pubkey) {
            panic_with_error!(&env, WritzLendError::InvalidProtocolPubkey);
        }
        if !script::is_keeper_script(&keeper_script_pubkey) {
            panic_with_error!(&env, WritzLendError::InvalidKeeperScript);
        }
        if min_confirmations == 0
            || min_confirmations > MAX_MIN_CONFIRMATIONS
            || min_deposit_satoshis < MIN_DEPOSIT_FLOOR_SATS
        {
            panic_with_error!(&env, WritzLendError::InvalidDepositParams);
        }
        if !(MIN_ENTRY_TTL_LEDGERS..=MAX_ENTRY_TTL_LEDGERS).contains(&entry_ttl_ledgers) {
            panic_with_error!(&env, WritzLendError::InvalidEntryTtl);
        }
        set_config(
            &env,
            &Config {
                admin,
                spv_contract,
                usdc_token,
                oracle,
                keeper,
                keeper_script_pubkey,
                relayer,
                protocol_pubkey,
                min_deposit_satoshis,
                min_collateral_ratio_bp: 15_000,      // 150%
                liquidation_threshold_bp: 12_000,     // 120%
                liquidation_bonus_bp: 1_000,          // 10%
                min_confirmations,
                paused: false,
                max_total_borrowed: 500_000_000_000, // 50,000 USDC - the launch cap in docs/research/tokenomics-fee-model.md
                entry_ttl_ledgers,
                borrow_timelock_margin_blocks: DEFAULT_BORROW_TIMELOCK_MARGIN_BLOCKS,
                max_tip_age_secs: DEFAULT_MAX_TIP_AGE_SECS,
            },
        );
    }

    // ── Deposit ───────────────────────────────────────────────────────────────

    /// Register a BTC deposit by submitting an SPV proof.
    ///
    /// The contract:
    /// 1. Rebuilds the Writz redeem script from the configured protocol key,
    ///    `user_pubkey` and `timelock_height`, and requires
    ///    `p2wsh_script_pubkey` to be exactly its P2WSH - so the collateral is
    ///    provably locked under the protocol's co-signing key.
    /// 2. Calls the `bitcoin-spv` contract to verify the transaction inclusion,
    ///    and requires the timelock to lie 1,008..=105,000 blocks above the
    ///    block that confirmed the deposit.
    /// 3. Parses the raw transaction on-chain to find the one P2WSH output
    ///    matching `p2wsh_script_pubkey` and read the deposited satoshi
    ///    amount.
    /// 4. Rebuilds the 10 liquidation transactions of that output and requires
    ///    `ladder` to hold the depositor's signature over each.
    /// 5. Records the output in the `bitcoin-spv` replay registry, so it can
    ///    never back a position in this or any other Writz pool again.
    /// 6. Creates the `Position` and `Ladder` entries in persistent storage.
    ///
    /// After this call succeeds the user can borrow USDC against the position.
    ///
    /// The stored signatures are public, and each needs only the protocol key's
    /// signature to spend the output, from this call until the Bitcoin is
    /// spent, also after the position is closed. A rung pays only the keeper
    /// and `payout_spk`, in its own shares.
    ///
    /// # Parameters
    /// - `depositor`          - Stellar address of the depositor (must authorize).
    /// - `block_hash`         - Hash of the Bitcoin block holding the deposit; it must
    ///                          already be stored and on the best chain in `bitcoin-spv`.
    /// - `merkle_proof`       - Sibling hashes for the Merkle inclusion proof.
    /// - `tx_index`           - 0-based index of the transaction in its block.
    /// - `raw_tx`             - Non-witness serialization of the Bitcoin transaction.
    /// - `p2wsh_script_pubkey`- 34-byte P2WSH scriptPubKey (OP_0 + 32-byte hash)
    ///                          of the deposit output. Must equal the P2WSH of
    ///                          the Writz redeem script for the other arguments.
    /// - `timelock_height`    - Bitcoin block height of the CLTV escape hatch.
    /// - `user_pubkey`        - Depositor's 33-byte compressed Bitcoin public
    ///                          key. Already public the moment
    ///                          either spending path is used; stored so the
    ///                          auto-cosign relayer watcher can reconstruct
    ///                          the redeem script and return address without
    ///                          a separate off-chain store. Must differ
    ///                          from the protocol key (`UserKeyIsProtocolKey`).
    /// - `key_sig`            - Bitcoin signed message by `user_pubkey` over this
    ///                          contract, `depositor` and the txid
    ///                          (`spv_types::key_proof`).
    /// - `payout_spk`         - Bitcoin output script the depositor's remainder
    ///                          is paid to if the position is liquidated:
    ///                          P2WPKH, P2WSH or P2TR, and neither the deposit
    ///                          script nor the keeper's. The contract cannot
    ///                          tell whether the depositor can spend it.
    /// - `ladder`             - Signature by `user_pubkey` over each of the 10
    ///                          liquidation transactions, in rung order, each
    ///                          `r || s || recovery_id` with a low s
    ///                          (`spv_types::ladder`).
    pub fn deposit(
        env: Env,
        depositor: Address,
        block_hash: BytesN<32>,
        merkle_proof: Vec<BytesN<32>>,
        tx_index: u32,
        raw_tx: Bytes,
        p2wsh_script_pubkey: Bytes,
        timelock_height: u32,
        user_pubkey: BytesN<33>,
        key_sig: BytesN<65>,
        payout_spk: Bytes,
        ladder: Vec<BytesN<65>>,
    ) -> Result<Outpoint, WritzLendError> {
        depositor.require_auth();

        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if config.paused {
            return Err(WritzLendError::Paused);
        }

        // Validate the scriptPubKey is P2WSH-shaped (OP_0 0x20 <32 bytes>).
        if p2wsh_script_pubkey.len() != 34
            || p2wsh_script_pubkey.get(0) != Some(0x00)
            || p2wsh_script_pubkey.get(1) != Some(0x20)
        {
            return Err(WritzLendError::InvalidScriptPubKey);
        }

        // The output must be locked under the Writz script: the protocol's
        // co-signing key, this depositor's key and this timelock. Deriving it
        // here (rather than trusting the caller) is what stops a depositor
        // from pledging BTC they can spend alone, or someone else's UTXO.
        if !script::is_compressed_pubkey(&user_pubkey) {
            return Err(WritzLendError::InvalidUserPubkey);
        }
        // Every key in the script must be distinct: a user key equal to the
        // protocol key would let the holder of that one key complete the
        // cooperative path alone.
        if user_pubkey == config.protocol_pubkey {
            return Err(WritzLendError::UserKeyIsProtocolKey);
        }
        let expected_spk = script::p2wsh_script_pubkey(
            &env,
            &config.protocol_pubkey,
            &user_pubkey,
            timelock_height,
        );
        if p2wsh_script_pubkey != expected_spk {
            return Err(WritzLendError::ScriptPubKeyMismatch);
        }

        // 1. Cross-contract SPV verification.
        let spv_result = verify_inclusion(&env, &config, block_hash, merkle_proof, tx_index, raw_tx.clone());
        let txid = spv_result.txid;

        // The CLTV escape hatch must not be an instant exit, nor absurdly
        // far away: bound it relative to the block that confirmed the deposit.
        if !script::timelock_in_bounds(timelock_height, spv_result.block_height) {
            return Err(WritzLendError::InvalidTimelock);
        }

        // The caller must prove they control `user_pubkey`: otherwise anyone
        // watching Bitcoin could register someone else's Writz deposit as
        // their own position (GHSA-862g-739q-x6h8). See spv-types::key_proof.
        let key_msg = key_proof::deposit_message(&env, &env.current_contract_address(), &depositor, &txid);
        if !key_proof::signed_by(&env, &key_msg, &key_sig, &user_pubkey) {
            return Err(WritzLendError::InvalidKeyProof);
        }

        // 2. Parse the raw transaction on-chain to find the P2WSH output, and
        //    reject an output that already backs a position here.
        let (vout, btc_satoshis, matches) =
            btc_parser::find_p2wsh_output_indexed(&raw_tx, &p2wsh_script_pubkey)
                .ok_or(WritzLendError::OutputNotFound)?;
        if matches > 1 {
            return Err(WritzLendError::VaultOutputAmbiguous);
        }
        let outpoint = Outpoint { txid, vout };
        let ttl = config.entry_ttl_ledgers;
        if get_position(&env, &outpoint, ttl).is_some() {
            return Err(WritzLendError::PositionAlreadyExists);
        }

        // 3. Enforce minimum deposit.
        if btc_satoshis < config.min_deposit_satoshis {
            return Err(WritzLendError::DepositTooSmall);
        }

        // 4. Check the ladder against the position it would liquidate, before
        //    the output is recorded anywhere.
        let pos = Position {
            btc_txid: outpoint.txid.clone(),
            btc_satoshis,
            usdc_debt: 0,
            p2wsh_script_pubkey,
            timelock_height,
            last_update_ledger: env.ledger().sequence(),
            debt_index: rates::INDEX_ONE,
            depositor,
            status: PositionStatus::Active,
            user_pubkey,
            collateral_vout: vout,
            maturity_height: timelock_height.saturating_sub(config.borrow_timelock_margin_blocks),
        };
        let ladder = Ladder { payout_spk, keeper_spk: config.keeper_script_pubkey, sigs: ladder };
        let rung_txids = ladder::check(&env, &config.protocol_pubkey, &pos, &ladder)?;

        // 5. Record the output in the light client's Writz namespace, shared
        //    by every Writz pool on it. The light client re-checks the script
        //    and the key proof and refuses an output already recorded, so the
        //    same output never backs two positions.
        env.invoke_contract::<BytesN<32>>(
            &config.spv_contract,
            &Symbol::new(&env, "consume_writz_outpoint"),
            (
                env.current_contract_address(),
                pos.depositor.clone(),
                raw_tx,
                vout,
                config.protocol_pubkey,
                pos.user_pubkey.clone(),
                timelock_height,
                key_sig,
            )
                .into_val(&env),
        );

        // 6. Create the position and its ladder.
        let window = ladder_window(timelock_height, spv_result.block_height, ttl);
        create_position(&env, &outpoint, &pos, &ladder, window);

        DepositEvent {
            txid:            outpoint.txid.clone(),
            btc_satoshis:    pos.btc_satoshis,
            timelock_height: pos.timelock_height,
            vout,
            maturity_height: pos.maturity_height,
        }
        .publish(&env);
        LadderStoredEvent {
            txid:       outpoint.txid.clone(),
            vout,
            payout_spk: ladder.payout_spk,
            keeper_spk: ladder.keeper_spk,
            rung_txids,
            sigs:       ladder.sigs,
        }
        .publish(&env);

        Ok(outpoint)
    }

    // ── USDC supply ───────────────────────────────────────────────────────────

    /// Lender supplies USDC to the pool, making it available for borrowing.
    /// The deposit is stored as scaled units, so the lender's balance grows
    /// with `supply_index` as borrowers pay interest, and falls with it if a
    /// written-off debt or a liquidation's shortfall exceeds the reserve.
    ///
    /// Refused with `PoolImpaired` while the supply index is below one tenth
    /// of its starting value or a loss was left unabsorbed (see `write_off`
    /// and `cover_loss`).
    pub fn supply_usdc(
        env: Env,
        supplier: Address,
        amount: i128,
    ) -> Result<(), WritzLendError> {
        supplier.require_auth();
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if config.paused {
            return Err(WritzLendError::Paused);
        }

        let mut proto = get_protocol(&env);
        // Credit the interval that just ended to the existing lenders before
        // this supply joins them, so a supply earns nothing from the past.
        accrue_global(&env, &mut proto);
        if loss::is_impaired(&proto) {
            return Err(WritzLendError::PoolImpaired);
        }

        let scaled = amount.saturating_mul(rates::INDEX_ONE) / proto.supply_index;
        if scaled <= 0 {
            return Err(WritzLendError::ZeroShareAmount);
        }

        let token = token::Client::new(&env, &config.usdc_token);
        token.transfer(&supplier, &env.current_contract_address(), &amount);

        proto.total_scaled_supply = proto.total_scaled_supply.saturating_add(scaled);
        set_protocol(&env, &proto);

        let ttl = config.entry_ttl_ledgers;
        let bal = get_supply_balance(&env, &supplier, ttl);
        set_supply_balance(&env, &supplier, bal.saturating_add(scaled), ttl);

        SupplyEvent {
            supplier,
            usdc_amount: amount,
            scaled_amount: scaled,
            supply_index: proto.supply_index,
            total_supply_assets: total_supply_assets(&proto, proto.supply_index),
        }
        .publish(&env);

        Ok(())
    }

    /// Lender withdraws USDC from the pool, up to the current value of their
    /// scaled balance (principal plus accrued interest).
    pub fn withdraw_supply(
        env: Env,
        supplier: Address,
        amount: i128,
    ) -> Result<(), WritzLendError> {
        supplier.require_auth();
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if amount <= 0 {
            return Err(WritzLendError::ZeroShareAmount);
        }

        let mut proto = get_protocol(&env);
        // Price the interval that just ended before withdrawal moves utilization.
        accrue_global(&env, &mut proto);

        let ttl = config.entry_ttl_ledgers;
        let scaled_bal = get_supply_balance(&env, &supplier, ttl);
        let value = scaled_bal.saturating_mul(proto.supply_index) / rates::INDEX_ONE;
        if amount > value {
            return Err(WritzLendError::InsufficientSupply);
        }

        if amount > available(&proto) {
            return Err(WritzLendError::InsufficientLiquidity);
        }

        // Withdrawing the whole displayed value burns the whole balance, so it
        // can never fail on rounding. Otherwise burn rounds up, in the pool's favour.
        let burn = if amount == value {
            scaled_bal
        } else {
            let up = amount
                .saturating_mul(rates::INDEX_ONE)
                .saturating_add(proto.supply_index - 1)
                / proto.supply_index;
            up.min(scaled_bal)
        };

        set_supply_balance(&env, &supplier, scaled_bal - burn, ttl);
        proto.total_scaled_supply = proto.total_scaled_supply.saturating_sub(burn);
        set_protocol(&env, &proto);

        let token = token::Client::new(&env, &config.usdc_token);
        token.transfer(&env.current_contract_address(), &supplier, &amount);

        WithdrawEvent {
            supplier,
            usdc_amount: amount,
            scaled_amount: burn,
            supply_index: proto.supply_index,
            total_supply_assets: total_supply_assets(&proto, proto.supply_index),
        }
        .publish(&env);

        Ok(())
    }

    // ── Borrow ────────────────────────────────────────────────────────────────

    /// Borrow USDC against an existing BTC deposit.
    ///
    /// The resulting debt must keep the position's collateral ratio at or above
    /// `min_collateral_ratio_bp` (150%).  Interest starts accruing immediately.
    ///
    /// Only the depositor who created the position can borrow against it, and
    /// only while its ladder is stored (`LadderMissing`).
    ///
    /// Every borrow, including a top-up of an existing loan, also requires
    /// the `bitcoin-spv` tip to be below the position's `maturity_height`,
    /// fixed at deposit (4,320 blocks before the timelock height H by
    /// default), and the tip to be at most `max_tip_age_secs` old by its
    /// header time and by the ledger time it last changed. Otherwise it
    /// fails with `TimelockTooSoon`, `StaleBitcoinTip` (no tip, or an old
    /// header) or `BitcoinTipNotUpdated` (no new tip for too long). A
    /// position deposited at or after its maturity can never borrow; its
    /// depositor closes it with a zero `repay`.
    ///
    /// A zero or negative `usdc_amount` is refused with `InvalidBorrowAmount`,
    /// and any borrow with `PoolImpaired` while the supply index is below one
    /// tenth of its starting value or a loss was left unabsorbed (see
    /// `write_off`).
    pub fn borrow(
        env: Env,
        borrower: Address,
        outpoint: Outpoint,
        usdc_amount: i128,
    ) -> Result<(), WritzLendError> {
        borrower.require_auth();
        if usdc_amount <= 0 {
            return Err(WritzLendError::InvalidBorrowAmount);
        }
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if config.paused {
            return Err(WritzLendError::Paused);
        }

        let ttl = config.entry_ttl_ledgers;
        let mut pos = get_position(&env, &outpoint, ttl).ok_or(WritzLendError::PositionNotFound)?;
        if pos.status != PositionStatus::Active {
            return Err(WritzLendError::PositionNotActive);
        }
        if pos.depositor != borrower {
            return Err(WritzLendError::Unauthorized);
        }
        // No loan without the transactions that can liquidate it.
        if !has_ladder(&env, &outpoint) {
            return Err(WritzLendError::LadderMissing);
        }

        let tip = fresh_tip(&env, &config)?;
        if env.ledger().timestamp() > tip.updated_at.saturating_add(config.max_tip_age_secs) {
            return Err(WritzLendError::BitcoinTipNotUpdated);
        }
        if tip.height >= pos.maturity_height {
            return Err(WritzLendError::TimelockTooSoon);
        }

        let mut proto = get_protocol(&env);

        // Accrue interest first so the collateral check is accurate.
        accrue_position_interest(&env, &mut pos, &mut proto);
        if loss::is_impaired(&proto) {
            return Err(WritzLendError::PoolImpaired);
        }

        // Check pool has enough liquidity.
        if usdc_amount > available(&proto) {
            return Err(WritzLendError::InsufficientLiquidity);
        }
        // Debt being liquidated is still exposure until it settles.
        let exposure = proto.total_borrowed.saturating_add(proto.total_pending_liquidation);
        if exposure.saturating_add(usdc_amount) > config.max_total_borrowed {
            return Err(WritzLendError::ExposureCapExceeded);
        }

        // Compute post-borrow collateral ratio.
        let new_debt = pos.usdc_debt.saturating_add(usdc_amount);
        let price = get_btc_price_stroops(&env, &config.oracle)?;
        let collateral = collateral_value_stroops(pos.btc_satoshis, price)
            .ok_or(WritzLendError::Overflow)?;
        let health = health_ratio_bp(collateral, new_debt);

        if health < config.min_collateral_ratio_bp as i128 {
            return Err(WritzLendError::ExceedsCollateralRatio);
        }

        // Commit state.
        pos.usdc_debt = new_debt;
        proto.total_borrowed = proto.total_borrowed.saturating_add(usdc_amount);
        set_position(&env, &outpoint, &pos, ttl);
        set_protocol(&env, &proto);

        // Transfer USDC to borrower.
        let token = token::Client::new(&env, &config.usdc_token);
        token.transfer(&env.current_contract_address(), &borrower, &usdc_amount);

        BorrowEvent { txid: outpoint.txid, borrower, usdc_amount, vout: outpoint.vout }.publish(&env);

        Ok(())
    }

    // ── Repay ─────────────────────────────────────────────────────────────────

    /// Repay some or all of the USDC debt on a position.
    ///
    /// If the repayment covers the full outstanding debt (after accruing
    /// interest), the position is marked as `Closed` and a `repay_full`
    /// event is emitted.  The Writz backend listens for this event and
    /// co-signs the Bitcoin release transaction (spending path A).
    ///
    /// Amount and caller rules, checked against the debt after accrual:
    /// - a negative `usdc_amount` is refused with `InvalidRepayAmount`;
    /// - a positive `usdc_amount` up to the debt may come from any account,
    ///   so anyone can repay a position's debt;
    /// - a zero `usdc_amount` is refused with `InvalidRepayAmount` while
    ///   debt is outstanding, and when nothing is owed it closes the
    ///   position only if `repayer` is the depositor (`NotPositionOwner`
    ///   otherwise).
    pub fn repay(
        env: Env,
        repayer: Address,
        outpoint: Outpoint,
        usdc_amount: i128,
    ) -> Result<(), WritzLendError> {
        repayer.require_auth();
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;

        let ttl = config.entry_ttl_ledgers;
        let mut pos = get_position(&env, &outpoint, ttl).ok_or(WritzLendError::PositionNotFound)?;
        if pos.status != PositionStatus::Active {
            return Err(WritzLendError::PositionNotActive);
        }

        let mut proto = get_protocol(&env);
        accrue_position_interest(&env, &mut pos, &mut proto);

        if usdc_amount < 0 {
            return Err(WritzLendError::InvalidRepayAmount);
        }
        if usdc_amount > pos.usdc_debt {
            return Err(WritzLendError::RepayExceedsDebt);
        }
        if usdc_amount == 0 {
            if pos.usdc_debt != 0 {
                return Err(WritzLendError::InvalidRepayAmount);
            }
            // Closing a position that owes nothing releases its BTC, so only
            // the depositor may do it.
            if repayer != pos.depositor {
                return Err(WritzLendError::NotPositionOwner);
            }
        }

        // Transfer USDC from repayer into pool.
        let token = token::Client::new(&env, &config.usdc_token);
        token.transfer(&repayer, &env.current_contract_address(), &usdc_amount);

        pos.usdc_debt = pos.usdc_debt.saturating_sub(usdc_amount);
        proto.total_borrowed = proto.total_borrowed.saturating_sub(usdc_amount);

        let fully_repaid = pos.usdc_debt == 0;
        if fully_repaid {
            pos.status = PositionStatus::Closed;
            RepayFullEvent {
                txid:                outpoint.txid.clone(),
                repayer,
                p2wsh_script_pubkey: pos.p2wsh_script_pubkey.clone(),
                vout:                outpoint.vout,
            }
            .publish(&env);
        } else {
            RepayEvent { txid: outpoint.txid.clone(), usdc_amount, vout: outpoint.vout }.publish(&env);
        }

        set_position(&env, &outpoint, &pos, ttl);
        set_protocol(&env, &proto);

        Ok(())
    }

    // ── Liquidation ───────────────────────────────────────────────────────────

    /// Opens the liquidation of an unpaid position that is due or
    /// undercollateralized, and holds the keeper's USDC in escrow until
    /// `settle_liquidation` or `refund_liquidation`.
    ///
    /// Two triggers make an `Active` position with debt liquidatable, and the
    /// `liquidation_opened` event records which one applied:
    /// - `Maturity`: the `bitcoin-spv` tip has reached the position's
    ///   `maturity_height`, whatever its health. Reported when both hold.
    /// - `Price`: before that, its health ratio is below
    ///   `liquidation_threshold_bp` (120%).
    ///
    /// Otherwise it is refused with `PositionHealthy`, with
    /// `NothingToLiquidate` when the position owes nothing, or with
    /// `PositionNotActive` when it is closed, being liquidated, liquidated or
    /// written off. Both triggers need a fresh oracle price
    /// (`OraclePriceStale`, `OraclePriceUnavailable`), and both work while the
    /// pool is paused.
    ///
    /// Phase 1: only the registered `config.keeper` may call this, whatever
    /// its recent activity. Any other caller, the admin and the depositor
    /// included, is refused with `NotKeeper` before anything else is checked.
    /// No one can liquidate in the keeper's place: a loan it leaves unpaid
    /// runs to `write_off`.
    ///
    /// The receipt names the rung of the position's ladder the liquidation
    /// uses: the smallest whose keeper output is worth the debt plus
    /// `liquidation_bonus_bp` at the oracle price, or the top one if none is
    /// (see `liquidation::select_rung`). `quote_liquidation` returns the same
    /// terms beforehand. A position with no stored ladder is refused with
    /// `LadderMissing`.
    ///
    /// The contract pulls exactly `max_usdc_in`, the amount the keeper signed
    /// for, and sends back `max_usdc_in - keeper_pays` in the same call:
    /// `keeper_pays` changes with the debt every ledger, so a signature over
    /// the exact amount would not match by the time the call lands. The
    /// keeper must hold `max_usdc_in`. Refused with `SlippageExceeded`, and
    /// nothing moved, when `keeper_pays` is above it.
    ///
    /// On success:
    /// - `keeper_pays` is in escrow, where it can be neither lent nor
    ///   withdrawn. The keeper's bonus is the Bitcoin the rung pays it above
    ///   that; no USDC bonus is paid.
    /// - The debt moves from `total_borrowed` to `total_pending_liquidation`
    ///   and stops earning interest.
    /// - The position is `Liquidating`: `borrow`, `repay` and `write_off`
    ///   refuse it.
    /// - From `deadline_height`, `SETTLEMENT_WINDOW_BLOCKS` (144) above the
    ///   tip, anyone can undo it with `refund_liquidation` if the rung is not
    ///   co-signed. A liquidation of a refunded position replaces its escrow.
    ///
    /// A liquidation is accepted only while the position's timelock height H
    /// is at least `LIQUIDATION_CUTOFF_BLOCKS` (288) above the `bitcoin-spv`
    /// tip, read from a tip header no older than `max_tip_age_secs`; past
    /// that it fails with `LiquidationWindowClosed`, and with
    /// `StaleBitcoinTip` when the tip is missing or too old.
    ///
    /// Phase 2 will replace the keeper check with a ZK proof of
    /// undercollateralization - see `docs/research/liquidation-mechanism.md`.
    pub fn liquidate(
        env: Env,
        keeper: Address,
        outpoint: Outpoint,
        max_usdc_in: i128,
    ) -> Result<LiquidationReceipt, WritzLendError> {
        keeper.require_auth();
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if keeper != config.keeper {
            return Err(WritzLendError::NotKeeper);
        }

        let Liquidation { mut proto, mut pos, terms, price, tip_height } =
            liquidation_terms(&env, &config, &outpoint)?;
        if terms.keeper_pays > max_usdc_in {
            return Err(WritzLendError::SlippageExceeded);
        }

        let token = token::Client::new(&env, &config.usdc_token);
        let pool = env.current_contract_address();
        token.transfer(&keeper, &pool, &max_usdc_in);
        let unused = max_usdc_in - terms.keeper_pays;
        if unused > 0 {
            token.transfer(&pool, &keeper, &unused);
        }

        // Not clamped to `total_borrowed`, which rounding can leave a few
        // stroops below the debt: what leaves here is what a reversal adds back.
        proto.total_borrowed = proto.total_borrowed.saturating_sub(terms.debt);
        proto.total_pending_liquidation = proto.total_pending_liquidation.saturating_add(terms.debt);
        pos.status = PositionStatus::Liquidating;

        let ttl = config.entry_ttl_ledgers;
        set_position(&env, &outpoint, &pos, ttl);
        set_protocol(&env, &proto);
        set_escrow(
            &env,
            &outpoint,
            &Escrow {
                keeper: keeper.clone(),
                trigger: terms.trigger.clone(),
                debt: terms.debt,
                keeper_pays: terms.keeper_pays,
                overshoot: terms.overshoot,
                shortfall: terms.shortfall,
                price,
                rung: terms.rung,
                keeper_sats: terms.keeper_sats,
                rung_txid: terms.rung_txid.clone(),
                opened_tip: tip_height,
                status: EscrowStatus::Open,
                overshoot_due: 0,
                deadline_height: terms.deadline_height,
            },
            ttl,
        );

        LiquidationOpenedEvent {
            txid: outpoint.txid,
            keeper,
            vout: outpoint.vout,
            trigger: terms.trigger.clone(),
            debt: terms.debt,
            keeper_pays: terms.keeper_pays,
            price,
            rung: terms.rung,
            keeper_sats: terms.keeper_sats,
            rung_txid: terms.rung_txid.clone(),
            tip_height,
            deadline_height: terms.deadline_height,
        }
        .publish(&env);

        Ok(LiquidationReceipt {
            trigger: terms.trigger,
            debt: terms.debt,
            rung: terms.rung,
            keeper_sats: terms.keeper_sats,
            keeper_pays: terms.keeper_pays,
            overshoot: terms.overshoot,
            shortfall: terms.shortfall,
            rung_txid: terms.rung_txid,
            deadline_height: terms.deadline_height,
        })
    }

    /// Stores the protocol's signature for the rung an open liquidation
    /// selected, which makes that rung a transaction anyone can broadcast
    /// (`get_liquidation_tx`).
    ///
    /// Anyone may submit it, and it works while the pool is paused. The
    /// submitter signs the call but has no role: the authority is the
    /// signature itself, checked against `protocol_pubkey` over the rung the
    /// contract rebuilds from the position and its ladder. A liquidation takes
    /// one co-signature, for one transaction, and never replaces it.
    ///
    /// Refused, checked in this order, with:
    /// - `PositionNotFound`, or `LadderMissing` for a position with no ladder;
    /// - `CosignTargetNotOpen` when the position has no open liquidation;
    /// - `RungNotSelected` when `rung` is not the selected one;
    /// - `AlreadyCosigned`, whatever `sig` is;
    /// - `LadderSignatureHighS`, or `CosignatureInvalid` when `sig` is not the
    ///   protocol key's over that rung with SIGHASH_ALL. Two malformed values
    ///   abort the call instead, with nothing written (see
    ///   `spv_types::sig::recovers_to`).
    ///
    /// # Parameters
    /// - `sig` - `r || s || recovery_id`, as in `deposit`'s `ladder`.
    pub fn publish_rung_cosignature(
        env: Env,
        submitter: Address,
        outpoint: Outpoint,
        rung: u32,
        sig: BytesN<65>,
    ) -> Result<(), WritzLendError> {
        submitter.require_auth();
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        let ttl = config.entry_ttl_ledgers;
        let pos = get_position(&env, &outpoint, ttl).ok_or(WritzLendError::PositionNotFound)?;
        let ladder = get_ladder(&env, &outpoint).ok_or(WritzLendError::LadderMissing)?;
        let escrow = get_escrow(&env, &outpoint, ttl)
            .filter(|escrow| pos.status == PositionStatus::Liquidating && escrow.status == EscrowStatus::Open)
            .ok_or(WritzLendError::CosignTargetNotOpen)?;
        if rung != escrow.rung {
            return Err(WritzLendError::RungNotSelected);
        }
        if get_rung_cosignature(&env, &outpoint, ttl).is_some() {
            return Err(WritzLendError::AlreadyCosigned);
        }
        let cosignature = RungCosignature { rung, sig };
        ladder::check_cosignature(&env, &config.protocol_pubkey, &pos, &ladder, &cosignature)?;
        let window = ladder_window(pos.timelock_height, escrow.opened_tip, ttl);
        set_rung_cosignature(&env, &outpoint, &cosignature, window);

        RungCosignedEvent {
            txid: outpoint.txid,
            vout: outpoint.vout,
            rung,
            rung_txid: escrow.rung_txid,
            sig: cosignature.sig,
        }
        .publish(&env);

        Ok(())
    }

    /// Settles an open liquidation on an SPV proof that its selected rung
    /// confirmed on Bitcoin. Permissionless: anyone may submit the proof, it
    /// needs no signature, and it works while the pool is paused.
    ///
    /// The proof is checked by `bitcoin-spv` exactly as `deposit`'s is, with
    /// the same `min_confirmations`. The age of the tip is not checked: an old
    /// tip gives fewer confirmations, never false ones. There is no height
    /// limit either: a rung that confirmed settles its liquidation however
    /// late the proof comes.
    ///
    /// On success:
    /// - The keeper's USDC, up to the debt, becomes liquidity of the lenders.
    /// - `overshoot`, what the keeper paid above the debt, is sent to the
    ///   position's depositor. If that account cannot receive USDC (no
    ///   trustline, at its limit, not authorized), the settlement still goes
    ///   ahead and the amount waits in `Escrow::overshoot_due` for
    ///   `claim_overshoot`.
    /// - `shortfall`, the debt not even the top rung covered, is absorbed by
    ///   `loss::absorb_loss`: the reserve first, then every lender. It is
    ///   known since `liquidate` but taken only here: a lender who withdraws
    ///   in between does not bear it, and one who supplies in between does.
    /// - The escrow is `Settled` and the position `Liquidated`, with
    ///   `usdc_debt` zero.
    ///
    /// Refused with:
    /// - `EscrowNotFound` when the position was never liquidated, and
    ///   `EscrowNotOpen` when its escrow is settled or refunded;
    /// - `SettlementTxMismatch` when the proven transaction is not the
    ///   selected rung;
    /// - the error of `bitcoin-spv` when the proof does not hold. It carries
    ///   that contract's code, not a `WritzLendError`.
    ///
    /// # Parameters
    /// - `block_hash`, `merkle_proof`, `tx_index` - As in `deposit`, for the
    ///   block that holds the rung.
    /// - `raw_tx` - Non-witness serialization of the rung, as `get_rung_tx`
    ///   returns it.
    pub fn settle_liquidation(
        env: Env,
        outpoint: Outpoint,
        block_hash: BytesN<32>,
        merkle_proof: Vec<BytesN<32>>,
        tx_index: u32,
        raw_tx: Bytes,
    ) -> Result<(), WritzLendError> {
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        let ttl = config.entry_ttl_ledgers;
        let mut escrow = get_escrow(&env, &outpoint, ttl).ok_or(WritzLendError::EscrowNotFound)?;
        if escrow.status != EscrowStatus::Open {
            return Err(WritzLendError::EscrowNotOpen);
        }
        let mut pos = get_position(&env, &outpoint, ttl).ok_or(WritzLendError::PositionNotFound)?;

        let proven = verify_inclusion(&env, &config, block_hash, merkle_proof, tx_index, raw_tx);
        if proven.txid != escrow.rung_txid {
            return Err(WritzLendError::SettlementTxMismatch);
        }

        let mut proto = get_protocol(&env);
        accrue_global(&env, &mut proto);
        proto.total_pending_liquidation = proto.total_pending_liquidation.saturating_sub(escrow.debt);
        loss::absorb_loss(&mut proto, escrow.shortfall);
        pos.usdc_debt = 0;
        pos.status = PositionStatus::Liquidated;
        escrow.status = EscrowStatus::Settled;

        set_protocol(&env, &proto);
        set_position(&env, &outpoint, &pos, ttl);
        set_escrow(&env, &outpoint, &escrow, ttl);

        // The depositor's account must not decide whether the lenders are
        // paid. What a failed payment leaves owed is recorded only after it.
        let overshoot_paid = try_pay(&env, &config, &pos.depositor, escrow.overshoot);
        if !overshoot_paid {
            escrow.overshoot_due = escrow.overshoot;
            set_escrow(&env, &outpoint, &escrow, ttl);
        }

        LiquidationSettledEvent {
            txid: outpoint.txid,
            vout: outpoint.vout,
            rung_txid: proven.txid,
            block_hash: proven.block_hash,
            block_height: proven.block_height,
            confirmations: proven.confirmations,
            to_lenders: escrow.keeper_pays.min(escrow.debt),
            overshoot: escrow.overshoot,
            shortfall: escrow.shortfall,
            overshoot_paid,
        }
        .publish(&env);

        Ok(())
    }

    /// Pays a position's depositor the overshoot its settlement could not
    /// deliver, and returns the amount. Permissionless: anyone may call it, it
    /// needs no signature, it works while the pool is paused, and it never
    /// pays anyone but the depositor.
    ///
    /// Refused with `EscrowNotFound` when the position was never liquidated,
    /// and with `NothingToClaim` when nothing is owed: the escrow is still
    /// open, was refunded, had no overshoot, or was already paid. While the
    /// depositor's account still cannot receive USDC the call fails with the
    /// token's error, and the amount stays owed.
    pub fn claim_overshoot(env: Env, outpoint: Outpoint) -> Result<i128, WritzLendError> {
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        let ttl = config.entry_ttl_ledgers;
        let mut escrow = get_escrow(&env, &outpoint, ttl).ok_or(WritzLendError::EscrowNotFound)?;
        let amount = escrow.overshoot_due;
        if amount <= 0 {
            return Err(WritzLendError::NothingToClaim);
        }
        let depositor =
            get_position(&env, &outpoint, ttl).ok_or(WritzLendError::PositionNotFound)?.depositor;

        escrow.overshoot_due = 0;
        set_escrow(&env, &outpoint, &escrow, ttl);
        token::Client::new(&env, &config.usdc_token).transfer(
            &env.current_contract_address(),
            &depositor,
            &amount,
        );

        OvershootClaimedEvent { txid: outpoint.txid, depositor, vout: outpoint.vout, amount }.publish(&env);

        Ok(amount)
    }

    /// Undoes an open liquidation whose selected rung was not co-signed in
    /// time: the keeper gets its USDC back and the position its debt.
    /// Permissionless: anyone may call it, it needs no signature, and it works
    /// while the pool is paused.
    ///
    /// Accepted from `Escrow::deadline_height` on, `SETTLEMENT_WINDOW_BLOCKS`
    /// (144) above the tip the liquidation opened at, measured on a
    /// `bitcoin-spv` tip whose header is no older than `max_tip_age_secs`,
    /// and only while the rung is not co-signed. A co-signed rung can confirm
    /// on Bitcoin at any time, so its escrow never goes back to the keeper.
    ///
    /// A co-signature is public from the moment its transaction is submitted,
    /// even if it lands after the refund: the co-signer must stop signing well
    /// before `deadline_height`, measured on the higher of Bitcoin's own tip
    /// and the light client's, and submit with short time bounds.
    ///
    /// On success:
    /// - `keeper_pays`, whole, is sent to the escrow's keeper. If that account
    ///   cannot receive USDC (no trustline, at its limit, not authorized), the
    ///   refund still goes ahead and the amount waits for
    ///   `claim_keeper_refund`.
    /// - The debt the liquidation opened with goes back from
    ///   `total_pending_liquidation` to `total_borrowed`. It earned nothing in
    ///   escrow, and earns interest again from this ledger.
    /// - The escrow is `Refunded` and the position `Active`: it can be
    ///   repaid, liquidated again, or written off once in default. `overshoot`
    ///   and `shortfall` have no effect.
    ///
    /// Refused, in this order, with:
    /// - `EscrowNotFound` when the position was never liquidated, and
    ///   `EscrowNotOpen` when its escrow is settled or refunded;
    /// - `StaleBitcoinTip` when the tip is missing or too old, which can only
    ///   delay a refund, and `SettlementDeadlineNotReached` below the deadline;
    /// - `RungCosigned` when the rung is co-signed.
    pub fn refund_liquidation(env: Env, outpoint: Outpoint) -> Result<(), WritzLendError> {
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        let ttl = config.entry_ttl_ledgers;
        let mut escrow = get_escrow(&env, &outpoint, ttl).ok_or(WritzLendError::EscrowNotFound)?;
        if escrow.status != EscrowStatus::Open {
            return Err(WritzLendError::EscrowNotOpen);
        }
        let tip_height = fresh_tip(&env, &config)?.height;
        if tip_height < escrow.deadline_height {
            return Err(WritzLendError::SettlementDeadlineNotReached);
        }
        if storage::has_rung_cosignature(&env, &outpoint) {
            return Err(WritzLendError::RungCosigned);
        }
        let mut pos = get_position(&env, &outpoint, ttl).ok_or(WritzLendError::PositionNotFound)?;

        let mut proto = get_protocol(&env);
        accrue_global(&env, &mut proto);
        proto.total_pending_liquidation = proto.total_pending_liquidation.saturating_sub(escrow.debt);
        proto.total_borrowed = proto.total_borrowed.saturating_add(escrow.debt);
        pos.usdc_debt = escrow.debt;
        pos.debt_index = proto.borrow_index;
        pos.last_update_ledger = env.ledger().sequence();
        pos.status = PositionStatus::Active;
        escrow.status = EscrowStatus::Refunded;

        set_protocol(&env, &proto);
        set_position(&env, &outpoint, &pos, ttl);
        set_escrow(&env, &outpoint, &escrow, ttl);

        // The keeper's account must not decide whether the loan reopens. What
        // is owed is kept by keeper: the next liquidation replaces the escrow.
        let refund_paid = try_pay(&env, &config, &escrow.keeper, escrow.keeper_pays);
        if !refund_paid {
            let due = storage::get_keeper_refund_due(&env, &escrow.keeper, ttl);
            storage::set_keeper_refund_due(&env, &escrow.keeper, due.saturating_add(escrow.keeper_pays), ttl);
        }

        LiquidationRefundedEvent {
            txid: outpoint.txid,
            keeper: escrow.keeper,
            vout: outpoint.vout,
            amount: escrow.keeper_pays,
            tip_height,
            refund_paid,
        }
        .publish(&env);

        Ok(())
    }

    /// Pays a keeper every refund `refund_liquidation` could not deliver, in
    /// one amount, and returns it. Permissionless: anyone may call it, it
    /// needs no signature, it works while the pool is paused, and it never
    /// pays anyone but `keeper`.
    ///
    /// Refused with `NothingToClaim` when that keeper is owed nothing. While
    /// its account still cannot receive USDC the call fails with the token's
    /// error, and the amount stays owed.
    pub fn claim_keeper_refund(env: Env, keeper: Address) -> Result<i128, WritzLendError> {
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        let ttl = config.entry_ttl_ledgers;
        let amount = storage::get_keeper_refund_due(&env, &keeper, ttl);
        if amount <= 0 {
            return Err(WritzLendError::NothingToClaim);
        }

        storage::set_keeper_refund_due(&env, &keeper, 0, ttl);
        token::Client::new(&env, &config.usdc_token).transfer(
            &env.current_contract_address(),
            &keeper,
            &amount,
        );

        KeeperRefundClaimedEvent { keeper, amount }.publish(&env);

        Ok(amount)
    }

    // ── Write-off ─────────────────────────────────────────────────────────────

    /// Writes off the debt of a defaulted position. Permissionless: anyone
    /// may call it, it needs no signature and moves no USDC, and it works
    /// while the pool is paused.
    ///
    /// A position is in default when it is `Active`, owes debt, and the
    /// `bitcoin-spv` tip has reached its timelock height H minus 287:
    /// exactly where `liquidate` stops (`H >= tip + LIQUIDATION_CUTOFF_BLOCKS`
    /// no longer holds), so from its maturity on a debt is always either
    /// liquidatable or written off, never both. From the default on the
    /// protocol can no longer enforce collection: liquidation is closed, and the borrower can
    /// reclaim the Bitcoin alone from block H + 1. A voluntary `repay` is
    /// still accepted until someone writes the position off; once
    /// `write_off` is called, it wins and the position can no longer be
    /// repaid.
    ///
    /// The debt, with interest accrued to this ledger, leaves
    /// `total_borrowed`, so it stops accruing interest, stops counting in
    /// utilization, and stops being credited to the lenders and the reserve.
    /// The loss is absorbed by `loss::absorb_loss`: the reserve first, in
    /// full, then every lender at once through `supply_index`, rounded
    /// against the lenders, and any remainder in `unabsorbed_loss`. The
    /// position becomes `Defaulted` with `usdc_debt` zero, and a
    /// `written_off` event records the split.
    ///
    /// Refused with:
    /// - `PositionNotFound`, or `PositionNotActive` for a position that is
    ///   closed, being liquidated, liquidated or already written off;
    /// - `NotDefaulted` when the position owes nothing, or while the tip is
    ///   below H - 287;
    /// - `StaleBitcoinTip` when `bitcoin-spv` has no tip or a chain switch
    ///   is still rewriting its height index. The tip's age is not checked:
    ///   an old tip under-reports the height, so it can only delay a
    ///   write-off, never bring one forward.
    pub fn write_off(env: Env, outpoint: Outpoint) -> Result<(), WritzLendError> {
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        let ttl = config.entry_ttl_ledgers;
        let mut pos = get_position(&env, &outpoint, ttl).ok_or(WritzLendError::PositionNotFound)?;
        if pos.status != PositionStatus::Active {
            return Err(WritzLendError::PositionNotActive);
        }
        if pos.usdc_debt <= 0 {
            return Err(WritzLendError::NotDefaulted);
        }

        let tip_height = known_tip_height(&env, &config)?;
        if timelock_clears(pos.timelock_height, tip_height, LIQUIDATION_CUTOFF_BLOCKS) {
            return Err(WritzLendError::NotDefaulted);
        }

        let mut proto = get_protocol(&env);
        accrue_position_interest(&env, &mut pos, &mut proto);

        // Per-position rounding can leave a debt a few stroops above what
        // remains in `total_borrowed`; never take off more than is there.
        let debt = pos.usdc_debt.min(proto.total_borrowed).max(0);
        proto.total_borrowed -= debt;
        let split = loss::absorb_loss(&mut proto, debt);

        pos.usdc_debt = 0;
        pos.status = PositionStatus::Defaulted;
        set_position(&env, &outpoint, &pos, ttl);
        set_protocol(&env, &proto);

        WrittenOffEvent {
            txid: outpoint.txid,
            debt,
            from_reserve: split.from_reserve,
            from_lenders: split.from_lenders,
            unabsorbed: split.unabsorbed,
            supply_index_before: split.supply_index_before,
            supply_index_after: split.supply_index_after,
            tip_height,
            vout: outpoint.vout,
            impaired_after: split.impaired_after,
            recovery_index: split.recovery_index,
        }
        .publish(&env);

        Ok(())
    }

    // ── Recovery after a loss ─────────────────────────────────────────────────

    /// Brings USDC from `from` into an impaired pool to repair a loss in
    /// full, and returns how much it used. Permissionless: `from` signs and
    /// pays, no other authorization is needed, and it works while the pool
    /// is paused. A cover is voluntary; nothing in the protocol commits
    /// anyone to make one.
    ///
    /// A cover pays the whole need or is refused: `amount` must be at least
    /// `get_recovery_need` at execution, and payers who want to share a cover
    /// pool their funds first. The need pays `unabsorbed_loss` first, then
    /// restores `supply_index` for every lender at once, in proportion to
    /// their scaled balance, to `recovery_index`, the index just before the
    /// loss that impaired the pool, and never above it. So each lender is
    /// restored to at most the value they held before that loss, and lender
    /// assets rise by at most the USDC brought in. The cover clears
    /// `recovery_index` and reopens the pool to supply and borrows.
    ///
    /// The contract pulls exactly `amount`, the amount `from` signed for,
    /// and sends back `amount - used` in the same call. Interest only lowers
    /// the need, so an amount that covered the need at simulation still
    /// covers it when the call lands ledgers later.
    ///
    /// Accepted only while the pool is impaired, when `supply_usdc` is
    /// refused: every scaled unit that receives the cover was held when the
    /// impairing loss was absorbed, so a new supplier cannot capture it. A
    /// lender who withdrew during the impairment receives nothing from it.
    /// The reserve and `total_borrowed` are not touched.
    ///
    /// Refused with:
    /// - `InvalidCoverAmount` when `amount` is zero or negative;
    /// - `PoolNotImpaired` while the pool accepts supply;
    /// - `NothingToCover` when the pool is impaired but its need is zero: no
    ///   lender holds a claim and no loss is unabsorbed;
    /// - `CoverBelowNeed` when `amount` is less than the need;
    /// - `Overflow` when the need does not fit in an `i128`.
    pub fn cover_loss(env: Env, from: Address, amount: i128) -> Result<i128, WritzLendError> {
        from.require_auth();
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if amount <= 0 {
            return Err(WritzLendError::InvalidCoverAmount);
        }

        let mut proto = get_protocol(&env);
        accrue_global(&env, &mut proto);
        if !loss::is_impaired(&proto) {
            return Err(WritzLendError::PoolNotImpaired);
        }

        let split = loss::cover(&mut proto, amount)?;
        let used = split.used();
        let refunded = amount - used;
        let token = token::Client::new(&env, &config.usdc_token);
        let pool = env.current_contract_address();
        token.transfer(&from, &pool, &amount);
        if refunded > 0 {
            token.transfer(&pool, &from, &refunded);
        }
        set_protocol(&env, &proto);

        LossCoveredEvent {
            from,
            used,
            refunded,
            to_unabsorbed: split.to_unabsorbed,
            to_lenders: split.to_lenders,
            supply_index_before: split.supply_index_before,
            supply_index_after: split.supply_index_after,
            recovery_index: split.recovery_index,
            unabsorbed_after: split.unabsorbed_after,
            impaired_after: split.impaired_after,
        }
        .publish(&env);

        Ok(used)
    }

    /// The USDC, in stroops, a `cover_loss` would use now to repair the pool
    /// in full: any `unabsorbed_loss` plus what restores `supply_index` to
    /// `recovery_index`, rounded up, on the state projected to the current
    /// ledger, and the least a `cover_loss` must offer. `0` when the pool is
    /// not impaired, or when no lender holds a claim and nothing is
    /// unabsorbed. `Overflow` when the need does not fit in an `i128`.
    pub fn get_recovery_need(env: Env) -> Result<i128, WritzLendError> {
        let (to_unabsorbed, to_lenders) = loss::recovery_need(&projected(&env))?;
        to_unabsorbed.checked_add(to_lenders).ok_or(WritzLendError::Overflow)
    }

    // ── Admin ─────────────────────────────────────────────────────────────────

    /// Sets the cap on total outstanding borrows, in USDC stroops. Admin only.
    pub fn set_max_total_borrowed(
        env: Env,
        caller: Address,
        max: i128,
    ) -> Result<(), WritzLendError> {
        caller.require_auth();
        let mut config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if caller != config.admin {
            return Err(WritzLendError::Unauthorized);
        }
        config.max_total_borrowed = max;
        set_config(&env, &config);
        MaxTotalBorrowedSetEvent { admin: caller, max_total_borrowed: max }.publish(&env);
        Ok(())
    }

    /// Sets how many Bitcoin blocks before its timelock height a position
    /// matures. Applies to deposits made after the change only: the
    /// `maturity_height` of an existing position never moves. Admin only.
    /// `DEFAULT_BORROW_TIMELOCK_MARGIN_BLOCKS` (4,320) up to the deposit
    /// window's own maximum (105,000): the margin can be raised, never
    /// lowered below the default.
    pub fn set_borrow_timelock_margin(
        env: Env,
        caller: Address,
        blocks: u32,
    ) -> Result<(), WritzLendError> {
        caller.require_auth();
        let mut config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if caller != config.admin {
            return Err(WritzLendError::Unauthorized);
        }
        if !(DEFAULT_BORROW_TIMELOCK_MARGIN_BLOCKS..=script::MAX_TIMELOCK_MARGIN_BLOCKS)
            .contains(&blocks)
        {
            return Err(WritzLendError::InvalidTimelockParams);
        }
        config.borrow_timelock_margin_blocks = blocks;
        set_config(&env, &config);
        BorrowTimelockMarginSetEvent { admin: caller, borrow_timelock_margin_blocks: blocks }
            .publish(&env);
        Ok(())
    }

    /// Sets how old the `bitcoin-spv` tip may be, in seconds, for `borrow`,
    /// `liquidate` and `refund_liquidation` to rely on it: its header time for
    /// all, and for `borrow` also the ledger time it last changed. Admin only; 1 to 48
    /// hours. The refund deadline counts from that tip, so a limit near a day
    /// or above can leave a liquidation no time to be co-signed.
    pub fn set_max_tip_age(env: Env, caller: Address, secs: u64) -> Result<(), WritzLendError> {
        caller.require_auth();
        let mut config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if caller != config.admin {
            return Err(WritzLendError::Unauthorized);
        }
        if !(MIN_MAX_TIP_AGE_SECS..=MAX_MAX_TIP_AGE_SECS).contains(&secs) {
            return Err(WritzLendError::InvalidTimelockParams);
        }
        config.max_tip_age_secs = secs;
        set_config(&env, &config);
        MaxTipAgeSetEvent { admin: caller, max_tip_age_secs: secs }.publish(&env);
        Ok(())
    }

    /// Updates the relayer address authorized to call `publish_release_psbt`.
    /// Admin only.
    pub fn set_relayer(
        env: Env,
        caller: Address,
        new_relayer: Address,
    ) -> Result<(), WritzLendError> {
        caller.require_auth();
        let mut config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if caller != config.admin {
            return Err(WritzLendError::Unauthorized);
        }
        config.relayer = new_relayer.clone();
        set_config(&env, &config);
        RelayerSetEvent { admin: caller, new_relayer }.publish(&env);
        Ok(())
    }

    /// Updates the oracle contract address used for BTC/USD pricing. Admin only.
    ///
    /// As of 2026-09-17, `oracle::get_btc_price_stroops` calls this address
    /// live via Reflector's SEP-40 interface (`lastprice`/`decimals`) - it is
    /// no longer a stub, and changing this address changes real pricing
    /// immediately, including for any `borrow`/`liquidate`/
    /// `get_health_ratio_bp` call already in flight in the same ledger.
    /// Point this at a contract that does not genuinely speak Reflector's
    /// `lastprice`/`decimals` shape and price-dependent calls trap with a
    /// host error (or return `OraclePriceUnavailable` if the contract
    /// exists but reports no price) - both fail closed, neither silently
    /// mispricing - see `oracle.rs`.
    pub fn set_oracle(
        env: Env,
        caller: Address,
        new_oracle: Address,
    ) -> Result<(), WritzLendError> {
        caller.require_auth();
        let mut config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if caller != config.admin {
            return Err(WritzLendError::Unauthorized);
        }
        config.oracle = new_oracle.clone();
        set_config(&env, &config);
        OracleSetEvent { admin: caller, new_oracle }.publish(&env);
        Ok(())
    }

    /// Sets how long per-user entries (positions, supply balances, release
    /// PSBTs) are kept live, in ledgers. Admin only. Same bounds as the
    /// constructor's `entry_ttl_ledgers`.
    ///
    /// Rent is priced at the ledger that creates or extends an entry, and on
    /// a network whose live state is above its target size that price moves
    /// by the hour; this lets the window follow it without a redeploy. It
    /// applies to entries written or touched after the change only: an
    /// existing entry keeps its TTL until a call tops it up or refreshes it.
    pub fn set_entry_ttl(
        env: Env,
        caller: Address,
        entry_ttl_ledgers: u32,
    ) -> Result<(), WritzLendError> {
        caller.require_auth();
        let mut config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if caller != config.admin {
            return Err(WritzLendError::Unauthorized);
        }
        if !(MIN_ENTRY_TTL_LEDGERS..=MAX_ENTRY_TTL_LEDGERS).contains(&entry_ttl_ledgers) {
            return Err(WritzLendError::InvalidEntryTtl);
        }
        config.entry_ttl_ledgers = entry_ttl_ledgers;
        set_config(&env, &config);
        EntryTtlSetEvent { admin: caller, entry_ttl_ledgers }.publish(&env);
        Ok(())
    }

    /// Updates the bitcoin-spv contract every later call reads: the proofs of
    /// `deposit` and `settle_liquidation`, and the Bitcoin tip. Admin only.
    /// Deposits already credited are not verified again.
    ///
    /// An open escrow settles against the contract set when the proof is
    /// submitted, not when it was opened, and a rung mined at or below the
    /// new contract's checkpoint can never be proven there. Change it only
    /// while `total_pending_liquidation` is zero; pointing back to the
    /// previous contract makes the escrow provable again. The deadline of
    /// `refund_liquidation` is measured on the contract set, too.
    pub fn set_spv_contract(
        env: Env,
        caller: Address,
        new_spv_contract: Address,
    ) -> Result<(), WritzLendError> {
        caller.require_auth();
        let mut config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if caller != config.admin {
            return Err(WritzLendError::Unauthorized);
        }
        config.spv_contract = new_spv_contract.clone();
        set_config(&env, &config);
        SpvContractSetEvent { admin: caller, new_spv_contract }.publish(&env);
        Ok(())
    }

    /// Pauses or unpauses new deposits/borrows/USDC supply. Admin only.
    ///
    /// A pause never affects existing positions: `repay`, `withdraw_supply`,
    /// `liquidate`, `publish_rung_cosignature`, `settle_liquidation`,
    /// `refund_liquidation`, `claim_overshoot`, `claim_keeper_refund` and
    /// `publish_release_psbt` all ignore `Config::paused` by
    /// design, so users can always exit. This is an emergency brake on new
    /// exposure, not a freeze - see `docs/architecture/contract-migration-runbook.md`.
    pub fn set_paused(
        env: Env,
        caller: Address,
        paused: bool,
    ) -> Result<(), WritzLendError> {
        caller.require_auth();
        let mut config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if caller != config.admin {
            return Err(WritzLendError::Unauthorized);
        }
        config.paused = paused;
        set_config(&env, &config);
        PausedSetEvent { admin: caller, paused }.publish(&env);
        Ok(())
    }

    // ── Guardian ──────────────────────────────────────────────────────────────

    /// Sets the guardian, the one account besides the admin that can pause
    /// the pool, or disables the role with `None`. Admin only.
    ///
    /// The guardian is set after deployment: there is none until the admin
    /// calls this. It can only call `guardian_pause`; it cannot unpause, and
    /// it has no other privilege.
    pub fn set_guardian(
        env: Env,
        caller: Address,
        guardian: Option<Address>,
    ) -> Result<(), WritzLendError> {
        caller.require_auth();
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if caller != config.admin {
            return Err(WritzLendError::Unauthorized);
        }
        storage::set_guardian(&env, &guardian);
        GuardianSetEvent { admin: caller, guardian }.publish(&env);
        Ok(())
    }

    /// Pauses new deposits, borrows and USDC supply. Guardian only.
    ///
    /// Sets the same `Config::paused` flag as `set_paused`, so the pause has
    /// exactly its semantics: `repay`, `withdraw_supply`, `liquidate`,
    /// `publish_rung_cosignature`, `settle_liquidation`, `refund_liquidation`,
    /// `claim_overshoot`, `claim_keeper_refund` and `publish_release_psbt`
    /// keep working and every user can still exit.
    /// The guardian cannot unpause; only the admin can, with `set_paused`.
    /// A stolen guardian key can therefore cause a pause and nothing more.
    ///
    /// Refused with `Unauthorized` when no guardian is set or `guardian` is
    /// not the configured one. On a pool that is already paused the call
    /// succeeds without a write or an event, so `guardian_paused` is emitted
    /// only when the guardian actually paused the pool.
    pub fn guardian_pause(env: Env, guardian: Address) -> Result<(), WritzLendError> {
        guardian.require_auth();
        let mut config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if storage::get_guardian(&env) != Some(guardian.clone()) {
            return Err(WritzLendError::Unauthorized);
        }
        if config.paused {
            return Ok(());
        }
        config.paused = true;
        set_config(&env, &config);
        GuardianPausedEvent { guardian }.publish(&env);
        Ok(())
    }

    /// The configured guardian, or `None` when the role is disabled.
    pub fn get_guardian(env: Env) -> Option<Address> {
        storage::get_guardian(&env)
    }

    // ── Auto-cosign relayer watcher ─────────────────────────────────────────────

    /// Publishes a co-signed Path A release PSBT for a repaid position.
    ///
    /// Called by the relayer watcher immediately after it detects a
    /// `RepayFullEvent`, builds the release transaction, and co-signs it.
    /// Storing the PSBT
    /// on-chain (rather than e.g. IPFS) means the user can retrieve and
    /// broadcast it even if the entire Writz off-chain stack is down.
    /// Relayer only.
    ///
    /// Only a `Closed` position takes a release, whether it was closed by
    /// repaying its debt or by the zero-debt close: an `Active`, `Liquidating`,
    /// `Liquidated` or `Defaulted` position is refused with `PositionNotClosed`. A position
    /// holds one release. Publishing the same bytes again succeeds without a
    /// write, so a relayer retry is harmless, and different bytes are refused
    /// with `ReleaseAlreadyPublished`, so a stored release is never replaced.
    pub fn publish_release_psbt(
        env: Env,
        relayer: Address,
        outpoint: Outpoint,
        psbt: Bytes,
    ) -> Result<(), WritzLendError> {
        relayer.require_auth();
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        if relayer != config.relayer {
            return Err(WritzLendError::Unauthorized);
        }
        let ttl = config.entry_ttl_ledgers;
        let pos = get_position(&env, &outpoint, ttl).ok_or(WritzLendError::PositionNotFound)?;
        if pos.status != PositionStatus::Closed {
            return Err(WritzLendError::PositionNotClosed);
        }
        if let Some(stored) = get_release_psbt(&env, &outpoint, ttl) {
            if stored == psbt {
                return Ok(());
            }
            return Err(WritzLendError::ReleaseAlreadyPublished);
        }
        set_release_psbt(&env, &outpoint, &psbt, ttl);
        Ok(())
    }

    /// Returns the relayer-published release PSBT for a position, or `None`
    /// if the relayer hasn't published one yet (or the position was never
    /// fully repaid).
    pub fn get_release_psbt(env: Env, outpoint: Outpoint) -> Option<Bytes> {
        get_release_psbt(&env, &outpoint, storage::entry_ttl(&env))
    }

    // ── View functions ────────────────────────────────────────────────────────

    /// Returns the position for the given collateral outpoint, or `None`.
    ///
    /// An `Active` position comes back with interest accrued to the current
    /// ledger, as the next write would compute it: `usdc_debt` includes it,
    /// and `debt_index` and `last_update_ledger` are the projected borrow
    /// index and the current ledger. Nothing is written. `Closed`,
    /// `Liquidating`, `Liquidated` and `Defaulted` positions are returned as
    /// stored.
    pub fn get_position(env: Env, outpoint: Outpoint) -> Option<Position> {
        get_position(&env, &outpoint, storage::entry_ttl(&env)).map(|pos| projected_position(&env, pos))
    }

    /// Returns the pre-signed liquidation transactions of a position, whatever
    /// its status, or `None` if there is no such position.
    ///
    /// Holds what each rung is built from except the vault script, which is
    /// `spv_types::script::redeem_script` of the protocol key and the
    /// position's `user_pubkey` and `timelock_height`.
    pub fn get_ladder(env: Env, outpoint: Outpoint) -> Option<LadderView> {
        let config = get_config(&env)?;
        let pos = get_position(&env, &outpoint, config.entry_ttl_ledgers)?;
        ladder::view(&env, &config.protocol_pubkey, pos, get_ladder(&env, &outpoint)?)
    }

    /// Returns the unsigned serialization of rung `rung` (0 to 9) of a
    /// position's ladder, or `None` if there is no such position or rung.
    pub fn get_rung_tx(env: Env, outpoint: Outpoint, rung: u32) -> Option<Bytes> {
        let config = get_config(&env)?;
        let pos = get_position(&env, &outpoint, config.entry_ttl_ledgers)?;
        ladder::rung_tx(&env, &config.protocol_pubkey, &pos, &get_ladder(&env, &outpoint)?, rung)
    }

    /// Returns the health ratio (in basis points) for a position, on its
    /// debt with interest accrued to the current ledger (see `get_position`).
    ///
    /// 15_000 = 150% (healthy), 12_000 = 120% (liquidation threshold),
    /// `i128::MAX` = position has no debt.
    pub fn get_health_ratio_bp(
        env: Env,
        outpoint: Outpoint,
    ) -> Result<i128, WritzLendError> {
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        let pos = get_position(&env, &outpoint, config.entry_ttl_ledgers).ok_or(WritzLendError::PositionNotFound)?;
        let pos = projected_position(&env, pos);
        if pos.usdc_debt == 0 {
            return Ok(i128::MAX);
        }
        let price = get_btc_price_stroops(&env, &config.oracle)?;
        let collateral = collateral_value_stroops(pos.btc_satoshis, price)
            .ok_or(WritzLendError::Overflow)?;
        Ok(health_ratio_bp(collateral, pos.usdc_debt))
    }

    /// The terms `liquidate` would accept for a position now, on its debt with
    /// interest accrued to the current ledger, or the error it would return.
    /// Anyone may call it. It has no caller and no bound to check, so it never
    /// returns `NotKeeper` or `SlippageExceeded`.
    pub fn quote_liquidation(env: Env, outpoint: Outpoint) -> Result<LiquidationQuote, WritzLendError> {
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        Ok(liquidation_terms(&env, &config, &outpoint)?.terms)
    }

    /// The latest liquidation of a position on the terms it was opened with,
    /// open, settled or refunded, or `None` if it was never liquidated.
    pub fn get_escrow(env: Env, outpoint: Outpoint) -> Option<Escrow> {
        get_escrow(&env, &outpoint, storage::entry_ttl(&env))
    }

    /// The rung a liquidation selected as a complete Bitcoin transaction, with
    /// both signatures and ready to broadcast, or `None` until the protocol's
    /// is stored (`publish_rung_cosignature`). Still returned after it settles.
    pub fn get_liquidation_tx(env: Env, outpoint: Outpoint) -> Option<Bytes> {
        let config = get_config(&env)?;
        let ttl = config.entry_ttl_ledgers;
        let cosignature = get_rung_cosignature(&env, &outpoint, ttl)?;
        let pos = get_position(&env, &outpoint, ttl)?;
        ladder::signed_rung_tx(&env, &config.protocol_pubkey, &pos, &get_ladder(&env, &outpoint)?, &cosignature)
    }

    /// Whether the protocol's signature for the selected rung is stored.
    pub fn is_rung_cosigned(env: Env, outpoint: Outpoint) -> bool {
        get_rung_cosignature(&env, &outpoint, storage::entry_ttl(&env)).is_some()
    }

    /// USDC stroops of refunds a keeper can still collect with
    /// `claim_keeper_refund`. Zero unless a payment by `refund_liquidation`
    /// failed.
    pub fn get_keeper_refund_due(env: Env, keeper: Address) -> i128 {
        storage::get_keeper_refund_due(&env, &keeper, storage::entry_ttl(&env))
    }

    /// The registered keeper's Stellar address and Bitcoin output script.
    pub fn get_keeper(env: Env) -> Result<KeeperInfo, WritzLendError> {
        let config = get_config(&env).ok_or(WritzLendError::NotInitialized)?;
        Ok(KeeperInfo { address: config.keeper, script_pubkey: config.keeper_script_pubkey })
    }

    /// Blocks before its timelock height at which a position created now
    /// matures (see `set_borrow_timelock_margin`). An existing position keeps
    /// its own `maturity_height`.
    pub fn get_borrow_timelock_margin(env: Env) -> Result<u32, WritzLendError> {
        Ok(get_config(&env)
            .ok_or(WritzLendError::NotInitialized)?
            .borrow_timelock_margin_blocks)
    }

    /// Oldest the `bitcoin-spv` tip may be, in seconds, for `borrow`,
    /// `liquidate` and `refund_liquidation` to rely on it (see `set_max_tip_age`).
    pub fn get_max_tip_age(env: Env) -> Result<u64, WritzLendError> {
        Ok(get_config(&env)
            .ok_or(WritzLendError::NotInitialized)?
            .max_tip_age_secs)
    }

    /// Annual borrow rate in basis points (e.g. 800 = 8%), on the pool totals
    /// projected to the current ledger.
    pub fn get_borrow_rate_bp(env: Env) -> i128 {
        let proto = projected(&env);
        borrow_rate_bp(proto.total_borrowed, total_supply_assets(&proto, proto.supply_index))
    }

    /// Annual supply rate in basis points, on the pool totals projected to
    /// the current ledger.
    pub fn get_supply_rate_bp(env: Env) -> i128 {
        let proto = projected(&env);
        let assets = total_supply_assets(&proto, proto.supply_index);
        supply_rate_bp(borrow_rate_bp(proto.total_borrowed, assets), proto.total_borrowed, assets)
    }

    /// The protocol state exactly as stored, as of the last write: its indexes
    /// and totals do not include interest accrued since `index_ledger`. For
    /// current values use the projected views (`get_pool_totals`,
    /// `get_supply_index`, `get_borrow_index`, `get_supply_balance`).
    pub fn get_protocol_state(env: Env) -> ProtocolState {
        get_protocol(&env)
    }

    /// A lender's current USDC value in stroops, interest included:
    /// `floor(scaled * supply_index / 1e18)` at the supply index projected to
    /// the current ledger, so it grows between writes while anything is
    /// borrowed.
    pub fn get_supply_balance(env: Env, lender: Address) -> i128 {
        let proto = projected(&env);
        storage::peek_supply_balance(&env, &lender).saturating_mul(proto.supply_index) / rates::INDEX_ONE
    }

    /// A lender's scaled units as stored, and their current value in USDC
    /// stroops at the supply index projected to the current ledger.
    pub fn get_supply_position(env: Env, lender: Address) -> SupplyPosition {
        let proto = projected(&env);
        let scaled = storage::peek_supply_balance(&env, &lender);
        SupplyPosition { scaled, value: scaled.saturating_mul(proto.supply_index) / rates::INDEX_ONE }
    }

    /// The supply index projected to the current ledger, scaled by 1e18.
    pub fn get_supply_index(env: Env) -> i128 {
        projected(&env).supply_index
    }

    /// The borrow index projected to the current ledger, scaled by 1e18.
    pub fn get_borrow_index(env: Env) -> i128 {
        projected(&env).borrow_index
    }

    /// Pool totals projected to the current ledger, in USDC stroops.
    pub fn get_pool_totals(env: Env) -> PoolTotals {
        let proto = projected(&env);
        let assets = total_supply_assets(&proto, proto.supply_index);
        PoolTotals {
            total_supply_assets: assets,
            total_borrowed: proto.total_borrowed,
            reserve_usdc: proto.reserve_usdc,
            available: available(&proto),
            pending_liquidation: proto.total_pending_liquidation,
        }
    }

    // ── TTL refresh (permissionless) ──────────────────────────────────────────

    /// Extend the TTL of a position entry, and of its ladder, escrow and rung
    /// co-signature, to the full `entry_ttl_ledgers` window (180 days on
    /// mainnet).
    ///
    /// A position past its window is archived, not deleted: the duplicate
    /// guard still holds and the entry is restored, unchanged, before any
    /// call can read it. Restoring costs the caller rent, so the keeper or
    /// borrower should call this before an open loan's window runs out.
    /// Returns false if no position exists for the given outpoint.
    pub fn refresh_position_ttl(env: Env, outpoint: Outpoint) -> bool {
        storage::refresh_position_ttl(&env, &outpoint, storage::entry_ttl(&env))
    }

    /// Extend the TTL of a lender's supply balance entry to the full
    /// `entry_ttl_ledgers` window.
    ///
    /// A lender who does not interact for longer than the window has their
    /// balance archived, and their next withdrawal pays to restore it.
    /// Returns false if the lender has no recorded balance.
    pub fn refresh_supply_balance_ttl(env: Env, lender: Address) -> bool {
        storage::refresh_supply_balance_ttl(&env, &lender, storage::entry_ttl(&env))
    }

    /// Extend the TTL of the global protocol accounting entry, the
    /// configuration, and the contract instance and code to their full
    /// window (90 days).
    pub fn refresh_protocol_ttl(env: Env) {
        storage::refresh_protocol_ttl(&env);
    }

    /// Extend the TTL of a published release PSBT to another window.
    ///
    /// A repaid position's release PSBT is otherwise only bumped as a side
    /// effect of fetching or re-publishing it. A user who has repaid but
    /// hasn't yet broadcast their release transaction should call this (or
    /// have their wallet call it periodically) rather than rely on activity
    /// that may not happen for a while. Returns false if no PSBT is on
    /// record for this outpoint.
    pub fn refresh_release_psbt_ttl(env: Env, outpoint: Outpoint) -> bool {
        storage::refresh_release_psbt_ttl(&env, &outpoint, storage::entry_ttl(&env))
    }
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/// The `bitcoin-spv` tip, if its header is recent enough to measure a
/// timelock or a deadline against. Fails closed: no tip, a tip whose header
/// is not stored, or a header time more than `max_tip_age_secs` behind the ledger time is
/// `StaleBitcoinTip`. The ledger time of the tip's last change is returned
/// for the caller to check: `borrow` does, `liquidate` and
/// `refund_liquidation` do not.
fn fresh_tip(env: &Env, config: &Config) -> Result<TipStatus, WritzLendError> {
    let tip: Option<TipStatus> = env.invoke_contract(
        &config.spv_contract,
        &Symbol::new(env, "get_tip_status"),
        Vec::new(env),
    );
    let tip = tip.ok_or(WritzLendError::StaleBitcoinTip)?;
    if env.ledger().timestamp() > (tip.header_time as u64).saturating_add(config.max_tip_age_secs) {
        return Err(WritzLendError::StaleBitcoinTip);
    }
    Ok(tip)
}

/// The `bitcoin-spv` tip height, whatever its age, for `write_off`. Fails
/// closed with `StaleBitcoinTip` when there is no tip (or its header is no
/// longer stored), and while a chain switch is pending: the best tip has
/// already moved to the new chain but its height index is still being
/// rewritten. The pending switch is read as a raw value and only tested for
/// presence, so this does not depend on the shape of `PendingReorg`.
fn known_tip_height(env: &Env, config: &Config) -> Result<u32, WritzLendError> {
    let tip: Option<TipStatus> = env.invoke_contract(
        &config.spv_contract,
        &Symbol::new(env, "get_tip_status"),
        Vec::new(env),
    );
    let tip = tip.ok_or(WritzLendError::StaleBitcoinTip)?;
    let pending: Val = env.invoke_contract(
        &config.spv_contract,
        &Symbol::new(env, "get_pending_reorg"),
        Vec::new(env),
    );
    if !pending.is_void() {
        return Err(WritzLendError::StaleBitcoinTip);
    }
    Ok(tip.height)
}

/// USDC a lender could withdraw or a borrower draw now.
///
/// Debt pending in a liquidation counts as lent, so the keeper's USDC in
/// escrow is never liquidity. What the contract holds always covers it:
/// `balance >= lender assets + reserve_usdc + keeper_pays of open escrows
/// + overshoot_due + refunds due to keepers - total_borrowed
/// - total_pending_liquidation - unabsorbed_loss`. The excess is rounding.
fn available(proto: &ProtocolState) -> i128 {
    total_supply_assets(proto, proto.supply_index)
        .saturating_sub(proto.total_borrowed)
        .saturating_sub(proto.total_pending_liquidation)
        .max(0)
}

/// Sends USDC from the pool and returns whether it arrived, so an account
/// that cannot receive it never fails the call. Zero counts as paid.
fn try_pay(env: &Env, config: &Config, to: &Address, amount: i128) -> bool {
    amount == 0
        || matches!(
            token::Client::new(env, &config.usdc_token).try_transfer(
                &env.current_contract_address(),
                to,
                &amount,
            ),
            Ok(Ok(()))
        )
}

/// Proves with `bitcoin-spv` that a Bitcoin transaction is confirmed. An error
/// there ends the call with that contract's code.
fn verify_inclusion(
    env: &Env,
    config: &Config,
    block_hash: BytesN<32>,
    merkle_proof: Vec<BytesN<32>>,
    tx_index: u32,
    raw_tx: Bytes,
) -> SpvVerificationResult {
    env.invoke_contract(
        &config.spv_contract,
        &Symbol::new(env, "verify_transaction"),
        (block_hash, merkle_proof, tx_index, raw_tx, config.min_confirmations).into_val(env),
    )
}

/// A liquidation that can be opened now, with the protocol state and the
/// position accrued to the current ledger.
struct Liquidation {
    proto: ProtocolState,
    pos: Position,
    terms: LiquidationQuote,
    price: i128,
    tip_height: u32,
}

/// The terms a position can be liquidated on now, or the reason it cannot.
/// Stores nothing: `liquidate` does, `quote_liquidation` does not.
fn liquidation_terms(
    env: &Env,
    config: &Config,
    outpoint: &Outpoint,
) -> Result<Liquidation, WritzLendError> {
    let mut proto = get_protocol(env);
    let mut pos =
        get_position(env, outpoint, config.entry_ttl_ledgers).ok_or(WritzLendError::PositionNotFound)?;
    let tip_height = fresh_tip(env, config)?.height;
    accrue_position_interest(env, &mut pos, &mut proto);
    let price = get_btc_price_stroops(env, &config.oracle)?;
    let trigger = liquidation_trigger(config, &pos, tip_height, price)?;

    let ladder = get_ladder(env, outpoint).ok_or(WritzLendError::LadderMissing)?;
    let keeper_sats = ladder::keeper_sats(&pos, &ladder)?;
    let selection = liquidation::select_rung(&keeper_sats, pos.usdc_debt, config.liquidation_bonus_bp, price)?;
    let terms = LiquidationQuote {
        trigger,
        debt: pos.usdc_debt,
        rung: selection.rung,
        keeper_sats: selection.keeper_sats,
        keeper_pays: selection.keeper_pays_usdc,
        overshoot: selection.overshoot_usdc,
        shortfall: selection.shortfall_usdc,
        rung_txid: ladder::txid(env, &config.protocol_pubkey, &pos, &ladder, selection.rung)?,
        deadline_height: tip_height.saturating_add(SETTLEMENT_WINDOW_BLOCKS),
    };
    Ok(Liquidation { proto, pos, terms, price, tip_height })
}

/// Why `pos` can be liquidated now, or the reason it cannot. The caller has
/// accrued its interest and read a fresh tip and price. Writes nothing.
fn liquidation_trigger(
    config: &Config,
    pos: &Position,
    tip_height: u32,
    price: i128,
) -> Result<LiquidationTrigger, WritzLendError> {
    if pos.status != PositionStatus::Active {
        return Err(WritzLendError::PositionNotActive);
    }
    // No liquidation once the borrower's unilateral exit is this close.
    if !timelock_clears(pos.timelock_height, tip_height, LIQUIDATION_CUTOFF_BLOCKS) {
        return Err(WritzLendError::LiquidationWindowClosed);
    }
    if pos.usdc_debt <= 0 {
        return Err(WritzLendError::NothingToLiquidate);
    }
    if tip_height >= pos.maturity_height {
        return Ok(LiquidationTrigger::Maturity);
    }
    let collateral = collateral_value_stroops(pos.btc_satoshis, price)
        .ok_or(WritzLendError::Overflow)?;
    if health_ratio_bp(collateral, pos.usdc_debt) < config.liquidation_threshold_bp as i128 {
        return Ok(LiquidationTrigger::Price);
    }
    Err(WritzLendError::PositionHealthy)
}

/// True when the timelock height lies at least `blocks` above the tip.
fn timelock_clears(timelock_height: u32, tip_height: u32, blocks: u32) -> bool {
    timelock_height as u64 >= tip_height as u64 + blocks as u64
}

/// The stored protocol state with interest accrued to the current ledger, as
/// the next write would compute it. Nothing is written: views use this.
fn projected(env: &Env) -> ProtocolState {
    let mut proto = get_protocol(env);
    accrue_global(env, &mut proto);
    proto
}

/// An `Active` position with its debt brought up to the projected borrow
/// index, exactly as `accrue_position_interest` would leave it at the current
/// ledger. Nothing is written: views use this. Other positions are unchanged.
fn projected_position(env: &Env, mut pos: Position) -> Position {
    if pos.status != PositionStatus::Active {
        return pos;
    }
    let proto = projected(env);
    if pos.usdc_debt > 0 && pos.debt_index > 0 {
        pos.usdc_debt = pos.usdc_debt.saturating_mul(proto.borrow_index) / pos.debt_index;
    }
    pos.debt_index = proto.borrow_index;
    pos.last_update_ledger = env.ledger().sequence();
    pos
}

/// Brings the global borrow index up to date, charging interest on all
/// outstanding debt at the rate in force since the last update. Must run
/// before anything changes `total_borrowed` or `total_scaled_supply`, so the
/// interval just ended is priced at the utilization that held during it -
/// not at whatever a caller sets it to right now (GHSA-c9gg-c476-9vc8).
fn accrue_global(env: &Env, proto: &mut ProtocolState) {
    let current = env.ledger().sequence();
    let (borrow_index, supply_index, total_borrowed, reserve) = rates::project(proto, current);
    proto.borrow_index = borrow_index;
    proto.supply_index = supply_index;
    proto.total_borrowed = total_borrowed;
    proto.reserve_usdc = reserve;
    proto.index_ledger = current;
    // Interest that lifts an impaired pool back to one tenth ends its
    // recovery: no stale target stays in state.
    loss::clear_stale_recovery(proto);
}

/// Brings `pos.usdc_debt` up to date with the global borrow index. The
/// interest itself was already added to `total_borrowed` and the reserve by
/// `accrue_global`, which this calls first.
fn accrue_position_interest(env: &Env, pos: &mut Position, proto: &mut ProtocolState) {
    accrue_global(env, proto);
    if pos.usdc_debt > 0 && pos.debt_index > 0 {
        pos.usdc_debt = pos.usdc_debt.saturating_mul(proto.borrow_index) / pos.debt_index;
    }
    pos.debt_index = proto.borrow_index;
    pos.last_update_ledger = env.ledger().sequence();
}
