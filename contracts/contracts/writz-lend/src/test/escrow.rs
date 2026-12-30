//! The liquidation escrow: `liquidate` opens it, `settle_liquidation` releases
//! it to the lenders and `claim_overshoot` pays a depositor settlement could
//! not. The light client is a mock here: the refusals of a real one are in
//! `bitcoin-spv`'s tests.

use std::{format, rc::Rc, string::ToString};

use soroban_sdk::{
    testutils::{MockAuth, MockAuthInvoke},
    token::TokenClient,
    xdr, Event as _, IntoVal, String,
};

use super::{ladder::assert_call_resources, *};
use crate::{
    events::{LiquidationSettledEvent, OvershootClaimedEvent},
    storage::DataKey,
    types::{Escrow, EscrowStatus},
};

pub(super) const SUPPLY: i128 = 10_000_000_000;
pub(super) const DEBT: i128 = 2_000_000_000;
/// What the keeper pays for a debt of 200 USDC at 47,000 and at 42,000.
pub(super) const PAYS_OVER: i128 = 2_030_197_000;
pub(super) const OVERSHOOT: i128 = 30_197_000;
pub(super) const PAYS_UNDER: i128 = 1_907_220_000;
pub(super) const SHORTFALL: i128 = 92_780_000;

/// 200 USDC of debt liquidated at `usd` with nothing accrued, and still open.
pub(super) fn open_at(s: &Setup, usd: i128) -> Outpoint {
    let outpoint = loan_at_price(s, usd);
    spv_mock(s).set_tip(&TEST_MATURITY);
    assert_eq!(try_liquidate(s, &outpoint), Ok(()));
    outpoint
}

pub(super) fn escrow(s: &Setup, outpoint: &Outpoint) -> Escrow {
    s.client.get_escrow(outpoint).unwrap()
}

fn try_claim(s: &Setup, outpoint: &Outpoint) -> Result<i128, WritzLendError> {
    match s.client.try_claim_overshoot(outpoint) {
        Ok(Ok(amount)) => Ok(amount),
        Err(Ok(err)) => Err(err),
        other => panic!("unexpected claim_overshoot result: {other:?}"),
    }
}

/// Everything a call could change: the stored state and the balances.
pub(super) fn snapshot(s: &Setup, outpoint: &Outpoint) -> std::string::String {
    let stored = s.env.as_contract(&s.client.address, || {
        let ttl = crate::storage::entry_ttl(&s.env);
        format!(
            "{:?} {:?} {:?} {}",
            crate::storage::get_position(&s.env, outpoint, ttl),
            crate::storage::get_escrow(&s.env, outpoint, ttl),
            crate::storage::get_protocol(&s.env),
            crate::storage::get_keeper_refund_due(&s.env, &s.keeper, ttl),
        )
    });
    let balances = [&s.keeper, &s.depositor, &s.client.address].map(|who| usdc_balance(s, who));
    format!("{stored} {balances:?}")
}

pub(super) fn edit_protocol(s: &Setup, edit: impl Fn(&mut crate::types::ProtocolState)) {
    s.env.as_contract(&s.client.address, || {
        let mut p = crate::storage::get_protocol(&s.env);
        edit(&mut p);
        crate::storage::set_protocol(&s.env, &p);
    });
}

/// Gives the pool a reserve of `amount`, with the USDC behind it.
pub(super) fn fund_reserve(s: &Setup, amount: i128) {
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.client.address, &amount);
    edit_protocol(s, |p| p.reserve_usdc += amount);
}

// ── Opening ──────────────────────────────────────────────────────────────────

#[test]
fn liquidation_opens_an_escrow_and_moves_debt_to_pending() {
    for (usd, pays, overshoot, shortfall, rung, sats) in [
        (47_000, PAYS_OVER, OVERSHOOT, 0, 8, 474_510),
        (42_000, PAYS_UNDER, 0, SHORTFALL, 9, 499_510),
    ] {
        let s = setup();
        let outpoint = loan_at_price(&s, usd);
        spv_mock(&s).set_tip(&TEST_MATURITY);
        let (keeper, pool) = (usdc_balance(&s, &s.keeper), pool_cash(&s));
        let before = s.client.get_pool_totals();
        assert_eq!(s.client.get_escrow(&outpoint), None);

        let receipt = s.client.liquidate(&s.keeper, &outpoint, &(pays + 777));
        assert_eq!(keeper - usdc_balance(&s, &s.keeper), pays, "{usd}");
        assert_eq!(pool_cash(&s) - pool, pays, "{usd}");
        assert_eq!(escrow(&s, &outpoint), Escrow {
            keeper: s.keeper.clone(),
            trigger: LiquidationTrigger::Maturity,
            debt: DEBT,
            keeper_pays: pays,
            overshoot,
            shortfall,
            price: usd * 10_000_000,
            rung,
            keeper_sats: sats,
            rung_txid: receipt.rung_txid,
            opened_tip: TEST_MATURITY,
            overshoot_due: 0,
            deadline_height: TEST_MATURITY + 144,
            status: EscrowStatus::Open,
        });
        let pos = stored_position(&s, &outpoint);
        assert_eq!((pos.status, pos.usdc_debt), (PositionStatus::Liquidating, DEBT));

        let after = s.client.get_pool_totals();
        assert_eq!((before.total_borrowed, before.pending_liquidation), (DEBT, 0));
        assert_eq!((after.total_borrowed, after.pending_liquidation), (0, DEBT));
        assert_eq!(after.total_supply_assets, before.total_supply_assets);
        assert_eq!(after.reserve_usdc, before.reserve_usdc);
        assert_eq!(after.available, before.available);

        // The pending debt earns nothing, in the views or in state.
        advance(&s, 6_311_520);
        assert_eq!(s.client.get_pool_totals(), after);
        assert_eq!(s.client.get_position(&outpoint).unwrap().usdc_debt, DEBT);
        assert_eq!(s.client.get_borrow_rate_bp(), 0);
    }
}

/// The reserve could pay a bonus on every path here and never does: the
/// keeper's balance changes by `keeper_pays` and nothing else.
#[test]
fn no_usdc_bonus_on_any_liquidation_path() {
    for (tip, usd) in [
        (TEST_MATURITY, 120_000),
        (TEST_MATURITY, 60_000),
        (TEST_MATURITY, 47_000),
        (TEST_MATURITY, 42_000),
        (MOCK_TIP_HEIGHT, 47_000),
        (MOCK_TIP_HEIGHT, 42_000),
    ] {
        for paused in [false, true] {
            let row = format!("{usd} at {tip}, paused {paused}");
            let s = setup();
            let outpoint = loan_at_price(&s, usd);
            fund_reserve(&s, 1_000_000_000);
            advance(&s, 1_000_000);
            s.client.set_paused(&s.admin, &paused);
            spv_mock(&s).set_tip(&tip);
            let (keeper, reserve) = (usdc_balance(&s, &s.keeper), s.client.get_pool_totals().reserve_usdc);
            assert!(reserve > 1_000_000_000, "{row}");

            let receipt = s.client.liquidate(&s.keeper, &outpoint, &5_000_000_000);
            assert_eq!(keeper - usdc_balance(&s, &s.keeper), receipt.keeper_pays, "{row}");
            assert_eq!(s.client.get_pool_totals().reserve_usdc, reserve, "{row}");
            assert_eq!(try_settle(&s, &outpoint), Ok(()));
            assert_eq!(keeper - usdc_balance(&s, &s.keeper), receipt.keeper_pays, "{row}");
            assert_eq!(s.client.get_pool_totals().reserve_usdc, reserve - receipt.shortfall, "{row}");
        }
    }
}

/// The keeper signs once, for `max_usdc_in`. The debt grows until the call
/// lands, which changes `keeper_pays`, and the signature still matches the
/// transfer the contract asks for.
#[test]
fn a_signature_for_max_usdc_in_holds_while_the_debt_grows() {
    let s = setup();
    let outpoint = loan_at_price(&s, 47_000);
    spv_mock(&s).set_tip(&TEST_MATURITY);
    let quoted = s.client.quote_liquidation(&outpoint).keeper_pays;
    let max = quoted + 5_000_000;
    advance(&s, 100_000);
    let now = s.client.quote_liquidation(&outpoint).keeper_pays;
    assert!(quoted != now && now < max);
    let before = usdc_balance(&s, &s.keeper);

    let sign = |pull: i128| {
        s.env.mock_auths(&[MockAuth {
            address: &s.keeper,
            invoke: &MockAuthInvoke {
                contract: &s.client.address,
                fn_name: "liquidate",
                args: (&s.keeper, &outpoint, max).into_val(&s.env),
                sub_invokes: &[MockAuthInvoke {
                    contract: &s.usdc,
                    fn_name: "transfer",
                    args: (&s.keeper, &s.client.address, pull).into_val(&s.env),
                    sub_invokes: &[],
                }],
            },
        }]);
    };
    // Signed for the amount of the simulation, or for what it costs now.
    for pull in [quoted, now] {
        sign(pull);
        assert!(s.client.try_liquidate(&s.keeper, &outpoint, &max).is_err(), "{pull}");
        assert_eq!(usdc_balance(&s, &s.keeper), before);
    }
    sign(max);
    assert_eq!(s.client.liquidate(&s.keeper, &outpoint, &max).keeper_pays, now);
    assert_eq!(before - usdc_balance(&s, &s.keeper), now);
}

#[test]
fn escrowed_usdc_cannot_be_withdrawn_or_borrowed() {
    for usd in [47_000, 42_000] {
        let s = setup();
        let outpoint = open_at(&s, usd);
        let other = deposit_as(&s, &BytesN::from_array(&s.env, &[0x51; 32]));
        let free = SUPPLY - DEBT;
        assert_eq!(s.client.get_pool_totals().available, free);
        assert_eq!(pool_cash(&s), free + escrow(&s, &outpoint).keeper_pays);

        assert_eq!(
            s.client.try_withdraw_supply(&s.supplier, &(free + 1)),
            Err(Ok(WritzLendError::InsufficientLiquidity))
        );
        s.client.withdraw_supply(&s.supplier, &(free - 10));
        spv_mock(&s).set_tip(&MOCK_TIP_HEIGHT);
        assert_eq!(try_borrow(&s, &other, 11), Err(WritzLendError::InsufficientLiquidity));
        assert_eq!(try_borrow(&s, &other, 10), Ok(()));
        assert_eq!(s.client.get_pool_totals().available, 0);
        assert_eq!(pool_cash(&s), escrow(&s, &outpoint).keeper_pays);

        // Settled, the lenders can take what the keeper paid for the debt.
        assert_eq!(try_settle(&s, &outpoint), Ok(()));
        let released = escrow(&s, &outpoint).keeper_pays.min(DEBT);
        let available = s.client.get_pool_totals().available;
        assert!((released - 1..=released).contains(&available), "{available}");
        s.client.withdraw_supply(&s.supplier, &available);
        assert_eq!(pool_cash(&s), released - available);
    }
}

#[test]
fn borrow_cap_counts_the_debt_being_liquidated() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    let other = deposit_as(&s, &BytesN::from_array(&s.env, &[0x52; 32]));
    spv_mock(&s).set_tip(&MOCK_TIP_HEIGHT);
    s.client.set_max_total_borrowed(&s.admin, &(DEBT + 100));
    assert_eq!(try_borrow(&s, &other, 101), Err(WritzLendError::ExposureCapExceeded));
    assert_eq!(try_borrow(&s, &other, 100), Ok(()));
    assert_eq!(try_borrow(&s, &other, 1), Err(WritzLendError::ExposureCapExceeded));
    assert_eq!(try_settle(&s, &outpoint), Ok(()));
    assert_eq!(try_borrow(&s, &other, 1), Ok(()));
}

/// Rounding can leave `total_borrowed` a few stroops below the debt of the
/// last loan. What leaves it is still what enters the pending total.
#[test]
fn a_debt_above_total_borrowed_moves_whole() {
    let s = setup();
    let outpoint = loan_at_price(&s, 47_000);
    spv_mock(&s).set_tip(&TEST_MATURITY);
    edit_protocol(&s, |p| p.total_borrowed -= 3);
    assert_eq!(try_liquidate(&s, &outpoint), Ok(()));
    let p = s.client.get_protocol_state();
    assert_eq!((p.total_borrowed, p.total_pending_liquidation), (-3, DEBT));
    assert_eq!(s.client.get_pool_totals().available, SUPPLY - DEBT + 3);
    assert_eq!(try_settle(&s, &outpoint), Ok(()));
    let p = s.client.get_protocol_state();
    assert_eq!((p.total_borrowed, p.total_pending_liquidation), (-3, 0));
}

#[test]
fn borrow_and_repay_refused_while_liquidating() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    spv_mock(&s).set_tip(&MOCK_TIP_HEIGHT);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.depositor, &DEBT);
    let before = snapshot(&s, &outpoint);
    let not_active = Err(Ok(WritzLendError::PositionNotActive));
    assert_eq!(s.client.try_borrow(&s.depositor, &outpoint, &1), not_active);
    for amount in [0, 1, DEBT] {
        assert_eq!(s.client.try_repay(&s.depositor, &outpoint, &amount), not_active);
    }
    assert_eq!(try_liquidate(&s, &outpoint), Err(WritzLendError::PositionNotActive));
    assert_eq!(s.client.try_quote_liquidation(&outpoint).unwrap_err(), Ok(WritzLendError::PositionNotActive));
    spv_mock(&s).set_tip(&(TEST_TIMELOCK - 287));
    assert_eq!(try_write_off(&s, &outpoint), Err(WritzLendError::PositionNotActive));
    assert_eq!(snapshot(&s, &outpoint), before);
}

#[test]
fn release_psbt_refused_once_a_liquidation_is_open() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    let publish = || s.client.try_publish_release_psbt(&s.relayer, &outpoint, &Bytes::from_slice(&s.env, &[1]));
    assert_eq!(publish(), Err(Ok(WritzLendError::PositionNotClosed)));
    assert_eq!(try_settle(&s, &outpoint), Ok(()));
    assert_eq!(publish(), Err(Ok(WritzLendError::PositionNotClosed)));
    assert_eq!(s.client.get_release_psbt(&outpoint), None);
}

// ── Settling ─────────────────────────────────────────────────────────────────

#[test]
fn settlement_checks_the_escrow_and_the_proven_transaction() {
    let s = setup();
    let outpoint = loan_at_price(&s, 47_000);
    assert_eq!(try_settle(&s, &outpoint), Err(WritzLendError::EscrowNotFound));
    assert_eq!(try_claim(&s, &outpoint), Err(WritzLendError::EscrowNotFound));
    let unknown = Outpoint { vout: outpoint.vout + 1, ..outpoint.clone() };
    assert_eq!(try_settle(&s, &unknown), Err(WritzLendError::EscrowNotFound));

    spv_mock(&s).set_tip(&TEST_MATURITY);
    assert_eq!(try_liquidate(&s, &outpoint), Ok(()));
    let before = snapshot(&s, &outpoint);
    let rung_txid = escrow(&s, &outpoint).rung_txid;
    let mut reversed = rung_txid.to_array();
    reversed.reverse();
    for txid in [outpoint.txid.clone(), BytesN::from_array(&s.env, &reversed)] {
        assert_eq!(try_settle_with(&s, &outpoint, &txid), Err(WritzLendError::SettlementTxMismatch));
    }
    assert_eq!(try_claim(&s, &outpoint), Err(WritzLendError::NothingToClaim));
    assert_eq!(snapshot(&s, &outpoint), before);

    assert_eq!(try_settle_with(&s, &outpoint, &rung_txid), Ok(()));
    // The depth asked of the light client is the one a deposit needs.
    assert_eq!(spv_mock(&s).last_min_confirmations(), MAINNET_MIN_CONFIRMATIONS);
    let settled = snapshot(&s, &outpoint);
    assert_eq!(try_settle_with(&s, &outpoint, &rung_txid), Err(WritzLendError::EscrowNotOpen));
    assert_eq!(try_claim(&s, &outpoint), Err(WritzLendError::NothingToClaim));
    assert_eq!(snapshot(&s, &outpoint), settled);
}

/// The proof of one position's rung does not settle another's liquidation.
#[test]
fn a_rung_settles_only_its_own_position() {
    let s = setup();
    let first = loan_at_price(&s, 60_000);
    let second = deposit_as(&s, &BytesN::from_array(&s.env, &[0x53; 32]));
    s.client.borrow(&s.depositor, &second, &DEBT);
    StellarAssetClient::new(&s.env, &s.usdc).mint(&s.keeper, &MAX_USDC_IN);
    spv_mock(&s).set_tip(&TEST_MATURITY);
    assert_eq!((try_liquidate(&s, &first), try_liquidate(&s, &second)), (Ok(()), Ok(())));
    let (a, b) = (escrow(&s, &first).rung_txid, escrow(&s, &second).rung_txid);
    assert_eq!(try_settle_with(&s, &first, &b), Err(WritzLendError::SettlementTxMismatch));
    assert_eq!(try_settle_with(&s, &first, &a), Ok(()));
    assert_eq!(s.client.get_protocol_state().total_pending_liquidation, DEBT);
    assert_eq!(stored_position(&s, &second).status, PositionStatus::Liquidating);
    assert_eq!(try_settle_with(&s, &second, &b), Ok(()));
    assert_eq!(s.client.get_protocol_state().total_pending_liquidation, 0);
}

#[test]
fn overshoot_goes_to_the_borrower() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    let (depositor, pool, totals) = (usdc_balance(&s, &s.depositor), pool_cash(&s), s.client.get_pool_totals());
    assert_eq!(try_settle(&s, &outpoint), Ok(()));

    let event = last_pool_event(&s);
    assert_eq!(event, LiquidationSettledEvent {
        txid: outpoint.txid.clone(),
        vout: outpoint.vout,
        rung_txid: escrow(&s, &outpoint).rung_txid,
        block_hash: BytesN::from_array(&s.env, &[0xad; 32]),
        block_height: MOCK_BLOCK_HEIGHT,
        confirmations: 6,
        to_lenders: DEBT,
        overshoot: OVERSHOOT,
        shortfall: 0,
        overshoot_paid: true,
    }
    .to_xdr(&s.env, &s.client.address));
    assert_eq!(usdc_balance(&s, &s.depositor) - depositor, OVERSHOOT);
    assert_eq!(pool - pool_cash(&s), OVERSHOOT);
    let after = s.client.get_pool_totals();
    assert_eq!((after.total_supply_assets, after.reserve_usdc), (totals.total_supply_assets, totals.reserve_usdc));
    assert_eq!((after.pending_liquidation, after.available), (0, SUPPLY));
    let settled = escrow(&s, &outpoint);
    assert_eq!((settled.status, settled.overshoot, settled.overshoot_due), (EscrowStatus::Settled, OVERSHOOT, 0));
    let pos = stored_position(&s, &outpoint);
    assert_eq!((pos.status, pos.usdc_debt), (PositionStatus::Liquidated, 0));
}

#[test]
fn shortfall_is_absorbed_by_the_reserve_then_the_lenders() {
    for reserve in [0, 50_000_000, SHORTFALL, 200_000_000] {
        let s = setup();
        let outpoint = open_at(&s, 42_000);
        fund_reserve(&s, reserve);
        let depositor = usdc_balance(&s, &s.depositor);
        assert_eq!(try_settle(&s, &outpoint), Ok(()));

        let event = last_pool_event(&s);
        assert_eq!(event_i128(&event, "to_lenders"), PAYS_UNDER);
        assert_eq!((event_i128(&event, "overshoot"), event_i128(&event, "shortfall")), (0, SHORTFALL));
        let from_lenders = SHORTFALL - reserve.min(SHORTFALL);
        let totals = s.client.get_pool_totals();
        assert_eq!(totals.reserve_usdc, reserve - reserve.min(SHORTFALL), "{reserve}");
        let lost = SUPPLY - totals.total_supply_assets;
        assert!((from_lenders..=from_lenders + 1).contains(&lost), "{reserve}: {lost}");
        assert_eq!(s.client.get_protocol_state().unabsorbed_loss, 0);
        assert_eq!(usdc_balance(&s, &s.depositor), depositor);
        assert_solvent(&s);
        s.client.withdraw_supply(&s.supplier, &s.client.get_supply_balance(&s.supplier));
        assert!(pool_cash(&s) >= totals.reserve_usdc);
    }
}

/// Interest of the other loans is credited before the loss is taken.
#[test]
fn settlement_accrues_the_pool_first() {
    let s = setup();
    let outpoint = open_at(&s, 42_000);
    let other = deposit_as(&s, &BytesN::from_array(&s.env, &[0x54; 32]));
    s.client.set_oracle(&s.admin, &s.oracle);
    spv_mock(&s).set_tip(&MOCK_TIP_HEIGHT);
    s.client.borrow(&s.depositor, &other, &DEBT);
    advance(&s, 6_311_520);
    let before = s.client.get_pool_totals();
    assert!(before.reserve_usdc > 0 && before.reserve_usdc < SHORTFALL);
    assert_eq!(try_settle(&s, &outpoint), Ok(()));
    let p = s.client.get_protocol_state();
    assert_eq!((p.index_ledger, p.reserve_usdc), (s.env.ledger().sequence(), 0));
    assert_eq!(p.total_borrowed, before.total_borrowed);
    let lost = before.total_supply_assets - s.client.get_pool_totals().total_supply_assets;
    assert!((0..=2).contains(&(lost - (SHORTFALL - before.reserve_usdc))), "{lost}");
}

#[test]
fn settlement_works_while_paused_on_an_old_tip_and_past_the_timelock() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    s.client.set_paused(&s.admin, &true);
    s.env.ledger().set_timestamp(1_800_000_000);
    spv_mock(&s).set_hdr_age(&(30 * 24 * 60 * 60));
    spv_mock(&s).set_upd_age(&(30 * 24 * 60 * 60));
    spv_mock(&s).set_tip(&(TEST_TIMELOCK + 1_000));
    spv_mock(&s).set_block(&(TEST_TIMELOCK + 990));
    assert_eq!(try_settle(&s, &outpoint), Ok(()));
    assert_eq!(stored_position(&s, &outpoint).status, PositionStatus::Liquidated);
}

// ── A depositor that cannot be paid ──────────────────────────────────────────

/// The entry behind a Stellar account's USDC. `limit` in stroops; flags are 1
/// authorized, 2 authorized to maintain liabilities, 0 neither.
pub(super) fn set_trustline(s: &Setup, who: &Address, balance: i64, limit: i64, flags: u32) {
    let xdr::ScAddress::Account(account_id) = xdr::ScAddress::from(who) else { panic!("not an account") };
    let name = TokenClient::new(&s.env, &s.usdc).name().to_string();
    let issuer = Address::from_str(&s.env, name.split(':').nth(1).unwrap());
    let xdr::ScAddress::Account(issuer) = xdr::ScAddress::from(&issuer) else { panic!("not an account") };
    let mut code = [0u8; 4];
    code[..3].copy_from_slice(&name.as_bytes()[..3]);
    let asset = xdr::TrustLineAsset::CreditAlphanum4(xdr::AlphaNum4 { asset_code: xdr::AssetCode4(code), issuer });
    let key = xdr::LedgerKey::Trustline(xdr::LedgerKeyTrustLine { account_id: account_id.clone(), asset: asset.clone() });
    let entry = xdr::LedgerEntry {
        last_modified_ledger_seq: 0,
        data: xdr::LedgerEntryData::Trustline(xdr::TrustLineEntry {
            account_id, asset, balance, limit, flags, ext: xdr::TrustLineEntryExt::V0,
        }),
        ext: xdr::LedgerEntryExt::V0,
    };
    s.env.host().add_ledger_entry(&Rc::new(key), &Rc::new(entry), None).unwrap();
}

pub(super) fn stellar_account(s: &Setup) -> Address {
    Address::from_string(&String::from_str(&s.env, "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ"))
}

/// Each state of the depositor's account that refuses USDC, on the real
/// Stellar asset contract. The lenders are paid in all of them, and the
/// depositor once the account can receive again.
#[test]
fn a_depositor_that_cannot_receive_never_blocks_the_lenders() {
    let max = i64::MAX;
    // Balance, limit and flags of the trustline, or none at all.
    let cases = [
        ("missing", None),
        ("at its limit", Some((0, OVERSHOOT as i64 - 1, 1))),
        ("deauthorized", Some((0, max, 0))),
        ("maintain liabilities only", Some((0, max, 2))),
    ];
    for (name, line) in cases {
        let s = setup();
        let outpoint = open_at(&s, 47_000);
        let account = stellar_account(&s);
        s.env.as_contract(&s.client.address, || {
            let ttl = crate::storage::entry_ttl(&s.env);
            let pos = crate::storage::get_position(&s.env, &outpoint, ttl).unwrap();
            crate::storage::set_position(&s.env, &outpoint, &Position { depositor: account.clone(), ..pos }, ttl);
        });
        if let Some((balance, limit, flags)) = line {
            set_trustline(&s, &account, balance, limit, flags);
        }
        let others = (usdc_balance(&s, &s.keeper), usdc_balance(&s, &s.depositor));

        assert_eq!(try_settle(&s, &outpoint), Ok(()), "{name}");
        let event = format!("{:?}", last_pool_event(&s));
        assert!(event.contains("overshoot_paid") && event.contains("Bool(false)"), "{name}: {event}");
        let settled = escrow(&s, &outpoint);
        assert_eq!((settled.status.clone(), settled.overshoot_due), (EscrowStatus::Settled, OVERSHOOT), "{name}");
        assert_eq!(stored_position(&s, &outpoint).status, PositionStatus::Liquidated);
        assert_eq!(try_settle(&s, &outpoint), Err(WritzLendError::EscrowNotOpen), "{name}");

        // Still blocked: the claim fails and the amount stays owed.
        assert!(s.client.try_claim_overshoot(&outpoint).is_err(), "{name}");
        assert_eq!(escrow(&s, &outpoint), settled, "{name}");

        // The lenders take everything that is theirs and leave what is not.
        assert_eq!(s.client.get_pool_totals().available, SUPPLY, "{name}");
        assert_eq!(
            s.client.try_withdraw_supply(&s.supplier, &(SUPPLY + 1)),
            Err(Ok(WritzLendError::InsufficientSupply))
        );
        s.client.withdraw_supply(&s.supplier, &SUPPLY);
        assert_eq!(pool_cash(&s), OVERSHOOT, "{name}");

        set_trustline(&s, &account, 0, max, 1);
        s.client.set_paused(&s.admin, &true);
        s.env.set_auths(&[]);
        assert_eq!(try_claim(&s, &outpoint), Ok(OVERSHOOT), "{name}");
        assert_eq!(last_pool_event(&s), OvershootClaimedEvent {
            txid: outpoint.txid.clone(),
            depositor: account.clone(),
            vout: outpoint.vout,
            amount: OVERSHOOT,
        }
        .to_xdr(&s.env, &s.client.address));
        assert_eq!(usdc_balance(&s, &account), OVERSHOOT, "{name}");
        assert_eq!(escrow(&s, &outpoint), Escrow { overshoot_due: 0, ..settled });
        assert_eq!(try_claim(&s, &outpoint), Err(WritzLendError::NothingToClaim), "{name}");
        assert_eq!((pool_cash(&s), usdc_balance(&s, &account)), (0, OVERSHOOT), "{name}");
        assert_eq!((usdc_balance(&s, &s.keeper), usdc_balance(&s, &s.depositor)), others, "{name}");
    }
}

/// What a depositor is still owed is never lent to anyone.
#[test]
fn an_unpaid_overshoot_is_not_liquidity() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    StellarAssetClient::new(&s.env, &s.usdc).set_authorized(&s.depositor, &false);
    assert_eq!(try_settle(&s, &outpoint), Ok(()));
    assert_eq!(escrow(&s, &outpoint).overshoot_due, OVERSHOOT);
    let lender = funded(&s, 1_000);
    s.client.supply_usdc(&lender, &1_000);
    assert_eq!(s.client.get_pool_totals().available, SUPPLY + 1_000);
    s.client.withdraw_supply(&s.supplier, &SUPPLY);
    assert_eq!(s.client.try_withdraw_supply(&lender, &1_001), Err(Ok(WritzLendError::InsufficientSupply)));
    s.client.withdraw_supply(&lender, &1_000);
    assert_eq!(pool_cash(&s), OVERSHOOT);
}

// ── Lifetime ─────────────────────────────────────────────────────────────────

#[test]
fn the_escrow_is_extended_and_restored_with_its_position() {
    let s = setup_testnet_ttl();
    let outpoint = open_at(&s, 47_000);
    let escrow_key = DataKey::Escrow(outpoint.clone());
    let open = escrow(&s, &outpoint);
    advance(&s, ttl_of(&s, &escrow_key) - 10);
    s.client.refresh_position_ttl(&outpoint);
    assert_eq!(ttl_of(&s, &escrow_key), TESTNET_ENTRY_TTL);
    // The position was given until its timelock at the deposit, which is later.
    assert!(position_ttl(&s, &outpoint) > TESTNET_ENTRY_TTL);

    // Reading it extends it too.
    advance(&s, ttl_of(&s, &escrow_key) - 10);
    assert_eq!(escrow(&s, &outpoint), open);
    assert!(ttl_of(&s, &escrow_key) >= TESTNET_ENTRY_TTL - 1);

    archive(&s, &escrow_key);
    assert_eq!(escrow(&s, &outpoint), open);
    archive(&s, &escrow_key);
    assert_eq!(try_settle(&s, &outpoint), Ok(()));
    assert_eq!(escrow(&s, &outpoint).status, EscrowStatus::Settled);
}

// ── Resources ────────────────────────────────────────────────────────────────

/// Prints the figures with
/// `cargo test -p writz-lend settlement_resources -- --nocapture`.
#[test]
fn settlement_resources() {
    let s = setup();
    let outpoint = open_at(&s, 47_000);
    StellarAssetClient::new(&s.env, &s.usdc).set_authorized(&s.depositor, &false);
    assert_eq!(s.client.try_settle_liquidation(
        &outpoint, &fake_block_hash(&s.env), &fake_proof(&s.env), &0, &s.raw_tx,
    ), Err(Ok(WritzLendError::SettlementTxMismatch)));
    spv_mock(&s).set_txid(&escrow(&s, &outpoint).rung_txid);
    s.client.settle_liquidation(&outpoint, &fake_block_hash(&s.env), &fake_proof(&s.env), &0, &s.raw_tx);
    assert_call_resources(&s.env, "settle_liquidation, not paid");
    StellarAssetClient::new(&s.env, &s.usdc).set_authorized(&s.depositor, &true);
    s.client.claim_overshoot(&outpoint);
    assert_call_resources(&s.env, "claim_overshoot");
}
