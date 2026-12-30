//! Which rung a liquidation selects and what it costs the keeper: the pure
//! selection first, then `liquidate` and `quote_liquidation`.

use std::format;

use super::{
    ladder::{array, assert_call_resources, vector, Case},
    *,
};
use crate::{
    liquidation::{select_rung, Selection},
    storage::DataKey,
    types::{LiquidationQuote, LiquidationReceipt},
};

/// What each rung of 500,000 sats pays the keeper: its share of the
/// collateral less 490 sats.
const RUNGS: [u64; 10] =
    [99_510, 149_510, 199_510, 249_510, 299_510, 349_510, 399_510, 437_010, 474_510, 499_510];
const BONUS_BP: u32 = 1_000;

/// Whole dollars per BTC, in USDC stroops.
const fn usd(price: i128) -> i128 {
    price * 10_000_000
}

fn select(debt: i128, price: i128) -> Selection {
    select_rung(&RUNGS, debt, BONUS_BP, price).unwrap()
}

/// Debt, price and expected rung. At $60,000 a satoshi is worth 6,000
/// stroops; each pair of rows is the largest debt a rung covers and the next.
const COVERED: [(i128, i128, u32); 25] = [
    (1, 60_000, 0),
    (542_781_818, 60_000, 0),
    (542_781_819, 60_000, 1),
    (815_509_090, 60_000, 1),
    (815_509_091, 60_000, 2),
    (1_088_236_363, 60_000, 2),
    (1_088_236_364, 60_000, 3),
    (1_360_963_636, 60_000, 3),
    (1_360_963_637, 60_000, 4),
    (1_633_690_909, 60_000, 4),
    (1_633_690_910, 60_000, 5),
    (1_906_418_181, 60_000, 5),
    (1_906_418_182, 60_000, 6),
    (2_179_145_454, 60_000, 6),
    (2_179_145_455, 60_000, 7),
    (2_383_690_909, 60_000, 7),
    (2_383_690_910, 60_000, 8),
    (2_588_236_363, 60_000, 8),
    (2_588_236_364, 60_000, 9),
    (2_724_600_000, 60_000, 9),
    // One debt as the price falls: 200 USDC, which needs 220.
    (2_000_000_000, 120_000, 2),
    (2_000_000_000, 90_000, 3),
    (2_000_000_000, 51_000, 7),
    (2_000_000_000, 47_000, 8),
    (2_000_000_000, 45_000, 9),
];

#[test]
fn select_rung_picks_the_smallest_covering_rung() {
    for (debt, price, rung) in COVERED {
        let selection = select(debt, usd(price));
        let row = format!("{debt} at {price}");
        assert_eq!((selection.rung, selection.shortfall_usdc), (rung, 0), "{row}");
        assert_eq!(selection.keeper_sats, RUNGS[rung as usize], "{row}");
        assert_eq!(selection.keeper_value_usdc, RUNGS[rung as usize] as i128 * price / 10, "{row}");
    }
}

#[test]
fn select_rung_keeper_gain_is_exactly_the_bonus() {
    for (debt, price, _) in COVERED {
        let s = select(debt, usd(price));
        let gain = s.keeper_value_usdc - s.keeper_pays_usdc;
        assert_eq!(gain, s.required_usdc - debt, "{debt} at {price}");
        // 10% of the debt, rounded up to a stroop.
        assert!(gain * 10 >= debt && (gain - 1) * 10 < debt, "{debt} at {price}");
        assert_eq!(s.keeper_pays_usdc, debt + s.overshoot_usdc, "{debt} at {price}");
    }
}

/// 200 USDC against 210 USDC of Bitcoin.
#[test]
fn select_rung_falls_back_to_the_top_rung_with_a_shortfall() {
    let selection = select(2_000_000_000, usd(42_000));
    assert_eq!(selection, Selection {
        rung: 9,
        keeper_sats: 499_510,
        keeper_value_usdc: 2_097_942_000,
        required_usdc: 2_200_000_000,
        keeper_pays_usdc: 1_907_220_000,
        overshoot_usdc: 0,
        shortfall_usdc: 92_780_000,
    });
    assert!(selection.keeper_pays_usdc * 11 <= selection.keeper_value_usdc * 10);

    // The division has a remainder: 2,097,942,001 / 1.1 = 1,907,220,000.9.
    let sats = [2_097_942_001];
    let rounded = select_rung(&sats, 2_000_000_000, BONUS_BP, 100_000_000).unwrap();
    assert_eq!((rounded.keeper_pays_usdc, rounded.shortfall_usdc), (1_907_220_000, 92_780_000));
}

#[test]
fn select_rung_at_an_exact_boundary_takes_the_lower_rung() {
    // 110 stroops are required.
    let at = |values: &[u64]| select_rung(values, 100, BONUS_BP, 100_000_000).unwrap();
    let exact = at(&[109, 110, 111]);
    assert_eq!((exact.rung, exact.keeper_value_usdc, exact.required_usdc), (1, 110, 110));
    assert_eq!((exact.keeper_pays_usdc, exact.overshoot_usdc, exact.shortfall_usdc), (100, 0, 0));
    let above = at(&[109, 111]);
    assert_eq!((above.rung, above.keeper_pays_usdc, above.overshoot_usdc), (1, 101, 1));
    let below = at(&[109]);
    assert_eq!((below.rung, below.keeper_pays_usdc, below.shortfall_usdc), (0, 99, 1));
}

#[test]
fn select_rung_of_a_one_stroop_debt() {
    // The bonus on one stroop rounds up to one more.
    let covered = select_rung(&[1, 2, 3], 1, BONUS_BP, 100_000_000).unwrap();
    assert_eq!((covered.rung, covered.required_usdc, covered.keeper_pays_usdc), (1, 2, 1));
    let uncovered = select_rung(&[1], 1, BONUS_BP, 100_000_000).unwrap();
    assert_eq!((uncovered.keeper_pays_usdc, uncovered.shortfall_usdc), (0, 1));
}

#[test]
fn select_rung_with_rungs_worth_nothing() {
    // At one stroop per BTC every rung is worth zero.
    let worthless = select(2_000_000_000, 1);
    assert_eq!((worthless.rung, worthless.keeper_value_usdc), (9, 0));
    assert_eq!((worthless.keeper_pays_usdc, worthless.overshoot_usdc), (0, 0));
    assert_eq!(worthless.shortfall_usdc, 2_000_000_000);
    // Rungs worth 0, 1 and 2 stroops.
    let some = select_rung(&[50_000_000, 100_000_000, 200_000_000], 1, BONUS_BP, 1).unwrap();
    assert_eq!((some.rung, some.keeper_pays_usdc), (2, 1));
}

#[test]
fn select_rung_overflow_is_an_error() {
    let overflow = Err(WritzLendError::Overflow);
    let largest_debt = (i128::MAX - 9_999) / 11_000;
    assert_eq!(select(largest_debt, usd(60_000)).rung, 9);
    for debt in [largest_debt + 1, 1 << 120, i128::MAX] {
        assert_eq!(select_rung(&RUNGS, debt, BONUS_BP, usd(60_000)), overflow, "{debt}");
    }
    let largest_price = i128::MAX / 499_510;
    assert_eq!(select(largest_debt, largest_price).rung, 9);
    assert_eq!(select_rung(&RUNGS, largest_debt, BONUS_BP, largest_price + 1), overflow);
    assert_eq!(select_rung(&RUNGS, 1, BONUS_BP, i128::MAX), overflow);
}

#[test]
fn select_rung_without_rungs_is_an_error() {
    assert_eq!(select_rung(&[], 1, BONUS_BP, usd(60_000)), Err(WritzLendError::LadderMissing));
}

/// Random ladders, debts, bonuses and prices, checked without repeating the
/// divisions of `select_rung`.
#[test]
fn select_rung_properties_hold_over_a_random_sweep() {
    let mut rng = Lcg(494);
    let (mut covered, mut uncovered) = ([0u32; 10], 0);
    for i in 0..50_000 {
        let (max_sats, max_price) = (10u64.pow(rng.range(4, 12) as u32), 10u64.pow(rng.range(1, 14) as u32));
        let collateral = rng.range(crate::MIN_DEPOSIT_FLOOR_SATS, max_sats);
        let sats = spv_types::ladder::LADDER_RUNGS_BP.map(|bp| collateral * bp as u64 / 10_000 - 490);
        let price = rng.range(1, max_price) as i128;
        let bonus = rng.range(0, 3_000) as u32;
        // From nothing to 1.5 times the collateral, so that some are not covered.
        let worth = collateral as i128 * price / 100_000_000;
        let debt = (worth * rng.range(0, 15_000) as i128 / 10_000).max(1);
        let s = select_rung(&sats, debt, bonus, price).unwrap();
        let row = format!("{i}: {collateral} sats, debt {debt}, bonus {bonus}, price {price}");

        let with_bonus = 10_000 + bonus as i128;
        let covers = |rung: usize| {
            let value = sats[rung] as i128 * price / 100_000_000;
            value * 10_000 >= debt * with_bonus
        };
        let rung = s.rung as usize;
        assert!((0..rung).all(|lower| !covers(lower)), "{row}");
        assert_eq!(s.keeper_sats, sats[rung], "{row}");
        assert!(s.keeper_pays_usdc >= 0 && s.overshoot_usdc >= 0 && s.shortfall_usdc >= 0, "{row}");

        let gain = s.keeper_value_usdc - s.keeper_pays_usdc;
        let bonus_on = |amount: i128| amount * bonus as i128;
        if covers(rung) {
            covered[rung] += 1;
            assert_eq!((s.keeper_pays_usdc, s.shortfall_usdc), (debt + s.overshoot_usdc, 0), "{row}");
            assert!(gain * 10_000 >= bonus_on(debt) && (gain - 1) * 10_000 < bonus_on(debt), "{row}");
        } else {
            uncovered += 1;
            assert_eq!((rung, s.overshoot_usdc), (9, 0), "{row}");
            assert_eq!(s.keeper_pays_usdc + s.shortfall_usdc, debt, "{row}");
            assert!(s.shortfall_usdc > 0, "{row}");
            // One stroop more would leave the keeper less than the bonus.
            assert!(s.keeper_pays_usdc * with_bonus <= s.keeper_value_usdc * 10_000, "{row}");
            assert!((s.keeper_pays_usdc + 1) * with_bonus > s.keeper_value_usdc * 10_000, "{row}");
        }
    }
    assert!(covered.iter().all(|&n| n > 100) && uncovered > 100, "{covered:?} {uncovered}");
}

// ── The contract ─────────────────────────────────────────────────────────────

type Terms = (LiquidationTrigger, i128, u32, u64, i128, i128, i128, BytesN<32>, u32);

fn receipt_terms(r: LiquidationReceipt) -> Terms {
    (r.trigger, r.debt, r.rung, r.keeper_sats, r.keeper_pays, r.overshoot, r.shortfall, r.rung_txid, r.deadline_height)
}

fn quote_terms(q: LiquidationQuote) -> Terms {
    (q.trigger, q.debt, q.rung, q.keeper_sats, q.keeper_pays, q.overshoot, q.shortfall, q.rung_txid, q.deadline_height)
}

fn quote(s: &Setup, outpoint: &Outpoint) -> Result<Terms, WritzLendError> {
    match s.client.try_quote_liquidation(outpoint) {
        Ok(Ok(quote)) => Ok(quote_terms(quote)),
        Err(Ok(error)) => Err(error),
        other => panic!("unexpected quote result: {other:?}"),
    }
}

fn liquidate(s: &Setup, outpoint: &Outpoint, max_usdc_in: i128) -> Result<Terms, WritzLendError> {
    match s.client.try_liquidate(&s.keeper, outpoint, &max_usdc_in) {
        Ok(Ok(receipt)) => Ok(receipt_terms(receipt)),
        Err(Ok(error)) => Err(error),
        other => panic!("unexpected liquidate result: {other:?}"),
    }
}

/// The stored position and protocol state, and every USDC balance involved.
fn state(s: &Setup, outpoint: &Outpoint) -> std::string::String {
    let stored = s.env.as_contract(&s.client.address, || {
        let ttl = crate::storage::entry_ttl(&s.env);
        format!("{:?} {:?}", crate::storage::get_position(&s.env, outpoint, ttl), crate::storage::get_protocol(&s.env))
    });
    let balances = [&s.keeper, &s.depositor, &s.client.address].map(|who| usdc_balance(s, who));
    format!("{stored} {balances:?}")
}

/// 200 USDC against 0.005 BTC at `usd`, due at the mock tip.
fn matured_loan_at_price(s: &Setup, usd: i128) -> Outpoint {
    let outpoint = loan_at_price(s, usd);
    spv_mock(s).set_tip(&TEST_MATURITY);
    outpoint
}

#[test]
fn liquidate_refuses_above_max_usdc_in() {
    // 30,197,000 stroops above the debt, and 92,780,000 below it.
    for (price, keeper_pays) in [(47_000, 2_030_197_000), (42_000, 1_907_220_000)] {
        let s = setup();
        let outpoint = matured_loan_at_price(&s, price);
        let before = state(&s, &outpoint);
        for max in [i128::MIN, -1, 0, keeper_pays - 1] {
            assert_eq!(liquidate(&s, &outpoint, max), Err(WritzLendError::SlippageExceeded), "{price}: {max}");
            assert_eq!(state(&s, &outpoint), before, "{price}: {max}");
        }
        let keeper_before = usdc_balance(&s, &s.keeper);
        assert_eq!(liquidate(&s, &outpoint, keeper_pays).unwrap().4, keeper_pays, "{price}");
        assert_eq!(keeper_before - usdc_balance(&s, &s.keeper), keeper_pays, "{price}");
        assert_eq!(stored_position(&s, &outpoint).status, PositionStatus::Liquidating);
    }
}

/// Every price and tip, a year of interest after the borrow.
#[test]
fn quote_matches_liquidate() {
    let tips = [
        MOCK_TIP_HEIGHT, TEST_MATURITY - 1, TEST_MATURITY, TEST_TIMELOCK - 288, TEST_TIMELOCK - 287,
    ];
    let (mut rungs, mut errors) = (std::vec![], std::vec![]);
    for price in [0, 30_000, 42_000, 45_000, 47_000, 48_500, 52_000, 60_000, 90_000, 200_000] {
        for tip in tips {
            let s = setup();
            let outpoint = loan_at_price(&s, price);
            advance(&s, 6_311_520);
            spv_mock(&s).set_tip(&tip);
            let debt = position_at_next_write(&s, &outpoint).usdc_debt;
            assert!(debt > 2_000_000_000);

            let before = state(&s, &outpoint);
            let quoted = quote(&s, &outpoint);
            assert_eq!(state(&s, &outpoint), before, "{price} at {tip}");
            assert_eq!(liquidate(&s, &outpoint, MAX_USDC_IN), quoted, "{price} at {tip}");
            match quoted {
                Ok(terms) => {
                    assert_eq!(terms.1, debt, "{price} at {tip}");
                    rungs.push(terms.2);
                }
                Err(error) => errors.push(error as u32),
            }
        }
    }
    rungs.sort();
    rungs.dedup();
    errors.sort();
    errors.dedup();
    assert!(rungs.len() >= 5, "{rungs:?}");
    let expected = [
        WritzLendError::PositionHealthy,
        WritzLendError::OraclePriceUnavailable,
        WritzLendError::LiquidationWindowClosed,
    ];
    assert_eq!(errors, expected.map(|error| error as u32));
}

/// The refusals that do not depend on the price or the tip height.
#[test]
fn quote_refuses_what_liquidate_refuses() {
    type Prepare = fn(&Setup, &Outpoint);
    let cases: [(WritzLendError, Prepare); 6] = [
        (WritzLendError::PositionNotActive, |s, o| assert!(liquidate(s, o, MAX_USDC_IN).is_ok())),
        (WritzLendError::NothingToLiquidate, |s, o| {
            s.env.as_contract(&s.client.address, || {
                let ttl = crate::storage::entry_ttl(&s.env);
                let pos = crate::storage::get_position(&s.env, o, ttl).unwrap();
                crate::storage::set_position(&s.env, o, &Position { usdc_debt: 0, ..pos }, ttl);
            })
        }),
        (WritzLendError::StaleBitcoinTip, |s, _| spv_mock(s).clear_tip()),
        (WritzLendError::OraclePriceStale, |s, _| {
            s.env.ledger().set_timestamp(1_800_000_000);
            s.client.set_oracle(&s.admin, &s.env.register(MockReflectorStale, ()));
        }),
        (WritzLendError::LadderMissing, |s, o| {
            s.env.as_contract(&s.client.address, || s.env.storage().persistent().remove(&DataKey::Ladder(o.clone())))
        }),
        (WritzLendError::PositionNotFound, |s, o| {
            s.env.as_contract(&s.client.address, || s.env.storage().persistent().remove(&DataKey::Position(o.clone())))
        }),
    ];
    for (error, prepare) in cases {
        let s = setup();
        let outpoint = matured_loan_at_price(&s, 60_000);
        prepare(&s, &outpoint);
        let before = state(&s, &outpoint);
        assert_eq!(quote(&s, &outpoint), Err(error));
        assert_eq!(liquidate(&s, &outpoint, MAX_USDC_IN), Err(error));
        assert_eq!(state(&s, &outpoint), before, "{error:?}");
    }
}

#[test]
fn quote_needs_no_signature_and_works_while_paused() {
    let s = setup();
    let outpoint = matured_loan_at_price(&s, 47_000);
    s.client.set_paused(&s.admin, &true);
    s.env.set_auths(&[]);
    assert_eq!(quote(&s, &outpoint).unwrap().2, 8);
}

/// A debt and a price, in whole dollars, that select each rung of the vectors'
/// position.
const SELECTS: [(i128, i128); 10] = [
    (100_000_000, 60_000), (160_000_000, 60_000), (200_000_000, 60_000), (250_000_000, 60_000),
    (300_000_000, 60_000), (375_000_000, 60_000), (400_000_000, 60_000), (400_000_000, 51_000),
    (400_000_000, 48_000), (400_000_000, 45_000),
];

/// The vectors' position with a liquidation open on `rung`.
pub(super) fn liquidated_on_rung(rung: u32) -> (Case, Outpoint, LiquidationReceipt) {
    let (debt, price) = SELECTS[rung as usize];
    let case = Case::main();
    let (s, env) = (&case.s, &case.s.env);
    let oracle = env.register(MockReflectorSettable, ());
    s.client.set_oracle(&s.admin, &oracle);
    s.client.supply_usdc(&s.supplier, &10_000_000_000_i128);
    let outpoint = case.deposit().unwrap();
    s.client.borrow(&s.depositor, &outpoint, &debt);
    MockReflectorSettableClient::new(env, &oracle).set_usd(&price);
    spv_mock(s).set_tip(&(case.timelock - 4_320));
    let receipt = s.client.liquidate(&s.keeper, &outpoint, &MAX_USDC_IN);
    assert_eq!((receipt.rung, receipt.debt), (rung, debt));
    (case, outpoint, receipt)
}

/// Every rung of the vectors' position: `rung_txid` is the txid of
/// `test-vectors/ladder/v1.json`.
#[test]
fn liquidation_receipt_names_the_rung_txid_of_the_ladder() {
    for rung in 0..10 {
        let (case, _, receipt) = liquidated_on_rung(rung);
        let expected = &vector(&format!("tx-main-rung-{rung}"))["expected"];
        assert_eq!(receipt.rung_txid, array(&case.s.env, &expected["txid_internal"]), "rung {rung}");
        // The first output of the vector's transaction, after its version,
        // input and output count, is what the rung pays the keeper.
        let tx = expected["unsigned_tx"].as_str().unwrap();
        let value = u64::from_str_radix(&tx[2 * 47..2 * 55], 16).unwrap().swap_bytes();
        assert_eq!(receipt.keeper_sats, value, "rung {rung}");
    }
}

/// Prints the figures with
/// `cargo test -p writz-lend liquidation_resources -- --nocapture`.
#[test]
fn liquidation_resources() {
    let s = setup();
    let outpoint = matured_loan_at_price(&s, 42_000);
    s.client.quote_liquidation(&outpoint);
    assert_call_resources(&s.env, "quote_liquidation");
    s.client.liquidate(&s.keeper, &outpoint, &MAX_USDC_IN);
    assert_call_resources(&s.env, "liquidate");
}
