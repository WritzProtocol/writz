use soroban_sdk::{contracttype, Address, Bytes, Env, IntoVal, Val};
use spv_types::Outpoint;

use crate::types::{Config, Escrow, Ladder, Position, ProtocolState, RungCosignature};

/// Storage keys - each variant but `Guardian` maps to an isolated persistent
/// storage entry; `Guardian` is the one entry in instance storage.
///
/// Using per-entry keying (not a single growing map) prevents unbounded
/// instance storage growth, which is the #1 Soroban vulnerability class
/// identified by the Stellar Audit Bank (CertiK, OtterSec, Zellic).
#[contracttype]
pub enum DataKey {
    /// Singleton: protocol configuration (set once at initialization).
    Config,
    /// Singleton: global accounting state (borrowed/supplied totals).
    Protocol,
    /// Per-deposit position, keyed by the collateral outpoint.
    Position(Outpoint),
    /// The position's pre-signed liquidation transactions, keyed by the
    /// collateral outpoint. Written with the position and extended with it.
    Ladder(Outpoint),
    /// The liquidation of a position, keyed by the collateral outpoint. Kept
    /// after it settles or is refunded, until another one replaces it.
    Escrow(Outpoint),
    /// The protocol's signature for the rung a liquidation selected, keyed by
    /// the collateral outpoint. Written once and never replaced.
    RungCosignature(Outpoint),
    /// USDC refunds owed to a keeper whose account could not receive them,
    /// over every liquidation. Absent when nothing is owed.
    KeeperRefundDue(Address),
    /// Per-lender supply balance, **scaled**: USDC value is
    /// `scaled * supply_index / INDEX_ONE`.
    SupplyBalance(Address),
    /// The relayer-published, co-signed Path A release PSBT for a fully
    /// repaid position, keyed by the collateral outpoint. Lets a user
    /// retrieve and broadcast their release transaction even if the Writz
    /// frontend is unavailable.
    ReleasePsbt(Outpoint),
    /// Singleton, in instance storage: the guardian allowed to pause the
    /// pool, absent until the admin sets one with `set_guardian`.
    Guardian,
}

// Each ledger targets a 5-second close time.
pub const LEDGERS_PER_DAY: u32 = 17_280;

// Frequently-touched singletons (Config, Protocol): 90-day window.
// Every state-changing call reads config and updates protocol, so these
// entries are refreshed on every transaction. They are written once per
// deployment, so their rent does not scale with use.
pub(crate) const PERSISTENT_BUMP:      u32 = 90  * LEDGERS_PER_DAY;
pub(crate) const PERSISTENT_THRESHOLD: u32 = 30  * LEDGERS_PER_DAY;

// Per-user entries (Position, Ladder, Escrow, RungCosignature, KeeperRefundDue,
// SupplyBalance, ReleasePsbt) are kept live for `Config::entry_ttl_ledgers`, set at
// deployment, or longer where `ladder_window` says so. Each deposit, supply or
// release creates one, and the rent for that window is paid by the
// transaction that creates it, at whatever rate the network charges then.
// Mainnet runs the network maximum (180 days); a network whose live state is
// above its target size can price that window above what one transaction
// fee can hold, so it runs a short window and keeps live entries up with the
// permissionless `refresh_*` calls instead.

/// Longest `entry_ttl_ledgers` the constructor accepts: the network's
/// maximum entry TTL (`maxEntryTtl`, 3,110,400 ledgers, about 180 days).
pub const MAX_ENTRY_TTL_LEDGERS: u32 = 180 * LEDGERS_PER_DAY;
/// Shortest `entry_ttl_ledgers` the constructor accepts. A window below the
/// network's minimum persistent TTL (7 days today) only means an entry is
/// never extended past that minimum; it never shortens one.
pub const MIN_ENTRY_TTL_LEDGERS: u32 = LEDGERS_PER_DAY;

/// Ledgers that close while Bitcoin mines one block: 600 seconds at 5 each.
pub const LEDGERS_PER_BITCOIN_BLOCK: u32 = 120;

/// How long the entries a liquidation needs are kept live, counted from the
/// Bitcoin height `height`: until the timelock, never less than the configured
/// window nor more than the network allows. A timelock beyond that maximum
/// (about 25,920 blocks) stays live only if something extends the position
/// again, which `refresh_position_ttl` lets anyone do.
pub fn ladder_window(timelock_height: u32, height: u32, entry_ttl: u32) -> u32 {
    timelock_height
        .saturating_sub(height)
        .saturating_mul(LEDGERS_PER_BITCOIN_BLOCK)
        .max(entry_ttl)
        .min(MAX_ENTRY_TTL_LEDGERS)
}

// A touched per-user entry is topped back up to its window once less than
// a third of it remains, never waiting past the last 30 days. Mainnet's
// 180-day window keeps the 30-day threshold it has always had.
const PERMANENT_THRESHOLD: u32 = 30 * LEDGERS_PER_DAY;

fn touch_threshold(window: u32) -> u32 {
    (window / 3).min(PERMANENT_THRESHOLD)
}

/// Extends `key` to `window` ledgers if less than `touch_threshold(window)`
/// remain. `extend_ttl` never shortens an entry, so a window below the
/// network minimum leaves a new entry at that minimum.
fn touch<K: IntoVal<Env, Val>>(env: &Env, key: &K, window: u32) {
    env.storage()
        .persistent()
        .extend_ttl(key, touch_threshold(window), window);
}

/// Extends `key` to the full `window` whenever less than that remains. The
/// threshold must not be 0: a TTL is never below 0, so `extend_ttl(key, 0, _)`
/// never extends anything.
fn refresh<K: IntoVal<Env, Val>>(env: &Env, key: &K, window: u32) {
    env.storage().persistent().extend_ttl(key, window, window);
}

// The contract instance and its wasm code entry have TTLs of their own. The
// instance holds one small entry, the guardian, which lives exactly as long
// as the instance does; if either is archived every call fails until someone
// restores it. They are kept on the Config window, and since every call reads
// Config, any activity keeps the contract and the guardian live.
// `instance().extend_ttl` extends the instance and the code entry together.

fn touch_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
}

/// The per-user entry window this deployment was configured with.
pub fn entry_ttl(env: &Env) -> u32 {
    get_config(env).map_or(0, |c| c.entry_ttl_ledgers)
}

// ── Config ────────────────────────────────────────────────────────────────────

pub fn get_config(env: &Env) -> Option<Config> {
    let key = DataKey::Config;
    let result: Option<Config> = env.storage().persistent().get(&key);
    if result.is_some() {
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
        touch_instance(env);
    }
    result
}

pub fn set_config(env: &Env, config: &Config) {
    let key = DataKey::Config;
    env.storage().persistent().set(&key, config);
    env.storage()
        .persistent()
        .extend_ttl(&key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
    touch_instance(env);
}

// ── Guardian ──────────────────────────────────────────────────────────────────

/// The configured guardian, or `None` when the role is disabled. Kept in
/// instance storage, whose TTL every call that reads Config extends.
pub fn get_guardian(env: &Env) -> Option<Address> {
    env.storage().instance().get(&DataKey::Guardian)
}

/// Sets the guardian, or removes it when `guardian` is `None`.
pub fn set_guardian(env: &Env, guardian: &Option<Address>) {
    match guardian {
        Some(addr) => env.storage().instance().set(&DataKey::Guardian, addr),
        None => env.storage().instance().remove(&DataKey::Guardian),
    }
    touch_instance(env);
}

// ── ProtocolState ─────────────────────────────────────────────────────────────

pub fn get_protocol(env: &Env) -> ProtocolState {
    let key = DataKey::Protocol;
    match env.storage().persistent().get::<_, ProtocolState>(&key) {
        Some(state) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
            state
        }
        // No ProtocolState written yet (lazy-initialized on first activity).
        None => ProtocolState {
            reserve_usdc: 0,
            total_scaled_supply: 0,
            supply_index: crate::rates::INDEX_ONE,
            total_borrowed: 0,
            borrow_index: crate::rates::INDEX_ONE,
            index_ledger: env.ledger().sequence(),
            unabsorbed_loss: 0,
            recovery_index: 0,
            total_pending_liquidation: 0,
        },
    }
}

pub fn set_protocol(env: &Env, state: &ProtocolState) {
    let key = DataKey::Protocol;
    env.storage().persistent().set(&key, state);
    env.storage()
        .persistent()
        .extend_ttl(&key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
}

pub fn refresh_protocol_ttl(env: &Env) {
    let proto_key = DataKey::Protocol;
    if env.storage().persistent().has(&proto_key) {
        refresh(env, &proto_key, PERSISTENT_BUMP);
    }
    // Also extend Config: if it expires, all functions return NotInitialized.
    let config_key = DataKey::Config;
    if env.storage().persistent().has(&config_key) {
        refresh(env, &config_key, PERSISTENT_BUMP);
    }
    // And the instance and code, which no other entry point refreshes in full.
    env.storage()
        .instance()
        .extend_ttl(PERSISTENT_BUMP, PERSISTENT_BUMP);
}

// ── Position ──────────────────────────────────────────────────────────────────

/// Reads a position and, when it is near the end of its window, tops it
/// back up, so a loan that is being borrowed against, repaid or liquidated
/// stays live without a separate refresh.
pub fn get_position(env: &Env, outpoint: &Outpoint, ttl: u32) -> Option<Position> {
    let key = DataKey::Position(outpoint.clone());
    let result: Option<Position> = env.storage().persistent().get(&key);
    if result.is_some() {
        touch(env, &key, ttl);
        extend_ladder(env, outpoint, ttl, touch);
    }
    result
}

pub fn set_position(env: &Env, outpoint: &Outpoint, pos: &Position, ttl: u32) {
    let key = DataKey::Position(outpoint.clone());
    env.storage().persistent().set(&key, pos);
    touch(env, &key, ttl);
}

/// Writes a new position with its ladder, both live for the whole `window`
/// (see `ladder_window`).
pub fn create_position(env: &Env, outpoint: &Outpoint, pos: &Position, ladder: &Ladder, window: u32) {
    let (position_key, ladder_key) = (DataKey::Position(outpoint.clone()), DataKey::Ladder(outpoint.clone()));
    env.storage().persistent().set(&position_key, pos);
    env.storage().persistent().set(&ladder_key, ladder);
    refresh(env, &position_key, window);
    refresh(env, &ladder_key, window);
}

/// Extend the TTL of a position entry, and of its ladder, escrow and rung
/// co-signature, to the full configured window.
///
/// Permissionless: any keeper or the borrower themselves can call this.
/// Returns false if no position exists for the given outpoint.
pub fn refresh_position_ttl(env: &Env, outpoint: &Outpoint, ttl: u32) -> bool {
    let key = DataKey::Position(outpoint.clone());
    if !env.storage().persistent().has(&key) {
        return false;
    }
    refresh(env, &key, ttl);
    extend_ladder(env, outpoint, ttl, refresh);
    for key in [DataKey::Escrow(outpoint.clone()), DataKey::RungCosignature(outpoint.clone())] {
        if env.storage().persistent().has(&key) {
            refresh(env, &key, ttl);
        }
    }
    true
}

// ── Ladder ────────────────────────────────────────────────────────────────────
//
// A ladder is created in the same call as its position and extended whenever
// the position is, by the same rule, so no call of this contract lets one
// expire before the other. If someone extends or restores only one of them
// with a Stellar operation, nothing is lost: a call that needs an archived
// entry restores it first, and never reads it as absent.

/// Applies `extend` to the ladder of a position, if it has one. `set_position`
/// does not need it: each caller reads the position first.
fn extend_ladder(env: &Env, outpoint: &Outpoint, ttl: u32, extend: fn(&Env, &DataKey, u32)) {
    let key = DataKey::Ladder(outpoint.clone());
    if env.storage().persistent().has(&key) {
        extend(env, &key, ttl);
    }
}

/// The ladder of a position. Reading the position is what extends it.
pub fn get_ladder(env: &Env, outpoint: &Outpoint) -> Option<Ladder> {
    env.storage().persistent().get(&DataKey::Ladder(outpoint.clone()))
}

pub fn has_ladder(env: &Env, outpoint: &Outpoint) -> bool {
    env.storage().persistent().has(&DataKey::Ladder(outpoint.clone()))
}

// ── Escrow ────────────────────────────────────────────────────────────────────

pub fn get_escrow(env: &Env, outpoint: &Outpoint, ttl: u32) -> Option<Escrow> {
    let key = DataKey::Escrow(outpoint.clone());
    let result: Option<Escrow> = env.storage().persistent().get(&key);
    if result.is_some() {
        touch(env, &key, ttl);
    }
    result
}

pub fn set_escrow(env: &Env, outpoint: &Outpoint, escrow: &Escrow, ttl: u32) {
    let key = DataKey::Escrow(outpoint.clone());
    env.storage().persistent().set(&key, escrow);
    touch(env, &key, ttl);
}

// ── Rung co-signature ─────────────────────────────────────────────────────────

pub fn get_rung_cosignature(env: &Env, outpoint: &Outpoint, ttl: u32) -> Option<RungCosignature> {
    let key = DataKey::RungCosignature(outpoint.clone());
    let result: Option<RungCosignature> = env.storage().persistent().get(&key);
    if result.is_some() {
        touch(env, &key, ttl);
    }
    result
}

/// Stores the co-signature live for the whole `window` (see `ladder_window`).
pub fn set_rung_cosignature(env: &Env, outpoint: &Outpoint, cosignature: &RungCosignature, window: u32) {
    let key = DataKey::RungCosignature(outpoint.clone());
    env.storage().persistent().set(&key, cosignature);
    refresh(env, &key, window);
}

/// Whether the rung selected for a position is co-signed, which bars a refund.
pub fn has_rung_cosignature(env: &Env, outpoint: &Outpoint) -> bool {
    env.storage().persistent().has(&DataKey::RungCosignature(outpoint.clone()))
}

// ── Keeper refunds ────────────────────────────────────────────────────────────

pub fn get_keeper_refund_due(env: &Env, keeper: &Address, ttl: u32) -> i128 {
    let key = DataKey::KeeperRefundDue(keeper.clone());
    match env.storage().persistent().get::<_, i128>(&key) {
        Some(due) => {
            touch(env, &key, ttl);
            due
        }
        None => 0,
    }
}

/// Records what a keeper is owed; zero removes the entry.
pub fn set_keeper_refund_due(env: &Env, keeper: &Address, due: i128, ttl: u32) {
    let key = DataKey::KeeperRefundDue(keeper.clone());
    if due == 0 {
        env.storage().persistent().remove(&key);
        return;
    }
    env.storage().persistent().set(&key, &due);
    touch(env, &key, ttl);
}

// ── Supply balance ────────────────────────────────────────────────────────────

pub fn get_supply_balance(env: &Env, lender: &Address, ttl: u32) -> i128 {
    let key = DataKey::SupplyBalance(lender.clone());
    match env.storage().persistent().get::<_, i128>(&key) {
        Some(bal) => {
            touch(env, &key, ttl);
            bal
        }
        None => 0,
    }
}

/// A lender's scaled balance for a view: one read, and no TTL extension, so
/// it needs neither the config nor a write.
pub fn peek_supply_balance(env: &Env, lender: &Address) -> i128 {
    env.storage().persistent().get::<_, i128>(&DataKey::SupplyBalance(lender.clone())).unwrap_or(0)
}

pub fn set_supply_balance(env: &Env, lender: &Address, balance: i128, ttl: u32) {
    let key = DataKey::SupplyBalance(lender.clone());
    env.storage().persistent().set(&key, &balance);
    touch(env, &key, ttl);
}

/// Extend the TTL of a lender's supply balance entry.
///
/// Permissionless. Returns false if the lender has no recorded balance.
pub fn refresh_supply_balance_ttl(env: &Env, lender: &Address, ttl: u32) -> bool {
    let key = DataKey::SupplyBalance(lender.clone());
    if !env.storage().persistent().has(&key) {
        return false;
    }
    refresh(env, &key, ttl);
    true
}

// ── Release PSBT ─────────────────────────────────────────────────────────────

pub fn get_release_psbt(env: &Env, outpoint: &Outpoint, ttl: u32) -> Option<Bytes> {
    let key = DataKey::ReleasePsbt(outpoint.clone());
    let result: Option<Bytes> = env.storage().persistent().get(&key);
    if result.is_some() {
        touch(env, &key, ttl);
    }
    result
}

pub fn set_release_psbt(env: &Env, outpoint: &Outpoint, psbt: &Bytes, ttl: u32) {
    let key = DataKey::ReleasePsbt(outpoint.clone());
    env.storage().persistent().set(&key, psbt);
    touch(env, &key, ttl);
}

/// Extend the TTL of a published release PSBT.
///
/// Permissionless - mirrors `refresh_position_ttl`/`refresh_supply_balance_ttl`.
/// Unlike those two, `ReleasePsbt` was previously only bumped as a side effect
/// of `get_release_psbt`/`set_release_psbt`, with no standalone refresh path.
/// A user who has repaid but hasn't yet fetched or broadcast their release
/// transaction could otherwise let this entry expire with no way to bump it
/// short of triggering another write. Returns false if no PSBT is on record
/// for this outpoint.
pub fn refresh_release_psbt_ttl(env: &Env, outpoint: &Outpoint, ttl: u32) -> bool {
    let key = DataKey::ReleasePsbt(outpoint.clone());
    if !env.storage().persistent().has(&key) {
        return false;
    }
    refresh(env, &key, ttl);
    true
}
