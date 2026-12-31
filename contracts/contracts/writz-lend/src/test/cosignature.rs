//! The protocol's signature for the rung a liquidation selected:
//! `publish_rung_cosignature` checks and stores it, `get_liquidation_tx`
//! returns the transaction it completes.

use k256::ecdsa::hazmat::SignPrimitive;
use std::format;

use soroban_sdk::{
    testutils::{AuthorizedFunction, AuthorizedInvocation},
    Event as _, IntoVal, Symbol,
};

use super::{
    ladder::{array, assert_call_resources, bytes, vector, vector_key, Case},
    liquidation::liquidated_on_rung,
    *,
};
use crate::{events::RungCosignedEvent, storage::DataKey};

/// The rung the negative vectors change.
const RUNG: u32 = 3;

/// The protocol's signature for a rung of the vectors' position.
fn protocol_sig(env: &Env, rung: u32) -> BytesN<65> {
    array(env, &vector(&format!("signature-main-rung-{rung}-protocol"))["expected"]["sig_65"])
}

/// Submitted by an account with no role in the pool.
fn cosign(s: &Setup, outpoint: &Outpoint, rung: u32, sig: &BytesN<65>) -> Result<(), WritzLendError> {
    match s.client.try_publish_rung_cosignature(&Address::generate(&s.env), outpoint, &rung, sig) {
        Ok(Ok(())) => Ok(()),
        Err(Ok(error)) => Err(error),
        other => panic!("unexpected publish_rung_cosignature result: {other:?}"),
    }
}

fn assert_not_cosigned(s: &Setup, outpoint: &Outpoint) {
    assert!(!s.client.is_rung_cosigned(outpoint));
    assert_eq!(s.client.get_liquidation_tx(outpoint), None);
}

#[test]
fn cosign_selected_rung_accepted() {
    let (case, outpoint, receipt) = liquidated_on_rung(RUNG);
    let (s, env) = (&case.s, &case.s.env);
    assert_not_cosigned(s, &outpoint);
    let state = || format!("{:?} {:?}", s.client.get_position(&outpoint), s.client.get_escrow(&outpoint));
    let before = state();
    let sig = protocol_sig(env, RUNG);

    // It also works while the pool is paused, for an account with no role.
    s.client.set_paused(&s.admin, &true);
    let anyone = Address::generate(env);
    s.client.publish_rung_cosignature(&anyone, &outpoint, &RUNG, &sig);
    assert_eq!(env.auths(), std::vec![(anyone.clone(), AuthorizedInvocation {
        function: AuthorizedFunction::Contract((
            s.client.address.clone(),
            Symbol::new(env, "publish_rung_cosignature"),
            (&anyone, &outpoint, RUNG, &sig).into_val(env),
        )),
        sub_invocations: std::vec![],
    })]);
    let expected = RungCosignedEvent {
        txid: outpoint.txid.clone(),
        vout: outpoint.vout,
        rung: RUNG,
        rung_txid: receipt.rung_txid,
        sig,
    };
    assert_eq!(pool_events(s), std::vec![expected.to_xdr(env, &s.client.address)]);

    assert!(s.client.is_rung_cosigned(&outpoint));
    assert_eq!(state(), before);
}

#[test]
#[should_panic(expected = "Unauthorized")]
fn cosign_without_the_submitters_authorization_refused() {
    let (case, outpoint, _) = liquidated_on_rung(RUNG);
    let s = &case.s;
    s.env.set_auths(&[]);
    s.client.publish_rung_cosignature(&s.relayer, &outpoint, &RUNG, &protocol_sig(&s.env, RUNG));
}

/// The transaction of every rung, byte for byte as the vectors have it, which
/// are the ones Bitcoin Core accepted.
#[test]
fn liquidation_tx_matches_vector() {
    for rung in 0..10 {
        let (case, outpoint, _) = liquidated_on_rung(rung);
        let (s, env) = (&case.s, &case.s.env);
        assert_eq!(cosign(s, &outpoint, rung, &protocol_sig(env, rung)), Ok(()));
        let signed = bytes(env, &vector(&format!("witness-main-rung-{rung}"))["expected"]["signed_tx"]);
        assert_eq!(s.client.get_liquidation_tx(&outpoint), Some(signed.clone()), "rung {rung}");

        // Still there once the liquidation settles.
        assert_eq!(try_settle(s, &outpoint), Ok(()));
        assert_eq!(s.client.get_liquidation_tx(&outpoint), Some(signed), "rung {rung}");
        assert!(s.client.is_rung_cosigned(&outpoint));
    }
}

/// A valid signature of the protocol for any other rung gives nothing, whichever
/// rung the call names.
#[test]
fn cosign_unselected_rung_refused() {
    let (case, outpoint, _) = liquidated_on_rung(RUNG);
    let s = &case.s;
    for other in (0..10).filter(|rung| *rung != RUNG) {
        let sig = protocol_sig(&s.env, other);
        assert_eq!(cosign(s, &outpoint, other, &sig), Err(WritzLendError::RungNotSelected), "rung {other}");
        assert_eq!(cosign(s, &outpoint, RUNG, &sig), Err(WritzLendError::CosignatureInvalid), "rung {other}");
    }
    for unknown in [10, u32::MAX] {
        let sig = protocol_sig(&s.env, RUNG);
        assert_eq!(cosign(s, &outpoint, unknown, &sig), Err(WritzLendError::RungNotSelected));
    }
    assert_not_cosigned(s, &outpoint);
}

#[test]
fn cosign_rung_without_liquidation_refused() {
    let case = Case::main();
    let s = &case.s;
    s.client.supply_usdc(&s.supplier, &10_000_000_000_i128);
    let outpoint = case.deposit().unwrap();
    s.client.borrow(&s.depositor, &outpoint, &100_000_000_i128);
    for rung in 0..10 {
        let result = cosign(s, &outpoint, rung, &protocol_sig(&s.env, rung));
        assert_eq!(result, Err(WritzLendError::CosignTargetNotOpen), "rung {rung}");
    }
    assert_not_cosigned(s, &outpoint);

    let unknown = Outpoint { vout: outpoint.vout + 1, ..outpoint };
    let result = cosign(s, &unknown, 0, &protocol_sig(&s.env, 0));
    assert_eq!(result, Err(WritzLendError::PositionNotFound));
    assert_not_cosigned(s, &unknown);
}

#[test]
fn cosign_without_a_ladder_refused() {
    let (case, outpoint, _) = liquidated_on_rung(RUNG);
    let s = &case.s;
    s.env.as_contract(&s.client.address, || {
        s.env.storage().persistent().remove(&DataKey::Ladder(outpoint.clone()))
    });
    let result = cosign(s, &outpoint, RUNG, &protocol_sig(&s.env, RUNG));
    assert_eq!(result, Err(WritzLendError::LadderMissing));
    assert_not_cosigned(s, &outpoint);
}

#[test]
fn cosign_after_settlement_refused() {
    let (case, outpoint, _) = liquidated_on_rung(RUNG);
    let s = &case.s;
    assert_eq!(try_settle(s, &outpoint), Ok(()));
    let result = cosign(s, &outpoint, RUNG, &protocol_sig(&s.env, RUNG));
    assert_eq!(result, Err(WritzLendError::CosignTargetNotOpen));
    assert_not_cosigned(s, &outpoint);
}

#[test]
fn cosign_on_closed_position_refused() {
    let case = Case::main();
    let s = &case.s;
    let outpoint = case.deposit().unwrap();
    s.client.repay(&s.depositor, &outpoint, &0_i128);
    assert_eq!(s.client.get_position(&outpoint).unwrap().status, PositionStatus::Closed);
    let result = cosign(s, &outpoint, 0, &protocol_sig(&s.env, 0));
    assert_eq!(result, Err(WritzLendError::CosignTargetNotOpen));
    assert_not_cosigned(s, &outpoint);
}

#[test]
fn cosign_wrong_key_refused() {
    let (case, outpoint, _) = liquidated_on_rung(RUNG);
    let s = &case.s;
    let sigs = [
        &vector("signature-main-rung-3-user")["expected"]["sig_65"],
        &vector("negative-wrong-key")["input"]["sig_65"],
    ];
    for sig in sigs {
        let result = cosign(s, &outpoint, RUNG, &array(&s.env, sig));
        assert_eq!(result, Err(WritzLendError::CosignatureInvalid));
    }
    assert_not_cosigned(s, &outpoint);
}

/// The protocol's key over the selected rung with a sighash flag other than
/// ALL, which would let someone change its outputs or add inputs.
#[test]
fn cosign_wrong_sighash_flag_refused() {
    let (case, outpoint, _) = liquidated_on_rung(RUNG);
    let s = &case.s;
    let key = vector_key(&s.env, "writz ladder test protocol");
    let sign = |sighash: &serde_json::Value| {
        let sighash: BytesN<32> = array(&s.env, sighash);
        let (signature, recovery_id) = key.sign_prehash_recoverable(&sighash.to_array()).unwrap();
        let mut sig = [recovery_id.to_byte(); 65];
        sig[..64].copy_from_slice(&signature.to_bytes());
        BytesN::from_array(&s.env, &sig)
    };
    for id in ["negative-sighash-none", "negative-sighash-single", "negative-sighash-all-acp"] {
        let vector = vector(id);
        assert_eq!(vector["input"]["base"], "tx-main-rung-3", "{id}");
        let result = cosign(s, &outpoint, RUNG, &sign(&vector["input"]["signed_sighash"]));
        assert_eq!(result, Err(WritzLendError::CosignatureInvalid), "{id}");
    }
    assert_not_cosigned(s, &outpoint);
    // Signed the same way over the digest with ALL, it is accepted.
    let all = &vector("signature-main-rung-3-protocol")["input"]["sighash"];
    assert_eq!(cosign(s, &outpoint, RUNG, &sign(all)), Ok(()));
}

/// The same signature with n - s verifies too, but nodes do not relay it.
#[test]
fn cosign_high_s_refused() {
    let (case, outpoint, _) = liquidated_on_rung(RUNG);
    let s = &case.s;
    let mut sig = protocol_sig(&s.env, RUNG).to_array();
    let signature = k256::ecdsa::Signature::from_slice(&sig[..64]).unwrap();
    let high = k256::ecdsa::Signature::from_scalars(signature.r().to_bytes(), (-*signature.s()).to_bytes()).unwrap();
    sig[..64].copy_from_slice(&high.to_bytes());
    sig[64] ^= 1;
    let result = cosign(s, &outpoint, RUNG, &BytesN::from_array(&s.env, &sig));
    assert_eq!(result, Err(WritzLendError::LadderSignatureHighS));
    assert_not_cosigned(s, &outpoint);
}

#[test]
fn cosign_bad_recovery_id_refused() {
    let (case, outpoint, _) = liquidated_on_rung(RUNG);
    let s = &case.s;
    let valid = protocol_sig(&s.env, RUNG).to_array();
    for recovery_id in [valid[64] ^ 1, 4, 255] {
        let mut sig = valid;
        sig[64] = recovery_id;
        let result = cosign(s, &outpoint, RUNG, &BytesN::from_array(&s.env, &sig));
        assert_eq!(result, Err(WritzLendError::CosignatureInvalid), "{recovery_id}");
    }
    assert_not_cosigned(s, &outpoint);
}

/// ECDSA has many valid signatures for one message, so a second one could
/// replace a transaction already broadcast with another of the same txid.
#[test]
fn cosign_second_signature_does_not_overwrite() {
    let (case, outpoint, _) = liquidated_on_rung(RUNG);
    let s = &case.s;
    let first = protocol_sig(&s.env, RUNG);
    assert_eq!(cosign(s, &outpoint, RUNG, &first), Ok(()));
    let stored = s.client.get_liquidation_tx(&outpoint);

    // Valid too: the same key over the same rung, with another nonce.
    let sighash: BytesN<32> = array(&s.env, &vector("signature-main-rung-3-protocol")["input"]["sighash"]);
    let (signature, recovery_id) = vector_key(&s.env, "writz ladder test protocol")
        .as_nonzero_scalar()
        .try_sign_prehashed(k256::Scalar::from(7u64), &sighash.to_array().into())
        .unwrap();
    let mut second = [recovery_id.unwrap().to_byte(); 65];
    second[..64].copy_from_slice(&signature.to_bytes());
    let second = BytesN::from_array(&s.env, &second);
    assert_ne!(first, second);
    for again in [&second, &first, &BytesN::from_array(&s.env, &[0xff; 65])] {
        assert_eq!(cosign(s, &outpoint, RUNG, again), Err(WritzLendError::AlreadyCosigned));
    }
    assert_eq!(s.client.get_liquidation_tx(&outpoint), stored);

    // On a liquidation with no co-signature yet, the second one is accepted.
    let (other, outpoint, _) = liquidated_on_rung(RUNG);
    let second = BytesN::from_array(&other.s.env, &second.to_array());
    assert_eq!(cosign(&other.s, &outpoint, RUNG, &second), Ok(()));
}

/// Prints the figures with
/// `cargo test -p writz-lend cosignature_resources -- --nocapture`.
#[test]
fn cosignature_resources() {
    let (case, outpoint, _) = liquidated_on_rung(RUNG);
    let s = &case.s;
    s.client.publish_rung_cosignature(&s.relayer, &outpoint, &RUNG, &protocol_sig(&s.env, RUNG));
    assert_call_resources(&s.env, "rung co-signature");
    s.client.get_liquidation_tx(&outpoint).unwrap();
    assert_call_resources(&s.env, "get_liquidation_tx");
}
