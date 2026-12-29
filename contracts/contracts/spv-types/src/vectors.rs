//! Runs `ladder` and `sig` against `test-vectors/ladder/v1.json`, the file the
//! `bitcoin-script` suite reads too. Its format is documented in
//! `bitcoin-script/scripts/ladder_vectors.ts`.

extern crate std;

use k256::ecdsa::{Signature, SigningKey, VerifyingKey};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{Map, Value};
use soroban_sdk::{crypto::Hash, Bytes, BytesN, Env};
use std::{format, println, string::String, vec::Vec};

use crate::{
    btc_parser::find_p2wsh_output_indexed,
    ladder::*,
    script::{p2wsh_script_pubkey, redeem_script},
    sig::{check_signature, der_encode},
};

const FILE: &str = include_str!("../../../../test-vectors/ladder/v1.json");

// ── File format ──────────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    schema: String,
    #[serde(rename = "generator")]
    _generator: Value,
    params: Value,
    vectors: Vec<Vector>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Vector {
    id: String,
    #[serde(rename = "description")]
    _description: String,
    kind: String,
    input: Value,
    expected: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AmountsInput {
    collateral_sats: String,
    keeper_spk: String,
    payout_spk: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "lowercase")]
enum AmountsExpected {
    Rungs(Vec<RungExpected>),
    Error(ErrorExpected),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RungExpected {
    gross: String,
    keeper: String,
    remainder: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ErrorExpected {
    rust_error: String,
    #[serde(rename = "ts_error")]
    _ts_error: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OutpointInput {
    txid_display: String,
    txid_internal: String,
    vout: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LadderTxInput {
    outpoint: OutpointInput,
    collateral_sats: String,
    user_pubkey: String,
    protocol_pubkey: String,
    timelock_height: u32,
    keeper_spk: String,
    payout_spk: String,
    rung: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LadderTxExpected {
    witness_script: String,
    unsigned_tx: String,
    txid_display: String,
    txid_internal: String,
    sighash: String,
    /// Only the TypeScript builder makes PSBTs.
    #[serde(rename = "psbt")]
    _psbt: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignatureInput {
    sighash: String,
    seed_label: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignatureExpected {
    sig_der: String,
    sig_65: String,
    recovery_id: u8,
    pubkey: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WitnessInput {
    ladder_tx: String,
    user_seed_label: String,
    protocol_seed_label: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WitnessExpected {
    witness_items: Vec<String>,
    signed_tx: String,
    vsize: u32,
}

/// `target` takes the fields left over, and refuses the ones it does not know.
#[derive(Deserialize)]
struct NegativeInput {
    base: String,
    #[serde(rename = "mutation")]
    _mutation: String,
    change: Map<String, Value>,
    #[serde(flatten)]
    target: Target,
}

#[derive(Deserialize)]
#[serde(tag = "target", rename_all = "snake_case", deny_unknown_fields)]
enum Target {
    RungSignature { signed_sighash: String, sig_65: String },
    LadderSubmission { sigs_65: Vec<String> },
    LadderAmounts {},
    OutputScript {},
    FundingTx { raw_tx: String, vault_spk: String },
}

// ── Helpers ──────────────────────────────────────────────────────────────────

fn file() -> File {
    serde_json::from_str(FILE).unwrap()
}

fn typed<T: DeserializeOwned>(value: &Value) -> T {
    T::deserialize(value).unwrap()
}

fn bytes(env: &Env, hex: &str) -> Bytes {
    let raw: Vec<u8> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
    Bytes::from_slice(env, &raw)
}

fn array<const N: usize>(env: &Env, hex: &str) -> BytesN<N> {
    bytes(env, hex).try_into().unwrap()
}

fn reversed(env: &Env, hex: &str) -> BytesN<32> {
    let mut raw = array::<32>(env, hex).to_array();
    raw.reverse();
    BytesN::from_array(env, &raw)
}

fn sats(text: &str) -> u64 {
    text.parse().unwrap()
}

fn unlimited_env() -> Env {
    let env = Env::default();
    env.cost_estimate().budget().reset_unlimited();
    env
}

/// Test keys are not in the file: each is sha256 of its label.
fn key(env: &Env, label: &str) -> SigningKey {
    let secret = env.crypto().sha256(&Bytes::from_slice(env, label.as_bytes())).to_array();
    SigningKey::from_slice(&secret).unwrap()
}

/// RFC 6979 with no extra entropy, as the generator signs.
fn sign(env: &Env, label: &str, digest: &Hash<32>) -> BytesN<65> {
    let (signature, recovery_id) = key(env, label).sign_prehash_recoverable(&digest.to_array()).unwrap();
    let mut sig = [0u8; 65];
    sig[..64].copy_from_slice(&signature.to_bytes());
    sig[64] = recovery_id.to_byte();
    BytesN::from_array(env, &sig)
}

/// The key that made `sig` over any 32 bytes, which `check_signature` cannot
/// take as a digest.
fn signer(env: &Env, sighash: &BytesN<32>, sig: &BytesN<65>) -> BytesN<33> {
    let sig = sig.to_array();
    let signature = Signature::from_slice(&sig[..64]).unwrap();
    let key = VerifyingKey::recover_from_prehash(&sighash.to_array(), &signature, sig[64].try_into().unwrap());
    compressed(env, &key.unwrap())
}

fn compressed(env: &Env, key: &VerifyingKey) -> BytesN<33> {
    BytesN::from_array(env, key.to_encoded_point(true).as_bytes().try_into().unwrap())
}

struct Position {
    txid: BytesN<32>,
    vout: u32,
    collateral_sats: u64,
    witness_script: Bytes,
    vault_spk: Bytes,
    keeper_spk: Bytes,
    payout_spk: Bytes,
    user: BytesN<33>,
    protocol: BytesN<33>,
    rung: u32,
}

impl Position {
    fn of(env: &Env, vectors: &[Vector], id: &str) -> Self {
        let vector = vectors.iter().find(|v| v.id == id).unwrap();
        assert_eq!(vector.kind, "ladder_tx", "{id}");
        let input: LadderTxInput = typed(&vector.input);
        let txid = array(env, &input.outpoint.txid_internal);
        assert_eq!(txid, reversed(env, &input.outpoint.txid_display), "{id}");
        let (user, protocol) = (array(env, &input.user_pubkey), array(env, &input.protocol_pubkey));
        Position {
            txid,
            vout: input.outpoint.vout,
            collateral_sats: sats(&input.collateral_sats),
            witness_script: redeem_script(env, &protocol, &user, input.timelock_height),
            vault_spk: p2wsh_script_pubkey(env, &protocol, &user, input.timelock_height),
            keeper_spk: bytes(env, &input.keeper_spk),
            payout_spk: bytes(env, &input.payout_spk),
            user,
            protocol,
            rung: input.rung,
        }
    }

    fn input(&self) -> LadderInput<'_> {
        LadderInput {
            outpoint_txid: &self.txid,
            vout: self.vout,
            collateral_sats: self.collateral_sats,
            witness_script: &self.witness_script,
            keeper_spk: &self.keeper_spk,
            payout_spk: &self.payout_spk,
        }
    }

    fn sighash(&self, env: &Env) -> Hash<32> {
        rung_sighashes(env, &self.input()).unwrap()[self.rung as usize].clone()
    }

    fn amounts(&self) -> Result<RungAmounts, LadderError> {
        rung_amounts(self.collateral_sats, self.rung, &self.keeper_spk, &self.payout_spk)
    }
}

/// Runs `check` on every vector of a kind and returns their ids.
fn each(kind: &str, check: impl Fn(&Env, &[Vector], &Vector)) -> Vec<String> {
    let vectors = file().vectors;
    let ids: Vec<String> = vectors
        .iter()
        .filter(|vector| vector.kind == kind)
        .map(|vector| {
            check(&unlimited_env(), &vectors, vector);
            vector.id.clone()
        })
        .collect();
    assert!(!ids.is_empty(), "no {kind} vector");
    ids
}

// ── Checks by kind ───────────────────────────────────────────────────────────

fn ladder_amounts() -> Vec<String> {
    each("ladder_amounts", |env, _, Vector { id, input, expected, .. }| {
        let input: AmountsInput = typed(input);
        let collateral = sats(&input.collateral_sats);
        let (keeper_spk, payout_spk) = (bytes(env, &input.keeper_spk), bytes(env, &input.payout_spk));
        let amounts = |rung| rung_amounts(collateral, rung, &keeper_spk, &payout_spk);
        match typed(expected) {
            AmountsExpected::Rungs(rungs) => {
                assert_eq!(rungs.len(), LADDER_RUNGS_BP.len(), "{id}");
                for (rung, expected) in rungs.iter().enumerate() {
                    let expected_amounts =
                        RungAmounts { keeper_sats: sats(&expected.keeper), remainder_sats: sats(&expected.remainder) };
                    assert_eq!(amounts(rung as u32), Ok(expected_amounts), "{id} rung {rung}");
                    assert_eq!(collateral - expected_amounts.remainder_sats, sats(&expected.gross), "{id} rung {rung}");
                }
            }
            AmountsExpected::Error(error) => {
                assert_eq!(error.rust_error, "LadderAmountTooSmall", "{id}");
                assert_eq!((0..10).find_map(|rung| amounts(rung).err()), Some(LadderError::AmountTooSmall), "{id}");
            }
        }
    })
}

fn ladder_tx_and_sighash() -> Vec<String> {
    each("ladder_tx", |env, vectors, Vector { id, expected, .. }| {
        let position = Position::of(env, vectors, id);
        let expected: LadderTxExpected = typed(expected);
        assert_eq!(position.witness_script, bytes(env, &expected.witness_script), "{id}");
        let unsigned_tx = rung_unsigned_tx(env, &position.input(), position.rung);
        assert_eq!(unsigned_tx, Ok(bytes(env, &expected.unsigned_tx)), "{id}");
        let txid = rung_txid(env, &position.input(), position.rung).unwrap();
        assert_eq!(txid, array(env, &expected.txid_internal), "{id}");
        assert_eq!(txid, reversed(env, &expected.txid_display), "{id}");
        assert_eq!(position.sighash(env).to_bytes(), array(env, &expected.sighash), "{id}");
    })
}

fn signature() -> Vec<String> {
    // `check_signature` takes a digest only from the host's sha256, so each
    // sighash of the file is made again: from its rung, or from its label.
    let env = unlimited_env();
    let vectors = file().vectors;
    let main = Position::of(&env, &vectors, "tx-main-rung-0");
    let mut digests: Vec<Hash<32>> = rung_sighashes(&env, &main.input()).unwrap().into();
    digests.extend((0..2_000).map(|n| {
        env.crypto().sha256(&Bytes::from_slice(&env, format!("writz ladder test digest {n}").as_bytes()))
    }));
    let digests: Vec<[u8; 32]> = digests.iter().map(Hash::to_array).collect();
    let digest = |env: &Env, sighash: &BytesN<32>| {
        let at = digests.iter().position(|d| *d == sighash.to_array()).expect("a sighash of unknown origin");
        match at.checked_sub(LADDER_RUNGS_BP.len()) {
            None => rung_sighashes(env, &Position::of(env, &vectors, "tx-main-rung-0").input()).unwrap()[at].clone(),
            Some(n) => env.crypto().sha256(&Bytes::from_slice(env, format!("writz ladder test digest {n}").as_bytes())),
        }
    };

    each("signature", |env, _, Vector { id, input, expected, .. }| {
        let (input, expected): (SignatureInput, SignatureExpected) = (typed(input), typed(expected));
        let digest = digest(env, &array(env, &input.sighash));
        let sig: BytesN<65> = array(env, &expected.sig_65);
        assert_eq!(sign(env, &input.seed_label, &digest), sig, "{id}");
        assert_eq!(sig.to_array()[64], expected.recovery_id, "{id}");
        assert_eq!(der_encode(env, &sig), bytes(env, &expected.sig_der), "{id}");
        assert_eq!(check_signature(env, &digest, &sig, &array(env, &expected.pubkey)), Ok(()), "{id}");
    })
}

fn witness() -> Vec<String> {
    each("witness", |env, vectors, Vector { id, input, expected, .. }| {
        let (input, expected): (WitnessInput, WitnessExpected) = (typed(input), typed(expected));
        let position = Position::of(env, vectors, &input.ladder_tx);
        let digest = position.sighash(env);
        let user_sig = sign(env, &input.user_seed_label, &digest);
        let protocol_sig = sign(env, &input.protocol_seed_label, &digest);
        assert_eq!(check_signature(env, &digest, &user_sig, &position.user), Ok(()), "{id}");
        assert_eq!(check_signature(env, &digest, &protocol_sig, &position.protocol), Ok(()), "{id}");

        let signed_tx = rung_witness_tx(env, &position.input(), position.rung, &user_sig, &protocol_sig).unwrap();
        assert_eq!(signed_tx, bytes(env, &expected.signed_tx), "{id}");

        let item = |sig| {
            let mut der = der_encode(env, sig);
            der.push_back(SIGHASH_ALL as u8);
            der
        };
        let items = [item(&user_sig), item(&protocol_sig), bytes(env, "01"), position.witness_script.clone()];
        let expected_items: Vec<Bytes> = expected.witness_items.iter().map(|hex| bytes(env, hex)).collect();
        assert_eq!(items[..], expected_items[..], "{id}");

        let base = rung_unsigned_tx(env, &position.input(), position.rung).unwrap().len();
        assert_eq!((base * 3 + signed_tx.len()).div_ceil(4), expected.vsize, "{id}");
    })
}

/// Errors only `writz-lend` returns are not asserted here. For those vectors
/// this checks the part of the refusal the crate gives the contract.
fn negative() -> Vec<String> {
    each("negative", |env, vectors, Vector { id, input, expected, .. }| {
        let input: NegativeInput = typed(input);
        let error = typed::<ErrorExpected>(expected).rust_error;
        assert_eq!(input.change.len(), 1, "{id}");
        let (field, value) = input.change.iter().next().unwrap();
        let text = || value.as_str().unwrap();

        match &input.target {
            Target::RungSignature { signed_sighash, sig_65 } => {
                let mut position = Position::of(env, vectors, &input.base);
                let digest = position.sighash(env);
                let sig: BytesN<65> = array(env, sig_65);
                let expected = match error.as_str() {
                    "LadderSignatureInvalid" => LadderError::SignatureInvalid,
                    "LadderSignatureHighS" => LadderError::SignatureHighS,
                    other => panic!("{id}: {other}"),
                };
                assert_eq!(check_signature(env, &digest, &sig, &position.user), Err(expected), "{id}");

                let signed_sighash: BytesN<32> = array(env, signed_sighash);
                match field.as_str() {
                    // A valid signature over this rung, with one value altered.
                    "s" | "recovery_id" => assert_eq!(digest.to_bytes(), signed_sighash, "{id}"),
                    // A valid signature over this rung, by another key.
                    "seed_label" => {
                        assert_eq!(digest.to_bytes(), signed_sighash, "{id}");
                        let stranger = compressed(env, key(env, text()).verifying_key());
                        assert_eq!(signer(env, &signed_sighash, &sig), stranger, "{id}");
                    }
                    // A valid signature by the borrower over a transaction no
                    // `LadderInput` gives.
                    "sighash_type" | "locktime" | "sequence" | "version" | "collateral_sats" | "output_sats"
                    | "output_order" => {
                        assert_ne!(digest.to_bytes(), signed_sighash, "{id}");
                        assert_eq!(signer(env, &signed_sighash, &sig), position.user, "{id}");
                    }
                    // The same signature is valid for the changed rung, so
                    // this field alone is what refused it.
                    changed => {
                        match changed {
                            "txid_internal" => position.txid = array(env, text()),
                            "vout" => position.vout = value.as_u64().unwrap() as u32,
                            "payout_spk" => position.payout_spk = bytes(env, text()),
                            "keeper_spk" => position.keeper_spk = bytes(env, text()),
                            other => panic!("{id}: {other}"),
                        }
                        let digest = position.sighash(env);
                        assert_eq!(digest.to_bytes(), signed_sighash, "{id}");
                        assert_eq!(check_signature(env, &digest, &sig, &position.user), Ok(()), "{id}");
                    }
                }
            }
            // Contract level: only the number of signatures is wrong.
            Target::LadderSubmission { sigs_65 } => {
                assert_eq!(error, if sigs_65.is_empty() { "LadderMissing" } else { "LadderLength" }, "{id}");
                assert_eq!((field.as_str(), value.as_u64()), ("signature_count", Some(sigs_65.len() as u64)), "{id}");
                assert_ne!(sigs_65.len(), LADDER_RUNGS_BP.len(), "{id}");
                let position = Position::of(env, vectors, &input.base);
                let digests = rung_sighashes(env, &position.input()).unwrap();
                for (digest, sig) in digests.iter().zip(sigs_65) {
                    assert_eq!(check_signature(env, digest, &array(env, sig), &position.user), Ok(()), "{id}");
                }
            }
            Target::LadderAmounts {} => {
                assert_eq!((error.as_str(), field.as_str()), ("LadderAmountTooSmall", "collateral_sats"), "{id}");
                let base = vectors.iter().find(|v| v.id == input.base).unwrap();
                let base: AmountsInput = typed(&base.input);
                let (keeper_spk, payout_spk) = (bytes(env, &base.keeper_spk), bytes(env, &base.payout_spk));
                let refusal =
                    |sats| (0..10).find_map(|rung| rung_amounts(sats, rung, &keeper_spk, &payout_spk).err());
                assert_eq!(refusal(sats(&base.collateral_sats)), None, "{id}");
                assert_eq!(refusal(sats(text())), Some(LadderError::AmountTooSmall), "{id}");
            }
            // Contract level: the crate refuses a script no rung can pay. A
            // payout to the vault or the keeper is well formed, and the
            // contract refuses it by comparing it with these two scripts.
            Target::OutputScript {} => {
                let mut position = Position::of(env, vectors, &input.base);
                let script = bytes(env, text());
                match (error.as_str(), field.as_str()) {
                    ("InvalidPayoutScript", "payout_spk") => position.payout_spk = script.clone(),
                    ("InvalidKeeperScript", "keeper_spk") => position.keeper_spk = script.clone(),
                    other => panic!("{id}: {other:?}"),
                }
                if output_script_kind(&script).is_none() {
                    assert_eq!(position.amounts(), Err(LadderError::InvalidScript), "{id}");
                } else {
                    assert_eq!(field, "payout_spk", "{id}");
                    assert!(script == position.vault_spk || script == position.keeper_spk, "{id}");
                }
            }
            // Contract level: the parser reports both outputs.
            Target::FundingTx { raw_tx, vault_spk } => {
                assert_eq!((error.as_str(), field.as_str()), ("VaultOutputAmbiguous", "vault_outputs"), "{id}");
                let position = Position::of(env, vectors, &input.base);
                assert_eq!(position.vault_spk, bytes(env, vault_spk), "{id}");
                let found = find_p2wsh_output_indexed(&bytes(env, raw_tx), &position.vault_spk);
                assert_eq!(found, Some((0, position.collateral_sats, value.as_u64().unwrap() as u32)), "{id}");
            }
        }
    })
}

// ── Tests ────────────────────────────────────────────────────────────────────

#[test]
fn vectors_params() {
    let hex: String = P2A_SCRIPT.iter().map(|byte| format!("{byte:02x}")).collect();
    let file = file();
    assert_eq!(file.schema, "writz-ladder-vectors/1");
    // The dust limits have their own vectors, on both sides of each limit.
    let expected = serde_json::json!({
        "rungs_bp": LADDER_RUNGS_BP,
        "ladder_base_fee_sats": format!("{LADDER_BASE_FEE_SATS}"),
        "anchor_sats": format!("{ANCHOR_SATS}"),
        "anchor_spk": hex,
        "version": LADDER_TX_VERSION,
        "sequence": format!("{LADDER_SEQUENCE}"),
        "locktime": LADDER_LOCKTIME,
        "dust": { "p2wpkh": "294", "p2wsh": "330", "p2tr": "330" },
    });
    assert_eq!(file.params, expected);
}

#[test]
fn vectors_ladder_amounts() {
    ladder_amounts();
}

#[test]
fn vectors_ladder_tx_and_sighash() {
    ladder_tx_and_sighash();
}

#[test]
fn vectors_signature() {
    signature();
}

#[test]
fn vectors_witness() {
    witness();
}

#[test]
fn vectors_negative() {
    negative();
}

/// Every vector of the file is checked by exactly one of the tests above.
#[test]
fn vectors_coverage() {
    let mut consumed = [ladder_amounts(), ladder_tx_and_sighash(), signature(), witness(), negative()].concat();
    let mut ids: Vec<String> = file().vectors.into_iter().map(|vector| vector.id).collect();
    consumed.sort();
    ids.sort();
    assert_eq!(consumed, ids);

    let env = unlimited_env();
    let hash = env.crypto().sha256(&Bytes::from_slice(&env, FILE.as_bytes())).to_array();
    let hash: String = hash.iter().map(|byte| format!("{byte:02x}")).collect();
    println!("ladder vectors sha256 {hash}");
}
