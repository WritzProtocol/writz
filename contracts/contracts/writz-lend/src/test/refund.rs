//! `refund_liquidation` undoes a liquidation whose rung was not co-signed by
//! its deadline, and `claim_keeper_refund` pays a keeper the refund could not.

use std::format;

use soroban_sdk::Event as _;

use super::{escrow::*, ladder::assert_call_resources, *};
use crate::{
    events::{KeeperRefundClaimedEvent, LiquidationOpenedEvent, LiquidationRefundedEvent},
    storage::DataKey,
    types::{Escrow, EscrowStatus},
};

/// The first tip at which what `open_at` opened can be refunded.
const DEADLINE: u32 = TEST_MATURITY + 144;

fn try_claim_refund(s: &Setup, keeper: &Address) -> Result<i128, WritzLendError> {
    match s.client.try_claim_keeper_refund(keeper) {
        Ok(Ok(amount)) => Ok(amount),
        Err(Ok(err)) => Err(err),
        other => panic!("unexpected claim_keeper_refund result: {other:?}"),
    }
}

/// Refused with `error`, with nothing stored or paid.
fn assert_refund_refused(s: &Setup, outpoint: &Outpoint, error: WritzLendError) {
    let before = snapshot(s, outpoint);
    assert_eq!(try_refund(s, outpoint), Err(error));
    assert_eq!(snapshot(s, outpoint), before);
}

fn set_usd(s: &Setup, usd: i128) {
    let oracle = s.env.as_contract(&s.client.address, || crate::storage::get_config(&s.env).unwrap().oracle);
    MockReflectorSettableClient::new(&s.env, &oracle).set_usd(&usd);
}

/// Another loan, of 100 USDC, and what a second liquidation costs the keeper.
fn second_loan(s: &Setup, tag: u8) -> Outpoint {
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.keeper, &MAX_USDC_IN);
    let tip = spv_mock(s).get_tip_status().unwrap().height;
    spv_mock(s).set_tip(&MOCK_TIP_HEIGHT);
    let outpoint = deposit_as(s, &BytesN::from_array(&s.env, &[tag; 32]));
    s.client.borrow(&s.depositor, &outpoint, &1_000_000_000);
    spv_mock(s).set_tip(&tip);
    outpoint
}

/// Points the escrow of a position at another keeper.
fn set_escrow_keeper(s: &Setup, outpoint: &Outpoint, keeper: &Address) {
    s.env.as_contract(&s.client.address, || {
        let ttl = crate::storage::entry_ttl(&s.env);
        let escrow = crate::storage::get_escrow(&s.env, outpoint, ttl).unwrap();
        crate::storage::set_escrow(&s.env, outpoint, &Escrow { keeper: keeper.clone(), ..escrow }, ttl);
    });
}

fn block_keeper(s: &Setup, blocked: bool) {
    StellarAssetClient::new(&s.env, &s.usdc).set_authorized(&s.keeper, &!blocked);
}

// ── The deadline ─────────────────────────────────────────────────────────────

#[test]
fn deadline_is_opened_tip_plus_the_window() {
    assert_eq!(crate::SETTLEMENT_WINDOW_BLOCKS, 144);
    // The last tip a liquidation can open at leaves the deadline 144 blocks
    // before the timelock height.
    for tip in [MOCK_TIP_HEIGHT, TEST_MATURITY, TEST_TIMELOCK - 288] {
        let s = setup();
        let outpoint = loan_at_price(&s, 42_000);
        spv_mock(&s).set_tip(&tip);
        let quote = s.client.quote_liquidation(&outpoint);
        let receipt = s.client.liquidate(&s.keeper, &outpoint, &MAX_USDC_IN);
        let event = last_pool_event(&s);
        let open = escrow(&s, &outpoint);
        assert_eq!(event, LiquidationOpenedEvent {
            txid: outpoint.txid.clone(),
            keeper: s.keeper.clone(),
            vout: outpoint.vout,
            trigger: receipt.trigger,
            debt: DEBT,
            keeper_pays: PAYS_UNDER,
            price: open.price,
            rung: receipt.rung,
            keeper_sats: receipt.keeper_sats,
            rung_txid: receipt.rung_txid,
            tip_height: tip,
            deadline_height: tip + 144,
        }
        .to_xdr(&s.env, &s.client.address));
        assert_eq!((quote.deadline_height, receipt.deadline_height), (tip + 144, tip + 144));
        assert_eq!((open.opened_tip, open.deadline_height), (tip, tip + 144));
        assert!(open.deadline_height + 144 <= TEST_TIMELOCK);
    }
}

#[test]
fn refund_before_the_deadline_is_refused() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    for tip in [TEST_MATURITY, DEADLINE - 1] {
        spv_mock(&s).set_tip(&tip);
        assert_refund_refused(&s, &outpoint, WritzLendError::SettlementDeadlineNotReached);
        assert_eq!(escrow(&s, &outpoint).status, EscrowStatus::Open);
    }
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
}

/// Whether the rung paid above the debt or left some of it uncovered, what
/// comes back is what went in, however late, and nobody gains or loses.
#[test]
fn refund_after_the_deadline_without_cosignature() {
    for (usd, pays) in [(47_000, PAYS_OVER), (42_000, PAYS_UNDER)] {
        for tip in [DEADLINE, DEADLINE + 1, TEST_TIMELOCK + 1_000] {
            let row = format!("{usd} at {tip}");
            let s = setup();
            let outpoint = loan_at_price(&s, usd);
            fund_reserve(&s, 50_000_000);
            spv_mock(&s).set_tip(&TEST_MATURITY);
            let before = s.client.get_pool_totals();
            let balances = || [&s.keeper, &s.depositor, &s.client.address].map(|who| usdc_balance(&s, who));
            let held = balances();
            assert_eq!(try_liquidate(&s, &outpoint), Ok(()));
            let open = escrow(&s, &outpoint);
            assert_eq!(open.keeper_pays, pays, "{row}");

            advance(&s, 17_280);
            spv_mock(&s).set_tip(&tip);
            assert_eq!(try_refund(&s, &outpoint), Ok(()), "{row}");
            assert_eq!(last_pool_event(&s), LiquidationRefundedEvent {
                txid: outpoint.txid.clone(),
                keeper: s.keeper.clone(),
                vout: outpoint.vout,
                amount: pays,
                tip_height: tip,
                refund_paid: true,
            }
            .to_xdr(&s.env, &s.client.address));
            assert_eq!(balances(), held, "{row}");
            assert_eq!(s.client.get_pool_totals(), before, "{row}");
            assert_eq!(s.client.get_protocol_state().unabsorbed_loss, 0);
            assert_eq!(s.client.get_keeper_refund_due(&s.keeper), 0);
            assert_eq!(escrow(&s, &outpoint), Escrow { status: EscrowStatus::Refunded, ..open });
            let pos = stored_position(&s, &outpoint);
            assert_eq!((pos.status, pos.usdc_debt), (PositionStatus::Active, DEBT), "{row}");
            assert_eq!(pos.last_update_ledger, s.env.ledger().sequence());
            assert_solvent(&s);
        }
    }
}

#[test]
fn refund_is_refused_once_the_rung_is_cosigned() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    cosign_selected_rung(&s, &outpoint);
    // The deadline is checked first.
    assert_refund_refused(&s, &outpoint, WritzLendError::SettlementDeadlineNotReached);
    for tip in [DEADLINE, TEST_TIMELOCK - 288, TEST_TIMELOCK + 1_000] {
        spv_mock(&s).set_tip(&tip);
        assert_refund_refused(&s, &outpoint, WritzLendError::RungCosigned);
        assert_eq!(escrow(&s, &outpoint).status, EscrowStatus::Open);
    }
    assert_eq!(try_settle(&s, &outpoint), Ok(()));
}

/// It needs no signature and works while the pool is paused.
#[test]
fn anyone_can_refund() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    s.client.set_paused(&s.admin, &true);
    spv_mock(&s).set_tip(&DEADLINE);
    s.env.set_auths(&[]);
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
    assert!(s.env.auths().is_empty());
    assert_eq!(stored_position(&s, &outpoint).status, PositionStatus::Active);
}

#[test]
fn refund_fails_closed_on_a_stale_tip() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    s.env.ledger().set_timestamp(1_800_000_000);
    spv_mock(&s).set_tip(&DEADLINE);
    spv_mock(&s).set_hdr_age(&(6 * 60 * 60 + 1));
    assert_refund_refused(&s, &outpoint, WritzLendError::StaleBitcoinTip);
    // It is read before the co-signature, and its limit is `max_tip_age_secs`.
    cosign_selected_rung(&s, &outpoint);
    assert_refund_refused(&s, &outpoint, WritzLendError::StaleBitcoinTip);
    s.client.set_max_tip_age(&s.admin, &(7 * 60 * 60));
    assert_refund_refused(&s, &outpoint, WritzLendError::RungCosigned);

    let s = setup();
    let outpoint = open_at(&s, 47_000);
    s.env.ledger().set_timestamp(1_800_000_000);
    spv_mock(&s).set_tip(&DEADLINE);
    spv_mock(&s).set_hdr_age(&(6 * 60 * 60));
    // Only the header time counts, as for `liquidate`.
    spv_mock(&s).set_upd_age(&(30 * 24 * 60 * 60));
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
}

#[test]
fn refund_fails_closed_without_a_tip() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    spv_mock(&s).set_tip(&DEADLINE);
    spv_mock(&s).clear_tip();
    assert_refund_refused(&s, &outpoint, WritzLendError::StaleBitcoinTip);
}

// ── One way out of an escrow ─────────────────────────────────────────────────

/// The deadline alone does not bar a co-signature, only the refund does.
#[test]
fn a_cosignature_after_the_deadline_bars_the_refund() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_cosign_selected_rung(&s, &outpoint), Ok(()));
    let tx = s.client.get_liquidation_tx(&outpoint);
    assert!(tx.is_some());
    assert_refund_refused(&s, &outpoint, WritzLendError::RungCosigned);
    assert_eq!(s.client.get_liquidation_tx(&outpoint), tx);
}

#[test]
fn cosignature_is_refused_after_a_refund() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
    let before = snapshot(&s, &outpoint);
    assert_eq!(try_cosign_selected_rung(&s, &outpoint), Err(WritzLendError::CosignTargetNotOpen));
    assert_eq!(snapshot(&s, &outpoint), before);
    assert!(!s.client.is_rung_cosigned(&outpoint));
    assert_eq!(s.client.get_liquidation_tx(&outpoint), None);
}

#[test]
fn refund_needs_an_escrow() {
    let s = setup();
    let outpoint = loan_at_price(&s, 47_000);
    spv_mock(&s).set_tip(&DEADLINE);
    assert_refund_refused(&s, &outpoint, WritzLendError::EscrowNotFound);
    let unknown = Outpoint { vout: outpoint.vout + 1, ..outpoint };
    assert_eq!(try_refund(&s, &unknown), Err(WritzLendError::EscrowNotFound));
}

#[test]
fn settle_after_refund_is_refused() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
    let refunded = snapshot(&s, &outpoint);
    assert_eq!(try_settle(&s, &outpoint), Err(WritzLendError::EscrowNotOpen));
    assert_eq!(s.client.try_claim_overshoot(&outpoint).unwrap_err(), Ok(WritzLendError::NothingToClaim));
    assert_eq!(snapshot(&s, &outpoint), refunded);
}

#[test]
fn refund_twice_is_refused() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    // Another open escrow, whose USDC a second refund could reach.
    let other = second_loan(&s, 0x61);
    assert_eq!(try_liquidate(&s, &other), Ok(()));
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
    assert_refund_refused(&s, &outpoint, WritzLendError::EscrowNotOpen);
}

/// The escrow is checked first, whatever the tip.
#[test]
fn refund_after_settle_is_refused() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_settle(&s, &outpoint), Ok(()));
    assert_refund_refused(&s, &outpoint, WritzLendError::EscrowNotOpen);
    spv_mock(&s).clear_tip();
    assert_refund_refused(&s, &outpoint, WritzLendError::EscrowNotOpen);
}

/// The deadline opens the refund and closes nothing: until someone calls it,
/// a proof of the rung still settles.
#[test]
fn an_escrow_past_its_deadline_still_settles() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    spv_mock(&s).set_tip(&(DEADLINE + 10));
    assert_eq!(try_settle(&s, &outpoint), Ok(()));
    assert_eq!(escrow(&s, &outpoint).status, EscrowStatus::Settled);
}

#[test]
fn a_refund_leaves_other_escrows_open() {
    let s = setup();
    let first = open_at(&s, 47_000);
    let second = second_loan(&s, 0x62);
    spv_mock(&s).set_tip(&(TEST_MATURITY + 100));
    assert_eq!(try_liquidate(&s, &second), Ok(()));
    let open = escrow(&s, &second);
    let keeper = usdc_balance(&s, &s.keeper);

    spv_mock(&s).set_tip(&DEADLINE);
    assert_refund_refused(&s, &second, WritzLendError::SettlementDeadlineNotReached);
    assert_eq!(try_refund(&s, &first), Ok(()));
    assert_eq!(usdc_balance(&s, &s.keeper) - keeper, PAYS_OVER);
    assert_eq!(escrow(&s, &second), open);
    assert_eq!(stored_position(&s, &second).status, PositionStatus::Liquidating);
    let p = s.client.get_protocol_state();
    assert_eq!((p.total_borrowed, p.total_pending_liquidation), (DEBT, open.debt));
    assert_eq!(pool_cash(&s), SUPPLY - DEBT - 1_000_000_000 + open.keeper_pays);
    assert_eq!(try_settle(&s, &second), Ok(()));
    assert_eq!(s.client.get_protocol_state().total_pending_liquidation, 0);
}

// ── The debt that comes back ─────────────────────────────────────────────────

#[test]
fn refunded_position_accrues_interest_from_the_refund() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    second_loan(&s, 0x63);
    let opened_index = s.client.get_borrow_index();
    advance(&s, 6_311_520);
    // The year in escrow is priced on the other loan alone, as every view
    // already shows, and the frozen debt pays none of it.
    let before = s.client.get_pool_totals();
    let indexes = (s.client.get_borrow_index(), s.client.get_supply_index());
    assert!(indexes.0 > opened_index);
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
    let p = s.client.get_protocol_state();
    assert_eq!((p.borrow_index, p.supply_index, p.index_ledger), (indexes.0, indexes.1, s.env.ledger().sequence()));
    assert_eq!((p.total_borrowed, p.reserve_usdc), (before.total_borrowed + DEBT, before.reserve_usdc));
    let pos = stored_position(&s, &outpoint);
    assert_eq!((pos.usdc_debt, pos.debt_index), (DEBT, indexes.0));
    assert_eq!(s.client.get_position(&outpoint).unwrap().usdc_debt, DEBT);

    advance(&s, 6_311_520);
    let index = s.client.get_borrow_index();
    let debt = s.client.get_position(&outpoint).unwrap().usdc_debt;
    assert!(debt > DEBT);
    assert_eq!(debt, DEBT * index / indexes.0);
}

/// Rounding can leave `total_borrowed` below the debt that left it.
#[test]
fn refund_puts_back_exactly_what_liquidate_moved() {
    let s = setup();
    let outpoint = loan_at_price(&s, 47_000);
    spv_mock(&s).set_tip(&TEST_MATURITY);
    edit_protocol(&s, |p| p.total_borrowed -= 3);
    assert_eq!(try_liquidate(&s, &outpoint), Ok(()));
    assert_eq!(s.client.get_protocol_state().total_borrowed, -3);
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
    let p = s.client.get_protocol_state();
    assert_eq!((p.total_borrowed, p.total_pending_liquidation), (DEBT - 3, 0));
}

/// The debt counts under the borrow cap the whole time, so a refund never
/// adds exposure, nor needs room under the cap.
#[test]
fn a_refund_keeps_the_exposure_under_the_borrow_cap() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    let other = second_loan(&s, 0x64);
    let borrow_one = || {
        spv_mock(&s).set_tip(&MOCK_TIP_HEIGHT);
        try_borrow(&s, &other, 1)
    };
    s.client.set_max_total_borrowed(&s.admin, &(DEBT + 1_000_000_000));
    assert_eq!(borrow_one(), Err(WritzLendError::ExposureCapExceeded));
    s.client.set_max_total_borrowed(&s.admin, &0);
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
    s.client.set_max_total_borrowed(&s.admin, &(DEBT + 1_000_000_000));
    assert_eq!(borrow_one(), Err(WritzLendError::ExposureCapExceeded));
    s.client.set_max_total_borrowed(&s.admin, &(DEBT + 1_000_000_001));
    assert_eq!(borrow_one(), Ok(()));
}

// ── The position afterwards ──────────────────────────────────────────────────

#[test]
fn refunded_position_can_be_liquidated_again() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    let first = escrow(&s, &outpoint);
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_refund(&s, &outpoint), Ok(()));

    advance(&s, 1_000_000);
    set_usd(&s, 60_000);
    let keeper = usdc_balance(&s, &s.keeper);
    let receipt = s.client.liquidate(&s.keeper, &outpoint, &MAX_USDC_IN);
    let second = escrow(&s, &outpoint);
    assert!(receipt.debt > DEBT && receipt.rung < first.rung);
    assert_eq!((second.status.clone(), second.debt, second.rung), (EscrowStatus::Open, receipt.debt, receipt.rung));
    assert_eq!((second.opened_tip, second.deadline_height), (DEADLINE, DEADLINE + 144));

    // Its own deadline and its own rung.
    assert_refund_refused(&s, &outpoint, WritzLendError::SettlementDeadlineNotReached);
    assert_eq!(try_settle_with(&s, &outpoint, &first.rung_txid), Err(WritzLendError::SettlementTxMismatch));
    spv_mock(&s).set_tip(&(DEADLINE + 144));
    cosign_selected_rung(&s, &outpoint);
    assert_refund_refused(&s, &outpoint, WritzLendError::RungCosigned);
    assert_eq!(try_settle(&s, &outpoint), Ok(()));
    assert_eq!(keeper - usdc_balance(&s, &s.keeper), receipt.keeper_pays);
    let p = s.client.get_protocol_state();
    assert!((0..=1).contains(&p.total_borrowed), "left borrowed: {}", p.total_borrowed);
    assert_eq!(p.total_pending_liquidation, 0);
    assert_solvent(&s);
}

#[test]
fn refunded_position_can_be_repaid_and_released() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
    let publish = || s.client.try_publish_release_psbt(&s.relayer, &outpoint, &Bytes::from_slice(&s.env, &[1]));
    assert_eq!(publish(), Err(Ok(WritzLendError::PositionNotClosed)));

    advance(&s, 1_000_000);
    let debt = s.client.get_position(&outpoint).unwrap().usdc_debt;
    assert!(debt > DEBT);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &debt);
    s.client.repay(&s.depositor, &outpoint, &1);
    s.client.repay(&s.depositor, &outpoint, &(debt - 1));
    assert_eq!(stored_position(&s, &outpoint).status, PositionStatus::Closed);
    assert_eq!(publish(), Ok(Ok(())));
    assert_refund_refused(&s, &outpoint, WritzLendError::EscrowNotOpen);
    s.client.withdraw_supply(&s.supplier, &s.client.get_supply_balance(&s.supplier));
    assert!(pool_cash(&s) >= s.client.get_pool_totals().reserve_usdc);
}

/// A loan refunded before its maturity borrows again under the usual rules.
#[test]
fn refunded_position_borrows_under_the_usual_rules() {
    let s = setup();
    let outpoint = loan_at_price(&s, 42_000);
    assert_eq!(try_liquidate(&s, &outpoint), Ok(()));
    spv_mock(&s).set_tip(&(MOCK_TIP_HEIGHT + 144));
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
    assert_eq!(try_borrow(&s, &outpoint, 1), Err(WritzLendError::ExceedsCollateralRatio));
    set_usd(&s, 60_000);
    assert_eq!(try_borrow(&s, &outpoint, 1), Err(WritzLendError::ExceedsCollateralRatio));
    assert_eq!(try_liquidate(&s, &outpoint), Err(WritzLendError::PositionHealthy));
    set_usd(&s, 90_000);
    assert_eq!(try_borrow(&s, &outpoint, 1_000_000_000), Ok(()));
    assert_eq!(stored_position(&s, &outpoint).usdc_debt, DEBT + 1_000_000_000);
    spv_mock(&s).set_tip(&TEST_MATURITY);
    assert_eq!(try_borrow(&s, &outpoint, 1), Err(WritzLendError::TimelockTooSoon));
}

/// Refunded once liquidation is closed: the debt is written off at once, and
/// the lenders take the loss they would have taken without the liquidation.
#[test]
fn refunded_position_past_the_cutoff_is_written_off() {
    let s = setup();
    let outpoint = loan_at_price(&s, 47_000);
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 288));
    assert_eq!(try_liquidate(&s, &outpoint), Ok(()));
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 144));
    assert_eq!(try_write_off(&s, &outpoint), Err(WritzLendError::PositionNotActive));
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
    assert_eq!(try_liquidate(&s, &outpoint), Err(WritzLendError::LiquidationWindowClosed));
    assert_eq!(try_write_off(&s, &outpoint), Ok(()));
    assert_eq!(event_i128(&last_pool_event(&s), "debt"), DEBT);
    assert_eq!(stored_position(&s, &outpoint).status, PositionStatus::Defaulted);
    let totals = s.client.get_pool_totals();
    assert_eq!((totals.total_borrowed, totals.pending_liquidation), (0, 0));
    assert!((0..=1).contains(&(SUPPLY - DEBT - totals.total_supply_assets)));
    assert_refund_refused(&s, &outpoint, WritzLendError::EscrowNotOpen);
}

// ── A keeper that cannot be paid ─────────────────────────────────────────────

/// Each state of the keeper's account that refuses USDC, on the real Stellar
/// asset contract. The loan reopens in all of them, and the keeper collects
/// two refunds at once when the account can receive again.
#[test]
fn a_keeper_that_cannot_receive_never_blocks_the_refund() {
    let max = i64::MAX;
    let cases = [
        ("missing", None),
        ("at its limit", Some((0, 1_000_000_000, 1))),
        ("deauthorized", Some((0, max, 0))),
        ("maintain liabilities only", Some((0, max, 2))),
    ];
    for (name, line) in cases {
        let s = setup();
        let first = open_at(&s, 47_000);
        let second = second_loan(&s, 0x65);
        assert_eq!(try_liquidate(&s, &second), Ok(()));
        let account = stellar_account(&s);
        let mut total = 0;
        if let Some((balance, limit, flags)) = line {
            set_trustline(&s, &account, balance, limit, flags);
        }
        let others = (usdc_balance(&s, &s.keeper), usdc_balance(&s, &s.depositor));
        spv_mock(&s).set_tip(&DEADLINE);
        for outpoint in [&first, &second] {
            set_escrow_keeper(&s, outpoint, &account);
            let cash = pool_cash(&s);
            assert_eq!(try_refund(&s, outpoint), Ok(()), "{name}");
            let event = last_pool_event(&s);
            let amount = escrow(&s, outpoint).keeper_pays;
            total += amount;
            assert_eq!(event, LiquidationRefundedEvent {
                txid: outpoint.txid.clone(),
                keeper: account.clone(),
                vout: outpoint.vout,
                amount,
                tip_height: DEADLINE,
                refund_paid: false,
            }
            .to_xdr(&s.env, &s.client.address), "{name}");
            assert_eq!(s.client.get_keeper_refund_due(&account), total, "{name}");
            assert_eq!(pool_cash(&s), cash, "{name}");
            assert_eq!(stored_position(&s, outpoint).status, PositionStatus::Active, "{name}");
            assert_eq!(try_refund(&s, outpoint), Err(WritzLendError::EscrowNotOpen), "{name}");
        }

        // Still blocked: the claim fails and the amount stays owed.
        assert!(s.client.try_claim_keeper_refund(&account).is_err(), "{name}");
        assert_eq!(s.client.get_keeper_refund_due(&account), total, "{name}");
        assert_eq!(try_claim_refund(&s, &s.keeper), Err(WritzLendError::NothingToClaim), "{name}");

        // Another liquidation replaces the escrow, not what is owed.
        assert_eq!(try_liquidate(&s, &first), Ok(()));
        assert_eq!(s.client.get_keeper_refund_due(&account), total, "{name}");
        assert_eq!(try_settle(&s, &first), Ok(()));

        set_trustline(&s, &account, 0, max, 1);
        s.client.set_paused(&s.admin, &true);
        s.env.set_auths(&[]);
        let cash = pool_cash(&s);
        assert_eq!(try_claim_refund(&s, &account), Ok(total), "{name}");
        assert_eq!(
            last_pool_event(&s),
            KeeperRefundClaimedEvent { keeper: account.clone(), amount: total }.to_xdr(&s.env, &s.client.address),
        );
        assert_eq!((usdc_balance(&s, &account), cash - pool_cash(&s)), (total, total), "{name}");
        assert_eq!(s.client.get_keeper_refund_due(&account), 0, "{name}");
        assert_eq!(try_claim_refund(&s, &account), Err(WritzLendError::NothingToClaim), "{name}");
        // The second liquidation is the keeper's and the overshoot the
        // depositor's: neither took part in the claim.
        assert_eq!(usdc_balance(&s, &s.keeper), others.0 - PAYS_OVER, "{name}");
        assert_eq!(usdc_balance(&s, &s.depositor), others.1 + OVERSHOOT, "{name}");
    }
}

/// What a keeper is still owed is never lent to anyone.
#[test]
fn an_unpaid_refund_is_not_liquidity() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    block_keeper(&s, true);
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
    assert_eq!(s.client.get_pool_totals().available, SUPPLY - DEBT);
    assert_eq!(
        s.client.try_withdraw_supply(&s.supplier, &(SUPPLY - DEBT + 1)),
        Err(Ok(WritzLendError::InsufficientLiquidity))
    );
    s.client.withdraw_supply(&s.supplier, &(SUPPLY - DEBT));
    assert_eq!((pool_cash(&s), s.client.get_keeper_refund_due(&s.keeper)), (PAYS_OVER, PAYS_OVER));
    block_keeper(&s, false);
    assert_eq!(try_claim_refund(&s, &s.keeper), Ok(PAYS_OVER));
    assert_eq!(pool_cash(&s), 0);
}

#[test]
fn an_unpaid_refund_is_restored_never_read_as_absent() {
    let s = setup_testnet_ttl();
    // Below the window, so only the contract's own extension reaches it.
    s.env.ledger().with_mut(|li| li.min_persistent_entry_ttl = 1_000);
    let outpoint = open_at(&s, 47_000);
    block_keeper(&s, true);
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_refund(&s, &outpoint), Ok(()));
    let key = DataKey::KeeperRefundDue(s.keeper.clone());
    assert!(ttl_of(&s, &key) >= TESTNET_ENTRY_TTL - 1);
    // Reading it extends it.
    advance(&s, ttl_of(&s, &key) - 10);
    assert_eq!(s.client.get_keeper_refund_due(&s.keeper), PAYS_OVER);
    assert!(ttl_of(&s, &key) >= TESTNET_ENTRY_TTL - 1);

    archive(&s, &key);
    assert_eq!(s.client.get_keeper_refund_due(&s.keeper), PAYS_OVER);
    archive(&s, &key);
    block_keeper(&s, false);
    assert_eq!(try_claim_refund(&s, &s.keeper), Ok(PAYS_OVER));
    // Paid in full, the entry is gone.
    assert!(!s.env.as_contract(&s.client.address, || s.env.storage().persistent().has(&key)));
}

/// An archived co-signature still bars the refund.
#[test]
fn an_archived_cosignature_still_bars_the_refund() {
    let s = setup_testnet_ttl();
    let outpoint = open_at(&s, 47_000);
    cosign_selected_rung(&s, &outpoint);
    archive(&s, &DataKey::RungCosignature(outpoint.clone()));
    spv_mock(&s).set_tip(&DEADLINE);
    assert_eq!(try_refund(&s, &outpoint), Err(WritzLendError::RungCosigned));
}

// ── Resources ────────────────────────────────────────────────────────────────

/// Prints the figures with
/// `cargo test -p writz-lend refund_resources -- --nocapture`.
#[test]
fn refund_resources() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    block_keeper(&s, true);
    spv_mock(&s).set_tip(&DEADLINE);
    s.client.refund_liquidation(&outpoint);
    assert_call_resources(&s.env, "refund_liquidation, not paid");
    block_keeper(&s, false);
    s.client.claim_keeper_refund(&s.keeper);
    assert_call_resources(&s.env, "claim_keeper_refund");
}
