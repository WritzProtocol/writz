//! The liquidation ladder of a position: 10 Bitcoin transactions the borrower
//! signs at deposit, each paying the keeper a larger share of the collateral
//! and returning the rest to the borrower.
//!
//! Must stay byte-for-byte identical to `buildLadder` in
//! `bitcoin-script/src/ladder.ts`. Both are tested against
//! `test-vectors/ladder/v1.json`, whose signed transactions Bitcoin Core
//! accepts. A rung has one input, the vault output, and these outputs in order:
//! the keeper, the borrower's remainder (absent on the last rung) and a
//! pay-to-anchor output that lets anyone raise its fee.

use soroban_sdk::{crypto::Hash, Bytes, BytesN, Env};

use crate::{key_proof::push_varint, sig::der_encode};

/// Share of the collateral each rung takes, in basis points.
pub const LADDER_RUNGS_BP: [u32; 10] = [2000, 3000, 4000, 5000, 6000, 7000, 8000, 8750, 9500, 10000];

/// Fee of every rung, paid from the keeper's share.
pub const LADDER_BASE_FEE_SATS: u64 = 250;

/// Value of the pay-to-anchor output, paid from the keeper's share.
pub const ANCHOR_SATS: u64 = 240;

/// Pay-to-anchor scriptPubKey (BIP 433).
pub const P2A_SCRIPT: [u8; 4] = [0x51, 0x02, 0x4e, 0x73];

pub const LADDER_TX_VERSION: u32 = 3;
pub const LADDER_SEQUENCE: u32 = 0xffff_fffd;
pub const LADDER_LOCKTIME: u32 = 0;
pub const SIGHASH_ALL: u32 = 1;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LadderError {
    /// An output of the rung would be below the dust limit of its script.
    AmountTooSmall,
    /// The keeper or payout script is not P2WPKH, P2WSH or P2TR.
    InvalidScript,
    /// The rung index is above 9.
    InvalidRung,
    /// The signature has an s value above n / 2.
    SignatureHighS,
    /// The signature is not by the expected key over the rung.
    SignatureInvalid,
}

/// An output script a rung can pay.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ScriptKind {
    P2wpkh,
    P2wsh,
    P2tr,
}

impl ScriptKind {
    /// Smallest value Bitcoin Core relays for an output of this kind.
    fn dust_sats(self) -> u64 {
        match self {
            ScriptKind::P2wpkh => 294,
            ScriptKind::P2wsh | ScriptKind::P2tr => 330,
        }
    }
}

/// What a rung pays, in satoshis.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct RungAmounts {
    pub keeper_sats: u64,
    /// What returns to the borrower. 0 on the last rung, which has no such output.
    pub remainder_sats: u64,
}

/// What the rungs of one position are built from.
pub struct LadderInput<'a> {
    /// Internal byte order, as `SpvVerificationResult.txid`.
    pub outpoint_txid: &'a BytesN<32>,
    pub vout: u32,
    pub collateral_sats: u64,
    pub witness_script: &'a Bytes,
    pub keeper_spk: &'a Bytes,
    pub payout_spk: &'a Bytes,
}

/// The kind of an output script a rung can pay: P2WPKH (`OP_0`, 20 bytes),
/// P2WSH (`OP_0`, 32 bytes) or P2TR (`OP_1`, 32 bytes). `None` for any other.
pub fn output_script_kind(spk: &Bytes) -> Option<ScriptKind> {
    match (spk.len(), spk.get(0)?, spk.get(1)?) {
        (22, 0x00, 0x14) => Some(ScriptKind::P2wpkh),
        (34, 0x00, 0x20) => Some(ScriptKind::P2wsh),
        (34, 0x51, 0x20) => Some(ScriptKind::P2tr),
        _ => None,
    }
}

/// Amounts of one rung. Refuses an amount below the dust limit of its script.
pub fn rung_amounts(
    collateral_sats: u64,
    rung: u32,
    keeper_spk: &Bytes,
    payout_spk: &Bytes,
) -> Result<RungAmounts, LadderError> {
    let fraction_bp = *LADDER_RUNGS_BP.get(rung as usize).ok_or(LadderError::InvalidRung)?;
    let keeper_dust = output_script_kind(keeper_spk).ok_or(LadderError::InvalidScript)?.dust_sats();
    let payout_dust = output_script_kind(payout_spk).ok_or(LadderError::InvalidScript)?.dust_sats();

    // At most the collateral, so it fits a u64.
    let gross_sats = (collateral_sats as u128 * fraction_bp as u128 / 10_000) as u64;
    let remainder_sats = collateral_sats - gross_sats;
    let keeper_sats = gross_sats
        .checked_sub(LADDER_BASE_FEE_SATS + ANCHOR_SATS)
        .ok_or(LadderError::AmountTooSmall)?;
    if keeper_sats < keeper_dust || (fraction_bp != 10_000 && remainder_sats < payout_dust) {
        return Err(LadderError::AmountTooSmall);
    }
    Ok(RungAmounts { keeper_sats, remainder_sats })
}

/// The non-witness serialization of a rung, which its txid commits to.
pub fn rung_unsigned_tx(env: &Env, input: &LadderInput, rung: u32) -> Result<Bytes, LadderError> {
    serialize(env, input, rung, None)
}

/// Txid of a rung, internal byte order. Signing does not change it.
pub fn rung_txid(env: &Env, input: &LadderInput, rung: u32) -> Result<BytesN<32>, LadderError> {
    Ok(sha256d(env, &rung_unsigned_tx(env, input, rung)?).into())
}

/// BIP 143 digests of the 10 rungs, in rung order, with SIGHASH_ALL: what the
/// borrower and the protocol sign.
pub fn rung_sighashes(env: &Env, input: &LadderInput) -> Result<[Hash<32>; 10], LadderError> {
    let mut amounts = [RungAmounts::default(); LADDER_RUNGS_BP.len()];
    for (rung, slot) in amounts.iter_mut().enumerate() {
        *slot = rung_amounts(input.collateral_sats, rung as u32, input.keeper_spk, input.payout_spk)?;
    }

    // Everything before hashOutputs is the same for every rung.
    let mut outpoint = Bytes::from(input.outpoint_txid.clone());
    outpoint.extend_from_array(&input.vout.to_le_bytes());
    let sequence = Bytes::from_array(env, &LADDER_SEQUENCE.to_le_bytes());

    let mut shared = Bytes::from_array(env, &LADDER_TX_VERSION.to_le_bytes());
    shared.append(&sha256d(env, &outpoint).into());
    shared.append(&sha256d(env, &sequence).into());
    shared.append(&outpoint);
    push_varint(&mut shared, input.witness_script.len());
    shared.append(input.witness_script);
    shared.extend_from_array(&input.collateral_sats.to_le_bytes());
    shared.append(&sequence);

    Ok(amounts.map(|amounts| {
        let mut outputs = Bytes::new(env);
        push_outputs(&mut outputs, input, &amounts);

        let mut preimage = shared.clone();
        preimage.append(&sha256d(env, &outputs).into());
        preimage.extend_from_array(&LADDER_LOCKTIME.to_le_bytes());
        preimage.extend_from_array(&SIGHASH_ALL.to_le_bytes());
        sha256d(env, &preimage)
    }))
}

/// The broadcastable transaction of a co-signed rung, with the witness
/// `[user_sig, protocol_sig, 0x01, witness_script]` that takes the cooperative
/// branch of the vault script.
///
/// Does not check the signatures: the caller has verified both with
/// `sig::check_signature`, or the result does not spend.
pub fn rung_witness_tx(
    env: &Env,
    input: &LadderInput,
    rung: u32,
    user_sig: &BytesN<65>,
    protocol_sig: &BytesN<65>,
) -> Result<Bytes, LadderError> {
    let mut witness = Bytes::from_array(env, &[4]);
    for sig in [user_sig, protocol_sig] {
        let der = der_encode(env, sig);
        push_varint(&mut witness, der.len() + 1);
        witness.append(&der);
        witness.push_back(SIGHASH_ALL as u8);
    }
    witness.extend_from_array(&[1, 0x01]);
    push_varint(&mut witness, input.witness_script.len());
    witness.append(input.witness_script);
    serialize(env, input, rung, Some(&witness))
}

fn serialize(env: &Env, input: &LadderInput, rung: u32, witness: Option<&Bytes>) -> Result<Bytes, LadderError> {
    let amounts = rung_amounts(input.collateral_sats, rung, input.keeper_spk, input.payout_spk)?;

    let mut tx = Bytes::from_array(env, &LADDER_TX_VERSION.to_le_bytes());
    if witness.is_some() {
        tx.extend_from_array(&[0x00, 0x01]); // SegWit marker and flag
    }
    tx.push_back(1); // input count
    tx.append(input.outpoint_txid.as_ref());
    tx.extend_from_array(&input.vout.to_le_bytes());
    tx.push_back(0); // empty scriptSig
    tx.extend_from_array(&LADDER_SEQUENCE.to_le_bytes());
    tx.push_back(if amounts.remainder_sats > 0 { 3 } else { 2 }); // output count
    push_outputs(&mut tx, input, &amounts);
    if let Some(witness) = witness {
        tx.append(witness);
    }
    tx.extend_from_array(&LADDER_LOCKTIME.to_le_bytes());
    Ok(tx)
}

/// Appends the outputs of a rung, without their count.
fn push_outputs(out: &mut Bytes, input: &LadderInput, amounts: &RungAmounts) {
    push_output(out, amounts.keeper_sats, input.keeper_spk);
    if amounts.remainder_sats > 0 {
        push_output(out, amounts.remainder_sats, input.payout_spk);
    }
    push_output(out, ANCHOR_SATS, &Bytes::from_array(out.env(), &P2A_SCRIPT));
}

fn push_output(out: &mut Bytes, sats: u64, spk: &Bytes) {
    out.extend_from_array(&sats.to_le_bytes());
    push_varint(out, spk.len());
    out.append(spk);
}

fn sha256d(env: &Env, data: &Bytes) -> Hash<32> {
    let first = env.crypto().sha256(data);
    env.crypto().sha256(&first.into())
}

#[cfg(test)]
mod test {
    extern crate std;
    use super::*;
    use std::vec::Vec;

    fn script(env: &Env, kind: ScriptKind) -> Bytes {
        let (prefix, len) = match kind {
            ScriptKind::P2wpkh => ([0x00, 0x14], 22),
            ScriptKind::P2wsh => ([0x00, 0x20], 34),
            ScriptKind::P2tr => ([0x51, 0x20], 34),
        };
        let mut spk: Vec<u8> = prefix.to_vec();
        spk.resize(len, 0xab);
        Bytes::from_slice(env, &spk)
    }

    const KINDS: [ScriptKind; 3] = [ScriptKind::P2wpkh, ScriptKind::P2wsh, ScriptKind::P2tr];

    #[test]
    fn script_kinds() {
        let env = Env::default();
        for kind in KINDS {
            assert_eq!(output_script_kind(&script(&env, kind)), Some(kind));
        }
        for other in [&[][..], &[0x00], &[0x00, 0x14], &P2A_SCRIPT, &[0xff; 22], &[0xff; 34]] {
            assert_eq!(output_script_kind(&Bytes::from_slice(&env, other)), None, "{other:02x?}");
        }
    }

    /// Checks one rung against inequalities that hold no division, so they
    /// share no arithmetic with `rung_amounts`.
    fn assert_amounts(collateral: u64, rung: usize, keeper: (ScriptKind, &Bytes), payout: (ScriptKind, &Bytes)) {
        let dust = |kind| if kind == ScriptKind::P2wpkh { 294u128 } else { 330 };
        let (c, bp) = (collateral as u128, LADDER_RUNGS_BP[rung] as u128);
        let keeper_is_dust = c * bp < (490 + dust(keeper.0)) * 10_000;
        let payout_is_dust = bp != 10_000 && c * (10_000 - bp) <= (dust(payout.0) - 1) * 10_000;

        let result = rung_amounts(collateral, rung as u32, keeper.1, payout.1);
        if keeper_is_dust || payout_is_dust {
            assert_eq!(result, Err(LadderError::AmountTooSmall), "{collateral} sats, rung {rung}");
            return;
        }
        let amounts = result.unwrap();
        let (keeper_sats, remainder_sats) = (amounts.keeper_sats as u128, amounts.remainder_sats as u128);
        assert_eq!(keeper_sats + remainder_sats + 490, c, "{collateral} sats, rung {rung}");
        let gross = keeper_sats + 490;
        assert!(gross * 10_000 <= c * bp && c * bp < (gross + 1) * 10_000, "{collateral} sats, rung {rung}");
        assert_eq!(remainder_sats == 0, bp == 10_000);
    }

    #[test]
    fn amounts_add_up_and_stop_at_the_dust_limit() {
        let env = Env::default();
        env.cost_estimate().budget().reset_unlimited();
        let mut collaterals: Vec<u64> = (0..=7_000).collect();
        collaterals.extend([u32::MAX as u64, 1 << 32, u64::MAX / 10_000, u64::MAX / 10_000 + 1, u64::MAX - 1, u64::MAX]);
        // splitmix64, shifted so that every magnitude comes up.
        let mut state = 0x5752_4954_5a00_0504u64;
        for i in 0..2_000u32 {
            state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut z = state;
            z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            collaterals.push((z ^ (z >> 31)) >> (i % 64));
        }
        let scripts = KINDS.map(|kind| (kind, script(&env, kind)));
        for (keeper, keeper_spk) in &scripts {
            for (payout, payout_spk) in &scripts {
                for collateral in &collaterals {
                    for rung in 0..10 {
                        assert_amounts(*collateral, rung, (*keeper, keeper_spk), (*payout, payout_spk));
                    }
                }
            }
        }
    }

    #[test]
    fn smallest_collateral_of_a_whole_ladder() {
        let env = Env::default();
        for keeper in KINDS {
            for (payout, smallest) in [(ScriptKind::P2wpkh, 5_861), (ScriptKind::P2wsh, 6_581), (ScriptKind::P2tr, 6_581)] {
                let (keeper_spk, payout_spk) = (script(&env, keeper), script(&env, payout));
                let whole = |sats| (0..10).all(|rung| rung_amounts(sats, rung, &keeper_spk, &payout_spk).is_ok());
                assert!(whole(smallest), "{keeper:?} to {payout:?}");
                assert!(!whole(smallest - 1), "{keeper:?} to {payout:?}");
            }
        }
    }

    #[test]
    fn a_rung_above_9_or_a_bad_input_is_refused_by_every_builder() {
        let env = Env::default();
        let (txid, sig) = (BytesN::from_array(&env, &[7; 32]), BytesN::from_array(&env, &[1; 65]));
        let witness_script = Bytes::from_array(&env, &[0x51]);
        let (keeper, payout) = (script(&env, ScriptKind::P2wsh), script(&env, ScriptKind::P2wpkh));
        let p2a = Bytes::from_array(&env, &P2A_SCRIPT);
        let build = |collateral_sats, rung, keeper_spk, payout_spk| {
            let input = LadderInput {
                outpoint_txid: &txid,
                vout: 0,
                collateral_sats,
                witness_script: &witness_script,
                keeper_spk,
                payout_spk,
            };
            [
                rung_unsigned_tx(&env, &input, rung).err(),
                rung_txid(&env, &input, rung).err(),
                rung_witness_tx(&env, &input, rung, &sig, &sig).err(),
                rung_sighashes(&env, &input).err(),
            ]
        };
        assert_eq!(build(100_000, 9, &keeper, &payout), [None; 4]);
        for rung in [10, u32::MAX] {
            let refused = Some(LadderError::InvalidRung);
            assert_eq!(build(100_000, rung, &keeper, &payout), [refused, refused, refused, None]);
        }
        assert_eq!(build(1_000, 0, &keeper, &payout), [Some(LadderError::AmountTooSmall); 4]);
        assert_eq!(build(100_000, 0, &p2a, &payout), [Some(LadderError::InvalidScript); 4]);
        assert_eq!(build(100_000, 0, &keeper, &p2a), [Some(LadderError::InvalidScript); 4]);
    }
}
