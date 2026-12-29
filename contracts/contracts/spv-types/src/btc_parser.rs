/// Bitcoin transaction output parser for Soroban (`no_std`).
///
/// All byte access goes through `soroban_sdk::Bytes::get(index)` which
/// crosses the host-contract ABI boundary.  This is intentionally slower
/// than slice-based parsing - we call this at most once per deposit and
/// the overhead is negligible compared to the SPV cross-contract call.

use soroban_sdk::Bytes;

/// Scans the outputs of a raw Bitcoin transaction and returns the satoshi
/// value of the first output whose scriptPubKey equals `expected_spk`.
///
/// Returns `None` if no matching output is found, or if the transaction
/// bytes are malformed / truncated.
///
/// Accepts both legacy (pre-SegWit) and SegWit serializations; any SegWit
/// marker+flag bytes found at offset 4 are skipped defensively.
pub fn find_p2wsh_output(raw_tx: &Bytes, expected_spk: &Bytes) -> Option<u64> {
    find_output(raw_tx, expected_spk).map(|(_, value)| value)
}

/// Like [`find_p2wsh_output`], but returns the output's index (`vout`) with
/// its satoshi value: the first output whose scriptPubKey equals
/// `expected_spk`.
pub fn find_output(raw_tx: &Bytes, expected_spk: &Bytes) -> Option<(u32, u64)> {
    let mut found = None;
    walk_outputs(raw_tx, |vout, value, spk| {
        if spk == *expected_spk {
            found = Some((vout, value));
            return true;
        }
        false
    })?;
    found
}

/// Like [`find_output`], but reads every output: returns the index and value of
/// the first match, and how many outputs match.
///
/// Returns `None` if there is no match or if any output is malformed or
/// truncated, also after the match, where [`find_output`] has already stopped.
/// That includes a transaction with a script over 65,535 bytes or with more
/// than 65,535 outputs, whose length prefix the parser does not read.
pub fn find_p2wsh_output_indexed(raw_tx: &Bytes, expected_spk: &Bytes) -> Option<(u32, u64, u32)> {
    let mut first = None;
    let mut matches = 0;
    walk_outputs(raw_tx, |vout, value, spk| {
        if spk == *expected_spk {
            first = first.or(Some((vout, value)));
            matches += 1;
        }
        false
    })?;
    first.map(|(vout, value)| (vout, value, matches))
}

/// Returns the satoshi value and scriptPubKey of output `vout` of a raw
/// Bitcoin transaction, or `None` if the transaction has no such output or
/// its bytes are malformed / truncated. Parses exactly as [`find_output`]
/// does, so an index found by one names the same output in the other.
pub fn output_at(raw_tx: &Bytes, vout: u32) -> Option<(u64, Bytes)> {
    let mut found = None;
    walk_outputs(raw_tx, |index, value, spk| {
        if index == vout {
            found = Some((value, spk));
            return true;
        }
        false
    })?;
    found
}

/// Calls `visit(vout, value, script_pubkey)` for each output in order until
/// it returns `true`. Returns `None` if the bytes are malformed or truncated
/// before the walk stops.
fn walk_outputs(raw_tx: &Bytes, mut visit: impl FnMut(u32, u64, Bytes) -> bool) -> Option<()> {
    let len = raw_tx.len();
    let mut pos: u32 = 0;

    if len < 5 {
        return None;
    }
    pos += 4; // skip version (4 bytes)

    // SegWit marker (0x00) + flag (0x01).
    if get_byte(raw_tx, pos)? == 0x00 && get_byte(raw_tx, pos + 1)? == 0x01 {
        pos += 2;
    }

    // Input count.
    let (input_count, sz) = read_varint(raw_tx, pos)?;
    pos += sz;

    // Skip inputs: prev_hash (32) + prev_index (4) + scriptSig + sequence (4).
    for _ in 0..input_count {
        if pos + 36 > len {
            return None;
        }
        pos += 36;
        let (script_len, sz) = read_varint(raw_tx, pos)?;
        pos += sz;
        pos = pos.checked_add(script_len)?;
        if pos + 4 > len {
            return None;
        }
        pos += 4;
    }

    // Output count.
    let (output_count, sz) = read_varint(raw_tx, pos)?;
    pos += sz;

    // Parse outputs.
    for vout in 0..output_count {
        // value: 8-byte little-endian u64.
        if pos + 8 > len {
            return None;
        }
        let value = read_u64_le(raw_tx, pos)?;
        pos += 8;

        // scriptPubKey: varint length + bytes.
        let (spk_len, sz) = read_varint(raw_tx, pos)?;
        pos += sz;
        let spk_end = pos.checked_add(spk_len)?;
        if spk_end > len {
            return None;
        }

        if visit(vout, value, raw_tx.slice(pos..spk_end)) {
            return Some(());
        }
        pos = spk_end;
    }

    Some(())
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/// Returns the byte at `offset` in `data`, or `None` if out of range.
fn get_byte(data: &Bytes, offset: u32) -> Option<u8> {
    // Bytes::get returns Option<u32>; the value is always in the u8 range.
    Some(data.get(offset)? as u8)
}

/// Reads a Bitcoin variable-length integer from `data` at `offset`.
/// Returns `(value, byte_count)` or `None` on truncation.
fn read_varint(data: &Bytes, offset: u32) -> Option<(u32, u32)> {
    let first = get_byte(data, offset)?;
    match first {
        0x00..=0xfc => Some((first as u32, 1)),
        0xfd => {
            let lo = get_byte(data, offset + 1)? as u32;
            let hi = get_byte(data, offset + 2)? as u32;
            Some(((hi << 8) | lo, 3))
        }
        // 0xfe / 0xff: 4- or 8-byte varints not expected in tx I/O counts.
        _ => None,
    }
}

/// Reads an 8-byte little-endian u64 from `data` at `offset`.
fn read_u64_le(data: &Bytes, offset: u32) -> Option<u64> {
    let mut val = 0u64;
    for i in 0..8u32 {
        val |= (get_byte(data, offset + i)? as u64) << (i * 8);
    }
    Some(val)
}

// ── Tests ─────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    extern crate std;
    use std::vec;
    use std::vec::Vec;

    use soroban_sdk::{Bytes, Env};

    use super::{find_output, find_p2wsh_output, find_p2wsh_output_indexed, output_at};

    fn env() -> Env {
        Env::default()
    }

    // Build a minimal legacy Bitcoin transaction with the given outputs.
    fn build_legacy_tx(outputs: &[(u64, &[u8])]) -> Vec<u8> {
        let mut tx = Vec::new();
        tx.extend_from_slice(&1u32.to_le_bytes()); // version
        tx.push(0x01); // 1 input
        tx.extend_from_slice(&[0u8; 32]); // prev hash
        tx.extend_from_slice(&0xffff_ffffu32.to_le_bytes()); // prev index
        tx.push(0x00); // empty scriptSig
        tx.extend_from_slice(&0xffff_fffeu32.to_le_bytes()); // sequence
        push_varint(&mut tx, outputs.len() as u64);
        for (value, spk) in outputs {
            tx.extend_from_slice(&value.to_le_bytes());
            push_varint(&mut tx, spk.len() as u64);
            tx.extend_from_slice(spk);
        }
        tx.extend_from_slice(&0u32.to_le_bytes()); // locktime
        tx
    }

    fn push_varint(buf: &mut Vec<u8>, n: u64) {
        if n < 0xfd {
            buf.push(n as u8);
        } else if n <= 0xffff {
            buf.push(0xfd);
            buf.extend_from_slice(&(n as u16).to_le_bytes());
        } else {
            buf.push(0xfe);
            buf.extend_from_slice(&(n as u32).to_le_bytes());
        }
    }

    fn fake_p2wsh_spk(hash_byte: u8) -> Vec<u8> {
        let mut spk = vec![0x00u8, 0x20];
        spk.extend(core::iter::repeat(hash_byte).take(32));
        spk
    }

    fn to_bytes(env: &Env, v: &[u8]) -> Bytes {
        Bytes::from_slice(env, v)
    }

    // ── find_p2wsh_output ────────────────────────────────────────────────────

    #[test]
    fn finds_single_p2wsh_output() {
        let env = env();
        let spk = fake_p2wsh_spk(0xab);
        let tx = build_legacy_tx(&[(100_000, &spk)]);
        assert_eq!(
            find_p2wsh_output(&to_bytes(&env, &tx), &to_bytes(&env, &spk)),
            Some(100_000)
        );
    }

    #[test]
    fn finds_second_output_when_first_does_not_match() {
        let env = env();
        let spk_a = fake_p2wsh_spk(0xaa);
        let spk_b = fake_p2wsh_spk(0xbb);
        let tx = build_legacy_tx(&[(50_000, &spk_a), (200_000, &spk_b)]);
        assert_eq!(
            find_p2wsh_output(&to_bytes(&env, &tx), &to_bytes(&env, &spk_b)),
            Some(200_000)
        );
    }

    #[test]
    fn returns_first_match_when_duplicate_outputs() {
        let env = env();
        let spk = fake_p2wsh_spk(0xcc);
        let tx = build_legacy_tx(&[(111, &spk), (999, &spk)]);
        assert_eq!(
            find_p2wsh_output(&to_bytes(&env, &tx), &to_bytes(&env, &spk)),
            Some(111)
        );
    }

    #[test]
    fn returns_none_when_script_not_present() {
        let env = env();
        let spk_a = fake_p2wsh_spk(0xaa);
        let spk_b = fake_p2wsh_spk(0xbb);
        let tx = build_legacy_tx(&[(100_000, &spk_a)]);
        assert_eq!(
            find_p2wsh_output(&to_bytes(&env, &tx), &to_bytes(&env, &spk_b)),
            None
        );
    }

    #[test]
    fn returns_none_for_empty_input() {
        let env = env();
        let spk = fake_p2wsh_spk(0xaa);
        assert_eq!(
            find_p2wsh_output(&Bytes::new(&env), &to_bytes(&env, &spk)),
            None
        );
    }

    #[test]
    fn returns_none_for_truncated_transaction() {
        let env = env();
        let spk = fake_p2wsh_spk(0xab);
        let tx = build_legacy_tx(&[(100_000, &spk)]);
        assert_eq!(
            find_p2wsh_output(&to_bytes(&env, &tx[..tx.len() / 2]), &to_bytes(&env, &spk)),
            None
        );
    }

    #[test]
    fn skips_segwit_marker_and_flag_if_present() {
        let env = env();
        let spk = fake_p2wsh_spk(0xde);
        let normal_tx = build_legacy_tx(&[(77_777, &spk)]);
        // Inject SegWit marker+flag after the 4-byte version.
        let mut segwit_tx = normal_tx[..4].to_vec();
        segwit_tx.extend_from_slice(&[0x00, 0x01]);
        segwit_tx.extend_from_slice(&normal_tx[4..]);
        assert_eq!(
            find_p2wsh_output(&to_bytes(&env, &segwit_tx), &to_bytes(&env, &spk)),
            Some(77_777)
        );
    }

    #[test]
    fn zero_satoshi_value_is_returned_correctly() {
        let env = env();
        let spk = fake_p2wsh_spk(0x01);
        let tx = build_legacy_tx(&[(0, &spk)]);
        assert_eq!(
            find_p2wsh_output(&to_bytes(&env, &tx), &to_bytes(&env, &spk)),
            Some(0)
        );
    }

    #[test]
    fn large_satoshi_value_roundtrips() {
        let env = env();
        let spk = fake_p2wsh_spk(0xff);
        let big = 21_000_000 * 100_000_000u64; // 21M BTC in satoshis
        let tx = build_legacy_tx(&[(big, &spk)]);
        assert_eq!(
            find_p2wsh_output(&to_bytes(&env, &tx), &to_bytes(&env, &spk)),
            Some(big)
        );
    }

    // ── output_at ────────────────────────────────────────────────────────────

    #[test]
    fn output_at_returns_each_output_by_index() {
        let env = env();
        let spk_a = fake_p2wsh_spk(0xaa);
        let spk_b = fake_p2wsh_spk(0xbb);
        let tx = to_bytes(&env, &build_legacy_tx(&[(50_000, &spk_a), (200_000, &spk_b)]));
        assert_eq!(output_at(&tx, 0), Some((50_000, to_bytes(&env, &spk_a))));
        assert_eq!(output_at(&tx, 1), Some((200_000, to_bytes(&env, &spk_b))));
    }

    #[test]
    fn output_at_past_the_last_output_is_none() {
        let env = env();
        let spk = fake_p2wsh_spk(0xaa);
        let tx = to_bytes(&env, &build_legacy_tx(&[(50_000, &spk)]));
        assert_eq!(output_at(&tx, 1), None);
        assert_eq!(output_at(&tx, u32::MAX), None);
    }

    #[test]
    fn output_at_on_truncated_bytes_is_none() {
        let env = env();
        let spk = fake_p2wsh_spk(0xab);
        let tx = build_legacy_tx(&[(100_000, &spk)]);
        assert_eq!(output_at(&to_bytes(&env, &tx[..tx.len() - 10]), 0), None);
        assert_eq!(output_at(&Bytes::new(&env), 0), None);
    }

    // ── find_output ──────────────────────────────────────────────────────────

    #[test]
    fn find_output_returns_the_index_of_the_first_match() {
        let env = env();
        let spk_a = fake_p2wsh_spk(0xaa);
        let spk_b = fake_p2wsh_spk(0xbb);
        let tx = to_bytes(&env, &build_legacy_tx(&[(1, &spk_a), (2, &spk_b), (3, &spk_b)]));
        assert_eq!(find_output(&tx, &to_bytes(&env, &spk_b)), Some((1, 2)));
        assert_eq!(find_output(&tx, &to_bytes(&env, &fake_p2wsh_spk(0xcc))), None);
    }

    #[test]
    fn find_output_and_output_at_agree_on_the_index() {
        let env = env();
        let spk_a = fake_p2wsh_spk(0xaa);
        let spk_b = fake_p2wsh_spk(0xbb);
        let tx = to_bytes(&env, &build_legacy_tx(&[(1, &spk_a), (2, &spk_a), (3, &spk_b)]));
        let (vout, value) = find_output(&tx, &to_bytes(&env, &spk_b)).unwrap();
        assert_eq!(output_at(&tx, vout), Some((value, to_bytes(&env, &spk_b))));
    }

    // ── find_p2wsh_output_indexed ────────────────────────────────────────────

    #[test]
    fn indexed_parser_reports_index_value_and_count() {
        let env = env();
        let spk_a = fake_p2wsh_spk(0xaa);
        let spk_b = fake_p2wsh_spk(0xbb);
        let tx = to_bytes(&env, &build_legacy_tx(&[(1, &spk_a), (2, &spk_b), (3, &spk_a)]));
        assert_eq!(find_p2wsh_output_indexed(&tx, &to_bytes(&env, &spk_b)), Some((1, 2, 1)));
        assert_eq!(find_p2wsh_output_indexed(&tx, &to_bytes(&env, &fake_p2wsh_spk(0xcc))), None);
    }

    #[test]
    fn indexed_parser_counts_two_vault_outputs() {
        let env = env();
        let vault = fake_p2wsh_spk(0xab);
        let other = fake_p2wsh_spk(0xcd);
        let tx = to_bytes(&env, &build_legacy_tx(&[(5, &other), (7, &vault), (9, &other), (11, &vault)]));
        assert_eq!(find_p2wsh_output_indexed(&tx, &to_bytes(&env, &vault)), Some((1, 7, 2)));
    }

    #[test]
    fn indexed_parser_reads_past_252_outputs() {
        let env = env();
        env.cost_estimate().budget().reset_unlimited();
        let vault = fake_p2wsh_spk(0xab);
        let mut outputs = vec![(1, &[0x51][..]); 300];
        outputs[299] = (8, &vault);
        let tx = to_bytes(&env, &build_legacy_tx(&outputs));
        assert_eq!(find_p2wsh_output_indexed(&tx, &to_bytes(&env, &vault)), Some((299, 8, 1)));
    }

    /// `find_p2wsh_output` stops at the match and keeps doing so.
    #[test]
    fn indexed_parser_refuses_bytes_missing_after_the_match() {
        let env = env();
        let vault = fake_p2wsh_spk(0xab);
        let tx = build_legacy_tx(&[(7, &vault), (9, &vault)]);
        // Cut inside the script of the second output.
        let cut = to_bytes(&env, &tx[..tx.len() - 10]);
        let vault = to_bytes(&env, &vault);
        assert_eq!(find_p2wsh_output(&cut, &vault), Some(7));
        assert_eq!(find_p2wsh_output_indexed(&cut, &vault), None);
        assert_eq!(find_p2wsh_output_indexed(&Bytes::new(&env), &vault), None);
    }

    #[test]
    fn indexed_parser_refuses_a_script_over_65_535_bytes() {
        let env = env();
        let vault = fake_p2wsh_spk(0xab);
        for (len, expected) in [(65_535, Some((0, 7, 1))), (65_536, None)] {
            let data = vec![0x6a; len];
            let tx = to_bytes(&env, &build_legacy_tx(&[(7, &vault), (0, &data)]));
            let vault = to_bytes(&env, &vault);
            assert_eq!(find_p2wsh_output_indexed(&tx, &vault), expected, "{len}");
            assert_eq!(find_p2wsh_output(&tx, &vault), Some(7), "{len}");
        }
    }
}
