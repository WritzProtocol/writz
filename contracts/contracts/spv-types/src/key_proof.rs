//! Proof that a depositor controls the Bitcoin key their deposit names
//! (GHSA-862g-739q-x6h8).
//!
//! A deposit's Writz script is rebuilt from the protocol key, a caller-supplied
//! `user_pubkey` and a timelock. That proves the output is locked under *some*
//! Writz script, not that the Stellar caller owns it: the user key appears in
//! the deposit transaction's own input witness and the timelock is guessable,
//! so anyone watching Bitcoin could register someone else's deposit as their
//! own position and borrow against it.
//!
//! The depositor therefore signs, with that Bitcoin key, a standard Bitcoin
//! signed message (BIP-137, what wallets produce for "sign message" with
//! ECDSA) naming this contract, their Stellar address and the deposit txid.
//! The contract recovers the signer and requires it to be `user_pubkey`. The
//! message names the contract and the depositor, so a signature cannot be
//! replayed into another lender, another deployment, or another account.
//!
//! Message (ASCII, `\n`-separated):
//!
//! ```text
//! Writz deposit
//! contract:<this contract's C... address>
//! depositor:<the depositor's address>
//! txid:<the txid in display (explorer) byte order, lowercase hex>
//! ```

use soroban_sdk::{crypto::Hash, Address, Bytes, BytesN, Env};

use crate::sig::recovers_key;

const MAGIC: &[u8] = b"Bitcoin Signed Message:\n";
const HEX: &[u8; 16] = b"0123456789abcdef";

/// Appends a Bitcoin CompactSize length.
pub(crate) fn push_varint(out: &mut Bytes, n: u32) {
    if n < 0xfd {
        out.push_back(n as u8);
    } else if n <= 0xffff {
        out.push_back(0xfd);
        out.extend_from_slice(&(n as u16).to_le_bytes());
    } else {
        out.push_back(0xfe);
        out.extend_from_slice(&n.to_le_bytes());
    }
}

fn push_address(out: &mut Bytes, address: &Address) {
    let s = address.to_string();
    let mut buf = [0u8; 128];
    let len = s.len() as usize;
    s.copy_into_slice(&mut buf[..len]);
    out.extend_from_slice(&buf[..len]);
}

/// The text the depositor signs, as bytes.
pub fn deposit_message(env: &Env, contract: &Address, depositor: &Address, txid: &BytesN<32>) -> Bytes {
    let mut msg = Bytes::from_slice(env, b"Writz deposit\ncontract:");
    push_address(&mut msg, contract);
    msg.extend_from_slice(b"\ndepositor:");
    push_address(&mut msg, depositor);
    msg.extend_from_slice(b"\ntxid:");
    // Display order is the reverse of the internal (hashing) order.
    let internal = txid.to_array();
    for byte in internal.iter().rev() {
        msg.push_back(HEX[(byte >> 4) as usize]);
        msg.push_back(HEX[(byte & 0x0f) as usize]);
    }
    msg
}

/// SHA256d of the BIP-137 framing of `msg`, the digest the wallet signed.
pub fn signed_message_digest(env: &Env, msg: &Bytes) -> Hash<32> {
    let mut framed = Bytes::new(env);
    push_varint(&mut framed, MAGIC.len() as u32);
    framed.extend_from_slice(MAGIC);
    push_varint(&mut framed, msg.len());
    framed.append(msg);
    let first: BytesN<32> = env.crypto().sha256(&framed).into();
    env.crypto().sha256(&first.into())
}

/// True when `signature` (65-byte BIP-137: header, r, s) over `msg` was made
/// by the compressed key `pubkey`.
///
/// Only compressed-key headers (31..=42: P2PKH, P2SH-P2WPKH and P2WPKH) are
/// accepted, since Writz scripts embed compressed keys.
///
/// False, without calling the host, for r or s out of range, a high s, and a
/// recovery id that is impossible for this r. BIP-137 does not ask for a low
/// s: a client whose wallet returns a high one can submit the low-s twin of
/// the same proof, n - s with the lowest bit of the recovery id flipped.
///
/// Two malformed inputs still abort the call, with no state written, because
/// telling them apart takes curve arithmetic: an r that is not the x
/// coordinate of a curve point, and a signature that recovers to the point at
/// infinity (see [`crate::sig::recovers_to`]).
pub fn signed_by(env: &Env, msg: &Bytes, signature: &BytesN<65>, pubkey: &BytesN<33>) -> bool {
    let sig = signature.to_array();
    let header = sig[0];
    if !(31..=42).contains(&header) {
        return false;
    }
    let recovery_id = (header - 27) & 3;
    let mut rs = [0u8; 64];
    rs.copy_from_slice(&sig[1..65]);

    let digest = signed_message_digest(env, msg);
    recovers_key(env, &digest, &rs, recovery_id, pubkey)
}

#[cfg(test)]
mod test {
    extern crate std;
    use super::*;
    use k256::{
        ecdsa::{Signature, SigningKey, VerifyingKey},
        elliptic_curve::PrimeField,
    };
    use soroban_sdk::String;
    use std::{panic, vec::Vec};

    /// Shared with frontend/app/src/lib/bitcoin/keyProof.test.ts: the app
    /// builds the message the wallet signs, this contract rebuilds it, and
    /// both must land on the same digest or no deposit verifies.
    #[test]
    fn the_message_and_digest_match_the_frontend_vector() {
        let env = Env::default();
        let contract = Address::from_string(&String::from_str(&env, "CAQBLCAPGXXCZTJDAJLY7E4PTJYGR6CY4YWH4JSJKFXYIHW3GANP6RFM"));
        let depositor = Address::from_string(&String::from_str(&env, "GB2BSYQS3FRJ5LZSSIDF3ZCSG5MKWJT5SZ3OZO4QRCAMCR357YAVPTWT"));
        // e80765d8...ee24 in display order, so internal order is reversed.
        let mut internal = [0u8; 32];
        let display = "e80765d874d4e31da59b6f30617cf7018fe635f836a892dc671d77bcb7c1ee24";
        for i in 0..32 {
            internal[31 - i] = u8::from_str_radix(&display[2 * i..2 * i + 2], 16).unwrap();
        }
        let msg = deposit_message(&env, &contract, &depositor, &BytesN::from_array(&env, &internal));
        let expected = std::format!(
            "Writz deposit\ncontract:CAQBLCAPGXXCZTJDAJLY7E4PTJYGR6CY4YWH4JSJKFXYIHW3GANP6RFM\ndepositor:GB2BSYQS3FRJ5LZSSIDF3ZCSG5MKWJT5SZ3OZO4QRCAMCR357YAVPTWT\ntxid:{display}"
        );
        assert_eq!(msg, Bytes::from_slice(&env, expected.as_bytes()));

        let digest = signed_message_digest(&env, &msg).to_array();
        let hex: std::string::String = digest.iter().map(|b| std::format!("{b:02x}")).collect();
        assert_eq!(hex, "0125d670b399e17a6b05d0a323ec534376f94b089e5470a14bc25687e42099ee");
    }

    // Written out instead of taken from `sig`, so a wrong bound there shows here.
    const ORDER: &str = "fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141";
    const HALF_ORDER: &str = "7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0";
    const FIELD_MINUS_ORDER: &str = "000000000000000000000000000000014551231950b75fc4402da1722fc9baee";

    fn word(hex: &str) -> [u8; 32] {
        core::array::from_fn(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap())
    }

    /// `value` with its last byte moved by `delta`.
    fn near(value: [u8; 32], delta: i8) -> [u8; 32] {
        let mut value = value;
        value[31] = value[31].checked_add_signed(delta).unwrap();
        value
    }

    fn small(value: u8) -> [u8; 32] {
        near([0; 32], value as i8)
    }

    /// Header of a compressed P2PKH signature with this recovery id.
    fn proof(recovery_id: u8, r: [u8; 32], s: [u8; 32]) -> [u8; 65] {
        let mut sig = [31 + recovery_id; 65];
        sig[1..33].copy_from_slice(&r);
        sig[33..].copy_from_slice(&s);
        sig
    }

    struct Signed {
        env: Env,
        msg: Bytes,
        pubkey: BytesN<33>,
        recovery_id: u8,
        r: [u8; 32],
        s: [u8; 32],
    }

    fn signed() -> Signed {
        let env = Env::default();
        let msg = Bytes::from_slice(&env, b"Writz deposit");
        let key = SigningKey::from_slice(&[0x42; 32]).unwrap();
        let digest = signed_message_digest(&env, &msg).to_array();
        let (signature, recovery_id) = key.sign_prehash_recoverable(&digest).unwrap();
        let (r, s) = signature.split_bytes();
        let pubkey = compressed(&env, key.verifying_key());
        Signed { env, msg, pubkey, recovery_id: recovery_id.to_byte(), r: r.into(), s: s.into() }
    }

    fn compressed(env: &Env, key: &VerifyingKey) -> BytesN<33> {
        BytesN::from_array(env, key.to_encoded_point(true).as_bytes().try_into().unwrap())
    }

    impl Signed {
        fn check(&self, sig: &[u8; 65], pubkey: &BytesN<33>) -> bool {
            signed_by(&self.env, &self.msg, &BytesN::from_array(&self.env, sig), pubkey)
        }

        /// The key k256 recovers from the proof, if it recovers one.
        fn recovered(&self, sig: &[u8; 65]) -> Option<BytesN<33>> {
            let digest = signed_message_digest(&self.env, &self.msg).to_array();
            let signature = Signature::from_slice(&sig[1..]).ok()?;
            let key = VerifyingKey::recover_from_prehash(&digest, &signature, (sig[0] - 31).try_into().unwrap());
            Some(compressed(&self.env, &key.ok()?))
        }

        /// Every malformed proof a comparison can tell, from the first value
        /// past each bound.
        fn malformed(&self) -> Vec<[u8; 65]> {
            let (id, r, s) = (self.recovery_id, self.r, self.s);
            let mut proofs = std::vec![
                proof(id, r, near(word(HALF_ORDER), 1)),
                proof(id, r, near(word(ORDER), -1)),
            ];
            for id in 0..=3 {
                proofs.push(proof(id, [0; 32], s));
                proofs.push(proof(id, r, [0; 32]));
                for past in [word(ORDER), near(word(ORDER), 1), [0xff; 32]] {
                    proofs.push(proof(id, past, s));
                    proofs.push(proof(id, r, past));
                }
            }
            for id in [2, 3] {
                for past in [word(FIELD_MINUS_ORDER), near(word(FIELD_MINUS_ORDER), 1), near(word(ORDER), -1)] {
                    proofs.push(proof(id, past, s));
                }
            }
            proofs
        }
    }

    #[test]
    fn every_compressed_key_header_is_accepted_and_no_other() {
        let t = signed();
        let mut sig = proof(t.recovery_id, t.r, t.s);
        for header in 0..=255 {
            sig[0] = header;
            let accepted = [31, 35, 39].map(|first| first + t.recovery_id).contains(&header);
            assert_eq!(t.check(&sig, &t.pubkey), accepted, "header {header}");
        }
    }

    #[test]
    fn a_malformed_proof_is_refused_without_an_abort() {
        let t = signed();
        for sig in t.malformed() {
            assert!(!t.check(&sig, &t.pubkey), "{sig:02x?}");
        }
    }

    /// The bounds only turn an abort into a refusal: the host accepts none of
    /// the proofs they refuse.
    #[test]
    fn the_host_aborts_on_every_proof_the_bounds_refuse() {
        let host = |sig: [u8; 65]| {
            panic::catch_unwind(|| {
                let env = Env::default();
                let digest = signed_message_digest(&env, &Bytes::from_slice(&env, b"Writz deposit"));
                let rs: [u8; 64] = sig[1..].try_into().unwrap();
                env.crypto().secp256k1_recover(&digest, &BytesN::from_array(&env, &rs), (sig[0] - 31) as u32);
            })
        };
        let t = signed();
        assert!(host(proof(t.recovery_id, t.r, t.s)).is_ok(), "the valid proof");
        for sig in t.malformed() {
            assert!(host(sig).is_err(), "{sig:02x?}");
        }
    }

    /// The last value inside each bound still reaches the host. Each proof is
    /// checked against the key it recovers to, since `false` would not tell
    /// the bound from the comparison of the keys.
    #[test]
    fn a_proof_at_the_edge_of_each_bound_is_accepted() {
        let t = signed();
        // r must also be on the curve: the nearest such value to the bound.
        let last_r = |recovery_id: u8, limit: &str| {
            (1..=64)
                .map(|step| proof(recovery_id, near(word(limit), -step), t.s))
                .find(|sig| t.recovered(sig).is_some())
                .unwrap()
        };
        for sig in [
            proof(0, small(1), t.s),
            proof(t.recovery_id, t.r, small(1)),
            proof(t.recovery_id, t.r, word(HALF_ORDER)),
            last_r(0, ORDER),
            last_r(1, ORDER),
            last_r(2, FIELD_MINUS_ORDER),
            last_r(3, FIELD_MINUS_ORDER),
        ] {
            assert!(t.check(&sig, &t.recovered(&sig).unwrap()), "{sig:02x?}");
        }
    }

    #[test]
    fn a_high_s_proof_is_refused_and_its_low_s_twin_accepted() {
        let t = signed();
        let s = k256::Scalar::from_repr(t.s.into()).unwrap();
        let high = proof(t.recovery_id ^ 1, t.r, (-s).to_bytes().into());
        assert!(!t.check(&high, &t.pubkey));
        // What `signed_by` tells a client to do with it.
        let high_s = k256::Scalar::from_repr((-s).to_bytes()).unwrap();
        let twin = proof((high[0] - 31) ^ 1, t.r, (-high_s).to_bytes().into());
        assert!(t.check(&twin, &t.pubkey));
    }

    /// Known limit, see [`signed_by`]: no curve point has x = 5.
    #[test]
    #[should_panic(expected = "Error(Crypto, InvalidInput)")]
    fn a_proof_whose_r_is_no_x_coordinate_aborts() {
        let t = signed();
        t.check(&proof(0, small(5), t.s), &t.pubkey);
    }
}
