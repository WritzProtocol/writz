//! How long a position, its pre-signed liquidation transactions and their
//! co-signature stay live: until the timelock, as far as the network allows.

use super::{
    ladder::{array, vector},
    liquidation::liquidated_on_rung,
    *,
};
use crate::{
    storage::{ladder_window, DataKey, LEDGERS_PER_BITCOIN_BLOCK},
    LEDGERS_PER_DAY, MAX_ENTRY_TTL_LEDGERS,
};

/// The window the testnet pool is deployed with.
const FORTY_DAYS: u32 = 40 * LEDGERS_PER_DAY;

/// A deposit whose timelock is `blocks` above the block that confirmed it, in
/// a pool with a 40-day window and the network's limits.
fn deposit_locked_for(blocks: u32) -> (Setup, Outpoint) {
    let s = setup_full(1, 10_000, FORTY_DAYS);
    network_limits(&s);
    let outpoint = deposit_with_timelock(&s, MOCK_BLOCK_HEIGHT + blocks);
    (s, outpoint)
}

fn network_limits(s: &Setup) {
    s.env.ledger().with_mut(|li| {
        li.min_persistent_entry_ttl = TESTNET_MIN_PERSISTENT_TTL;
        li.max_entry_ttl = TESTNET_MAX_ENTRY_TTL;
    });
}

/// The TTL a position and its ladder share.
fn shared_ttl(s: &Setup, outpoint: &Outpoint) -> u32 {
    let ttl = position_ttl(s, outpoint);
    assert_eq!(ttl_of(s, &DataKey::Ladder(outpoint.clone())), ttl);
    ttl
}

#[test]
fn ladder_window_is_the_time_to_the_timelock_within_its_bounds() {
    const H: u32 = 900_000;
    let rows = [
        // Blocks to the timelock, and the window with 40 days configured.
        (0, FORTY_DAYS),
        (5_760, FORTY_DAYS),
        (5_761, FORTY_DAYS + LEDGERS_PER_BITCOIN_BLOCK),
        (25_919, MAX_ENTRY_TTL_LEDGERS - LEDGERS_PER_BITCOIN_BLOCK),
        (25_920, MAX_ENTRY_TTL_LEDGERS),
        (25_921, MAX_ENTRY_TTL_LEDGERS),
        (105_000, MAX_ENTRY_TTL_LEDGERS),
    ];
    for (blocks, window) in rows {
        assert_eq!(ladder_window(H, H - blocks, FORTY_DAYS), window, "{blocks} blocks");
    }
    // Past the timelock, and at the ends of the integer range.
    assert_eq!(ladder_window(H, H + 1, FORTY_DAYS), FORTY_DAYS);
    assert_eq!(ladder_window(u32::MAX, 0, FORTY_DAYS), MAX_ENTRY_TTL_LEDGERS);
    assert_eq!(ladder_window(H, H, MAX_ENTRY_TTL_LEDGERS), MAX_ENTRY_TTL_LEDGERS);
}

#[test]
fn ladder_ttl_reaches_the_timelock() {
    let s = setup_testnet_ttl();
    let outpoint = deposit_with_timelock(&s, MOCK_BLOCK_HEIGHT + 5_000);
    assert_eq!(shared_ttl(&s, &outpoint), 600_000);
}

#[test]
fn ladder_ttl_capped_at_network_maximum() {
    let (s, outpoint) = deposit_locked_for(100_000);
    // Entries of a ledger count as live in it, so the maximum reads one less.
    assert!((MAX_ENTRY_TTL_LEDGERS - 1..=MAX_ENTRY_TTL_LEDGERS).contains(&shared_ttl(&s, &outpoint)));
}

/// 4,330 blocks: enough for a loan that is due within an hour of its deposit.
/// Position and ladder outlive it with no further call.
#[test]
fn ladder_ttl_covers_the_demo_timelock() {
    let s = setup_testnet_ttl();
    let outpoint = deposit_with_timelock(&s, MOCK_BLOCK_HEIGHT + 4_330);
    let ladder = s.client.get_ladder(&outpoint);
    let to_the_timelock = 4_330 * LEDGERS_PER_BITCOIN_BLOCK;
    assert!(shared_ttl(&s, &outpoint) >= to_the_timelock);
    advance(&s, to_the_timelock);
    assert_eq!(shared_ttl(&s, &outpoint), 0);
    assert_eq!(s.client.get_ladder(&outpoint), ladder);
}

#[test]
fn ladder_ttl_at_least_the_entry_window() {
    let (s, outpoint) = deposit_locked_for(1_008);
    assert_eq!(shared_ttl(&s, &outpoint), FORTY_DAYS);
}

#[test]
fn ladder_extended_when_position_is_read() {
    let (s, outpoint) = deposit_locked_for(6_000);
    s.client.supply_usdc(&s.supplier, &10_000_000_000_i128);
    let borrow = || s.client.borrow(&s.depositor, &outpoint, &100_000_000_i128);

    // With more than a third of the window left, a borrow pays no rent.
    advance(&s, shared_ttl(&s, &outpoint) - FORTY_DAYS / 3 - 1);
    borrow();
    assert_eq!(shared_ttl(&s, &outpoint), FORTY_DAYS / 3 + 1);
    advance(&s, 1);
    borrow();
    assert_eq!(shared_ttl(&s, &outpoint), FORTY_DAYS);
}

/// The co-signature is kept from the liquidation to the timelock too, and a
/// refresh extends the four entries of a liquidation together.
#[test]
fn refresh_position_ttl_extends_ladder_and_cosignature() {
    let (case, outpoint, _) = liquidated_on_rung(3);
    let s = &case.s;
    network_limits(s);
    s.client.set_entry_ttl(&s.admin, &TESTNET_ENTRY_TTL);
    let sig = array(&s.env, &vector("signature-main-rung-3-protocol")["expected"]["sig_65"]);
    s.client.publish_rung_cosignature(&s.supplier, &outpoint, &3, &sig);
    let cosignature = DataKey::RungCosignature(outpoint.clone());
    // The liquidation opened 4,320 blocks before the timelock.
    assert_eq!(ttl_of(s, &cosignature), 4_320 * LEDGERS_PER_BITCOIN_BLOCK);

    let entries = [
        cosignature,
        DataKey::Escrow(outpoint.clone()),
        DataKey::Ladder(outpoint.clone()),
        DataKey::Position(outpoint.clone()),
    ];
    s.client.set_entry_ttl(&s.admin, &MAX_ENTRY_TTL_LEDGERS);
    assert!(s.client.refresh_position_ttl(&outpoint));
    assert!(entries.iter().all(|key| ttl_of(s, key) >= MAX_ENTRY_TTL_LEDGERS - 1));

    // Archived, the transaction is restored by the call that needs it.
    let tx = s.client.get_liquidation_tx(&outpoint);
    assert!(tx.is_some());
    archive(s, &entries[0]);
    assert_eq!(s.client.get_liquidation_tx(&outpoint), tx);
    archive(s, &entries[0]);
    let again = s.client.try_publish_rung_cosignature(&s.supplier, &outpoint, &3, &sig);
    assert_eq!(again, Err(Ok(WritzLendError::AlreadyCosigned)));
}
