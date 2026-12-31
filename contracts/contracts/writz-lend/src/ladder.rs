//! The liquidation ladder a deposit carries: one borrower signature for each
//! of the 10 transactions of `spv_types::ladder` over the collateral output.
//!
//! Every rung is rebuilt from the stored position and ladder and is never
//! taken from the caller, so a signature that passes [`check`] is one the
//! protocol can complete, and anyone can rebuild the same transaction from
//! contract state.

use soroban_sdk::{Bytes, BytesN, Env, Vec};
use spv_types::{
    ladder::{
        rung_amounts, rung_sighashes, rung_txid, rung_unsigned_tx, rung_witness_tx, LadderError, LadderInput,
        LADDER_RUNGS_BP,
    },
    script, sig,
};

use crate::{
    error::WritzLendError,
    types::{Ladder, LadderView, Position, RungCosignature},
};

impl From<LadderError> for WritzLendError {
    fn from(error: LadderError) -> Self {
        match error {
            LadderError::AmountTooSmall => WritzLendError::LadderAmountTooSmall,
            // The payout's: the constructor checked the keeper's.
            LadderError::InvalidScript => WritzLendError::InvalidPayoutScript,
            LadderError::InvalidRung => WritzLendError::LadderLength,
            LadderError::SignatureHighS => WritzLendError::LadderSignatureHighS,
            LadderError::SignatureInvalid => WritzLendError::LadderSignatureInvalid,
        }
    }
}

/// Checks that `ladder` is complete and valid for `pos` before the position
/// is created, and returns the txids of its rungs.
///
/// Two malformed signatures abort the call instead of returning an error (see
/// `spv_types::sig::check_signature`).
pub fn check(
    env: &Env,
    protocol_pubkey: &BytesN<33>,
    pos: &Position,
    ladder: &Ladder,
) -> Result<Vec<BytesN<32>>, WritzLendError> {
    if ladder.sigs.is_empty() {
        return Err(WritzLendError::LadderMissing);
    }
    if ladder.sigs.len() != LADDER_RUNGS_BP.len() as u32 {
        return Err(WritzLendError::LadderLength);
    }
    // Back to the vault, the remainder would need the protocol's signature
    // again; to the keeper, it would not return to the borrower.
    if ladder.payout_spk == pos.p2wsh_script_pubkey || ladder.payout_spk == ladder.keeper_spk {
        return Err(WritzLendError::InvalidPayoutScript);
    }

    let witness_script = witness_script(env, protocol_pubkey, pos);
    let input = input(pos, ladder, &witness_script);
    let digests = rung_sighashes(env, &input)?;
    for (digest, signature) in digests.iter().zip(ladder.sigs.iter()) {
        sig::check_signature(env, digest, &signature, &pos.user_pubkey)?;
    }
    Ok(rung_txids(env, &input)?)
}

/// What `get_ladder` returns for a position and its stored ladder.
pub fn view(env: &Env, protocol_pubkey: &BytesN<33>, pos: Position, ladder: Ladder) -> Option<LadderView> {
    let witness_script = witness_script(env, protocol_pubkey, &pos);
    let rung_txids = rung_txids(env, &input(&pos, &ladder, &witness_script)).ok()?;
    Some(LadderView {
        collateral_vout: pos.collateral_vout,
        collateral_sats: pos.btc_satoshis,
        payout_spk: ladder.payout_spk,
        keeper_spk: ladder.keeper_spk,
        sigs: ladder.sigs,
        rung_txids,
    })
}

/// The unsigned serialization of one rung, or `None` for a rung above 9.
pub fn rung_tx(env: &Env, protocol_pubkey: &BytesN<33>, pos: &Position, ladder: &Ladder, rung: u32) -> Option<Bytes> {
    let witness_script = witness_script(env, protocol_pubkey, pos);
    rung_unsigned_tx(env, &input(pos, ladder, &witness_script), rung).ok()
}

/// Checks that `cosignature` is the protocol's over the rung it names, rebuilt
/// from the position and its ladder.
///
/// Two malformed signatures abort the call instead of returning an error (see
/// `spv_types::sig::check_signature`).
pub fn check_cosignature(
    env: &Env,
    protocol_pubkey: &BytesN<33>,
    pos: &Position,
    ladder: &Ladder,
    cosignature: &RungCosignature,
) -> Result<(), WritzLendError> {
    let witness_script = witness_script(env, protocol_pubkey, pos);
    let digests = rung_sighashes(env, &input(pos, ladder, &witness_script))?;
    let digest = digests.get(cosignature.rung as usize).ok_or(WritzLendError::RungNotSelected)?;
    sig::check_signature(env, digest, &cosignature.sig, protocol_pubkey).map_err(|error| match error {
        LadderError::SignatureInvalid => WritzLendError::CosignatureInvalid,
        other => other.into(),
    })
}

/// The complete transaction of a co-signed rung, ready to broadcast.
pub fn signed_rung_tx(
    env: &Env,
    protocol_pubkey: &BytesN<33>,
    pos: &Position,
    ladder: &Ladder,
    cosignature: &RungCosignature,
) -> Option<Bytes> {
    let witness_script = witness_script(env, protocol_pubkey, pos);
    let user_sig = ladder.sigs.get(cosignature.rung)?;
    rung_witness_tx(env, &input(pos, ladder, &witness_script), cosignature.rung, &user_sig, &cosignature.sig).ok()
}

/// Satoshis each rung pays the keeper, in rung order.
pub fn keeper_sats(pos: &Position, ladder: &Ladder) -> Result<[u64; LADDER_RUNGS_BP.len()], WritzLendError> {
    let mut sats = [0; LADDER_RUNGS_BP.len()];
    for (rung, slot) in sats.iter_mut().enumerate() {
        *slot = rung_amounts(pos.btc_satoshis, rung as u32, &ladder.keeper_spk, &ladder.payout_spk)?.keeper_sats;
    }
    Ok(sats)
}

/// Txid of one rung, internal byte order.
pub fn txid(
    env: &Env,
    protocol_pubkey: &BytesN<33>,
    pos: &Position,
    ladder: &Ladder,
    rung: u32,
) -> Result<BytesN<32>, WritzLendError> {
    let witness_script = witness_script(env, protocol_pubkey, pos);
    Ok(rung_txid(env, &input(pos, ladder, &witness_script), rung)?)
}

fn witness_script(env: &Env, protocol_pubkey: &BytesN<33>, pos: &Position) -> Bytes {
    script::redeem_script(env, protocol_pubkey, &pos.user_pubkey, pos.timelock_height)
}

fn input<'a>(pos: &'a Position, ladder: &'a Ladder, witness_script: &'a Bytes) -> LadderInput<'a> {
    LadderInput {
        outpoint_txid: &pos.btc_txid,
        vout: pos.collateral_vout,
        collateral_sats: pos.btc_satoshis,
        witness_script,
        keeper_spk: &ladder.keeper_spk,
        payout_spk: &ladder.payout_spk,
    }
}

fn rung_txids(env: &Env, input: &LadderInput) -> Result<Vec<BytesN<32>>, LadderError> {
    let mut txids = Vec::new(env);
    for rung in 0..LADDER_RUNGS_BP.len() as u32 {
        txids.push_back(rung_txid(env, input, rung)?);
    }
    Ok(txids)
}
