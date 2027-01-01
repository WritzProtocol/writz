#![cfg(test)]

extern crate std;

use soroban_sdk::{
    contract, contractimpl, testutils::{Address as _, Ledger},
    token::{Client as TokenClient, StellarAssetClient},
    symbol_short, Address, Bytes, BytesN, Env, InvokeError, Vec,
};

use spv_types::{Outpoint, SpvVerificationResult, TipStatus};

use crate::{
    error::WritzLendError,
    types::{KeeperInfo, LiquidationTrigger, Position, PositionStatus},
    WritzLendContract, WritzLendContractClient,
};

mod cosignature;
mod escrow;
mod ladder;
mod lifetime;
mod liquidation;
mod ml_dsa_accounts;
mod refund;

// ── Mock SPV contract ─────────────────────────────────────────────────────────
// Returns the SHA256d of the raw_tx as the txid (mirroring the real contract),
// using a fixed fake value so tests don't need real Bitcoin transactions.
// `set_txid` changes that value, for tests that need several positions.

#[contract]
struct MockSpv;

#[contractimpl]
impl MockSpv {
    pub fn verify_transaction(
        env: Env,
        _block_hash: BytesN<32>,
        _merkle_proof: Vec<BytesN<32>>,
        _tx_index: u32,
        _raw_tx: Bytes,
        min_confirmations: u32,
    ) -> SpvVerificationResult {
        env.storage().instance().set(&symbol_short!("min_conf"), &min_confirmations);
        env.storage().instance().set(&symbol_short!("verified"), &true);
        let txid = env
            .storage()
            .instance()
            .get(&symbol_short!("txid"))
            .unwrap_or(BytesN::from_array(&env, &[0xdeu8; 32]));
        SpvVerificationResult {
            txid,
            block_hash: BytesN::from_array(&env, &[0xadu8; 32]),
            block_height: env
                .storage()
                .instance()
                .get(&symbol_short!("block_h"))
                .unwrap_or(MOCK_BLOCK_HEIGHT),
            confirmations: 6,
        }
    }

    /// The txid the next `verify_transaction` calls return.
    pub fn set_txid(env: Env, txid: BytesN<32>) {
        env.storage().instance().set(&symbol_short!("txid"), &txid);
    }

    /// The height of the block the next `verify_transaction` calls report.
    pub fn set_block(env: Env, height: u32) {
        env.storage().instance().set(&symbol_short!("block_h"), &height);
    }

    /// The `min_confirmations` the last `verify_transaction` call asked for.
    pub fn last_min_confirmations(env: Env) -> u32 {
        env.storage().instance().get(&symbol_short!("min_conf")).unwrap_or(0)
    }

    /// The replay registry is tested in bitcoin-spv; this mock only records
    /// the output it was asked to consume, and whether `verify_transaction`
    /// ran before it in the same deposit.
    pub fn consume_writz_outpoint(
        env: Env,
        _consumer: Address,
        _depositor: Address,
        _raw_tx: Bytes,
        vout: u32,
        _protocol_pubkey: BytesN<33>,
        _user_pubkey: BytesN<33>,
        _timelock_height: u32,
        _key_sig: BytesN<65>,
    ) -> BytesN<32> {
        let store = env.storage().instance();
        assert!(!store.get(&symbol_short!("no_consum")).unwrap_or(false), "consume_writz_outpoint was called");
        let verified: bool = store.get(&symbol_short!("verified")).unwrap_or(false);
        store.set(&symbol_short!("verified"), &false);
        store.set(&symbol_short!("ver_first"), &verified);
        store.set(&symbol_short!("vout"), &vout);
        store.get(&symbol_short!("txid")).unwrap_or(BytesN::from_array(&env, &[0xdeu8; 32]))
    }

    /// Makes every later `consume_writz_outpoint` call panic. A refused deposit
    /// undoes what the call recorded, so this is how a test sees that it was
    /// never made.
    pub fn refuse_consume(env: Env) {
        env.storage().instance().set(&symbol_short!("no_consum"), &true);
    }

    /// The `vout` the last `consume_writz_outpoint` call recorded, and
    /// whether `verify_transaction` had run before it.
    pub fn last_consumed(env: Env) -> Option<(u32, bool)> {
        let store = env.storage().instance();
        let vout: u32 = store.get(&symbol_short!("vout"))?;
        Some((vout, store.get(&symbol_short!("ver_first")).unwrap_or(false)))
    }

    /// The tip status: `MOCK_TIP_HEIGHT` unless a test moved it with
    /// `set_tip`, `None` after `clear_tip`. Its header time is `hdr_age`
    /// seconds and its last change `upd_age` seconds (both 0 by default)
    /// before the current ledger time, so the tip stays fresh however far a
    /// test moves the clock unless it ages one of them on purpose.
    pub fn get_tip_status(env: Env) -> Option<TipStatus> {
        let store = env.storage().instance();
        if store.get(&symbol_short!("no_tip")).unwrap_or(false) {
            return None;
        }
        let now = env.ledger().timestamp();
        let hdr_age: u64 = store.get(&symbol_short!("hdr_age")).unwrap_or(0);
        let upd_age: u64 = store.get(&symbol_short!("upd_age")).unwrap_or(0);
        Some(TipStatus {
            height: store.get(&symbol_short!("tip_h")).unwrap_or(MOCK_TIP_HEIGHT),
            hash: BytesN::from_array(&env, &[0x7au8; 32]),
            header_time: now.saturating_sub(hdr_age) as u32,
            updated_at: now.saturating_sub(upd_age),
        })
    }

    /// The chain switch still rewriting the height index: `None` unless a
    /// test started one with `set_pending_reorg`. The real contract returns a
    /// `PendingReorg`; `writz-lend` only tests whether one is present.
    pub fn get_pending_reorg(env: Env) -> Option<u32> {
        env.storage().instance().get(&symbol_short!("reorg"))
    }

    pub fn set_pending_reorg(env: Env, next_height: Option<u32>) {
        let store = env.storage().instance();
        match next_height {
            Some(h) => store.set(&symbol_short!("reorg"), &h),
            None => store.remove(&symbol_short!("reorg")),
        }
    }

    pub fn set_tip(env: Env, height: u32) {
        env.storage()
            .instance()
            .set(&symbol_short!("tip_h"), &height);
    }

    pub fn clear_tip(env: Env) {
        env.storage()
            .instance()
            .set(&symbol_short!("no_tip"), &true);
    }

    pub fn set_hdr_age(env: Env, secs: u64) {
        env.storage()
            .instance()
            .set(&symbol_short!("hdr_age"), &secs);
    }

    pub fn set_upd_age(env: Env, secs: u64) {
        env.storage()
            .instance()
            .set(&symbol_short!("upd_age"), &secs);
    }
}

// ── Mock Reflector oracle ──────────────────────────────────────────────────
// Mirrors the real Reflector external-prices instance's confirmed shape
// (decimals=14, see docs/how-it-works/stellar-side.md and
// contracts/scripts/verify-oracles.sh). The price is scaled so it converts
// to exactly 600_000_000_000 USDC-stroops-per-BTC -
// 6_000_000_000_000_000_000 / 10^(14-7) = 600_000_000_000 - the same value
// this test suite's collateral math was already written against under the
// old stub, so no existing assertion needs to change.
//
// Returns the *current* ledger timestamp on every call, not a fixed one, so
// the price never goes stale no matter how far other tests advance
// `env.ledger().timestamp()` - tests that need a stale or missing price use
// the dedicated mocks below instead.

#[contract]
struct MockReflector;

#[contractimpl]
impl MockReflector {
    pub fn lastprice(env: Env, _asset: crate::oracle::Asset) -> Option<crate::oracle::PriceData> {
        Some(crate::oracle::PriceData {
            price: 6_000_000_000_000_000_000,
            timestamp: env.ledger().timestamp(),
        })
    }

    pub fn decimals(_env: Env) -> u32 {
        14
    }
}

/// Same price as `MockReflector` but at 7 decimals instead of 14, with the
/// raw price already in USDC-stroops units (no scaling needed) - exercises
/// the `decimals >= USDC_DECIMALS` branch of `get_btc_price_stroops`'s
/// conversion math at the `decimals == USDC_DECIMALS` boundary, where the
/// divisor is `10^0 = 1` (no actual scaling), proving the scaling reads
/// `decimals()` live rather than assuming 14.
#[contract]
struct MockReflectorSevenDecimals;

#[contractimpl]
impl MockReflectorSevenDecimals {
    pub fn lastprice(
        env: Env,
        _asset: crate::oracle::Asset,
    ) -> Option<crate::oracle::PriceData> {
        Some(crate::oracle::PriceData {
            price: 600_000_000_000,
            timestamp: env.ledger().timestamp(),
        })
    }

    pub fn decimals(_env: Env) -> u32 {
        7
    }
}

/// Exercises the decimals < USDC_DECIMALS (multiply) branch of
/// get_btc_price_stroops's scaling math - no existing mock does, since
/// Reflector's real decimals() (14) and the USDC_DECIMALS constant (7)
/// both take the >= branch. price=6_000_000 at decimals=2 scales to
/// 6_000_000 * 10^(7-2) = 600_000_000_000 stroops/BTC, the same effective
/// price every other mock in this file uses.
#[contract]
struct MockReflectorTwoDecimals;

#[contractimpl]
impl MockReflectorTwoDecimals {
    pub fn lastprice(
        env: Env,
        _asset: crate::oracle::Asset,
    ) -> Option<crate::oracle::PriceData> {
        Some(crate::oracle::PriceData {
            price: 6_000_000,
            timestamp: env.ledger().timestamp(),
        })
    }

    pub fn decimals(_env: Env) -> u32 {
        2
    }
}

#[contract]
struct MockReflectorNoPrice;

#[contractimpl]
impl MockReflectorNoPrice {
    pub fn lastprice(
        _env: Env,
        _asset: crate::oracle::Asset,
    ) -> Option<crate::oracle::PriceData> {
        None
    }

    pub fn decimals(_env: Env) -> u32 {
        14
    }
}

/// Always reports a fixed timestamp of 0, regardless of when it's called -
/// paired with advancing `env.ledger().timestamp()` past
/// `oracle::MAX_PRICE_STALENESS_SECS` in a test, this simulates an oracle
/// that stopped updating.
#[contract]
struct MockReflectorStale;

#[contractimpl]
impl MockReflectorStale {
    pub fn lastprice(
        _env: Env,
        _asset: crate::oracle::Asset,
    ) -> Option<crate::oracle::PriceData> {
        Some(crate::oracle::PriceData {
            price: 6_000_000_000_000_000_000,
            timestamp: 0,
        })
    }

    pub fn decimals(_env: Env) -> u32 {
        14
    }
}

/// A fresh price in whole dollars, $60,000 until `set_usd` changes it.
#[contract]
struct MockReflectorSettable;

#[contractimpl]
impl MockReflectorSettable {
    pub fn set_usd(env: Env, usd: i128) {
        env.storage().instance().set(&symbol_short!("usd"), &usd);
    }

    pub fn lastprice(
        env: Env,
        _asset: crate::oracle::Asset,
    ) -> Option<crate::oracle::PriceData> {
        let usd: i128 = env.storage().instance().get(&symbol_short!("usd")).unwrap_or(60_000);
        Some(crate::oracle::PriceData { price: usd, timestamp: env.ledger().timestamp() })
    }

    pub fn decimals(_env: Env) -> u32 {
        0
    }
}

// ── Test fixtures ─────────────────────────────────────────────────────────────

/// The script the borrower's remainder is paid to: P2WPKH.
fn payout_spk(env: &Env) -> Bytes {
    let mut spk = Bytes::from_slice(env, &[0x00, 0x14]);
    spk.extend_from_slice(&[0x77; 20]);
    spk
}

/// A signature by `key` over `digest`, in the form a ladder is submitted in.
fn sign_rung(env: &Env, key: &k256::ecdsa::SigningKey, digest: &soroban_sdk::crypto::Hash<32>) -> BytesN<65> {
    let (signature, recovery_id) = key.sign_prehash_recoverable(&digest.to_array()).unwrap();
    let mut sig = [0u8; 65];
    sig[..64].copy_from_slice(&signature.to_bytes());
    sig[64] = recovery_id.to_byte();
    BytesN::from_array(env, &sig)
}

/// `key`'s signature over every rung of the output of `raw_tx` that pays
/// `spk`, the Writz script of `key` and `timelock`. Signatures that are not
/// valid when no ladder exists for it, so a deposit refused for another reason
/// is refused for that reason.
fn sign_ladder(
    s: &Setup,
    key: &k256::ecdsa::SigningKey,
    txid: &BytesN<32>,
    raw_tx: &Bytes,
    spk: &Bytes,
    timelock: u32,
) -> Vec<BytesN<65>> {
    let (vout, collateral_sats) = spv_types::btc_parser::find_output(raw_tx, spk).unwrap_or_default();
    let digests = spv_types::ladder::rung_sighashes(
        &s.env,
        &spv_types::ladder::LadderInput {
            outpoint_txid: txid,
            vout,
            collateral_sats,
            witness_script: &spv_types::script::redeem_script(
                &s.env, &fake_protocol_pubkey(&s.env), &pubkey_of(&s.env, key), timelock,
            ),
            keeper_spk: &fake_keeper_script(&s.env),
            payout_spk: &payout_spk(&s.env),
        },
    );
    match digests {
        Ok(digests) => Vec::from_iter(&s.env, digests.iter().map(|digest| sign_rung(&s.env, key, digest))),
        Err(_) => Vec::from_array(&s.env, core::array::from_fn::<_, 10, _>(|_| BytesN::from_array(&s.env, &[1; 65]))),
    }
}

/// The setup depositor's ladder for a deposit made with `raw_tx`.
fn deposit_ladder(s: &Setup, raw_tx: &Bytes) -> Vec<BytesN<65>> {
    sign_ladder(s, &user_signing_key(), &mock_txid(&s.env), raw_tx, &s.spk, TEST_TIMELOCK)
}

/// Builds a minimal legacy Bitcoin transaction with a single output paying
/// `value_sat` to the given scriptPubKey.
fn build_deposit_tx(value_sat: u64, spk: &Bytes) -> std::vec::Vec<u8> {
    let mut spk_bytes = std::vec![0u8; spk.len() as usize];
    spk.copy_into_slice(&mut spk_bytes);
    let mut tx = std::vec::Vec::new();
    // version
    tx.extend_from_slice(&1u32.to_le_bytes());
    // 1 input
    tx.push(0x01);
    tx.extend_from_slice(&[0u8; 32]); // prev hash
    tx.extend_from_slice(&0xffff_ffffu32.to_le_bytes()); // prev index
    tx.push(0x00); // empty scriptSig
    tx.extend_from_slice(&0xffff_fffeu32.to_le_bytes()); // sequence
    // 1 output
    tx.push(0x01);
    tx.extend_from_slice(&value_sat.to_le_bytes());
    tx.push(spk_bytes.len() as u8); // scriptPubKey len
    tx.extend_from_slice(&spk_bytes);
    // locktime
    tx.extend_from_slice(&0u32.to_le_bytes());
    tx
}

fn fake_p2wsh_spk(hash_byte: u8, env: &Env) -> Bytes {
    let mut spk = std::vec![0x00u8, 0x20];
    spk.extend_from_slice(&[hash_byte; 32]);
    Bytes::from_slice(env, &spk)
}

fn fake_block_hash(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[0xadu8; 32])
}

fn fake_proof(env: &Env) -> Vec<BytesN<32>> {
    Vec::new(env)
}

/// A fake 33-byte compressed Bitcoin public key (compressed-prefix byte +
/// 32 arbitrary bytes) - this test suite never validates curve membership.
fn fake_user_pubkey(env: &Env) -> BytesN<33> {
    real_user_pubkey(env)
}

/// Block height the mock SPV reports for the block holding the deposit.
const MOCK_BLOCK_HEIGHT: u32 = 2_900_000;

/// A valid default timelock: 5,328 blocks above the mock deposit block.
const TEST_TIMELOCK: u32 = 2_905_328;

/// Default `bitcoin-spv` tip in the mock: the deposit block plus 5, so the
/// deposit has its 6 confirmations and `TEST_TIMELOCK` is 5,323 blocks ahead.
const MOCK_TIP_HEIGHT: u32 = MOCK_BLOCK_HEIGHT + 5;

/// The protocol's co-signing key in this suite.
fn protocol_signing_key() -> k256::ecdsa::SigningKey {
    k256::ecdsa::SigningKey::from_slice(&[0x11u8; 32]).unwrap()
}

fn fake_protocol_pubkey(env: &Env) -> BytesN<33> {
    pubkey_of(env, &protocol_signing_key())
}

/// The keeper's P2WPKH output script.
fn fake_keeper_script(env: &Env) -> Bytes {
    keeper_script(env, &[0x00, 0x14], 20)
}

/// `prefix` followed by `len` filler bytes.
fn keeper_script(env: &Env, prefix: &[u8], len: usize) -> Bytes {
    let mut spk = Bytes::from_slice(env, prefix);
    spk.extend_from_slice(&std::vec![0x22u8; len]);
    spk
}

/// The scriptPubKey a correct Writz deposit output carries for `timelock`.
fn writz_spk(env: &Env, timelock: u32) -> Bytes {
    spv_types::script::p2wsh_script_pubkey(
        env,
        &fake_protocol_pubkey(env),
        &fake_user_pubkey(env),
        timelock,
    )
}

struct Setup {
    env: Env,
    admin: Address,
    supplier: Address,
    depositor: Address,
    keeper: Address,
    relayer: Address,
    client: WritzLendContractClient<'static>,
    usdc: Address,
    /// Default mock Reflector oracle's address, kept for any future test
    /// that wants to switch back to it after swapping in a different mock
    /// via `set_oracle` - none of the current tests read it back.
    #[allow(dead_code)]
    oracle: Address,
    /// The mock `bitcoin-spv` this pool calls.
    spv: Address,
    /// The 34-byte P2WSH scriptPubKey used in test deposit transactions.
    spk: Bytes,
    /// Raw transaction bytes matching `spk` with 500_000 sats deposited.
    raw_tx: Bytes,
}

/// Mainnet deposit parameters, the ones every test runs under unless it says otherwise.
const MAINNET_MIN_CONFIRMATIONS: u32 = 6;
const MAINNET_MIN_DEPOSIT_SATS: u64 = 100_000;
/// Mainnet per-user entry window: 180 days, the network maximum.
const MAINNET_ENTRY_TTL: u32 = crate::MAX_ENTRY_TTL_LEDGERS;

fn setup() -> Setup {
    setup_with(MAINNET_MIN_CONFIRMATIONS, MAINNET_MIN_DEPOSIT_SATS)
}

fn setup_with(min_confirmations: u32, min_deposit_satoshis: u64) -> Setup {
    setup_full(min_confirmations, min_deposit_satoshis, MAINNET_ENTRY_TTL)
}

fn setup_full(min_confirmations: u32, min_deposit_satoshis: u64, entry_ttl_ledgers: u32) -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(1_000);

    let admin = Address::generate(&env);
    let supplier = Address::generate(&env);
    let depositor = Address::generate(&env);
    let keeper = Address::generate(&env);
    let relayer = Address::generate(&env);

    // Deploy USDC stellar asset contract.
    let usdc_id = env.register_stellar_asset_contract_v2(admin.clone());
    usdc_id.issuer().set_flag(soroban_sdk::testutils::IssuerFlags::RevocableFlag);
    let usdc = usdc_id.address();
    let usdc_admin = StellarAssetClient::new(&env, &usdc);

    // Mint USDC for supplier and keeper.
    usdc_admin.mint(&supplier, &10_000_000_000_000_i128); // 1_000_000 USDC
    usdc_admin.mint(&keeper, &10_000_000_000_i128);       // 1_000 USDC

    // Deploy mock SPV and mock Reflector oracle.
    let spv = env.register(MockSpv, ());
    let oracle = env.register(MockReflector, ());

    // Deploy WritzLend.
    let pl = env.register(
        WritzLendContract,
        (
            admin.clone(),
            spv.clone(),
            usdc.clone(),
            oracle.clone(),
            keeper.clone(),
            fake_keeper_script(&env),
            relayer.clone(),
            fake_protocol_pubkey(&env),
            min_confirmations,
            min_deposit_satoshis,
            entry_ttl_ledgers,
        ),
    );
    let client = WritzLendContractClient::new(&env, &pl);


    // Pre-build deposit transaction artifacts.
    let sat_amount = 500_000u64; // 0.005 BTC
    let spk = writz_spk(&env, TEST_TIMELOCK);
    let raw_bytes = build_deposit_tx(sat_amount, &spk);
    let raw_tx = Bytes::from_slice(&env, &raw_bytes);

    Setup {
        env,
        admin,
        supplier,
        depositor,
        keeper,
        relayer,
        client,
        usdc,
        oracle,
        spv,
        spk,
        raw_tx,
    }
}

// ── Initialization ────────────────────────────────────────────────────────────

#[test]
fn initialize_sets_config() {
    let s = setup();
    let state = s.client.get_protocol_state();
    assert_eq!(state.total_scaled_supply, 0);
    assert_eq!(state.supply_index, crate::rates::INDEX_ONE);
    assert_eq!(state.total_borrowed, 0);
}

// ── deposit ───────────────────────────────────────────────────────────────────

/// A deposit whose SPV proof yields `txid`, so one test can hold several positions.
fn deposit_as(s: &Setup, txid: &BytesN<32>) -> Outpoint {
    MockSpvClient::new(&s.env, &s.spv).set_txid(txid);
    let sig = sign_with(&s.env, &user_signing_key(), &s.client.address, &s.depositor, txid);
    s.client.deposit(
        &s.depositor, &fake_block_hash(&s.env), &fake_proof(&s.env), &0u32, &s.raw_tx, &s.spk,
        &TEST_TIMELOCK, &fake_user_pubkey(&s.env), &sig,
        &payout_spk(&s.env), &sign_ladder(s, &user_signing_key(), txid, &s.raw_tx, &s.spk, TEST_TIMELOCK),
    )
}

fn do_deposit(s: &Setup) -> Outpoint {
    s.client.deposit(
        &s.depositor,
        &fake_block_hash(&s.env),
        &fake_proof(&s.env),
        &0u32,
        &s.raw_tx,
        &s.spk,
        &TEST_TIMELOCK,
        &fake_user_pubkey(&s.env),
        &sign_deposit(s),
        &payout_spk(&s.env),
        &deposit_ladder(s, &s.raw_tx),
    )
}

#[test]
fn deposit_proves_inclusion_before_it_consumes_the_output() {
    let s = setup();
    do_deposit(&s);
    assert_eq!(MockSpvClient::new(&s.env, &s.spv).last_consumed(), Some((0, true)));
}

#[test]
fn deposit_consumes_the_vout_of_the_matching_output() {
    let s = setup();
    // The Writz output is the second output: index 1 is what gets recorded.
    let mut spk = std::vec![0u8; s.spk.len() as usize];
    s.spk.copy_into_slice(&mut spk);
    let mut tx = std::vec::Vec::new();
    tx.extend_from_slice(&1u32.to_le_bytes());
    tx.push(0x01);
    tx.extend_from_slice(&[0u8; 32]);
    tx.extend_from_slice(&0xffff_ffffu32.to_le_bytes());
    tx.push(0x00);
    tx.extend_from_slice(&0xffff_fffeu32.to_le_bytes());
    tx.push(0x02);
    let other = fake_p2wsh_spk(0x11, &s.env);
    tx.extend_from_slice(&7_000u64.to_le_bytes());
    tx.push(34);
    for i in 0..34 {
        tx.push(other.get(i).unwrap());
    }
    tx.extend_from_slice(&500_000u64.to_le_bytes());
    tx.push(spk.len() as u8);
    tx.extend_from_slice(&spk);
    tx.extend_from_slice(&0u32.to_le_bytes());
    let raw_tx = Bytes::from_slice(&s.env, &tx);

    let outpoint = s.client.deposit(
        &s.depositor, &fake_block_hash(&s.env), &fake_proof(&s.env), &0u32, &raw_tx, &s.spk,
        &TEST_TIMELOCK, &fake_user_pubkey(&s.env), &sign_deposit(&s),
        &payout_spk(&s.env), &deposit_ladder(&s, &raw_tx),
    );
    assert_eq!(MockSpvClient::new(&s.env, &s.spv).last_consumed(), Some((1, true)));
    assert_eq!(s.client.get_position(&outpoint).unwrap().btc_satoshis, 500_000);
}

#[test]
fn deposit_creates_active_position() {
    let s = setup();
    let outpoint = do_deposit(&s);
    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.status, PositionStatus::Active);
    assert_eq!(pos.btc_satoshis, 500_000);
    assert_eq!(pos.usdc_debt, 0);
    assert_eq!(pos.depositor, s.depositor);
}

/// A second depositor, with a Bitcoin key of its own.
fn second_signing_key() -> k256::ecdsa::SigningKey {
    k256::ecdsa::SigningKey::from_slice(&[0x43u8; 32]).unwrap()
}

fn pubkey_of(env: &Env, key: &k256::ecdsa::SigningKey) -> BytesN<33> {
    let point = key.verifying_key().to_encoded_point(true);
    let mut out = [0u8; 33];
    out.copy_from_slice(point.as_bytes());
    BytesN::from_array(env, &out)
}

/// A legacy Bitcoin transaction paying each `(value_sat, scriptPubKey)` in order.
fn build_tx(env: &Env, outputs: &[(u64, &Bytes)]) -> Bytes {
    let mut tx = std::vec::Vec::new();
    tx.extend_from_slice(&1u32.to_le_bytes());
    tx.push(0x01);
    tx.extend_from_slice(&[0u8; 32]);
    tx.extend_from_slice(&0xffff_ffffu32.to_le_bytes());
    tx.push(0x00);
    tx.extend_from_slice(&0xffff_fffeu32.to_le_bytes());
    tx.push(outputs.len() as u8);
    for (value_sat, spk) in outputs {
        tx.extend_from_slice(&value_sat.to_le_bytes());
        tx.push(spk.len() as u8);
        for i in 0..spk.len() {
            tx.push(spk.get(i).unwrap());
        }
    }
    tx.extend_from_slice(&0u32.to_le_bytes());
    Bytes::from_slice(env, &tx)
}

/// Deposits the output of `raw_tx` locked to `key` for `depositor`.
fn try_deposit_output(
    s: &Setup,
    depositor: &Address,
    key: &k256::ecdsa::SigningKey,
    raw_tx: &Bytes,
) -> Result<Outpoint, WritzLendError> {
    let pubkey = pubkey_of(&s.env, key);
    let spk = spv_types::script::p2wsh_script_pubkey(&s.env, &fake_protocol_pubkey(&s.env), &pubkey, TEST_TIMELOCK);
    let sig = sign_with(&s.env, key, &s.client.address, depositor, &mock_txid(&s.env));
    match s.client.try_deposit(
        depositor, &fake_block_hash(&s.env), &fake_proof(&s.env), &0u32, raw_tx, &spk,
        &TEST_TIMELOCK, &pubkey, &sig,
        &payout_spk(&s.env), &sign_ladder(s, key, &mock_txid(&s.env), raw_tx, &spk, TEST_TIMELOCK),
    ) {
        Ok(Ok(outpoint)) => Ok(outpoint),
        Err(Ok(e)) => Err(e),
        other => panic!("unexpected deposit result: {other:?}"),
    }
}

/// One transaction paying the deposit scripts of two depositors: 500,000 sats
/// to the setup's depositor at output 0 and 300,000 sats to a second one at
/// output 1. Returns the second depositor, the transaction and both outpoints.
fn two_positions_from_one_transaction(s: &Setup) -> (Address, Bytes, Outpoint, Outpoint) {
    let second = Address::generate(&s.env);
    let second_spk = spv_types::script::p2wsh_script_pubkey(
        &s.env,
        &fake_protocol_pubkey(&s.env),
        &pubkey_of(&s.env, &second_signing_key()),
        TEST_TIMELOCK,
    );
    let raw_tx = build_tx(&s.env, &[(500_000, &s.spk), (300_000, &second_spk)]);
    let first = try_deposit_output(s, &s.depositor, &user_signing_key(), &raw_tx).unwrap();
    let other = try_deposit_output(s, &second, &second_signing_key(), &raw_tx).unwrap();
    (second, raw_tx, first, other)
}

#[test]
fn deposit_returns_the_outpoint() {
    let s = setup();
    let other = fake_p2wsh_spk(0x11, &s.env);

    let at_zero = build_tx(&s.env, &[(500_000, &s.spk), (7_000, &other)]);
    assert_eq!(
        try_deposit_output(&s, &s.depositor, &user_signing_key(), &at_zero),
        Ok(Outpoint { txid: mock_txid(&s.env), vout: 0 }),
    );

    let s = setup();
    let at_one = build_tx(&s.env, &[(7_000, &other), (500_000, &s.spk)]);
    assert_eq!(
        try_deposit_output(&s, &s.depositor, &user_signing_key(), &at_one),
        Ok(Outpoint { txid: mock_txid(&s.env), vout: 1 }),
    );
}

#[test]
fn two_outputs_of_one_transaction_open_two_positions() {
    let s = setup();
    s.client.supply_usdc(&s.supplier, &10_000_000_000_i128);
    let (second, _, first, other) = two_positions_from_one_transaction(&s);
    assert_eq!(first, Outpoint { txid: mock_txid(&s.env), vout: 0 });
    assert_eq!(other, Outpoint { txid: mock_txid(&s.env), vout: 1 });

    let first_pos = s.client.get_position(&first).unwrap();
    assert_eq!(first_pos.depositor, s.depositor);
    assert_eq!(first_pos.btc_satoshis, 500_000);
    assert_eq!(first_pos.collateral_vout, 0);
    let other_pos = s.client.get_position(&other).unwrap();
    assert_eq!(other_pos.depositor, second);
    assert_eq!(other_pos.btc_satoshis, 300_000);
    assert_eq!(other_pos.collateral_vout, 1);
    assert_eq!(other_pos.btc_txid, first_pos.btc_txid);

    s.client.borrow(&s.depositor, &first, &1_000_000_000_i128);
    assert_eq!(s.client.get_position(&first).unwrap().usdc_debt, 1_000_000_000);
    let other_after = s.client.get_position(&other).unwrap();
    assert_eq!(other_after.usdc_debt, 0);
    assert_eq!(other_after.status, PositionStatus::Active);
    assert_eq!(other_after.depositor, second);
    assert_eq!(other_after.btc_satoshis, 300_000);
}

#[test]
fn the_same_outpoint_twice_is_refused() {
    let s = setup();
    let (second, raw_tx, _, _) = two_positions_from_one_transaction(&s);
    assert_eq!(
        try_deposit_output(&s, &s.depositor, &user_signing_key(), &raw_tx),
        Err(WritzLendError::PositionAlreadyExists),
    );
    assert_eq!(
        try_deposit_output(&s, &second, &second_signing_key(), &raw_tx),
        Err(WritzLendError::PositionAlreadyExists),
    );
}

#[test]
fn an_unknown_vout_of_a_known_txid_is_not_found() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    let unknown = Outpoint { txid: outpoint.txid.clone(), vout: outpoint.vout + 1 };
    assert!(s.client.get_position(&unknown).is_none());
    assert_eq!(
        s.client.try_borrow(&s.depositor, &unknown, &1_000_000_000_i128),
        Err(Ok(WritzLendError::PositionNotFound)),
    );
}

/// The topics of an event and the `vout` in its data map.
fn topics_and_vout(s: &Setup, event: &soroban_sdk::xdr::ContractEvent) -> (Vec<soroban_sdk::Val>, u32) {
    use soroban_sdk::xdr::{ContractEventBody, ScVal};
    use soroban_sdk::TryFromVal;
    let ContractEventBody::V0(body) = &event.body;
    let mut topics = Vec::new(&s.env);
    for topic in body.topics.iter() {
        topics.push_back(soroban_sdk::Val::try_from_val(&s.env, topic).unwrap());
    }
    let ScVal::Map(Some(map)) = &body.data else { panic!("event data is not a map") };
    let vout = map
        .iter()
        .find_map(|e| match (&e.key, &e.val) {
            (ScVal::Symbol(sym), ScVal::U32(v)) if sym.to_utf8_string_lossy() == "vout" => Some(*v),
            _ => None,
        })
        .expect("event has no u32 vout");
    (topics, vout)
}

#[test]
fn position_events_carry_the_vout() {
    use soroban_sdk::{IntoVal, Symbol};
    let s = setup();
    s.client.supply_usdc(&s.supplier, &2_654_000_000_i128);
    let raw_tx = build_tx(&s.env, &[(7_000, &fake_p2wsh_spk(0x11, &s.env)), (500_000, &s.spk)]);
    let spv = MockSpvClient::new(&s.env, &s.spv);
    let deposit = |byte: u8| {
        let txid = BytesN::from_array(&s.env, &[byte; 32]);
        spv.set_txid(&txid);
        let sig = sign_with(&s.env, &user_signing_key(), &s.client.address, &s.depositor, &txid);
        s.client.deposit(
            &s.depositor, &fake_block_hash(&s.env), &fake_proof(&s.env), &0u32, &raw_tx, &s.spk,
            &TEST_TIMELOCK, &fake_user_pubkey(&s.env), &sig,
            &payout_spk(&s.env), &sign_ladder(&s, &user_signing_key(), &txid, &raw_tx, &s.spk, TEST_TIMELOCK),
        )
    };
    let expect = |name: &str, outpoint: &Outpoint| {
        let topics: Vec<soroban_sdk::Val> = (Symbol::new(&s.env, name), outpoint.txid.clone()).into_val(&s.env);
        assert_eq!(topics_and_vout(&s, &last_pool_event(&s)), (topics, 1), "{name}");
    };

    let repaid = deposit(0xa1);
    assert_eq!(repaid.vout, 1);
    let topics: Vec<soroban_sdk::Val> = (Symbol::new(&s.env, "deposit"), repaid.txid.clone()).into_val(&s.env);
    assert_eq!(topics_and_vout(&s, &pool_events(&s)[0]), (topics, 1));
    expect("ladder_stored", &repaid);
    s.client.borrow(&s.depositor, &repaid, &1_000_000_000_i128);
    expect("borrow", &repaid);
    s.client.repay(&s.depositor, &repaid, &400_000_000_i128);
    expect("repay", &repaid);
    let debt = s.client.get_position(&repaid).unwrap().usdc_debt;
    s.client.repay(&s.depositor, &repaid, &debt);
    expect("repay_full", &repaid);

    let liquidated = deposit(0xa2);
    s.client.borrow(&s.depositor, &liquidated, &1_990_000_000_i128);
    s.env.ledger().set_sequence_number(1_000 + 25_000_000);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.keeper, &10_000_000_000_i128);
    s.client.liquidate(&s.keeper, &liquidated, &MAX_USDC_IN);
    let topics: Vec<soroban_sdk::Val> =
        (Symbol::new(&s.env, "liquidation_opened"), liquidated.txid.clone(), s.keeper.clone()).into_val(&s.env);
    assert_eq!(topics_and_vout(&s, &last_pool_event(&s)), (topics, 1));
    assert_eq!(try_settle(&s, &liquidated), Ok(()));
    expect("liquidation_settled", &liquidated);

    let refunded = deposit(0xa4);
    s.client.borrow(&s.depositor, &refunded, &100_000_000_i128);
    spv.set_tip(&TEST_MATURITY);
    s.client.liquidate(&s.keeper, &refunded, &MAX_USDC_IN);
    spv.set_tip(&(TEST_MATURITY + 144));
    s.client.refund_liquidation(&refunded);
    let topics: Vec<soroban_sdk::Val> =
        (Symbol::new(&s.env, "liquidation_refunded"), refunded.txid.clone(), s.keeper.clone()).into_val(&s.env);
    assert_eq!(topics_and_vout(&s, &last_pool_event(&s)), (topics, 1));
    spv.set_tip(&MOCK_TIP_HEIGHT);

    let written_off = deposit(0xa3);
    s.client.borrow(&s.depositor, &written_off, &100_000_000_i128);
    spv.set_tip(&(TEST_TIMELOCK - 287));
    s.client.write_off(&written_off);
    expect("written_off", &written_off);
}

#[test]
fn release_is_stored_per_outpoint() {
    let s = setup();
    let (second, _, first, other) = two_positions_from_one_transaction(&s);
    s.client.repay(&s.depositor, &first, &0_i128);
    s.client.repay(&second, &other, &0_i128);

    let psbt = Bytes::from_slice(&s.env, &[0xaa, 0xbb]);
    s.client.publish_release_psbt(&s.relayer, &first, &psbt);
    assert_eq!(s.client.get_release_psbt(&first), Some(psbt));
    assert_eq!(s.client.get_release_psbt(&other), None);
    assert!(s.client.refresh_release_psbt_ttl(&first));
    assert!(!s.client.refresh_release_psbt_ttl(&other));
}

/// Deposits an output with `spk` for `timelock` and returns the result.
fn try_deposit_with(
    s: &Setup,
    spk: &Bytes,
    timelock: u32,
    user_pubkey: &BytesN<33>,
) -> Result<Outpoint, WritzLendError> {
    let raw_tx = Bytes::from_slice(&s.env, &build_deposit_tx(500_000, spk));
    match s.client.try_deposit(
        &s.depositor,
        &fake_block_hash(&s.env),
        &fake_proof(&s.env),
        &0u32,
        &raw_tx,
        spk,
        &timelock,
        user_pubkey,
        &sign_deposit(s),
        &payout_spk(&s.env),
        &sign_ladder(s, &user_signing_key(), &mock_txid(&s.env), &raw_tx, spk, timelock),
    ) {
        Ok(Ok(outpoint)) => Ok(outpoint),
        Err(Ok(err)) => Err(err),
        other => panic!("unexpected deposit result: {:?}", other),
    }
}

/// The advisories' PoC: pledging BTC the depositor can spend alone. A P2WSH
/// over `OP_TRUE` carries no protocol key, so it must be refused.
#[test]
fn deposit_rejects_output_the_depositor_can_spend_alone() {
    let s = setup();
    let op_true_hash: BytesN<32> = s.env.crypto().sha256(&Bytes::from_slice(&s.env, &[0x51u8])).into();
    let mut spk = Bytes::from_slice(&s.env, &[0x00, 0x20]);
    spk.append(&op_true_hash.into());

    assert_eq!(
        try_deposit_with(&s, &spk, TEST_TIMELOCK, &fake_user_pubkey(&s.env)),
        Err(WritzLendError::ScriptPubKeyMismatch),
    );
}

/// A well-formed P2WSH that simply is not the Writz script for these
/// arguments (e.g. someone else's UTXO) is refused.
#[test]
fn deposit_rejects_script_pubkey_not_derived_from_the_arguments() {
    let s = setup();
    let other = fake_p2wsh_spk(0xffu8, &s.env);

    assert_eq!(
        try_deposit_with(&s, &other, TEST_TIMELOCK, &fake_user_pubkey(&s.env)),
        Err(WritzLendError::ScriptPubKeyMismatch),
    );
}

/// The script commits to the timelock: the same output cannot be registered
/// under a different timelock than the one it was funded with.
#[test]
fn deposit_rejects_timelock_that_differs_from_the_funded_script() {
    let s = setup();
    let funded_for_other_timelock = writz_spk(&s.env, TEST_TIMELOCK + 1);

    assert_eq!(
        try_deposit_with(&s, &funded_for_other_timelock, TEST_TIMELOCK, &fake_user_pubkey(&s.env)),
        Err(WritzLendError::ScriptPubKeyMismatch),
    );
}

/// A 34-byte Taproot-style scriptPubKey (`OP_1 0x20 <32>`) is not P2WSH.
#[test]
fn deposit_rejects_non_p2wsh_script_pubkey() {
    let s = setup();
    let mut buf = std::vec![0x51u8, 0x20];
    buf.extend_from_slice(&[0xabu8; 32]);
    let taproot = Bytes::from_slice(&s.env, &buf);

    assert_eq!(
        try_deposit_with(&s, &taproot, TEST_TIMELOCK, &fake_user_pubkey(&s.env)),
        Err(WritzLendError::InvalidScriptPubKey),
    );
}

#[test]
fn deposit_rejects_user_pubkey_that_is_not_compressed() {
    let s = setup();
    let mut buf = [0x22u8; 33];
    buf[0] = 0x04;
    let uncompressed_prefix = BytesN::<33>::from_array(&s.env, &buf);

    assert_eq!(
        try_deposit_with(&s, &s.spk, TEST_TIMELOCK, &uncompressed_prefix),
        Err(WritzLendError::InvalidUserPubkey),
    );
}

/// The escape hatch may not be an instant exit: it must unlock at least
/// 1,008 blocks after the deposit block, and at most 105,000.
#[test]
fn deposit_enforces_timelock_window() {
    for (offset, ok) in [
        (0u32, false),
        (1_007, false),
        (1_008, true),
        (105_000, true),
        (105_001, false),
    ] {
        let s = setup();
        let user = fake_user_pubkey(&s.env);
        let timelock = MOCK_BLOCK_HEIGHT + offset;
        let spk = writz_spk(&s.env, timelock);
        let result = try_deposit_with(&s, &spk, timelock, &user);
        if ok {
            assert!(result.is_ok(), "offset {} must be accepted: {:?}", offset, result);
        } else {
            assert_eq!(result, Err(WritzLendError::InvalidTimelock), "offset {}", offset);
        }
    }
}

#[test]
#[should_panic(expected = "InvalidAction")]
fn constructor_rejects_protocol_pubkey_that_is_not_compressed() {
    let env = Env::default();
    let a = Address::generate(&env);
    let mut buf = [0x11u8; 33];
    buf[0] = 0x05;
    env.register(
        WritzLendContract,
        (a.clone(), a.clone(), a.clone(), a.clone(), a.clone(), fake_keeper_script(&env), a.clone(), BytesN::<33>::from_array(&env, &buf), 6u32, 100_000u64, MAINNET_ENTRY_TTL),
    );
}

fn register_with_deposit_params(min_confirmations: u32, min_deposit_satoshis: u64) {
    register_with_params(min_confirmations, min_deposit_satoshis, MAINNET_ENTRY_TTL);
}

fn register_with_params(min_confirmations: u32, min_deposit_satoshis: u64, entry_ttl_ledgers: u32) {
    let env = Env::default();
    let a = Address::generate(&env);
    env.register(
        WritzLendContract,
        (a.clone(), a.clone(), a.clone(), a.clone(), a.clone(), fake_keeper_script(&env), a.clone(), fake_protocol_pubkey(&env), min_confirmations, min_deposit_satoshis, entry_ttl_ledgers),
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #27)")]
fn constructor_rejects_zero_confirmations() {
    register_with_deposit_params(0, 100_000);
}

#[test]
#[should_panic(expected = "Error(Contract, #27)")]
fn constructor_rejects_confirmations_above_the_maximum() {
    register_with_deposit_params(crate::MAX_MIN_CONFIRMATIONS + 1, 100_000);
}

#[test]
#[should_panic(expected = "Error(Contract, #27)")]
fn constructor_rejects_a_minimum_deposit_below_the_floor() {
    register_with_deposit_params(6, crate::MIN_DEPOSIT_FLOOR_SATS - 1);
}

#[test]
fn constructor_accepts_the_bounds() {
    register_with_deposit_params(1, crate::MIN_DEPOSIT_FLOOR_SATS);
    register_with_deposit_params(crate::MAX_MIN_CONFIRMATIONS, 100_000);
}

fn register_with_keeper(env: &Env, keeper: &Address, script: &Bytes) -> WritzLendContractClient<'static> {
    let a = Address::generate(env);
    let id = env.register(
        WritzLendContract,
        (a.clone(), a.clone(), a.clone(), a.clone(), keeper.clone(), script.clone(), a.clone(), fake_protocol_pubkey(env), 6u32, 100_000u64, MAINNET_ENTRY_TTL),
    );
    WritzLendContractClient::new(env, &id)
}

#[test]
fn constructor_stores_the_keeper_script() {
    let env = Env::default();
    let keeper = Address::generate(&env);
    let script = fake_keeper_script(&env);
    let client = register_with_keeper(&env, &keeper, &script);
    assert_eq!(client.get_keeper(), KeeperInfo { address: keeper, script_pubkey: script });
}

#[test]
fn constructor_accepts_p2wpkh_p2wsh_and_p2tr_keeper_scripts() {
    let env = Env::default();
    let keeper = Address::generate(&env);
    for (prefix, len) in [([0x00, 0x14], 20), ([0x00, 0x20], 32), ([0x51, 0x20], 32)] {
        let script = keeper_script(&env, &prefix, len);
        assert_eq!(register_with_keeper(&env, &keeper, &script).get_keeper().script_pubkey, script);
    }
}

#[test]
fn constructor_rejects_a_keeper_script_that_is_not_a_witness_program() {
    let p2pkh = [&[0x76, 0xa9, 0x14][..], &[0x22; 20], &[0x88, 0xac]].concat();
    let p2sh = [&[0xa9, 0x14][..], &[0x22; 20], &[0x87]].concat();
    let short_p2wpkh = [&[0x00, 0x14][..], &[0x22; 19]].concat();
    let short_p2tr = [&[0x51, 0x20][..], &[0x22; 31]].concat();
    for (name, script) in [
        ("P2PKH", p2pkh),
        ("P2SH", p2sh),
        ("empty", std::vec![]),
        ("21-byte P2WPKH", short_p2wpkh),
        ("P2TR with a 31-byte program", short_p2tr),
    ] {
        let env = Env::default();
        let keeper = Address::generate(&env);
        let script = Bytes::from_slice(&env, &script);
        let panic = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            register_with_keeper(&env, &keeper, &script);
        }))
        .expect_err(name);
        let message = panic.downcast_ref::<std::string::String>().expect(name);
        assert!(message.contains("Error(Contract, #45)"), "{name}: {message}");
    }
}

fn hex(env: &Env, s: &str) -> Bytes {
    let raw: std::vec::Vec<u8> = (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect();
    Bytes::from_slice(env, &raw)
}

/// Reference vectors generated by `buildRedeemScript` in
/// `bitcoin-script/src/script.ts` (bitcoinjs-lib) with the secp256k1
/// generator `G` as the protocol key and `2G` as the user key. The on-chain
/// derivation must match it byte for byte, including the zero-pad byte a
/// timelock with its top bit set needs (8,388,608 = 0x800000).
#[test]
fn script_derivation_matches_the_typescript_builder() {
    let env = Env::default();
    let mut protocol = [0u8; 33];
    hex(&env, "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798").copy_into_slice(&mut protocol);
    let mut user = [0u8; 33];
    hex(&env, "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5").copy_into_slice(&mut user);
    let protocol = BytesN::<33>::from_array(&env, &protocol);
    let user = BytesN::<33>::from_array(&env, &user);

    let vectors = [
        (
            900_000u32,
            "63210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798ad2102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac6703a0bb0db1752102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac68",
            "00205c98f3165dbd13c2cdbba2e08e7f0248ec137889b58979b2fb7ac58705fe37ba",
        ),
        (
            8_388_608,
            "63210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798ad2102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac670400008000b1752102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac68",
            "00209203bc0b2a102072fb51a5c655b32fc3f6e8a303b7fbf86c4d31f57691f2397d",
        ),
        (
            100_000,
            "63210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798ad2102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac6703a08601b1752102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac68",
            "00202f0918371e3189114a80a20b3e13694cd4610520ea13dcc344b6898d11013557",
        ),
    ];

    for (timelock, script_hex, spk_hex) in vectors {
        assert_eq!(
            spv_types::script::redeem_script(&env, &protocol, &user, timelock),
            hex(&env, script_hex),
            "redeem script for timelock {}",
            timelock
        );
        assert_eq!(
            spv_types::script::p2wsh_script_pubkey(&env, &protocol, &user, timelock),
            hex(&env, spk_hex),
            "scriptPubKey for timelock {}",
            timelock
        );
    }
}

#[test]
#[should_panic]
fn deposit_too_small_panics() {
    let s = setup();
    // Build a tx with only 1_000 satoshis (below 100_000 minimum).
    let raw_bytes = build_deposit_tx(1_000, &s.spk);
    let raw_tx = Bytes::from_slice(&s.env, &raw_bytes);
    s.client.deposit(
        &s.depositor,
        &fake_block_hash(&s.env),
        &fake_proof(&s.env),
        &0u32,
        &raw_tx,
        &s.spk,
        &TEST_TIMELOCK,
        &fake_user_pubkey(&s.env),
        &sign_deposit(&s),
        &payout_spk(&s.env),
        &deposit_ladder(&s, &raw_tx),
    );
}

/// Deposits `sats` into a fresh setup with the given parameters.
fn deposit_sats(s: &Setup, sats: u64) -> Result<Outpoint, Result<WritzLendError, soroban_sdk::InvokeError>> {
    let raw_tx = Bytes::from_slice(&s.env, &build_deposit_tx(sats, &s.spk));
    s.client
        .try_deposit(
            &s.depositor,
            &fake_block_hash(&s.env),
            &fake_proof(&s.env),
            &0u32,
            &raw_tx,
            &s.spk,
            &TEST_TIMELOCK,
            &fake_user_pubkey(&s.env),
            &sign_deposit(s),
            &payout_spk(&s.env),
            &deposit_ladder(s, &raw_tx),
        )
        .map(|r| r.unwrap())
}

#[test]
fn deposit_minimum_comes_from_the_constructor() {
    let s = setup_with(1, 10_000);
    assert_eq!(deposit_sats(&s, 9_999), Err(Ok(WritzLendError::DepositTooSmall)));
    let s = setup_with(1, 10_000);
    let outpoint = deposit_sats(&s, 10_000).unwrap();
    assert_eq!(s.client.get_position(&outpoint).unwrap().btc_satoshis, 10_000);
}

#[test]
fn deposit_rejects_below_the_mainnet_minimum() {
    let s = setup();
    assert_eq!(deposit_sats(&s, 99_999), Err(Ok(WritzLendError::DepositTooSmall)));
}

#[test]
fn deposit_asks_spv_for_the_configured_confirmations() {
    for confirmations in [1u32, 6] {
        let s = setup_with(confirmations, MAINNET_MIN_DEPOSIT_SATS);
        do_deposit(&s);
        assert_eq!(MockSpvClient::new(&s.env, &s.spv).last_min_confirmations(), confirmations);
    }
}

#[test]
fn deposit_stores_user_pubkey() {
    let s = setup();
    let expected = fake_user_pubkey(&s.env);
    let outpoint = do_deposit(&s);
    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.user_pubkey, expected);
}

// ── release PSBT / relayer ──────────────────────────────────────────────────────

#[test]
fn get_release_psbt_returns_none_before_publish() {
    let s = setup();
    let outpoint = do_deposit(&s);
    assert_eq!(s.client.get_release_psbt(&outpoint), None);
}

/// Deposits and closes the position through the zero-debt close, so it can
/// take a release.
fn closed_position(s: &Setup) -> Outpoint {
    let outpoint = do_deposit(s);
    s.client.repay(&s.depositor, &outpoint, &0_i128);
    outpoint
}

#[test]
fn publish_release_psbt_by_relayer_succeeds() {
    let s = setup();
    let outpoint = closed_position(&s);
    let psbt = Bytes::from_slice(&s.env, &[0xaa, 0xbb, 0xcc]);
    s.client.publish_release_psbt(&s.relayer, &outpoint, &psbt);
    assert_eq!(s.client.get_release_psbt(&outpoint), Some(psbt));
}

#[test]
#[should_panic]
fn publish_release_psbt_by_non_relayer_panics() {
    let s = setup();
    let outpoint = do_deposit(&s);
    let rando = Address::generate(&s.env);
    let psbt = Bytes::from_slice(&s.env, &[0xaa]);
    s.client.publish_release_psbt(&rando, &outpoint, &psbt);
}

#[test]
#[should_panic]
fn publish_release_psbt_for_unknown_txid_panics() {
    let s = setup();
    let unknown = Outpoint { txid: BytesN::from_array(&s.env, &[0x99u8; 32]), vout: 0 };
    let psbt = Bytes::from_slice(&s.env, &[0xaa]);
    s.client.publish_release_psbt(&s.relayer, &unknown, &psbt);
}

#[test]
fn publish_release_psbt_refused_for_an_active_position_with_debt() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_000_000_000_i128);
    let psbt = Bytes::from_slice(&s.env, &[0x01, 0x02]);
    assert_eq!(
        s.client.try_publish_release_psbt(&s.relayer, &outpoint, &psbt),
        Err(Ok(WritzLendError::PositionNotClosed))
    );
    assert_eq!(s.client.get_release_psbt(&outpoint), None);
    assert_eq!(s.client.get_position(&outpoint).unwrap().status, PositionStatus::Active);
}

#[test]
fn publish_release_psbt_refused_for_an_active_position_without_debt() {
    let s = setup();
    let outpoint = do_deposit(&s);
    let psbt = Bytes::from_slice(&s.env, &[0x01]);
    assert_eq!(
        s.client.try_publish_release_psbt(&s.relayer, &outpoint, &psbt),
        Err(Ok(WritzLendError::PositionNotClosed))
    );
    assert_eq!(s.client.get_release_psbt(&outpoint), None);
}

#[test]
fn publish_release_psbt_refused_for_a_liquidated_position() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 2_654_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_990_000_000_i128);
    s.env.ledger().set_sequence_number(1_000 + 25_000_000);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.keeper, &10_000_000_000_i128);
    s.client.liquidate(&s.keeper, &outpoint, &MAX_USDC_IN);
    assert_eq!(try_settle(&s, &outpoint), Ok(()));
    assert_eq!(s.client.get_position(&outpoint).unwrap().status, PositionStatus::Liquidated);

    let psbt = Bytes::from_slice(&s.env, &[0x01]);
    assert_eq!(
        s.client.try_publish_release_psbt(&s.relayer, &outpoint, &psbt),
        Err(Ok(WritzLendError::PositionNotClosed))
    );
    assert_eq!(s.client.get_release_psbt(&outpoint), None);
}

#[test]
fn publish_release_psbt_accepted_after_a_full_repay() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_000_000_000_i128);
    let debt = s.client.get_position(&outpoint).unwrap().usdc_debt;
    s.client.repay(&s.depositor, &outpoint, &debt);
    assert_eq!(s.client.get_position(&outpoint).unwrap().status, PositionStatus::Closed);

    let psbt = Bytes::from_slice(&s.env, &[0xaa, 0xbb]);
    s.client.publish_release_psbt(&s.relayer, &outpoint, &psbt);
    assert_eq!(s.client.get_release_psbt(&outpoint), Some(psbt));
}

#[test]
fn publish_release_psbt_again_with_the_same_bytes_succeeds() {
    let s = setup();
    let outpoint = closed_position(&s);
    let psbt = Bytes::from_slice(&s.env, &[0xaa, 0xbb, 0xcc]);
    s.client.publish_release_psbt(&s.relayer, &outpoint, &psbt);
    s.client.publish_release_psbt(&s.relayer, &outpoint, &psbt);
    assert_eq!(s.client.get_release_psbt(&outpoint), Some(psbt));
}

#[test]
fn publish_release_psbt_never_replaces_a_stored_release() {
    let s = setup();
    let outpoint = closed_position(&s);
    let first = Bytes::from_slice(&s.env, &[0x01, 0x02]);
    s.client.publish_release_psbt(&s.relayer, &outpoint, &first);
    let second = Bytes::from_slice(&s.env, &[0xff, 0xee, 0xdd]);
    assert_eq!(
        s.client.try_publish_release_psbt(&s.relayer, &outpoint, &second),
        Err(Ok(WritzLendError::ReleaseAlreadyPublished))
    );
    assert_eq!(s.client.get_release_psbt(&outpoint), Some(first));
}

#[test]
fn publish_release_psbt_by_the_admin_is_unauthorized() {
    let s = setup();
    let outpoint = closed_position(&s);
    let psbt = Bytes::from_slice(&s.env, &[0xaa]);
    assert_eq!(
        s.client.try_publish_release_psbt(&s.admin, &outpoint, &psbt),
        Err(Ok(WritzLendError::Unauthorized))
    );
}

#[test]
fn refresh_release_psbt_ttl_returns_true_after_publish() {
    let s = setup();
    let outpoint = closed_position(&s);
    let psbt = Bytes::from_slice(&s.env, &[0xaa, 0xbb, 0xcc]);
    s.client.publish_release_psbt(&s.relayer, &outpoint, &psbt);
    assert!(s.client.refresh_release_psbt_ttl(&outpoint));
}

#[test]
fn refresh_release_psbt_ttl_returns_false_before_publish() {
    let s = setup();
    let outpoint = do_deposit(&s);
    // No release PSBT has been published for this outpoint yet.
    assert!(!s.client.refresh_release_psbt_ttl(&outpoint));
}

// ── TTL refresh (permissionless) ────────────────────────────────────────────

#[test]
fn refresh_position_ttl_returns_true_for_existing_position() {
    let s = setup();
    let outpoint = do_deposit(&s);
    assert!(s.client.refresh_position_ttl(&outpoint));
}

#[test]
fn refresh_position_ttl_returns_false_for_unknown_txid() {
    let s = setup();
    let unknown = Outpoint { txid: BytesN::from_array(&s.env, &[0x77u8; 32]), vout: 0 };
    assert!(!s.client.refresh_position_ttl(&unknown));
}

#[test]
fn refresh_supply_balance_ttl_returns_true_after_supply() {
    let s = setup();
    s.client.supply_usdc(&s.supplier, &1_000_i128);
    assert!(s.client.refresh_supply_balance_ttl(&s.supplier));
}

#[test]
fn refresh_supply_balance_ttl_returns_false_for_lender_with_no_balance() {
    let s = setup();
    let rando = Address::generate(&s.env);
    assert!(!s.client.refresh_supply_balance_ttl(&rando));
}

#[test]
fn refresh_protocol_ttl_does_not_panic() {
    let s = setup();
    // Permissionless and unconditional after initialization - asserting it
    // simply doesn't panic is the whole contract here (storage.rs's own
    // `.has()` guards are exercised, but there's no caller-visible signal
    // beyond "the call completed").
    s.client.refresh_protocol_ttl();
}

#[test]
fn set_relayer_by_admin_succeeds() {
    let s = setup();
    let outpoint = closed_position(&s);
    let new_relayer = Address::generate(&s.env);
    s.client.set_relayer(&s.admin, &new_relayer);

    let psbt = Bytes::from_slice(&s.env, &[0xaa]);
    // Old relayer is no longer authorized.
    let old_result = s.client.try_publish_release_psbt(&s.relayer, &outpoint, &psbt);
    assert!(old_result.is_err());

    s.client.publish_release_psbt(&new_relayer, &outpoint, &psbt);
}

#[test]
#[should_panic]
fn set_relayer_by_non_admin_panics() {
    let s = setup();
    let rando = Address::generate(&s.env);
    s.client.set_relayer(&rando, &rando);
}

#[test]
fn set_oracle_by_admin_succeeds() {
    let s = setup();
    let new_oracle = Address::generate(&s.env);
    s.client.set_oracle(&s.admin, &new_oracle);
    // No panic = success. (No public config getter exists to assert the
    // stored value directly - see set_relayer_by_admin_succeeds for the
    // pattern used when behavioral verification is worth the setup cost.)
}

#[test]
#[should_panic]
fn set_oracle_by_non_admin_panics() {
    let s = setup();
    let rando = Address::generate(&s.env);
    s.client.set_oracle(&rando, &rando);
}

#[test]
fn set_spv_contract_by_admin_succeeds() {
    let s = setup();
    let new_spv = Address::generate(&s.env);
    s.client.set_spv_contract(&s.admin, &new_spv);
}

#[test]
#[should_panic]
fn set_spv_contract_by_non_admin_panics() {
    let s = setup();
    let rando = Address::generate(&s.env);
    s.client.set_spv_contract(&rando, &rando);
}

// ── paused ───────────────────────────────────────────────────────────────────

#[test]
fn set_paused_by_admin_succeeds() {
    let s = setup();
    s.client.set_paused(&s.admin, &true);
    s.client.set_paused(&s.admin, &false);
}

#[test]
#[should_panic]
fn set_paused_by_non_admin_panics() {
    let s = setup();
    let rando = Address::generate(&s.env);
    s.client.set_paused(&rando, &true);
}

#[test]
#[should_panic]
fn deposit_while_paused_panics() {
    let s = setup();
    s.client.set_paused(&s.admin, &true);
    do_deposit(&s);
}

#[test]
#[should_panic]
fn borrow_while_paused_panics() {
    let s = setup();
    let supply = 10_000_000_000_i128;
    let outpoint = setup_with_supply_and_deposit(&s, supply);
    s.client.set_paused(&s.admin, &true);
    s.client.borrow(&s.depositor, &outpoint, &1_000_000_000_i128);
}

#[test]
#[should_panic]
fn supply_usdc_while_paused_panics() {
    let s = setup();
    s.client.set_paused(&s.admin, &true);
    s.client.supply_usdc(&s.supplier, &1_000_000_000_i128);
}

#[test]
fn withdraw_supply_works_while_paused() {
    let s = setup();
    let amount = 1_000_000_000_i128;
    s.client.supply_usdc(&s.supplier, &amount);
    s.client.set_paused(&s.admin, &true);
    // Exiting is never blocked by a pause - only new deposits/borrows/supply are.
    s.client.withdraw_supply(&s.supplier, &amount);
}

#[test]
fn repay_works_while_paused() {
    let s = setup();
    let supply = 10_000_000_000_i128;
    let outpoint = setup_with_supply_and_deposit(&s, supply);
    let debt = 1_000_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &debt);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &debt);
    s.client.set_paused(&s.admin, &true);
    s.client.repay(&s.depositor, &outpoint, &debt);
}

// ── guardian ─────────────────────────────────────────────────────────────────

/// A pool with a guardian set by the admin.
fn setup_with_guardian() -> (Setup, Address) {
    let s = setup();
    let guardian = Address::generate(&s.env);
    s.client.set_guardian(&s.admin, &Some(guardian.clone()));
    (s, guardian)
}

/// Whether the pool is paused, read from storage: there is no view of it.
fn is_paused(s: &Setup) -> bool {
    s.env.as_contract(&s.client.address, || crate::storage::get_config(&s.env).unwrap().paused)
}

#[test]
fn there_is_no_guardian_until_the_admin_sets_one() {
    let s = setup();
    assert_eq!(s.client.get_guardian(), None);
    let guardian = Address::generate(&s.env);
    assert_eq!(s.client.try_guardian_pause(&guardian), Err(Ok(WritzLendError::Unauthorized)));
    assert!(!is_paused(&s));
}

#[test]
fn set_guardian_stores_the_guardian_and_emits_guardian_set() {
    use crate::events::GuardianSetEvent;
    use soroban_sdk::Event as _;

    let s = setup();
    let guardian = Address::generate(&s.env);
    s.client.set_guardian(&s.admin, &Some(guardian.clone()));
    let expected = GuardianSetEvent { admin: s.admin.clone(), guardian: Some(guardian.clone()) };
    assert_eq!(last_pool_event(&s), expected.to_xdr(&s.env, &s.client.address));
    assert_eq!(s.client.get_guardian(), Some(guardian));
}

#[test]
fn set_guardian_by_non_admin_is_unauthorized() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    assert_eq!(
        s.client.try_set_guardian(&stranger, &Some(stranger.clone())),
        Err(Ok(WritzLendError::Unauthorized))
    );
    assert_eq!(s.client.get_guardian(), None);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn set_guardian_requires_the_admins_signature() {
    let s = setup();
    let guardian = Address::generate(&s.env);
    s.env.set_auths(&[]);
    s.client.set_guardian(&s.admin, &Some(guardian));
}

#[test]
fn the_guardian_pauses_and_emits_guardian_paused() {
    use crate::events::GuardianPausedEvent;
    use soroban_sdk::Event as _;

    let (s, guardian) = setup_with_guardian();
    s.client.guardian_pause(&guardian);
    let expected = GuardianPausedEvent { guardian: guardian.clone() };
    assert_eq!(last_pool_event(&s), expected.to_xdr(&s.env, &s.client.address));
    assert!(is_paused(&s));
}

#[test]
fn a_guardian_pause_of_a_paused_pool_succeeds_without_an_event() {
    use soroban_sdk::testutils::Events as _;

    let (s, guardian) = setup_with_guardian();
    s.client.set_paused(&s.admin, &true);
    s.client.guardian_pause(&guardian);
    assert!(s.env.events().all().filter_by_contract(&s.client.address).events().is_empty());
    assert!(is_paused(&s));
}

#[test]
fn guardian_pause_by_a_non_guardian_is_unauthorized() {
    let (s, _guardian) = setup_with_guardian();
    let stranger = Address::generate(&s.env);
    assert_eq!(s.client.try_guardian_pause(&stranger), Err(Ok(WritzLendError::Unauthorized)));
    assert_eq!(s.client.try_guardian_pause(&s.admin), Err(Ok(WritzLendError::Unauthorized)));
    assert!(!is_paused(&s));
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn guardian_pause_requires_the_guardians_signature() {
    let (s, guardian) = setup_with_guardian();
    s.env.set_auths(&[]);
    s.client.guardian_pause(&guardian);
}

#[test]
fn set_guardian_none_disables_the_role() {
    let (s, guardian) = setup_with_guardian();
    s.client.set_guardian(&s.admin, &None);
    assert_eq!(s.client.get_guardian(), None);
    assert_eq!(s.client.try_guardian_pause(&guardian), Err(Ok(WritzLendError::Unauthorized)));
    assert!(!is_paused(&s));
}

#[test]
fn a_replaced_guardian_can_no_longer_pause() {
    let (s, old) = setup_with_guardian();
    let new = Address::generate(&s.env);
    s.client.set_guardian(&s.admin, &Some(new.clone()));
    assert_eq!(s.client.try_guardian_pause(&old), Err(Ok(WritzLendError::Unauthorized)));
    s.client.guardian_pause(&new);
    assert!(is_paused(&s));
}

#[test]
fn the_admin_unpauses_after_a_guardian_pause() {
    let (s, guardian) = setup_with_guardian();
    s.client.guardian_pause(&guardian);
    s.client.set_paused(&s.admin, &false);
    assert!(!is_paused(&s));
}

#[test]
fn the_guardian_cannot_unpause() {
    let (s, guardian) = setup_with_guardian();
    s.client.guardian_pause(&guardian);
    assert_eq!(s.client.try_set_paused(&guardian, &false), Err(Ok(WritzLendError::Unauthorized)));
    assert!(is_paused(&s));
}

#[test]
fn the_guardian_cannot_set_the_guardian() {
    let (s, guardian) = setup_with_guardian();
    let other = Address::generate(&s.env);
    assert_eq!(s.client.try_set_guardian(&guardian, &Some(other)), Err(Ok(WritzLendError::Unauthorized)));
    assert_eq!(s.client.try_set_guardian(&guardian, &None), Err(Ok(WritzLendError::Unauthorized)));
    assert_eq!(s.client.get_guardian(), Some(guardian));
}

#[test]
fn the_guardian_cannot_set_max_total_borrowed() {
    let (s, guardian) = setup_with_guardian();
    assert_eq!(s.client.try_set_max_total_borrowed(&guardian, &0_i128), Err(Ok(WritzLendError::Unauthorized)));
}

#[test]
fn the_guardian_cannot_set_the_borrow_timelock_margin() {
    let (s, guardian) = setup_with_guardian();
    assert_eq!(
        s.client.try_set_borrow_timelock_margin(&guardian, &crate::DEFAULT_BORROW_TIMELOCK_MARGIN_BLOCKS),
        Err(Ok(WritzLendError::Unauthorized))
    );
}

#[test]
fn the_guardian_cannot_set_the_max_tip_age() {
    let (s, guardian) = setup_with_guardian();
    assert_eq!(s.client.try_set_max_tip_age(&guardian, &3_600_u64), Err(Ok(WritzLendError::Unauthorized)));
}

#[test]
fn the_guardian_cannot_set_the_relayer() {
    let (s, guardian) = setup_with_guardian();
    assert_eq!(s.client.try_set_relayer(&guardian, &guardian), Err(Ok(WritzLendError::Unauthorized)));
}

#[test]
fn the_guardian_cannot_set_the_oracle() {
    let (s, guardian) = setup_with_guardian();
    assert_eq!(s.client.try_set_oracle(&guardian, &guardian), Err(Ok(WritzLendError::Unauthorized)));
}

#[test]
fn the_guardian_cannot_set_the_entry_ttl() {
    let (s, guardian) = setup_with_guardian();
    assert_eq!(
        s.client.try_set_entry_ttl(&guardian, &crate::MIN_ENTRY_TTL_LEDGERS),
        Err(Ok(WritzLendError::Unauthorized))
    );
}

#[test]
fn the_guardian_cannot_set_the_spv_contract() {
    let (s, guardian) = setup_with_guardian();
    assert_eq!(s.client.try_set_spv_contract(&guardian, &guardian), Err(Ok(WritzLendError::Unauthorized)));
}

#[test]
fn new_exposure_is_refused_after_a_guardian_pause() {
    let (s, guardian) = setup_with_guardian();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.guardian_pause(&guardian);
    assert_eq!(
        try_deposit_with(&s, &s.spk, TEST_TIMELOCK, &fake_user_pubkey(&s.env)),
        Err(WritzLendError::Paused)
    );
    assert_eq!(
        s.client.try_borrow(&s.depositor, &outpoint, &1_000_000_000_i128),
        Err(Ok(WritzLendError::Paused))
    );
    assert_eq!(
        s.client.try_supply_usdc(&s.supplier, &1_000_000_000_i128),
        Err(Ok(WritzLendError::Paused))
    );
}

#[test]
fn repay_and_withdraw_work_after_a_guardian_pause() {
    let (s, guardian) = setup_with_guardian();
    let supply = 10_000_000_000_i128;
    let outpoint = setup_with_supply_and_deposit(&s, supply);
    let debt = 1_000_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &debt);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &debt);
    s.client.guardian_pause(&guardian);

    s.client.repay(&s.depositor, &outpoint, &debt);
    assert_eq!(s.client.get_position(&outpoint).unwrap().status, PositionStatus::Closed);
    s.client.withdraw_supply(&s.supplier, &1_000_000_000_i128);
}

#[test]
fn publish_release_psbt_works_after_a_guardian_pause() {
    let (s, guardian) = setup_with_guardian();
    let outpoint = closed_position(&s);
    s.client.guardian_pause(&guardian);
    let psbt = Bytes::from_slice(&s.env, &[0xaa, 0xbb, 0xcc]);
    s.client.publish_release_psbt(&s.relayer, &outpoint, &psbt);
    assert_eq!(s.client.get_release_psbt(&outpoint), Some(psbt));
}

#[test]
fn liquidate_works_after_a_guardian_pause() {
    let (s, guardian) = setup_with_guardian();
    // Same position as `liquidation_of_undercollateralized_position`.
    let outpoint = setup_with_supply_and_deposit(&s, 2_654_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_990_000_000_i128);
    s.env.ledger().set_sequence_number(1_000 + 25_000_000);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.keeper, &10_000_000_000_i128);
    s.client.guardian_pause(&guardian);

    s.client.liquidate(&s.keeper, &outpoint, &MAX_USDC_IN);
    assert_eq!(s.client.get_position(&outpoint).unwrap().status, PositionStatus::Liquidating);
}

// ── supply_usdc / withdraw_supply ─────────────────────────────────────────────

#[test]
fn supply_increases_pool_and_balance() {
    let s = setup();
    let amount = 1_000_000_000_i128; // 100 USDC
    s.client.supply_usdc(&s.supplier, &amount);
    let state = s.client.get_protocol_state();
    assert_eq!(state.total_scaled_supply, amount);
    assert_eq!(s.client.get_supply_balance(&s.supplier), amount);
}

#[test]
fn withdraw_supply_decreases_pool_and_balance() {
    let s = setup();
    let amount = 2_000_000_000_i128;
    s.client.supply_usdc(&s.supplier, &amount);
    s.client.withdraw_supply(&s.supplier, &1_000_000_000);
    assert_eq!(s.client.get_supply_balance(&s.supplier), 1_000_000_000);
    assert_eq!(s.client.get_protocol_state().total_scaled_supply, 1_000_000_000);
}

#[test]
#[should_panic]
fn withdraw_more_than_balance_panics() {
    let s = setup();
    s.client.supply_usdc(&s.supplier, &500_000_000_i128);
    s.client.withdraw_supply(&s.supplier, &600_000_000_i128);
}

// ── borrow ────────────────────────────────────────────────────────────────────

/// Deposits and supplies, then returns the outpoint.
fn setup_with_supply_and_deposit(s: &Setup, supply_usdc: i128) -> Outpoint {
    s.client.supply_usdc(&s.supplier, &supply_usdc);
    do_deposit(s)
}

#[test]
fn borrow_within_ratio_succeeds() {
    let s = setup();
    // BTC = 500_000 sats, price = $60_000 → collateral = $300 = 3_000_000_000 stroops
    // Max borrow at 150%: 3_000_000_000 * 10_000 / 15_000 = 2_000_000_000 stroops ($200)
    let supply = 10_000_000_000_i128;
    let outpoint = setup_with_supply_and_deposit(&s, supply);

    let borrow_amount = 1_000_000_000_i128; // $100 USDC (well under $200 max)
    s.client.borrow(&s.depositor, &outpoint, &borrow_amount);

    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.usdc_debt, borrow_amount);
    assert_eq!(s.client.get_protocol_state().total_borrowed, borrow_amount);
}

#[test]
fn zero_or_negative_borrow_is_rejected() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    let token = TokenClient::new(&s.env, &s.usdc);
    let balance = token.balance(&s.depositor);
    for amount in [0_i128, -1_i128, -1_000_000_i128, i128::MIN] {
        let r = s.client.try_borrow(&s.depositor, &outpoint, &amount);
        assert_eq!(r, Err(Ok(WritzLendError::InvalidBorrowAmount)));
    }
    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.usdc_debt, 0);
    assert_eq!(s.client.get_protocol_state().total_borrowed, 0);
    assert_eq!(token.balance(&s.depositor), balance);
}

#[test]
fn zero_or_negative_borrow_on_an_indebted_position_is_rejected() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    let debt = 1_000_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &debt);
    let token = TokenClient::new(&s.env, &s.usdc);
    let balance = token.balance(&s.depositor);
    for amount in [0_i128, -1_i128, -500_000_000_i128, i128::MIN] {
        let r = s.client.try_borrow(&s.depositor, &outpoint, &amount);
        assert_eq!(r, Err(Ok(WritzLendError::InvalidBorrowAmount)));
    }
    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.usdc_debt, debt);
    assert_eq!(s.client.get_protocol_state().total_borrowed, debt);
    assert_eq!(token.balance(&s.depositor), balance);
}

#[test]
fn borrow_transfers_usdc_to_borrower() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    let borrow_amount = 500_000_000_i128;
    let token = TokenClient::new(&s.env, &s.usdc);
    let before = token.balance(&s.depositor);
    s.client.borrow(&s.depositor, &outpoint, &borrow_amount);
    let after = token.balance(&s.depositor);
    assert_eq!(after - before, borrow_amount);
}

#[test]
#[should_panic]
fn borrow_exceeding_collateral_ratio_panics() {
    let s = setup();
    // Max borrow for 500_000 sats at $60k = $200 USDC = 2_000_000_000 stroops.
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &2_000_000_001_i128); // $200 + 1 stroop over limit
}

#[test]
#[should_panic]
fn borrow_by_non_depositor_panics() {
    let s = setup();
    let other = Address::generate(&s.env);
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.borrow(&other, &outpoint, &100_000_000_i128);
}

#[test]
fn health_ratio_at_150_pct_after_max_borrow() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    // Borrow exactly at the limit.
    // collateral = 500_000 × 600_000_000_000 / 100_000_000 = 3_000_000_000
    // max_borrow = 3_000_000_000 × 10_000 / 15_000 = 2_000_000_000
    s.client.borrow(&s.depositor, &outpoint, &2_000_000_000_i128);
    let health = s.client.get_health_ratio_bp(&outpoint);
    assert_eq!(health, 15_000);
}

// ── Oracle failure modes ────────────────────────────────────────────────────────

#[test]
fn borrow_fails_when_oracle_has_no_price() {
    let s = setup();
    let outpoint = do_deposit(&s);
    s.client.supply_usdc(&s.supplier, &1_000_000_000_000_i128);

    let no_price_oracle = s.env.register(MockReflectorNoPrice, ());
    s.client.set_oracle(&s.admin, &no_price_oracle);

    let result = s.client.try_borrow(&s.depositor, &outpoint, &100_000_000_i128);
    assert_eq!(
        result,
        Err(Ok(WritzLendError::OraclePriceUnavailable))
    );
}

#[test]
fn borrow_fails_when_oracle_price_is_stale() {
    let s = setup();
    let outpoint = do_deposit(&s);
    s.client.supply_usdc(&s.supplier, &1_000_000_000_000_i128);

    let stale_oracle = s.env.register(MockReflectorStale, ());
    s.client.set_oracle(&s.admin, &stale_oracle);
    s.env
        .ledger()
        .set_timestamp(crate::oracle::MAX_PRICE_STALENESS_SECS + 1);

    let result = s.client.try_borrow(&s.depositor, &outpoint, &100_000_000_i128);
    assert_eq!(result, Err(Ok(WritzLendError::OraclePriceStale)));
}

#[test]
fn borrow_succeeds_with_a_seven_decimal_oracle() {
    let s = setup();
    let outpoint = do_deposit(&s);
    s.client.supply_usdc(&s.supplier, &1_000_000_000_000_i128);

    let seven_decimal_oracle = s.env.register(MockReflectorSevenDecimals, ());
    s.client.set_oracle(&s.admin, &seven_decimal_oracle);

    // Same collateral (500_000 sats) and same effective price
    // (600_000_000_000 stroops/BTC) as the default-mock test at
    // `health_ratio_at_150_pct_after_max_borrow` - borrowing the same
    // 2_000_000_000 should land at the same 150% health ratio, proving the
    // 7-decimal path produces an identical result to the 14-decimal path.
    s.client.borrow(&s.depositor, &outpoint, &2_000_000_000_i128);
    let health = s.client.get_health_ratio_bp(&outpoint);
    assert_eq!(health, 15_000);
}

#[test]
fn borrow_succeeds_with_a_two_decimal_oracle() {
    let s = setup();
    let outpoint = do_deposit(&s);
    s.client.supply_usdc(&s.supplier, &1_000_000_000_000_i128);

    let two_decimal_oracle = s.env.register(MockReflectorTwoDecimals, ());
    s.client.set_oracle(&s.admin, &two_decimal_oracle);

    // Same effective price (600_000_000_000 stroops/BTC) as every other
    // oracle-decimals test in this file, via the multiply branch this
    // time (decimals=2 < USDC_DECIMALS=7) - proves that branch is correct
    // too, not just the divide branch every other mock exercises.
    s.client.borrow(&s.depositor, &outpoint, &2_000_000_000_i128);
    let health = s.client.get_health_ratio_bp(&outpoint);
    assert_eq!(health, 15_000);
}

// ── repay ─────────────────────────────────────────────────────────────────────

#[test]
fn partial_repay_reduces_debt() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_000_000_000_i128);

    // Give depositor USDC to repay.
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &1_000_000_000_i128);
    s.client.repay(&s.depositor, &outpoint, &400_000_000_i128);

    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.usdc_debt, 600_000_000);
    assert_eq!(pos.status, PositionStatus::Active);
}

#[test]
fn full_repay_closes_position() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    let debt = 1_000_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &debt);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &debt);
    s.client.repay(&s.depositor, &outpoint, &debt);

    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.status, PositionStatus::Closed);
    assert_eq!(pos.usdc_debt, 0);
}

#[test]
#[should_panic]
fn repay_more_than_debt_panics() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    let debt = 1_000_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &debt);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &(debt + 1));
    s.client.repay(&s.depositor, &outpoint, &(debt + 1));
}

#[test]
fn zero_repay_by_another_account_does_not_close_an_undrawn_position() {
    let s = setup();
    let outpoint = do_deposit(&s);
    let other = Address::generate(&s.env);
    let r = s.client.try_repay(&other, &outpoint, &0_i128);
    assert_eq!(r, Err(Ok(WritzLendError::NotPositionOwner)));
    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.status, PositionStatus::Active);
    // The depositor can still borrow against it.
    s.client.supply_usdc(&s.supplier, &10_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_000_000_i128);
    assert_eq!(s.client.get_position(&outpoint).unwrap().usdc_debt, 1_000_000);
}

#[test]
fn zero_repay_by_the_depositor_closes_an_undrawn_position() {
    let s = setup();
    let outpoint = do_deposit(&s);
    s.client.repay(&s.depositor, &outpoint, &0_i128);
    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.status, PositionStatus::Closed);
    assert_eq!(pos.usdc_debt, 0);
}

#[test]
fn negative_repay_is_rejected() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_000_000_000_i128);
    let before: Position = s.client.get_position(&outpoint).unwrap();
    for repayer in [s.depositor.clone(), Address::generate(&s.env)] {
        let r = s.client.try_repay(&repayer, &outpoint, &-500_000_000_i128);
        assert_eq!(r, Err(Ok(WritzLendError::InvalidRepayAmount)));
    }
    let after: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(after.usdc_debt, before.usdc_debt);
    assert_eq!(after.status, PositionStatus::Active);
    assert_eq!(s.client.get_protocol_state().total_borrowed, 1_000_000_000);
}

#[test]
fn negative_repay_on_an_undrawn_position_is_rejected() {
    let s = setup();
    let outpoint = do_deposit(&s);
    let r = s.client.try_repay(&s.depositor, &outpoint, &-1_i128);
    assert_eq!(r, Err(Ok(WritzLendError::InvalidRepayAmount)));
    assert_eq!(s.client.get_position(&outpoint).unwrap().status, PositionStatus::Active);
}

#[test]
fn zero_repay_on_an_indebted_position_is_rejected() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_000_000_000_i128);
    for repayer in [s.depositor.clone(), Address::generate(&s.env)] {
        let r = s.client.try_repay(&repayer, &outpoint, &0_i128);
        assert_eq!(r, Err(Ok(WritzLendError::InvalidRepayAmount)));
    }
    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.status, PositionStatus::Active);
    assert_eq!(pos.usdc_debt, 1_000_000_000);
}

#[test]
fn another_account_can_repay_a_positions_debt() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    let debt = 1_000_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &debt);
    let payer = Address::generate(&s.env);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&payer, &debt);

    s.client.repay(&payer, &outpoint, &400_000_000_i128);
    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.usdc_debt, 600_000_000);
    assert_eq!(pos.status, PositionStatus::Active);

    s.client.repay(&payer, &outpoint, &600_000_000_i128);
    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.usdc_debt, 0);
    assert_eq!(pos.status, PositionStatus::Closed);
    assert_eq!(TokenClient::new(&s.env, &s.usdc).balance(&payer), 0);
}

// ── interest accrual ──────────────────────────────────────────────────────────

#[test]
fn interest_accrues_over_time() {
    let s = setup();
    // 500_000 sats × $60k = $300 collateral = 3_000_000_000 stroops.
    // Max borrow at 150%: 3_000_000_000 × 10_000 / 15_000 = 2_000_000_000 stroops.
    // Borrow $199 (1_990_000_000 stroops) - just under the limit.
    // Supply = borrow / 0.75 ≈ 2_654_000_000 to put utilization near optimal (75%).
    let supply = 2_654_000_000_i128;
    let outpoint = setup_with_supply_and_deposit(&s, supply);
    let borrow = 1_990_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &borrow);

    // Advance 1 year of ledgers - at ~75% utilization, rate = 800 bp (8% APR).
    // Expected interest ≈ 1_990_000_000 × 8% = 159_200_000 stroops.
    s.env.ledger().set_sequence_number(1_000 + 6_311_520);

    // Trigger accrual via a minimal partial repay.
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &1_i128);
    s.client.repay(&s.depositor, &outpoint, &1_i128);

    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert!(pos.usdc_debt > borrow, "interest should have accrued after 1 year");
    // The protocol keeps PROTOCOL_FEE_BP (15%) of accrued interest as reserve.
    // pos.usdc_debt is after the 1-stroop repay, so add it back for the accrued interest.
    let interest = pos.usdc_debt + 1 - borrow;
    let reserve = s.client.get_protocol_state().reserve_usdc;
    assert!(reserve > 0, "accrual must fund the protocol reserve");
    assert_eq!(reserve, interest * 1_500 / 10_000);
}

// ── liquidation ───────────────────────────────────────────────────────────────

#[test]
fn liquidation_of_undercollateralized_position() {
    let s = setup();

    // collateral = 500_000 sats × $60k = $300 = 3_000_000_000 stroops.
    // Liquidation threshold (120%): debt > 3_000_000_000 × 10_000 / 12_000 = 2_500_000_000.
    // Borrow $199 (1_990_000_000 stroops) at ~75% utilization with $2_654M supply.
    // At 800 bp (8% APR), interest > 510_000_000 needed → ~20.2M ledgers.
    // Use 25_000_000 for comfortable margin.
    let supply = 2_654_000_000_i128;
    let outpoint = setup_with_supply_and_deposit(&s, supply);
    let borrow = 1_990_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &borrow);

    s.env.ledger().set_sequence_number(1_000 + 25_000_000);

    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.keeper, &10_000_000_000_i128);
    let debt = s.client.get_position(&outpoint).unwrap().usdc_debt;
    let reserve = s.client.get_pool_totals().reserve_usdc;
    let receipt = s.client.liquidate(&s.keeper, &outpoint, &MAX_USDC_IN);
    assert_eq!((receipt.debt, receipt.shortfall), (debt, 0));

    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!((pos.status, pos.usdc_debt), (PositionStatus::Liquidating, debt));
    assert_eq!(s.client.get_protocol_state().total_borrowed, 0);

    assert_eq!(try_settle(&s, &outpoint), Ok(()));
    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!((pos.status, pos.usdc_debt), (PositionStatus::Liquidated, 0));
    assert!(reserve > 0);
    assert_eq!(s.client.get_protocol_state().reserve_usdc, reserve);
}

#[test]
fn liquidation_after_interest_accrual() {
    let s = setup();

    // Supply enough USDC for 75% utilization at borrow amount.
    // borrow = 1_999_000_000 (~$199.9 USDC, just under $200 max)
    // supply = borrow / 0.75 = 2_665_333_333 ≈ 2_666_000_000
    let supply = 10_000_000_000_i128; // $1000 USDC (low utilization, OK for test)
    let outpoint = setup_with_supply_and_deposit(&s, supply);

    // Borrow just under max (2_000_000_000 stroops = $200).
    let borrow = 1_999_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &borrow);

    // Advance many ledgers so debt grows above the liquidation threshold.
    // collateral = 3_000_000_000 stroops ($300)
    // liquidation when debt > 3_000_000_000 × 10_000 / 12_000 = 2_500_000_000 stroops
    // Need: 1_999_000_000 + interest > 2_500_000_000 → interest > 501_000_000
    // At U=20% (1_999/10_000), borrow_rate_bp = 2000*800/7500 = 213 bp (2.13% APR)
    // interest = 1_999_000_000 × 213 × N / (6_311_520 × 10_000)
    // 501_000_000 = 1_999_000_000 × 213 × N / 63_115_200_000
    // N = 501_000_000 × 63_115_200_000 / (1_999_000_000 × 213)
    // N = 31,620,715,200,000,000 / 425_787_000_000 ≈ 74,269,000 ledgers (~11.8 years)
    s.env.ledger().set_sequence_number(1_000 + 80_000_000);

    // Ensure keeper has enough USDC.
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.keeper, &100_000_000_000_i128);

    s.client.liquidate(&s.keeper, &outpoint, &MAX_USDC_IN);
    assert_eq!(try_settle(&s, &outpoint), Ok(()));

    let pos: Position = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.status, PositionStatus::Liquidated);
    assert_eq!(pos.usdc_debt, 0);
    assert_eq!(s.client.get_protocol_state().total_borrowed, 0);
}

#[test]
#[should_panic]
fn liquidation_of_healthy_position_panics() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &500_000_000_i128); // $50 on $300 collateral = 600% health
    s.client.liquidate(&s.keeper, &outpoint, &MAX_USDC_IN);
}

// ── only the registered keeper liquidates ─────────────────────────────────────

/// `caller` holds enough USDC to pay the debt and is still refused: no USDC
/// moves and the position stays as it was.
fn assert_not_keeper(s: &Setup, caller: &Address, outpoint: &Outpoint) {
    StellarAssetClient::new(&s.env, &s.usdc).mint(caller, &10_000_000_000_i128);
    let token = TokenClient::new(&s.env, &s.usdc);
    let balances = || (token.balance(caller), token.balance(&s.client.address));
    let before = (stored_position(s, outpoint), balances());
    assert_eq!(s.client.try_liquidate(caller, outpoint, &MAX_USDC_IN), Err(Ok(WritzLendError::NotKeeper)));
    assert_same_position(&stored_position(s, outpoint), &before.0);
    assert_eq!(before.0.status, PositionStatus::Active);
    assert_eq!(balances(), before.1);
}

#[test]
fn non_keeper_cannot_liquidate() {
    let s = setup();
    let outpoint = undercollateralized_position(&s);
    assert_not_keeper(&s, &Address::generate(&s.env), &outpoint);
}

#[test]
fn non_keeper_cannot_liquidate_after_any_keeper_inactivity() {
    let s = setup();
    let outpoint = undercollateralized_position(&s);
    s.env.ledger().set_timestamp(s.env.ledger().timestamp() + 30 * 24 * 60 * 60);
    assert_not_keeper(&s, &Address::generate(&s.env), &outpoint);
    assert_eq!(try_liquidate(&s, &outpoint), Ok(()));
}

#[test]
fn depositor_and_admin_cannot_liquidate() {
    let s = setup();
    let outpoint = undercollateralized_position(&s);
    assert_not_keeper(&s, &s.depositor, &outpoint);
    assert_not_keeper(&s, &s.admin, &outpoint);
}

#[test]
fn non_keeper_is_refused_before_the_position_is_checked() {
    let s = setup();
    let outpoint = healthy_loan(&s);
    assert_not_keeper(&s, &Address::generate(&s.env), &outpoint);
    let unknown = Outpoint { txid: outpoint.txid, vout: outpoint.vout + 1 };
    assert_eq!(
        s.client.try_liquidate(&s.depositor, &unknown, &MAX_USDC_IN),
        Err(Ok(WritzLendError::NotKeeper))
    );
}

#[test]
fn keeper_liquidates_without_any_prior_call() {
    let s = setup();
    let outpoint = undercollateralized_position(&s);
    assert_eq!(try_liquidate(&s, &outpoint), Ok(()));
    assert_eq!(stored_position(&s, &outpoint).status, PositionStatus::Liquidating);
}

// ── borrow rate ───────────────────────────────────────────────────────────────

#[test]
fn borrow_rate_zero_when_nothing_borrowed() {
    let s = setup();
    assert_eq!(s.client.get_borrow_rate_bp(), 0);
}

#[test]
fn borrow_rate_at_optimal_utilization_is_slope1() {
    let s = setup();
    // Supply 100_000, borrow 75_000 → U = 75% → rate = 800 bp
    s.client.supply_usdc(&s.supplier, &100_000_i128);
    let outpoint = do_deposit(&s);
    s.client.borrow(&s.depositor, &outpoint, &75_000_i128);
    assert_eq!(s.client.get_borrow_rate_bp(), 800);
}

#[test]
fn supply_rate_zero_when_nothing_borrowed() {
    let s = setup();
    assert_eq!(s.client.get_supply_rate_bp(), 0);
}

#[test]
fn supply_rate_at_optimal_utilization_is_510bp() {
    let s = setup();
    // Same pool state as borrow_rate_at_optimal_utilization_is_slope1
    // (borrow=800bp, U=75%, fee=15%): supply = 800 × 0.75 × 0.85 = 510 bp,
    // matching rates::supply_rate_at_optimal_approximately_510_bp.
    s.client.supply_usdc(&s.supplier, &100_000_i128);
    let outpoint = do_deposit(&s);
    s.client.borrow(&s.depositor, &outpoint, &75_000_i128);
    assert_eq!(s.client.get_supply_rate_bp(), 510);
}

// ── full cycle ────────────────────────────────────────────────────────────────

#[test]
fn full_deposit_borrow_repay_cycle() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);

    let borrow_amount = 1_000_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &borrow_amount);

    // Advance a few ledgers to accrue a small amount of interest.
    s.env.ledger().set_sequence_number(2_000);

    // Repay the exact original debt (interest may round to zero at this scale).
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &borrow_amount);
    s.client.repay(&s.depositor, &outpoint, &borrow_amount);

    // Position closed (no interest accrued at low utilization / short time).
    let pos: Position = s.client.get_position(&outpoint).unwrap();
    // Debt may be 0 (closed) or tiny interest was accrued (still active with small remaining debt).
    // Either way the debt should be < original borrow.
    assert!(pos.usdc_debt < borrow_amount);
}

// GHSA-5rxp-7f9g-r66x (#193): total borrowing is capped, so a price crash that
// leaves unliquidatable debt is bounded by the cap.
#[test]
fn borrow_past_exposure_cap_fails() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.set_max_total_borrowed(&s.admin, &400_000_000_i128);
    assert_eq!(
        s.client.try_borrow(&s.depositor, &outpoint, &500_000_000_i128),
        Err(Ok(WritzLendError::ExposureCapExceeded)),
    );
    s.client.borrow(&s.depositor, &outpoint, &400_000_000_i128);
}

#[test]
fn set_max_total_borrowed_by_non_admin_fails() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    assert_eq!(
        s.client.try_set_max_total_borrowed(&stranger, &1_i128),
        Err(Ok(WritzLendError::Unauthorized)),
    );
}

// ── Bitcoin key-control proof (GHSA-862g-739q-x6h8) ───────────────────────────

/// The depositor's Bitcoin signing key. Fixed so the derived scripts are stable.
fn user_signing_key() -> k256::ecdsa::SigningKey {
    k256::ecdsa::SigningKey::from_slice(&[0x42u8; 32]).unwrap()
}

/// Compressed public key of `user_signing_key`.
fn real_user_pubkey(env: &Env) -> BytesN<33> {
    let point = user_signing_key().verifying_key().to_encoded_point(true);
    let mut out = [0u8; 33];
    out.copy_from_slice(point.as_bytes());
    BytesN::from_array(env, &out)
}

/// A BIP-137 signature by `key` over the deposit message for `contract`,
/// `depositor` and `txid`, as a wallet would produce it.
fn sign_with(env: &Env, key: &k256::ecdsa::SigningKey, contract: &Address, depositor: &Address, txid: &BytesN<32>) -> BytesN<65> {
    let msg = spv_types::key_proof::deposit_message(env, contract, depositor, txid);
    let digest = spv_types::key_proof::signed_message_digest(env, &msg).to_array();
    let (sig, recid) = key.sign_prehash_recoverable(&digest).unwrap();
    let mut out = [0u8; 65];
    out[0] = 31 + recid.to_byte(); // compressed-key P2PKH header
    out[1..].copy_from_slice(&sig.to_bytes());
    BytesN::from_array(env, &out)
}

/// The txid the mock SPV reports for every deposit.
fn mock_txid(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[0xdeu8; 32])
}

fn sign_deposit(s: &Setup) -> BytesN<65> {
    sign_with(&s.env, &user_signing_key(), &s.client.address, &s.depositor, &mock_txid(&s.env))
}

fn try_deposit_signed(s: &Setup, key_sig: &BytesN<65>) -> Result<Outpoint, WritzLendError> {
    deposit_or_abort(s, key_sig).unwrap_or_else(|abort| panic!("unexpected abort: {abort:?}"))
}

/// The contract's own result, or the error of a call the host aborted.
fn deposit_or_abort(s: &Setup, key_sig: &BytesN<65>) -> Result<Result<Outpoint, WritzLendError>, InvokeError> {
    match s.client.try_deposit(
        &s.depositor, &fake_block_hash(&s.env), &fake_proof(&s.env), &0u32,
        &s.raw_tx, &s.spk, &TEST_TIMELOCK, &fake_user_pubkey(&s.env), key_sig,
        &payout_spk(&s.env), &deposit_ladder(s, &s.raw_tx),
    ) {
        Ok(Ok(outpoint)) => Ok(Ok(outpoint)),
        Err(Ok(err)) => Ok(Err(err)),
        Err(Err(abort)) => Err(abort),
        other => panic!("unexpected deposit result: {:?}", other),
    }
}

/// Copies of `sig`, a valid key proof, each past one bound of
/// `spv_types::key_proof::signed_by`.
fn malformed_key_proofs(env: &Env, sig: &BytesN<65>) -> [(&'static str, BytesN<65>); 7] {
    let hex = |s: &str| -> [u8; 32] { core::array::from_fn(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap()) };
    let order = hex("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
    let above_half_order = hex("7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a1");
    let field_minus_order = hex("000000000000000000000000000000014551231950b75fc4402da1722fc9baee");
    let (r, s) = (1..33, 33..65);
    [
        ("r is zero", r.clone(), [0; 32], None),
        ("s is zero", s.clone(), [0; 32], None),
        ("r is the curve order", r.clone(), order, None),
        ("s is the curve order", s.clone(), order, None),
        ("s is above half the order", s, above_half_order, None),
        ("recovery id 2, r + n is the field prime", r.clone(), field_minus_order, Some(33)),
        ("recovery id 3, r + n is the field prime", r, field_minus_order, Some(34)),
    ]
    .map(|(name, at, value, header)| {
        let mut bytes = sig.to_array();
        bytes[at].copy_from_slice(&value);
        bytes[0] = header.unwrap_or(bytes[0]);
        (name, BytesN::from_array(env, &bytes))
    })
}

/// `sig` with r = 5, which no curve point has as its x coordinate.
fn key_proof_off_the_curve(env: &Env, sig: &BytesN<65>) -> BytesN<65> {
    let mut bytes = sig.to_array();
    bytes[1..33].copy_from_slice(&[0; 32]);
    bytes[32] = 5;
    BytesN::from_array(env, &bytes)
}

#[test]
fn deposit_signed_by_the_depositors_bitcoin_key_succeeds() {
    let s = setup();
    assert!(try_deposit_signed(&s, &sign_deposit(&s)).is_ok());
}

#[test]
fn deposit_signed_by_another_key_is_rejected() {
    // GHSA-862g: someone else's Writz output, claimed without its key.
    let s = setup();
    let attacker = k256::ecdsa::SigningKey::from_slice(&[0x77u8; 32]).unwrap();
    let sig = sign_with(&s.env, &attacker, &s.client.address, &s.depositor, &mock_txid(&s.env));
    assert_eq!(try_deposit_signed(&s, &sig), Err(WritzLendError::InvalidKeyProof));
}

#[test]
fn a_key_proof_for_another_depositor_is_rejected() {
    // The victim's genuine signature, replayed by a different Stellar account.
    let s = setup();
    let victim = Address::generate(&s.env);
    let sig = sign_with(&s.env, &user_signing_key(), &s.client.address, &victim, &mock_txid(&s.env));
    assert_eq!(try_deposit_signed(&s, &sig), Err(WritzLendError::InvalidKeyProof));
}

#[test]
fn a_key_proof_for_another_contract_is_rejected() {
    // A signature made for the other lender (or another deployment).
    let s = setup();
    let other_contract = Address::generate(&s.env);
    let sig = sign_with(&s.env, &user_signing_key(), &other_contract, &s.depositor, &mock_txid(&s.env));
    assert_eq!(try_deposit_signed(&s, &sig), Err(WritzLendError::InvalidKeyProof));
}

#[test]
fn a_key_proof_for_another_txid_is_rejected() {
    let s = setup();
    let sig = sign_with(&s.env, &user_signing_key(), &s.client.address, &s.depositor, &BytesN::from_array(&s.env, &[0x01u8; 32]));
    assert_eq!(try_deposit_signed(&s, &sig), Err(WritzLendError::InvalidKeyProof));
}

#[test]
fn a_signature_with_an_uncompressed_key_header_is_rejected() {
    let s = setup();
    let mut sig = sign_deposit(&s).to_array();
    sig[0] = 27; // uncompressed-key header
    assert_eq!(try_deposit_signed(&s, &BytesN::from_array(&s.env, &sig)), Err(WritzLendError::InvalidKeyProof));
}

#[test]
fn a_malformed_key_proof_is_refused_with_invalid_key_proof() {
    let s = setup();
    for (name, sig) in malformed_key_proofs(&s.env, &sign_deposit(&s)) {
        assert_eq!(deposit_or_abort(&s, &sig), Ok(Err(WritzLendError::InvalidKeyProof)), "{name}");
    }
}

/// Known limit, see `spv_types::key_proof::signed_by`.
#[test]
fn a_key_proof_off_the_curve_aborts_and_stores_nothing() {
    let s = setup();
    let good = sign_deposit(&s);
    assert_eq!(deposit_or_abort(&s, &key_proof_off_the_curve(&s.env, &good)), Err(InvokeError::Abort));
    let outpoint = Outpoint { txid: mock_txid(&s.env), vout: 0 };
    assert!(s.client.get_position(&outpoint).is_none());
    assert_eq!(s.client.get_ladder(&outpoint), None);
    // The same deposit goes through with the valid proof.
    assert_eq!(deposit_or_abort(&s, &good), Ok(Ok(outpoint)));
}

// ── Interest is priced per interval (GHSA-c9gg-c476-9vc8, GHSA-frj5-5wmv-wvm3) ──

/// One year at ~75% utilization, then a borrower floods the pool with supply
/// right before a 1-stroop repay, trying to reprice the whole year at the
/// crashed rate. Returns the interest charged.
fn interest_after_year(flash_supply: i128) -> i128 {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 2_654_000_000_i128);
    let borrow = 1_990_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &borrow);
    s.env.ledger().set_sequence_number(1_000 + 6_311_520);

    let usdc = StellarAssetClient::new(&s.env, &s.usdc);
    if flash_supply > 0 {
        usdc.mint(&s.depositor, &flash_supply);
        s.client.supply_usdc(&s.depositor, &flash_supply);
    }
    usdc.mint(&s.depositor, &1_i128);
    s.client.repay(&s.depositor, &outpoint, &1_i128);
    if flash_supply > 0 {
        // Rounding favours the pool, so the supply is worth up to 1 stroop less.
        let value = s.client.get_supply_balance(&s.depositor);
        s.client.withdraw_supply(&s.depositor, &value);
    }
    let pos: Position = s.client.get_position(&outpoint).unwrap();
    pos.usdc_debt + 1 - borrow
}

#[test]
fn a_flash_supply_before_repaying_does_not_erase_past_interest() {
    let honest = interest_after_year(0);
    // ~8% APR on $199: about 159.2 USDC of interest.
    assert!(honest > 150_000_000, "honest interest {honest}");
    let attacked = interest_after_year(1_000_000_000_000_i128); // 100,000 USDC dumped in
    assert_eq!(attacked, honest, "the past year must be priced at the rate that applied during it");
}

#[test]
fn a_rate_change_only_reprices_the_time_after_it() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 2_654_000_000_i128);
    let borrow = 1_990_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &borrow);
    let rate_before = s.client.get_borrow_rate_bp();

    // Half a year at ~75% utilization (~8% APR)...
    s.env.ledger().set_sequence_number(1_000 + 6_311_520 / 2);
    s.client.supply_usdc(&s.supplier, &2_654_000_000_i128); // ...then utilization halves.
    let rate_after = s.client.get_borrow_rate_bp();
    assert!(rate_after < 800, "rate after more supply: {rate_after}");

    // ...then half a year at the lower rate.
    s.env.ledger().set_sequence_number(1_000 + 6_311_520);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &1_i128);
    s.client.repay(&s.depositor, &outpoint, &1_i128);

    let pos: Position = s.client.get_position(&outpoint).unwrap();
    let interest = pos.usdc_debt + 1 - borrow;
    let first_half = borrow * rate_before / 10_000 / 2;
    // Second half grows the already-accrued debt at the lower rate.
    let second_half = (borrow + first_half) * rate_after / 10_000 / 2;
    let expected = first_half + second_half;
    assert!((interest - expected).abs() <= 2, "interest {interest}, expected {expected}");
}

// ── Lender yield: supply index and scaled balances (#255) ─────────────────────

const YEAR: u32 = 6_311_520;

/// Supplies 265.4 USDC, borrows 199 (75% utilization), lets a year pass, then
/// repays everything. Returns the setup, the outpoint and the interest paid.
fn lender_year_fully_repaid() -> (Setup, i128) {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 2_654_000_000_i128);
    let borrow = 1_990_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &borrow);
    s.env.ledger().set_sequence_number(1_000 + YEAR);

    let usdc = StellarAssetClient::new(&s.env, &s.usdc);
    usdc.mint(&s.depositor, &1_i128);
    s.client.repay(&s.depositor, &outpoint, &1_i128);
    let debt = s.client.get_position(&outpoint).unwrap().usdc_debt;
    usdc.mint(&s.depositor, &debt);
    s.client.repay(&s.depositor, &outpoint, &debt);
    (s, debt + 1 - borrow)
}

#[test]
fn lender_earns_85_percent_of_the_interest_and_the_reserve_15() {
    let (s, interest) = lender_year_fully_repaid();
    assert!(interest > 150_000_000, "interest {interest}");

    let principal = 2_654_000_000_i128;
    let value = s.client.get_supply_balance(&s.supplier);
    let fee = interest * 1_500 / 10_000;
    assert!((value - (principal + interest - fee)).abs() <= 2, "value {value}");

    let reserve = s.client.get_protocol_state().reserve_usdc;
    assert!((reserve - fee).abs() <= 2, "reserve {reserve}, fee {fee}");
}

#[test]
fn lender_withdraws_more_than_they_supplied() {
    let (s, _) = lender_year_fully_repaid();
    let usdc = TokenClient::new(&s.env, &s.usdc);
    let before = usdc.balance(&s.supplier);

    // Withdrawing exactly the displayed value never fails on rounding.
    let value = s.client.get_supply_balance(&s.supplier);
    s.client.withdraw_supply(&s.supplier, &value);

    assert_eq!(usdc.balance(&s.supplier) - before, value);
    assert!(value > 2_654_000_000_i128);
    assert_eq!(s.client.get_supply_balance(&s.supplier), 0);
    assert_eq!(s.client.get_protocol_state().total_scaled_supply, 0);
}

#[test]
fn a_supply_in_the_ledger_of_an_accrual_earns_nothing_from_the_past() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 2_654_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_990_000_000_i128);
    s.env.ledger().set_sequence_number(1_000 + YEAR);

    let late = s.depositor.clone();
    let amount = 1_000_000_000_i128;
    StellarAssetClient::new(&s.env, &s.usdc).mint(&late, &amount);
    s.client.supply_usdc(&late, &amount);

    let value = s.client.get_supply_balance(&late);
    assert!(value <= amount && amount - value <= 1, "value {value}");
}

#[test]
fn a_supply_that_mints_no_scaled_units_is_rejected() {
    let (s, _) = lender_year_fully_repaid();
    // The index is above 1 now, so one stroop rounds down to zero units.
    assert_eq!(
        s.client.try_supply_usdc(&s.supplier, &1_i128),
        Err(Ok(WritzLendError::ZeroShareAmount)),
    );
}

#[test]
fn withdrawing_more_than_the_value_is_rejected() {
    let (s, _) = lender_year_fully_repaid();
    let value = s.client.get_supply_balance(&s.supplier);
    assert_eq!(
        s.client.try_withdraw_supply(&s.supplier, &(value + 1)),
        Err(Ok(WritzLendError::InsufficientSupply)),
    );
}

#[test]
fn lenders_cannot_withdraw_what_is_lent_out() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 1_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &600_000_000_i128);
    assert_eq!(
        s.client.try_withdraw_supply(&s.supplier, &500_000_000_i128),
        Err(Ok(WritzLendError::InsufficientLiquidity)),
    );
    s.client.withdraw_supply(&s.supplier, &400_000_000_i128);
}

#[test]
fn utilization_counts_accrued_supply_not_principal_only() {
    // After a year of interest the lenders' assets exceed the principal, so
    // utilization (and the rate) must be lower than on principal alone.
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 2_654_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_990_000_000_i128);
    s.env.ledger().set_sequence_number(1_000 + YEAR);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &1_i128);
    s.client.repay(&s.depositor, &outpoint, &1_i128);

    let p = s.client.get_protocol_state();
    let assets = crate::rates::total_supply_assets(&p, p.supply_index);
    assert!(assets > 2_654_000_000_i128);
    assert_eq!(
        s.client.get_borrow_rate_bp(),
        crate::rates::borrow_rate_bp(p.total_borrowed, assets),
    );
}

/// Lender claims plus the reserve never exceed what the contract holds plus
/// what borrowers still owe it. For a pool with no open escrow.
fn assert_solvent(s: &Setup) {
    let p = s.client.get_protocol_state();
    let held = TokenClient::new(&s.env, &s.usdc).balance(&s.client.address);
    let claims = crate::rates::total_supply_assets(&p, p.supply_index) + p.reserve_usdc;
    assert_eq!(p.total_pending_liquidation, 0);
    assert!(held + p.total_borrowed >= claims, "held {held} + borrowed {} < claims {claims}", p.total_borrowed);
}

#[test]
fn two_lenders_share_interest_in_proportion_to_when_they_joined() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 2_000_000_000_i128); // lender A, from the start
    s.client.borrow(&s.depositor, &outpoint, &1_000_000_000_i128);
    s.env.ledger().set_sequence_number(1_000 + YEAR / 2);

    let b = s.depositor.clone(); // lender B joins half a year in with the same amount
    StellarAssetClient::new(&s.env, &s.usdc).mint(&b, &2_000_000_000_i128);
    s.client.supply_usdc(&b, &2_000_000_000_i128);
    s.env.ledger().set_sequence_number(1_000 + YEAR);

    // Touch the pool so the index is current, then compare.
    StellarAssetClient::new(&s.env, &s.usdc).mint(&b, &1_i128);
    s.client.repay(&b, &outpoint, &1_i128);

    let a_gain = s.client.get_supply_balance(&s.supplier) - 2_000_000_000;
    let b_gain = s.client.get_supply_balance(&b) - 2_000_000_000;
    assert!(a_gain > 0 && b_gain > 0);
    // A earned over a full year and the first half alone; B only the second half.
    assert!(a_gain > b_gain, "a {a_gain}, b {b_gain}");
    assert_solvent(&s);
}

#[test]
fn partial_withdrawals_round_in_the_pools_favour_and_stay_solvent() {
    let (s, _) = lender_year_fully_repaid();
    let mut withdrawn = 0_i128;
    let before = s.client.get_supply_balance(&s.supplier);
    for amt in [1_i128, 7, 333_333_333, 1, 999_999_999] {
        s.client.withdraw_supply(&s.supplier, &amt);
        withdrawn += amt;
        // The balance falls by at least what was taken: no free USDC from rounding.
        let left = s.client.get_supply_balance(&s.supplier);
        assert!(before - left >= withdrawn, "left {left}, withdrawn {withdrawn}");
        assert_solvent(&s);
    }
}

#[test]
fn solvency_holds_across_a_mixed_sequence() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 5_000_000_000_i128);
    let usdc = StellarAssetClient::new(&s.env, &s.usdc);
    let b = s.depositor.clone();
    usdc.mint(&b, &10_000_000_000_i128);
    s.client.borrow(&b, &outpoint, &1_000_000_000_i128);
    assert_solvent(&s);

    let mut seq = 1_000_u32;
    for step in 0..12_u32 {
        seq += 400_000 + step * 37_001;
        s.env.ledger().set_sequence_number(seq);
        match step % 4 {
            0 => s.client.supply_usdc(&b, &(123_456_789 + step as i128)),
            1 => s.client.repay(&b, &outpoint, &(10_000_001 + step as i128)),
            2 => {
                let v = s.client.get_supply_balance(&s.supplier);
                s.client.withdraw_supply(&s.supplier, &(v / 5));
            }
            _ => s.client.borrow(&b, &outpoint, &(5_000_000 + step as i128)),
        }
        assert_solvent(&s);
    }
}

#[test]
fn liquidation_keeps_the_pool_solvent_and_the_lender_gains() {
    let s = setup();
    let supply = 10_000_000_000_i128;
    let outpoint = setup_with_supply_and_deposit(&s, supply);
    s.client.borrow(&s.depositor, &outpoint, &1_999_000_000_i128);
    s.env.ledger().set_sequence_number(1_000 + 80_000_000);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.keeper, &100_000_000_000_i128);

    s.client.liquidate(&s.keeper, &outpoint, &MAX_USDC_IN);
    assert_eq!(try_settle(&s, &outpoint), Ok(()));

    assert_solvent(&s);
    assert!(s.client.get_supply_balance(&s.supplier) > supply);
    let v = s.client.get_supply_balance(&s.supplier);
    s.client.withdraw_supply(&s.supplier, &v);
}

// ── Storage TTL windows ──────────────────────────────────────────────────────
//
// The test host models protocol 23 state archival: a persistent entry past
// its `live_until` ledger is archived, and the next call that touches it
// restores it (unchanged, at the network's minimum TTL) before the contract
// runs, as the RPC's auto-restore does on chain. These tests advance the
// ledger past an entry's window and check that every path sees the entry
// as it was, never as absent.

/// Testnet's state-archival settings (`configSettingStateArchival`).
const TESTNET_MIN_PERSISTENT_TTL: u32 = 120_960;
const TESTNET_MAX_ENTRY_TTL: u32 = 3_110_400;
/// The window testnet runs: the network minimum, 7 days.
const TESTNET_ENTRY_TTL: u32 = 7 * crate::LEDGERS_PER_DAY;

fn setup_testnet_ttl() -> Setup {
    let s = setup_full(1, 10_000, TESTNET_ENTRY_TTL);
    s.env.ledger().with_mut(|li| {
        li.min_persistent_entry_ttl = TESTNET_MIN_PERSISTENT_TTL;
        li.max_entry_ttl = TESTNET_MAX_ENTRY_TTL;
    });
    s
}

fn ttl_of(s: &Setup, key: &crate::storage::DataKey) -> u32 {
    use soroban_sdk::testutils::storage::Persistent as _;
    s.env.as_contract(&s.client.address, || s.env.storage().persistent().get_ttl(key))
}

fn position_ttl(s: &Setup, outpoint: &Outpoint) -> u32 {
    ttl_of(s, &crate::storage::DataKey::Position(outpoint.clone()))
}

/// Advances past the end of `key`'s TTL, so the entry is archived.
fn archive(s: &Setup, key: &crate::storage::DataKey) {
    let ttl = ttl_of(s, key);
    advance(s, ttl + 1);
}

fn advance(s: &Setup, ledgers: u32) {
    let seq = s.env.ledger().sequence();
    s.env.ledger().set_sequence_number(seq + ledgers);
}

#[test]
#[should_panic(expected = "Error(Contract, #28)")]
fn constructor_rejects_an_entry_ttl_below_the_floor() {
    register_with_params(6, 100_000, crate::MIN_ENTRY_TTL_LEDGERS - 1);
}

#[test]
#[should_panic(expected = "Error(Contract, #28)")]
fn constructor_rejects_an_entry_ttl_above_the_network_maximum() {
    register_with_params(6, 100_000, crate::MAX_ENTRY_TTL_LEDGERS + 1);
}

#[test]
fn constructor_accepts_the_entry_ttl_bounds() {
    register_with_params(6, 100_000, crate::MIN_ENTRY_TTL_LEDGERS);
    register_with_params(6, 100_000, crate::MAX_ENTRY_TTL_LEDGERS);
}

#[test]
fn mainnet_window_keeps_a_new_position_for_180_days() {
    let s = setup();
    let outpoint = do_deposit(&s);
    assert_eq!(position_ttl(&s, &outpoint), crate::MAX_ENTRY_TTL_LEDGERS);
}

#[test]
fn testnet_window_creates_a_supply_balance_at_the_network_minimum() {
    let s = setup_testnet_ttl();
    s.client.supply_usdc(&s.supplier, &10_000_000_000_i128);
    // A new entry lives for the network minimum; the 7-day window adds
    // nothing on top, so the supply pays no rent beyond it.
    let ttl = ttl_of(&s, &crate::storage::DataKey::SupplyBalance(s.supplier.clone()));
    assert!((TESTNET_MIN_PERSISTENT_TTL - 1..=TESTNET_ENTRY_TTL).contains(&ttl), "{ttl}");
}

#[test]
fn refresh_position_ttl_extends_to_the_full_window() {
    let s = setup_testnet_ttl();
    let outpoint = do_deposit(&s);
    advance(&s, position_ttl(&s, &outpoint) - TESTNET_ENTRY_TTL + 50_000);
    assert!(position_ttl(&s, &outpoint) < TESTNET_ENTRY_TTL);
    // A threshold of 0 never extends: this would stay where it is.
    assert!(s.client.refresh_position_ttl(&outpoint));
    assert_eq!(position_ttl(&s, &outpoint), TESTNET_ENTRY_TTL);
}

#[test]
fn refresh_position_ttl_extends_on_mainnet_too() {
    let s = setup();
    let outpoint = do_deposit(&s);
    advance(&s, 1_000_000);
    assert_eq!(position_ttl(&s, &outpoint), crate::MAX_ENTRY_TTL_LEDGERS - 1_000_000);
    assert!(s.client.refresh_position_ttl(&outpoint));
    assert_eq!(position_ttl(&s, &outpoint), crate::MAX_ENTRY_TTL_LEDGERS);
}

#[test]
fn refresh_supply_balance_and_release_psbt_ttl_extend_to_the_full_window() {
    let s = setup_testnet_ttl();
    s.client.supply_usdc(&s.supplier, &1_000_i128);
    let outpoint = closed_position(&s);
    s.client.publish_release_psbt(&s.relayer, &outpoint, &Bytes::from_slice(&s.env, &[0xaa; 260]));
    advance(&s, 50_000);

    let bal_key = crate::storage::DataKey::SupplyBalance(s.supplier.clone());
    let psbt_key = crate::storage::DataKey::ReleasePsbt(outpoint.clone());
    assert!(ttl_of(&s, &bal_key) < TESTNET_ENTRY_TTL);
    assert!(ttl_of(&s, &psbt_key) < TESTNET_ENTRY_TTL);

    assert!(s.client.refresh_supply_balance_ttl(&s.supplier));
    assert!(s.client.refresh_release_psbt_ttl(&outpoint));
    assert_eq!(ttl_of(&s, &bal_key), TESTNET_ENTRY_TTL);
    assert_eq!(ttl_of(&s, &psbt_key), TESTNET_ENTRY_TTL);
}

#[test]
fn refresh_protocol_ttl_extends_config_and_protocol() {
    let s = setup();
    s.client.supply_usdc(&s.supplier, &1_000_i128);
    advance(&s, 1_000_000);
    let window = 90 * crate::LEDGERS_PER_DAY;
    assert!(ttl_of(&s, &crate::storage::DataKey::Config) < window);
    assert!(ttl_of(&s, &crate::storage::DataKey::Protocol) < window);
    s.client.refresh_protocol_ttl();
    assert_eq!(ttl_of(&s, &crate::storage::DataKey::Config), window);
    assert_eq!(ttl_of(&s, &crate::storage::DataKey::Protocol), window);
}

#[test]
fn borrowing_tops_up_a_position_near_the_end_of_its_window() {
    let s = setup_testnet_ttl();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);

    // Early in the window a borrow pays no rent: the TTL is left alone.
    advance(&s, position_ttl(&s, &outpoint) - TESTNET_ENTRY_TTL + 10_000);
    let before = position_ttl(&s, &outpoint);
    s.client.borrow(&s.depositor, &outpoint, &100_000_000_i128);
    assert_eq!(position_ttl(&s, &outpoint), before);

    // Inside the last third, the next touch extends it back to the window.
    advance(&s, before - TESTNET_ENTRY_TTL / 3 + 100);
    assert!(position_ttl(&s, &outpoint) < TESTNET_ENTRY_TTL / 3);
    s.client.borrow(&s.depositor, &outpoint, &100_000_000_i128);
    assert_eq!(position_ttl(&s, &outpoint), TESTNET_ENTRY_TTL);
}

#[test]
fn an_archived_position_is_restored_never_read_as_absent() {
    let s = setup_testnet_ttl();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    let debt = 1_000_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &debt);

    // Past the window: the position is archived.
    archive(&s, &crate::storage::DataKey::Position(outpoint.clone()));

    // The duplicate guard holds: the same output cannot open a second position.
    let again = s.client.try_deposit(
        &s.depositor,
        &fake_block_hash(&s.env),
        &fake_proof(&s.env),
        &0u32,
        &s.raw_tx,
        &s.spk,
        &TEST_TIMELOCK,
        &fake_user_pubkey(&s.env),
        &sign_deposit(&s),
        &payout_spk(&s.env),
        &deposit_ladder(&s, &s.raw_tx),
    );
    assert_eq!(again, Err(Ok(WritzLendError::PositionAlreadyExists)));

    // The loan comes back as it was, debt included, and can be repaid.
    let pos = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.status, PositionStatus::Active);
    assert!(pos.usdc_debt >= debt);
    archive(&s, &crate::storage::DataKey::Position(outpoint.clone()));
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &debt);
    s.client.repay(&s.depositor, &outpoint, &(debt / 2));
    assert!(s.client.get_position(&outpoint).unwrap().usdc_debt > 0);
}

#[test]
fn an_archived_release_psbt_stays_readable_until_the_release() {
    let s = setup_testnet_ttl();
    let outpoint = closed_position(&s);
    archive(&s, &crate::storage::DataKey::Position(outpoint.clone()));
    // The position was archived; the relayer can still publish against it.
    let psbt = Bytes::from_slice(&s.env, &[0x70; 260]);
    s.client.publish_release_psbt(&s.relayer, &outpoint, &psbt);
    // Past the PSBT's own window it is archived, and comes back unchanged.
    archive(&s, &crate::storage::DataKey::ReleasePsbt(outpoint.clone()));
    assert_eq!(s.client.get_release_psbt(&outpoint), Some(psbt));
}

#[test]
fn an_archived_supply_balance_is_withdrawn_in_full() {
    let s = setup_testnet_ttl();
    let amount = 5_000_000_000_i128;
    s.client.supply_usdc(&s.supplier, &amount);
    archive(&s, &crate::storage::DataKey::SupplyBalance(s.supplier.clone()));
    // Not read as zero: the whole balance is still there to withdraw.
    let value = s.client.get_supply_balance(&s.supplier);
    assert_eq!(value, amount);
    s.client.withdraw_supply(&s.supplier, &value);
    assert_eq!(s.client.get_supply_balance(&s.supplier), 0);
}

#[test]
fn testnet_40_day_window_extends_a_new_position_to_40_days() {
    // 691,200 ledgers is above the network minimum, so creating a position
    // extends it to the full window.
    let s = setup_full(1, 10_000, 40 * crate::LEDGERS_PER_DAY);
    s.env.ledger().with_mut(|li| {
        li.min_persistent_entry_ttl = TESTNET_MIN_PERSISTENT_TTL;
        li.max_entry_ttl = TESTNET_MAX_ENTRY_TTL;
    });
    let outpoint = do_deposit(&s);
    assert_eq!(position_ttl(&s, &outpoint), 691_200);
    // A touch in the first two thirds pays nothing; refresh tops it up.
    advance(&s, 100_000);
    assert_eq!(position_ttl(&s, &outpoint), 591_200);
    assert!(s.client.refresh_position_ttl(&outpoint));
    assert_eq!(position_ttl(&s, &outpoint), 691_200);
}

#[test]
fn set_entry_ttl_is_admin_only_and_bounded() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    assert_eq!(s.client.try_set_entry_ttl(&stranger, &TESTNET_ENTRY_TTL), Err(Ok(WritzLendError::Unauthorized)));
    assert_eq!(
        s.client.try_set_entry_ttl(&s.admin, &(crate::MIN_ENTRY_TTL_LEDGERS - 1)),
        Err(Ok(WritzLendError::InvalidEntryTtl)),
    );
    assert_eq!(
        s.client.try_set_entry_ttl(&s.admin, &(crate::MAX_ENTRY_TTL_LEDGERS + 1)),
        Err(Ok(WritzLendError::InvalidEntryTtl)),
    );
    s.client.set_entry_ttl(&s.admin, &crate::MIN_ENTRY_TTL_LEDGERS);
    s.client.set_entry_ttl(&s.admin, &crate::MAX_ENTRY_TTL_LEDGERS);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn set_entry_ttl_requires_the_admins_signature() {
    let s = setup();
    s.env.set_auths(&[]);
    s.client.set_entry_ttl(&s.admin, &TESTNET_ENTRY_TTL);
}

#[test]
fn set_entry_ttl_applies_to_the_next_entry_written() {
    let s = setup();
    s.client.supply_usdc(&s.supplier, &1_000_i128);
    let window = 40 * crate::LEDGERS_PER_DAY;
    s.client.set_entry_ttl(&s.admin, &window);
    // An entry written before the change keeps its TTL.
    let bal_key = crate::storage::DataKey::SupplyBalance(s.supplier.clone());
    assert_eq!(ttl_of(&s, &bal_key), MAINNET_ENTRY_TTL);
    // The next one created gets the new window.
    let outpoint = do_deposit(&s);
    assert_eq!(position_ttl(&s, &outpoint), window);
}

// ── Time ordering against the Bitcoin timelock ───────────────────────────────

fn spv_mock(s: &Setup) -> MockSpvClient<'_> {
    MockSpvClient::new(&s.env, &s.spv)
}

fn try_borrow(s: &Setup, outpoint: &Outpoint, amount: i128) -> Result<(), WritzLendError> {
    match s.client.try_borrow(&s.depositor, outpoint, &amount) {
        Ok(Ok(())) => Ok(()),
        Err(Ok(err)) => Err(err),
        other => panic!("unexpected borrow result: {:?}", other),
    }
}

/// A keeper's `max_usdc_in`: all the USDC `setup` gives it.
const MAX_USDC_IN: i128 = 10_000_000_000;

fn try_liquidate(s: &Setup, outpoint: &Outpoint) -> Result<(), WritzLendError> {
    match s.client.try_liquidate(&s.keeper, outpoint, &MAX_USDC_IN) {
        Ok(Ok(_)) => Ok(()),
        Err(Ok(err)) => Err(err),
        other => panic!("unexpected liquidate result: {:?}", other),
    }
}

/// Settles with a proof of the rung the liquidation selected, or of any
/// transaction for a position that has no escrow.
fn try_settle(s: &Setup, outpoint: &Outpoint) -> Result<(), WritzLendError> {
    let txid = s.client.get_escrow(outpoint).map_or(mock_txid(&s.env), |escrow| escrow.rung_txid);
    try_settle_with(s, outpoint, &txid)
}

/// Settles with a proof of the transaction `txid`.
fn try_settle_with(s: &Setup, outpoint: &Outpoint, txid: &BytesN<32>) -> Result<(), WritzLendError> {
    spv_mock(s).set_txid(txid);
    let result = s.client.try_settle_liquidation(
        outpoint, &fake_block_hash(&s.env), &fake_proof(&s.env), &0, &s.raw_tx,
    );
    match result {
        Ok(Ok(())) => Ok(()),
        Err(Ok(err)) => Err(err),
        other => panic!("unexpected settle_liquidation result: {other:?}"),
    }
}

fn try_refund(s: &Setup, outpoint: &Outpoint) -> Result<(), WritzLendError> {
    match s.client.try_refund_liquidation(outpoint) {
        Ok(Ok(())) => Ok(()),
        Err(Ok(err)) => Err(err),
        other => panic!("unexpected refund_liquidation result: {other:?}"),
    }
}

/// Publishes the protocol's signature for the rung the open liquidation
/// selected.
fn cosign_selected_rung(s: &Setup, outpoint: &Outpoint) {
    assert_eq!(try_cosign_selected_rung(s, outpoint), Ok(()));
}

fn try_cosign_selected_rung(s: &Setup, outpoint: &Outpoint) -> Result<(), WritzLendError> {
    let (pos, ladder) = s.env.as_contract(&s.client.address, || {
        let pos = crate::storage::get_position(&s.env, outpoint, MAINNET_ENTRY_TTL).unwrap();
        (pos, crate::storage::get_ladder(&s.env, outpoint).unwrap())
    });
    let digests = spv_types::ladder::rung_sighashes(
        &s.env,
        &spv_types::ladder::LadderInput {
            outpoint_txid: &pos.btc_txid,
            vout: pos.collateral_vout,
            collateral_sats: pos.btc_satoshis,
            witness_script: &spv_types::script::redeem_script(
                &s.env, &fake_protocol_pubkey(&s.env), &pos.user_pubkey, pos.timelock_height,
            ),
            keeper_spk: &ladder.keeper_spk,
            payout_spk: &ladder.payout_spk,
        },
    ).unwrap();
    let rung = s.client.get_escrow(outpoint).unwrap().rung;
    let sig = sign_rung(&s.env, &protocol_signing_key(), &digests[rung as usize]);
    match s.client.try_publish_rung_cosignature(&s.relayer, outpoint, &rung, &sig) {
        Ok(Ok(())) => Ok(()),
        Err(Ok(err)) => Err(err),
        other => panic!("unexpected publish_rung_cosignature result: {other:?}"),
    }
}

/// A position borrowed near the limit and left to accrue until it is below
/// the 120% liquidation threshold (same numbers as
/// `liquidation_of_undercollateralized_position`).
fn undercollateralized_position(s: &Setup) -> Outpoint {
    let outpoint = setup_with_supply_and_deposit(s, 2_654_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_990_000_000_i128);
    s.env.ledger().set_sequence_number(1_000 + 25_000_000);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.keeper, &10_000_000_000_i128);
    outpoint
}

#[test]
fn timelock_rule_defaults() {
    let s = setup();
    assert_eq!(s.client.get_borrow_timelock_margin(), 4_320);
    assert_eq!(s.client.get_max_tip_age(), 6 * 60 * 60);
    assert_eq!(crate::LIQUIDATION_CUTOFF_BLOCKS, 288);
}

/// Maturity of a position with `TEST_TIMELOCK` under the default margin.
const TEST_MATURITY: u32 = TEST_TIMELOCK - 4_320;

fn deposit_with_timelock(s: &Setup, timelock: u32) -> Outpoint {
    try_deposit_with(s, &writz_spk(&s.env, timelock), timelock, &fake_user_pubkey(&s.env)).unwrap()
}

#[test]
fn deposit_stores_maturity_at_timelock_minus_margin() {
    let s = setup();
    let outpoint = do_deposit(&s);
    let pos = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.timelock_height, TEST_TIMELOCK);
    assert_eq!(pos.maturity_height, TEST_TIMELOCK - 4_320);
}

#[test]
fn deposit_event_carries_the_maturity() {
    use crate::events::DepositEvent;
    use soroban_sdk::Event as _;

    let s = setup();
    let outpoint = do_deposit(&s);
    let expected = DepositEvent {
        txid: outpoint.txid,
        btc_satoshis: 500_000,
        timelock_height: TEST_TIMELOCK,
        vout: 0,
        maturity_height: TEST_MATURITY,
    };
    // `ladder_stored` follows it.
    let events = pool_events(&s);
    assert_eq!(events.len(), 2);
    assert_eq!(events[0], expected.to_xdr(&s.env, &s.client.address));
}

/// A timelock lower than the margin, possible on a short chain, matures at
/// zero instead of trapping the deposit.
#[test]
fn deposit_with_a_timelock_below_the_margin_matures_at_zero() {
    let s = setup();
    spv_mock(&s).set_block(&100);
    let outpoint = deposit_with_timelock(&s, 4_319);
    assert_eq!(s.client.get_position(&outpoint).unwrap().maturity_height, 0);
}

#[test]
fn borrow_one_block_before_maturity_succeeds() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    spv_mock(&s).set_tip(&(TEST_MATURITY - 1));
    assert_eq!(try_borrow(&s, &outpoint, 1_000_000_000), Ok(()));
    let pos = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.usdc_debt, 1_000_000_000);
    assert_eq!(pos.maturity_height, TEST_MATURITY);
}

#[test]
fn borrow_at_maturity_is_refused() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    let usdc = TokenClient::new(&s.env, &s.usdc);
    let pool_before = usdc.balance(&s.client.address);
    spv_mock(&s).set_tip(&TEST_MATURITY);
    assert_eq!(
        try_borrow(&s, &outpoint, 1_000_000_000),
        Err(WritzLendError::TimelockTooSoon)
    );
    assert_eq!(usdc.balance(&s.client.address), pool_before);
    assert_eq!(usdc.balance(&s.depositor), 0);
    assert_eq!(s.client.get_position(&outpoint).unwrap().usdc_debt, 0);
}

/// A tip past H is refused, without underflow.
#[test]
fn borrow_after_maturity_is_refused() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    spv_mock(&s).set_tip(&(TEST_TIMELOCK + 10));
    assert_eq!(
        try_borrow(&s, &outpoint, 1_000_000_000),
        Err(WritzLendError::TimelockTooSoon)
    );
}

/// The rule applies to every borrow, so an existing loan cannot be topped up
/// once it is due.
#[test]
fn top_up_at_maturity_is_refused() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    assert_eq!(try_borrow(&s, &outpoint, 500_000_000), Ok(()));
    spv_mock(&s).set_tip(&TEST_MATURITY);
    assert_eq!(
        try_borrow(&s, &outpoint, 500_000_000),
        Err(WritzLendError::TimelockTooSoon)
    );
    assert_eq!(s.client.get_position(&outpoint).unwrap().usdc_debt, 500_000_000);
}

/// H 1,008 blocks above the deposit block, the nearest a deposit may choose:
/// the maturity is already behind the tip, so the position opens, never
/// borrows, and its depositor closes it with a zero `repay`.
#[test]
fn deposit_with_maturity_already_reached_is_accepted_but_cannot_borrow() {
    let s = setup();
    s.client.supply_usdc(&s.supplier, &10_000_000_000_i128);
    let timelock = MOCK_BLOCK_HEIGHT + 1_008;
    let outpoint = deposit_with_timelock(&s, timelock);
    let pos = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.status, PositionStatus::Active);
    assert_eq!(pos.maturity_height, timelock - 4_320);
    assert_eq!(
        try_borrow(&s, &outpoint, 1),
        Err(WritzLendError::TimelockTooSoon)
    );

    s.client.repay(&s.depositor, &outpoint, &0_i128);
    assert_eq!(
        s.client.get_position(&outpoint).unwrap().status,
        PositionStatus::Closed
    );
}

#[test]
fn borrow_fails_closed_without_a_bitcoin_tip() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    spv_mock(&s).clear_tip();
    assert_eq!(
        try_borrow(&s, &outpoint, 1_000_000_000),
        Err(WritzLendError::StaleBitcoinTip)
    );
}

/// A tip header exactly `max_tip_age` old is accepted; one second older is
/// not, even though the tip changed in this very ledger.
#[test]
fn borrow_fails_closed_on_a_stale_bitcoin_tip() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.env.ledger().set_timestamp(1_800_000_000);
    spv_mock(&s).set_hdr_age(&(6 * 60 * 60 + 1));
    assert_eq!(
        try_borrow(&s, &outpoint, 1_000_000_000),
        Err(WritzLendError::StaleBitcoinTip)
    );
    spv_mock(&s).set_hdr_age(&(6 * 60 * 60));
    assert_eq!(try_borrow(&s, &outpoint, 1_000_000_000), Ok(()));
}

/// A tip that last changed exactly `max_tip_age` of ledger time ago is
/// accepted; one second more is refused with its own error, although the
/// tip's header time is the current ledger time.
#[test]
fn borrow_fails_closed_when_the_tip_stops_changing() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.env.ledger().set_timestamp(1_800_000_000);
    spv_mock(&s).set_upd_age(&(6 * 60 * 60 + 1));
    assert_eq!(
        try_borrow(&s, &outpoint, 1_000_000_000),
        Err(WritzLendError::BitcoinTipNotUpdated)
    );
    spv_mock(&s).set_upd_age(&(6 * 60 * 60));
    assert_eq!(try_borrow(&s, &outpoint, 1_000_000_000), Ok(()));
}

/// The ledger-time rule follows `set_max_tip_age`.
#[test]
fn tip_update_age_follows_max_tip_age() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.env.ledger().set_timestamp(1_800_000_000);
    s.client.set_max_tip_age(&s.admin, &3_600);
    spv_mock(&s).set_upd_age(&3_601);
    assert_eq!(
        try_borrow(&s, &outpoint, 1_000_000_000),
        Err(WritzLendError::BitcoinTipNotUpdated)
    );
    spv_mock(&s).set_upd_age(&3_600);
    assert_eq!(try_borrow(&s, &outpoint, 1_000_000_000), Ok(()));
}

/// A tip stale by both clocks, or missing, never stops a borrower from
/// repaying, a lender from withdrawing or the release from being published.
#[test]
fn exits_succeed_on_a_stale_tip() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_000_000_000_i128);
    s.env.ledger().set_timestamp(1_800_000_000);
    spv_mock(&s).set_hdr_age(&(48 * 60 * 60));
    spv_mock(&s).set_upd_age(&(48 * 60 * 60));
    assert_eq!(
        try_borrow(&s, &outpoint, 1),
        Err(WritzLendError::StaleBitcoinTip)
    );

    let debt = s.client.get_position(&outpoint).unwrap().usdc_debt;
    s.client.repay(&s.depositor, &outpoint, &debt);
    assert_eq!(
        s.client.get_position(&outpoint).unwrap().status,
        PositionStatus::Closed
    );
    let psbt = Bytes::from_slice(&s.env, b"release");
    s.client.publish_release_psbt(&s.relayer, &outpoint, &psbt);
    assert_eq!(s.client.get_release_psbt(&outpoint), Some(psbt));

    spv_mock(&s).clear_tip();
    s.client.withdraw_supply(&s.supplier, &1_000_000_000_i128);
}

/// Liquidation keeps the header-time rule only: a tip that stopped changing
/// does not block it.
#[test]
fn liquidation_ignores_the_tip_update_time() {
    let s = setup();
    let outpoint = undercollateralized_position(&s);
    spv_mock(&s).set_upd_age(&(48 * 60 * 60));
    assert_eq!(try_liquidate(&s, &outpoint), Ok(()));
}

/// Liquidation is accepted with exactly 288 blocks left before H.
#[test]
fn liquidation_at_the_cutoff_succeeds() {
    let s = setup();
    let outpoint = undercollateralized_position(&s);
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 288));
    assert_eq!(try_liquidate(&s, &outpoint), Ok(()));
    assert_eq!(
        s.client.get_position(&outpoint).unwrap().status,
        PositionStatus::Liquidating
    );
}

/// With 287 blocks left the borrower's exit is too close: refused, and the
/// position and the keeper's USDC are untouched.
#[test]
fn liquidation_past_the_cutoff_fails() {
    let s = setup();
    let outpoint = undercollateralized_position(&s);
    let keeper_before = TokenClient::new(&s.env, &s.usdc).balance(&s.keeper);
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 287));
    assert_eq!(
        try_liquidate(&s, &outpoint),
        Err(WritzLendError::LiquidationWindowClosed)
    );
    assert_eq!(
        s.client.get_position(&outpoint).unwrap().status,
        PositionStatus::Active
    );
    assert_eq!(
        TokenClient::new(&s.env, &s.usdc).balance(&s.keeper),
        keeper_before
    );
}

#[test]
fn liquidation_fails_closed_on_a_stale_or_missing_tip() {
    let s = setup();
    let outpoint = undercollateralized_position(&s);
    s.env.ledger().set_timestamp(1_800_000_000);
    spv_mock(&s).set_hdr_age(&(6 * 60 * 60 + 1));
    assert_eq!(
        try_liquidate(&s, &outpoint),
        Err(WritzLendError::StaleBitcoinTip)
    );
    spv_mock(&s).clear_tip();
    assert_eq!(
        try_liquidate(&s, &outpoint),
        Err(WritzLendError::StaleBitcoinTip)
    );
}

// ── Liquidation at maturity ──────────────────────────────────────────────────

/// 100 USDC against 300 USDC of collateral: 300% health until interest or
/// the price moves it.
fn healthy_loan(s: &Setup) -> Outpoint {
    let outpoint = setup_with_supply_and_deposit(s, 10_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_000_000_000_i128);
    outpoint
}

/// 200 USDC against 0.005 BTC priced at `usd`: 150% health at $60,000, exactly
/// 120% at $48,000.
fn loan_at_price(s: &Setup, usd: i128) -> Outpoint {
    let oracle = s.env.register(MockReflectorSettable, ());
    s.client.set_oracle(&s.admin, &oracle);
    let outpoint = setup_with_supply_and_deposit(s, 10_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &2_000_000_000_i128);
    MockReflectorSettableClient::new(&s.env, &oracle).set_usd(&usd);
    outpoint
}

/// Liquidates the pool's only loan as the keeper and checks the whole event,
/// trigger included.
fn assert_liquidated_by(s: &Setup, outpoint: &Outpoint, trigger: LiquidationTrigger) {
    use crate::events::LiquidationOpenedEvent;
    use soroban_sdk::Event as _;

    let quote = s.client.quote_liquidation(outpoint);
    let price = s.env.as_contract(&s.client.address, || {
        let config = crate::storage::get_config(&s.env).unwrap();
        crate::oracle::get_btc_price_stroops(&s.env, &config.oracle).unwrap()
    });
    let tip_height = spv_mock(s).get_tip_status().unwrap().height;
    assert_eq!(try_liquidate(s, outpoint), Ok(()));
    let expected = LiquidationOpenedEvent {
        txid: outpoint.txid.clone(),
        keeper: s.keeper.clone(),
        vout: outpoint.vout,
        trigger,
        debt: quote.debt,
        keeper_pays: quote.keeper_pays,
        price,
        rung: quote.rung,
        keeper_sats: quote.keeper_sats,
        rung_txid: quote.rung_txid,
        tip_height,
        deadline_height: tip_height + 144,
    };
    assert_eq!(last_pool_event(s), expected.to_xdr(&s.env, &s.client.address));
    let pos = stored_position(s, outpoint);
    assert_eq!((pos.status, pos.usdc_debt), (PositionStatus::Liquidating, quote.debt));
    let p = s.client.get_protocol_state();
    assert_eq!((p.total_borrowed, p.total_pending_liquidation), (0, quote.debt));
}

/// Refused a year after the last write, with interest to accrue: the stored
/// position and protocol state and the keeper's USDC are untouched.
fn assert_liquidation_refused(s: &Setup, outpoint: &Outpoint, error: WritzLendError) {
    let stored_protocol = || {
        s.env.as_contract(&s.client.address, || std::format!("{:?}", crate::storage::get_protocol(&s.env)))
    };
    let keeper_usdc = || TokenClient::new(&s.env, &s.usdc).balance(&s.keeper);
    advance(s, 6_311_520);
    let before = (stored_position(s, outpoint), stored_protocol(), keeper_usdc());
    assert_eq!(try_liquidate(s, outpoint), Err(error));
    assert_same_position(&stored_position(s, outpoint), &before.0);
    assert_eq!((stored_protocol(), keeper_usdc()), (before.1, before.2));
}

#[test]
fn unpaid_loan_is_liquidatable_at_maturity_while_healthy() {
    let s = setup();
    let outpoint = healthy_loan(&s);
    spv_mock(&s).set_tip(&TEST_MATURITY);
    assert_eq!(s.client.get_health_ratio_bp(&outpoint), 30_000);
    assert_liquidated_by(&s, &outpoint, LiquidationTrigger::Maturity);
}

#[test]
fn unpaid_loan_one_block_before_maturity_is_refused_while_healthy() {
    let s = setup();
    let outpoint = healthy_loan(&s);
    spv_mock(&s).set_tip(&(TEST_MATURITY - 1));
    assert_liquidation_refused(&s, &outpoint, WritzLendError::PositionHealthy);
}

#[test]
fn price_liquidation_below_120_percent_still_works_before_maturity() {
    let s = setup();
    let outpoint = loan_at_price(&s, 47_999);
    spv_mock(&s).set_tip(&(TEST_MATURITY - 1));
    assert_eq!(s.client.get_health_ratio_bp(&outpoint), 11_999);
    assert_liquidated_by(&s, &outpoint, LiquidationTrigger::Price);
}

#[test]
fn health_exactly_120_percent_is_refused_before_maturity() {
    let s = setup();
    let outpoint = loan_at_price(&s, 48_000);
    spv_mock(&s).set_tip(&(TEST_MATURITY - 1));
    assert_eq!(s.client.get_health_ratio_bp(&outpoint), 12_000);
    assert_eq!(try_liquidate(&s, &outpoint), Err(WritzLendError::PositionHealthy));
    assert_eq!(stored_position(&s, &outpoint).status, PositionStatus::Active);
}

#[test]
fn maturity_is_reported_when_both_triggers_hold() {
    let s = setup();
    let outpoint = loan_at_price(&s, 47_999);
    spv_mock(&s).set_tip(&TEST_MATURITY);
    assert_eq!(s.client.get_health_ratio_bp(&outpoint), 11_999);
    assert_liquidated_by(&s, &outpoint, LiquidationTrigger::Maturity);
}

#[test]
fn undrawn_position_is_not_liquidatable_at_maturity() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    spv_mock(&s).set_tip(&TEST_MATURITY);
    assert_liquidation_refused(&s, &outpoint, WritzLendError::NothingToLiquidate);
}

#[test]
fn repaid_position_is_not_liquidatable_at_maturity() {
    let s = setup();
    let outpoint = healthy_loan(&s);
    s.client.repay(&s.depositor, &outpoint, &1_000_000_000_i128);
    assert_eq!(stored_position(&s, &outpoint).status, PositionStatus::Closed);
    spv_mock(&s).set_tip(&TEST_MATURITY);
    assert_liquidation_refused(&s, &outpoint, WritzLendError::PositionNotActive);
}

#[test]
fn maturity_liquidation_works_while_paused() {
    let s = setup();
    let outpoint = healthy_loan(&s);
    s.client.set_paused(&s.admin, &true);
    spv_mock(&s).set_tip(&TEST_MATURITY);
    assert_liquidated_by(&s, &outpoint, LiquidationTrigger::Maturity);
}

#[test]
fn maturity_liquidation_is_refused_past_the_cutoff() {
    let s = setup();
    let outpoint = healthy_loan(&s);
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 287));
    assert_liquidation_refused(&s, &outpoint, WritzLendError::LiquidationWindowClosed);
}

#[test]
fn maturity_liquidation_fails_closed_on_a_stale_tip() {
    let s = setup();
    let outpoint = healthy_loan(&s);
    s.env.ledger().set_timestamp(1_800_000_000);
    spv_mock(&s).set_tip(&TEST_MATURITY);
    spv_mock(&s).set_hdr_age(&(6 * 60 * 60 + 1));
    assert_liquidation_refused(&s, &outpoint, WritzLendError::StaleBitcoinTip);
    spv_mock(&s).clear_tip();
    assert_liquidation_refused(&s, &outpoint, WritzLendError::StaleBitcoinTip);
}

#[test]
fn maturity_liquidation_fails_closed_on_a_stale_price() {
    let s = setup();
    let outpoint = healthy_loan(&s);
    s.env.ledger().set_timestamp(1_800_000_000);
    spv_mock(&s).set_tip(&TEST_MATURITY);
    s.client.set_oracle(&s.admin, &s.env.register(MockReflectorStale, ()));
    assert_liquidation_refused(&s, &outpoint, WritzLendError::OraclePriceStale);
    s.client.set_oracle(&s.admin, &s.env.register(MockReflectorNoPrice, ()));
    assert_liquidation_refused(&s, &outpoint, WritzLendError::OraclePriceUnavailable);
}

/// The time rules never stop a borrower from repaying.
#[test]
fn repay_is_allowed_past_the_cutoff() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_000_000_000_i128);
    spv_mock(&s).set_tip(&TEST_TIMELOCK);
    let debt = s.client.get_position(&outpoint).unwrap().usdc_debt;
    s.client.repay(&s.depositor, &outpoint, &debt);
    assert_eq!(
        s.client.get_position(&outpoint).unwrap().status,
        PositionStatus::Closed
    );
}

#[test]
fn borrow_timelock_margin_can_be_raised_but_not_lowered() {
    let s = setup();
    assert_eq!(
        s.client.try_set_borrow_timelock_margin(&s.admin, &4_319),
        Err(Ok(WritzLendError::InvalidTimelockParams)),
    );
    assert_eq!(
        s.client.try_set_borrow_timelock_margin(&s.admin, &105_001),
        Err(Ok(WritzLendError::InvalidTimelockParams)),
    );
    assert_eq!(
        s.client
            .try_set_borrow_timelock_margin(&s.depositor, &5_000),
        Err(Ok(WritzLendError::Unauthorized)),
    );
    s.client.set_borrow_timelock_margin(&s.admin, &5_000);
    assert_eq!(s.client.get_borrow_timelock_margin(), 5_000);
}

/// A new margin applies to later deposits only: each position borrows up to
/// the maturity it was created with.
#[test]
fn raising_the_margin_does_not_move_an_existing_maturity() {
    let s = setup();
    let existing = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.set_borrow_timelock_margin(&s.admin, &5_000);
    let later = deposit_as(&s, &BytesN::from_array(&s.env, &[0xa1; 32]));
    assert_eq!(s.client.get_position(&existing).unwrap().maturity_height, TEST_TIMELOCK - 4_320);
    assert_eq!(s.client.get_position(&later).unwrap().maturity_height, TEST_TIMELOCK - 5_000);

    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 5_000));
    assert_eq!(
        try_borrow(&s, &later, 1_000_000_000),
        Err(WritzLendError::TimelockTooSoon)
    );
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 4_321));
    assert_eq!(try_borrow(&s, &existing, 1_000_000_000), Ok(()));
    assert_eq!(s.client.get_position(&existing).unwrap().maturity_height, TEST_TIMELOCK - 4_320);
}

#[test]
fn max_tip_age_bounds() {
    let s = setup();
    for (secs, ok) in [
        (3_599u64, false),
        (3_600, true),
        (172_800, true),
        (172_801, false),
    ] {
        let r = s.client.try_set_max_tip_age(&s.admin, &secs);
        if ok {
            assert_eq!(r, Ok(Ok(())), "{} must be accepted", secs);
            assert_eq!(s.client.get_max_tip_age(), secs);
        } else {
            assert_eq!(
                r,
                Err(Ok(WritzLendError::InvalidTimelockParams)),
                "{}",
                secs
            );
        }
    }
    assert_eq!(
        s.client.try_set_max_tip_age(&s.depositor, &3_600),
        Err(Ok(WritzLendError::Unauthorized)),
    );
}

// ── Distinct keys ────────────────────────────────────────────────────────────

/// A deposit whose user key is the protocol key is refused before anything
/// else is checked: the holder of that key could complete the cooperative
/// path alone.
#[test]
fn deposit_rejects_user_key_equal_to_the_protocol_key() {
    let s = setup();
    let key = real_user_pubkey(&s.env);
    let pool = s.env.register(
        WritzLendContract,
        (
            s.admin.clone(),
            s.spv.clone(),
            s.usdc.clone(),
            s.oracle.clone(),
            s.keeper.clone(),
            fake_keeper_script(&s.env),
            s.relayer.clone(),
            key.clone(),
            MAINNET_MIN_CONFIRMATIONS,
            MAINNET_MIN_DEPOSIT_SATS,
            MAINNET_ENTRY_TTL,
        ),
    );
    let client = WritzLendContractClient::new(&s.env, &pool);
    let spk = spv_types::script::p2wsh_script_pubkey(&s.env, &key, &key, TEST_TIMELOCK);
    let raw_tx = Bytes::from_slice(&s.env, &build_deposit_tx(500_000, &spk));
    let sig = sign_with(
        &s.env,
        &user_signing_key(),
        &pool,
        &s.depositor,
        &mock_txid(&s.env),
    );

    assert_eq!(
        client.try_deposit(
            &s.depositor,
            &fake_block_hash(&s.env),
            &fake_proof(&s.env),
            &0u32,
            &raw_tx,
            &spk,
            &TEST_TIMELOCK,
            &key,
            &sig,
            &payout_spk(&s.env),
            &deposit_ladder(&s, &raw_tx),
        ),
        Err(Ok(WritzLendError::UserKeyIsProtocolKey)),
    );
}

/// The same deposit under a distinct protocol key goes through.
#[test]
fn deposit_accepts_a_user_key_distinct_from_the_protocol_key() {
    let s = setup();
    assert_ne!(fake_user_pubkey(&s.env), fake_protocol_pubkey(&s.env));
    assert!(try_deposit_with(&s, &s.spk, TEST_TIMELOCK, &fake_user_pubkey(&s.env)).is_ok());
}

// ── Supply and withdraw events carry the scaled amount and index (#257) ──────

/// The last event this pool published. The test environment keeps only the
/// events of the most recent invocation, so read it before any other call.
fn last_pool_event(s: &Setup) -> soroban_sdk::xdr::ContractEvent {
    pool_events(s).last().unwrap().clone()
}

/// Every event this pool published in the most recent invocation, in order.
fn pool_events(s: &Setup) -> std::vec::Vec<soroban_sdk::xdr::ContractEvent> {
    use soroban_sdk::testutils::Events as _;
    s.env.events().all().filter_by_contract(&s.client.address).events().to_vec()
}

/// The supplier's stored scaled balance, read from storage rather than through
/// `get_supply_balance`, which returns its value at the current index.
fn stored_scaled(s: &Setup, lender: &Address) -> i128 {
    s.env.as_contract(&s.client.address, || {
        crate::storage::get_supply_balance(&s.env, lender, crate::storage::entry_ttl(&s.env))
    })
}

/// Reads one i128 field of an event's data map, as an indexer would.
fn event_i128(event: &soroban_sdk::xdr::ContractEvent, field: &str) -> i128 {
    use soroban_sdk::xdr::{ContractEventBody, ScVal};
    let ContractEventBody::V0(body) = &event.body;
    let ScVal::Map(Some(map)) = &body.data else { panic!("event data is not a map") };
    let entry = map
        .iter()
        .find(|e| matches!(&e.key, ScVal::Symbol(sym) if sym.to_utf8_string_lossy() == field))
        .unwrap_or_else(|| panic!("event has no field {field}"));
    let ScVal::I128(parts) = &entry.val else { panic!("{field} is not an i128") };
    ((parts.hi as i128) << 64) | parts.lo as i128
}

#[test]
fn the_supply_event_carries_every_field() {
    use crate::events::SupplyEvent;
    use soroban_sdk::Event as _;

    let s = setup();
    let amount = 1_000_000_000_i128;
    s.client.supply_usdc(&s.supplier, &amount);

    let expected = SupplyEvent {
        supplier: s.supplier.clone(),
        usdc_amount: amount,
        scaled_amount: amount,
        supply_index: crate::rates::INDEX_ONE,
        total_supply_assets: amount,
    };
    assert_eq!(last_pool_event(&s), expected.to_xdr(&s.env, &s.client.address));
    assert_eq!(stored_scaled(&s, &s.supplier), amount);
}

#[test]
fn the_supply_event_scales_at_the_index_after_accrual() {
    use crate::events::SupplyEvent;
    use soroban_sdk::Event as _;

    let (s, _) = lender_year_fully_repaid();
    let late = s.depositor.clone();
    let amount = 1_000_000_000_i128;
    StellarAssetClient::new(&s.env, &s.usdc).mint(&late, &amount);
    s.client.supply_usdc(&late, &amount);
    let event = last_pool_event(&s);

    let p = s.client.get_protocol_state();
    assert!(p.supply_index > crate::rates::INDEX_ONE);
    let scaled = amount * crate::rates::INDEX_ONE / p.supply_index;
    let expected = SupplyEvent {
        supplier: late.clone(),
        usdc_amount: amount,
        scaled_amount: scaled,
        supply_index: p.supply_index,
        total_supply_assets: crate::rates::total_supply_assets(&p, p.supply_index),
    };
    assert_eq!(event, expected.to_xdr(&s.env, &s.client.address));
    assert_eq!(stored_scaled(&s, &late), scaled);
}

#[test]
fn the_withdraw_event_carries_the_burned_units_on_a_partial_withdraw() {
    use crate::events::WithdrawEvent;
    use soroban_sdk::Event as _;

    let (s, _) = lender_year_fully_repaid();
    let before = stored_scaled(&s, &s.supplier);
    let amount = 1_000_000_000_i128;
    s.client.withdraw_supply(&s.supplier, &amount);
    let event = last_pool_event(&s);

    let p = s.client.get_protocol_state();
    let burned = before - stored_scaled(&s, &s.supplier);
    // Rounded up, in the pool's favour.
    let ceil = (amount * crate::rates::INDEX_ONE + p.supply_index - 1) / p.supply_index;
    assert_eq!(burned, ceil);
    let expected = WithdrawEvent {
        supplier: s.supplier.clone(),
        usdc_amount: amount,
        scaled_amount: burned,
        supply_index: p.supply_index,
        total_supply_assets: crate::rates::total_supply_assets(&p, p.supply_index),
    };
    assert_eq!(event, expected.to_xdr(&s.env, &s.client.address));
}

#[test]
fn the_withdraw_event_burns_the_whole_balance_on_a_full_withdraw() {
    use crate::events::WithdrawEvent;
    use soroban_sdk::Event as _;

    let (s, _) = lender_year_fully_repaid();
    let before = stored_scaled(&s, &s.supplier);
    let value = s.client.get_supply_balance(&s.supplier);
    s.client.withdraw_supply(&s.supplier, &value);
    let event = last_pool_event(&s);

    let p = s.client.get_protocol_state();
    assert_eq!(stored_scaled(&s, &s.supplier), 0);
    let expected = WithdrawEvent {
        supplier: s.supplier.clone(),
        usdc_amount: value,
        scaled_amount: before,
        supply_index: p.supply_index,
        total_supply_assets: crate::rates::total_supply_assets(&p, p.supply_index),
    };
    assert_eq!(event, expected.to_xdr(&s.env, &s.client.address));
}

#[test]
fn summing_scaled_amounts_from_events_rebuilds_every_stored_balance() {
    let s = setup();
    let other = Address::generate(&s.env);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&other, &10_000_000_000_i128);
    let outpoint = setup_with_supply_and_deposit(&s, 2_654_000_000_i128);
    let mut from_events = [s.client.get_supply_balance(&s.supplier), 0_i128];
    s.client.borrow(&s.depositor, &outpoint, &1_990_000_000_i128);

    // Supplies and withdrawals at different indexes, each scaled differently.
    let steps: [(usize, bool, i128); 6] = [
        (1, true, 1_234_567_891),
        (0, false, 333_333_333),
        (1, true, 77_777_777),
        (0, true, 500_000_001),
        (1, false, 999_999_999),
        (0, false, 1),
    ];
    for (i, (who, supply, amount)) in steps.iter().enumerate() {
        s.env.ledger().set_sequence_number(1_000 + (i as u32 + 1) * YEAR / 8);
        let lender = if *who == 0 { &s.supplier } else { &other };
        if *supply {
            s.client.supply_usdc(lender, amount);
        } else {
            s.client.withdraw_supply(lender, amount);
        }
        let event = last_pool_event(&s);
        assert_eq!(event_i128(&event, "usdc_amount"), *amount);
        assert_eq!(event_i128(&event, "supply_index"), s.client.get_protocol_state().supply_index);
        let scaled = event_i128(&event, "scaled_amount");
        from_events[*who] += if *supply { scaled } else { -scaled };
    }

    assert!(s.client.get_protocol_state().supply_index > crate::rates::INDEX_ONE);
    assert_eq!(from_events[0], stored_scaled(&s, &s.supplier));
    assert_eq!(from_events[1], stored_scaled(&s, &other));
    assert_eq!(from_events[0] + from_events[1], s.client.get_protocol_state().total_scaled_supply);
}

// ── Views projected to the current ledger (#256) ──────────────────────────────

/// 265.4 USDC supplied, 199 borrowed (75% utilization), at ledger 1,000.
fn pool_with_debt() -> (Setup, Outpoint) {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 2_654_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &1_990_000_000_i128);
    (s, outpoint)
}

#[test]
fn the_supply_balance_grows_between_writes_while_anything_is_borrowed() {
    let (s, _) = pool_with_debt();
    let stored_at = s.client.get_protocol_state().index_ledger;

    let mut last = s.client.get_supply_balance(&s.supplier);
    for step in [1_u32, 10, 1_000, 100_000, YEAR] {
        s.env.ledger().set_sequence_number(stored_at + step);
        let now = s.client.get_supply_balance(&s.supplier);
        assert!(now > last, "balance {now} did not grow past {last} at +{step} ledgers");
        last = now;
    }
    // Nothing was written: the stored state still dates from the borrow.
    assert_eq!(s.client.get_protocol_state().index_ledger, stored_at);
}

#[test]
fn the_supply_balance_stays_flat_with_nothing_borrowed() {
    let s = setup();
    s.client.supply_usdc(&s.supplier, &1_000_000_000_i128);
    let before = s.client.get_supply_balance(&s.supplier);
    s.env.ledger().set_sequence_number(1_000 + YEAR);
    assert_eq!(s.client.get_supply_balance(&s.supplier), before);
}

#[test]
fn the_projected_balance_equals_what_the_next_write_computes_in_the_same_ledger() {
    let (s, _) = pool_with_debt();
    s.env.ledger().set_sequence_number(1_000 + YEAR / 3);
    let viewed = s.client.get_supply_balance(&s.supplier);

    // Any write accrues: another lender supplying in the same ledger.
    let other = Address::generate(&s.env);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&other, &1_000_000_i128);
    s.client.supply_usdc(&other, &1_000_000_i128);

    let p = s.client.get_protocol_state();
    assert_eq!(p.index_ledger, 1_000 + YEAR / 3);
    assert_eq!(viewed, stored_scaled(&s, &s.supplier) * p.supply_index / crate::rates::INDEX_ONE);
    assert_eq!(s.client.get_supply_balance(&s.supplier), viewed);
}

#[test]
fn the_rates_are_read_on_projected_totals() {
    let (s, _) = pool_with_debt();
    let ledger = 1_000 + YEAR;
    s.env.ledger().set_sequence_number(ledger);

    let stored = s.client.get_protocol_state();
    let (_, supply_index, total_borrowed, _) = crate::rates::project(&stored, ledger);
    let assets = crate::rates::total_supply_assets(&stored, supply_index);
    let borrow = crate::rates::borrow_rate_bp(total_borrowed, assets);
    assert_eq!(s.client.get_borrow_rate_bp(), borrow);
    assert_eq!(s.client.get_supply_rate_bp(), crate::rates::supply_rate_bp(borrow, total_borrowed, assets));
    assert!(s.client.get_supply_rate_bp() > 0);
}

#[test]
fn the_new_views_match_the_stored_state_right_after_a_write() {
    let (s, _) = pool_with_debt();
    s.env.ledger().set_sequence_number(1_000 + YEAR / 2);
    let pos = s.client.get_supply_position(&s.supplier);
    let (supply_index, borrow_index, totals) =
        (s.client.get_supply_index(), s.client.get_borrow_index(), s.client.get_pool_totals());

    let other = Address::generate(&s.env);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&other, &1_000_000_i128);
    s.client.supply_usdc(&other, &1_000_000_i128);
    let p = s.client.get_protocol_state();

    // The views had projected exactly what this write stored.
    assert_eq!(supply_index, p.supply_index);
    assert_eq!(borrow_index, p.borrow_index);
    assert_eq!(pos.scaled, stored_scaled(&s, &s.supplier));
    assert_eq!(pos.value, pos.scaled * p.supply_index / crate::rates::INDEX_ONE);
    assert_eq!(totals.total_borrowed, p.total_borrowed);
    assert_eq!(totals.reserve_usdc, p.reserve_usdc);
    // The write added 0.1 USDC of supply at the same index, give or take a
    // stroop of rounding.
    let after = s.client.get_pool_totals();
    assert!((after.total_supply_assets - totals.total_supply_assets - 1_000_000).abs() <= 1);
}

#[test]
fn the_new_views_project_without_writing() {
    let (s, _) = pool_with_debt();
    let stored = s.client.get_protocol_state();
    s.env.ledger().set_sequence_number(1_000 + YEAR);

    assert!(s.client.get_supply_index() > stored.supply_index);
    assert!(s.client.get_borrow_index() > stored.borrow_index);
    let t = s.client.get_pool_totals();
    assert!(t.total_borrowed > stored.total_borrowed);
    assert!(t.reserve_usdc > stored.reserve_usdc);
    assert_eq!(t.available, t.total_supply_assets - t.total_borrowed);
    let pos = s.client.get_supply_position(&s.supplier);
    assert_eq!(pos.value, s.client.get_supply_balance(&s.supplier));

    assert_eq!(s.client.get_protocol_state().index_ledger, stored.index_ledger);
}

#[test]
fn an_unknown_lender_has_an_empty_position_and_an_empty_pool_has_zero_totals() {
    let s = setup();
    let nobody = Address::generate(&s.env);
    assert_eq!(s.client.get_supply_position(&nobody), crate::types::SupplyPosition { scaled: 0, value: 0 });
    let t = s.client.get_pool_totals();
    assert_eq!((t.total_supply_assets, t.total_borrowed, t.reserve_usdc, t.available), (0, 0, 0, 0));
    assert_eq!(s.client.get_supply_index(), crate::rates::INDEX_ONE);
    assert_eq!(s.client.get_borrow_index(), crate::rates::INDEX_ONE);
}

/// Prints each view's CPU instructions and ledger reads for the PR record
/// (`cargo test -p writz-lend view_costs -- --nocapture`).
#[test]
fn view_costs() {
    let (s, _) = pool_with_debt();
    s.env.ledger().set_sequence_number(1_000 + YEAR);
    let measure = |name: &str, call: &dyn Fn()| {
        s.env.cost_estimate().budget().reset_default();
        call();
        let cpu = s.env.cost_estimate().budget().cpu_instruction_cost();
        let reads = s.env.cost_estimate().resources().disk_read_entries
            + s.env.cost_estimate().resources().memory_read_entries;
        std::println!("{name:<22} cpu {cpu:>9}  ledger reads {reads}");
    };
    measure("get_supply_balance", &|| { s.client.get_supply_balance(&s.supplier); });
    measure("get_supply_position", &|| { s.client.get_supply_position(&s.supplier); });
    measure("get_supply_index", &|| { s.client.get_supply_index(); });
    measure("get_borrow_index", &|| { s.client.get_borrow_index(); });
    measure("get_pool_totals", &|| { s.client.get_pool_totals(); });
    measure("get_supply_rate_bp", &|| { s.client.get_supply_rate_bp(); });
    measure("get_borrow_rate_bp", &|| { s.client.get_borrow_rate_bp(); });
}

#[test]
fn one_test_can_hold_several_positions() {
    let s = setup();
    s.client.supply_usdc(&s.supplier, &10_000_000_000_i128);
    let a = deposit_as(&s, &BytesN::from_array(&s.env, &[1u8; 32]));
    let b = deposit_as(&s, &BytesN::from_array(&s.env, &[2u8; 32]));
    assert_ne!(a, b);
    s.client.borrow(&s.depositor, &a, &100_000_000_i128);
    s.client.borrow(&s.depositor, &b, &200_000_000_i128);
    assert_eq!(s.client.get_protocol_state().total_borrowed, 300_000_000);
}

// ── Lender yield invariants, property test (#258) ─────────────────────────────
//
// Random sequences of supply, partial and full withdraw, borrow, partial and
// full repay, liquidation at any price, co-signature, settlement, refund,
// overshoot and keeper refund claims, ledger advances and Bitcoin tip advances, over 1 to 5 lenders and 1 to 3 positions.
// After a tip advance every position it put in default is written off at once,
// as a prompt keeper would. After every call, six
// invariants must hold; a call the contract rejects must leave them holding
// too. Fixed seeds, so a failure names its sequence.

/// Sequences run by default; each has 1 to `MAX_OPS` operations. Every call
/// runs on the real contract in the Soroban test host (about 2.5 ms per call
/// unoptimized), so the default keeps CI under a minute. The full run is
/// `WRITZ_LEND_INVARIANT_SEQUENCES=2000 cargo test --release -p writz-lend lender_yield_invariants`.
const DEFAULT_INVARIANT_SEQUENCES: u64 = 120;
const MAX_OPS: u64 = 200;
/// USDC has 7 decimals.
const STROOPS_PER_USDC: u64 = 10_000_000;

fn invariant_sequences() -> u64 {
    std::env::var("WRITZ_LEND_INVARIANT_SEQUENCES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(DEFAULT_INVARIANT_SEQUENCES)
}

/// Deterministic 64-bit LCG, as in `rates.rs`, so cases reproduce without a dev-dependency.
struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0 >> 11
    }
    /// A value in [lo, hi].
    fn range(&mut self, lo: u64, hi: u64) -> u64 {
        lo + self.next() % (hi - lo + 1)
    }
}

/// What the test knows about one lender, to bound what they may withdraw.
struct LenderBook {
    addr: Address,
    supplied: i128,
    withdrawn: i128,
    /// Interest owed to them, times 1e18: scaled balance times each index step.
    earned_e18: i128,
    scaled: i128,
}

/// The pool as of the current ledger: the stored state projected with
/// `rates::project`, the same function the views and every write use. Reading
/// the stored state once per operation keeps 2,000 sequences fast.
struct Projection {
    stored: ProtocolStateT,
    borrow_index: i128,
    supply_index: i128,
    total_borrowed: i128,
    reserve: i128,
}

type ProtocolStateT = crate::types::ProtocolState;

impl Projection {
    /// The stored state with the projected indexes and totals written in.
    fn stored_projected(&self) -> ProtocolStateT {
        let mut state = self.stored.clone();
        state.supply_index = self.supply_index;
        state.borrow_index = self.borrow_index;
        state.total_borrowed = self.total_borrowed;
        state.reserve_usdc = self.reserve;
        state
    }
}

fn projection(s: &Setup) -> Projection {
    let stored = s.client.get_protocol_state();
    let (borrow_index, supply_index, total_borrowed, reserve) =
        crate::rates::project(&stored, s.env.ledger().sequence());
    Projection { stored, borrow_index, supply_index, total_borrowed, reserve }
}

struct Pool<'a> {
    s: &'a Setup,
    lenders: std::vec::Vec<LenderBook>,
    positions: std::vec::Vec<Outpoint>,
    /// Indexes at the last look, for monotonicity and lender interest.
    supply_index: i128,
    borrow_index: i128,
    ops: i128,
    /// The mock `bitcoin-spv` tip height.
    tip: u32,
    /// Losses of the last operation, a write-off or a settlement with a
    /// shortfall: the supply index the first one started from and the last one
    /// left, and what the reserve absorbed.
    lost: Option<(i128, i128)>,
    from_reserve: i128,
    /// Write-offs accepted, and how many took from the lenders, over the run.
    write_offs: u64,
    lender_losses: u64,
    oracle: Address,
    /// Settlements accepted, over the run.
    settled: Settled,
}

#[derive(Debug, Default)]
struct Settled {
    overshoot_paid: u64,
    overshoot_claimed: u64,
    refund_paid: u64,
    refund_unpaid: u64,
    refund_claimed: u64,
    /// Refunds past the deadline refused because the rung was co-signed.
    refund_barred: u64,
    shortfall: u64,
    /// Shortfalls the reserve did not cover.
    lender_losses: u64,
}

impl Pool<'_> {
    /// Credits each lender the interest of the index step since the last
    /// look, at the scaled balance they held over it.
    fn observe(&mut self, seq: u64) -> Projection {
        let p = projection(self.s);
        // 3. Monotone indexes, except that a loss lowers the supply index,
        // from exactly where it stood to exactly where the loss left it.
        match self.lost.take() {
            Some((from, to)) => {
                assert_eq!(from, self.supply_index, "seq {seq}: a loss started from another supply index");
                assert_eq!(p.supply_index, to, "seq {seq}: supply index is not the one the loss left");
            }
            None => assert!(p.supply_index >= self.supply_index, "seq {seq}: supply index fell {} -> {}", self.supply_index, p.supply_index),
        }
        assert!(p.borrow_index >= self.borrow_index, "seq {seq}: borrow index fell {} -> {}", self.borrow_index, p.borrow_index);
        for l in self.lenders.iter_mut() {
            l.earned_e18 += l.scaled * (p.supply_index - self.supply_index);
        }
        self.supply_index = p.supply_index;
        self.borrow_index = p.borrow_index;
        p
    }

    /// Invariants 1, 2 and 4. Every broken one is reported, not just the first.
    fn check(&self, seq: u64, p: &Projection) {
        let mut broken = std::vec::Vec::new();
        let assets = crate::rates::total_supply_assets(&p.stored, p.supply_index);

        // 1. Claims never exceed assets. A lender's claim is what
        // get_supply_balance returns: floor(scaled * supply_index / 1e18).
        let claims: i128 = self.lenders.iter().map(|l| l.scaled * p.supply_index / crate::rates::INDEX_ONE).sum();
        if claims > assets {
            broken.push(std::format!("1: claims {claims} > assets {assets}"));
        }

        // 2. Solvency, with what is held for open escrows, unpaid depositors
        // and an unpaid keeper.
        let held = TokenClient::new(&self.s.env, &self.s.usdc).balance(&self.s.client.address);
        let escrows: std::vec::Vec<_> = self.positions.iter().filter_map(|t| self.s.client.get_escrow(t)).collect();
        let open = |field: fn(&crate::types::Escrow) -> i128| -> i128 {
            escrows.iter().filter(|e| e.status == crate::types::EscrowStatus::Open).map(field).sum()
        };
        let pending = p.stored.total_pending_liquidation;
        if pending != open(|e| e.debt) {
            broken.push(std::format!("2: pending {pending} is not the debt of the open escrows"));
        }
        let keeper_due = self.s.client.get_keeper_refund_due(&self.s.keeper);
        let due: i128 = escrows.iter().map(|e| e.overshoot_due).sum::<i128>() + keeper_due;
        let owed = assets + p.reserve + open(|e| e.keeper_pays) + due
            - p.total_borrowed - pending - p.stored.unabsorbed_loss;
        if owed > held {
            broken.push(std::format!("2: owed {owed} > held {held}"));
        }
        // The liquidity offered never reaches into what is held for others.
        let available = self.s.client.get_pool_totals().available;
        let free = held - p.reserve - open(|e| e.keeper_pays) - due + p.stored.unabsorbed_loss;
        if available > free.max(0) {
            broken.push(std::format!("2: available {available} > free {free}"));
        }

        // 6. Solvency counting only what can still be collected: the USDC
        // held plus every debt that is not past the liquidation cutoff covers
        // every lender's claim and the reserve. Without write-offs a
        // defaulted debt keeps accruing and this fails.
        let uncollectable: i128 = self
            .positions
            .iter()
            .map(|t| self.s.client.get_position(t).unwrap())
            .filter(|pos| pos.status == PositionStatus::Active && pos.timelock_height < self.tip + 288)
            .map(|pos| pos.usdc_debt)
            .sum();
        let collectable = p.total_borrowed - uncollectable;
        // The lenders' and the reserve's part of the USDC held. An open
        // escrow's shortfall is a loss they have not taken yet.
        let theirs = held - due - open(|e| e.overshoot);
        if theirs + collectable + open(|e| e.shortfall) < claims + p.reserve {
            broken.push(std::format!("6: held {theirs} + collectable {collectable} < claims {claims} + reserve {}", p.reserve));
        }

        // 4. No lender over-withdraws: the USDC they received is at most what
        // they put in plus their share of the interest, less their share of
        // any write-off, give or take a stroop of rounding per operation.
        for l in self.lenders.iter() {
            let bound = l.supplied + l.earned_e18 / crate::rates::INDEX_ONE + self.ops;
            if l.withdrawn > bound {
                broken.push(std::format!("4: lender received {} > supplied + interest {bound}", l.withdrawn));
            }
        }

        assert!(broken.is_empty(), "seq {seq}: invariants broken: {}", broken.join("; "));
    }

    fn refresh_scaled(&mut self) {
        for l in self.lenders.iter_mut() {
            l.scaled = stored_scaled(self.s, &l.addr);
        }
    }
}

/// Writes off every position in default.
fn write_off_defaults(pool: &mut Pool) {
    let s = pool.s;
    for outpoint in pool.positions.clone() {
        let before = s.client.get_supply_index();
        if s.client.try_write_off(&outpoint).is_ok() {
            let event = last_pool_event(s);
            assert_eq!(event_i128(&event, "supply_index_before"), before);
            let from = pool.lost.map_or(before, |(from, _)| from);
            pool.lost = Some((from, event_i128(&event, "supply_index_after")));
            pool.from_reserve += event_i128(&event, "from_reserve");
            pool.write_offs += 1;
            if event_i128(&event, "from_lenders") > 0 {
                pool.lender_losses += 1;
            }
        }
    }
}

/// Runs one generated operation. Returns whether the contract accepted it.
fn run_op(pool: &mut Pool, p: &Projection, rng: &mut Lcg) -> bool {
    let s = pool.s;
    if rng.range(0, 19) == 0 {
        // The Bitcoin tip advances; every position now in default is
        // written off in the same ledger.
        pool.tip += rng.range(0, 3_000) as u32;
        spv_mock(s).set_tip(&pool.tip);
        write_off_defaults(pool);
        return true;
    }
    match rng.range(0, 12) {
        8 => {
            // Liquidated at a price of the moment, which borrowing does not see.
            let outpoint = pool.positions[rng.range(0, pool.positions.len() as u64 - 1) as usize].clone();
            let oracle = MockReflectorSettableClient::new(&s.env, &pool.oracle);
            oracle.set_usd(&([500, 5_000, 20_000, 35_000, 47_000, 90_000][rng.range(0, 5) as usize]));
            let cash = pool_cash(s);
            let ok = match s.client.try_liquidate(&s.keeper, &outpoint, &(10_000 * STROOPS_PER_USDC as i128)) {
                Ok(Ok(receipt)) => {
                    assert_eq!(pool_cash(s) - cash, receipt.keeper_pays);
                    if rng.range(0, 3) == 0 {
                        cosign_selected_rung(s, &outpoint);
                    }
                    true
                }
                _ => false,
            };
            oracle.set_usd(&60_000);
            ok
        }
        9 => {
            let outpoint = pool.positions[rng.range(0, pool.positions.len() as u64 - 1) as usize].clone();
            let blocked = rng.range(0, 1) == 0;
            let usdc = StellarAssetClient::new(&s.env, &s.usdc);
            usdc.set_authorized(&s.depositor, &!blocked);
            let ok = try_settle(s, &outpoint).is_ok();
            usdc.set_authorized(&s.depositor, &true);
            if !ok {
                return false;
            }
            let escrow = s.client.get_escrow(&outpoint).unwrap();
            let index = s.client.get_supply_index();
            if escrow.shortfall > 0 {
                pool.settled.shortfall += 1;
                pool.from_reserve = p.reserve.min(escrow.shortfall);
                let from_lenders = escrow.shortfall - pool.from_reserve;
                if from_lenders > 0 {
                    pool.settled.lender_losses += 1;
                    pool.lost = Some((p.supply_index, index));
                    let assets = |at| crate::rates::total_supply_assets(&p.stored, at);
                    let lost = assets(p.supply_index) - assets(index);
                    assert!((0..=2).contains(&(lost - from_lenders)), "lenders lost {lost} of {from_lenders}");
                }
            } else if escrow.overshoot > 0 {
                pool.settled.overshoot_paid += !blocked as u64;
                assert_eq!(escrow.overshoot_due, if blocked { escrow.overshoot } else { 0 });
            }
            true
        }
        10 => {
            let outpoint = pool.positions[rng.range(0, pool.positions.len() as u64 - 1) as usize].clone();
            let (cash, paid) = (pool_cash(s), usdc_balance(s, &s.depositor));
            let due = s.client.get_escrow(&outpoint).map_or(0, |escrow| escrow.overshoot_due);
            let claimed = s.client.try_claim_overshoot(&outpoint).is_ok();
            assert_eq!(claimed, due > 0);
            assert_eq!((cash - pool_cash(s), usdc_balance(s, &s.depositor) - paid), (due, due));
            pool.settled.overshoot_claimed += claimed as u64;
            claimed
        }
        11 => {
            let outpoint = pool.positions[rng.range(0, pool.positions.len() as u64 - 1) as usize].clone();
            let Some(escrow) = s.client.get_escrow(&outpoint) else { return false };
            let cosigned = s.env.as_contract(&s.client.address, || crate::storage::has_rung_cosignature(&s.env, &outpoint));
            let blocked = rng.range(0, 1) == 0;
            let usdc = StellarAssetClient::new(&s.env, &s.usdc);
            let balances = || (pool_cash(s), usdc_balance(s, &s.keeper), s.client.get_keeper_refund_due(&s.keeper));
            let (cash, paid, due) = balances();
            usdc.set_authorized(&s.keeper, &!blocked);
            let refunded = try_refund(s, &outpoint).is_ok();
            usdc.set_authorized(&s.keeper, &true);
            let past = escrow.status == crate::types::EscrowStatus::Open && pool.tip >= escrow.deadline_height;
            assert_eq!(refunded, past && !cosigned);
            pool.settled.refund_barred += (past && cosigned) as u64;
            if !refunded {
                return false;
            }
            let (sent, owed) = if blocked { (0, escrow.keeper_pays) } else { (escrow.keeper_pays, 0) };
            assert_eq!(balances(), (cash - sent, paid + sent, due + owed));
            pool.settled.refund_paid += !blocked as u64;
            pool.settled.refund_unpaid += blocked as u64;
            assert_eq!(s.client.get_position(&outpoint).unwrap().usdc_debt, escrow.debt);
            write_off_defaults(pool);
            true
        }
        12 => {
            let (cash, paid) = (pool_cash(s), usdc_balance(s, &s.keeper));
            let due = s.client.get_keeper_refund_due(&s.keeper);
            let claimed = s.client.try_claim_keeper_refund(&s.keeper).is_ok();
            assert_eq!(claimed, due > 0);
            assert_eq!((cash - pool_cash(s), usdc_balance(s, &s.keeper) - paid), (due, due));
            assert_eq!(s.client.get_keeper_refund_due(&s.keeper), 0);
            pool.settled.refund_claimed += claimed as u64;
            claimed
        }
        0 => {
            let i = rng.range(0, pool.lenders.len() as u64 - 1) as usize;
            let amount = rng.range(1, 2_000 * STROOPS_PER_USDC) as i128;
            let ok = s.client.try_supply_usdc(&pool.lenders[i].addr, &amount).is_ok();
            if ok {
                pool.lenders[i].supplied += amount;
            }
            ok
        }
        // Partial, full, and more than the balance is worth (which must be rejected).
        k @ (1 | 2 | 6) => {
            let i = rng.range(0, pool.lenders.len() as u64 - 1) as usize;
            let value = pool.lenders[i].scaled * p.supply_index / crate::rates::INDEX_ONE;
            let amount = match k {
                1 => value * rng.range(1, 99) as i128 / 100,
                2 => value,
                _ => value + 1 + value * rng.range(0, 10) as i128 / 100,
            };
            let token = TokenClient::new(&s.env, &s.usdc);
            let before = token.balance(&pool.lenders[i].addr);
            let ok = s.client.try_withdraw_supply(&pool.lenders[i].addr, &amount).is_ok();
            // What actually reached the lender, not what they asked for.
            pool.lenders[i].withdrawn += token.balance(&pool.lenders[i].addr) - before;
            ok
        }
        3 => {
            let outpoint = pool.positions[rng.range(0, pool.positions.len() as u64 - 1) as usize].clone();
            let amount = rng.range(1, 250 * STROOPS_PER_USDC) as i128;
            s.client.try_borrow(&s.depositor, &outpoint, &amount).is_ok()
        }
        k @ (4 | 5) => {
            let outpoint = pool.positions[rng.range(0, pool.positions.len() as u64 - 1) as usize].clone();
            let pos = s.client.get_position(&outpoint).unwrap();
            if pos.usdc_debt == 0 || pos.debt_index == 0 {
                return false;
            }
            let debt = pos.usdc_debt * p.borrow_index / pos.debt_index;
            let amount = if k == 5 { debt } else { (debt * rng.range(1, 99) as i128 / 100).max(1) };
            s.client.try_repay(&s.depositor, &outpoint, &amount).is_ok()
        }
        _ => {
            let seq = s.env.ledger().sequence();
            s.env.ledger().set_sequence_number(seq + rng.range(0, 1_000_000) as u32);
            true
        }
    }
}

#[test]
fn lender_yield_invariants_hold_over_random_sequences() {
    let (mut write_offs, mut lender_losses) = (0u64, 0u64);
    let mut settled = Settled::default();
    for seq in 0..invariant_sequences() {
        let mut rng = Lcg(0x5eed_0000 + seq);
        let s = setup();
        s.env.cost_estimate().budget().reset_unlimited();
        let usdc = StellarAssetClient::new(&s.env, &s.usdc);
        usdc.mint(&s.depositor, &(1_000_000_000 * STROOPS_PER_USDC as i128));
        usdc.mint(&s.keeper, &(1_000_000_000 * STROOPS_PER_USDC as i128));
        let oracle = s.env.register(MockReflectorSettable, ());
        s.client.set_oracle(&s.admin, &oracle);

        let lenders = (0..rng.range(1, 5))
            .map(|_| {
                let addr = Address::generate(&s.env);
                usdc.mint(&addr, &(1_000_000_000 * STROOPS_PER_USDC as i128));
                LenderBook { addr, supplied: 0, withdrawn: 0, earned_e18: 0, scaled: 0 }
            })
            .collect();
        let positions = (0..rng.range(1, 3))
            .map(|i| deposit_as(&s, &BytesN::from_array(&s.env, &[0x40 + i as u8; 32])))
            .collect();
        let mut pool = Pool {
            s: &s,
            lenders,
            positions,
            supply_index: crate::rates::INDEX_ONE,
            borrow_index: crate::rates::INDEX_ONE,
            ops: 0,
            tip: MOCK_TIP_HEIGHT,
            lost: None,
            from_reserve: 0,
            write_offs: 0,
            lender_losses: 0,
            oracle,
            settled: Settled::default(),
        };

        let mut before = pool.observe(seq);
        for _ in 0..rng.range(1, MAX_OPS) {
            let ledger = s.env.ledger().sequence();
            pool.from_reserve = 0;
            let accepted = run_op(&mut pool, &before, &mut rng);
            pool.ops += 1;
            pool.refresh_scaled();
            let after = pool.observe(seq);

            // 5. Exact fee: a write that accrues adds floor(15% of the
            // interest) to the reserve, and only a loss takes from it.
            let wrote = accepted && after.stored.index_ledger == ledger && before.stored.index_ledger != ledger;
            if wrote {
                let delta = before.total_borrowed - before.stored.total_borrowed;
                assert_eq!(
                    before.reserve - before.stored.reserve_usdc,
                    delta * 1_500 / 10_000,
                    "seq {seq}: fee is not 15% of {delta}",
                );
                assert_eq!(after.stored.reserve_usdc, before.reserve - pool.from_reserve, "seq {seq}: stored reserve is not the accrued one");
            } else if after.stored.index_ledger == before.stored.index_ledger {
                assert_eq!(after.stored.reserve_usdc, before.stored.reserve_usdc - pool.from_reserve, "seq {seq}: reserve moved without an accrual");
            }

            pool.check(seq, &after);
            before = after;
        }
        write_offs += pool.write_offs;
        lender_losses += pool.lender_losses;
        settled.overshoot_paid += pool.settled.overshoot_paid;
        settled.overshoot_claimed += pool.settled.overshoot_claimed;
        settled.refund_paid += pool.settled.refund_paid;
        settled.refund_unpaid += pool.settled.refund_unpaid;
        settled.refund_claimed += pool.settled.refund_claimed;
        settled.refund_barred += pool.settled.refund_barred;
        settled.shortfall += pool.settled.shortfall;
        settled.lender_losses += pool.settled.lender_losses;
    }
    // The run must reach write-offs, and some must go past the reserve.
    assert!(write_offs > 0 && lender_losses > 0, "write-offs {write_offs}, past the reserve {lender_losses}");
    // And every way a liquidation can end.
    let counts = [
        settled.overshoot_paid, settled.overshoot_claimed, settled.shortfall, settled.lender_losses,
        settled.refund_paid, settled.refund_unpaid, settled.refund_claimed, settled.refund_barred,
    ];
    assert!(counts.iter().all(|&n| n > 0), "{settled:?}");
}

// ── Write-off of defaulted positions ─────────────────────────────────────────
//
// A loan that is neither repaid nor liquidated by the time the Bitcoin tip
// reaches H - 287 can no longer be collected: `write_off` takes it off the
// books, the reserve absorbs the loss first and the lenders the rest.

fn try_write_off(s: &Setup, outpoint: &Outpoint) -> Result<(), WritzLendError> {
    match s.client.try_write_off(outpoint) {
        Ok(Ok(())) => Ok(()),
        Err(Ok(err)) => Err(err),
        other => panic!("unexpected write_off result: {:?}", other),
    }
}

fn pool_cash(s: &Setup) -> i128 {
    TokenClient::new(&s.env, &s.usdc).balance(&s.client.address)
}

/// What lenders and the reserve are credited with, minus what the pool holds
/// or can still collect: cash plus every debt except that of `Active`
/// positions the tip has put past the liquidation cutoff. Positive means the
/// pool owes more than it can ever pay back.
fn solvency_gap(s: &Setup, positions: &[Outpoint]) -> i128 {
    let totals = s.client.get_pool_totals();
    let tip = spv_mock(s).get_tip_status().unwrap().height;
    let uncollectable: i128 = positions
        .iter()
        .map(|t| s.client.get_position(t).unwrap())
        .filter(|p| p.status == PositionStatus::Active && p.timelock_height < tip + 288)
        .map(|p| p.usdc_debt)
        .sum();
    let collectable = totals.total_borrowed - uncollectable;
    totals.total_supply_assets + totals.reserve_usdc - (pool_cash(s) + collectable)
}

/// One lender, one loan of 199 USDC against 300 USDC of collateral, left
/// unpaid for about four months, then the tip at H - 287.
fn defaulted_position(s: &Setup, supply: i128) -> Outpoint {
    let outpoint = setup_with_supply_and_deposit(s, supply);
    s.client.borrow(&s.depositor, &outpoint, &1_990_000_000_i128);
    s.env.ledger().set_sequence_number(1_000 + 2_000_000);
    spv_mock(s).set_tip(&(TEST_TIMELOCK - 287));
    outpoint
}

/// The defect this closes: a loan left unpaid past the liquidation cutoff
/// stayed in `total_borrowed` and kept accruing, so lenders and the reserve
/// were credited with interest that would never be paid, and their claims
/// grew past what the pool holds. Once written off, the claims match the
/// pool again and stop growing.
#[test]
fn a_defaulted_loan_stops_accruing_once_written_off() {
    let s = setup();
    let outpoint = defaulted_position(&s, 2_654_000_000);
    let positions = [outpoint.clone()];

    // Before the write-off: the claims exceed the pool, and the gap grows.
    let gap = solvency_gap(&s, &positions);
    assert!(gap > 0, "the unpaid debt's interest is not credited: gap {gap}");
    s.env.ledger().set_sequence_number(1_000 + 2_000_000 + 1_000_000);
    let later = solvency_gap(&s, &positions);
    assert!(later > gap, "the gap does not grow: {gap} -> {later}");

    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
    let pos = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.status, PositionStatus::Defaulted);
    assert_eq!(pos.usdc_debt, 0);
    let after = s.client.get_pool_totals();
    assert_eq!(after.total_borrowed, 0);
    assert!(solvency_gap(&s, &positions) <= 0, "claims exceed the pool after the write-off");

    // A year later nothing has accrued on the written-off debt.
    s.env.ledger().set_sequence_number(1_000 + 3_000_000 + 6_311_520);
    let year = s.client.get_pool_totals();
    assert_eq!(year, after);
    assert!(solvency_gap(&s, &positions) <= 0);

    // And the lender can take out everything the pool says they own.
    let balance = s.client.get_supply_balance(&s.supplier);
    assert!(balance > 0);
    s.client.withdraw_supply(&s.supplier, &balance);
    assert!(pool_cash(&s) >= s.client.get_pool_totals().reserve_usdc);
}

/// At H - 288 the loan can still be liquidated, so it is not in default.
#[test]
fn write_off_is_refused_while_a_liquidation_is_still_accepted() {
    let s = setup();
    let outpoint = undercollateralized_position(&s);
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 288));
    let before = s.client.get_protocol_state();
    assert_eq!(try_write_off(&s, &outpoint), Err(WritzLendError::NotDefaulted));
    assert_eq!(s.client.get_position(&outpoint).unwrap().status, PositionStatus::Active);
    assert_eq!(s.client.get_protocol_state().total_borrowed, before.total_borrowed);
    assert_eq!(try_liquidate(&s, &outpoint), Ok(()));
}

/// At H - 287 a liquidation is refused, and the write-off is accepted: no
/// tip height admits both, and none admits neither.
#[test]
fn write_off_is_accepted_where_a_liquidation_is_refused() {
    let s = setup();
    let outpoint = undercollateralized_position(&s);
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 287));
    assert_eq!(try_liquidate(&s, &outpoint), Err(WritzLendError::LiquidationWindowClosed));
    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
    assert_eq!(s.client.get_position(&outpoint).unwrap().status, PositionStatus::Defaulted);
}

/// The same boundary for a loan that only its maturity makes liquidatable.
#[test]
fn a_healthy_matured_loan_moves_from_liquidation_to_write_off_at_the_cutoff() {
    let s = setup();
    let outpoint = healthy_loan(&s);
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 288));
    assert_eq!(try_write_off(&s, &outpoint), Err(WritzLendError::NotDefaulted));
    assert_liquidated_by(&s, &outpoint, LiquidationTrigger::Maturity);

    let s = setup();
    let outpoint = healthy_loan(&s);
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 287));
    assert_eq!(try_liquidate(&s, &outpoint), Err(WritzLendError::LiquidationWindowClosed));
    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
}

#[test]
fn write_off_is_accepted_after_the_timelock() {
    let s = setup();
    let outpoint = undercollateralized_position(&s);
    spv_mock(&s).set_tip(&(TEST_TIMELOCK + 1_000));
    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
}

/// A reserve that covers the loss absorbs all of it: lender balances do not move.
#[test]
fn the_reserve_absorbs_a_loss_it_covers() {
    let s = setup();
    s.client.supply_usdc(&s.supplier, &2_500_000_000_i128);
    let paid = deposit_as(&s, &BytesN::from_array(&s.env, &[0x31; 32]));
    let unpaid = deposit_as(&s, &BytesN::from_array(&s.env, &[0x32; 32]));
    s.client.borrow(&s.depositor, &paid, &1_990_000_000_i128);
    s.client.borrow(&s.depositor, &unpaid, &10_000_000_i128);
    s.env.ledger().set_sequence_number(1_000 + 3_000_000);
    let debt = s.client.get_position(&paid).unwrap().usdc_debt;
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &debt);
    s.client.repay(&s.depositor, &paid, &debt);

    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 287));
    let loss = s.client.get_position(&unpaid).unwrap().usdc_debt;
    let before = s.client.get_pool_totals();
    let balance = s.client.get_supply_balance(&s.supplier);
    let index = s.client.get_supply_index();
    assert!(before.reserve_usdc > loss, "reserve {} does not cover {loss}", before.reserve_usdc);

    assert_eq!(try_write_off(&s, &unpaid), Ok(()));
    let event = last_pool_event(&s);
    assert_eq!(event_i128(&event, "debt"), loss);
    assert_eq!(event_i128(&event, "from_reserve"), loss);
    assert_eq!(event_i128(&event, "from_lenders"), 0);
    assert_eq!(event_i128(&event, "unabsorbed"), 0);
    let after = s.client.get_pool_totals();
    assert_eq!(after.reserve_usdc, before.reserve_usdc - loss);
    assert_eq!(after.total_borrowed, before.total_borrowed - loss);
    assert_eq!(s.client.get_supply_index(), index);
    assert_eq!(s.client.get_supply_balance(&s.supplier), balance);
}

/// What the reserve cannot cover lowers every lender's balance at once, in
/// proportion, rounded against the lenders.
#[test]
fn the_lenders_absorb_what_the_reserve_cannot() {
    let s = setup();
    let second = Address::generate(&s.env);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&second, &1_000_000_000_i128);
    s.client.supply_usdc(&second, &1_000_000_000_i128);
    let outpoint = defaulted_position(&s, 1_654_000_000);

    let loss = s.client.get_position(&outpoint).unwrap().usdc_debt;
    let before = s.client.get_pool_totals();
    let a = s.client.get_supply_balance(&s.supplier);
    let b = s.client.get_supply_balance(&second);
    let index = s.client.get_supply_index();
    assert!(loss > before.reserve_usdc);

    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
    let event = last_pool_event(&s);
    let to_lenders = loss - before.reserve_usdc;
    assert_eq!(event_i128(&event, "debt"), loss);
    assert_eq!(event_i128(&event, "from_reserve"), before.reserve_usdc);
    assert_eq!(event_i128(&event, "from_lenders"), to_lenders);
    assert_eq!(event_i128(&event, "unabsorbed"), 0);
    assert_eq!(event_i128(&event, "supply_index_before"), index);
    assert_eq!(event_i128(&event, "supply_index_after"), s.client.get_supply_index());

    let after = s.client.get_pool_totals();
    assert_eq!(after.reserve_usdc, 0);
    assert_eq!(after.total_borrowed, before.total_borrowed - loss);
    assert_eq!(s.client.get_protocol_state().unabsorbed_loss, 0);
    let lost = (a - s.client.get_supply_balance(&s.supplier)) + (b - s.client.get_supply_balance(&second));
    assert!(lost >= to_lenders, "lenders lost {lost} < {to_lenders}");
    assert!(lost <= to_lenders + 2, "lenders lost {lost}, more than {to_lenders} and a stroop each");
    // Each lender takes the share their balance is of the whole.
    let a_lost = a - s.client.get_supply_balance(&s.supplier);
    assert!((a_lost - to_lenders * a / (a + b)).abs() <= 2);
}

/// A loss that takes the supply index below a tenth of its start impairs the
/// pool: no new supply or borrow, while lenders can still take out what is left.
#[test]
fn a_heavy_loss_impairs_the_pool() {
    let s = setup();
    let outpoint = defaulted_position(&s, 2_000_000_000);
    let before = s.client.get_supply_index();
    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
    // The index before the loss becomes the target of any cover.
    assert_eq!(event_i128(&last_pool_event(&s), "recovery_index"), before);
    let index = s.client.get_supply_index();
    assert!(index < crate::rates::INDEX_ONE / 10, "index {index}");
    assert_eq!(s.client.get_protocol_state().recovery_index, before);

    assert_eq!(
        s.client.try_supply_usdc(&s.supplier, &1_000_000_000_i128),
        Err(Ok(WritzLendError::PoolImpaired))
    );
    spv_mock(&s).set_tip(&MOCK_TIP_HEIGHT);
    let other = deposit_as(&s, &BytesN::from_array(&s.env, &[0x33; 32]));
    assert_eq!(
        s.client.try_borrow(&s.depositor, &other, &1_i128),
        Err(Ok(WritzLendError::PoolImpaired))
    );
    let left = s.client.get_supply_balance(&s.supplier);
    assert!(left > 0);
    s.client.withdraw_supply(&s.supplier, &left);
}

/// Seeds a loss neither the reserve nor the lenders absorbed.
fn seed_unabsorbed_loss(s: &Setup, amount: i128) {
    s.env.as_contract(&s.client.address, || {
        let mut p = crate::storage::get_protocol(&s.env);
        p.unabsorbed_loss = amount;
        crate::storage::set_protocol(&s.env, &p);
    });
}

/// Any unabsorbed loss impairs the pool until a cover pays it: supply and
/// borrow are refused, and nothing the admin can do lifts it. Everything
/// that lets users exit or settles a loan keeps working.
#[test]
fn an_unabsorbed_loss_impairs_the_pool_until_it_is_covered() {
    let s = setup();
    s.client.supply_usdc(&s.supplier, &20_000_000_i128);
    let repaid = deposit_as(&s, &BytesN::from_array(&s.env, &[0x34; 32]));
    let defaulted = deposit_as(&s, &BytesN::from_array(&s.env, &[0x35; 32]));
    s.client.borrow(&s.depositor, &repaid, &10_000_000_i128);
    s.client.borrow(&s.depositor, &defaulted, &10_000_000_i128);
    spv_mock(&s).set_txid(&BytesN::from_array(&s.env, &[0xde; 32]));
    let liquidatable = undercollateralized_position(&s);
    seed_unabsorbed_loss(&s, 1);

    s.client.set_paused(&s.admin, &true);
    s.client.set_paused(&s.admin, &false);
    assert_eq!(
        s.client.try_supply_usdc(&s.supplier, &1_000_000_000_i128),
        Err(Ok(WritzLendError::PoolImpaired))
    );
    assert_eq!(
        s.client.try_borrow(&s.depositor, &repaid, &1_i128),
        Err(Ok(WritzLendError::PoolImpaired))
    );

    let debt = s.client.get_position(&repaid).unwrap().usdc_debt;
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &debt);
    s.client.repay(&s.depositor, &repaid, &debt);
    assert_eq!(try_liquidate(&s, &liquidatable), Ok(()));
    assert_eq!(try_settle(&s, &liquidatable), Ok(()));
    s.client.withdraw_supply(&s.supplier, &100_000_000_i128);
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 287));
    assert_eq!(try_write_off(&s, &defaulted), Ok(()));
    assert_eq!(s.client.get_protocol_state().unabsorbed_loss, 1);
}

#[test]
fn write_off_works_while_paused() {
    let s = setup();
    let outpoint = defaulted_position(&s, 2_654_000_000);
    s.client.set_paused(&s.admin, &true);
    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
}

/// Nobody's signature is asked for: anyone may write off a defaulted loan.
#[test]
fn write_off_needs_no_signature() {
    let s = setup();
    let outpoint = defaulted_position(&s, 2_654_000_000);
    s.client.write_off(&outpoint);
    assert!(s.env.auths().is_empty());
}

#[test]
fn write_off_needs_a_known_tip() {
    let s = setup();
    let outpoint = defaulted_position(&s, 2_654_000_000);
    spv_mock(&s).clear_tip();
    assert_eq!(try_write_off(&s, &outpoint), Err(WritzLendError::StaleBitcoinTip));
    assert_eq!(s.client.get_position(&outpoint).unwrap().status, PositionStatus::Active);
}

/// While a chain switch is pending the height is not settled: refused.
#[test]
fn write_off_is_refused_during_a_chain_switch() {
    let s = setup();
    let outpoint = defaulted_position(&s, 2_654_000_000);
    spv_mock(&s).set_pending_reorg(&Some(TEST_TIMELOCK - 300));
    assert_eq!(try_write_off(&s, &outpoint), Err(WritzLendError::StaleBitcoinTip));
    spv_mock(&s).set_pending_reorg(&None);
    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
}

/// An old tip can only under-report the height, so its age does not block.
#[test]
fn write_off_ignores_the_tip_age() {
    let s = setup();
    let outpoint = defaulted_position(&s, 2_654_000_000);
    s.env.ledger().set_timestamp(1_800_000_000);
    spv_mock(&s).set_hdr_age(&(48 * 60 * 60));
    spv_mock(&s).set_upd_age(&(48 * 60 * 60));
    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
}

#[test]
fn write_off_refuses_a_position_that_owes_nothing() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 2_654_000_000);
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 287));
    assert_eq!(try_write_off(&s, &outpoint), Err(WritzLendError::NotDefaulted));
}

#[test]
fn write_off_refuses_an_unknown_or_finished_position() {
    let s = setup();
    let outpoint = defaulted_position(&s, 2_654_000_000);
    let unknown = Outpoint { txid: BytesN::from_array(&s.env, &[0x77; 32]), vout: 0 };
    assert_eq!(try_write_off(&s, &unknown), Err(WritzLendError::PositionNotFound));
    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
    assert_eq!(try_write_off(&s, &outpoint), Err(WritzLendError::PositionNotActive));

    let closed = deposit_as(&s, &BytesN::from_array(&s.env, &[0x36; 32]));
    s.client.repay(&s.depositor, &closed, &0_i128);
    assert_eq!(try_write_off(&s, &closed), Err(WritzLendError::PositionNotActive));
}

/// A defaulted position is final: no repayment, borrow, liquidation or release.
#[test]
fn a_defaulted_position_is_final() {
    let s = setup();
    let outpoint = defaulted_position(&s, 2_654_000_000);
    s.client.write_off(&outpoint);

    assert_eq!(s.client.try_repay(&s.depositor, &outpoint, &1_i128), Err(Ok(WritzLendError::PositionNotActive)));
    assert_eq!(s.client.try_repay(&s.depositor, &outpoint, &0_i128), Err(Ok(WritzLendError::PositionNotActive)));
    spv_mock(&s).set_tip(&MOCK_TIP_HEIGHT);
    assert_eq!(s.client.try_borrow(&s.depositor, &outpoint, &1_i128), Err(Ok(WritzLendError::PositionNotActive)));
    assert_eq!(try_liquidate(&s, &outpoint), Err(WritzLendError::PositionNotActive));
    let psbt = Bytes::from_slice(&s.env, b"release");
    assert_eq!(
        s.client.try_publish_release_psbt(&s.relayer, &outpoint, &psbt),
        Err(Ok(WritzLendError::PositionNotClosed))
    );
    assert_eq!(s.client.get_release_psbt(&outpoint), None);
}

#[test]
fn a_defaulted_position_is_returned_as_stored() {
    let s = setup();
    let outpoint = defaulted_position(&s, 2_654_000_000);
    s.client.write_off(&outpoint);
    s.env.ledger().set_sequence_number(1_000 + 9_000_000);
    let pos = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.status, PositionStatus::Defaulted);
    assert_eq!(pos.usdc_debt, 0);
    assert_eq!(s.client.get_health_ratio_bp(&outpoint), i128::MAX);
}

#[test]
fn the_written_off_event_carries_every_field() {
    use crate::events::WrittenOffEvent;
    use soroban_sdk::Event as _;

    let s = setup();
    let outpoint = defaulted_position(&s, 2_654_000_000);
    let debt = s.client.get_position(&outpoint).unwrap().usdc_debt;
    let reserve = s.client.get_pool_totals().reserve_usdc;
    let index = s.client.get_supply_index();
    s.client.write_off(&outpoint);
    let event = last_pool_event(&s);
    let after = s.client.get_protocol_state();
    // The lenders keep more than a tenth: the pool stays open, no target.
    assert!(!crate::loss::is_impaired(&after));
    assert_eq!(after.recovery_index, 0);

    let expected = WrittenOffEvent {
        txid: outpoint.txid.clone(),
        debt,
        from_reserve: reserve,
        from_lenders: debt - reserve,
        unabsorbed: 0,
        supply_index_before: index,
        supply_index_after: after.supply_index,
        tip_height: TEST_TIMELOCK - 287,
        vout: outpoint.vout,
        impaired_after: false,
        recovery_index: 0,
    };
    assert_eq!(event, expected.to_xdr(&s.env, &s.client.address));
}

// ── Recovery after a write-off ───────────────────────────────────────────────
//
// `cover_loss` lets anyone bring USDC into an impaired pool, all or nothing:
// it pays any unabsorbed loss, then restores the supply index to the index
// before the loss that impaired the pool, and never further.

fn try_cover(s: &Setup, from: &Address, amount: i128) -> Result<i128, WritzLendError> {
    match s.client.try_cover_loss(from, &amount) {
        Ok(Ok(used)) => Ok(used),
        Err(Ok(err)) => Err(err),
        other => panic!("unexpected cover_loss result: {:?}", other),
    }
}

/// An account holding `usdc` stroops of USDC and nothing else.
fn funded(s: &Setup, usdc: i128) -> Address {
    let addr = Address::generate(&s.env);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&addr, &usdc);
    addr
}

fn usdc_balance(s: &Setup, who: &Address) -> i128 {
    TokenClient::new(&s.env, &s.usdc).balance(who)
}

/// Two lenders, 190 and 10 USDC, one loan of 199 USDC left unpaid into
/// default and written off: the index falls between zero and a tenth.
/// Returns the second lender and both balances just before the write-off.
fn two_lenders_after_a_heavy_write_off(s: &Setup) -> (Address, i128, i128) {
    let second = funded(s, 100_000_000);
    s.client.supply_usdc(&second, &100_000_000_i128);
    let outpoint = defaulted_position(s, 1_900_000_000);
    let a = s.client.get_supply_balance(&s.supplier);
    let b = s.client.get_supply_balance(&second);
    assert_eq!(try_write_off(s, &outpoint), Ok(()));
    let index = s.client.get_supply_index();
    assert!(index > 0 && index < crate::rates::INDEX_ONE / 10, "index {index}");
    (second, a, b)
}

/// The path #554 asks for: after a loss that impairs the pool, a cover
/// restores each lender to the value they held before it, takes only what
/// that needs, and reopens the pool.
#[test]
fn cover_restores_lenders_after_a_heavy_write_off_and_reopens_the_pool() {
    let s = setup();
    let (second, a, b) = two_lenders_after_a_heavy_write_off(&s);
    let need = s.client.get_recovery_need();
    assert!(need > 0);
    let funder = funded(&s, 10 * need);
    let cash = pool_cash(&s);

    assert_eq!(try_cover(&s, &funder, 10 * need), Ok(need));
    assert_eq!(usdc_balance(&s, &funder), 9 * need);
    assert_eq!(pool_cash(&s), cash + need);
    assert_eq!(s.client.get_recovery_need(), 0);
    let state = s.client.get_protocol_state();
    assert_eq!((state.recovery_index, state.unabsorbed_loss), (0, 0));

    // Each lender is back at its value before the loss, never above it.
    for (who, before) in [(&s.supplier, a), (&second, b)] {
        let now = s.client.get_supply_balance(who);
        assert!((before - 1..=before).contains(&now), "balance {now}, before the loss {before}");
    }
    // The USDC is there: both lenders withdraw in full.
    s.client.withdraw_supply(&s.supplier, &s.client.get_supply_balance(&s.supplier));
    s.client.withdraw_supply(&second, &s.client.get_supply_balance(&second));

    // And the pool is open again.
    s.client.supply_usdc(&s.supplier, &1_000_000_000_i128);
    spv_mock(&s).set_tip(&MOCK_TIP_HEIGHT);
    let other = deposit_as(&s, &BytesN::from_array(&s.env, &[0x37; 32]));
    s.client.borrow(&s.depositor, &other, &1_i128);
}

/// At index zero nobody could withdraw, so the scaled balances are exactly
/// the holdings at the loss: a cover is paid to those lenders pro rata.
#[test]
fn cover_at_index_zero_is_paid_pro_rata_to_the_lenders_who_were_there() {
    let s = setup();
    let second = funded(&s, 995_000_000);
    s.client.supply_usdc(&second, &995_000_000_i128);
    // A single loan that takes the whole pool, left unpaid into default.
    let outpoint = setup_with_supply_and_deposit(&s, 995_000_000);
    s.client.borrow(&s.depositor, &outpoint, &1_990_000_000_i128);
    s.env.ledger().set_sequence_number(1_000 + 2_000_000);
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 287));
    let a = s.client.get_supply_balance(&s.supplier);
    let b = s.client.get_supply_balance(&second);
    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
    assert_eq!(s.client.get_supply_index(), 0);
    assert_eq!(s.client.get_supply_balance(&s.supplier), 0);

    let funder = funded(&s, 10_000_000_000);
    let used = try_cover(&s, &funder, 10_000_000_000).unwrap();
    let (a_now, b_now) = (s.client.get_supply_balance(&s.supplier), s.client.get_supply_balance(&second));
    assert!((a - 1..=a).contains(&a_now), "{a_now} vs {a}");
    assert!((b - 1..=b).contains(&b_now), "{b_now} vs {b}");
    assert!(a_now + b_now <= used);
    s.client.withdraw_supply(&s.supplier, &a_now);
    s.client.withdraw_supply(&second, &b_now);
}

/// A lender who exits an impaired pool takes what is there and gives up any
/// later cover; the lenders who stayed are restored, and no one gets the
/// leaver's share.
#[test]
fn a_lender_who_left_during_the_impairment_gets_nothing_from_a_later_cover() {
    let s = setup();
    let (second, a, b) = two_lenders_after_a_heavy_write_off(&s);
    let left = s.client.get_supply_balance(&second);
    assert!(left > 0 && left < b);
    s.client.withdraw_supply(&second, &left);
    let need = s.client.get_recovery_need();

    let funder = funded(&s, 2 * need);
    assert_eq!(try_cover(&s, &funder, 2 * need), Ok(need));
    assert_eq!(s.client.get_supply_balance(&second), 0);
    assert_eq!(usdc_balance(&s, &second), left);
    let now = s.client.get_supply_balance(&s.supplier);
    assert!((a - 1..=a).contains(&now), "balance {now}, before the loss {a}");
}

/// No new scaled unit can exist between the impairing loss and the cover,
/// and the pool refuses a cover once it accepts supply again, so a new
/// supplier never shares a cover.
#[test]
fn a_new_supplier_cannot_capture_a_cover() {
    let s = setup();
    two_lenders_after_a_heavy_write_off(&s);
    let newcomer = funded(&s, 1_000_000_000);
    assert_eq!(
        s.client.try_supply_usdc(&newcomer, &1_000_000_000_i128),
        Err(Ok(WritzLendError::PoolImpaired))
    );

    let funder = funded(&s, 100_000_000_000);
    try_cover(&s, &funder, 100_000_000_000).unwrap();
    assert_eq!(try_cover(&s, &funder, 1), Err(WritzLendError::PoolNotImpaired));

    s.client.supply_usdc(&newcomer, &1_000_000_000_i128);
    let balance = s.client.get_supply_balance(&newcomer);
    assert!((1_000_000_000 - 1..=1_000_000_000).contains(&balance), "balance {balance}");
}

/// A lender left with a few scaled units after the others exit cannot be
/// lifted above its own value before the loss, so the next deposit is not
/// diluted by an inflated index.
#[test]
fn a_remnant_lender_cannot_inflate_the_index() {
    let s = setup();
    let remnant = funded(&s, 10);
    s.client.supply_usdc(&remnant, &10_i128);
    let outpoint = defaulted_position(&s, 2_000_000_000);
    let before = s.client.get_supply_balance(&remnant);
    let index = s.client.get_supply_index();
    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
    s.client.withdraw_supply(&s.supplier, &s.client.get_supply_balance(&s.supplier));

    let funder = funded(&s, 100_000_000_000);
    let used = try_cover(&s, &funder, 100_000_000_000).unwrap();
    // The need is rounded up and the balance down: a stroop apart at most.
    assert!(used <= before + 1, "a remnant worth {before} took {used}");
    assert_eq!(s.client.get_supply_index(), index);
    assert!(s.client.get_supply_balance(&remnant) <= before);

    let next = funded(&s, 1_000_000_000);
    s.client.supply_usdc(&next, &1_000_000_000_i128);
    let balance = s.client.get_supply_balance(&next);
    assert!(balance >= 1_000_000_000 - 1, "a deposit of 100 USDC is worth {balance}");
}

#[test]
fn cover_refused_when_not_impaired() {
    let s = setup();
    s.client.supply_usdc(&s.supplier, &1_000_000_000_i128);
    let funder = funded(&s, 1_000);
    assert_eq!(try_cover(&s, &funder, 1_000), Err(WritzLendError::PoolNotImpaired));
    assert_eq!(s.client.get_recovery_need(), 0);
    assert_eq!(usdc_balance(&s, &funder), 1_000);
}

#[test]
fn cover_refuses_a_non_positive_amount() {
    let s = setup();
    two_lenders_after_a_heavy_write_off(&s);
    let funder = funded(&s, 1_000);
    for amount in [0, -1] {
        assert_eq!(try_cover(&s, &funder, amount), Err(WritzLendError::InvalidCoverAmount));
    }
}

/// Impaired, but every lender has left and nothing is unabsorbed: there is
/// no claim a cover could repair.
#[test]
fn cover_with_nothing_to_cover_is_refused() {
    let s = setup();
    let outpoint = defaulted_position(&s, 2_000_000_000);
    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
    s.client.withdraw_supply(&s.supplier, &s.client.get_supply_balance(&s.supplier));
    assert_eq!(s.client.get_protocol_state().total_scaled_supply, 0);
    assert_eq!(s.client.get_recovery_need(), 0);
    let funder = funded(&s, 1_000);
    assert_eq!(try_cover(&s, &funder, 1_000), Err(WritzLendError::NothingToCover));
    assert_eq!(usdc_balance(&s, &funder), 1_000);
}

/// No admin, keeper or relayer role: the payer's signature is the only one,
/// and it covers the USDC transfer the call makes.
#[test]
fn anyone_can_cover_and_only_the_payer_signs() {
    use soroban_sdk::testutils::AuthorizedFunction;
    let s = setup();
    two_lenders_after_a_heavy_write_off(&s);
    let amount = 100_000_000_000_i128;
    let funder = funded(&s, amount);
    let used = s.client.cover_loss(&funder, &amount);
    assert!(used < amount);

    // One signer, the payer, for cover_loss and the one transfer it makes
    // from them: of exactly the amount signed for, not the amount used.
    let auths = s.env.auths();
    assert_eq!(auths.len(), 1);
    let (who, invocation) = &auths[0];
    assert_eq!(who, &funder);
    let AuthorizedFunction::Contract((contract, name, _)) = &invocation.function else {
        panic!("not a contract call");
    };
    assert_eq!(contract, &s.client.address);
    assert_eq!(name, &soroban_sdk::Symbol::new(&s.env, "cover_loss"));
    assert_eq!(invocation.sub_invocations.len(), 1);
    let AuthorizedFunction::Contract((token, name, args)) = &invocation.sub_invocations[0].function else {
        panic!("not a contract call");
    };
    assert_eq!(token, &s.usdc);
    assert_eq!(name, &soroban_sdk::Symbol::new(&s.env, "transfer"));
    use soroban_sdk::TryIntoVal;
    assert_eq!(args.len(), 3);
    let signed_from: Address = args.get(0).unwrap().try_into_val(&s.env).unwrap();
    let signed_to: Address = args.get(1).unwrap().try_into_val(&s.env).unwrap();
    let signed_amount: i128 = args.get(2).unwrap().try_into_val(&s.env).unwrap();
    assert_eq!((signed_from, signed_to, signed_amount), (funder.clone(), s.client.address.clone(), amount));
    // The refund needs no signature from anyone, and the payer's net
    // change is what was used.
    assert_eq!(usdc_balance(&s, &funder), amount - used);
}

#[test]
fn cover_works_while_paused() {
    let s = setup();
    two_lenders_after_a_heavy_write_off(&s);
    s.client.set_paused(&s.admin, &true);
    let funder = funded(&s, 100_000_000_000);
    assert!(try_cover(&s, &funder, 100_000_000_000).is_ok());
}

/// All or nothing: a cover of less than the need, by a single stroop, is
/// refused before any USDC moves, so no small payment can leave the index
/// where interest would reopen the pool and end the recovery. Payers who
/// want to share a cover pool their funds first.
#[test]
fn a_cover_below_the_need_is_refused_and_moves_nothing() {
    let s = setup();
    let (_, a, _) = two_lenders_after_a_heavy_write_off(&s);
    let need = s.client.get_recovery_need();
    let state = s.client.get_protocol_state();
    let griefer = funded(&s, need);
    for amount in [1, need / 2, need - 1] {
        assert_eq!(try_cover(&s, &griefer, amount), Err(WritzLendError::CoverBelowNeed));
    }
    assert_eq!(usdc_balance(&s, &griefer), need);
    let after = s.client.get_protocol_state();
    assert_eq!((after.supply_index, after.recovery_index, after.index_ledger), (state.supply_index, state.recovery_index, state.index_ledger));
    assert_eq!(
        s.client.try_supply_usdc(&s.supplier, &1_000_000_000_i128),
        Err(Ok(WritzLendError::PoolImpaired))
    );
    assert_eq!(try_cover(&s, &griefer, need), Ok(need));
    let now = s.client.get_supply_balance(&s.supplier);
    assert!((a - 1..=a).contains(&now));
}

/// Two lenders, 200 and 10 USDC, one loan of 199 USDC unpaid into default
/// and written off, and a second loan of 10 USDC still open: the index falls
/// below a tenth and interest on the second loan keeps raising it.
fn impaired_with_an_open_loan(s: &Setup) -> Outpoint {
    let second = funded(s, 100_000_000);
    s.client.supply_usdc(&second, &100_000_000_i128);
    s.client.supply_usdc(&s.supplier, &2_000_000_000_i128);
    let open = deposit_as(s, &BytesN::from_array(&s.env, &[0x51; 32]));
    let unpaid = deposit_as(s, &BytesN::from_array(&s.env, &[0x52; 32]));
    s.client.borrow(&s.depositor, &open, &100_000_000_i128);
    s.client.borrow(&s.depositor, &unpaid, &1_990_000_000_i128);
    s.env.ledger().set_sequence_number(1_000 + 2_000_000);
    spv_mock(s).set_tip(&(TEST_TIMELOCK - 287));
    assert_eq!(try_write_off(s, &unpaid), Ok(()));
    let index = s.client.get_supply_index();
    assert!(index > 0 && index < crate::rates::INDEX_ONE / 10, "index {index}");
    open
}

/// The payer signs for `amount`; interest that lands between simulation and
/// execution only lowers the need, so the call still succeeds, keeps the
/// lower need and sends the rest back in the same call.
#[test]
fn a_cover_that_lands_after_interest_succeeds_and_refunds_the_difference() {
    let s = setup();
    impaired_with_an_open_loan(&s);
    let simulated = s.client.get_recovery_need();
    let funder = funded(&s, simulated);
    s.env.ledger().set_sequence_number(s.env.ledger().sequence() + 10_000);
    let need = s.client.get_recovery_need();
    assert!(need < simulated, "interest did not lower the need: {need} >= {simulated}");

    let cash = pool_cash(&s);
    assert_eq!(try_cover(&s, &funder, simulated), Ok(need));
    let event = last_pool_event(&s);
    assert_eq!(event_i128(&event, "used"), need);
    assert_eq!(event_i128(&event, "refunded"), simulated - need);
    // The payer's net change, and the pool's, is exactly what was used.
    assert_eq!(usdc_balance(&s, &funder), simulated - need);
    assert_eq!(pool_cash(&s), cash + need);
}

/// Interest that lifts an impaired pool back to one tenth reopens it and
/// ends its recovery: the next accrual clears the target in state, a cover
/// is then refused, and a write-off after it reports no target.
#[test]
fn a_pool_reopened_by_interest_clears_its_recovery_index() {
    let s = setup();
    let open = impaired_with_an_open_loan(&s);
    let target = s.client.get_protocol_state().recovery_index;
    assert!(target > 0);

    s.env.ledger().set_sequence_number(s.env.ledger().sequence() + 6_000_000);
    assert!(s.client.get_supply_index() >= crate::loss::MIN_OPERATIONAL_SUPPLY_INDEX);
    assert_eq!(s.client.get_recovery_need(), 0);
    let funder = funded(&s, 1_000_000_000);
    assert_eq!(try_cover(&s, &funder, 1_000_000_000), Err(WritzLendError::PoolNotImpaired));
    // The first write that accrues stores the cleared target.
    assert_eq!(s.client.get_protocol_state().recovery_index, target);
    s.client.supply_usdc(&funder, &1_000_000_i128);
    assert_eq!(s.client.get_protocol_state().recovery_index, 0);

    // The open loan defaults too: its write-off reports no stale target.
    assert_eq!(try_write_off(&s, &open), Ok(()));
    let event = last_pool_event(&s);
    assert_eq!(event_i128(&event, "recovery_index"), s.client.get_protocol_state().recovery_index);
}

#[test]
fn cover_does_not_touch_the_reserve_or_total_borrowed() {
    let s = setup();
    two_lenders_after_a_heavy_write_off(&s);
    let before = s.client.get_pool_totals();
    let funder = funded(&s, 100_000_000_000);
    let used = try_cover(&s, &funder, 100_000_000_000).unwrap();
    let after = s.client.get_pool_totals();
    assert_eq!(after.reserve_usdc, before.reserve_usdc);
    assert_eq!(after.total_borrowed, before.total_borrowed);
    assert!(after.total_supply_assets - before.total_supply_assets <= used);
}

/// An unabsorbed loss is paid first, and the pool reopens.
#[test]
fn cover_clears_an_unabsorbed_loss() {
    let s = setup();
    s.client.supply_usdc(&s.supplier, &1_000_000_000_i128);
    seed_unabsorbed_loss(&s, 3);
    assert_eq!(s.client.get_recovery_need(), 3);
    let funder = funded(&s, 1_000);
    assert_eq!(try_cover(&s, &funder, 1_000), Ok(3));
    assert_eq!(s.client.get_protocol_state().unabsorbed_loss, 0);
    assert_eq!(s.client.get_supply_balance(&s.supplier), 1_000_000_000);
    s.client.supply_usdc(&s.supplier, &1_000_000_000_i128);
}

#[test]
fn the_loss_covered_event_carries_every_field() {
    use crate::events::LossCoveredEvent;
    use soroban_sdk::Event as _;

    let s = setup();
    two_lenders_after_a_heavy_write_off(&s);
    let state = s.client.get_protocol_state();
    let need = s.client.get_recovery_need();
    let funder = funded(&s, need);
    s.client.cover_loss(&funder, &need);
    let event = last_pool_event(&s);

    let expected = LossCoveredEvent {
        from: funder,
        used: need,
        refunded: 0,
        to_unabsorbed: 0,
        to_lenders: need,
        supply_index_before: state.supply_index,
        supply_index_after: state.recovery_index,
        recovery_index: state.recovery_index,
        unabsorbed_after: 0,
        impaired_after: false,
    };
    assert_eq!(event, expected.to_xdr(&s.env, &s.client.address));
}

/// Random impaired pools, then random sequences of lender exits, covers of
/// less than, exactly or more than the need, ledger advances and attempts to
/// supply. In every other sequence a second loan stays open, so interest
/// runs between covers and moves the need. After every call: the pool stays
/// solvent and claims never exceed assets; a cover below the need is refused
/// and moves nothing; a cover of the need or more takes exactly the need and
/// reopens the pool while lenders remain; lenders gain at most what a cover
/// brought in, give or take a stroop of rounding each; while a recovery is
/// open no scaled unit is worth more than before the impairing loss and no
/// one can supply; a lender who left has nothing. Without interest, no
/// lender ends above its pre-loss value. Fixed seeds.
#[test]
fn covers_keep_lenders_bounded_over_random_sequences() {
    let one = crate::rates::INDEX_ONE;
    let (mut impaired_runs, mut covers, mut below, mut reopened) = (0u32, 0u32, 0u32, 0u32);
    for seq in 0..40u64 {
        let mut rng = Lcg(0xc0e5_0000 + seq);
        let s = setup();
        s.env.cost_estimate().budget().reset_unlimited();

        // 1 to 4 lenders supplying 199 to 215 USDC between them, plus what an
        // open loan of 1 to 10 USDC takes in every other sequence; one loan
        // of 199 USDC, unpaid into default after up to about half a year.
        let open_loan = if seq % 2 == 0 { rng.range(1, 10) as i128 * STROOPS_PER_USDC as i128 } else { 0 };
        let n = rng.range(1, 4) as usize;
        let total = 1_990_000_000 + open_loan + rng.range(0, 160_000_000) as i128;
        let mut lenders: std::vec::Vec<Address> = std::vec::Vec::new();
        let mut rest = total;
        for i in 0..n {
            let part = if i + 1 == n { rest } else { (rest * rng.range(1, 60) as i128 / 100).max(1) };
            rest -= part;
            let who = funded(&s, part);
            s.client.supply_usdc(&who, &part);
            lenders.push(who);
        }
        if open_loan > 0 {
            let open = deposit_as(&s, &BytesN::from_array(&s.env, &[0x61; 32]));
            s.client.borrow(&s.depositor, &open, &open_loan);
        }
        let outpoint = deposit_as(&s, &BytesN::from_array(&s.env, &[0x62; 32]));
        s.client.borrow(&s.depositor, &outpoint, &1_990_000_000_i128);
        s.env.ledger().set_sequence_number(1_000 + rng.range(0, 3_000_000) as u32);
        spv_mock(&s).set_tip(&(TEST_TIMELOCK - 287));
        let before: std::vec::Vec<i128> = lenders.iter().map(|l| s.client.get_supply_balance(l)).collect();
        assert_eq!(try_write_off(&s, &outpoint), Ok(()));
        let target = s.client.get_protocol_state().recovery_index;
        if target == 0 {
            continue;
        }
        impaired_runs += 1;
        let after_loss: i128 = lenders.iter().map(|l| s.client.get_supply_balance(l)).sum();
        let mut withdrawn = std::vec![0i128; n];
        let mut left = std::vec![false; n];
        let funder = funded(&s, 1_000_000 * STROOPS_PER_USDC as i128);
        let newcomer = funded(&s, 1_000 * STROOPS_PER_USDC as i128);
        let mut newcomer_in = 0i128;
        let mut brought = 0i128;
        let claims = |s: &Setup| -> i128 {
            lenders.iter().map(|l| s.client.get_supply_balance(l)).sum::<i128>() + s.client.get_supply_balance(&newcomer)
        };

        for _ in 0..rng.range(1, 30) {
            match rng.range(0, 3) {
                0 => {
                    let i = rng.range(0, n as u64 - 1) as usize;
                    let value = s.client.get_supply_balance(&lenders[i]);
                    let amount = if rng.range(0, 1) == 0 { value } else { value * rng.range(1, 99) as i128 / 100 };
                    if amount > 0 && s.client.try_withdraw_supply(&lenders[i], &amount).is_ok() {
                        withdrawn[i] += amount;
                        left[i] |= amount == value;
                    }
                }
                1 => {
                    let need = s.client.get_recovery_need();
                    let amount = match rng.range(0, 2) {
                        0 => need,
                        1 => need * rng.range(0, 99) as i128 / 100,
                        _ => 2 * need,
                    }
                    .max(1);
                    let (cash, paid, held) = (pool_cash(&s), usdc_balance(&s, &funder), claims(&s));
                    match s.client.try_cover_loss(&funder, &amount) {
                        Ok(Ok(used)) => {
                            assert!(amount >= need, "seq {seq}: a cover below the need was accepted");
                            assert_eq!(used, need, "seq {seq}");
                            let state = projection(&s).stored_projected();
                            if state.total_scaled_supply > 0 {
                                assert!(!crate::loss::is_impaired(&state), "seq {seq}: a full cover left the pool impaired");
                            }
                            assert_eq!(state.recovery_index, 0, "seq {seq}: a full cover left a target");
                            assert_eq!(pool_cash(&s), cash + used, "seq {seq}");
                            assert_eq!(paid - usdc_balance(&s, &funder), used, "seq {seq}");
                            assert!(claims(&s) - held <= used + n as i128 + 1, "seq {seq}: lenders gained more than the cover");
                            brought += used;
                            covers += 1;
                        }
                        Ok(Err(_)) | Err(_) => {
                            if need > 0 && amount < need {
                                assert_eq!(
                                    s.client.try_cover_loss(&funder, &amount),
                                    Err(Ok(WritzLendError::CoverBelowNeed)),
                                    "seq {seq}"
                                );
                                below += 1;
                            }
                            assert_eq!(pool_cash(&s), cash, "seq {seq}: a refused cover moved USDC");
                            assert_eq!(usdc_balance(&s, &funder), paid, "seq {seq}: a refused cover took USDC");
                        }
                    }
                }
                2 => {
                    let ledger = s.env.ledger().sequence();
                    s.env.ledger().set_sequence_number(ledger + rng.range(0, 1_000_000) as u32);
                }
                _ => {
                    let impaired = crate::loss::is_impaired(&projection(&s).stored_projected());
                    let amount = rng.range(1, 100 * STROOPS_PER_USDC) as i128;
                    let ok = s.client.try_supply_usdc(&newcomer, &amount).is_ok();
                    assert_eq!(ok, !impaired, "seq {seq}: supply accepted {ok} while impaired {impaired}");
                    if ok {
                        newcomer_in += amount;
                    }
                }
            }

            // Checks after every call.
            let p = projection(&s);
            let assets = crate::rates::total_supply_assets(&p.stored, p.supply_index);
            assert!(pool_cash(&s) >= assets + p.reserve - p.total_borrowed, "seq {seq}: insolvent");
            let balances: std::vec::Vec<i128> = lenders.iter().map(|l| s.client.get_supply_balance(l)).collect();
            assert!(claims(&s) <= assets, "seq {seq}: claims > assets");
            let mut state = p.stored_projected();
            crate::loss::clear_stale_recovery(&mut state);
            let recovering = state.recovery_index != 0;
            if recovering {
                assert_eq!(state.recovery_index, target, "seq {seq}: the target moved");
                assert!(p.supply_index <= target, "seq {seq}: index above the target");
                assert!(crate::loss::is_impaired(&state), "seq {seq}: a recovery open on a pool that is not impaired");
            }
            for i in 0..n {
                if recovering {
                    let unit_cap = stored_scaled(&s, &lenders[i]) * target / one;
                    assert!(balances[i] <= unit_cap, "seq {seq}: lender {i} worth more than before the loss");
                }
                if open_loan == 0 {
                    assert!(withdrawn[i] + balances[i] <= before[i] + 1, "seq {seq}: lender {i} above its pre-loss value");
                }
                if left[i] {
                    assert_eq!(balances[i], 0, "seq {seq}: a lender who left was paid");
                }
            }
            if open_loan == 0 {
                assert!(s.client.get_supply_balance(&newcomer) <= newcomer_in, "seq {seq}: a newcomer captured a cover");
                let gained = balances.iter().sum::<i128>() + withdrawn.iter().sum::<i128>() - after_loss;
                // Each balance is floored on its own, so their sum can gain up
                // to a stroop per lender over the pool total, which itself
                // rises by at most what was brought in (claims <= assets).
                assert!(gained <= brought + n as i128, "seq {seq}: lenders gained {gained} > brought in {brought}");
            }
        }
        if !crate::loss::is_impaired(&projection(&s).stored_projected()) {
            reopened += 1;
        }
    }
    assert!(
        impaired_runs >= 20 && covers >= 10 && below >= 5 && reopened >= 5,
        "impaired {impaired_runs}, covers {covers}, refused below the need {below}, reopened {reopened}"
    );
}

// ── Contract instance and code TTL ───────────────────────────────────────────
//
// All state but the guardian lives in persistent entries; the contract
// instance, which holds the guardian, and its wasm code entry have their own
// TTLs. If either is archived, every call
// fails until someone restores it. They are kept on the Config window.

use crate::storage::{PERSISTENT_BUMP, PERSISTENT_THRESHOLD};

fn instance_ttl(s: &Setup) -> u32 {
    use soroban_sdk::testutils::Deployer as _;
    let deployer = s.env.deployer();
    deployer.get_contract_instance_ttl(&s.client.address)
}

#[test]
fn constructor_extends_the_instance_to_the_config_window() {
    let s = setup_testnet_ttl();
    assert_eq!(instance_ttl(&s), PERSISTENT_BUMP);
}

#[test]
fn a_state_changing_call_keeps_the_instance_live() {
    let s = setup_testnet_ttl();
    advance(&s, PERSISTENT_BUMP - PERSISTENT_THRESHOLD + 1);
    assert!(instance_ttl(&s) < PERSISTENT_THRESHOLD);
    s.client.supply_usdc(&s.supplier, &1_000_i128);
    assert_eq!(instance_ttl(&s), PERSISTENT_BUMP);
}

#[test]
fn refresh_protocol_ttl_extends_the_instance_to_the_full_window() {
    let s = setup_testnet_ttl();
    advance(&s, 100_000);
    assert!(instance_ttl(&s) > PERSISTENT_THRESHOLD);
    s.client.refresh_protocol_ttl();
    assert_eq!(instance_ttl(&s), PERSISTENT_BUMP);
}

#[test]
fn the_guardian_stays_live_as_long_as_the_config() {
    // The guardian lives in instance storage, so its TTL is the instance's,
    // which every call that reads Config tops back up to the Config window.
    // The test environment does not archive an expired instance, so the
    // check is on that TTL: across several windows of ordinary activity it is
    // refreshed each time, and the guardian is still set and can pause.
    let s = setup_testnet_ttl();
    let guardian = Address::generate(&s.env);
    s.client.set_guardian(&s.admin, &Some(guardian.clone()));
    assert_eq!(instance_ttl(&s), PERSISTENT_BUMP);
    for _ in 0..4 {
        advance(&s, PERSISTENT_BUMP - PERSISTENT_THRESHOLD + 1);
        assert!(instance_ttl(&s) < PERSISTENT_THRESHOLD);
        s.client.supply_usdc(&s.supplier, &1_000_i128);
        assert_eq!(instance_ttl(&s), PERSISTENT_BUMP);
    }
    assert_eq!(s.client.get_guardian(), Some(guardian.clone()));
    s.client.guardian_pause(&guardian);
    assert!(is_paused(&s));
}

// ── Position views project accrued interest ──────────────────────────────────
//
// `get_position` and `get_health_ratio_bp` bring an `Active` position's debt
// up to the current ledger in memory, exactly as the next write would, while
// the stored entry only changes when a write runs.

/// Collateral value of the test deposit (500_000 sats at $60_000), in stroops.
const TEST_COLLATERAL_STROOPS: i128 = 3_000_000_000;

/// The position as stored, without any projection.
fn stored_position(s: &Setup, outpoint: &Outpoint) -> Position {
    s.env.as_contract(&s.client.address, || {
        crate::storage::get_position(&s.env, outpoint, crate::storage::entry_ttl(&s.env)).unwrap()
    })
}

/// The position as the next write would see it: stored entry plus
/// `accrue_position_interest`, computed without saving anything.
fn position_at_next_write(s: &Setup, outpoint: &Outpoint) -> Position {
    s.env.as_contract(&s.client.address, || {
        let mut pos = crate::storage::get_position(&s.env, outpoint, crate::storage::entry_ttl(&s.env)).unwrap();
        let mut proto = crate::storage::get_protocol(&s.env);
        crate::accrue_position_interest(&s.env, &mut pos, &mut proto);
        pos
    })
}

/// Every field of two positions, compared (`Position` has no `PartialEq`).
fn assert_same_position(a: &Position, b: &Position) {
    assert_eq!(a.btc_txid, b.btc_txid);
    assert_eq!(a.btc_satoshis, b.btc_satoshis);
    assert_eq!(a.usdc_debt, b.usdc_debt);
    assert_eq!(a.p2wsh_script_pubkey, b.p2wsh_script_pubkey);
    assert_eq!(a.timelock_height, b.timelock_height);
    assert_eq!(a.last_update_ledger, b.last_update_ledger);
    assert_eq!(a.debt_index, b.debt_index);
    assert_eq!(a.depositor, b.depositor);
    assert_eq!(a.status, b.status);
    assert_eq!(a.user_pubkey, b.user_pubkey);
    assert_eq!(a.collateral_vout, b.collateral_vout);
    assert_eq!(a.maturity_height, b.maturity_height);
}

/// A borrowed position at the default 75% pool utilization.
fn borrowed_position(s: &Setup) -> (Outpoint, i128) {
    let outpoint = setup_with_supply_and_deposit(s, 2_654_000_000_i128);
    let borrow = 1_990_000_000_i128;
    s.client.borrow(&s.depositor, &outpoint, &borrow);
    (outpoint, borrow)
}

#[test]
fn get_position_returns_the_debt_the_next_write_sees() {
    let s = setup();
    let (outpoint, borrow) = borrowed_position(&s);
    advance(&s, 6_311_520); // one year, no write

    let view = s.client.get_position(&outpoint).unwrap();
    let next = position_at_next_write(&s, &outpoint);
    assert!(view.usdc_debt > borrow, "interest accrued in the view");
    assert_same_position(&view, &next);
    assert_eq!(view.debt_index, s.client.get_borrow_index());
    assert_eq!(view.last_update_ledger, s.env.ledger().sequence());

    // The view wrote nothing.
    let stored = stored_position(&s, &outpoint);
    assert_eq!(stored.usdc_debt, borrow);
    assert!(stored.debt_index < view.debt_index);
}

#[test]
fn get_health_ratio_bp_uses_the_debt_the_next_write_sees() {
    let s = setup();
    let (outpoint, borrow) = borrowed_position(&s);
    advance(&s, 6_311_520);

    let next = position_at_next_write(&s, &outpoint);
    let health = s.client.get_health_ratio_bp(&outpoint);
    assert_eq!(health, crate::oracle::health_ratio_bp(TEST_COLLATERAL_STROOPS, next.usdc_debt));
    assert!(health < crate::oracle::health_ratio_bp(TEST_COLLATERAL_STROOPS, borrow));
}

#[test]
fn repaying_the_viewed_debt_closes_the_position() {
    let s = setup();
    let (outpoint, borrow) = borrowed_position(&s);
    advance(&s, 6_311_520);

    let shown = s.client.get_position(&outpoint).unwrap().usdc_debt;
    assert!(shown > borrow);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &shown);
    s.client.repay(&s.depositor, &outpoint, &shown);

    let pos = s.client.get_position(&outpoint).unwrap();
    assert_eq!(pos.status, PositionStatus::Closed);
    assert_eq!(pos.usdc_debt, 0);
}

#[test]
fn health_view_is_below_the_threshold_exactly_when_liquidate_succeeds() {
    let s = setup();
    let (outpoint, _) = borrowed_position(&s);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.keeper, &100_000_000_000_i128);
    let start = s.env.ledger().sequence();

    // First ledger at which the view reports the position as liquidatable.
    let health_at = |ledger: u32| {
        s.env.ledger().set_sequence_number(ledger);
        s.client.get_health_ratio_bp(&outpoint)
    };
    let (mut lo, mut hi) = (start, start + 60_000_000);
    assert!(health_at(lo) >= 12_000 && health_at(hi) < 12_000);
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        if health_at(mid) < 12_000 { hi = mid } else { lo = mid }
    }

    // One ledger before: the view says healthy and liquidate refuses.
    assert!(health_at(lo) >= 12_000);
    assert_eq!(s.client.try_liquidate(&s.keeper, &outpoint, &MAX_USDC_IN), Err(Ok(WritzLendError::PositionHealthy)));
    // From the crossing ledger on: the view says liquidatable and liquidate succeeds.
    assert!(health_at(hi) < 12_000);
    assert_eq!(try_liquidate(&s, &outpoint), Ok(()));
    assert_eq!(s.client.get_position(&outpoint).unwrap().status, PositionStatus::Liquidating);
}

#[test]
fn closed_and_liquidated_positions_are_returned_as_stored() {
    // Closed.
    let s = setup();
    let (outpoint, _) = borrowed_position(&s);
    let debt = s.client.get_position(&outpoint).unwrap().usdc_debt;
    s.client.repay(&s.depositor, &outpoint, &debt);
    advance(&s, 6_311_520);
    let view = s.client.get_position(&outpoint).unwrap();
    assert_eq!(view.status, PositionStatus::Closed);
    assert_same_position(&view, &stored_position(&s, &outpoint));
    assert_eq!(s.client.get_health_ratio_bp(&outpoint), i128::MAX);

    // Being liquidated, then liquidated.
    let s = setup();
    let (outpoint, _) = borrowed_position(&s);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.keeper, &100_000_000_000_i128);
    advance(&s, 25_000_000);
    s.client.liquidate(&s.keeper, &outpoint, &MAX_USDC_IN);
    advance(&s, 6_311_520);
    let view = s.client.get_position(&outpoint).unwrap();
    assert_eq!(view.status, PositionStatus::Liquidating);
    assert!(view.usdc_debt > 0);
    assert_same_position(&view, &stored_position(&s, &outpoint));
    assert_eq!(try_settle(&s, &outpoint), Ok(()));
    advance(&s, 6_311_520);
    let view = s.client.get_position(&outpoint).unwrap();
    assert_eq!((view.status.clone(), view.usdc_debt), (PositionStatus::Liquidated, 0));
    assert_same_position(&view, &stored_position(&s, &outpoint));
}

// ── Admin setter events ──────────────────────────────────────────────────────

#[test]
fn set_max_total_borrowed_emits_max_total_borrowed_set() {
    use crate::events::MaxTotalBorrowedSetEvent;
    use soroban_sdk::Event as _;

    let s = setup();
    s.client.set_max_total_borrowed(&s.admin, &400_000_000_i128);
    let expected = MaxTotalBorrowedSetEvent { admin: s.admin.clone(), max_total_borrowed: 400_000_000 };
    assert_eq!(last_pool_event(&s), expected.to_xdr(&s.env, &s.client.address));
}

#[test]
fn set_borrow_timelock_margin_emits_borrow_timelock_margin_set() {
    use crate::events::BorrowTimelockMarginSetEvent;
    use soroban_sdk::Event as _;

    let s = setup();
    s.client.set_borrow_timelock_margin(&s.admin, &5_000);
    let expected = BorrowTimelockMarginSetEvent { admin: s.admin.clone(), borrow_timelock_margin_blocks: 5_000 };
    assert_eq!(last_pool_event(&s), expected.to_xdr(&s.env, &s.client.address));
}

#[test]
fn set_max_tip_age_emits_max_tip_age_set() {
    use crate::events::MaxTipAgeSetEvent;
    use soroban_sdk::Event as _;

    let s = setup();
    s.client.set_max_tip_age(&s.admin, &3_600);
    let expected = MaxTipAgeSetEvent { admin: s.admin.clone(), max_tip_age_secs: 3_600 };
    assert_eq!(last_pool_event(&s), expected.to_xdr(&s.env, &s.client.address));
}

#[test]
fn set_relayer_emits_relayer_set() {
    use crate::events::RelayerSetEvent;
    use soroban_sdk::Event as _;

    let s = setup();
    let new_relayer = Address::generate(&s.env);
    s.client.set_relayer(&s.admin, &new_relayer);
    let expected = RelayerSetEvent { admin: s.admin.clone(), new_relayer };
    assert_eq!(last_pool_event(&s), expected.to_xdr(&s.env, &s.client.address));
}

#[test]
fn set_spv_contract_emits_spv_contract_set() {
    use crate::events::SpvContractSetEvent;
    use soroban_sdk::Event as _;

    let s = setup();
    let new_spv_contract = Address::generate(&s.env);
    s.client.set_spv_contract(&s.admin, &new_spv_contract);
    let expected = SpvContractSetEvent { admin: s.admin.clone(), new_spv_contract };
    assert_eq!(last_pool_event(&s), expected.to_xdr(&s.env, &s.client.address));
}

