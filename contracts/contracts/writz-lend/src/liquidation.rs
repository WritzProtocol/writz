//! Which pre-signed rung a liquidation uses, and what the keeper owes for it.
//!
//! Arithmetic only: the caller reads the debt, the price and the ladder. An
//! amount that does not fit in an `i128` is `Overflow`, never a wrong number.

use crate::{error::WritzLendError, oracle::collateral_value_stroops, rates::BP_SCALE};

/// The rung a liquidation uses. Amounts are in USDC stroops unless they say
/// otherwise.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Selection {
    /// Index into the rung table.
    pub rung: u32,
    /// Satoshis the rung pays the keeper.
    pub keeper_sats: u64,
    /// Those satoshis at the oracle price, rounded down.
    pub keeper_value_usdc: i128,
    /// The debt plus the bonus, rounded up.
    pub required_usdc: i128,
    /// What the keeper owes for the rung.
    pub keeper_pays_usdc: i128,
    /// The part of `keeper_pays_usdc` above the debt, owed to the borrower.
    pub overshoot_usdc: i128,
    /// Debt that not even the top rung covers.
    pub shortfall_usdc: i128,
}

/// Selects the smallest rung whose keeper output is worth the debt plus the
/// bonus, or the top rung if none is. `keeper_sats` is what each rung pays the
/// keeper, in ascending order.
///
/// A covering rung costs the keeper its value less the bonus on the debt. A
/// top rung that does not cover costs its value divided by one plus the bonus
/// rate, rounded down, so the keeper still gains the bonus on what it pays.
pub fn select_rung(
    keeper_sats: &[u64],
    debt: i128,
    bonus_bp: u32,
    price: i128,
) -> Result<Selection, WritzLendError> {
    let with_bonus_bp = BP_SCALE + bonus_bp as i128;
    let required = debt
        .checked_mul(with_bonus_bp)
        .and_then(|scaled| scaled.checked_add(BP_SCALE - 1))
        .ok_or(WritzLendError::Overflow)?
        / BP_SCALE;

    let mut top = None;
    for (rung, &sats) in keeper_sats.iter().enumerate() {
        let value = collateral_value_stroops(sats, price).ok_or(WritzLendError::Overflow)?;
        let selection = Selection {
            rung: rung as u32,
            keeper_sats: sats,
            keeper_value_usdc: value,
            required_usdc: required,
            keeper_pays_usdc: 0,
            overshoot_usdc: 0,
            shortfall_usdc: 0,
        };
        if value >= required {
            let overshoot = value - required;
            let keeper_pays = debt.checked_add(overshoot).ok_or(WritzLendError::Overflow)?;
            return Ok(Selection { keeper_pays_usdc: keeper_pays, overshoot_usdc: overshoot, ..selection });
        }
        top = Some(selection);
    }

    let top = top.ok_or(WritzLendError::LadderMissing)?;
    let keeper_pays =
        top.keeper_value_usdc.checked_mul(BP_SCALE).ok_or(WritzLendError::Overflow)? / with_bonus_bp;
    Ok(Selection { keeper_pays_usdc: keeper_pays, shortfall_usdc: debt - keeper_pays, ..top })
}
