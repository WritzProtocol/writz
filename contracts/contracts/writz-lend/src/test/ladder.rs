//! The pre-signed liquidation transactions `deposit` requires and `borrow`
//! relies on, checked against `test-vectors/ladder/v1.json`, the file the
//! `spv-types` and `bitcoin-script` suites read too.

use serde_json::Value;
use soroban_sdk::Event as _;
use std::{format, println, string::String};

use super::*;
use crate::{
    events::LadderStoredEvent,
    storage::DataKey,
    types::{Config, LadderView},
};

const FILE: &str = include_str!("../../../../../test-vectors/ladder/v1.json");

/// The position every contract-level vector is a change of.
const BASE: &str = "tx-main-rung-0";

pub(super) fn vector(id: &str) -> Value {
    let file: Value = serde_json::from_str(FILE).unwrap();
    file["vectors"].as_array().unwrap().iter().find(|v| v["id"] == id).unwrap_or_else(|| panic!("{id}")).clone()
}

pub(super) fn bytes(env: &Env, hex: &Value) -> Bytes {
    let hex = hex.as_str().unwrap();
    let raw: std::vec::Vec<u8> =
        (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
    Bytes::from_slice(env, &raw)
}

pub(super) fn array<const N: usize>(env: &Env, hex: &Value) -> BytesN<N> {
    bytes(env, hex).try_into().unwrap()
}

fn sats(value: &Value) -> u64 {
    value.as_str().unwrap().parse().unwrap()
}

/// The error a vector names.
fn error_of(vector: &Value) -> WritzLendError {
    match vector["expected"]["rust_error"].as_str().unwrap() {
        "LadderMissing" => WritzLendError::LadderMissing,
        "LadderLength" => WritzLendError::LadderLength,
        "LadderSignatureInvalid" => WritzLendError::LadderSignatureInvalid,
        "LadderSignatureHighS" => WritzLendError::LadderSignatureHighS,
        "LadderAmountTooSmall" => WritzLendError::LadderAmountTooSmall,
        "InvalidPayoutScript" => WritzLendError::InvalidPayoutScript,
        "InvalidKeeperScript" => WritzLendError::InvalidKeeperScript,
        "VaultOutputAmbiguous" => WritzLendError::VaultOutputAmbiguous,
        other => panic!("{other}"),
    }
}

/// Test keys are not in the file: each is sha256 of its label.
pub(super) fn vector_key(env: &Env, label: &str) -> k256::ecdsa::SigningKey {
    let secret = env.crypto().sha256(&Bytes::from_slice(env, label.as_bytes())).to_array();
    k256::ecdsa::SigningKey::from_slice(&secret).unwrap()
}

/// A deposit about to be made into a pool with its own keys. Tests change a
/// field and call `deposit`.
pub(super) struct Case {
    pub(super) s: Setup,
    user: k256::ecdsa::SigningKey,
    protocol: BytesN<33>,
    keeper_spk: Bytes,
    txid: BytesN<32>,
    raw_tx: Bytes,
    vout: u32,
    collateral_sats: u64,
    pub(super) timelock: u32,
    payout_spk: Bytes,
    sigs: Vec<BytesN<65>>,
}

impl Case {
    /// The vectors' position, with the borrower's signatures of the file.
    pub(super) fn main() -> Self {
        let mut s = setup();
        let env = s.env.clone();
        let base = &vector(BASE)["input"];
        let protocol = array(&env, &base["protocol_pubkey"]);
        let keeper_spk = bytes(&env, &base["keeper_spk"]);
        s.client = pool(&s, &protocol, &keeper_spk);
        let sigs = Vec::from_iter(&env, (0..10).map(|rung| {
            array(&env, &vector(&format!("signature-main-rung-{rung}-user"))["expected"]["sig_65"])
        }));
        let mut case = Case {
            user: vector_key(&env, "writz ladder test user"),
            protocol,
            keeper_spk,
            txid: array(&env, &base["outpoint"]["txid_internal"]),
            raw_tx: Bytes::new(&env),
            vout: base["outpoint"]["vout"].as_u64().unwrap() as u32,
            collateral_sats: sats(&base["collateral_sats"]),
            timelock: base["timelock_height"].as_u64().unwrap() as u32,
            payout_spk: bytes(&env, &base["payout_spk"]),
            sigs,
            s,
        };
        assert_eq!(case.vout, 1);
        assert_eq!(pubkey_of(&env, &case.user), array(&env, &base["user_pubkey"]));
        let vault = case.vault_spk(case.timelock);
        case.raw_tx = build_tx(&env, &[(7_000, &fake_p2wsh_spk(0x11, &env)), (case.collateral_sats, &vault)]);
        let spv = MockSpvClient::new(&env, &case.s.spv);
        spv.set_txid(&case.txid);
        spv.set_block(&(case.timelock - 5_000));
        spv.set_tip(&(case.timelock - 5_000));
        case
    }

    fn vault_spk(&self, timelock: u32) -> Bytes {
        let user = pubkey_of(&self.s.env, &self.user);
        spv_types::script::p2wsh_script_pubkey(&self.s.env, &self.protocol, &user, timelock)
    }

    /// Signs again every rung of the output the fields name.
    fn sign(&mut self) {
        let env = &self.s.env;
        let user = pubkey_of(env, &self.user);
        let digests = spv_types::ladder::rung_sighashes(env, &spv_types::ladder::LadderInput {
            outpoint_txid: &self.txid,
            vout: self.vout,
            collateral_sats: self.collateral_sats,
            witness_script: &spv_types::script::redeem_script(env, &self.protocol, &user, self.timelock),
            keeper_spk: &self.keeper_spk,
            payout_spk: &self.payout_spk,
        });
        self.sigs = Vec::from_iter(env, digests.unwrap().iter().map(|digest| sign_rung(env, &self.user, digest)));
    }

    pub(super) fn deposit(&self) -> Result<Outpoint, WritzLendError> {
        let (s, env) = (&self.s, &self.s.env);
        let key_sig = sign_with(env, &self.user, &s.client.address, &s.depositor, &self.txid);
        match s.client.try_deposit(
            &s.depositor, &fake_block_hash(env), &fake_proof(env), &0, &self.raw_tx, &self.vault_spk(self.timelock),
            &self.timelock, &pubkey_of(env, &self.user), &key_sig, &self.payout_spk, &self.sigs,
        ) {
            Ok(Ok(outpoint)) => Ok(outpoint),
            Err(Ok(error)) => Err(error),
            other => panic!("unexpected deposit result: {other:?}"),
        }
    }

    /// Requires `deposit` to fail with `error` before it calls
    /// `consume_writz_outpoint`, and to leave nothing stored.
    fn assert_refused(&self, error: WritzLendError, id: &str) {
        let s = &self.s;
        MockSpvClient::new(&s.env, &s.spv).refuse_consume();
        assert_eq!(self.deposit(), Err(error), "{id}");
        for vout in 0..3 {
            let outpoint = Outpoint { txid: self.txid.clone(), vout };
            assert!(s.client.get_position(&outpoint).is_none(), "{id}");
            assert!(s.client.get_ladder(&outpoint).is_none(), "{id}");
        }
    }
}

/// A pool like the setup's, with these keys.
fn pool(s: &Setup, protocol: &BytesN<33>, keeper_spk: &Bytes) -> WritzLendContractClient<'static> {
    let id = s.env.register(WritzLendContract, (
        s.admin.clone(), s.spv.clone(), s.usdc.clone(), s.oracle.clone(), s.keeper.clone(), keeper_spk.clone(),
        s.relayer.clone(), protocol.clone(), MAINNET_MIN_CONFIRMATIONS, crate::MIN_DEPOSIT_FLOOR_SATS,
        MAINNET_ENTRY_TTL,
    ));
    WritzLendContractClient::new(&s.env, &id)
}

/// Lowers the pool's minimum deposit below what its constructor accepts.
fn set_min_deposit(s: &Setup, min_deposit_satoshis: u64) {
    s.env.as_contract(&s.client.address, || {
        let config = crate::storage::get_config(&s.env).unwrap();
        crate::storage::set_config(&s.env, &Config { min_deposit_satoshis, ..config });
    });
}

// ── A valid ladder ───────────────────────────────────────────────────────────

#[test]
fn deposit_with_valid_ladder_stores_it() {
    let case = Case::main();
    let (s, env) = (&case.s, &case.s.env);
    let outpoint = case.deposit().unwrap();
    assert_eq!(outpoint, Outpoint { txid: case.txid.clone(), vout: 1 });

    let pos = s.client.get_position(&outpoint).unwrap();
    assert_eq!((pos.status, pos.collateral_vout, pos.btc_satoshis), (PositionStatus::Active, 1, 100_000));
    let rungs: std::vec::Vec<Value> = (0..10).map(|rung| vector(&format!("tx-main-rung-{rung}"))).collect();
    let rung_txids =
        Vec::from_iter(env, rungs.iter().map(|v| array::<32>(env, &v["expected"]["txid_internal"])));
    assert_eq!(s.client.get_ladder(&outpoint), Some(LadderView {
        collateral_vout: 1,
        collateral_sats: 100_000,
        payout_spk: case.payout_spk.clone(),
        keeper_spk: case.keeper_spk.clone(),
        sigs: case.sigs.clone(),
        rung_txids,
    }));
    for (rung, vector) in rungs.iter().enumerate() {
        let expected = bytes(env, &vector["expected"]["unsigned_tx"]);
        assert_eq!(s.client.get_rung_tx(&outpoint, &(rung as u32)), Some(expected), "rung {rung}");
    }
}

#[test]
fn ladder_views_return_none_for_an_unknown_position_or_rung() {
    let case = Case::main();
    let outpoint = case.deposit().unwrap();
    for rung in [10, u32::MAX] {
        assert_eq!(case.s.client.get_rung_tx(&outpoint, &rung), None);
    }
    let other = Outpoint { vout: 0, ..outpoint };
    assert_eq!(case.s.client.get_ladder(&other), None);
    assert_eq!(case.s.client.get_rung_tx(&other, &0), None);
}

#[test]
fn deposit_emits_ladder_stored_event() {
    let case = Case::main();
    let outpoint = case.deposit().unwrap();
    let events = pool_events(&case.s);
    let view = case.s.client.get_ladder(&outpoint).unwrap();
    let expected = LadderStoredEvent {
        txid: outpoint.txid,
        vout: 1,
        payout_spk: case.payout_spk.clone(),
        keeper_spk: case.keeper_spk.clone(),
        rung_txids: view.rung_txids,
        sigs: case.sigs.clone(),
    };
    assert_eq!(events.len(), 2);
    assert_eq!(events[1], expected.to_xdr(&case.s.env, &case.s.client.address));
}

/// A keeper holds only what the contract stores: rebuilt from the position,
/// the ladder and the protocol key, every rung passes the borrower's
/// signature check.
#[test]
fn every_rung_can_be_rebuilt_from_contract_state() {
    let case = Case::main();
    let (s, env) = (&case.s, &case.s.env);
    let outpoint = case.deposit().unwrap();
    let pos = s.client.get_position(&outpoint).unwrap();
    let view = s.client.get_ladder(&outpoint).unwrap();
    let protocol = s.env.as_contract(&s.client.address, || crate::storage::get_config(env).unwrap().protocol_pubkey);
    let input = spv_types::ladder::LadderInput {
        outpoint_txid: &pos.btc_txid,
        vout: view.collateral_vout,
        collateral_sats: view.collateral_sats,
        witness_script: &spv_types::script::redeem_script(env, &protocol, &pos.user_pubkey, pos.timelock_height),
        keeper_spk: &view.keeper_spk,
        payout_spk: &view.payout_spk,
    };
    for (rung, digest) in spv_types::ladder::rung_sighashes(env, &input).unwrap().iter().enumerate() {
        let sig = view.sigs.get(rung as u32).unwrap();
        assert_eq!(spv_types::sig::check_signature(env, digest, &sig, &pos.user_pubkey), Ok(()));
        let txid = spv_types::ladder::rung_txid(env, &input, rung as u32).unwrap();
        assert_eq!(view.rung_txids.get(rung as u32), Some(txid));
    }
}

#[test]
fn deposit_accepts_each_payout_script_kind() {
    for prefix in [[0x00, 0x14], [0x00, 0x20], [0x51, 0x20]] {
        let mut case = Case::main();
        case.payout_spk = keeper_script(&case.s.env, &prefix, prefix[1] as usize);
        case.sign();
        let outpoint = case.deposit().unwrap();
        assert_eq!(case.s.client.get_ladder(&outpoint).unwrap().payout_spk, case.payout_spk);
    }
}

// ── Vectors the contract refuses ─────────────────────────────────────────────

const LENGTH: [&str; 2] = ["negative-missing-rung", "negative-extra-rung"];
const SIGHASH_FLAG: [&str; 3] = ["negative-sighash-none", "negative-sighash-single", "negative-sighash-all-acp"];
const OUTPUTS: [&str; 5] = [
    "negative-amount-collateral", "negative-amount-outputs", "negative-output-order", "negative-payout",
    "negative-keeper-script",
];
const OUTPOINT: [&str; 2] = ["negative-outpoint-txid", "negative-outpoint-vout"];
const RECOVERY_ID: [&str; 2] = ["negative-bad-recovery-id", "negative-recovery-id-out-of-range"];
const PAYOUT_SCRIPT: [&str; 3] = ["negative-payout-p2pkh", "negative-payout-vault", "negative-payout-keeper"];
const SINGLE: [&str; 9] = [
    "negative-no-rungs", "negative-locktime", "negative-sequence", "negative-version", "negative-high-s",
    "negative-wrong-key", "negative-dust", "negative-keeper-p2pkh", "negative-two-vault-outputs",
];

/// Every negative vector of the file is in one of the lists the tests below
/// use, so a vector added to it cannot go untested here.
#[test]
fn every_negative_vector_is_refused_by_the_contract() {
    let mut tested = [
        &LENGTH[..], &SIGHASH_FLAG, &OUTPUTS, &OUTPOINT, &RECOVERY_ID, &PAYOUT_SCRIPT, &SINGLE,
    ].concat();
    let file: Value = serde_json::from_str(FILE).unwrap();
    let mut ids: std::vec::Vec<&str> = file["vectors"].as_array().unwrap().iter()
        .filter(|v| v["kind"] == "negative")
        .map(|v| v["id"].as_str().unwrap())
        .collect();
    tested.sort();
    ids.sort();
    assert_eq!(tested, ids);
}

/// Replaces rung 3 of a valid ladder with the signature of each vector.
fn assert_signatures_refused(ids: &[&str], error: WritzLendError) {
    for id in ids {
        let vector = vector(id);
        assert_eq!(vector["input"]["base"], "tx-main-rung-3", "{id}");
        assert_eq!(error_of(&vector), error, "{id}");
        let mut case = Case::main();
        case.sigs.set(3, array(&case.s.env, &vector["input"]["sig_65"]));
        case.assert_refused(error, id);
    }
}

fn assert_submission_refused(id: &str, error: WritzLendError) {
    let vector = vector(id);
    assert_eq!(error_of(&vector), error, "{id}");
    let mut case = Case::main();
    let sigs = vector["input"]["sigs_65"].as_array().unwrap();
    case.sigs = Vec::from_iter(&case.s.env, sigs.iter().map(|sig| array(&case.s.env, sig)));
    case.assert_refused(error, id);
}

#[test]
fn deposit_without_ladder_refused() {
    assert_submission_refused("negative-no-rungs", WritzLendError::LadderMissing);
}

#[test]
fn deposit_with_missing_or_extra_rung_refused() {
    for id in LENGTH {
        assert_submission_refused(id, WritzLendError::LadderLength);
    }
}

#[test]
fn ladder_signature_wrong_sighash_flag_refused() {
    assert_signatures_refused(&SIGHASH_FLAG, WritzLendError::LadderSignatureInvalid);
}

#[test]
fn ladder_signature_wrong_locktime_refused() {
    assert_signatures_refused(&["negative-locktime"], WritzLendError::LadderSignatureInvalid);
}

#[test]
fn ladder_signature_wrong_sequence_refused() {
    assert_signatures_refused(&["negative-sequence"], WritzLendError::LadderSignatureInvalid);
}

#[test]
fn ladder_signature_wrong_version_refused() {
    assert_signatures_refused(&["negative-version"], WritzLendError::LadderSignatureInvalid);
}

#[test]
fn ladder_signature_wrong_outputs_refused() {
    assert_signatures_refused(&OUTPUTS, WritzLendError::LadderSignatureInvalid);
}

#[test]
fn ladder_signature_wrong_outpoint_refused() {
    assert_signatures_refused(&OUTPOINT, WritzLendError::LadderSignatureInvalid);
}

#[test]
fn ladder_signature_high_s_refused() {
    assert_signatures_refused(&["negative-high-s"], WritzLendError::LadderSignatureHighS);
}

#[test]
fn ladder_signature_wrong_key_refused() {
    assert_signatures_refused(&["negative-wrong-key"], WritzLendError::LadderSignatureInvalid);
}

#[test]
fn ladder_signature_bad_recovery_id_refused() {
    assert_signatures_refused(&RECOVERY_ID, WritzLendError::LadderSignatureInvalid);
}

/// Each rung has its own signature: one bad signature refuses the ladder
/// wherever it is, and valid signatures in another order are bad ones.
#[test]
fn every_rung_signature_is_checked_in_its_place() {
    let stranger = vector_key(&Env::default(), "writz ladder test stranger");
    for rung in 0..10 {
        let mut case = Case::main();
        case.sigs.set(rung, case.sigs.get((rung + 1) % 10).unwrap());
        case.assert_refused(WritzLendError::LadderSignatureInvalid, &format!("repeated at {rung}"));
    }
    let mut case = Case::main();
    let (user, sigs) = (case.user.clone(), case.sigs.clone());
    case.user = stranger;
    // A whole ladder by another key, for a deposit locked to the borrower's.
    case.sign();
    let by_stranger = core::mem::replace(&mut case.sigs, sigs);
    case.user = user;
    assert!(by_stranger != case.sigs);
    case.sigs = by_stranger;
    case.assert_refused(WritzLendError::LadderSignatureInvalid, "stranger");
}

/// An r that no curve point has makes the host abort the call instead of
/// returning an error. Nothing is stored, and a valid ladder still deposits.
#[test]
fn a_signature_the_host_cannot_recover_reverts_the_deposit() {
    let mut case = Case::main();
    let valid = case.sigs.clone();
    let mut sig = valid.get(3).unwrap().to_array();
    sig[..32].fill(0);
    sig[31] = 5; // 5^3 + 7 is not a square modulo p.
    case.sigs.set(3, BytesN::from_array(&case.s.env, &sig));
    let refused = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| case.deposit()));
    assert!(refused.is_err());
    let outpoint = Outpoint { txid: case.txid.clone(), vout: case.vout };
    assert!(case.s.client.get_position(&outpoint).is_none());
    assert!(case.s.client.get_ladder(&outpoint).is_none());
    case.sigs = valid;
    assert_eq!(case.deposit(), Ok(outpoint));
}

#[test]
fn ladder_amount_below_dust_refused() {
    let id = "negative-dust";
    let dust = vector(id);
    let payout = &vector(dust["input"]["base"].as_str().unwrap())["input"]["payout_spk"];
    let below = sats(&dust["input"]["change"]["collateral_sats"]);
    assert_eq!(below, crate::MIN_DEPOSIT_FLOOR_SATS - 1);

    let case_for = |collateral_sats: u64, min_deposit: Option<u64>| {
        let mut case = Case::main();
        case.payout_spk = bytes(&case.s.env, payout);
        case.collateral_sats = collateral_sats;
        let vault = case.vault_spk(case.timelock);
        case.raw_tx = build_tx(&case.s.env, &[(7_000, &fake_p2wsh_spk(0x11, &case.s.env)), (collateral_sats, &vault)]);
        if let Some(min_deposit) = min_deposit {
            set_min_deposit(&case.s, min_deposit);
        }
        case
    };
    // The constructor's floor refuses it first. The ladder is what refuses it
    // in a pool with a lower minimum.
    case_for(below, None).assert_refused(WritzLendError::DepositTooSmall, id);
    assert_eq!(error_of(&dust), WritzLendError::LadderAmountTooSmall);
    case_for(below, Some(1_000)).assert_refused(WritzLendError::LadderAmountTooSmall, id);

    // One satoshi more is enough, at the floor.
    let mut case = case_for(below + 1, None);
    case.sign();
    assert!(case.deposit().is_ok());
}

#[test]
fn deposit_invalid_payout_script_refused() {
    for id in PAYOUT_SCRIPT {
        let vector = vector(id);
        let mut case = Case::main();
        case.payout_spk = bytes(&case.s.env, &vector["input"]["change"]["payout_spk"]);
        match id {
            "negative-payout-vault" => assert_eq!(case.payout_spk, case.vault_spk(case.timelock)),
            "negative-payout-keeper" => assert_eq!(case.payout_spk, case.keeper_spk),
            _ => {}
        }
        // Signed over that payout where a rung can pay it, so the script alone
        // is what is refused.
        if spv_types::ladder::output_script_kind(&case.payout_spk).is_some() {
            case.sign();
        }
        assert_eq!(error_of(&vector), WritzLendError::InvalidPayoutScript, "{id}");
        case.assert_refused(WritzLendError::InvalidPayoutScript, id);
    }
}

#[test]
fn constructor_refuses_the_keeper_script_no_rung_can_pay() {
    let vector = vector("negative-keeper-p2pkh");
    let code = error_of(&vector) as u32;
    let refused = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let s = setup();
        pool(&s, &fake_protocol_pubkey(&s.env), &bytes(&s.env, &vector["input"]["change"]["keeper_spk"]));
    }))
    .unwrap_err();
    let message = refused.downcast_ref::<String>().unwrap();
    assert!(message.contains(&format!("Error(Contract, #{code})")), "{message}");
}

#[test]
fn deposit_with_two_vault_outputs_refused() {
    let id = "negative-two-vault-outputs";
    let vector = vector(id);
    let mut case = Case::main();
    assert_eq!(bytes(&case.s.env, &vector["input"]["vault_spk"]), case.vault_spk(case.timelock));
    case.raw_tx = bytes(&case.s.env, &vector["input"]["raw_tx"]);
    // The ladder of the first of the two outputs is valid.
    case.vout = 0;
    case.sign();
    assert_eq!(error_of(&vector), WritzLendError::VaultOutputAmbiguous);
    case.assert_refused(WritzLendError::VaultOutputAmbiguous, id);
}

// ── The ladder belongs to one position ───────────────────────────────────────

/// One transaction with two outputs of the same borrower and value, locked to
/// two heights: the ladder of each is refused for the other.
#[test]
fn a_ladder_is_valid_only_for_its_own_output() {
    let case_for = |deposited: usize, signed: usize| {
        let mut case = Case::main();
        let heights = [case.timelock, case.timelock + 1];
        let vaults = heights.map(|height| case.vault_spk(height));
        case.raw_tx = build_tx(&case.s.env, &[(100_000, &vaults[0]), (100_000, &vaults[1])]);
        (case.vout, case.timelock) = (signed as u32, heights[signed]);
        case.sign();
        (case.vout, case.timelock) = (deposited as u32, heights[deposited]);
        case
    };
    for (deposited, other) in [(0, 1), (1, 0)] {
        let refused = case_for(deposited, other);
        refused.assert_refused(WritzLendError::LadderSignatureInvalid, "other output");
        let outpoint = case_for(deposited, deposited).deposit().unwrap();
        assert_eq!(outpoint.vout, deposited as u32);
    }

    // The output index alone, with the script and the value unchanged.
    let mut case = Case::main();
    case.vout = 0;
    case.sign();
    case.assert_refused(WritzLendError::LadderSignatureInvalid, "other vout");
}

/// The same outpoint, value and keys under another timelock.
#[test]
fn a_ladder_is_valid_only_for_its_own_timelock() {
    let case_for = |deposited: u32, signed: u32| {
        let mut case = Case::main();
        let base = case.timelock;
        case.timelock = base + signed;
        case.sign();
        case.timelock = base + deposited;
        let vault = case.vault_spk(case.timelock);
        case.raw_tx = build_tx(&case.s.env, &[(7_000, &fake_p2wsh_spk(0x11, &case.s.env)), (100_000, &vault)]);
        case
    };
    for (deposited, other) in [(0, 1), (1, 0)] {
        case_for(deposited, other).assert_refused(WritzLendError::LadderSignatureInvalid, "other timelock");
        assert!(case_for(deposited, deposited).deposit().is_ok());
    }
}

/// The ladder pays the keeper of the pool it was signed for and spends a
/// script with that pool's protocol key.
#[test]
fn a_ladder_is_valid_only_for_its_own_pool() {
    let mut case = Case::main();
    case.s.client = pool(&case.s, &case.protocol, &fake_keeper_script(&case.s.env));
    case.assert_refused(WritzLendError::LadderSignatureInvalid, "other keeper");

    let mut case = Case::main();
    case.protocol = fake_protocol_pubkey(&case.s.env);
    case.s.client = pool(&case.s, &case.protocol, &case.keeper_spk);
    let vault = case.vault_spk(case.timelock);
    case.raw_tx = build_tx(&case.s.env, &[(7_000, &fake_p2wsh_spk(0x11, &case.s.env)), (100_000, &vault)]);
    case.assert_refused(WritzLendError::LadderSignatureInvalid, "other protocol key");
}

// ── Borrow ───────────────────────────────────────────────────────────────────

#[test]
fn borrow_without_ladder_refused() {
    let s = setup();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    s.client.borrow(&s.depositor, &outpoint, &100_000_000_i128);
    advance(&s, 1_000);
    s.env.as_contract(&s.client.address, || {
        s.env.storage().persistent().remove(&DataKey::Ladder(outpoint.clone()))
    });

    let usdc = TokenClient::new(&s.env, &s.usdc);
    let state = || {
        let stored = s.env.as_contract(&s.client.address, || {
            let ttl = crate::storage::entry_ttl(&s.env);
            (
                crate::storage::get_position(&s.env, &outpoint, ttl).unwrap(),
                crate::storage::get_protocol(&s.env),
            )
        });
        (format!("{stored:?}"), usdc.balance(&s.depositor), usdc.balance(&s.client.address))
    };
    let before = state();
    let result = s.client.try_borrow(&s.depositor, &outpoint, &100_000_000_i128);
    assert_eq!(result, Err(Ok(WritzLendError::LadderMissing)));
    assert_eq!(state(), before);
    assert_eq!(usdc.balance(&s.depositor), 100_000_000);
    assert_eq!(s.client.get_ladder(&outpoint), None);
    assert_eq!(s.client.get_rung_tx(&outpoint, &0), None);

    // The loan can still be repaid and closed.
    let debt = s.client.get_position(&outpoint).unwrap().usdc_debt;
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &debt);
    s.client.repay(&s.depositor, &outpoint, &debt);
    assert_eq!(s.client.get_position(&outpoint).unwrap().status, PositionStatus::Closed);
}

/// The ladder is looked at before the tip, the oracle or the pool, so the
/// refusal does not depend on them.
#[test]
fn borrow_checks_the_ladder_before_anything_it_calls() {
    let s = setup();
    let outpoint = do_deposit(&s);
    s.env.as_contract(&s.client.address, || {
        s.env.storage().persistent().remove(&DataKey::Ladder(outpoint.clone()))
    });
    MockSpvClient::new(&s.env, &s.spv).clear_tip();
    let borrow = |who: &Address| s.client.try_borrow(who, &outpoint, &100_000_000_i128);
    assert_eq!(borrow(&s.depositor), Err(Ok(WritzLendError::LadderMissing)));
    // Whether a ladder is stored is only answered to the depositor.
    assert_eq!(borrow(&s.supplier), Err(Ok(WritzLendError::Unauthorized)));
}

// ── Lifetime ─────────────────────────────────────────────────────────────────

/// Every call that extends the position extends its ladder to the same
/// ledger, whatever state the position is in.
#[test]
fn the_ladder_is_extended_with_the_position_on_every_path() {
    type Call = fn(&Setup, &Outpoint);
    let borrowed: Call = |s, o| s.client.borrow(&s.depositor, o, &1_000_000_000_i128);
    let closed: Call = |s, o| s.client.repay(&s.depositor, o, &0_i128);
    let unchanged: Call = |_, _| {};
    let liquidating: Call = |s, o| {
        s.client.borrow(&s.depositor, o, &1_000_000_000_i128);
        MockSpvClient::new(&s.env, &s.spv).set_tip(&TEST_MATURITY);
        s.client.liquidate(&s.keeper, o, &MAX_USDC_IN);
    };
    let paths: [(&str, Call, Call); 15] = [
        ("deposit of the same output", unchanged, |s, _| {
            // Refused, so it extends neither.
            assert_eq!(try_deposit_signed(s, &sign_deposit(s)), Err(WritzLendError::PositionAlreadyExists));
        }),
        ("borrow", unchanged, borrowed),
        ("repay", borrowed, |s, o| s.client.repay(&s.depositor, o, &1_000_000_i128)),
        ("repay in full", borrowed, |s, o| {
            let debt = s.client.get_position(o).unwrap().usdc_debt;
            StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &debt);
            s.client.repay(&s.depositor, o, &debt);
        }),
        ("close", unchanged, closed),
        ("liquidate", borrowed, |s, o| {
            MockSpvClient::new(&s.env, &s.spv).set_tip(&TEST_MATURITY);
            s.client.liquidate(&s.keeper, o, &MAX_USDC_IN);
        }),
        ("settle_liquidation", liquidating, |s, o| assert_eq!(try_settle(s, o), Ok(()))),
        ("quote_liquidation", borrowed, |s, o| {
            MockSpvClient::new(&s.env, &s.spv).set_tip(&TEST_MATURITY);
            s.client.quote_liquidation(o);
        }),
        ("write_off", borrowed, |s, o| {
            MockSpvClient::new(&s.env, &s.spv).set_tip(&(TEST_TIMELOCK - 287));
            s.client.write_off(o);
        }),
        ("publish_release_psbt", closed, |s, o| {
            s.client.publish_release_psbt(&s.relayer, o, &Bytes::from_slice(&s.env, &[0xaa; 260]));
        }),
        ("get_position", unchanged, |s, o| { s.client.get_position(o); }),
        ("get_health_ratio_bp", borrowed, |s, o| { s.client.get_health_ratio_bp(o); }),
        ("get_ladder", unchanged, |s, o| { s.client.get_ladder(o); }),
        ("get_rung_tx", unchanged, |s, o| { s.client.get_rung_tx(o, &0); }),
        ("refresh_position_ttl", unchanged, |s, o| { s.client.refresh_position_ttl(o); }),
    ];
    for (name, prepare, call) in paths {
        // Two windows: one the network minimum already covers, and a longer one.
        for window in [TESTNET_ENTRY_TTL, MAINNET_ENTRY_TTL] {
            let s = setup_full(1, 10_000, window);
            s.env.ledger().with_mut(|li| {
                li.min_persistent_entry_ttl = TESTNET_MIN_PERSISTENT_TTL;
                li.max_entry_ttl = TESTNET_MAX_ENTRY_TTL;
            });
            let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
            let ladder_ttl = || ttl_of(&s, &DataKey::Ladder(outpoint.clone()));
            assert_eq!(ladder_ttl(), position_ttl(&s, &outpoint), "{name}: deposit");
            prepare(&s, &outpoint);

            advance(&s, position_ttl(&s, &outpoint) - 10);
            assert_eq!((position_ttl(&s, &outpoint), ladder_ttl()), (10, 10), "{name}");
            call(&s, &outpoint);
            assert_eq!(ladder_ttl(), position_ttl(&s, &outpoint), "{name}");
            if !name.starts_with("deposit") {
                assert!(ladder_ttl() >= window - 1, "{name}");
            }

            // And after the window changes.
            s.client.set_entry_ttl(&s.admin, &(40 * crate::LEDGERS_PER_DAY));
            s.client.refresh_position_ttl(&outpoint);
            assert_eq!(ladder_ttl(), position_ttl(&s, &outpoint), "{name}: new window");
            // Early in the window only a refresh extends.
            advance(&s, 1_000);
            s.client.refresh_position_ttl(&outpoint);
            assert_eq!(ladder_ttl(), position_ttl(&s, &outpoint), "{name}: refresh");
            assert!(ladder_ttl() >= 40 * crate::LEDGERS_PER_DAY, "{name}: refresh");
        }
    }
}

/// A Stellar operation can extend one entry and not the other. The archived one
/// is restored by the call that needs it, never read as absent.
#[test]
fn an_archived_ladder_or_position_is_restored_never_read_as_absent() {
    let s = setup_testnet_ttl();
    let outpoint = setup_with_supply_and_deposit(&s, 10_000_000_000_i128);
    let ladder = s.client.get_ladder(&outpoint).unwrap();
    let (position_key, ladder_key) = (DataKey::Position(outpoint.clone()), DataKey::Ladder(outpoint.clone()));
    for (archived, live) in [(&ladder_key, &position_key), (&position_key, &ladder_key)] {
        let archive_one = || {
            s.env.as_contract(&s.client.address, || {
                s.env.storage().persistent().extend_ttl(live, 1_000_000, 1_000_000)
            });
            archive(&s, archived);
            assert!(ttl_of(&s, live) > 0);
        };
        archive_one();
        assert_eq!(try_deposit_signed(&s, &sign_deposit(&s)), Err(WritzLendError::PositionAlreadyExists));
        archive_one();
        let before = s.client.get_position(&outpoint).unwrap().usdc_debt;
        archive_one();
        s.client.borrow(&s.depositor, &outpoint, &100_000_000_i128);
        assert!(s.client.get_position(&outpoint).unwrap().usdc_debt >= before + 100_000_000);
        archive_one();
        assert_eq!(s.client.get_ladder(&outpoint).as_ref(), Some(&ladder));
        archive_one();
        assert!(s.client.get_rung_tx(&outpoint, &9).is_some());
    }
}

/// A closed position keeps its ladder, so its history can still be read.
#[test]
fn the_ladder_stays_after_the_position_closes() {
    let s = setup();
    let outpoint = do_deposit(&s);
    let ladder = s.client.get_ladder(&outpoint);
    s.client.repay(&s.depositor, &outpoint, &0_i128);
    assert!(ladder.is_some());
    assert_eq!(s.client.get_ladder(&outpoint), ladder);
}

// ── Resources ────────────────────────────────────────────────────────────────

/// Half of each per-transaction network limit (`stellar network settings`,
/// the same on testnet and mainnet). Every call of the liquidation path stays
/// under these, so there is room for what each network upgrade reprices.
const MAX_INSTRUCTIONS: i64 = 200_000_000;
const MAX_FOOTPRINT: u32 = 200;
const MAX_WRITE_BYTES: u32 = 66_048;
const MAX_EVENT_BYTES: u32 = 8_192;

/// Prints the resources of the last call and requires each to be under its
/// ceiling. The contracts run natively here, so the figures cover host
/// functions and storage, not Wasm execution: `scripts/deploy/e2e_local.mjs`
/// measures the deposit with the Wasm build.
pub(super) fn assert_call_resources(env: &Env, name: &str) {
    let r = env.cost_estimate().resources();
    let footprint = r.disk_read_entries + r.memory_read_entries + r.write_entries;
    println!(
        "{name:<34} cpu {:>10}  mem {:>9}  writes {:>2}  footprint {footprint:>3}  write bytes {:>5}  event bytes {:>5}",
        r.instructions, r.mem_bytes, r.write_entries, r.write_bytes, r.contract_events_size_bytes
    );
    assert!(r.instructions <= MAX_INSTRUCTIONS, "{name}: instructions");
    assert!(footprint <= MAX_FOOTPRINT, "{name}: footprint");
    assert!(r.write_bytes <= MAX_WRITE_BYTES, "{name}: write bytes");
    assert!(r.contract_events_size_bytes <= MAX_EVENT_BYTES, "{name}: event bytes");
}

/// Prints the figures with
/// `cargo test -p writz-lend deposit_with_ladder_resources -- --nocapture`.
#[test]
fn deposit_with_ladder_resources() {
    let case = Case::main();
    let s = &case.s;
    s.client.supply_usdc(&s.supplier, &10_000_000_000_i128);
    let outpoint = case.deposit().unwrap();
    assert_call_resources(&s.env, "deposit with a 10-rung ladder");
    s.client.borrow(&s.depositor, &outpoint, &100_000_000_i128);
    assert_call_resources(&s.env, "borrow");
    s.client.get_ladder(&outpoint).unwrap();
    assert_call_resources(&s.env, "get_ladder");
}
