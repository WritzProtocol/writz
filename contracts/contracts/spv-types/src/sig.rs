//! ECDSA signatures over Bitcoin sighashes, in the 65-byte form a ladder is
//! submitted in: `r (32) || s (32) || recovery_id (1)`, recovery id 0 to 3.
//!
//! The host aborts the call when it cannot recover a key, so everything that a
//! comparison can refuse is refused before the host is called.

use soroban_sdk::{crypto::Hash, Bytes, BytesN, Env};

use crate::ladder::LadderError;

/// n, the order of the secp256k1 group, big endian.
const CURVE_ORDER: [u8; 32] = [
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe,
    0xba, 0xae, 0xdc, 0xe6, 0xaf, 0x48, 0xa0, 0x3b, 0xbf, 0xd2, 0x5e, 0x8c, 0xd0, 0x36, 0x41, 0x41,
];

/// n / 2, the highest s value Bitcoin nodes relay.
const HALF_ORDER: [u8; 32] = [
    0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0x5d, 0x57, 0x6e, 0x73, 0x57, 0xa4, 0x50, 0x1d, 0xdf, 0xe9, 0x2f, 0x46, 0x68, 0x1b, 0x20, 0xa0,
];

/// p - n, with p the size of the curve's field. Recovery ids 2 and 3 say that
/// the x coordinate is r + n, which only exists for r below this.
const FIELD_MINUS_ORDER: [u8; 32] = [
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01,
    0x45, 0x51, 0x23, 0x19, 0x50, 0xb7, 0x5f, 0xc4, 0x40, 0x2d, 0xa1, 0x72, 0x2f, 0xc9, 0xba, 0xee,
];

/// True when s is at most n / 2. Bitcoin nodes do not relay a higher one, and
/// the host aborts on it.
pub fn is_low_s(sig: &BytesN<65>) -> bool {
    sig.to_array()[32..64] <= HALF_ORDER[..]
}

/// True when `sig` over `digest` was made by the compressed key `pubkey`.
///
/// False, without calling the host, for r or s out of range, a high s, and a
/// recovery id that is above 3 or impossible for this r.
///
/// Two malformed inputs still abort the call instead of returning false,
/// because telling them apart takes curve arithmetic: an r that is not the x
/// coordinate of a curve point, and a signature that recovers to the point at
/// infinity. An abort reverts the whole call, with no state written. No key
/// produces either of them.
pub fn recovers_to(env: &Env, digest: &Hash<32>, sig: &BytesN<65>, pubkey: &BytesN<33>) -> bool {
    let bytes = sig.to_array();
    let (r, s, recovery_id) = (&bytes[..32], &bytes[32..64], bytes[64]);
    let r_limit = match recovery_id {
        0 | 1 => &CURVE_ORDER,
        2 | 3 => &FIELD_MINUS_ORDER,
        _ => return false,
    };
    if r == [0; 32] || r >= &r_limit[..] || s == [0; 32] || !is_low_s(sig) {
        return false;
    }
    let mut rs = [0u8; 64];
    rs.copy_from_slice(&bytes[..64]);
    recovers_key(env, digest, &rs, recovery_id as u32, pubkey)
}

/// Checks one ladder signature: a high s first, then [`recovers_to`].
///
/// Aborts the call, with no state written, on the two inputs that
/// [`recovers_to`] aborts on: an r that is not the x coordinate of a curve
/// point, and a signature that recovers to the point at infinity.
pub fn check_signature(
    env: &Env,
    digest: &Hash<32>,
    sig: &BytesN<65>,
    pubkey: &BytesN<33>,
) -> Result<(), LadderError> {
    if !is_low_s(sig) {
        return Err(LadderError::SignatureHighS);
    }
    if !recovers_to(env, digest, sig, pubkey) {
        return Err(LadderError::SignatureInvalid);
    }
    Ok(())
}

/// Recovers the signer of `digest` and compares it with the compressed
/// `pubkey`. The host aborts the call on a signature it cannot recover from.
pub(crate) fn recovers_key(
    env: &Env,
    digest: &Hash<32>,
    rs: &[u8; 64],
    recovery_id: u32,
    pubkey: &BytesN<33>,
) -> bool {
    let recovered = env
        .crypto()
        .secp256k1_recover(digest, &BytesN::from_array(env, rs), recovery_id)
        .to_array();

    // Recovered key is uncompressed: 0x04 || x || y. Compress and compare.
    let mut compressed = [0u8; 33];
    compressed[0] = if recovered[64] & 1 == 0 { 0x02 } else { 0x03 };
    compressed[1..].copy_from_slice(&recovered[1..33]);
    compressed == pubkey.to_array()
}

/// Strict DER (BIP 66) of r and s, without a sighash byte. The recovery id is
/// not part of it.
pub fn der_encode(env: &Env, sig: &BytesN<65>) -> Bytes {
    let bytes = sig.to_array();
    let mut integers = Bytes::new(env);
    push_der_integer(&mut integers, &bytes[..32]);
    push_der_integer(&mut integers, &bytes[32..64]);

    let mut der = Bytes::from_array(env, &[0x30, integers.len() as u8]);
    der.append(&integers);
    der
}

/// Appends a big-endian value as a DER integer: no leading zero bytes, except
/// one when the top bit would read as a sign bit.
fn push_der_integer(out: &mut Bytes, value: &[u8]) {
    let start = value.iter().position(|b| *b != 0).unwrap_or(value.len() - 1);
    let value = &value[start..];
    let needs_pad = value[0] & 0x80 != 0;
    out.push_back(0x02);
    out.push_back((value.len() + needs_pad as usize) as u8);
    if needs_pad {
        out.push_back(0x00);
    }
    out.extend_from_slice(value);
}

#[cfg(test)]
mod test {
    extern crate std;
    use super::*;
    use k256::{
        ecdsa::SigningKey,
        elliptic_curve::{ops::Reduce, scalar::IsHigh},
        Scalar, U256,
    };
    use std::vec::Vec;

    /// x coordinate of the generator point G, whose y is even.
    const GENERATOR_X: [u8; 32] = [
        0x79, 0xbe, 0x66, 0x7e, 0xf9, 0xdc, 0xbb, 0xac, 0x55, 0xa0, 0x62, 0x95, 0xce, 0x87, 0x0b, 0x07,
        0x02, 0x9b, 0xfc, 0xdb, 0x2d, 0xce, 0x28, 0xd9, 0x59, 0xf2, 0x81, 0x5b, 0x16, 0xf8, 0x17, 0x98,
    ];

    struct Signed {
        env: Env,
        digest: Hash<32>,
        sig: [u8; 65],
        pubkey: BytesN<33>,
    }

    fn signed() -> Signed {
        let env = Env::default();
        let digest = env.crypto().sha256(&Bytes::from_slice(&env, b"a rung"));
        let key = SigningKey::from_slice(&[0x42; 32]).unwrap();
        let (signature, recovery_id) = key.sign_prehash_recoverable(&digest.to_array()).unwrap();
        let mut sig = [0u8; 65];
        sig[..64].copy_from_slice(&signature.to_bytes());
        sig[64] = recovery_id.to_byte();
        let encoded = key.verifying_key().to_encoded_point(true);
        let pubkey = BytesN::from_array(&env, encoded.as_bytes().try_into().unwrap());
        Signed { env, digest, sig, pubkey }
    }

    impl Signed {
        fn check(&self, sig: &[u8; 65]) -> (bool, Result<(), LadderError>) {
            let sig = BytesN::from_array(&self.env, sig);
            (
                recovers_to(&self.env, &self.digest, &sig, &self.pubkey),
                check_signature(&self.env, &self.digest, &sig, &self.pubkey),
            )
        }

        /// The host aborts under `recovers_to`, which `check_signature` calls.
        fn abort(&self, sig: &[u8; 65]) {
            let _ = check_signature(&self.env, &self.digest, &BytesN::from_array(&self.env, sig), &self.pubkey);
        }

        /// The valid signature with r, s or the recovery id replaced.
        fn with(&self, r: Option<[u8; 32]>, s: Option<[u8; 32]>, recovery_id: u8) -> [u8; 65] {
            let mut sig = self.sig;
            if let Some(r) = r {
                sig[..32].copy_from_slice(&r);
            }
            if let Some(s) = s {
                sig[32..64].copy_from_slice(&s);
            }
            sig[64] = recovery_id;
            sig
        }
    }

    const INVALID: (bool, Result<(), LadderError>) = (false, Err(LadderError::SignatureInvalid));
    const HIGH_S: (bool, Result<(), LadderError>) = (false, Err(LadderError::SignatureHighS));

    fn small(value: u8) -> [u8; 32] {
        let mut bytes = [0u8; 32];
        bytes[31] = value;
        bytes
    }

    fn plus_one(mut value: [u8; 32]) -> [u8; 32] {
        value[31] += 1;
        value
    }

    fn minus_one(mut value: [u8; 32]) -> [u8; 32] {
        value[31] -= 1;
        value
    }

    #[test]
    fn a_valid_signature_is_accepted() {
        let t = signed();
        assert_eq!(t.check(&t.sig), (true, Ok(())));
    }

    #[test]
    fn a_signature_by_another_key_or_over_another_digest_is_refused() {
        let mut t = signed();
        let mut other = t.pubkey.to_array();
        other[0] ^= 1;
        let key = core::mem::replace(&mut t.pubkey, BytesN::from_array(&t.env, &other));
        assert_eq!(t.check(&t.sig), INVALID, "same x, other parity");
        t.pubkey = key;
        t.digest = t.env.crypto().sha256(&Bytes::from_slice(&t.env, b"another rung"));
        assert_eq!(t.check(&t.sig), INVALID, "another digest");
    }

    #[test]
    fn low_s_ends_at_half_the_order() {
        let t = signed();
        for (s, low) in [
            (small(1), true),
            (HALF_ORDER, true),
            (plus_one(HALF_ORDER), false),
            (CURVE_ORDER, false),
            ([0xff; 32], false),
        ] {
            assert_eq!(is_low_s(&BytesN::from_array(&t.env, &t.with(None, Some(s), 0))), low, "{s:02x?}");
        }
    }

    #[test]
    fn a_high_s_is_refused_before_the_host() {
        let t = signed();
        let s = <Scalar as Reduce<U256>>::reduce_bytes(t.sig[32..64].into());
        let twin = t.with(None, Some((-s).to_bytes().into()), t.sig[64] ^ 1);
        assert_eq!(t.check(&twin), HIGH_S, "the malleated twin of a valid signature");
        for s in [plus_one(HALF_ORDER), CURVE_ORDER, [0xff; 32]] {
            assert_eq!(t.check(&t.with(None, Some(s), 0)), HIGH_S, "{s:02x?}");
        }
    }

    #[test]
    fn zero_and_out_of_range_values_are_refused_before_the_host() {
        let t = signed();
        for recovery_id in 0..=3 {
            assert_eq!(t.check(&t.with(Some([0; 32]), None, recovery_id)), INVALID, "r = 0");
            assert_eq!(t.check(&t.with(None, Some([0; 32]), recovery_id)), INVALID, "s = 0");
            assert_eq!(t.check(&t.with(Some(CURVE_ORDER), None, recovery_id)), INVALID, "r = n");
            assert_eq!(t.check(&t.with(Some([0xff; 32]), None, recovery_id)), INVALID, "r = 2^256 - 1");
        }
    }

    #[test]
    fn a_wrong_recovery_id_is_refused() {
        let t = signed();
        assert_eq!(t.check(&t.with(None, None, t.sig[64] ^ 1)), INVALID, "recovers another key");
        for recovery_id in [2, 3, 4, 5, 27, 28, 128, 255] {
            assert_eq!(t.check(&t.with(None, None, recovery_id)), INVALID, "{recovery_id}");
        }
    }

    #[test]
    fn recovery_ids_2_and_3_are_refused_from_p_minus_n() {
        let t = signed();
        for r in [FIELD_MINUS_ORDER, plus_one(FIELD_MINUS_ORDER), minus_one(CURVE_ORDER)] {
            for recovery_id in [2, 3] {
                assert_eq!(t.check(&t.with(Some(r), None, recovery_id)), INVALID, "{r:02x?}");
            }
        }
    }

    /// r + n is on the curve for r = 2, so ids 2 and 3 are not refused as such.
    #[test]
    fn recovery_ids_2_and_3_recover_when_r_plus_n_is_on_the_curve() {
        let mut t = signed();
        for recovery_id in [2, 3] {
            let sig = t.with(Some(small(2)), None, recovery_id);
            let key = k256::ecdsa::VerifyingKey::recover_from_prehash(
                &t.digest.to_array(),
                &k256::ecdsa::Signature::from_slice(&sig[..64]).unwrap(),
                recovery_id.try_into().unwrap(),
            )
            .unwrap();
            t.pubkey = BytesN::from_array(&t.env, key.to_encoded_point(true).as_bytes().try_into().unwrap());
            assert_eq!(t.check(&sig), (true, Ok(())));
        }
    }

    /// Known limit, see [`recovers_to`]: no curve point has x = 5.
    #[test]
    #[should_panic(expected = "Error(Crypto, InvalidInput)")]
    fn an_r_that_is_no_x_coordinate_aborts() {
        let t = signed();
        t.abort(&t.with(Some(small(5)), None, 0));
    }

    /// The same limit for the r + n of recovery ids 2 and 3.
    #[test]
    #[should_panic(expected = "Error(Crypto, InvalidInput)")]
    fn an_r_plus_n_that_is_no_x_coordinate_aborts() {
        let t = signed();
        t.abort(&t.with(Some(small(1)), None, 2));
    }

    /// Known limit, see [`recovers_to`]: with nonce 1 (or n - 1 for a low s)
    /// and s equal to the digest, the recovered point is s * R - z * G = 0.
    #[test]
    #[should_panic(expected = "Error(Crypto, InvalidInput)")]
    fn a_signature_that_recovers_to_infinity_aborts() {
        let t = signed();
        let z = <Scalar as Reduce<U256>>::reduce_bytes(&t.digest.to_array().into());
        let negate = bool::from(z.is_high());
        let s = if negate { -z } else { z };
        t.abort(&t.with(Some(GENERATOR_X), Some(s.to_bytes().into()), negate as u8));
    }

    fn der(r: [u8; 32], s: [u8; 32]) -> Vec<u8> {
        let env = Env::default();
        let mut sig = [0u8; 65];
        sig[..32].copy_from_slice(&r);
        sig[32..64].copy_from_slice(&s);
        der_encode(&env, &BytesN::from_array(&env, &sig)).iter().collect()
    }

    #[test]
    fn der_drops_leading_zeros_and_pads_a_set_top_bit() {
        assert_eq!(der(small(1), small(0x7f)), [0x30, 6, 2, 1, 1, 2, 1, 0x7f]);
        assert_eq!(der(small(0x80), small(0xff)), [0x30, 8, 2, 2, 0, 0x80, 2, 2, 0, 0xff]);
        // A zero byte before a set top bit stays, as the pad.
        let mut short = [0x80; 32];
        short[0] = 0;
        let encoded = der(short, small(1));
        assert_eq!(encoded[..5], [0x30, 37, 2, 32, 0]);
        assert_eq!(encoded[5..36], short[1..]);
        // Longest: both integers padded.
        let longest = der([0xff; 32], [0xff; 32]);
        assert_eq!((longest.len(), &longest[..5]), (72, &[0x30, 70, 2, 33, 0][..]));
        assert_eq!(longest[37..40], [2, 33, 0]);
    }

    #[test]
    fn der_matches_k256() {
        let t = signed();
        let key = SigningKey::from_slice(&[0x42; 32]).unwrap();
        let mut digest = t.digest;
        for _ in 0..600 {
            t.env.cost_estimate().budget().reset_unlimited();
            digest = t.env.crypto().sha256(&digest.into());
            let (signature, _) = key.sign_prehash_recoverable(&digest.to_array()).unwrap();
            let (r, s) = signature.split_bytes();
            assert_eq!(der(r.into(), s.into()), signature.to_der().as_bytes());
        }
    }
}
