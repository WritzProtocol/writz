/// Writz Protocol - absorbing a loss the pool can no longer collect.
///
/// One rule for every loss, whatever recognises it: the reserve absorbs it
/// first, in full; what the reserve cannot cover lowers `supply_index`, so
/// every lender takes it at once, in proportion to their balance, rounded
/// against the lenders; what exceeds the lenders' assets, or arrives when
/// there is no lender, is recorded in `ProtocolState::unabsorbed_loss`
/// instead of being dropped. `write_off` calls it for a defaulted position.
/// Any other path that leaves debt uncollected, such as a liquidation
/// settled for less than the debt, must call it as well: removing a debt
/// from the books without lowering the claims on the pool leaves lenders and
/// the reserve credited with USDC the pool does not hold.
///
/// The way back is `cover`: USDC anyone brings in while the pool is impaired
/// pays `unabsorbed_loss` first, then raises `supply_index`, never above
/// `ProtocolState::recovery_index`, the index just before the loss that
/// impaired the pool.
use crate::error::WritzLendError;
use crate::rates::{total_supply_assets, INDEX_ONE};
use crate::types::ProtocolState;

/// Below this `supply_index` (one tenth of its starting value, `INDEX_ONE`)
/// the pool refuses new supply and new borrows.
pub const MIN_OPERATIONAL_SUPPLY_INDEX: i128 = INDEX_ONE / 10;

/// How a loss was split, in USDC stroops, and the supply index around it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LossSplit {
    pub from_reserve: i128,
    pub from_lenders: i128,
    pub unabsorbed: i128,
    pub supply_index_before: i128,
    pub supply_index_after: i128,
    /// Whether the pool is impaired after the loss.
    pub impaired_after: bool,
    /// `ProtocolState::recovery_index` after the loss: the most a cover can
    /// restore the index to, or `0` when no recovery is open.
    pub recovery_index: i128,
}

/// Absorbs `loss` into `proto`: the reserve first, then the supply index,
/// then `unabsorbed_loss`. `from_reserve + from_lenders + unabsorbed` always
/// equals `loss` (a non-positive loss changes nothing).
///
/// Never touches `total_borrowed`: the caller takes the uncollectable debt
/// off the books before calling this, wherever that debt is held. The caller
/// must also have accrued interest to the current ledger first, so the loss
/// is absorbed at the index lenders hold now.
///
/// The index falls by `ceil(from_lenders * INDEX_ONE / total_scaled_supply)`,
/// so lender assets fall by at least `from_lenders`; the rounding excess, at
/// most a stroop per lender, stays in the contract unassigned, as accrual
/// rounding does. When the loss reaches the lenders' assets the index goes
/// to zero and the rest is unabsorbed.
///
/// A loss that moves the pool from not impaired to impaired records the
/// index it started from as `recovery_index`, the target of any later
/// cover. A further loss while the pool stays impaired keeps that target,
/// which is at least every later starting index, so one cover repairs them
/// all. A loss that leaves a pool that was not impaired still not impaired
/// clears any target left from an impairment that interest has since
/// repaired.
pub fn absorb_loss(proto: &mut ProtocolState, loss: i128) -> LossSplit {
    let before = proto.supply_index;
    if loss <= 0 {
        return LossSplit {
            from_reserve: 0,
            from_lenders: 0,
            unabsorbed: 0,
            supply_index_before: before,
            supply_index_after: before,
            impaired_after: is_impaired(proto),
            recovery_index: proto.recovery_index,
        };
    }
    let was_impaired = is_impaired(proto);

    let from_reserve = loss.min(proto.reserve_usdc.max(0));
    proto.reserve_usdc -= from_reserve;
    let rest = loss - from_reserve;

    let assets = total_supply_assets(proto, proto.supply_index);
    let (from_lenders, unabsorbed) = if rest == 0 {
        (0, 0)
    } else if proto.total_scaled_supply <= 0 || assets <= 0 {
        (0, rest)
    } else if rest < assets {
        let scaled = proto.total_scaled_supply;
        let drop = rest
            .saturating_mul(INDEX_ONE)
            .saturating_add(scaled - 1)
            / scaled;
        proto.supply_index = proto.supply_index.saturating_sub(drop).max(0);
        (rest, 0)
    } else {
        proto.supply_index = 0;
        (assets, rest - assets)
    };
    proto.unabsorbed_loss = proto.unabsorbed_loss.saturating_add(unabsorbed);

    let impaired_after = is_impaired(proto);
    if !was_impaired {
        proto.recovery_index = if impaired_after { before } else { 0 };
    }

    LossSplit {
        from_reserve,
        from_lenders,
        unabsorbed,
        supply_index_before: before,
        supply_index_after: proto.supply_index,
        impaired_after,
        recovery_index: proto.recovery_index,
    }
}

/// True when the pool must refuse new supply and new borrows: the supply
/// index has fallen below `MIN_OPERATIONAL_SUPPLY_INDEX`, or some loss was
/// left unabsorbed. Interest can lift the index back on its own; only a
/// `cover` lowers `unabsorbed_loss`.
pub fn is_impaired(proto: &ProtocolState) -> bool {
    proto.supply_index < MIN_OPERATIONAL_SUPPLY_INDEX || proto.unabsorbed_loss != 0
}

/// The USDC, in stroops, a cover would use to repair the pool in full, as
/// `(to_unabsorbed, to_lenders)`: all of `unabsorbed_loss`, then what lifts
/// `supply_index` back to `recovery_index`, rounded up, so that paying
/// exactly this much reaches the target. Both are zero when the pool is not
/// impaired, since a cover is then refused.
///
/// `Overflow` when the need does not fit in an `i128`, so a need is never
/// silently capped.
pub fn recovery_need(proto: &ProtocolState) -> Result<(i128, i128), WritzLendError> {
    if !is_impaired(proto) {
        return Ok((0, 0));
    }
    let scaled = proto.total_scaled_supply;
    let (index, target) = (proto.supply_index, proto.recovery_index);
    let to_lenders = if scaled > 0 && index < target {
        scaled
            .checked_mul(target - index)
            .and_then(|v| v.checked_add(INDEX_ONE - 1))
            .ok_or(WritzLendError::Overflow)?
            / INDEX_ONE
    } else {
        0
    };
    Ok((proto.unabsorbed_loss.max(0), to_lenders))
}

/// How a cover was used, in USDC stroops, and the pool around it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CoverSplit {
    /// Paid against `unabsorbed_loss`.
    pub to_unabsorbed: i128,
    /// Paid to the lenders through `supply_index`.
    pub to_lenders: i128,
    pub supply_index_before: i128,
    pub supply_index_after: i128,
    /// The target the index was restored towards: `recovery_index` as it
    /// stood before the cover.
    pub recovery_index: i128,
    pub unabsorbed_after: i128,
    pub impaired_after: bool,
}

impl CoverSplit {
    /// The USDC the cover uses; never more than the amount offered.
    pub fn used(&self) -> i128 {
        self.to_unabsorbed + self.to_lenders
    }
}

/// Applies up to `amount` USDC to an impaired pool: `unabsorbed_loss` first,
/// then `supply_index` raised additively by `floor(x * INDEX_ONE /
/// total_scaled_supply)`, the same arithmetic as accrual.
///
/// Only a cover that pays the whole of `recovery_need` can reopen the pool:
/// it takes exactly that need, restores the index to `recovery_index` and
/// clears it. A cover of less never reopens the pool: after the unabsorbed
/// loss, it raises the index at most to just below
/// `MIN_OPERATIONAL_SUPPLY_INDEX` and takes only what that allows, so a small
/// payment cannot end a recovery that a full cover would complete. Either
/// way lender assets rise by at most `to_lenders` and the index never passes
/// the target.
///
/// The caller must have accrued interest to the current ledger first and
/// checked that the pool is impaired. Never touches `reserve_usdc` or
/// `total_borrowed`. Refused, with the state unchanged, with
/// `NothingToCover` when the cover would use nothing, and with `Overflow`
/// when a product does not fit in an `i128`.
pub fn cover(proto: &mut ProtocolState, amount: i128) -> Result<CoverSplit, WritzLendError> {
    let (need_unabsorbed, need_lenders) = recovery_need(proto)?;
    let need = need_unabsorbed.checked_add(need_lenders).ok_or(WritzLendError::Overflow)?;
    let before = proto.supply_index;
    let target = proto.recovery_index;
    let scaled = proto.total_scaled_supply;

    let amount = amount.max(0);
    let full = amount >= need;
    let to_unabsorbed = amount.min(need_unabsorbed);
    let (to_lenders, cap) = if full {
        (need_lenders, target)
    } else {
        // Short of the need: stop just below the operational index.
        let cap = target.min(MIN_OPERATIONAL_SUPPLY_INDEX - 1);
        let room = if scaled > 0 && before < cap {
            scaled.checked_mul(cap - before).ok_or(WritzLendError::Overflow)? / INDEX_ONE
        } else {
            0
        };
        ((amount - to_unabsorbed).min(room), cap)
    };
    if to_unabsorbed + to_lenders == 0 {
        return Err(WritzLendError::NothingToCover);
    }

    if to_lenders > 0 {
        let raise = to_lenders.checked_mul(INDEX_ONE).ok_or(WritzLendError::Overflow)? / scaled;
        proto.supply_index = before.checked_add(raise).ok_or(WritzLendError::Overflow)?.min(cap);
    }
    proto.unabsorbed_loss -= to_unabsorbed;

    let impaired_after = is_impaired(proto);
    if !impaired_after {
        proto.recovery_index = 0;
    }

    Ok(CoverSplit {
        to_unabsorbed,
        to_lenders,
        supply_index_before: before,
        supply_index_after: proto.supply_index,
        recovery_index: target,
        unabsorbed_after: proto.unabsorbed_loss,
        impaired_after,
    })
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;

    fn state(scaled: i128, index: i128, reserve: i128) -> ProtocolState {
        ProtocolState {
            total_scaled_supply: scaled,
            supply_index: index,
            total_borrowed: 0,
            last_keeper_heartbeat: 0,
            reserve_usdc: reserve,
            borrow_index: INDEX_ONE,
            index_ledger: 0,
            unabsorbed_loss: 0,
            recovery_index: 0,
        }
    }

    /// The fields a cover may change, to check a refused one changed none.
    fn cover_fields(p: &ProtocolState) -> (i128, i128, i128, i128, i128, i128) {
        (p.supply_index, p.unabsorbed_loss, p.recovery_index, p.total_scaled_supply, p.reserve_usdc, p.total_borrowed)
    }

    fn assets(p: &ProtocolState) -> i128 {
        total_supply_assets(p, p.supply_index)
    }

    #[test]
    fn a_non_positive_loss_changes_nothing() {
        for loss in [0, -5] {
            let mut p = state(1_000, INDEX_ONE, 7);
            let split = absorb_loss(&mut p, loss);
            assert_eq!((split.from_reserve, split.from_lenders, split.unabsorbed), (0, 0, 0));
            assert_eq!((p.reserve_usdc, p.supply_index, p.unabsorbed_loss), (7, INDEX_ONE, 0));
        }
    }

    #[test]
    fn the_reserve_absorbs_what_it_covers_and_the_index_is_unchanged() {
        let mut p = state(1_000_000, INDEX_ONE, 500);
        let split = absorb_loss(&mut p, 300);
        assert_eq!((split.from_reserve, split.from_lenders, split.unabsorbed), (300, 0, 0));
        assert_eq!(p.reserve_usdc, 200);
        assert_eq!(p.supply_index, INDEX_ONE);
        assert_eq!(split.supply_index_after, split.supply_index_before);
    }

    #[test]
    fn the_lenders_absorb_what_the_reserve_cannot_rounded_against_them() {
        // 3 scaled units at index 1: a 1-stroop index cut cannot split evenly.
        let mut p = state(3_000_000, INDEX_ONE, 100);
        let split = absorb_loss(&mut p, 1_100);
        assert_eq!((split.from_reserve, split.from_lenders, split.unabsorbed), (100, 1_000, 0));
        assert_eq!(p.reserve_usdc, 0);
        // ceil(1_000 * 1e18 / 3_000_000)
        let drop = (1_000 * INDEX_ONE + 3_000_000 - 1) / 3_000_000;
        assert_eq!(p.supply_index, INDEX_ONE - drop);
        assert!(3_000_000 - assets(&p) >= 1_000);
    }

    #[test]
    fn a_loss_beyond_lender_assets_is_recorded_as_unabsorbed() {
        let mut p = state(1_000, INDEX_ONE, 10);
        let split = absorb_loss(&mut p, 1_500);
        assert_eq!((split.from_reserve, split.from_lenders, split.unabsorbed), (10, 1_000, 490));
        assert_eq!(p.supply_index, 0);
        assert_eq!(p.unabsorbed_loss, 490);
        assert!(is_impaired(&p));
    }

    #[test]
    fn a_loss_with_no_lenders_is_unabsorbed() {
        let mut p = state(0, INDEX_ONE, 0);
        let split = absorb_loss(&mut p, 42);
        assert_eq!((split.from_reserve, split.from_lenders, split.unabsorbed), (0, 0, 42));
        assert_eq!(p.supply_index, INDEX_ONE);
        assert_eq!(p.unabsorbed_loss, 42);
    }

    #[test]
    fn unabsorbed_losses_accumulate() {
        let mut p = state(0, INDEX_ONE, 0);
        absorb_loss(&mut p, 5);
        absorb_loss(&mut p, 6);
        assert_eq!(p.unabsorbed_loss, 11);
    }

    #[test]
    fn the_pool_is_impaired_below_a_tenth_of_the_starting_index() {
        assert!(!is_impaired(&state(1, MIN_OPERATIONAL_SUPPLY_INDEX, 0)));
        assert!(is_impaired(&state(1, MIN_OPERATIONAL_SUPPLY_INDEX - 1, 0)));
        let mut p = state(1, INDEX_ONE, 0);
        p.unabsorbed_loss = 1;
        assert!(is_impaired(&p));
    }

    /// Random states and losses: the split always adds up, the reserve is
    /// spent first, the index never goes negative, and lender assets fall by
    /// at least what they were charged and never more than they held.
    #[test]
    fn the_split_adds_up_over_random_states() {
        let mut seed: u64 = 0x10_55;
        let mut next = |hi: u64| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((seed >> 11) % hi) as i128
        };
        for _ in 0..20_000 {
            let scaled = next(10_000_000_000_000);
            let index = INDEX_ONE / 2 + next(4_000_000_000_000_000_000);
            let reserve = next(1_000_000_000);
            let mut p = state(scaled, index, reserve);
            let assets_before = assets(&p);
            let loss = next((assets_before + reserve + 1_000_000) as u64 + 1);
            let split = absorb_loss(&mut p, loss);

            assert_eq!(split.from_reserve + split.from_lenders + split.unabsorbed, loss);
            assert_eq!(split.from_reserve, loss.min(reserve));
            assert_eq!(p.reserve_usdc, reserve - split.from_reserve);
            assert!(p.supply_index >= 0 && p.supply_index <= index);
            let fell = assets_before - assets(&p);
            assert!(fell >= split.from_lenders, "assets fell {fell} < charged {}", split.from_lenders);
            assert!(fell <= assets_before);
            if split.unabsorbed > 0 {
                assert_eq!(split.from_lenders, assets_before);
            }
            assert_eq!(p.unabsorbed_loss, split.unabsorbed);
        }
    }

    // ── Recovery: recovery_index and cover ────────────────────────────────────

    /// A pool of `scaled` units at the starting index, then a loss to the
    /// lenders that takes the index to `index`, impairing it if below a tenth.
    fn impaired(scaled: i128, index: i128) -> ProtocolState {
        let mut p = state(scaled, INDEX_ONE, 0);
        let loss = assets(&p) - total_supply_assets(&p, index);
        absorb_loss(&mut p, loss);
        p
    }

    #[test]
    fn a_loss_that_impairs_records_the_index_before_it() {
        let mut p = state(1_000_000_000, INDEX_ONE, 0);
        let split = absorb_loss(&mut p, 950_000_000);
        assert!(split.impaired_after && is_impaired(&p));
        assert_eq!(p.recovery_index, INDEX_ONE);
        assert_eq!(split.recovery_index, INDEX_ONE);
    }

    #[test]
    fn a_loss_that_does_not_impair_records_no_target() {
        let mut p = state(1_000_000_000, INDEX_ONE, 0);
        let split = absorb_loss(&mut p, 100_000_000);
        assert!(!split.impaired_after);
        assert_eq!((p.recovery_index, split.recovery_index), (0, 0));
    }

    /// A pool that interest reopened keeps no stale target past its next loss.
    #[test]
    fn a_loss_that_does_not_impair_clears_a_stale_target() {
        let mut p = state(1_000_000_000, INDEX_ONE, 0);
        p.recovery_index = 2 * INDEX_ONE;
        absorb_loss(&mut p, 1);
        assert_eq!(p.recovery_index, 0);
    }

    #[test]
    fn a_second_loss_while_impaired_keeps_the_first_target() {
        let mut p = state(1_000_000_000, INDEX_ONE, 0);
        absorb_loss(&mut p, 950_000_000);
        let first = p.recovery_index;
        let split = absorb_loss(&mut p, 10_000_000);
        assert!(split.impaired_after);
        assert_eq!(p.recovery_index, first);
        assert_eq!(split.recovery_index, first);
    }

    #[test]
    fn recovery_need_is_zero_when_the_pool_is_not_impaired() {
        let mut p = state(1_000_000_000, INDEX_ONE / 2, 0);
        p.recovery_index = INDEX_ONE;
        assert_eq!(recovery_need(&p), Ok((0, 0)));
    }

    #[test]
    fn cover_pays_unabsorbed_first() {
        let mut p = state(1_000, INDEX_ONE, 0);
        absorb_loss(&mut p, 1_500);
        assert_eq!((p.supply_index, p.unabsorbed_loss, p.recovery_index), (0, 500, INDEX_ONE));
        let split = cover(&mut p, 300).unwrap();
        assert_eq!((split.to_unabsorbed, split.to_lenders), (300, 0));
        assert_eq!((p.unabsorbed_loss, p.supply_index), (200, 0));
        assert!(split.impaired_after);
        // Short of the need, the rest of the cover stops below a tenth.
        let split = cover(&mut p, 700).unwrap();
        assert_eq!((split.to_unabsorbed, split.to_lenders), (200, 99));
        assert_eq!(p.unabsorbed_loss, 0);
        assert!(split.impaired_after);
        let split = cover(&mut p, i128::MAX).unwrap();
        assert_eq!(split.to_lenders, 901);
        assert_eq!(assets(&p), 1_000);
        assert!(!split.impaired_after);
    }

    /// A payment short of the need, however close, never reopens the pool:
    /// it stops just below a tenth, and the full cover after it still
    /// restores the target.
    #[test]
    fn a_partial_cover_never_reopens_the_pool() {
        let mut p = impaired(1_000_000_000, MIN_OPERATIONAL_SUPPLY_INDEX - 1_000_000_000_000);
        let (_, need) = recovery_need(&p).unwrap();
        let split = cover(&mut p, need - 1).unwrap();
        assert!(split.impaired_after && is_impaired(&p));
        assert!(p.supply_index < MIN_OPERATIONAL_SUPPLY_INDEX);
        assert_eq!(p.recovery_index, INDEX_ONE);
        assert!(split.used() < need / 100, "a partial cover used {} of {need}", split.used());

        // At the cap, a further partial cover buys nothing and is refused.
        let state_before = cover_fields(&p);
        assert_eq!(cover(&mut p, 1), Err(WritzLendError::NothingToCover));
        assert_eq!(cover_fields(&p), state_before);

        let (_, rest) = recovery_need(&p).unwrap();
        let split = cover(&mut p, rest).unwrap();
        assert_eq!(split.used(), rest);
        assert_eq!(p.supply_index, INDEX_ONE);
        assert!(!is_impaired(&p));
    }

    #[test]
    fn paying_the_need_reaches_the_recovery_index_exactly() {
        // 3 scaled units per stroop of rounding: the need is rounded up.
        let mut p = impaired(3_000_000_007, INDEX_ONE / 20 + 3);
        let target = p.recovery_index;
        let (u, l) = recovery_need(&p).unwrap();
        assert_eq!(u, 0);
        let split = cover(&mut p, l).unwrap();
        assert_eq!(split.used(), l);
        assert_eq!(p.supply_index, target);
        assert!(!split.impaired_after);
        assert_eq!(p.recovery_index, 0);
        assert_eq!(split.recovery_index, target);
    }

    #[test]
    fn cover_stops_at_the_recovery_index_and_takes_only_what_it_needs() {
        let mut p = impaired(1_000_000_000, INDEX_ONE / 20);
        let (_, need) = recovery_need(&p).unwrap();
        let split = cover(&mut p, need * 10).unwrap();
        assert_eq!(split.used(), need);
        assert_eq!(p.supply_index, INDEX_ONE);
        assert_eq!(assets(&p), 1_000_000_000);
    }

    #[test]
    fn a_partial_cover_keeps_the_target() {
        let mut p = impaired(1_000_000_000, 0);
        let split = cover(&mut p, 50_000_000).unwrap();
        assert_eq!(split.to_lenders, 50_000_000);
        assert!(split.impaired_after && is_impaired(&p));
        assert_eq!(p.recovery_index, INDEX_ONE);
        assert_eq!(assets(&p), 50_000_000);
    }

    #[test]
    fn a_full_cover_clears_the_recovery_index() {
        let mut p = impaired(1_000_000_000, 0);
        let split = cover(&mut p, i128::MAX).unwrap();
        assert_eq!(split.used(), 1_000_000_000);
        assert!(!split.impaired_after && !is_impaired(&p));
        assert_eq!(p.recovery_index, 0);
    }

    #[test]
    fn cover_never_touches_the_reserve_or_the_debt() {
        let mut p = impaired(1_000_000_000, 0);
        p.reserve_usdc = 7;
        p.total_borrowed = 9;
        cover(&mut p, i128::MAX).unwrap();
        assert_eq!((p.reserve_usdc, p.total_borrowed), (7, 9));
    }

    /// A need that does not fit in an i128 is an error, never a capped value
    /// that would take too little and report the pool repaired.
    #[test]
    fn an_overflowing_need_is_refused() {
        let mut p = state(i128::MAX / 2, 0, 0);
        p.recovery_index = INDEX_ONE;
        assert_eq!(recovery_need(&p), Err(WritzLendError::Overflow));
        assert_eq!(cover(&mut p, 1), Err(WritzLendError::Overflow));
        assert_eq!(p.supply_index, 0);
    }

    /// Random pools through random sequences of losses, lender exits and
    /// covers: a cover uses at most what it is offered, split exactly; lender
    /// assets rise by at most what was paid to them; the index never passes
    /// the target; an unabsorbed loss implies an index of zero or no lenders;
    /// the need is exactly what an unbounded cover uses, after which nothing
    /// is unabsorbed and every lender is back at the target; a cover short of
    /// the need always leaves the pool impaired, and one of the need or more
    /// reopens it whenever lenders remain.
    #[test]
    fn covers_never_overpay_over_random_sequences() {
        let mut seed: u64 = 0x0554;
        let mut next = |hi: u64| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((seed >> 11) % hi.max(1)) as i128
        };
        let (mut covers, mut full) = (0u32, 0u32);
        for _ in 0..4_000 {
            let scaled = 1 + next(10_000_000_000_000);
            let index = INDEX_ONE / 2 + next(4_000_000_000_000_000_000);
            let mut p = state(scaled, index, next(1_000_000_000));
            for _ in 0..12 {
                match next(4) {
                    0 => {
                        let loss = next((assets(&p) + p.reserve_usdc + 1_000) as u64 + 1);
                        absorb_loss(&mut p, loss);
                    }
                    // A lender leaves with part of the pool.
                    1 => p.total_scaled_supply -= next(p.total_scaled_supply as u64 + 1),
                    k => {
                        if !is_impaired(&p) {
                            assert_eq!(recovery_need(&p), Ok((0, 0)));
                            continue;
                        }
                        let (u, l) = recovery_need(&p).unwrap();
                        let target = p.recovery_index;
                        let before = assets(&p);
                        let need = u + l;
                        let amount = if k == 2 { 1 + next(need as u64 + 1) } else { i128::MAX };
                        let state_before = cover_fields(&p);
                        let split = match cover(&mut p, amount) {
                            Ok(split) => split,
                            Err(err) => {
                                // Only a cover that could use nothing is refused.
                                assert_eq!(err, WritzLendError::NothingToCover);
                                assert!(need == 0 || (amount < need && u == 0));
                                assert_eq!(cover_fields(&p), state_before);
                                continue;
                            }
                        };
                        covers += 1;
                        if amount < need {
                            assert!(split.impaired_after && is_impaired(&p), "a partial cover reopened the pool");
                            assert_eq!(p.recovery_index, target);
                        } else if p.total_scaled_supply > 0 {
                            assert!(!is_impaired(&p), "a full cover left the pool impaired");
                        }
                        assert_eq!(split.used(), split.to_unabsorbed + split.to_lenders);
                        assert!(split.used() <= amount);
                        assert!(split.to_unabsorbed <= u && split.to_lenders <= l);
                        assert!(assets(&p) - before <= split.to_lenders);
                        assert!(p.supply_index <= target);
                        assert_eq!(split.recovery_index, target);
                        if amount == i128::MAX {
                            full += 1;
                            assert_eq!(split.used(), u + l);
                            assert_eq!(p.unabsorbed_loss, 0);
                            if p.total_scaled_supply > 0 {
                                assert_eq!(p.supply_index, target);
                                assert!(!is_impaired(&p));
                            }
                        }
                        if !split.impaired_after {
                            assert_eq!(p.recovery_index, 0);
                        }
                    }
                }
                if p.unabsorbed_loss > 0 {
                    assert!(p.supply_index == 0 || p.total_scaled_supply == 0);
                }
                if is_impaired(&p) && p.recovery_index > 0 {
                    assert!(p.recovery_index >= MIN_OPERATIONAL_SUPPLY_INDEX);
                }
            }
        }
        assert!(covers > 1_000 && full > 300, "covers {covers}, full {full}");
    }
}
