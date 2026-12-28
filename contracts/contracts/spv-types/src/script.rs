//! On-chain reconstruction of the Writz P2WSH locking script.
//!
//! Must stay byte-for-byte identical to `buildRedeemScript` in
//! `bitcoin-script/src/script.ts`:
//!
//! ```text
//! OP_IF
//!   <protocol_pubkey> OP_CHECKSIGVERIFY <user_pubkey> OP_CHECKSIG
//! OP_ELSE
//!   <timelock_height> OP_CHECKLOCKTIMEVERIFY OP_DROP <user_pubkey> OP_CHECKSIG
//! OP_ENDIF
//! ```
//!
//! Both lending contracts' `deposit` derive the expected scriptPubKey from
//! the configured protocol key, the depositor's key and the timelock, so an
//! output can only count as collateral if it really is locked under the
//! protocol's co-signing key.

use soroban_sdk::{Bytes, BytesN, Env};

/// A deposit's CLTV escape hatch must unlock at least this many Bitcoin blocks
/// (~7 days) after the block that confirmed the deposit, so it is never an
/// instant exit for a freshly-deposited position. Matches the safety buffer
/// in `bitcoin-script`'s `computeTimelock`.
pub const MIN_TIMELOCK_MARGIN_BLOCKS: u32 = 1_008;

/// ...and at most this many blocks (~2 years) after it, mirroring
/// `MAX_TIMELOCK_OFFSET` in `bitcoin-script`, so a bad value cannot lock the
/// user out of the escape hatch for an unreasonable time.
pub const MAX_TIMELOCK_MARGIN_BLOCKS: u32 = 105_000;

/// True when `timelock_height` lies within the allowed window above the
/// Bitcoin block that confirmed the deposit.
pub fn timelock_in_bounds(timelock_height: u32, confirmed_height: u32) -> bool {
    let earliest = confirmed_height.saturating_add(MIN_TIMELOCK_MARGIN_BLOCKS);
    let latest = confirmed_height.saturating_add(MAX_TIMELOCK_MARGIN_BLOCKS);
    timelock_height >= earliest && timelock_height <= latest
}

const OP_IF: u8 = 0x63;
const OP_ELSE: u8 = 0x67;
const OP_ENDIF: u8 = 0x68;
const OP_DROP: u8 = 0x75;
const OP_CHECKSIG: u8 = 0xac;
const OP_CHECKSIGVERIFY: u8 = 0xad;
const OP_CHECKLOCKTIMEVERIFY: u8 = 0xb1;
const PUSH_33_BYTES: u8 = 0x21;

/// True for a compressed secp256k1 public key encoding (`02`/`03` prefix).
/// Only the prefix is checked; the point itself is not validated on-chain.
pub fn is_compressed_pubkey(key: &BytesN<33>) -> bool {
    let prefix = key.to_array()[0];
    prefix == 0x02 || prefix == 0x03
}

/// True for an output script a pre-signed liquidation transaction can pay the
/// keeper to: P2WPKH (`OP_0`, 20 bytes), P2WSH (`OP_0`, 32 bytes) or P2TR
/// (`OP_1`, 32 bytes).
pub fn is_keeper_script(script_pubkey: &Bytes) -> bool {
    matches!(
        (script_pubkey.len(), script_pubkey.get(0), script_pubkey.get(1)),
        (22, Some(0x00), Some(0x14)) | (34, Some(0x00 | 0x51), Some(0x20))
    )
}

/// Appends `n` as a minimally-encoded Bitcoin script number push (little
/// endian, with a zero pad byte when the top bit would read as a sign bit).
/// `n` must be non-zero: zero encodes as `OP_0`, not a data push, and a
/// timelock is validated to be far above zero before this is reached.
fn push_script_number(script: &mut Bytes, n: u32) {
    let le = n.to_le_bytes();
    let mut len = le.len();
    while len > 1 && le[len - 1] == 0 {
        len -= 1;
    }
    let needs_pad = le[len - 1] & 0x80 != 0;
    script.push_back((len + needs_pad as usize) as u8);
    script.extend_from_slice(&le[..len]);
    if needs_pad {
        script.push_back(0x00);
    }
}

/// Builds the Writz redeem (witness) script.
pub fn redeem_script(
    env: &Env,
    protocol_pubkey: &BytesN<33>,
    user_pubkey: &BytesN<33>,
    timelock_height: u32,
) -> Bytes {
    let mut script = Bytes::new(env);

    script.push_back(OP_IF);
    script.push_back(PUSH_33_BYTES);
    script.extend_from_slice(&protocol_pubkey.to_array());
    script.push_back(OP_CHECKSIGVERIFY);
    script.push_back(PUSH_33_BYTES);
    script.extend_from_slice(&user_pubkey.to_array());
    script.push_back(OP_CHECKSIG);

    script.push_back(OP_ELSE);
    push_script_number(&mut script, timelock_height);
    script.push_back(OP_CHECKLOCKTIMEVERIFY);
    script.push_back(OP_DROP);
    script.push_back(PUSH_33_BYTES);
    script.extend_from_slice(&user_pubkey.to_array());
    script.push_back(OP_CHECKSIG);

    script.push_back(OP_ENDIF);
    script
}

/// The 34-byte P2WSH scriptPubKey (`OP_0 0x20 SHA256(redeem_script)`) that a
/// valid Writz deposit output must carry.
pub fn p2wsh_script_pubkey(
    env: &Env,
    protocol_pubkey: &BytesN<33>,
    user_pubkey: &BytesN<33>,
    timelock_height: u32,
) -> Bytes {
    let script = redeem_script(env, protocol_pubkey, user_pubkey, timelock_height);
    let script_hash: BytesN<32> = env.crypto().sha256(&script).into();

    let mut spk = Bytes::new(env);
    spk.push_back(0x00);
    spk.push_back(0x20);
    spk.append(&script_hash.into());
    spk
}

#[cfg(test)]
mod test {
    extern crate std;
    use super::*;
    use std::vec::Vec;

    fn is_keeper(prefix: &[u8], program_len: usize) -> bool {
        let mut spk: Vec<u8> = prefix.to_vec();
        spk.resize(prefix.len() + program_len, 0xab);
        is_keeper_script(&Bytes::from_slice(&Env::default(), &spk))
    }

    #[test]
    fn keeper_script_accepts_p2wpkh_p2wsh_and_p2tr() {
        assert!(is_keeper(&[0x00, 0x14], 20), "P2WPKH");
        assert!(is_keeper(&[0x00, 0x20], 32), "P2WSH");
        assert!(is_keeper(&[0x51, 0x20], 32), "P2TR");
    }

    #[test]
    fn keeper_script_rejects_a_wrong_length() {
        for (prefix, program_len) in [([0x00, 0x14], 20), ([0x00, 0x20], 32), ([0x51, 0x20], 32)] {
            assert!(!is_keeper(&prefix, program_len - 1), "{prefix:02x?} one byte short");
            assert!(!is_keeper(&prefix, program_len + 1), "{prefix:02x?} one byte long");
        }
        assert!(!is_keeper(&[], 0), "empty");
        assert!(!is_keeper(&[0x00], 0), "one byte");
    }

    #[test]
    fn keeper_script_rejects_other_versions_and_pushes() {
        assert!(!is_keeper(&[0x51, 0x14], 20), "version 1 with 20 bytes");
        assert!(!is_keeper(&[0x52, 0x20], 32), "version 2");
        assert!(!is_keeper(&[0x60, 0x20], 32), "version 16");
        assert!(!is_keeper(&[0x01, 0x20], 32), "a data push, not a version");
        assert!(!is_keeper(&[0x00, 0x20], 20), "22 bytes that push 32");
        assert!(!is_keeper(&[0x00, 0x14], 32), "34 bytes that push 20");
        assert!(!is_keeper(&[0x51, 0x21], 32), "34 bytes that push 33");
    }

    #[test]
    fn keeper_script_rejects_legacy_scripts() {
        assert!(!is_keeper(&[0x76, 0xa9, 0x14], 22), "P2PKH");
        assert!(!is_keeper(&[0xa9, 0x14], 21), "P2SH");
    }
}
