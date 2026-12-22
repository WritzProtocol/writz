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
pub fn absorb_loss(proto: &mut ProtocolState, loss: i128) -> LossSplit {
    let before = proto.supply_index;
    if loss <= 0 {
        return LossSplit {
            from_reserve: 0,
            from_lenders: 0,
            unabsorbed: 0,
            supply_index_before: before,
            supply_index_after: before,
        };
    }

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

    LossSplit {
        from_reserve,
        from_lenders,
        unabsorbed,
        supply_index_before: before,
        supply_index_after: proto.supply_index,
    }
}

/// True when the pool must refuse new supply and new borrows: the supply
/// index has fallen below `MIN_OPERATIONAL_SUPPLY_INDEX`, or some loss was
/// left unabsorbed. Nothing lowers `unabsorbed_loss`, so the second
/// condition is permanent for the contract.
pub fn is_impaired(proto: &ProtocolState) -> bool {
    proto.supply_index < MIN_OPERATIONAL_SUPPLY_INDEX || proto.unabsorbed_loss != 0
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
        }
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
}
