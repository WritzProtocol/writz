#![cfg(test)]

extern crate std;

use soroban_sdk::{testutils::Address as _, testutils::Ledger as _, Address, Bytes, BytesN, Env, InvokeError, Vec, U256};

use crate::{BitcoinSpvContract, BitcoinSpvContractClient, SPVError, SpvVerificationResult};
use crate::crypto::{hash_merkle_pair, sha256d};
use crate::difficulty::{bits_to_target, expected_bits, hash_as_u256, target_to_bits, validate_proof_of_work, work_from_target};
use crate::types::HeaderEntry;
use crate::header::hash_header;
use crate::merkle::verify_merkle_inclusion;

// ══════════════════════════════════════════════════════════════════════════════
// Test helpers
// ══════════════════════════════════════════════════════════════════════════════

/// Compact `bits` used by the default mined fixtures: the standard Bitcoin
/// "regtest" maximum-easiness target (~2^255), so a passing nonce takes ~2
/// hash attempts. It is also the proof-of-work limit of the test light client.
const EASY_TEST_BITS: u32 = 0x207f_ffff;

/// Mainnet header and consumed-marker window (90 days), the one every test
/// runs under unless it says otherwise.
const MAINNET_TTL: u32 = 90 * crate::LEDGERS_PER_DAY;

/// Height of the checkpoint in the default fixture. Far from a 2016-block
/// boundary so ordinary tests never trigger a retarget.
const CP_HEIGHT: u32 = 100;

/// Timestamp of the checkpoint block and base for mined headers.
const T0: u32 = 1_700_000_000;

/// Ledger time set on every test env, so headers are not "in the future".
const LEDGER_NOW: u64 = 1_800_000_000;

const CP_HASH: [u8; 32] = [0x77u8; 32];

/// Builds and mines a real, PoW-valid 80-byte header at `bits`: fills
/// version/prev_hash/merkle_root/time/bits, then brute-forces the nonce until
/// `difficulty::validate_proof_of_work` accepts it. This exercises the real,
/// unmodified proof-of-work path end to end. Deterministic: identical
/// arguments always mine an identical header.
fn mine_header(
    env: &Env,
    bits: u32,
    prev_hash: &[u8; 32],
    merkle_root: &[u8; 32],
    time: u32,
) -> BytesN<80> {
    let mut buf = [0u8; 80];
    buf[0..4].copy_from_slice(&1i32.to_le_bytes());
    buf[4..36].copy_from_slice(prev_hash);
    buf[36..68].copy_from_slice(merkle_root);
    buf[68..72].copy_from_slice(&time.to_le_bytes());
    buf[72..76].copy_from_slice(&bits.to_le_bytes());
    for nonce in 0u32..1_000_000 {
        buf[76..80].copy_from_slice(&nonce.to_le_bytes());
        let candidate = BytesN::<80>::from_array(env, &buf);
        if validate_proof_of_work(env, &candidate).is_ok() {
            return candidate;
        }
    }
    panic!("failed to mine a valid test header in 1,000,000 attempts - bits too hard for a unit test");
}

fn mine_valid_header(
    env: &Env,
    prev_hash: &[u8; 32],
    merkle_root: &[u8; 32],
    time: u32,
) -> BytesN<80> {
    mine_header(env, EASY_TEST_BITS, prev_hash, merkle_root, time)
}

/// Mines a contiguous chain of easy headers starting after `prev`, one per
/// entry in `roots`, with times `t0`, `t0 + 1`, ... Returns the headers.
fn mine_chain(env: &Env, prev: &[u8; 32], roots: &[[u8; 32]], t0: u32) -> std::vec::Vec<BytesN<80>> {
    let mut out = std::vec::Vec::new();
    let mut prev_hash = *prev;
    for (i, root) in roots.iter().enumerate() {
        let h = mine_valid_header(env, &prev_hash, root, t0 + i as u32);
        prev_hash = hash_header(env, &h).to_array();
        out.push(h);
    }
    out
}

fn to_sdk_headers(env: &Env, headers: &[BytesN<80>]) -> Vec<BytesN<80>> {
    let mut v: Vec<BytesN<80>> = Vec::new(env);
    for h in headers {
        v.push_back(h.clone());
    }
    v
}

/// Computes SHA256d over a byte slice, returning a `[u8; 32]`.
fn sha256d_bytes(env: &Env, data: &[u8]) -> [u8; 32] {
    let b = Bytes::from_slice(env, data);
    sha256d(env, &b).to_array()
}

/// A transaction with the shape of a coinbase (one input, null previous
/// outpoint), 61 bytes, distinct per `tag`.
fn coinbase_tx(tag: u8) -> std::vec::Vec<u8> {
    let mut v = std::vec![0x01u8, 0x00, 0x00, 0x00, 0x01];
    v.extend_from_slice(&[0u8; 32]);
    v.extend_from_slice(&[0xff; 4]);
    v.extend_from_slice(&[0x01, tag]);
    v.extend_from_slice(&[0xff; 4]);
    v.push(0x01);
    v.extend_from_slice(&[0u8; 8]);
    v.push(0x00);
    v.extend_from_slice(&[0u8; 4]);
    v
}

/// The raw transactions of a mined test block: a coinbase, then
/// `tx_count - 1` distinct transactions.
fn block_txs(tx_count: usize) -> std::vec::Vec<std::vec::Vec<u8>> {
    (0..tx_count)
        .map(|i| {
            if i == 0 {
                return coinbase_tx(0);
            }
            let mut v = std::vec![0x01u8, 0x00, 0x00, 0x00]; // version = 1 LE
            v.extend_from_slice(&[i as u8; 8]);
            v
        })
        .collect()
}

/// A transaction that is not a coinbase, 12 bytes, distinct per `tag`.
fn payment_tx(tag: u8) -> std::vec::Vec<u8> {
    let mut v = std::vec![0x02u8, 0x00, 0x00, 0x00];
    v.extend_from_slice(&[tag; 8]);
    v
}

/// The Merkle root of a two-transaction block: `coinbase_tx(0)`, then
/// `payment` at index 1.
fn payment_root(env: &Env, payment: &[u8]) -> [u8; 32] {
    let txids = [sha256d_bytes(env, &coinbase_tx(0)), sha256d_bytes(env, payment)];
    compute_merkle_root(env, &txids)
}

/// Constructs a Bitcoin Merkle root over `txids`.
///
/// Duplicates the last node at each level when the count is odd, matching
/// Bitcoin's Merkle tree construction exactly.
fn compute_merkle_root(env: &Env, txids: &[[u8; 32]]) -> [u8; 32] {
    assert!(!txids.is_empty());
    let mut level: std::vec::Vec<[u8; 32]> = txids.to_vec();
    while level.len() > 1 {
        let mut next = std::vec::Vec::new();
        let mut i = 0;
        while i < level.len() {
            let left = level[i];
            let right = if i + 1 < level.len() { level[i + 1] } else { level[i] };
            let l = BytesN::<32>::from_array(env, &left);
            let r = BytesN::<32>::from_array(env, &right);
            next.push(hash_merkle_pair(env, &l, &r).to_array());
            i += 2;
        }
        level = next;
    }
    level[0]
}

/// Returns the Merkle inclusion proof (sibling hashes, leaf → root) for
/// the transaction at `tx_index` in a block whose transactions are `txids`.
fn compute_merkle_proof(
    env: &Env,
    txids: &[[u8; 32]],
    tx_index: usize,
) -> std::vec::Vec<[u8; 32]> {
    let mut proof = std::vec::Vec::new();
    let mut level: std::vec::Vec<[u8; 32]> = txids.to_vec();
    let mut idx = tx_index;
    while level.len() > 1 {
        let sibling_idx = if idx % 2 == 0 {
            if idx + 1 < level.len() { idx + 1 } else { idx } // duplicate for odd level
        } else {
            idx - 1
        };
        proof.push(level[sibling_idx]);
        // Build parent level.
        let mut next = std::vec::Vec::new();
        let mut i = 0;
        while i < level.len() {
            let left = level[i];
            let right = if i + 1 < level.len() { level[i + 1] } else { level[i] };
            let l = BytesN::<32>::from_array(env, &left);
            let r = BytesN::<32>::from_array(env, &right);
            next.push(hash_merkle_pair(env, &l, &r).to_array());
            i += 2;
        }
        idx /= 2;
        level = next;
    }
    proof
}

/// Converts a `std::vec::Vec<[u8; 32]>` into a Soroban `Vec<BytesN<32>>`.
fn to_sdk_proof(env: &Env, proof: &[[u8; 32]]) -> Vec<BytesN<32>> {
    let mut v: Vec<BytesN<32>> = Vec::new(env);
    for h in proof {
        v.push_back(BytesN::<32>::from_array(env, h));
    }
    v
}

/// A light client initialized on the easy test network and anchored to a
/// checkpoint at `CP_HEIGHT` (or a custom one, see `new_light_at`).
struct Light<'a> {
    client: BitcoinSpvContractClient<'a>,
    admin: Address,
}

fn new_light_at<'a>(
    env: &'a Env,
    cp_height: u32,
    cp_bits: u32,
    cp_time: u32,
    cp_period_start: u32,
) -> Light<'a> {
    env.mock_all_auths();
    env.ledger().set_timestamp(LEDGER_NOW);

    let admin = Address::generate(env);
    let id = env.register(BitcoinSpvContract, (admin.clone(), EASY_TEST_BITS, MAINNET_TTL, MAINNET_TTL));
    let client = BitcoinSpvContractClient::new(env, &id);
    client.set_checkpoint(
        &admin,
        &cp_height,
        &BytesN::<32>::from_array(env, &CP_HASH),
        &cp_bits,
        &cp_time,
        &cp_period_start,
    );
    Light { client, admin }
}

fn new_light(env: &Env) -> Light<'_> {
    new_light_at(env, CP_HEIGHT, EASY_TEST_BITS, T0, T0)
}

/// A registered client with no checkpoint yet - for tests exercising the
/// pre-checkpoint error paths.
fn new_client(env: &Env) -> (BitcoinSpvContractClient<'_>, Address) {
    env.ledger().set_timestamp(LEDGER_NOW);
    let admin = Address::generate(env);
    let id = env.register(BitcoinSpvContract, (admin.clone(), EASY_TEST_BITS, MAINNET_TTL, MAINNET_TTL));
    (BitcoinSpvContractClient::new(env, &id), admin)
}

/// Builds a self-consistent scenario on a fresh light client - a block with
/// `tx_count` transactions plus `extra_headers` blocks on top - submits the
/// headers, then runs `verify_transaction` for the tx at `tx_index`.
fn run_full_verification(
    env: &Env,
    tx_count: usize,
    tx_index: usize,
    extra_headers: u32,
    min_confirmations: u32,
) -> Result<SpvVerificationResult, SPVError> {
    let light = new_light(env);

    let raw_txs = block_txs(tx_count);
    let txids: std::vec::Vec<[u8; 32]> =
        raw_txs.iter().map(|tx| sha256d_bytes(env, tx)).collect();
    let merkle_root = compute_merkle_root(env, &txids);
    let merkle_proof = compute_merkle_proof(env, &txids, tx_index);

    let mut roots = std::vec![merkle_root];
    for k in 0..extra_headers {
        roots.push([k as u8 + 1; 32]);
    }
    let headers = mine_chain(env, &CP_HASH, &roots, T0 + 1);
    for c in headers.chunks(16) {
        light.client.submit_headers(&to_sdk_headers(env, c));
    }

    let block_hash = hash_header(env, &headers[0]);
    let coinbase_proof = to_sdk_proof(env, &compute_merkle_proof(env, &txids, 0));
    light.client.register_block_depth(&block_hash, &Bytes::from_slice(env, &raw_txs[0]), &coinbase_proof);
    let raw_tx_sdk = Bytes::from_slice(env, &raw_txs[tx_index]);
    let proof_sdk = to_sdk_proof(env, &merkle_proof);

    // SDK 26: try_* returns Result<Result<T, ConversionError>, Result<E, InvokeError>>.
    // Flatten to Result<T, E>, panicking on unexpected invocation errors.
    match light.client.try_verify_transaction(
        &block_hash,
        &proof_sdk,
        &(tx_index as u32),
        &raw_tx_sdk,
        &min_confirmations,
    ) {
        Ok(Ok(result)) => Ok(result),
        Err(Ok(err)) => Err(err),
        Ok(Err(e)) => panic!("unexpected conversion error: {:?}", e),
        Err(Err(_)) => panic!("unexpected invocation error"),
    }
}

// ══════════════════════════════════════════════════════════════════════════════
// Crypto primitive tests
// ══════════════════════════════════════════════════════════════════════════════

/// SHA256d("") must match the well-known double-SHA256 of the empty string.
#[test]
fn sha256d_empty_string_known_vector() {
    let env = Env::default();
    // SHA256("") = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
    // SHA256d("") = SHA256 of the above
    let expected = hex32("5df6e0e2761359d30a8275058e299fcc0381534545f55cf43e41983f5d4c9456");
    assert_eq!(sha256d_bytes(&env, b""), expected);
}

/// SHA256d("hello") must match a precomputed known value.
#[test]
fn sha256d_hello_known_vector() {
    let env = Env::default();
    // SHA256("hello") = 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824
    // SHA256d("hello") = 9595c9df90075148eb06860365df33584b75bff782a510c6cd4883a419833d50
    let expected = hex32("9595c9df90075148eb06860365df33584b75bff782a510c6cd4883a419833d50");
    assert_eq!(sha256d_bytes(&env, b"hello"), expected);
}

/// hash_merkle_pair must be order-sensitive: (a,b) ≠ (b,a) for distinct inputs.
#[test]
fn hash_merkle_pair_order_matters() {
    let env = Env::default();
    let a = BytesN::<32>::from_array(&env, &[0x11u8; 32]);
    let b = BytesN::<32>::from_array(&env, &[0x22u8; 32]);
    assert_ne!(
        hash_merkle_pair(&env, &a, &b),
        hash_merkle_pair(&env, &b, &a),
    );
}

// ══════════════════════════════════════════════════════════════════════════════
// Merkle proof unit tests
// ══════════════════════════════════════════════════════════════════════════════

/// Single-transaction block: empty proof passes when txid == merkle_root.
#[test]
fn merkle_single_tx_empty_proof() {
    let env = Env::default();
    let txid_arr = sha256d_bytes(&env, b"genesis_coinbase");
    let txid = BytesN::<32>::from_array(&env, &txid_arr);
    let proof: Vec<BytesN<32>> = Vec::new(&env);

    verify_merkle_inclusion(&env, &txid, 0, &proof, &txid)
        .expect("single-tx: txid == root with empty proof must succeed");
}

/// Two transactions: left leaf (index 0).
#[test]
fn merkle_two_tx_left_leaf() {
    let env = Env::default();
    let txids = [sha256d_bytes(&env, b"tx0"), sha256d_bytes(&env, b"tx1")];
    let root = compute_merkle_root(&env, &txids);
    let proof = compute_merkle_proof(&env, &txids, 0);

    verify_merkle_inclusion(
        &env,
        &BytesN::from_array(&env, &txids[0]),
        0,
        &to_sdk_proof(&env, &proof),
        &BytesN::from_array(&env, &root),
    )
    .expect("left leaf in 2-tx block must verify");
}

/// Two transactions: right leaf (index 1).
#[test]
fn merkle_two_tx_right_leaf() {
    let env = Env::default();
    let txids = [sha256d_bytes(&env, b"tx0"), sha256d_bytes(&env, b"tx1")];
    let root = compute_merkle_root(&env, &txids);
    let proof = compute_merkle_proof(&env, &txids, 1);

    verify_merkle_inclusion(
        &env,
        &BytesN::from_array(&env, &txids[1]),
        1,
        &to_sdk_proof(&env, &proof),
        &BytesN::from_array(&env, &root),
    )
    .expect("right leaf in 2-tx block must verify");
}

/// Four transactions: all four positions must verify independently.
#[test]
fn merkle_four_tx_all_positions() {
    let env = Env::default();
    let raw: [&[u8]; 4] = [b"tx_a", b"tx_b", b"tx_c", b"tx_d"];
    let txids: [[u8; 32]; 4] = core::array::from_fn(|i| sha256d_bytes(&env, raw[i]));
    let root = compute_merkle_root(&env, &txids);
    let root_sdk = BytesN::<32>::from_array(&env, &root);

    for i in 0..4usize {
        let proof = compute_merkle_proof(&env, &txids, i);
        verify_merkle_inclusion(
            &env,
            &BytesN::from_array(&env, &txids[i]),
            i as u32,
            &to_sdk_proof(&env, &proof),
            &root_sdk,
        )
        .unwrap_or_else(|e| panic!("index {} failed: {:?}", i, e));
    }
}

/// Eight transactions (odd count at parent level → duplication): all must verify.
#[test]
fn merkle_seven_tx_odd_count() {
    let env = Env::default();
    let txids: [[u8; 32]; 7] =
        core::array::from_fn(|i| sha256d_bytes(&env, &[i as u8; 4]));
    let root = compute_merkle_root(&env, &txids);
    let root_sdk = BytesN::<32>::from_array(&env, &root);

    for i in 0..7usize {
        let proof = compute_merkle_proof(&env, &txids, i);
        verify_merkle_inclusion(
            &env,
            &BytesN::from_array(&env, &txids[i]),
            i as u32,
            &to_sdk_proof(&env, &proof),
            &root_sdk,
        )
        .unwrap_or_else(|e| panic!("7-tx index {} failed: {:?}", i, e));
    }
}

/// Tampered txid must return MerkleProofInvalid.
#[test]
fn merkle_wrong_txid_rejected() {
    let env = Env::default();
    let txids = [sha256d_bytes(&env, b"tx0"), sha256d_bytes(&env, b"tx1")];
    let root = compute_merkle_root(&env, &txids);
    let proof = compute_merkle_proof(&env, &txids, 0);

    let mut bad = txids[0];
    bad[7] ^= 0xff;

    let result = verify_merkle_inclusion(
        &env,
        &BytesN::from_array(&env, &bad),
        0,
        &to_sdk_proof(&env, &proof),
        &BytesN::from_array(&env, &root),
    );
    assert_eq!(result, Err(SPVError::MerkleProofInvalid));
}

/// Wrong tx_index (correct txid, wrong path) must return MerkleProofInvalid.
#[test]
fn merkle_wrong_index_rejected() {
    let env = Env::default();
    let txids = [sha256d_bytes(&env, b"tx0"), sha256d_bytes(&env, b"tx1")];
    let root = compute_merkle_root(&env, &txids);
    // Proof is correct for index 0, but we pass index 1.
    let proof = compute_merkle_proof(&env, &txids, 0);

    let result = verify_merkle_inclusion(
        &env,
        &BytesN::from_array(&env, &txids[0]),
        1,
        &to_sdk_proof(&env, &proof),
        &BytesN::from_array(&env, &root),
    );
    assert_eq!(result, Err(SPVError::MerkleProofInvalid));
}

// ══════════════════════════════════════════════════════════════════════════════
// Proof-of-work / difficulty tests
// ══════════════════════════════════════════════════════════════════════════════

/// The genuine Bitcoin mainnet genesis block header, fetched independently
/// from Blockstream's Esplora API (`GET /block/<hash>/header`) rather than
/// transcribed from memory - a single transposed byte here would silently
/// produce a wrong-but-passing test. Cross-checked field-by-field against
/// well-known genesis facts (version=1, time=1231006505, bits=0x1d00ffff,
/// nonce=2083236893) before use.
const GENESIS_HEADER: [u8; 80] = [
    0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x3b, 0xa3, 0xed, 0xfd, 0x7a, 0x7b, 0x12, 0xb2, 0x7a,
    0xc7, 0x2c, 0x3e, 0x67, 0x76, 0x8f, 0x61, 0x7f, 0xc8, 0x1b, 0xc3, 0x88, 0x8a, 0x51, 0x32,
    0x3a, 0x9f, 0xb8, 0xaa, 0x4b, 0x1e, 0x5e, 0x4a, 0x29, 0xab, 0x5f, 0x49, 0xff, 0xff, 0x00,
    0x1d, 0x1d, 0xac, 0x2b, 0x7c,
];

/// SHA256d of `GENESIS_HEADER`, in internal (little-endian-integer) byte
/// order - i.e. what `hash_header` must return. Independently cross-checked:
/// reversing this and hex-encoding it reproduces the famous display-order
/// genesis hash `000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f`.
const GENESIS_HASH: [u8; 32] = [
    0x6f, 0xe2, 0x8c, 0x0a, 0xb6, 0xf1, 0xb3, 0x72, 0xc1, 0xa6, 0xa2, 0x46, 0xae, 0x63, 0xf7,
    0x4f, 0x93, 0x1e, 0x83, 0x65, 0xe1, 0x5a, 0x08, 0x9c, 0x68, 0xd6, 0x19, 0x00, 0x00, 0x00,
    0x00, 0x00,
];

/// Strongest available correctness proof for PoW validation: real mainnet data,
/// not a synthetic fixture. The real genesis header must pass PoW validation,
/// and `hash_header` must reproduce the well-known genesis hash exactly.
#[test]
fn header_genesis_block_known_vector() {
    let env = Env::default();
    let h = BytesN::<80>::from_array(&env, &GENESIS_HEADER);
    let expected_hash = BytesN::<32>::from_array(&env, &GENESIS_HASH);

    assert_eq!(hash_header(&env, &h), expected_hash);
    validate_proof_of_work(&env, &h).expect("real genesis header must satisfy its own PoW");
}

/// bits=0x1d00ffff (genesis) must decode to the well-known genesis target.
/// The expected value is a hardcoded literal, not re-derived via the same
/// shift `bits_to_target` performs, so this test isn't circular.
#[test]
fn bits_to_target_genesis_known_vector() {
    let env = Env::default();
    let target = bits_to_target(&env, 0x1d00ffff).expect("genesis bits must decode");
    let expected_be: [u8; 32] = [
        0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00,
    ];
    let expected = U256::from_be_bytes(&env, &Bytes::from_array(&env, &expected_be));
    assert_eq!(target, expected);
}

/// A `bits` value with the sign bit set and a nonzero mantissa encodes a
/// negative target, which Bitcoin consensus rules reject outright.
#[test]
fn bits_to_target_rejects_negative_sign_bit() {
    let env = Env::default();
    assert_eq!(
        bits_to_target(&env, 0x0092_3456),
        Err(SPVError::InvalidDifficultyBits)
    );
}

/// A `bits` value whose exponent/mantissa combination overflows 256 bits
/// must be rejected, not silently miscomputed.
#[test]
fn bits_to_target_rejects_overflow() {
    let env = Env::default();
    assert_eq!(
        bits_to_target(&env, 0xff12_3456),
        Err(SPVError::InvalidDifficultyBits)
    );
}

/// A zero mantissa yields a zero target regardless of exponent - inherited
/// Bitcoin Core behavior. No hash can ever be less than zero, so this is
/// correctly rejected downstream by `InsufficientProofOfWork`, not treated
/// as malformed input here. This test documents that this is intentional,
/// so a future reader doesn't "fix" it into an eager rejection.
#[test]
fn bits_to_target_zero_mantissa_yields_zero_target() {
    let env = Env::default();
    let target = bits_to_target(&env, 0x2000_0000).expect("zero mantissa is not malformed");
    assert_eq!(target, U256::from_u32(&env, 0));
}

/// exponent <= 3 shifts the mantissa right instead of left.
#[test]
fn bits_to_target_exponent_le_3_shifts_right() {
    let env = Env::default();
    // exponent == 3: target equals the mantissa exactly (no shift).
    let target_eq = bits_to_target(&env, 0x0300_00ff).expect("valid bits");
    assert_eq!(target_eq, U256::from_u32(&env, 0xff));

    // exponent == 2: mantissa >> 8.
    let target_shr = bits_to_target(&env, 0x0200_ff00).expect("valid bits");
    assert_eq!(target_shr, U256::from_u32(&env, 0xff));
}

/// `hash_as_u256` must equal `U256::from_be_bytes` of the conventional,
/// display-order hex string of the same hash - verified against the real
/// genesis hash, sourced independently above (not re-derived from
/// `hash_header`, so this pins the byte-order convention itself).
#[test]
fn hash_as_u256_matches_display_order_known_vector() {
    let env = Env::default();
    let internal_order_hash = BytesN::<32>::from_array(&env, &GENESIS_HASH);
    let display_hex_bytes = {
        let mut reversed = GENESIS_HASH;
        reversed.reverse();
        reversed
    };
    let expected =
        U256::from_be_bytes(&env, &Bytes::from_array(&env, &display_hex_bytes));
    assert_eq!(hash_as_u256(&env, &internal_order_hash), expected);
}

// ══════════════════════════════════════════════════════════════════════════════
// Full verify_transaction integration tests
// ══════════════════════════════════════════════════════════════════════════════

/// A single-transaction block: its only transaction is the coinbase, proven
/// with an empty branch once the block has 100 confirmations.
#[test]
fn full_verify_single_tx_block() {
    let env = Env::default();
    let result = run_full_verification(&env, 1, 0, 99, 1).expect("single-tx, 100 confirmations must succeed");
    assert_eq!(result.confirmations, 100);
    assert_eq!(run_full_verification(&env, 1, 0, 98, 1), Err(SPVError::CoinbaseImmature));
}

/// Asserts that the transaction at `idx` passes the Merkle check. Index 0 is
/// the coinbase, refused below 100 confirmations only after its branch
/// folds to the root, so `CoinbaseImmature` proves its inclusion too.
fn assert_included(result: Result<SpvVerificationResult, SPVError>, idx: usize, what: &str) {
    match (idx, result) {
        (0, Err(SPVError::CoinbaseImmature)) | (1.., Ok(_)) => {}
        (_, other) => panic!("{what} index {idx} must verify, got {other:?}"),
    }
}

#[test]
fn full_verify_two_tx_block_both_indices() {
    let env = Env::default();
    for idx in 0..2 {
        assert_included(run_full_verification(&env, 2, idx, 0, 1), idx, "2-tx block");
    }
}

/// A coinbase is not settled value until it is 100 blocks deep, whatever
/// `min_confirmations` the caller asks for.
#[test]
fn coinbase_at_99_confirmations_is_refused() {
    let env = Env::default();
    assert_eq!(run_full_verification(&env, 2, 0, 98, 1), Err(SPVError::CoinbaseImmature));
    assert_eq!(run_full_verification(&env, 2, 0, 98, 99), Err(SPVError::CoinbaseImmature));
}

#[test]
fn coinbase_at_100_confirmations_is_accepted() {
    let env = Env::default();
    let result = run_full_verification(&env, 2, 0, 99, 1).expect("a coinbase 100 blocks deep is accepted");
    assert_eq!(result.confirmations, 100);
    assert_eq!(result.txid.to_array(), sha256d_bytes(&env, &coinbase_tx(0)));
}

#[test]
fn non_coinbase_at_index_1_is_unchanged() {
    let env = Env::default();
    let result = run_full_verification(&env, 2, 1, 0, 1).expect("index 1 needs only min_confirmations");
    assert_eq!(result.confirmations, 1);
    assert_eq!(run_full_verification(&env, 2, 1, 98, 1).unwrap().confirmations, 99);
}

#[test]
fn full_verify_four_tx_block_six_confirmations() {
    let env = Env::default();
    let result = run_full_verification(&env, 4, 2, 5, 6)
        .expect("4-tx block index 2, 6 confirmations must succeed");
    assert_eq!(result.confirmations, 6);
}

#[test]
fn full_verify_eight_tx_block_all_indices() {
    let env = Env::default();
    for idx in 0..8usize {
        assert_included(run_full_verification(&env, 8, idx, 2, 3), idx, "8-tx block");
    }
}

#[test]
fn full_verify_seven_tx_block_odd_count() {
    let env = Env::default();
    for idx in 0..7usize {
        assert_included(run_full_verification(&env, 7, idx, 0, 1), idx, "7-tx (odd) block");
    }
}

// ══════════════════════════════════════════════════════════════════════════════
// submit_headers: what the light client refuses to store
// ══════════════════════════════════════════════════════════════════════════════

/// A header with a deliberately impossible target (target = 1) must be
/// rejected with `InsufficientProofOfWork`. No mining is needed: the chance
/// of an unmined nonce satisfying `hash < 1` is `~2^-256`.
#[test]
fn submit_headers_rejects_insufficient_pow() {
    let env = Env::default();
    let light = new_light(&env);

    let mut buf = [0u8; 80];
    buf[0..4].copy_from_slice(&1i32.to_le_bytes());
    buf[4..36].copy_from_slice(&CP_HASH);
    buf[72..76].copy_from_slice(&0x0300_0001u32.to_le_bytes()); // target = 1
    let header = BytesN::<80>::from_array(&env, &buf);

    assert_eq!(
        light.client.try_submit_headers(&to_sdk_headers(&env, &[header])),
        Err(Ok(SPVError::InsufficientProofOfWork)),
    );
}

/// A header whose `bits` field overflows must be rejected with
/// `InvalidDifficultyBits`.
#[test]
fn submit_headers_rejects_malformed_bits() {
    let env = Env::default();
    let light = new_light(&env);

    let mut buf = [0u8; 80];
    buf[0..4].copy_from_slice(&1i32.to_le_bytes());
    buf[4..36].copy_from_slice(&CP_HASH);
    buf[72..76].copy_from_slice(&0xff12_3456u32.to_le_bytes()); // overflowing exponent
    let header = BytesN::<80>::from_array(&env, &buf);

    assert_eq!(
        light.client.try_submit_headers(&to_sdk_headers(&env, &[header])),
        Err(Ok(SPVError::InvalidDifficultyBits)),
    );
}

/// Regression for the fabricated-chain advisories: a chain a caller mined
/// privately, which never touched the checkpoint, must be rejected outright,
/// and the fake transaction inside it must not be provable.
#[test]
fn submit_headers_rejects_fabricated_chain_not_anchored_to_checkpoint() {
    let env = Env::default();
    let light = new_light(&env);

    let fake_tx = [0x11u8; 40];
    let root = sha256d_bytes(&env, &fake_tx);
    let roots = [root, [1u8; 32], [2u8; 32], [3u8; 32], [4u8; 32], [5u8; 32]];
    let fabricated = mine_chain(&env, &[0u8; 32], &roots, T0 + 1);

    assert_eq!(
        light.client.try_submit_headers(&to_sdk_headers(&env, &fabricated)),
        Err(Ok(SPVError::UnknownParent)),
    );

    let block_hash = hash_header(&env, &fabricated[0]);
    assert_eq!(
        light.client.try_verify_transaction(
            &block_hash,
            &Vec::new(&env),
            &0,
            &Bytes::from_slice(&env, &fake_tx),
            &1,
        ),
        Err(Ok(SPVError::HeaderNotFound)),
    );
}

/// The attack the old 64x "difficulty band" allowed: extending a real stored
/// header with easier-than-real difficulty. Exact difficulty rules reject it.
#[test]
fn submit_headers_rejects_easier_difficulty_than_parent() {
    let env = Env::default();
    let light = new_light_at(&env, CP_HEIGHT, 0x2007_ffff, T0, T0);

    let header = mine_header(&env, EASY_TEST_BITS, &CP_HASH, &[1u8; 32], T0 + 1);
    assert_eq!(
        light.client.try_submit_headers(&to_sdk_headers(&env, &[header])),
        Err(Ok(SPVError::UnexpectedDifficulty)),
    );
}

#[test]
fn submit_headers_rejects_timestamp_too_far_in_future() {
    let env = Env::default();
    let light = new_light(&env);

    let too_late = LEDGER_NOW as u32 + 7_201;
    let header = mine_valid_header(&env, &CP_HASH, &[1u8; 32], too_late);
    assert_eq!(
        light.client.try_submit_headers(&to_sdk_headers(&env, &[header])),
        Err(Ok(SPVError::TimestampTooFarInFuture)),
    );
}

#[test]
fn submit_headers_rejects_empty_and_oversized_batches() {
    let env = Env::default();
    let light = new_light(&env);

    assert_eq!(
        light.client.try_submit_headers(&Vec::new(&env)),
        Err(Ok(SPVError::NoHeaders)),
    );

    let roots: std::vec::Vec<[u8; 32]> = (0..17u8).map(|i| [i; 32]).collect();
    let headers = mine_chain(&env, &CP_HASH, &roots, T0 + 1);
    assert_eq!(
        light.client.try_submit_headers(&to_sdk_headers(&env, &headers)),
        Err(Ok(SPVError::TooManyHeaders)),
    );
}

#[test]
fn submit_headers_is_idempotent() {
    let env = Env::default();
    let light = new_light(&env);

    let headers = mine_chain(&env, &CP_HASH, &[[1u8; 32], [2u8; 32]], T0 + 1);
    let sdk = to_sdk_headers(&env, &headers);

    assert_eq!(light.client.submit_headers(&sdk), CP_HEIGHT + 2);
    assert_eq!(light.client.submit_headers(&sdk), CP_HEIGHT + 2);
}

/// A run of headers can be split across calls as long as each call continues
/// from something already stored.
#[test]
fn submit_headers_accepts_a_chain_across_multiple_calls() {
    let env = Env::default();
    let light = new_light(&env);

    let headers = mine_chain(&env, &CP_HASH, &[[1u8; 32], [2u8; 32], [3u8; 32]], T0 + 1);
    assert_eq!(light.client.submit_headers(&to_sdk_headers(&env, &headers[0..2])), CP_HEIGHT + 2);
    assert_eq!(light.client.submit_headers(&to_sdk_headers(&env, &headers[2..3])), CP_HEIGHT + 3);

    let tip = light.client.get_best_tip().expect("best tip");
    assert_eq!(tip.height, CP_HEIGHT + 3);
    assert_eq!(tip.hash, hash_header(&env, &headers[2]));
}

// ══════════════════════════════════════════════════════════════════════════════
// Fork choice
// ══════════════════════════════════════════════════════════════════════════════

/// A heavier fork takes over the best chain; a transaction that was only in
/// the orphaned branch stops being provable.
#[test]
fn heavier_fork_replaces_best_chain_and_orphans_old_block() {
    let env = Env::default();
    let light = new_light(&env);

    let raw_a = payment_tx(0xaa);
    let raw_b = payment_tx(0xbb);
    let root_a = payment_root(&env, &raw_a);
    let root_b = payment_root(&env, &raw_b);

    let chain_a = mine_chain(&env, &CP_HASH, &[root_a, [0xa1u8; 32]], T0 + 1);
    let chain_b = mine_chain(&env, &CP_HASH, &[root_b, [0xb1u8; 32], [0xb2u8; 32]], T0 + 100);

    light.client.submit_headers(&to_sdk_headers(&env, &chain_a));
    let a_block = hash_header(&env, &chain_a[0]);
    verify_payment(&env, &light, &a_block, &raw_a).expect("A's block is provable");

    // Equal work does not displace the incumbent.
    assert_eq!(
        light.client.submit_headers(&to_sdk_headers(&env, &chain_b[0..2])),
        CP_HEIGHT + 2
    );
    assert_eq!(light.client.get_best_tip().unwrap().hash, hash_header(&env, &chain_a[1]));

    // Strictly more work does.
    assert_eq!(
        light.client.submit_headers(&to_sdk_headers(&env, &chain_b[2..3])),
        CP_HEIGHT + 3
    );
    assert_eq!(light.client.get_best_tip().unwrap().hash, hash_header(&env, &chain_b[2]));

    assert_eq!(verify_payment(&env, &light, &a_block, &raw_a), Err(SPVError::NotOnBestChain));
    let b_block = hash_header(&env, &chain_b[0]);
    let result = verify_payment(&env, &light, &b_block, &raw_b).expect("B's block is provable");
    assert_eq!(result.confirmations, 3);
}

// ══════════════════════════════════════════════════════════════════════════════
// Difficulty retargeting (Bitcoin consensus, exact)
// ══════════════════════════════════════════════════════════════════════════════

/// Expected `bits` at a retarget boundary, checked against compact values
/// derived by hand (not by the code under test) at real mainnet scale, where
/// the 256-bit multiplication cannot overflow.
fn boundary_bits(env: &Env, parent_bits: u32, timespan: u32, pow_limit_bits: u32) -> u32 {
    let parent = HeaderEntry {
        prev: BytesN::from_array(env, &[0u8; 32]),
        merkle_root: BytesN::from_array(env, &[0u8; 32]),
        height: 2015,
        bits: parent_bits,
        time: T0 + timespan,
        period_start_time: T0,
        chainwork: U256::from_u32(env, 0),
    };
    let pow_limit = bits_to_target(env, pow_limit_bits).unwrap();
    expected_bits(env, &parent, 2016, &pow_limit).unwrap()
}

/// A period that took exactly two weeks leaves the target unchanged.
#[test]
fn retarget_unchanged_when_period_took_exactly_two_weeks() {
    let env = Env::default();
    assert_eq!(boundary_bits(&env, 0x1d00_ffff, 1_209_600, 0x1d00_ffff), 0x1d00_ffff);
}

/// Half the time halves the target: `0xffff << 208` halved is `0x7fff80 << 200`.
#[test]
fn retarget_halves_target_when_period_took_half_the_time() {
    let env = Env::default();
    assert_eq!(boundary_bits(&env, 0x1d00_ffff, 604_800, 0x1d00_ffff), 0x1c7f_ff80);
}

/// A period that took 10 weeks is clamped to 4 weeks, so the target grows 4x:
/// `0x00ffff << 200` times 4 is `0x03fffc << 200`.
#[test]
fn retarget_clamps_slow_period_to_four_times_easier() {
    let env = Env::default();
    assert_eq!(boundary_bits(&env, 0x1c00_ffff, 6_048_000, 0x1d00_ffff), 0x1c03_fffc);
}

/// A period that took 100 seconds is clamped to a quarter of two weeks, so
/// the target shrinks 4x: `0xffff << 206` is `0x3fffc0 << 200`.
#[test]
fn retarget_clamps_fast_period_to_four_times_harder() {
    let env = Env::default();
    assert_eq!(boundary_bits(&env, 0x1d00_ffff, 100, 0x1d00_ffff), 0x1c3f_ffc0);
}

/// At the limit, a slow period would push the target past it; it is capped.
#[test]
fn retarget_never_exceeds_the_pow_limit() {
    let env = Env::default();
    assert_eq!(boundary_bits(&env, 0x1d00_ffff, 6_048_000, 0x1d00_ffff), 0x1d00_ffff);
}

/// Away from a boundary the parent's `bits` carry over untouched.
#[test]
fn expected_bits_is_the_parents_inside_a_period() {
    let env = Env::default();
    let parent = HeaderEntry {
        prev: BytesN::from_array(&env, &[0u8; 32]),
        merkle_root: BytesN::from_array(&env, &[0u8; 32]),
        height: 1000,
        bits: 0x1d00_ffff,
        time: T0,
        period_start_time: T0,
        chainwork: U256::from_u32(&env, 0),
    };
    let pow_limit = bits_to_target(&env, 0x1d00_ffff).unwrap();
    assert_eq!(expected_bits(&env, &parent, 1001, &pow_limit).unwrap(), 0x1d00_ffff);
}

/// End to end through `submit_headers`: at a boundary a header must carry the
/// retargeted `bits` (here the capped-at-limit value); anything else is
/// rejected.
#[test]
fn submit_headers_enforces_retargeted_bits_at_a_boundary() {
    let env = Env::default();
    let light = new_light_at(&env, 2015, EASY_TEST_BITS, T0 + 6_048_000, T0);
    let t = T0 + 6_048_001;

    let wrong = mine_header(&env, 0x207f_fffe, &CP_HASH, &[1u8; 32], t);
    assert_eq!(
        light.client.try_submit_headers(&to_sdk_headers(&env, &[wrong])),
        Err(Ok(SPVError::UnexpectedDifficulty)),
    );

    let right = mine_header(&env, EASY_TEST_BITS, &CP_HASH, &[1u8; 32], t);
    assert_eq!(light.client.submit_headers(&to_sdk_headers(&env, &[right])), 2016);
}

/// Inside a period the difficulty must not move at all.
#[test]
fn difficulty_must_not_change_inside_a_period() {
    let env = Env::default();
    let light = new_light(&env);

    let harder = mine_header(&env, 0x207f_fffe, &CP_HASH, &[1u8; 32], T0 + 1);
    assert_eq!(
        light.client.try_submit_headers(&to_sdk_headers(&env, &[harder])),
        Err(Ok(SPVError::UnexpectedDifficulty)),
    );
}

#[test]
fn target_to_bits_round_trips_genesis() {
    let env = Env::default();
    let target = bits_to_target(&env, 0x1d00_ffff).unwrap();
    assert_eq!(target_to_bits(&target), 0x1d00_ffff);
}

/// A mantissa whose top bit would read as a sign bit must be shifted down
/// and the exponent bumped: 0x80 encodes as 0x02008000, not 0x01800000.
#[test]
fn target_to_bits_avoids_the_sign_bit() {
    let env = Env::default();
    assert_eq!(target_to_bits(&U256::from_u32(&env, 0x80)), 0x0200_8000);
}

/// Difficulty-1 work is 4295032833 = 0x100010001 (well-known chainwork of one
/// difficulty-1 block).
#[test]
fn work_from_target_matches_difficulty_one() {
    let env = Env::default();
    let target = bits_to_target(&env, 0x1d00_ffff).unwrap();
    assert_eq!(
        work_from_target(&env, &target),
        U256::from_u128(&env, 0x1_0001_0001)
    );
}

// ══════════════════════════════════════════════════════════════════════════════
// Error path tests via the contract client
// ══════════════════════════════════════════════════════════════════════════════

/// Submits one block whose Merkle root is `root`; returns its hash.
fn submit_single_block(env: &Env, light: &Light<'_>, root: [u8; 32]) -> BytesN<32> {
    let headers = mine_chain(env, &CP_HASH, &[root], T0 + 1);
    light.client.submit_headers(&to_sdk_headers(env, &headers));
    hash_header(env, &headers[0])
}

#[test]
fn error_zero_min_confirmations() {
    let env = Env::default();
    let light = new_light(&env);
    let raw_tx = Bytes::from_slice(&env, b"tx");

    assert_eq!(
        light.client.try_verify_transaction(
            &BytesN::<32>::from_array(&env, &[0u8; 32]),
            &Vec::new(&env),
            &0,
            &raw_tx,
            &0
        ),
        Err(Ok(SPVError::ZeroMinConfirmations)),
    );
}

#[test]
fn error_insufficient_confirmations() {
    let env = Env::default();
    let light = new_light(&env);
    let raw_tx = b"btc_tx";
    let block_hash = submit_single_block(&env, &light, sha256d_bytes(&env, raw_tx));

    // 1 confirmation exists, but 6 are required.
    assert_eq!(
        light.client.try_verify_transaction(
            &block_hash,
            &Vec::new(&env),
            &0,
            &Bytes::from_slice(&env, raw_tx),
            &6
        ),
        Err(Ok(SPVError::InsufficientConfirmations)),
    );
}

#[test]
fn error_empty_transaction() {
    let env = Env::default();
    let light = new_light(&env);

    assert_eq!(
        light.client.try_verify_transaction(
            &BytesN::<32>::from_array(&env, &[0u8; 32]),
            &Vec::new(&env),
            &0,
            &Bytes::new(&env),
            &1
        ),
        Err(Ok(SPVError::EmptyTransaction)),
    );
}

#[test]
fn error_merkle_proof_invalid() {
    let env = Env::default();
    let light = new_light(&env);
    // The block's Merkle root is its coinbase's txid, not SHA256d(raw_tx).
    let coinbase = coinbase_tx(0xab);
    let block_hash = submit_single_block(&env, &light, sha256d_bytes(&env, &coinbase));
    light.client.register_block_depth(&block_hash, &Bytes::from_slice(&env, &coinbase), &Vec::new(&env));

    assert_eq!(
        light.client.try_verify_transaction(
            &block_hash,
            &Vec::new(&env),
            &0,
            &Bytes::from_slice(&env, b"some_bitcoin_transaction"),
            &1
        ),
        Err(Ok(SPVError::MerkleProofInvalid)),
    );
}

#[test]
fn error_header_not_found() {
    let env = Env::default();
    let light = new_light(&env);

    assert_eq!(
        light.client.try_verify_transaction(
            &BytesN::<32>::from_array(&env, &[0x42u8; 32]),
            &Vec::new(&env),
            &0,
            &Bytes::from_slice(&env, b"tx"),
            &1
        ),
        Err(Ok(SPVError::HeaderNotFound)),
    );
}

#[test]
fn error_block_not_after_checkpoint() {
    let env = Env::default();
    let light = new_light(&env);

    assert_eq!(
        light.client.try_verify_transaction(
            &BytesN::<32>::from_array(&env, &CP_HASH),
            &Vec::new(&env),
            &0,
            &Bytes::from_slice(&env, b"tx"),
            &1
        ),
        Err(Ok(SPVError::BlockNotAfterCheckpoint)),
    );
}

/// Regression for the inner-node forgery: the 64-byte preimage of a real
/// Merkle inner node must never be accepted as a transaction, even when the
/// header chain is genuine.
#[test]
fn error_64_byte_raw_tx_rejected_as_merkle_inner_node() {
    let env = Env::default();
    let light = new_light(&env);

    let inner_node_preimage = [0x5au8; 64];
    let fake_txid = sha256d_bytes(&env, &inner_node_preimage);
    let block_hash = submit_single_block(&env, &light, fake_txid);

    assert_eq!(
        light.client.try_verify_transaction(
            &block_hash,
            &Vec::new(&env),
            &0,
            &Bytes::from_slice(&env, &inner_node_preimage),
            &1
        ),
        Err(Ok(SPVError::AmbiguousTransactionLength)),
    );
}

// ══════════════════════════════════════════════════════════════════════════════
// Invariant tests
// ══════════════════════════════════════════════════════════════════════════════

/// `result.confirmations` is the block's real depth under the best tip.
#[test]
fn confirmations_equals_depth_under_best_tip() {
    let env = Env::default();
    for extra in [0u32, 1, 5, 11] {
        let result = run_full_verification(&env, 2, 1, extra, 1).expect("should succeed");
        assert_eq!(result.confirmations, 1 + extra, "extra={}", extra);
    }
}

/// `result.block_hash` must equal the hash of the header that holds the tx.
#[test]
fn block_hash_equals_hash_of_containing_header() {
    let env = Env::default();

    let raw_txs = block_txs(2);
    let txids: std::vec::Vec<[u8; 32]> =
        raw_txs.iter().map(|tx| sha256d_bytes(&env, tx)).collect();
    let root = compute_merkle_root(&env, &txids);
    // mine_chain is deterministic for identical inputs, so this reproduces
    // exactly the block header built inside run_full_verification.
    let h0 = mine_chain(&env, &CP_HASH, &[root], T0 + 1).remove(0);

    let result = run_full_verification(&env, 2, 1, 0, 1).expect("should succeed");
    assert_eq!(result.block_hash, hash_header(&env, &h0));
}

/// `result.txid` must equal SHA256d of the raw transaction bytes.
#[test]
fn txid_equals_sha256d_of_raw_tx() {
    let env = Env::default();

    // tx_count=2, tx_index=1: the transaction after the block's coinbase.
    let raw = &block_txs(2)[1];
    let expected_txid = sha256d_bytes(&env, raw);

    let result = run_full_verification(&env, 2, 1, 0, 1).expect("should succeed");
    assert_eq!(result.txid.to_array(), expected_txid);
}

// ══════════════════════════════════════════════════════════════════════════════
// Admin / checkpoint / submitter tests
// ══════════════════════════════════════════════════════════════════════════════

#[test]
#[should_panic(expected = "invalid pow_limit_bits")]
fn constructor_rejects_invalid_pow_limit_bits() {
    let env = Env::default();
    let admin = Address::generate(&env);
    env.register(BitcoinSpvContract, (admin, 0xff12_3456u32, MAINNET_TTL, MAINNET_TTL));
}

#[test]
fn set_checkpoint_by_admin_seeds_the_light_client() {
    let env = Env::default();
    let light = new_light(&env);

    let checkpoint = light.client.get_checkpoint().expect("checkpoint must be set");
    assert_eq!(checkpoint.height, CP_HEIGHT);
    assert_eq!(checkpoint.block_hash, BytesN::<32>::from_array(&env, &CP_HASH));
    assert_eq!(checkpoint.bits, EASY_TEST_BITS);
    assert_eq!(checkpoint.time, T0);

    let tip = light.client.get_best_tip().expect("best tip");
    assert_eq!(tip.height, CP_HEIGHT);
    assert_eq!(tip.hash, BytesN::<32>::from_array(&env, &CP_HASH));
    assert_eq!(
        light.client.get_canonical_hash(&CP_HEIGHT),
        Some(BytesN::<32>::from_array(&env, &CP_HASH)),
    );
}

/// The trust root is set once; the admin cannot swap it for another chain
/// after headers have been accepted on top of it.
#[test]
fn set_checkpoint_twice_fails() {
    let env = Env::default();
    let light = new_light(&env);

    assert_eq!(
        light.client.try_set_checkpoint(
            &light.admin,
            &(CP_HEIGHT + 1),
            &BytesN::<32>::from_array(&env, &[0x99u8; 32]),
            &EASY_TEST_BITS,
            &T0,
            &T0,
        ),
        Err(Ok(SPVError::CheckpointAlreadySet)),
    );
}

#[test]
fn set_checkpoint_by_non_admin_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = new_client(&env);
    let rando = Address::generate(&env);

    assert_eq!(
        client.try_set_checkpoint(
            &rando,
            &0u32,
            &BytesN::<32>::from_array(&env, &[0u8; 32]),
            &EASY_TEST_BITS,
            &T0,
            &T0,
        ),
        Err(Ok(SPVError::Unauthorized)),
    );
}

#[test]
fn set_checkpoint_rejects_invalid_bits() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = new_client(&env);

    assert_eq!(
        client.try_set_checkpoint(
            &admin,
            &0u32,
            &BytesN::<32>::from_array(&env, &[0u8; 32]),
            &0xff12_3456u32,
            &T0,
            &T0,
        ),
        Err(Ok(SPVError::InvalidDifficultyBits)),
    );
}

#[test]
fn set_checkpoint_rejects_bits_easier_than_pow_limit_and_bad_period_start() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let id = env.register(BitcoinSpvContract, (admin.clone(), 0x2007_ffffu32, MAINNET_TTL, MAINNET_TTL));
    let client = BitcoinSpvContractClient::new(&env, &id);
    let hash = BytesN::<32>::from_array(&env, &[0u8; 32]);

    assert_eq!(
        client.try_set_checkpoint(&admin, &0u32, &hash, &EASY_TEST_BITS, &T0, &T0),
        Err(Ok(SPVError::InvalidCheckpoint)),
    );
    assert_eq!(
        client.try_set_checkpoint(&admin, &0u32, &hash, &0x2007_ffffu32, &T0, &(T0 + 1)),
        Err(Ok(SPVError::InvalidCheckpoint)),
    );
}

#[test]
fn set_admin_by_admin_succeeds() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = new_client(&env);
    let new_admin = Address::generate(&env);

    client.set_admin(&admin, &new_admin);

    // The old admin can no longer set the checkpoint; the new one can.
    let hash = BytesN::<32>::from_array(&env, &[0u8; 32]);
    assert_eq!(
        client.try_set_checkpoint(&admin, &0u32, &hash, &EASY_TEST_BITS, &T0, &T0),
        Err(Ok(SPVError::Unauthorized)),
    );
    client.set_checkpoint(&new_admin, &0u32, &hash, &EASY_TEST_BITS, &T0, &T0);
}

#[test]
fn set_admin_by_non_admin_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = new_client(&env);
    let rando = Address::generate(&env);

    assert_eq!(
        client.try_set_admin(&rando, &rando),
        Err(Ok(SPVError::Unauthorized)),
    );
}

#[test]
fn set_submitter_by_non_admin_fails() {
    let env = Env::default();
    let light = new_light(&env);
    let rando = Address::generate(&env);

    assert_eq!(
        light.client.try_set_submitter(&rando, &Some(rando.clone())),
        Err(Ok(SPVError::Unauthorized)),
    );
}

/// With a submitter configured, `submit_headers` demands that address's
/// authorization; clearing it reopens submission to everyone.
#[test]
fn submit_headers_requires_submitter_auth_when_configured() {
    let env = Env::default();
    let light = new_light(&env);
    let submitter = Address::generate(&env);
    light.client.set_submitter(&light.admin, &Some(submitter.clone()));

    let headers = mine_chain(&env, &CP_HASH, &[[1u8; 32]], T0 + 1);
    light.client.submit_headers(&to_sdk_headers(&env, &headers));
    assert!(
        env.auths().iter().any(|(addr, _)| *addr == submitter),
        "submit_headers must require the configured submitter's auth"
    );

    light.client.set_submitter(&light.admin, &None);
    let more = mine_chain(
        &env,
        &hash_header(&env, &headers[0]).to_array(),
        &[[2u8; 32]],
        T0 + 2,
    );
    light.client.submit_headers(&to_sdk_headers(&env, &more));
    assert!(
        env.auths().is_empty(),
        "with no submitter configured, no authorization is required"
    );
}

#[test]
fn refresh_ttl_does_not_panic_before_any_state_is_set() {
    // Permissionless and unconditional: storage::refresh_ttl guards each
    // entry with `.has()` before extending, so calling it against a
    // freshly-deployed, uninitialized contract must be a no-op, not a panic.
    let env = Env::default();
    let (client, _admin) = new_client(&env);
    client.refresh_ttl();
}

#[test]
fn refresh_ttl_keeps_the_light_client_readable() {
    let env = Env::default();
    let light = new_light(&env);

    light.client.refresh_ttl();

    assert!(light.client.get_checkpoint().is_some());
    assert!(light.client.get_best_tip().is_some());
}

#[test]
fn verify_transaction_before_checkpoint_set_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = new_client(&env);

    assert_eq!(
        client.try_verify_transaction(
            &BytesN::<32>::from_array(&env, &[0u8; 32]),
            &Vec::new(&env),
            &0,
            &Bytes::from_slice(&env, b"tx"),
            &1
        ),
        Err(Ok(SPVError::CheckpointNotSet)),
    );
}

#[test]
fn submit_headers_before_checkpoint_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = new_client(&env);
    let header = mine_valid_header(&env, &CP_HASH, &[1u8; 32], T0 + 1);
    let sdk = to_sdk_headers(&env, &[header]);

    assert_eq!(client.try_submit_headers(&sdk), Err(Ok(SPVError::CheckpointNotSet)));
}

// ══════════════════════════════════════════════════════════════════════════════
// Utility
// ══════════════════════════════════════════════════════════════════════════════

/// Decodes a 64-character lowercase hex string into a `[u8; 32]`.
fn hex32(s: &str) -> [u8; 32] {
    assert_eq!(s.len(), 64);
    let mut out = [0u8; 32];
    for (i, c) in s.as_bytes().chunks(2).enumerate() {
        out[i] = (nibble(c[0]) << 4) | nibble(c[1]);
    }
    out
}

fn nibble(c: u8) -> u8 {
    match c {
        b'0'..=b'9' => c - b'0',
        b'a'..=b'f' => c - b'a' + 10,
        b'A'..=b'F' => c - b'A' + 10,
        _ => panic!("bad hex char '{}'", c as char),
    }
}

// ══════════════════════════════════════════════════════════════════════════════
// Replay registry
// ══════════════════════════════════════════════════════════════════════════════
//
// Each Bitcoin output (`txid`, `vout`) is recorded at most once per
// namespace. The Writz namespace is written only for an output locked under
// the Writz script, with a key proof by the depositor key that script
// commits to; any other contract writes under its own address.

use crate::Namespace;
use k256::ecdsa::SigningKey;

/// The Writz test timelock: 5,000 blocks above the first block after the
/// checkpoint, inside the 1,008..=105,000 window `writz-lend` enforces.
const WRITZ_TIMELOCK: u32 = CP_HEIGHT + 1 + 5_000;

fn signing_key(tag: u8) -> SigningKey {
    SigningKey::from_slice(&[tag; 32]).unwrap()
}

fn compressed(env: &Env, key: &SigningKey) -> BytesN<33> {
    let point = key.verifying_key().to_encoded_point(true);
    let mut out = [0u8; 33];
    out.copy_from_slice(point.as_bytes());
    BytesN::from_array(env, &out)
}

fn protocol_key(env: &Env) -> BytesN<33> {
    compressed(env, &signing_key(0x51))
}

fn borrower(tag: u8) -> SigningKey {
    signing_key(tag)
}

/// The Writz scriptPubKey for `protocol`, `user` and `timelock`.
fn writz_spk(env: &Env, protocol: &BytesN<33>, user: &BytesN<33>, timelock: u32) -> std::vec::Vec<u8> {
    let spk = spv_types::script::p2wsh_script_pubkey(env, protocol, user, timelock);
    let mut out = std::vec![0u8; spk.len() as usize];
    spk.copy_into_slice(&mut out);
    out
}

/// A non-coinbase transaction without witness data paying `outputs`.
fn tx_paying(outputs: &[(u64, std::vec::Vec<u8>)]) -> std::vec::Vec<u8> {
    let mut tx = std::vec::Vec::new();
    tx.extend_from_slice(&2u32.to_le_bytes());
    tx.push(0x01);
    tx.extend_from_slice(&[0x33u8; 32]);
    tx.extend_from_slice(&0u32.to_le_bytes());
    tx.push(0x00);
    tx.extend_from_slice(&0xffff_fffdu32.to_le_bytes());
    tx.push(outputs.len() as u8);
    for (value, spk) in outputs {
        tx.extend_from_slice(&value.to_le_bytes());
        tx.push(spk.len() as u8);
        tx.extend_from_slice(spk);
    }
    tx.extend_from_slice(&0u32.to_le_bytes());
    tx
}

/// A BIP-137 signature by `key` over the deposit message for `contract`,
/// `depositor` and the txid of `raw_tx`, as a wallet would produce it.
fn key_sig(env: &Env, key: &SigningKey, contract: &Address, depositor: &Address, raw_tx: &[u8]) -> BytesN<65> {
    let txid = BytesN::from_array(env, &sha256d_bytes(env, raw_tx));
    let msg = spv_types::key_proof::deposit_message(env, contract, depositor, &txid);
    let digest = spv_types::key_proof::signed_message_digest(env, &msg).to_array();
    let (sig, recid) = key.sign_prehash_recoverable(&digest).unwrap();
    let mut out = [0u8; 65];
    out[0] = 31 + recid.to_byte();
    out[1..].copy_from_slice(&sig.to_bytes());
    BytesN::from_array(env, &out)
}

/// One Writz output claim, as a lending contract submits it.
struct Claim {
    raw_tx: Bytes,
    vout: u32,
    protocol: BytesN<33>,
    user: BytesN<33>,
    timelock: u32,
    sig: BytesN<65>,
}

fn try_consume(
    client: &BitcoinSpvContractClient<'_>,
    pool: &Address,
    depositor: &Address,
    c: &Claim,
) -> Result<BytesN<32>, SPVError> {
    consume_or_abort(client, pool, depositor, c).unwrap_or_else(|abort| panic!("unexpected abort: {abort:?}"))
}

/// The contract's own result, or the error of a call the host aborted.
fn consume_or_abort(
    client: &BitcoinSpvContractClient<'_>,
    pool: &Address,
    depositor: &Address,
    c: &Claim,
) -> Result<Result<BytesN<32>, SPVError>, InvokeError> {
    match client.try_consume_writz_outpoint(pool, depositor, &c.raw_tx, &c.vout, &c.protocol, &c.user, &c.timelock, &c.sig) {
        Ok(Ok(txid)) => Ok(Ok(txid)),
        Err(Ok(err)) => Ok(Err(err)),
        Err(Err(abort)) => Err(abort),
        other => panic!("unexpected result: {:?}", other.is_ok()),
    }
}

/// Copies of `sig`, a valid key proof, each past one bound of
/// `spv_types::key_proof::signed_by`.
fn malformed_key_proofs(env: &Env, sig: &BytesN<65>) -> [(&'static str, BytesN<65>); 7] {
    let hex = |s: &str| -> [u8; 32] { core::array::from_fn(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap()) };
    let order = hex("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
    let above_half_order = hex("7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a1");
    let field_minus_order = hex("000000000000000000000000000000014551231950b75fc4402da1722fc9baee");
    let (r, s) = (1..33, 33..65);
    [
        ("r is zero", r.clone(), [0; 32], None),
        ("s is zero", s.clone(), [0; 32], None),
        ("r is the curve order", r.clone(), order, None),
        ("s is the curve order", s.clone(), order, None),
        ("s is above half the order", s, above_half_order, None),
        ("recovery id 2, r + n is the field prime", r.clone(), field_minus_order, Some(33)),
        ("recovery id 3, r + n is the field prime", r, field_minus_order, Some(34)),
    ]
    .map(|(name, at, value, header)| {
        let mut bytes = sig.to_array();
        bytes[at].copy_from_slice(&value);
        bytes[0] = header.unwrap_or(bytes[0]);
        (name, BytesN::from_array(env, &bytes))
    })
}

/// `sig` with r = 5, which no curve point has as its x coordinate.
fn key_proof_off_the_curve(env: &Env, sig: &BytesN<65>) -> BytesN<65> {
    let mut bytes = sig.to_array();
    bytes[1..33].copy_from_slice(&[0; 32]);
    bytes[32] = 5;
    BytesN::from_array(env, &bytes)
}

/// A claim on output `vout` of `raw_tx`, signed by `signer` for `pool` and
/// `depositor`, naming `user` as the depositor key.
fn claim(env: &Env, raw_tx: &[u8], vout: u32, user: &BytesN<33>, signer: &SigningKey, pool: &Address, depositor: &Address) -> Claim {
    Claim {
        raw_tx: Bytes::from_slice(env, raw_tx),
        vout,
        protocol: protocol_key(env),
        user: user.clone(),
        timelock: WRITZ_TIMELOCK,
        sig: key_sig(env, signer, pool, depositor, raw_tx),
    }
}

#[test]
fn two_writz_outputs_of_one_tx_register_as_two_entries() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = new_client(&env);
    let pool = Address::generate(&env);
    let (alice, bob) = (Address::generate(&env), Address::generate(&env));
    let (a_key, b_key) = (borrower(0x42), borrower(0x43));
    let (a_pub, b_pub) = (compressed(&env, &a_key), compressed(&env, &b_key));
    let p = protocol_key(&env);
    let tx = tx_paying(&[
        (500_000, writz_spk(&env, &p, &a_pub, WRITZ_TIMELOCK)),
        (700_000, writz_spk(&env, &p, &b_pub, WRITZ_TIMELOCK)),
    ]);
    let txid = BytesN::from_array(&env, &sha256d_bytes(&env, &tx));

    assert_eq!(try_consume(&client, &pool, &alice, &claim(&env, &tx, 0, &a_pub, &a_key, &pool, &alice)), Ok(txid.clone()));
    assert_eq!(try_consume(&client, &pool, &bob, &claim(&env, &tx, 1, &b_pub, &b_key, &pool, &bob)), Ok(txid.clone()));
    assert!(client.is_outpoint_consumed(&Namespace::Writz, &txid, &0));
    assert!(client.is_outpoint_consumed(&Namespace::Writz, &txid, &1));
    assert!(!client.is_outpoint_consumed(&Namespace::Writz, &txid, &2));
}

#[test]
fn same_outpoint_twice_is_refused() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = new_client(&env);
    let (pool, depositor) = (Address::generate(&env), Address::generate(&env));
    let key = borrower(0x42);
    let user = compressed(&env, &key);
    let tx = tx_paying(&[(500_000, writz_spk(&env, &protocol_key(&env), &user, WRITZ_TIMELOCK))]);
    let c = claim(&env, &tx, 0, &user, &key, &pool, &depositor);

    assert!(try_consume(&client, &pool, &depositor, &c).is_ok());
    assert_eq!(try_consume(&client, &pool, &depositor, &c), Err(SPVError::OutpointAlreadyConsumed));
}

#[test]
fn key_proof_copied_from_another_contracts_call_is_refused() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = new_client(&env);
    let (pool, other, depositor) = (Address::generate(&env), Address::generate(&env), Address::generate(&env));
    let key = borrower(0x42);
    let user = compressed(&env, &key);
    let tx = tx_paying(&[(500_000, writz_spk(&env, &protocol_key(&env), &user, WRITZ_TIMELOCK))]);
    // Signed for `pool`, submitted by `other`: the message is rebuilt with
    // the real caller, so the signature does not match.
    let c = claim(&env, &tx, 0, &user, &key, &pool, &depositor);

    assert_eq!(try_consume(&client, &other, &depositor, &c), Err(SPVError::InvalidKeyProof));
    let txid = BytesN::from_array(&env, &sha256d_bytes(&env, &tx));
    assert!(!client.is_outpoint_consumed(&Namespace::Writz, &txid, &0));
    assert!(try_consume(&client, &pool, &depositor, &c).is_ok());
}

#[test]
fn consuming_with_a_malformed_key_proof_is_refused_with_invalid_key_proof() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = new_client(&env);
    let (pool, depositor) = (Address::generate(&env), Address::generate(&env));
    let key = borrower(0x42);
    let user = compressed(&env, &key);
    let tx = tx_paying(&[(500_000, writz_spk(&env, &protocol_key(&env), &user, WRITZ_TIMELOCK))]);
    let mut c = claim(&env, &tx, 0, &user, &key, &pool, &depositor);

    for (name, sig) in malformed_key_proofs(&env, &c.sig.clone()) {
        c.sig = sig;
        assert_eq!(consume_or_abort(&client, &pool, &depositor, &c), Ok(Err(SPVError::InvalidKeyProof)), "{name}");
    }
}

/// Known limit, see `spv_types::key_proof::signed_by`.
#[test]
fn a_key_proof_off_the_curve_aborts_and_records_nothing() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = new_client(&env);
    let (pool, depositor) = (Address::generate(&env), Address::generate(&env));
    let key = borrower(0x42);
    let user = compressed(&env, &key);
    let tx = tx_paying(&[(500_000, writz_spk(&env, &protocol_key(&env), &user, WRITZ_TIMELOCK))]);
    let txid = BytesN::from_array(&env, &sha256d_bytes(&env, &tx));
    let mut c = claim(&env, &tx, 0, &user, &key, &pool, &depositor);
    let good = c.sig.clone();

    c.sig = key_proof_off_the_curve(&env, &good);
    assert_eq!(consume_or_abort(&client, &pool, &depositor, &c), Err(InvokeError::Abort));
    assert!(!client.is_outpoint_consumed(&Namespace::Writz, &txid, &0));
    // The same claim goes through with the valid proof.
    c.sig = good;
    assert_eq!(consume_or_abort(&client, &pool, &depositor, &c), Ok(Ok(txid)));
}

#[test]
fn one_borrowers_signature_cannot_consume_another_borrowers_output() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = new_client(&env);
    let (pool, mallory) = (Address::generate(&env), Address::generate(&env));
    let (a_key, b_key) = (borrower(0x42), borrower(0x43));
    let (a_pub, b_pub) = (compressed(&env, &a_key), compressed(&env, &b_key));
    let p = protocol_key(&env);
    let tx = tx_paying(&[
        (500_000, writz_spk(&env, &p, &a_pub, WRITZ_TIMELOCK)),
        (700_000, writz_spk(&env, &p, &b_pub, WRITZ_TIMELOCK)),
    ]);

    // Output 1 commits to Bob's key: Alice's key does not build its script...
    let own_key = claim(&env, &tx, 1, &a_pub, &a_key, &pool, &mallory);
    assert_eq!(try_consume(&client, &pool, &mallory, &own_key), Err(SPVError::OutputScriptMismatch));
    // ...and naming Bob's key needs Bob's signature.
    let bobs_key = claim(&env, &tx, 1, &b_pub, &a_key, &pool, &mallory);
    assert_eq!(try_consume(&client, &pool, &mallory, &bobs_key), Err(SPVError::InvalidKeyProof));
}

#[test]
fn an_output_whose_script_is_not_the_writz_script_is_refused() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = new_client(&env);
    let (pool, depositor) = (Address::generate(&env), Address::generate(&env));
    let key = borrower(0x42);
    let user = compressed(&env, &key);
    let mut p2wpkh = std::vec![0x00u8, 0x14];
    p2wpkh.extend_from_slice(&[0x99u8; 20]);
    let other_timelock = writz_spk(&env, &protocol_key(&env), &user, WRITZ_TIMELOCK + 1);
    let tx = tx_paying(&[(500_000, p2wpkh), (500_000, other_timelock)]);

    for vout in [0, 1] {
        let c = claim(&env, &tx, vout, &user, &key, &pool, &depositor);
        assert_eq!(try_consume(&client, &pool, &depositor, &c), Err(SPVError::OutputScriptMismatch));
    }
}

#[test]
fn an_output_for_one_protocol_key_is_consumed_only_with_that_keys_script() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = new_client(&env);
    let (pool, depositor) = (Address::generate(&env), Address::generate(&env));
    let key = borrower(0x42);
    let user = compressed(&env, &key);
    let (key_a, key_b) = (protocol_key(&env), compressed(&env, &signing_key(0x52)));
    let tx = tx_paying(&[(500_000, writz_spk(&env, &key_a, &user, WRITZ_TIMELOCK))]);
    let mut c = claim(&env, &tx, 0, &user, &key, &pool, &depositor);

    // Any protocol key is accepted, but an output has one script: claimed
    // with key B, the output built for key A does not match.
    c.protocol = key_b;
    assert_eq!(try_consume(&client, &pool, &depositor, &c), Err(SPVError::OutputScriptMismatch));
    c.protocol = key_a;
    assert!(try_consume(&client, &pool, &depositor, &c).is_ok());
}

#[test]
fn an_output_index_past_the_last_output_is_refused() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = new_client(&env);
    let (pool, depositor) = (Address::generate(&env), Address::generate(&env));
    let key = borrower(0x42);
    let user = compressed(&env, &key);
    let tx = tx_paying(&[(500_000, writz_spk(&env, &protocol_key(&env), &user, WRITZ_TIMELOCK))]);
    let c = claim(&env, &tx, 1, &user, &key, &pool, &depositor);
    assert_eq!(try_consume(&client, &pool, &depositor, &c), Err(SPVError::OutputNotFound));
}

#[test]
fn caller_and_writz_namespaces_do_not_block_each_other() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = new_client(&env);
    let (pool, depositor, app, other_app) =
        (Address::generate(&env), Address::generate(&env), Address::generate(&env), Address::generate(&env));
    let (a_key, b_key) = (borrower(0x42), borrower(0x43));
    let (a_pub, b_pub) = (compressed(&env, &a_key), compressed(&env, &b_key));
    let p = protocol_key(&env);
    let tx = tx_paying(&[
        (500_000, writz_spk(&env, &p, &a_pub, WRITZ_TIMELOCK)),
        (700_000, writz_spk(&env, &p, &b_pub, WRITZ_TIMELOCK)),
    ]);
    let txid = BytesN::from_array(&env, &sha256d_bytes(&env, &tx));

    // A caller entry first, then the Writz entry for the same output.
    client.consume_outpoint(&app, &txid, &0);
    assert!(!client.is_outpoint_consumed(&Namespace::Writz, &txid, &0));
    assert!(try_consume(&client, &pool, &depositor, &claim(&env, &tx, 0, &a_pub, &a_key, &pool, &depositor)).is_ok());

    // The Writz entry first, then a caller entry for the same output.
    assert!(try_consume(&client, &pool, &depositor, &claim(&env, &tx, 1, &b_pub, &b_key, &pool, &depositor)).is_ok());
    client.consume_outpoint(&app, &txid, &1);

    // Each caller has its own namespace, and refuses its own repeat.
    client.consume_outpoint(&other_app, &txid, &0);
    assert!(client.is_outpoint_consumed(&Namespace::Caller(app.clone()), &txid, &0));
    assert!(client.is_outpoint_consumed(&Namespace::Caller(other_app), &txid, &0));
    assert!(!client.is_outpoint_consumed(&Namespace::Caller(pool), &txid, &0));
    assert_eq!(client.try_consume_outpoint(&app, &txid, &0), Err(Ok(SPVError::OutpointAlreadyConsumed)));
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn consume_writz_outpoint_requires_the_consumers_authorization() {
    let env = Env::default();
    let (client, _) = new_client(&env);
    let (pool, depositor) = (Address::generate(&env), Address::generate(&env));
    let key = borrower(0x42);
    let user = compressed(&env, &key);
    let tx = tx_paying(&[(500_000, writz_spk(&env, &protocol_key(&env), &user, WRITZ_TIMELOCK))]);
    let c = claim(&env, &tx, 0, &user, &key, &pool, &depositor);
    client.consume_writz_outpoint(&pool, &depositor, &c.raw_tx, &c.vout, &c.protocol, &c.user, &c.timelock, &c.sig);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn consume_outpoint_requires_the_callers_authorization() {
    let env = Env::default();
    let (client, _) = new_client(&env);
    let app = Address::generate(&env);
    client.consume_outpoint(&app, &BytesN::from_array(&env, &[7u8; 32]), &0);
}

// ── Several real `writz-lend` pools on one light client ──────────────────────

/// A Writz deposit proven on a light client: a block holding a coinbase and
/// the deposit transaction at index 1, one confirmation deep, its tree depth
/// recorded.
struct ProvenDeposit<'a> {
    light: Light<'a>,
    usdc: Address,
    protocol: BytesN<33>,
    depositor: Address,
    key: SigningKey,
    user: BytesN<33>,
    block_hash: BytesN<32>,
    proof: Vec<BytesN<32>>,
    raw_tx: std::vec::Vec<u8>,
    spk: Bytes,
}

fn proven_deposit(env: &Env) -> ProvenDeposit<'_> {
    let light = new_light(env);
    let protocol = protocol_key(env);
    let key = borrower(0x42);
    let user = compressed(env, &key);
    let spk = writz_spk(env, &protocol, &user, WRITZ_TIMELOCK);
    let raw_tx = tx_paying(&[(500_000, spk.clone())]);
    let txs = [coinbase_tx(0), raw_tx.clone()];
    let txids: std::vec::Vec<[u8; 32]> = txs.iter().map(|tx| sha256d_bytes(env, tx)).collect();
    let headers = mine_chain(env, &CP_HASH, &[compute_merkle_root(env, &txids)], T0 + 1);
    light.client.submit_headers(&to_sdk_headers(env, &headers));
    let block_hash = hash_header(env, &headers[0]);
    let coinbase_proof = to_sdk_proof(env, &compute_merkle_proof(env, &txids, 0));
    light.client.register_block_depth(&block_hash, &Bytes::from_slice(env, &txs[0]), &coinbase_proof);
    let admin = Address::generate(env);
    let usdc = env.register_stellar_asset_contract_v2(admin).address();
    ProvenDeposit {
        light,
        usdc,
        protocol,
        depositor: Address::generate(env),
        key,
        user,
        block_hash,
        proof: to_sdk_proof(env, &compute_merkle_proof(env, &txids, 1)),
        raw_tx,
        spk: Bytes::from_slice(env, &spk),
    }
}

/// A P2WPKH scriptPubKey for a key hash of `byte`s. The pools' keeper is paid
/// to `0x22` and the depositor's remainder to `0x77`.
fn p2wpkh_spk(env: &Env, byte: u8) -> Bytes {
    Bytes::from_slice(env, &[&[0x00, 0x14][..], &[byte; 20]].concat())
}

/// The depositor's signatures over the 10 liquidation transactions of the
/// proven output.
fn sign_ladder(env: &Env, d: &ProvenDeposit<'_>) -> Vec<BytesN<65>> {
    let digests = spv_types::ladder::rung_sighashes(env, &spv_types::ladder::LadderInput {
        outpoint_txid: &BytesN::from_array(env, &sha256d_bytes(env, &d.raw_tx)),
        vout: 0,
        collateral_sats: 500_000,
        witness_script: &spv_types::script::redeem_script(env, &d.protocol, &d.user, WRITZ_TIMELOCK),
        keeper_spk: &p2wpkh_spk(env, 0x22),
        payout_spk: &p2wpkh_spk(env, 0x77),
    });
    Vec::from_iter(env, digests.unwrap().iter().map(|digest| {
        let (signature, recovery_id) = d.key.sign_prehash_recoverable(&digest.to_array()).unwrap();
        let mut sig = [0u8; 65];
        sig[..64].copy_from_slice(&signature.to_bytes());
        sig[64] = recovery_id.to_byte();
        BytesN::from_array(env, &sig)
    }))
}

/// Deploys a `writz-lend` pool on the deposit's light client, with the same
/// protocol key, and nothing else: no registration with the light client.
fn deploy_pool<'a>(env: &'a Env, d: &ProvenDeposit<'_>) -> writz_lend::WritzLendContractClient<'a> {
    deploy_pool_with(env, d, &Address::generate(env), &Address::generate(env), 1)
}

fn deploy_pool_with<'a>(
    env: &'a Env,
    d: &ProvenDeposit<'_>,
    oracle: &Address,
    keeper: &Address,
    min_confirmations: u32,
) -> writz_lend::WritzLendContractClient<'a> {
    let id = env.register(
        writz_lend::WritzLendContract,
        (
            d.light.admin.clone(),
            d.light.client.address.clone(),
            d.usdc.clone(),
            oracle.clone(),
            keeper.clone(),
            p2wpkh_spk(env, 0x22),
            Address::generate(env),
            d.protocol.clone(),
            min_confirmations,
            writz_lend::MIN_DEPOSIT_FLOOR_SATS,
            MAINNET_TTL,
        ),
    );
    writz_lend::WritzLendContractClient::new(env, &id)
}

/// Runs `deposit` on `pool` for the proven output, signed for that pool.
/// Returns the error code the call failed with, if it failed.
fn deposit_into(env: &Env, d: &ProvenDeposit<'_>, pool: &writz_lend::WritzLendContractClient<'_>) -> Result<spv_types::Outpoint, u32> {
    deposit_with_ladder(env, d, pool, &sign_ladder(env, d))
}

/// `deposit_into` with the given ladder signatures.
fn deposit_with_ladder(
    env: &Env,
    d: &ProvenDeposit<'_>,
    pool: &writz_lend::WritzLendContractClient<'_>,
    ladder: &Vec<BytesN<65>>,
) -> Result<spv_types::Outpoint, u32> {
    let sig = key_sig(env, &d.key, &pool.address, &d.depositor, &d.raw_tx);
    match pool.try_deposit(
        &d.depositor,
        &d.block_hash,
        &d.proof,
        &1,
        &Bytes::from_slice(env, &d.raw_tx),
        &d.spk,
        &WRITZ_TIMELOCK,
        &d.user,
        &sig,
        &p2wpkh_spk(env, 0x77),
        ladder,
    ) {
        Ok(Ok(outpoint)) => Ok(outpoint),
        Err(Ok(err)) => Err(err as u32),
        Err(Err(soroban_sdk::InvokeError::Contract(code))) => Err(code),
        other => panic!("unexpected deposit result: {:?}", other.is_ok()),
    }
}

#[test]
fn the_same_outpoint_from_two_writz_lend_pools_is_refused_the_second_time() {
    let env = Env::default();
    let d = proven_deposit(&env);
    let first = deploy_pool(&env, &d);
    let second = deploy_pool(&env, &d);

    let outpoint = deposit_into(&env, &d, &first).unwrap();
    assert_eq!(outpoint.vout, 0);
    assert!(d.light.client.is_outpoint_consumed(&Namespace::Writz, &outpoint.txid, &outpoint.vout));
    assert_eq!(deposit_into(&env, &d, &second), Err(SPVError::OutpointAlreadyConsumed as u32));
    assert!(second.get_position(&outpoint).is_none());
}

#[test]
fn a_pool_deployed_after_the_first_deposit_is_refused_with_no_setup_call() {
    let env = Env::default();
    let d = proven_deposit(&env);
    let first = deploy_pool(&env, &d);
    let outpoint = deposit_into(&env, &d, &first).unwrap();

    let later = deploy_pool(&env, &d);
    assert_eq!(deposit_into(&env, &d, &later), Err(SPVError::OutpointAlreadyConsumed as u32));
    assert!(later.get_position(&outpoint).is_none());
}

#[test]
fn a_refused_ladder_leaves_the_outpoint_free_for_a_valid_one() {
    let env = Env::default();
    let d = proven_deposit(&env);
    let pool = deploy_pool(&env, &d);
    let ladder = sign_ladder(&env, &d);
    let outpoint = spv_types::Outpoint { txid: BytesN::from_array(&env, &sha256d_bytes(&env, &d.raw_tx)), vout: 0 };

    let mut swapped = ladder.clone();
    swapped.set(0, ladder.get(1).unwrap());
    // LadderMissing, LadderLength and LadderSignatureInvalid of `writz-lend`.
    for (refused, code) in [(Vec::new(&env), 60), (ladder.slice(..9), 61), (swapped, 62)] {
        assert_eq!(deposit_with_ladder(&env, &d, &pool, &refused), Err(code));
        assert!(!d.light.client.is_outpoint_consumed(&Namespace::Writz, &outpoint.txid, &0));
        assert!(pool.get_position(&outpoint).is_none());
    }

    assert_eq!(deposit_with_ladder(&env, &d, &pool, &ladder), Ok(outpoint.clone()));
    assert!(d.light.client.is_outpoint_consumed(&Namespace::Writz, &outpoint.txid, &0));
}

// ── Settling a liquidation of a real pool ────────────────────────────────────

/// An oracle in whole dollars per BTC, 60,000 until `set_usd`.
#[soroban_sdk::contract]
struct UsdOracle;

#[soroban_sdk::contracttype]
struct UsdPrice {
    price: i128,
    timestamp: u64,
}

#[soroban_sdk::contractimpl]
impl UsdOracle {
    pub fn set_usd(env: Env, usd: i128) {
        env.storage().instance().set(&0u32, &usd);
    }

    pub fn lastprice(env: Env, _asset: soroban_sdk::Val) -> Option<UsdPrice> {
        let price = env.storage().instance().get(&0u32).unwrap_or(60_000);
        Some(UsdPrice { price, timestamp: env.ledger().timestamp() })
    }

    pub fn decimals(_env: Env) -> u32 {
        0
    }
}

const LIQUIDATED_DEBT: i128 = 2_000_000_000;
/// What the keeper pays for that debt at 47,000 above it.
const LIQUIDATED_OVERSHOOT: i128 = 30_197_000;

/// A 200 USDC loan against the proven deposit, liquidated at 47,000 dollars:
/// its escrow is open and its rung is not on Bitcoin yet.
struct Liquidating<'a> {
    d: ProvenDeposit<'a>,
    pool: writz_lend::WritzLendContractClient<'a>,
    outpoint: spv_types::Outpoint,
    /// What the light client has to see mined, without witness data.
    rung_tx: std::vec::Vec<u8>,
}

/// A proof of one transaction, as `settle_liquidation` takes it.
struct Proof {
    block: BytesN<32>,
    branch: Vec<BytesN<32>>,
    index: u32,
    raw_tx: Bytes,
}

fn liquidating(env: &Env, min_confirmations: u32) -> Liquidating<'_> {
    let d = proven_deposit(env);
    env.ledger().set_timestamp(T0 as u64 + 3_600);
    let keeper = Address::generate(env);
    let oracle = env.register(UsdOracle, ());
    let pool = deploy_pool_with(env, &d, &oracle, &keeper, min_confirmations);
    if min_confirmations > 1 {
        let roots = roots_tagged(0x10, min_confirmations as usize - 1);
        let headers = mine_chain(env, &d.block_hash.to_array(), &roots, T0 + 2);
        d.light.client.submit_headers(&to_sdk_headers(env, &headers));
    }
    let outpoint = deposit_into(env, &d, &pool).unwrap();
    let usdc = soroban_sdk::token::StellarAssetClient::new(env, &d.usdc);
    let lender = Address::generate(env);
    usdc.mint(&lender, &10_000_000_000);
    usdc.mint(&keeper, &10_000_000_000);
    pool.supply_usdc(&lender, &10_000_000_000);
    pool.borrow(&d.depositor, &outpoint, &LIQUIDATED_DEBT);
    UsdOracleClient::new(env, &oracle).set_usd(&47_000);
    let receipt = pool.liquidate(&keeper, &outpoint, &10_000_000_000);
    assert_eq!(receipt.overshoot, LIQUIDATED_OVERSHOOT);
    let rung_tx: std::vec::Vec<u8> = pool.get_rung_tx(&outpoint, &receipt.rung).unwrap().iter().collect();
    assert_eq!(receipt.rung_txid.to_array(), sha256d_bytes(env, &rung_tx));
    Liquidating { d, pool, outpoint, rung_tx }
}

/// The root of a block with `payment` in it, and its proof.
fn payment_proof(env: &Env, block: BytesN<32>, payment: &[u8]) -> Proof {
    Proof {
        block,
        branch: to_sdk_proof(env, &[sha256d_bytes(env, &coinbase_tx(0))]),
        index: 1,
        raw_tx: Bytes::from_slice(env, payment),
    }
}

impl Liquidating<'_> {
    /// Mines a block with `payment` on the best tip, `on_top` more blocks
    /// after it, and records its depth.
    fn mine(&self, env: &Env, payment: &[u8], on_top: usize) -> Proof {
        let tip = self.d.light.client.get_tip_status().unwrap();
        let mut roots = std::vec![payment_root(env, payment)];
        roots.extend(roots_tagged(0x40, on_top));
        let headers = mine_chain(env, &tip.hash.to_array(), &roots, tip.header_time + 1);
        for c in headers.chunks(16) {
            self.d.light.client.submit_headers(&to_sdk_headers(env, c));
        }
        let block = hash_header(env, &headers[0]);
        register_payment_block(env, &self.d.light, &block, payment).unwrap();
        payment_proof(env, block, payment)
    }

    /// Settles, or returns the error code the call failed with: the light
    /// client's own code when it is the one that refused.
    fn settle(&self, p: &Proof) -> Result<(), u32> {
        match self.pool.try_settle_liquidation(&self.outpoint, &p.block, &p.branch, &p.index, &p.raw_tx) {
            Ok(Ok(())) => Ok(()),
            Err(Ok(err)) => Err(err as u32),
            Err(Err(soroban_sdk::InvokeError::Contract(code))) => Err(code),
            other => panic!("unexpected settle_liquidation result: {:?}", other.is_ok()),
        }
    }

    /// The error code of a refused settlement, which must leave the pool, the
    /// position and the escrow as they were.
    fn refusal(&self, p: &Proof) -> u32 {
        let state = || {
            std::format!(
                "{:?} {:?} {:?} {}",
                self.pool.get_escrow(&self.outpoint), self.pool.get_position(&self.outpoint),
                self.pool.get_protocol_state(), self.balance(&self.pool.address),
            )
        };
        let before = state();
        let code = self.settle(p).unwrap_err();
        assert_eq!(state(), before);
        code
    }

    fn status(&self) -> std::string::String {
        let position = self.pool.get_position(&self.outpoint).unwrap().status;
        std::format!("{position:?} {:?}", self.pool.get_escrow(&self.outpoint).unwrap().status)
    }

    fn balance(&self, who: &Address) -> i128 {
        soroban_sdk::token::TokenClient::new(&self.pool.env, &self.d.usdc).balance(who)
    }
}

#[test]
fn settle_with_a_valid_proof_releases_to_lenders() {
    let env = Env::default();
    let l = liquidating(&env, 6);
    let before = l.pool.get_pool_totals();
    assert_eq!((before.pending_liquidation, before.available), (LIQUIDATED_DEBT, 8_000_000_000));
    assert_eq!(l.status(), "Liquidating Open");

    let proof = l.mine(&env, &l.rung_tx, 5);
    assert_eq!(l.settle(&proof), Ok(()));
    let after = l.pool.get_pool_totals();
    assert_eq!((after.pending_liquidation, after.available), (0, 10_000_000_000));
    assert_eq!((after.total_supply_assets, after.total_borrowed), (10_000_000_000, 0));
    assert_eq!(l.status(), "Liquidated Settled");
    assert_eq!(l.balance(&l.pool.address), 10_000_000_000);
    assert_eq!(l.balance(&l.d.depositor), LIQUIDATED_DEBT + LIQUIDATED_OVERSHOOT);
}

#[test]
fn anyone_can_settle() {
    let env = Env::default();
    let l = liquidating(&env, 1);
    let proof = l.mine(&env, &l.rung_tx, 0);
    env.set_auths(&[]);
    assert_eq!(l.settle(&proof), Ok(()));
    assert!(env.auths().is_empty());
    assert_eq!(l.status(), "Liquidated Settled");
}

/// Neither another payment, nor another rung, nor the deposit itself.
#[test]
fn settle_rejects_another_transaction() {
    let env = Env::default();
    let l = liquidating(&env, 1);
    const MISMATCH: u32 = 41;
    let rung = l.pool.get_escrow(&l.outpoint).unwrap().rung;
    for other in [rung - 1, rung + 1] {
        let tx: std::vec::Vec<u8> = l.pool.get_rung_tx(&l.outpoint, &other).unwrap().iter().collect();
        assert_eq!(l.refusal(&l.mine(&env, &tx, 0)), MISMATCH);
    }
    assert_eq!(l.refusal(&l.mine(&env, &payment_tx(0x31), 0)), MISMATCH);
    let deposit = Proof {
        block: l.d.block_hash.clone(),
        branch: l.d.proof.clone(),
        index: 1,
        raw_tx: Bytes::from_slice(&env, &l.d.raw_tx),
    };
    assert_eq!(l.refusal(&deposit), MISMATCH);
    assert_eq!(l.settle(&l.mine(&env, &l.rung_tx, 0)), Ok(()));
}

#[test]
fn settle_after_a_repoint_needs_the_light_client_that_saw_the_rung() {
    let env = Env::default();
    let l = liquidating(&env, 1);
    let proof = l.mine(&env, &l.rung_tx, 0);
    let old = &l.d.light;
    let tip = old.client.get_best_tip().unwrap();

    // A new light client whose checkpoint is above the old tip, two blocks on.
    let next = mine_chain(&env, &tip.hash.to_array(), &roots_tagged(0x70, 2), T0 + 400);
    let id = env.register(BitcoinSpvContract, (old.admin.clone(), EASY_TEST_BITS, MAINNET_TTL, MAINNET_TTL));
    let fresh = BitcoinSpvContractClient::new(&env, &id);
    fresh.set_checkpoint(&old.admin, &(tip.height + 1), &hash_header(&env, &next[0]), &EASY_TEST_BITS, &(T0 + 400), &T0);
    fresh.submit_headers(&to_sdk_headers(&env, &next[1..]));

    l.pool.set_spv_contract(&old.admin, &id);
    assert_eq!(l.refusal(&proof), SPVError::HeaderNotFound as u32);
    l.pool.set_spv_contract(&old.admin, &old.client.address);
    assert_eq!(l.settle(&proof), Ok(()));
}

#[test]
fn settle_rejects_insufficient_confirmations() {
    let env = Env::default();
    let l = liquidating(&env, 6);
    let proof = l.mine(&env, &l.rung_tx, 4);
    assert_eq!(l.refusal(&proof), SPVError::InsufficientConfirmations as u32);
    let tip = l.d.light.client.get_best_tip().unwrap().hash.to_array();
    let next = mine_chain(&env, &tip, &[[0x66; 32]], T0 + 200);
    l.d.light.client.submit_headers(&to_sdk_headers(&env, &next));
    assert_eq!(l.settle(&proof), Ok(()));
}

#[test]
fn settle_rejects_a_block_not_on_the_best_chain() {
    let env = Env::default();
    let l = liquidating(&env, 1);
    let fork = l.d.light.client.get_best_tip().unwrap().hash.to_array();
    let orphaned = l.mine(&env, &l.rung_tx, 0);
    let mut roots = std::vec![payment_root(&env, &l.rung_tx)];
    roots.extend(roots_tagged(0xb0, 1));
    let heavier = mine_chain(&env, &fork, &roots, T0 + 300);
    l.d.light.client.submit_headers(&to_sdk_headers(&env, &heavier));
    assert_eq!(l.refusal(&orphaned), SPVError::NotOnBestChain as u32);

    // Mined again on the chain that won, the same rung settles.
    let block = hash_header(&env, &heavier[0]);
    register_payment_block(&env, &l.d.light, &block, &l.rung_tx).unwrap();
    assert_eq!(l.settle(&payment_proof(&env, block, &l.rung_tx)), Ok(()));
}

#[test]
fn settle_is_refused_during_a_chain_switch() {
    let env = Env::default();
    let l = liquidating(&env, 1);
    let light = &l.d.light.client;
    let fork = light.get_best_tip().unwrap().hash.to_array();
    let proof = l.mine(&env, &l.rung_tx, 60);
    let heavier = mine_chain(&env, &fork, &roots_tagged(0xb0, 62), T0 + 300);
    for c in heavier.chunks(16) {
        light.submit_headers(&to_sdk_headers(&env, c));
    }
    assert!(light.get_pending_reorg().is_some());
    assert_eq!(l.refusal(&proof), SPVError::ReorgPending as u32);
}

#[test]
fn settle_rejects_a_bad_merkle_proof() {
    let env = Env::default();
    let l = liquidating(&env, 1);
    let proof = l.mine(&env, &l.rung_tx, 0);
    let invalid = SPVError::MerkleProofInvalid as u32;
    let with = |branch: &Vec<BytesN<32>>, index: u32, raw_tx: &Bytes| {
        l.refusal(&Proof { block: proof.block.clone(), branch: branch.clone(), index, raw_tx: raw_tx.clone() })
    };
    assert_eq!(with(&to_sdk_proof(&env, &[[0x13; 32]]), 1, &proof.raw_tx), invalid);
    // The rung as broadcast, with its witness: that hash is not the txid.
    let mut witness = proof.raw_tx.slice(0..4);
    witness.extend_from_array(&[0x00, 0x01]);
    witness.append(&proof.raw_tx.slice(4..));
    assert_eq!(with(&proof.branch, 1, &witness), invalid);
    assert_eq!(with(&Vec::new(&env), 0, &proof.raw_tx), SPVError::MerkleDepthMismatch as u32);
    assert_eq!(l.settle(&proof), Ok(()));
}

#[test]
fn settle_needs_the_block_depth_recorded() {
    let env = Env::default();
    let l = liquidating(&env, 1);
    let tip = l.d.light.client.get_best_tip().unwrap().hash.to_array();
    let headers = mine_chain(&env, &tip, &[payment_root(&env, &l.rung_tx)], T0 + 100);
    let proof = payment_proof(&env, hash_header(&env, &headers[0]), &l.rung_tx);
    assert_eq!(l.refusal(&proof), SPVError::HeaderNotFound as u32);
    l.d.light.client.submit_headers(&to_sdk_headers(&env, &headers));
    assert_eq!(l.refusal(&proof), SPVError::BlockDepthUnknown as u32);
    register_payment_block(&env, &l.d.light, &proof.block, &l.rung_tx).unwrap();
    assert_eq!(l.settle(&proof), Ok(()));
}

#[test]
fn settle_twice_is_refused() {
    let env = Env::default();
    let l = liquidating(&env, 1);
    let proof = l.mine(&env, &l.rung_tx, 0);
    assert_eq!(l.settle(&proof), Ok(()));
    const ESCROW_NOT_OPEN: u32 = 40;
    assert_eq!(l.refusal(&proof), ESCROW_NOT_OPEN);
    assert_eq!(l.balance(&l.d.depositor), LIQUIDATED_DEBT + LIQUIDATED_OVERSHOOT);
}

/// The deadline is measured in the blocks of a real light client. After the
/// refund, a proof of the rung no longer settles.
#[test]
fn refund_opens_at_the_deadline_on_the_best_chain() {
    let env = Env::default();
    let l = liquidating(&env, 1);
    const NOT_REACHED: u32 = 43;
    const ESCROW_NOT_OPEN: u32 = 40;
    let refund = || match l.pool.try_refund_liquidation(&l.outpoint) {
        Ok(Ok(())) => Ok(()),
        Err(Ok(err)) => Err(err as u32),
        other => panic!("unexpected refund_liquidation result: {:?}", other.is_ok()),
    };
    let escrow = l.pool.get_escrow(&l.outpoint).unwrap();
    assert_eq!(escrow.deadline_height, l.d.light.client.get_best_tip().unwrap().height + 144);
    let keeper = l.balance(&escrow.keeper);

    l.mine(&env, &payment_tx(0x31), 142);
    assert_eq!(refund(), Err(NOT_REACHED));
    let proof = l.mine(&env, &l.rung_tx, 0);
    env.set_auths(&[]);
    assert_eq!(refund(), Ok(()));
    assert_eq!(l.status(), "Active Refunded");
    assert_eq!(l.balance(&escrow.keeper) - keeper, LIQUIDATED_DEBT + LIQUIDATED_OVERSHOOT);
    assert_eq!(l.refusal(&proof), ESCROW_NOT_OPEN);
}

/// While the light client rewrites its height index its tip is already that
/// of the heavier chain, which is what the deadline is measured on.
#[test]
fn refund_measures_the_heavier_chain_during_a_switch() {
    let env = Env::default();
    let l = liquidating(&env, 1);
    let light = &l.d.light.client;
    let fork = light.get_best_tip().unwrap();
    l.mine(&env, &payment_tx(0x31), 142);
    assert!(l.pool.try_refund_liquidation(&l.outpoint).is_err());
    let heavier = mine_chain(&env, &fork.hash.to_array(), &roots_tagged(0xb0, 144), T0 + 300);
    for c in heavier.chunks(16) {
        light.submit_headers(&to_sdk_headers(&env, c));
    }
    assert!(light.get_pending_reorg().is_some());
    assert_eq!(light.get_best_tip().unwrap().height, fork.height + 144);
    l.pool.refund_liquidation(&l.outpoint);
    assert_eq!(l.status(), "Active Refunded");
}

/// Prints the resources of a settlement proven on a real light client
/// (`cargo test -p bitcoin-spv settlement_cost -- --nocapture`). Natively
/// run, as in `deposit_cost`.
#[test]
fn settlement_cost() {
    let env = Env::default();
    let l = liquidating(&env, 6);
    let proof = l.mine(&env, &l.rung_tx, 5);
    env.cost_estimate().budget().reset_default();
    l.settle(&proof).unwrap();
    let r = env.cost_estimate().resources();
    let reads = r.disk_read_entries + r.memory_read_entries;
    std::println!(
        "settle  cpu {}  mem {}  reads {}  writes {}  write bytes {}  event bytes {}",
        r.instructions, r.mem_bytes, reads, r.write_entries, r.write_bytes, r.contract_events_size_bytes
    );
    assert!(r.write_entries <= 50, "writes");
    assert!(reads + r.write_entries <= 100, "footprint");
}

/// Prints the resources of one real `writz-lend` deposit on a real light
/// client for the PR record, and keeps it inside the per-transaction limits
/// the SDK's test environment enforces
/// (`cargo test -p bitcoin-spv deposit_cost -- --nocapture`). Both contracts
/// run natively here, so the figures cover host functions and storage, not
/// Wasm execution.
#[test]
fn deposit_cost() {
    let env = Env::default();
    let d = proven_deposit(&env);
    let pool = deploy_pool(&env, &d);
    env.cost_estimate().budget().reset_default();
    deposit_into(&env, &d, &pool).unwrap();
    let r = env.cost_estimate().resources();
    let reads = r.disk_read_entries + r.memory_read_entries;
    std::println!(
        "deposit  cpu {}  mem {}  reads {}  writes {}  write bytes {}",
        r.instructions, r.mem_bytes, reads, r.write_entries, r.write_bytes
    );
    assert!(r.write_entries <= 50, "writes");
    assert!(reads + r.write_entries <= 100, "footprint");
}

// ══════════════════════════════════════════════════════════════════════════════
// Storage TTL windows
// ══════════════════════════════════════════════════════════════════════════════
//
// The test host models protocol 23 state archival: a persistent entry past
// its `live_until` ledger is archived, and the next call that touches it
// restores it unchanged before the contract runs, as the RPC's auto-restore
// does on chain.

/// Testnet's state-archival settings and the window testnet runs (7 days,
/// the network minimum).
const TESTNET_MIN_PERSISTENT_TTL: u32 = 120_960;
const TESTNET_TTL: u32 = 7 * crate::LEDGERS_PER_DAY;

fn testnet_ledger(env: &Env) {
    env.ledger().with_mut(|li| {
        li.sequence_number = 1_000;
        li.min_persistent_entry_ttl = TESTNET_MIN_PERSISTENT_TTL;
        li.max_entry_ttl = 3_110_400;
    });
}

fn register_with_ttls(env: &Env, header_ttl: u32, consumed_ttl: u32) -> (BitcoinSpvContractClient<'_>, Address) {
    env.mock_all_auths();
    env.ledger().set_timestamp(LEDGER_NOW);
    let admin = Address::generate(env);
    let id = env.register(BitcoinSpvContract, (admin.clone(), EASY_TEST_BITS, header_ttl, consumed_ttl));
    (BitcoinSpvContractClient::new(env, &id), admin)
}

fn light_with_ttls(env: &Env, header_ttl: u32, consumed_ttl: u32) -> Light<'_> {
    let (client, admin) = register_with_ttls(env, header_ttl, consumed_ttl);
    client.set_checkpoint(&admin, &CP_HEIGHT, &BytesN::<32>::from_array(env, &CP_HASH), &EASY_TEST_BITS, &T0, &T0);
    Light { client, admin }
}

fn spv_ttl(env: &Env, id: &Address, key: &crate::storage::DataKey) -> u32 {
    use soroban_sdk::testutils::storage::Persistent as _;
    env.as_contract(id, || env.storage().persistent().get_ttl(key))
}

fn advance_ledgers(env: &Env, ledgers: u32) {
    let seq = env.ledger().sequence();
    env.ledger().set_sequence_number(seq + ledgers);
}

#[test]
fn constructor_rejects_ttls_out_of_bounds() {
    for (h, c) in [
        (crate::MIN_ENTRY_TTL_LEDGERS - 1, MAINNET_TTL),
        (MAINNET_TTL, crate::MIN_ENTRY_TTL_LEDGERS - 1),
        (crate::MAX_ENTRY_TTL_LEDGERS + 1, MAINNET_TTL),
        (MAINNET_TTL, crate::MAX_ENTRY_TTL_LEDGERS + 1),
    ] {
        let env = Env::default();
        let admin = Address::generate(&env);
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            env.register(BitcoinSpvContract, (admin.clone(), EASY_TEST_BITS, h, c));
        }));
        assert!(r.is_err(), "header {h}, consumed {c} must be refused");
    }
}

#[test]
#[should_panic(expected = "Error(Contract, #28)")]
fn constructor_reports_invalid_entry_ttl() {
    let env = Env::default();
    register_with_ttls(&env, 0, MAINNET_TTL);
}

#[test]
fn constructor_accepts_the_ttl_bounds() {
    let env = Env::default();
    register_with_ttls(&env, crate::MIN_ENTRY_TTL_LEDGERS, crate::MAX_ENTRY_TTL_LEDGERS);
    register_with_ttls(&env, crate::MAX_ENTRY_TTL_LEDGERS, crate::MIN_ENTRY_TTL_LEDGERS);
}

#[test]
fn header_entries_take_the_configured_window() {
    // Mainnet: 90 days for the header and its height index.
    let env = Env::default();
    let light = new_light(&env);
    let hash = submit_single_block(&env, &light, [1u8; 32]);
    let id = light.client.address.clone();
    assert_eq!(spv_ttl(&env, &id, &crate::storage::DataKey::Header(hash)), MAINNET_TTL);
    assert_eq!(spv_ttl(&env, &id, &crate::storage::DataKey::Canonical(CP_HEIGHT + 1)), MAINNET_TTL);

    // Testnet: the network minimum, nothing on top.
    let env = Env::default();
    testnet_ledger(&env);
    let light = light_with_ttls(&env, TESTNET_TTL, TESTNET_TTL);
    let hash = submit_single_block(&env, &light, [1u8; 32]);
    let id = light.client.address.clone();
    let ttl = spv_ttl(&env, &id, &crate::storage::DataKey::Header(hash));
    assert!((TESTNET_MIN_PERSISTENT_TTL - 1..=TESTNET_TTL).contains(&ttl));
}

#[test]
fn consumed_marker_takes_the_configured_window() {
    let env = Env::default();
    testnet_ledger(&env);
    let (client, _) = register_with_ttls(&env, TESTNET_TTL, TESTNET_TTL);
    let app = Address::generate(&env);
    let txid = BytesN::<32>::from_array(&env, &[7u8; 32]);
    client.consume_outpoint(&app, &txid, &0);
    let key = crate::storage::DataKey::Consumed(Namespace::Caller(app), txid, 0);
    let ttl = spv_ttl(&env, &client.address, &key);
    assert!((TESTNET_MIN_PERSISTENT_TTL - 1..=TESTNET_TTL).contains(&ttl));
}

#[test]
fn an_archived_writz_outpoint_once_restored_still_refuses() {
    let env = Env::default();
    testnet_ledger(&env);
    let (client, _) = register_with_ttls(&env, TESTNET_TTL, TESTNET_TTL);
    let (pool, depositor) = (Address::generate(&env), Address::generate(&env));
    let key = borrower(0x42);
    let user = compressed(&env, &key);
    let tx = tx_paying(&[(500_000, writz_spk(&env, &protocol_key(&env), &user, WRITZ_TIMELOCK))]);
    let c = claim(&env, &tx, 0, &user, &key, &pool, &depositor);
    let txid = try_consume(&client, &pool, &depositor, &c).unwrap();

    // Past its window the marker is archived, not deleted.
    let marker = crate::storage::DataKey::Consumed(Namespace::Writz, txid.clone(), 0);
    advance_ledgers(&env, spv_ttl(&env, &client.address, &marker) + 1);

    assert!(client.is_outpoint_consumed(&Namespace::Writz, &txid, &0));
    assert_eq!(try_consume(&client, &pool, &depositor, &c), Err(SPVError::OutpointAlreadyConsumed));
}

#[test]
fn an_archived_caller_outpoint_once_restored_still_refuses() {
    let env = Env::default();
    testnet_ledger(&env);
    let (client, _) = register_with_ttls(&env, TESTNET_TTL, TESTNET_TTL);
    let app = Address::generate(&env);
    let txid = BytesN::<32>::from_array(&env, &[7u8; 32]);
    client.consume_outpoint(&app, &txid, &3);

    let marker = crate::storage::DataKey::Consumed(Namespace::Caller(app.clone()), txid.clone(), 3);
    advance_ledgers(&env, spv_ttl(&env, &client.address, &marker) + 1);

    assert!(client.is_outpoint_consumed(&Namespace::Caller(app.clone()), &txid, &3));
    assert_eq!(client.try_consume_outpoint(&app, &txid, &3), Err(Ok(SPVError::OutpointAlreadyConsumed)));
}

#[test]
fn a_deposit_block_stays_provable_after_its_header_is_archived() {
    let env = Env::default();
    testnet_ledger(&env);
    let light = light_with_ttls(&env, TESTNET_TTL, TESTNET_TTL);
    let raw_tx = &payment_tx(0x42);
    let block_hash = submit_single_block(&env, &light, payment_root(&env, raw_tx));
    assert_eq!(register_payment_block(&env, &light, &block_hash, raw_tx), Ok(1));

    let key = crate::storage::DataKey::Header(block_hash.clone());
    advance_ledgers(&env, spv_ttl(&env, &light.client.address, &key) + 1);

    let branch = to_sdk_proof(&env, &[sha256d_bytes(&env, &coinbase_tx(0))]);
    let r = light.client.verify_transaction(&block_hash, &branch, &1, &Bytes::from_slice(&env, raw_tx), &1);
    assert_eq!(r.block_hash, block_hash);
    assert_eq!(r.block_height, CP_HEIGHT + 1);
}

#[test]
fn a_block_at_or_before_the_checkpoint_can_never_be_proven() {
    // A fresh instance anchored at a later checkpoint knows no earlier
    // block: the checkpoint itself is refused, and an earlier header cannot
    // be stored because its parent chain never reaches a stored header.
    let env = Env::default();
    let light = new_light(&env);
    assert_eq!(
        light.client.try_verify_transaction(
            &BytesN::<32>::from_array(&env, &CP_HASH),
            &Vec::new(&env),
            &0,
            &Bytes::from_slice(&env, b"tx"),
            &1
        ),
        Err(Ok(SPVError::BlockNotAfterCheckpoint)),
    );
    let older = mine_chain(&env, &[0x55u8; 32], &[[2u8; 32]], T0 - 600);
    assert_eq!(
        light.client.try_submit_headers(&to_sdk_headers(&env, &older)),
        Err(Ok(SPVError::UnknownParent)),
    );
    assert_eq!(
        light.client.try_verify_transaction(
            &hash_header(&env, &older[0]),
            &Vec::new(&env),
            &0,
            &Bytes::from_slice(&env, b"tx"),
            &1
        ),
        Err(Ok(SPVError::HeaderNotFound)),
    );
}

#[test]
fn refresh_ttl_extends_the_singletons_and_the_tip_header() {
    let env = Env::default();
    testnet_ledger(&env);
    let light = light_with_ttls(&env, TESTNET_TTL, TESTNET_TTL);
    let tip = submit_single_block(&env, &light, [3u8; 32]);
    advance_ledgers(&env, 50_000);
    let id = light.client.address.clone();
    let config_window = 90 * crate::LEDGERS_PER_DAY;
    assert!(spv_ttl(&env, &id, &crate::storage::DataKey::Config) < config_window);

    // A threshold of 0 never extends; these must reach their full windows.
    light.client.refresh_ttl();
    assert_eq!(spv_ttl(&env, &id, &crate::storage::DataKey::Config), config_window);
    assert_eq!(spv_ttl(&env, &id, &crate::storage::DataKey::Checkpoint), config_window);
    assert_eq!(spv_ttl(&env, &id, &crate::storage::DataKey::BestTip), config_window);
    assert_eq!(spv_ttl(&env, &id, &crate::storage::DataKey::Header(tip)), TESTNET_TTL);
}

#[test]
fn set_ttls_is_admin_only_and_bounded() {
    let env = Env::default();
    let (client, admin) = register_with_ttls(&env, MAINNET_TTL, MAINNET_TTL);
    let stranger = Address::generate(&env);
    assert_eq!(client.try_set_ttls(&stranger, &TESTNET_TTL, &TESTNET_TTL), Err(Ok(SPVError::Unauthorized)));
    for (h, c) in [
        (crate::MIN_ENTRY_TTL_LEDGERS - 1, TESTNET_TTL),
        (TESTNET_TTL, crate::MIN_ENTRY_TTL_LEDGERS - 1),
        (crate::MAX_ENTRY_TTL_LEDGERS + 1, TESTNET_TTL),
        (TESTNET_TTL, crate::MAX_ENTRY_TTL_LEDGERS + 1),
    ] {
        assert_eq!(client.try_set_ttls(&admin, &h, &c), Err(Ok(SPVError::InvalidEntryTtl)));
    }
    client.set_ttls(&admin, &crate::MIN_ENTRY_TTL_LEDGERS, &crate::MAX_ENTRY_TTL_LEDGERS);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn set_ttls_requires_the_admins_signature() {
    let env = Env::default();
    let (client, admin) = register_with_ttls(&env, MAINNET_TTL, MAINNET_TTL);
    env.set_auths(&[]);
    client.set_ttls(&admin, &TESTNET_TTL, &TESTNET_TTL);
}

#[test]
fn set_ttls_applies_to_the_next_header_and_marker() {
    let env = Env::default();
    let light = new_light(&env);
    let id = light.client.address.clone();
    let first = submit_single_block(&env, &light, [1u8; 32]);
    let window = 14 * crate::LEDGERS_PER_DAY;
    light.client.set_ttls(&light.admin, &window, &window);
    // The header stored before the change keeps its TTL.
    assert_eq!(spv_ttl(&env, &id, &crate::storage::DataKey::Header(first.clone())), MAINNET_TTL);
    // The next header and consumed marker get the new windows.
    let next = mine_chain(&env, &first.to_array(), &[[2u8; 32]], T0 + 2);
    light.client.submit_headers(&to_sdk_headers(&env, &next));
    let next_hash = hash_header(&env, &next[0]);
    assert_eq!(spv_ttl(&env, &id, &crate::storage::DataKey::Header(next_hash)), window);
    let app = Address::generate(&env);
    let txid = BytesN::<32>::from_array(&env, &[9u8; 32]);
    light.client.consume_outpoint(&app, &txid, &0);
    assert_eq!(spv_ttl(&env, &id, &crate::storage::DataKey::Consumed(Namespace::Caller(app), txid, 0)), window);
}

// ══════════════════════════════════════════════════════════════════════════════
// Contract instance and code TTL
// ══════════════════════════════════════════════════════════════════════════════
//
// All state lives in persistent entries, but the contract instance and its
// wasm code entry have their own TTLs. If either is archived, every call
// fails until someone restores it. They are kept on the Config window.

const CONFIG_WINDOW: u32 = 90 * crate::LEDGERS_PER_DAY;
const CONFIG_THRESHOLD: u32 = 30 * crate::LEDGERS_PER_DAY;

fn instance_ttl(env: &Env, id: &Address) -> u32 {
    use soroban_sdk::testutils::Deployer as _;
    env.deployer().get_contract_instance_ttl(id)
}

#[test]
fn constructor_extends_the_instance_to_the_config_window() {
    let env = Env::default();
    testnet_ledger(&env);
    let (client, _) = register_with_ttls(&env, TESTNET_TTL, TESTNET_TTL);
    assert_eq!(instance_ttl(&env, &client.address), CONFIG_WINDOW);
}

#[test]
fn submitting_headers_keeps_the_instance_live() {
    let env = Env::default();
    testnet_ledger(&env);
    let light = light_with_ttls(&env, TESTNET_TTL, TESTNET_TTL);
    let id = light.client.address.clone();
    advance_ledgers(&env, CONFIG_WINDOW - CONFIG_THRESHOLD + 1);
    assert!(instance_ttl(&env, &id) < CONFIG_THRESHOLD);
    submit_single_block(&env, &light, [3u8; 32]);
    assert_eq!(instance_ttl(&env, &id), CONFIG_WINDOW);
}

#[test]
fn refresh_ttl_extends_the_instance_to_the_full_window() {
    let env = Env::default();
    testnet_ledger(&env);
    let (client, _) = register_with_ttls(&env, TESTNET_TTL, TESTNET_TTL);
    advance_ledgers(&env, 100_000);
    assert!(instance_ttl(&env, &client.address) > CONFIG_THRESHOLD);
    client.refresh_ttl();
    assert_eq!(instance_ttl(&env, &client.address), CONFIG_WINDOW);
}

// ══════════════════════════════════════════════════════════════════════════════
// Reorgs that take more than one call
// ══════════════════════════════════════════════════════════════════════════════

/// Distinct Merkle roots for mined fixtures, one per block.
fn roots_tagged(tag: u8, n: usize) -> std::vec::Vec<[u8; 32]> {
    (0..n)
        .map(|i| {
            let mut r = [tag; 32];
            r[0] = i as u8;
            r[1] = (i >> 8) as u8;
            r
        })
        .collect()
}

/// Records the depth of a block whose Merkle root is `payment_root(payment)`,
/// from its coinbase `coinbase_tx(0)`. Returns the call's result.
fn register_payment_block(
    env: &Env,
    light: &Light<'_>,
    block: &BytesN<32>,
    payment: &[u8],
) -> Result<u32, SPVError> {
    let branch = to_sdk_proof(env, &[sha256d_bytes(env, payment)]);
    match light.client.try_register_block_depth(block, &Bytes::from_slice(env, &coinbase_tx(0)), &branch) {
        Ok(Ok(d)) => Ok(d),
        Err(Ok(e)) => Err(e),
        _ => panic!("unexpected invocation error"),
    }
}

/// `verify_transaction` for `payment` at index 1 of a block whose Merkle
/// root is `payment_root(payment)`, after recording the block's depth.
fn verify_payment(
    env: &Env,
    light: &Light<'_>,
    block: &BytesN<32>,
    payment: &[u8],
) -> Result<SpvVerificationResult, SPVError> {
    let _ = register_payment_block(env, light, block, payment);
    let branch = to_sdk_proof(env, &[sha256d_bytes(env, &coinbase_tx(0))]);
    match light.client.try_verify_transaction(block, &branch, &1, &Bytes::from_slice(env, payment), &1) {
        Ok(Ok(r)) => Ok(r),
        Err(Ok(e)) => Err(e),
        _ => panic!("unexpected invocation error"),
    }
}

/// Calls `continue_reorg` until it reports nothing pending; returns the number of calls.
fn finish_reorg(light: &Light<'_>) -> u32 {
    let mut calls = 0;
    loop {
        calls += 1;
        assert!(calls <= 20, "a pending reorg must finish in a bounded number of calls");
        if !light.client.continue_reorg() {
            break;
        }
    }
    assert!(light.client.get_pending_reorg().is_none());
    calls
}

#[derive(Clone, Copy)]
enum Order {
    /// The fork in runs of 16 headers, the most one call accepts.
    Chunked,
    /// Every header of the fork in its own call.
    OneByOne,
    /// The fork up to equal work first, then 16 heavier headers in one call.
    Overshoot,
}

/// Chain A of `depth + 5` blocks on the checkpoint, then a heavier fork B
/// that leaves A at height `CP_HEIGHT + 5`, `depth` blocks below A's tip,
/// submitted in `order`. While the switch is pending every proof is refused;
/// once it completes B is the best chain at every height above the fork and
/// A's blocks above the fork are no longer provable.
fn deep_reorg_is_adopted(depth: usize, order: Order) {
    let env = Env::default();
    let light = new_light(&env);

    let raw_a = payment_tx(0xa5);
    let raw_b = payment_tx(0xb5);
    let mut roots_a = roots_tagged(0xa0, depth + 5);
    roots_a[5] = payment_root(&env, &raw_a);
    let a = mine_chain(&env, &CP_HASH, &roots_a, T0 + 1);
    for c in a.chunks(16) {
        light.client.submit_headers(&to_sdk_headers(&env, c));
    }
    let a_tip = light.client.get_best_tip().unwrap();
    assert_eq!(a_tip.height, CP_HEIGHT + 5 + depth as u32);

    let fork = hash_header(&env, &a[4]).to_array();
    let mut roots_b = roots_tagged(0xb0, depth + 16);
    roots_b[0] = payment_root(&env, &raw_b);
    let b = mine_chain(&env, &fork, &roots_b, T0 + 10_000);
    let b_first = hash_header(&env, &b[0]);

    let mut saw_pending = false;
    let mut submit = |headers: &[BytesN<80>]| {
        light.client.submit_headers(&to_sdk_headers(&env, headers));
        if light.client.get_pending_reorg().is_some() {
            saw_pending = true;
            assert_eq!(verify_payment(&env, &light, &b_first, &raw_b), Err(SPVError::ReorgPending));
        }
    };
    match order {
        Order::Chunked => b.chunks(16).for_each(&mut submit),
        Order::OneByOne => b.iter().for_each(|h| submit(core::slice::from_ref(h))),
        Order::Overshoot => {
            b[..depth].chunks(16).for_each(&mut submit);
            assert_eq!(light.client.get_best_tip().unwrap().hash, a_tip.hash, "equal work does not switch");
            submit(&b[depth..]);
        }
    }
    finish_reorg(&light);
    assert!(saw_pending, "a switch this deep must take more than one call");

    let tip = light.client.get_best_tip().unwrap();
    assert_eq!(tip.hash, hash_header(&env, b.last().unwrap()));
    assert_eq!(tip.height, CP_HEIGHT + 5 + depth as u32 + 16);
    for (i, h) in b.iter().enumerate() {
        assert_eq!(
            light.client.get_canonical_hash(&(CP_HEIGHT + 6 + i as u32)),
            Some(hash_header(&env, h)),
            "height {}",
            CP_HEIGHT + 6 + i as u32
        );
    }
    assert_eq!(light.client.get_canonical_hash(&(CP_HEIGHT + 5)), Some(hash_header(&env, &a[4])));
    assert_eq!(light.client.get_canonical_hash(&(tip.height + 1)), None);

    let proven = verify_payment(&env, &light, &b_first, &raw_b).expect("B's block is provable");
    assert_eq!(proven.confirmations, depth as u32 + 16);
    assert_eq!(
        verify_payment(&env, &light, &hash_header(&env, &a[5]), &raw_a),
        Err(SPVError::NotOnBestChain)
    );
}

#[test]
fn reorg_of_25_is_adopted_in_chunks() {
    deep_reorg_is_adopted(25, Order::Chunked);
}

#[test]
fn reorg_of_25_is_adopted_one_header_at_a_time() {
    deep_reorg_is_adopted(25, Order::OneByOne);
}

#[test]
fn reorg_of_25_is_adopted_when_the_fork_overtakes_in_one_call() {
    deep_reorg_is_adopted(25, Order::Overshoot);
}

#[test]
fn reorg_of_60_is_adopted_in_chunks() {
    deep_reorg_is_adopted(60, Order::Chunked);
}

#[test]
fn reorg_of_60_is_adopted_one_header_at_a_time() {
    deep_reorg_is_adopted(60, Order::OneByOne);
}

#[test]
fn reorg_of_60_is_adopted_when_the_fork_overtakes_in_one_call() {
    deep_reorg_is_adopted(60, Order::Overshoot);
}

/// While a switch is pending even a block below the fork point, on both
/// chains, is refused; once `continue_reorg` completes it the same proof
/// passes with the new depth.
#[test]
fn verify_transaction_is_refused_while_a_reorg_is_pending() {
    let env = Env::default();
    let light = new_light(&env);

    let raw = payment_tx(0x5a);
    let mut roots_a = roots_tagged(0xa0, 40);
    roots_a[0] = payment_root(&env, &raw);
    let a = mine_chain(&env, &CP_HASH, &roots_a, T0 + 1);
    for c in a.chunks(16) {
        light.client.submit_headers(&to_sdk_headers(&env, c));
    }
    let shared = hash_header(&env, &a[0]);
    assert_eq!(verify_payment(&env, &light, &shared, &raw).unwrap().confirmations, 40);

    let b = mine_chain(&env, &shared.to_array(), &roots_tagged(0xb0, 48), T0 + 10_000);
    for c in b[..32].chunks(16) {
        light.client.submit_headers(&to_sdk_headers(&env, c));
    }
    assert_eq!(light.client.get_best_tip().unwrap().height, CP_HEIGHT + 40);
    light.client.submit_headers(&to_sdk_headers(&env, &b[32..48]));

    let pending = light.client.get_pending_reorg().expect("48 index writes do not fit in one call");
    assert_eq!(light.client.get_best_tip().unwrap().height, CP_HEIGHT + 49);
    assert_eq!(verify_payment(&env, &light, &shared, &raw), Err(SPVError::ReorgPending));
    // Slots the switch has not reached yet are not reported as canonical.
    assert_eq!(light.client.get_canonical_hash(&pending.next_height), None);

    finish_reorg(&light);
    assert_eq!(verify_payment(&env, &light, &shared, &raw).unwrap().confirmations, 49);
}

/// `continue_reorg` adds no data, so it needs no authorization even with a
/// submitter configured, and without a pending switch it changes nothing.
#[test]
fn continue_reorg_is_permissionless_and_idle_without_a_pending_reorg() {
    let env = Env::default();
    let light = new_light(&env);
    assert!(!light.client.continue_reorg());

    let a = mine_chain(&env, &CP_HASH, &roots_tagged(0xa0, 30), T0 + 1);
    for c in a.chunks(16) {
        light.client.submit_headers(&to_sdk_headers(&env, c));
    }
    let b = mine_chain(&env, &CP_HASH, &roots_tagged(0xb0, 32), T0 + 10_000);
    light.client.submit_headers(&to_sdk_headers(&env, &b[..16]));
    light.client.submit_headers(&to_sdk_headers(&env, &b[16..]));
    assert!(light.client.get_pending_reorg().is_some());

    light.client.set_submitter(&light.admin, &Some(Address::generate(&env)));
    assert!(!light.client.continue_reorg());
    assert!(env.auths().is_empty(), "continue_reorg must not require any authorization");
    assert_eq!(light.client.get_best_tip().unwrap().hash, hash_header(&env, &b[31]));
}

/// Headers that extend the new chain while its switch is pending are stored
/// and kept as the next tip; it is adopted once the switch completes.
#[test]
fn a_heavier_tip_submitted_during_a_pending_reorg_is_adopted_after_it() {
    let env = Env::default();
    let light = new_light(&env);

    let a = mine_chain(&env, &CP_HASH, &roots_tagged(0xa0, 60), T0 + 1);
    for c in a.chunks(16) {
        light.client.submit_headers(&to_sdk_headers(&env, c));
    }
    let b = mine_chain(&env, &CP_HASH, &roots_tagged(0xb0, 80), T0 + 10_000);
    for c in b[..64].chunks(16) {
        light.client.submit_headers(&to_sdk_headers(&env, c));
    }
    assert!(light.client.get_pending_reorg().is_some());
    let switching_to = light.client.get_best_tip().unwrap();
    assert_eq!(switching_to.hash, hash_header(&env, &b[63]));

    // The next run extends B: it is stored, and the switch in progress
    // comes first.
    light.client.submit_headers(&to_sdk_headers(&env, &b[64..80]));
    let pending = light.client.get_pending_reorg().expect("still switching");
    assert_eq!(light.client.get_best_tip().unwrap().hash, switching_to.hash);
    assert_eq!(pending.candidate, Some(hash_header(&env, &b[79])));

    finish_reorg(&light);
    assert_eq!(light.client.get_best_tip().unwrap().hash, hash_header(&env, &b[79]));
    for (i, h) in b.iter().enumerate() {
        assert_eq!(light.client.get_canonical_hash(&(CP_HEIGHT + 1 + i as u32)), Some(hash_header(&env, h)));
    }
}

// ── Shorter but heavier forks ────────────────────────────────────────────────

/// Native double SHA-256 for mining at real (not regtest-easy) targets,
/// where hashing through the host would take far too long.
fn native_sha256d(data: &[u8]) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    Sha256::digest(Sha256::digest(data)).into()
}

/// Big-endian 256-bit target of compact `bits` (exponent >= 3).
fn native_target_be(bits: u32) -> [u8; 32] {
    let exp = (bits >> 24) as usize;
    let mant = bits & 0x007f_ffff;
    let m = [(mant >> 16) as u8, (mant >> 8) as u8, mant as u8];
    let mut t = [0u8; 32];
    for (k, byte) in m.iter().enumerate() {
        let pos = 32 + k;
        if pos >= exp && pos - exp < 32 {
            t[pos - exp] = *byte;
        }
    }
    t
}

/// Mines a header at `bits` natively; the contract's own check must agree.
fn native_mine(env: &Env, bits: u32, prev: &[u8; 32], root: &[u8; 32], time: u32) -> BytesN<80> {
    let target = native_target_be(bits);
    let mut buf = [0u8; 80];
    buf[0..4].copy_from_slice(&1i32.to_le_bytes());
    buf[4..36].copy_from_slice(prev);
    buf[36..68].copy_from_slice(root);
    buf[68..72].copy_from_slice(&time.to_le_bytes());
    buf[72..76].copy_from_slice(&bits.to_le_bytes());
    for nonce in 0u32..=u32::MAX {
        buf[76..80].copy_from_slice(&nonce.to_le_bytes());
        let mut h = native_sha256d(&buf);
        h.reverse();
        if h < target {
            let header = BytesN::<80>::from_array(env, &buf);
            validate_proof_of_work(env, &header).expect("contract disagrees with the native miner");
            return header;
        }
    }
    panic!("nonce space exhausted");
}

/// Mines `n` headers at `bits` after `prev` with roots `roots[i]` and times `t0 + i`.
fn native_chain(env: &Env, bits: u32, prev: &[u8; 32], roots: &[[u8; 32]], t0: u32) -> std::vec::Vec<BytesN<80>> {
    let mut out = std::vec::Vec::new();
    let mut prev = *prev;
    for (i, root) in roots.iter().enumerate() {
        let h = native_mine(env, bits, &prev, root, t0 + i as u32);
        prev = hash_header(env, &h).to_array();
        out.push(h);
    }
    out
}

/// A shorter fork can carry more work when it crosses a retarget after a
/// fast period: its post-boundary blocks are four times harder. The light
/// client runs on proof-of-work limit 0x1e2fffff (target about 2^237.6): low
/// enough that a four-times-harder retarget does not overflow 256 bits, high
/// enough to mine in a unit test. The checkpoint sits at 2014, so 2016 is
/// a boundary.
///
/// Chain A: 11 blocks 2015..=2025 after a slow period (difficulty unchanged).
/// Fork B from the checkpoint: 2015 timestamped 90 s into the period, so
/// 2016..=2018 retarget four times harder; B's tip is lower than A's but
/// carries more work. Then A grows to 2028 and wins again.
#[test]
fn a_shorter_heavier_fork_and_the_switch_back_leave_no_stale_index_slot() {
    const BITS: u32 = 0x1e2f_ffff;
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(LEDGER_NOW);
    let admin = Address::generate(&env);
    let id = env.register(BitcoinSpvContract, (admin.clone(), BITS, MAINNET_TTL, MAINNET_TTL));
    let client = BitcoinSpvContractClient::new(&env, &id);
    client.set_checkpoint(&admin, &2014, &BytesN::<32>::from_array(&env, &CP_HASH), &BITS, &(T0 + 10), &T0);
    let light = Light { client, admin };

    let raw_a = payment_tx(0xa5);
    let raw_b = payment_tx(0xb5);
    let mut roots_a = roots_tagged(0xa0, 11);
    roots_a[1] = payment_root(&env, &raw_a);
    let a = native_chain(&env, BITS, &CP_HASH, &roots_a, T0 + 6_048_000);
    for c in a.chunks(16) {
        light.client.submit_headers(&to_sdk_headers(&env, c));
    }
    let a_tip = light.client.get_best_tip().unwrap();
    assert_eq!(a_tip.height, 2025);

    let b2015 = native_mine(&env, BITS, &CP_HASH, &[0xb0; 32], T0 + 100);
    let b2015_entry = HeaderEntry {
        prev: BytesN::from_array(&env, &CP_HASH),
        merkle_root: BytesN::from_array(&env, &[0xb0; 32]),
        height: 2015,
        bits: BITS,
        time: T0 + 100,
        period_start_time: T0,
        chainwork: U256::from_u32(&env, 0),
    };
    let hard = expected_bits(&env, &b2015_entry, 2016, &bits_to_target(&env, BITS).unwrap()).unwrap();
    assert_ne!(hard, BITS, "the retarget must make B harder");
    let mut roots_b = roots_tagged(0xc0, 3);
    roots_b[0] = payment_root(&env, &raw_b);
    let mut b = std::vec![b2015];
    b.extend(native_chain(&env, hard, &hash_header(&env, &b[0]).to_array(), &roots_b, T0 + 200));

    // B takes over and the best height falls from 2025 to 2018.
    assert_eq!(light.client.submit_headers(&to_sdk_headers(&env, &b)), 2018);
    assert!(light.client.get_best_tip().unwrap().chainwork > a_tip.chainwork);
    assert!(light.client.get_pending_reorg().is_none());
    for (i, h) in b.iter().enumerate() {
        assert_eq!(light.client.get_canonical_hash(&(2015 + i as u32)), Some(hash_header(&env, h)));
    }
    for height in 2019..=2025 {
        assert_eq!(light.client.get_canonical_hash(&height), None, "slot {height} above the tip");
    }
    let b2016 = hash_header(&env, &b[1]);
    assert_eq!(verify_payment(&env, &light, &b2016, &raw_b).unwrap().confirmations, 3);
    assert_eq!(
        verify_payment(&env, &light, &hash_header(&env, &a[1]), &raw_a),
        Err(SPVError::NotOnBestChain)
    );

    // A grows to 2028 and wins again.
    let a_more = native_chain(&env, BITS, &a_tip.hash.to_array(), &roots_tagged(0xd0, 3), T0 + 6_048_100);
    assert_eq!(light.client.submit_headers(&to_sdk_headers(&env, &a_more)), 2028);
    finish_reorg(&light);

    for (i, h) in a.iter().chain(a_more.iter()).enumerate() {
        assert_eq!(light.client.get_canonical_hash(&(2015 + i as u32)), Some(hash_header(&env, h)));
    }
    for h in &b {
        assert_eq!(
            verify_payment(&env, &light, &hash_header(&env, h), &raw_b),
            Err(SPVError::NotOnBestChain),
            "no block of the abandoned branch stays provable"
        );
    }
    assert_eq!(verify_payment(&env, &light, &hash_header(&env, &a[1]), &raw_a).unwrap().confirmations, 13);
}

// ── Median time past ─────────────────────────────────────────────────────────

/// From the 11th block after the checkpoint on, all 11 previous timestamps
/// are known and a header must be later than their median, as in Bitcoin.
#[test]
fn a_header_not_after_the_median_time_past_is_rejected() {
    let env = Env::default();
    let light = new_light(&env);

    // Heights 101..=110 at T0+1..=T0+10; with the checkpoint (T0) the 11
    // timestamps before height 111 have median T0+5.
    let chain = mine_chain(&env, &CP_HASH, &roots_tagged(0xa0, 10), T0 + 1);
    light.client.submit_headers(&to_sdk_headers(&env, &chain));
    let tip = hash_header(&env, &chain[9]).to_array();

    let at_median = mine_valid_header(&env, &tip, &[0xee; 32], T0 + 5);
    assert_eq!(
        light.client.try_submit_headers(&to_sdk_headers(&env, &[at_median])),
        Err(Ok(SPVError::TimestampNotAfterMedianTimePast)),
    );
    let after_median = mine_valid_header(&env, &tip, &[0xee; 32], T0 + 6);
    assert_eq!(light.client.submit_headers(&to_sdk_headers(&env, &[after_median])), CP_HEIGHT + 11);
}

/// Closer to the checkpoint some of the 11 timestamps are unknown, and a
/// median of fewer could reject a valid block, so the rule is not applied.
#[test]
fn median_time_past_is_not_applied_within_11_blocks_of_the_checkpoint() {
    let env = Env::default();
    let light = new_light(&env);

    let chain = mine_chain(&env, &CP_HASH, &roots_tagged(0xa0, 9), T0 + 1);
    light.client.submit_headers(&to_sdk_headers(&env, &chain));
    let earlier = mine_valid_header(&env, &hash_header(&env, &chain[8]).to_array(), &[0xee; 32], T0 - 1_000);
    assert_eq!(light.client.submit_headers(&to_sdk_headers(&env, &[earlier])), CP_HEIGHT + 10);
}

// ── Per-call resources ───────────────────────────────────────────────────────

/// The heaviest calls stay inside the per-transaction limits the SDK's test
/// environment enforces on every call (its mainnet snapshot, stricter than
/// the live network's 200 written and 400 footprint entries). Prints the
/// figures (`cargo test -p bitcoin-spv reorg_call_resources -- --nocapture`).
#[test]
fn reorg_call_resources() {
    const MAX_WRITES: u32 = 50;
    const MAX_FOOTPRINT: u32 = 100;
    const MAX_WRITE_BYTES: u32 = 132_096;
    let env = Env::default();
    let light = new_light(&env);
    let report = |name: &str| {
        let r = env.cost_estimate().resources();
        let footprint = r.disk_read_entries + r.memory_read_entries + r.write_entries;
        std::println!(
            "{name:<34} cpu {:>10}  writes {:>2}  footprint {:>3}  write bytes {:>5}",
            r.instructions, r.write_entries, footprint, r.write_bytes
        );
        assert!(r.write_entries <= MAX_WRITES, "{name}: writes");
        assert!(footprint <= MAX_FOOTPRINT, "{name}: footprint");
        assert!(r.write_bytes <= MAX_WRITE_BYTES, "{name}: write bytes");
    };

    let a = mine_chain(&env, &CP_HASH, &roots_tagged(0xa0, 48), T0 + 1);
    for c in a.chunks(16) {
        light.client.submit_headers(&to_sdk_headers(&env, c));
    }
    report("submit 16 new headers, tip extended");

    // A fork from the checkpoint: 48 lighter headers, then 16 heavier ones
    // start a switch whose walk reaches far below the call's own headers.
    let b = mine_chain(&env, &CP_HASH, &roots_tagged(0xb0, 81), T0 + 10_000);
    for c in b[..48].chunks(16) {
        light.client.submit_headers(&to_sdk_headers(&env, c));
    }
    light.client.submit_headers(&to_sdk_headers(&env, &b[48..64]));
    report("submit 16 new headers, switch");
    assert!(light.client.get_pending_reorg().is_some());
    // 15 known headers and one new one: the walk runs through stored headers.
    light.client.submit_headers(&to_sdk_headers(&env, &b[49..65]));
    report("submit 15 known + 1 new, pending");
    assert!(light.client.get_pending_reorg().is_some());
    light.client.continue_reorg();
    report("continue_reorg");
    finish_reorg(&light);
    light.client.submit_headers(&to_sdk_headers(&env, &b[65..81]));
    report("submit 16 new headers after switch");

    let raw = payment_tx(0x5a);
    let c = mine_chain(&env, &hash_header(&env, &b[80]).to_array(), &[payment_root(&env, &raw)], T0 + 20_000);
    light.client.submit_headers(&to_sdk_headers(&env, &c));
    verify_payment(&env, &light, &hash_header(&env, &c[0]), &raw).unwrap();
    report("verify_transaction");
}

// ── A real Signet block ──────────────────────────────────────────────────────

/// Signet block 290,001 (30 transactions, tree depth 5), its parent as the
/// checkpoint, its coinbase and one payment, both without witness data, with
/// their Merkle branches in internal byte order, as served by a public
/// Signet Esplora.
const SIGNET_POW_LIMIT: u32 = 0x1e03_77ae;
const SIGNET_CP_HEIGHT: u32 = 290_000;
const SIGNET_CP_HASH: &str = "0000000577f2741bb30cd9d39d6d71b023afbeb9764f6260786a97969d5c9ac0";
const SIGNET_CP_BITS: u32 = 0x1d15_7c9b;
const SIGNET_CP_TIME: u32 = 1_770_163_902;
const SIGNET_PERIOD_START: u32 = 1_769_157_340;
const SIGNET_HEADER: &str = "00000020c09a5c9d96976a7860624f76b9beaf23b0716d9dd3d90cb31b74f277050000003e833f44ffe47c38659a40bad6354b5449967d17fcd2a277cb7e259109c6c2df159182699b7c151db87eba0a";
const SIGNET_COINBASE: &str = "02000000010000000000000000000000000000000000000000000000000000000000000000ffffffff0f03d16c040a2f7369676e65743a332ffeffffff023a2d0c95000000001600141ebfbc64c4d28f44c7afac95df51b1281986e6de0000000000000000776a24aa21a9edfff6eca52eb2e9bc3e3203291814c9d7f8e34d0b4c11c7189dcbb96e8f9d27bb4c4fecc7daa24900473044022040c331b01fff28118ca74d835964762440e067d23133434ead5f0ca53a50589f02203aed400019f920218a1dfb596a6c1b3e4881da5fbd136f16d3e9cf2f3666d4cc0100d06c0400";
const SIGNET_COINBASE_BRANCH: [&str; 5] = [
    "a77cd9e72ba6ff9e2a384b8d4683a9cd7d3c3d5b19e4fe6c550ef8b35bdbd647",
    "e0bd7b6fecedc16d98a45df520630987ff1a639cd44e262875a85edcb6f21b1c",
    "21aaeb66672e39d549a55465a1c723dbfca9775eedd5d3855277651ba8164933",
    "072793deaabd6b2904e7a9a62b05e25e7ac69049b84ae6c6b559626dcf48d410",
    "d1dd7b190ba7c4108862d726a484add451f90715f43fab4e6c270aad3aa2a597",
];
const SIGNET_TX_INDEX: u32 = 17;
const SIGNET_TX: &str = "02000000011b2ea8f5b717490a30c23240cd0c333fa35375ebd26a072eb62613e220812c370000000000fdffffff022f2f068e180000002251204875e52611f7c3233ce8633a79baea5bea760ce36b3f49308b655b92c101d1060000000000000000116a0f626974636f696e646576732e78797ad06c0400";
const SIGNET_TX_BRANCH: [&str; 5] = [
    "1b2ea8f5b717490a30c23240cd0c333fa35375ebd26a072eb62613e220812c37",
    "ccecd4f8700191c0f9e653bcff11c787bef0caca5bba5ff5c7f3980106be22dc",
    "e83defe9be5ffbd9246c2696026e51be58c20d337d6aa0d44e7312a644ca5dec",
    "5cb0707c284d452b223912892fbb9b1471a08afa2fc172f35ef8168c00568bda",
    "7646f25d07f4ab693e703cff5aea217dfc1347c17af621f4e105cce99fa616e3",
];

fn hex_bytes(env: &Env, s: &str) -> Bytes {
    let v: std::vec::Vec<u8> = s.as_bytes().chunks(2).map(|c| (nibble(c[0]) << 4) | nibble(c[1])).collect();
    Bytes::from_slice(env, &v)
}

fn hex_branch(env: &Env, branch: &[&str]) -> Vec<BytesN<32>> {
    let mut v = Vec::new(env);
    for h in branch {
        v.push_back(BytesN::from_array(env, &hex32(h)));
    }
    v
}

/// A Signet light client anchored at block 290,000 holding block 290,001.
/// Returns the client and the block's hash in internal byte order.
fn signet_light(env: &Env) -> (BitcoinSpvContractClient<'_>, BytesN<32>) {
    env.mock_all_auths();
    env.ledger().set_timestamp(SIGNET_CP_TIME as u64 + 3_600);
    let admin = Address::generate(env);
    let id = env.register(BitcoinSpvContract, (admin.clone(), SIGNET_POW_LIMIT, MAINNET_TTL, MAINNET_TTL));
    let client = BitcoinSpvContractClient::new(env, &id);
    let mut cp_hash = hex32(SIGNET_CP_HASH);
    cp_hash.reverse();
    client.set_checkpoint(
        &admin,
        &SIGNET_CP_HEIGHT,
        &BytesN::from_array(env, &cp_hash),
        &SIGNET_CP_BITS,
        &SIGNET_CP_TIME,
        &SIGNET_PERIOD_START,
    );
    let header: BytesN<80> = hex_bytes(env, SIGNET_HEADER).try_into().unwrap();
    let mut headers = Vec::new(env);
    headers.push_back(header.clone());
    assert_eq!(client.submit_headers(&headers), SIGNET_CP_HEIGHT + 1);
    (client, hash_header(env, &header))
}

fn signet_coinbase(env: &Env) -> (Bytes, Vec<BytesN<32>>) {
    (hex_bytes(env, SIGNET_COINBASE), hex_branch(env, &SIGNET_COINBASE_BRANCH))
}

fn signet_payment(env: &Env) -> (Bytes, Vec<BytesN<32>>) {
    (hex_bytes(env, SIGNET_TX), hex_branch(env, &SIGNET_TX_BRANCH))
}

/// The Signet light client with block 290,001's depth recorded.
fn signet_light_with_depth(env: &Env) -> (BitcoinSpvContractClient<'_>, BytesN<32>) {
    let (spv, block) = signet_light(env);
    let (coinbase, branch) = signet_coinbase(env);
    assert_eq!(spv.register_block_depth(&block, &coinbase, &branch), 5);
    (spv, block)
}

fn padded(env: &Env, branch: &Vec<BytesN<32>>, len: u32) -> Vec<BytesN<32>> {
    let mut v = branch.clone();
    while v.len() < len {
        v.push_back(BytesN::from_array(env, &[0x33; 32]));
    }
    v
}

#[test]
fn signet_payment_proves_at_its_true_index_and_depth() {
    let env = Env::default();
    let (spv, block) = signet_light_with_depth(&env);
    assert_eq!(spv.get_block_depth(&block), Some(5));
    let (tx, branch) = signet_payment(&env);
    let r = spv.verify_transaction(&block, &branch, &SIGNET_TX_INDEX, &tx, &1);
    assert_eq!(r.block_height, SIGNET_CP_HEIGHT + 1);
    assert_eq!(r.txid, sha256d(&env, &tx));
}

#[test]
fn signet_payment_at_a_phantom_index_is_refused() {
    let env = Env::default();
    let (spv, block) = signet_light_with_depth(&env);
    let (tx, branch) = signet_payment(&env);
    // 49 = 17 + 2^5: the same branch folds to the same root, but 49 is not a
    // leaf of a tree of depth 5.
    assert_eq!(
        spv.try_verify_transaction(&block, &branch, &(SIGNET_TX_INDEX + 32), &tx, &1),
        Err(Ok(SPVError::TxIndexOutOfRange)),
    );
}

#[test]
fn tx_index_out_of_range_for_the_branch_is_refused() {
    let env = Env::default();
    let (spv, block) = signet_light_with_depth(&env);
    let (tx, _) = signet_payment(&env);
    // An empty branch fits only index 0.
    assert_eq!(
        spv.try_verify_transaction(&block, &Vec::new(&env), &1, &tx, &1),
        Err(Ok(SPVError::TxIndexOutOfRange)),
    );
    assert_eq!(
        spv.try_verify_transaction(&block, &Vec::new(&env), &u32::MAX, &tx, &1),
        Err(Ok(SPVError::TxIndexOutOfRange)),
    );
}

#[test]
fn branch_longer_than_24_is_refused() {
    let env = Env::default();
    let (spv, block) = signet_light_with_depth(&env);
    let (tx, branch) = signet_payment(&env);
    assert_eq!(
        spv.try_verify_transaction(&block, &padded(&env, &branch, 25), &SIGNET_TX_INDEX, &tx, &1),
        Err(Ok(SPVError::MerkleProofTooLong)),
    );
}

#[test]
fn branch_shorter_than_the_block_depth_is_refused() {
    let env = Env::default();
    let (spv, block) = signet_light_with_depth(&env);
    let (tx, branch) = signet_payment(&env);
    let short = branch.slice(0..4);
    assert_eq!(
        spv.try_verify_transaction(&block, &short, &(SIGNET_TX_INDEX % 16), &tx, &1),
        Err(Ok(SPVError::MerkleDepthMismatch)),
    );
}

#[test]
fn branch_longer_than_the_block_depth_is_refused() {
    let env = Env::default();
    let (spv, block) = signet_light_with_depth(&env);
    let (tx, branch) = signet_payment(&env);
    assert_eq!(
        spv.try_verify_transaction(&block, &padded(&env, &branch, 6), &SIGNET_TX_INDEX, &tx, &1),
        Err(Ok(SPVError::MerkleDepthMismatch)),
    );
}

#[test]
fn a_proof_before_the_block_depth_is_recorded_is_refused() {
    let env = Env::default();
    let (spv, block) = signet_light(&env);
    assert_eq!(spv.get_block_depth(&block), None);
    let (tx, branch) = signet_payment(&env);
    assert_eq!(
        spv.try_verify_transaction(&block, &branch, &SIGNET_TX_INDEX, &tx, &1),
        Err(Ok(SPVError::BlockDepthUnknown)),
    );
}

#[test]
fn register_block_depth_refuses_a_malformed_coinbase() {
    let env = Env::default();
    let (spv, block) = signet_light(&env);
    let (coinbase, branch) = signet_coinbase(&env);
    let mutate = |at: u32, byte: u8| {
        let mut c = coinbase.clone();
        c.set(at, byte);
        c
    };
    let mut witness = coinbase.slice(0..4);
    witness.extend_from_array(&[0x00, 0x01]);
    witness.append(&coinbase.slice(4..));
    let cases = [
        ("empty", Bytes::new(&env)),
        ("64 bytes", coinbase.slice(0..64)),
        ("witness serialization", witness),
        ("two inputs", mutate(4, 0x02)),
        ("previous txid not null", mutate(20, 0x01)),
        ("previous index not 0xFFFFFFFF", mutate(40, 0xfe)),
        ("a payment, not a coinbase", hex_bytes(&env, SIGNET_TX)),
    ];
    for (name, raw) in cases {
        assert_eq!(
            spv.try_register_block_depth(&block, &raw, &branch),
            Err(Ok(SPVError::CoinbaseMalformed)),
            "{name}"
        );
    }
    assert_eq!(spv.get_block_depth(&block), None);
}

#[test]
fn register_block_depth_refuses_a_branch_longer_than_24() {
    let env = Env::default();
    let (spv, block) = signet_light(&env);
    let (coinbase, branch) = signet_coinbase(&env);
    assert_eq!(
        spv.try_register_block_depth(&block, &coinbase, &padded(&env, &branch, 25)),
        Err(Ok(SPVError::MerkleProofTooLong)),
    );
    // Checked before anything else, including whether the block is stored.
    assert_eq!(
        spv.try_register_block_depth(&BytesN::from_array(&env, &[0x99; 32]), &Bytes::new(&env), &padded(&env, &branch, 25)),
        Err(Ok(SPVError::MerkleProofTooLong)),
    );
}

#[test]
fn register_block_depth_refuses_a_coinbase_that_does_not_fold_to_the_root() {
    let env = Env::default();
    let (spv, block) = signet_light(&env);
    let (coinbase, branch) = signet_coinbase(&env);
    let mut wrong = branch.clone();
    wrong.set(2, BytesN::from_array(&env, &[0x44; 32]));
    for b in [wrong, branch.slice(0..4), padded(&env, &branch, 6)] {
        assert_eq!(
            spv.try_register_block_depth(&block, &coinbase, &b),
            Err(Ok(SPVError::MerkleProofInvalid)),
        );
    }
    assert_eq!(spv.get_block_depth(&block), None);
}

#[test]
fn register_block_depth_refuses_an_unknown_block_and_the_checkpoint() {
    let env = Env::default();
    let (spv, _) = signet_light(&env);
    let (coinbase, branch) = signet_coinbase(&env);
    assert_eq!(
        spv.try_register_block_depth(&BytesN::from_array(&env, &[0x99; 32]), &coinbase, &branch),
        Err(Ok(SPVError::HeaderNotFound)),
    );
    let mut cp = hex32(SIGNET_CP_HASH);
    cp.reverse();
    assert_eq!(
        spv.try_register_block_depth(&BytesN::from_array(&env, &cp), &coinbase, &branch),
        Err(Ok(SPVError::BlockNotAfterCheckpoint)),
    );
}

#[test]
fn register_block_depth_is_idempotent_and_never_changes_a_recorded_depth() {
    let env = Env::default();
    let (spv, block) = signet_light_with_depth(&env);
    let (coinbase, branch) = signet_coinbase(&env);
    assert_eq!(spv.register_block_depth(&block, &coinbase, &branch), 5);
    // A recorded depth is returned as is, whatever the call carries.
    assert_eq!(spv.register_block_depth(&block, &coinbase, &branch.slice(0..4)), 5);
    assert_eq!(spv.register_block_depth(&block, &Bytes::new(&env), &padded(&env, &branch, 6)), 5);
    assert_eq!(spv.get_block_depth(&block), Some(5));
    let (tx, payment_branch) = signet_payment(&env);
    spv.verify_transaction(&block, &payment_branch, &SIGNET_TX_INDEX, &tx, &1);
}

/// Depth is recorded per block hash: a fork block at the same height keeps
/// its own depth and does not change what a best-chain proof must match.
#[test]
fn a_fork_block_depth_does_not_affect_a_best_chain_proof() {
    let env = Env::default();
    let light = new_light(&env);

    // Fork A: one transaction (depth 0). Best chain B: two (depth 1), heavier.
    let fork_coinbase = coinbase_tx(0xaa);
    let txs = block_txs(2);
    let txids: std::vec::Vec<[u8; 32]> = txs.iter().map(|t| sha256d_bytes(&env, t)).collect();
    let chain_a = mine_chain(&env, &CP_HASH, &[sha256d_bytes(&env, &fork_coinbase)], T0 + 1);
    let chain_b = mine_chain(&env, &CP_HASH, &[compute_merkle_root(&env, &txids), [0xb1; 32]], T0 + 100);
    light.client.submit_headers(&to_sdk_headers(&env, &chain_a));
    light.client.submit_headers(&to_sdk_headers(&env, &chain_b));
    let a = hash_header(&env, &chain_a[0]);
    let b = hash_header(&env, &chain_b[0]);
    assert_eq!(light.client.get_canonical_hash(&(CP_HEIGHT + 1)), Some(b.clone()));

    let empty = Vec::new(&env);
    assert_eq!(light.client.register_block_depth(&a, &Bytes::from_slice(&env, &fork_coinbase), &empty), 0);
    let cb_proof = to_sdk_proof(&env, &compute_merkle_proof(&env, &txids, 0));
    assert_eq!(light.client.register_block_depth(&b, &Bytes::from_slice(&env, &txs[0]), &cb_proof), 1);
    assert_eq!(light.client.get_block_depth(&a), Some(0));
    assert_eq!(light.client.get_block_depth(&b), Some(1));

    let tx1 = Bytes::from_slice(&env, &txs[1]);
    let proof1 = to_sdk_proof(&env, &compute_merkle_proof(&env, &txids, 1));
    assert_eq!(light.client.verify_transaction(&b, &proof1, &1, &tx1, &1).block_hash, b);
    assert_eq!(
        light.client.try_verify_transaction(&b, &empty, &0, &tx1, &1),
        Err(Ok(SPVError::MerkleDepthMismatch)),
    );
}

#[test]
fn block_depth_is_kept_for_the_header_window() {
    let env = Env::default();
    testnet_ledger(&env);
    let light = light_with_ttls(&env, TESTNET_TTL, TESTNET_TTL);
    let raw = coinbase_tx(0x42);
    let block = submit_single_block(&env, &light, sha256d_bytes(&env, &raw));
    light.client.register_block_depth(&block, &Bytes::from_slice(&env, &raw), &Vec::new(&env));
    let id = light.client.address.clone();
    let depth_key = crate::storage::DataKey::BlockDepth(block.clone());
    let header_key = crate::storage::DataKey::Header(block.clone());
    assert_eq!(spv_ttl(&env, &id, &depth_key), spv_ttl(&env, &id, &header_key));

    // Touched together: a later read extends both to the same window.
    advance_ledgers(&env, TESTNET_TTL - 10);
    assert_eq!(light.client.get_block_depth(&block), Some(0));
    light.client.get_header(&block);
    assert_eq!(spv_ttl(&env, &id, &depth_key), spv_ttl(&env, &id, &header_key));
}

/// Resources of recording a block's depth and of a proof against a recorded
/// depth, on the Signet block (`cargo test -p bitcoin-spv
/// block_depth_call_resources -- --nocapture`).
#[test]
fn block_depth_call_resources() {
    let env = Env::default();
    let (spv, block) = signet_light(&env);
    let report = |name: &str| {
        let r = env.cost_estimate().resources();
        std::println!(
            "{name:<34} cpu {:>8}  mem {:>6}  reads {:>2}  writes {:>2}  write bytes {:>4}",
            r.instructions,
            r.mem_bytes,
            r.disk_read_entries + r.memory_read_entries,
            r.write_entries,
            r.write_bytes
        );
        r
    };
    let (coinbase, branch) = signet_coinbase(&env);
    spv.register_block_depth(&block, &coinbase, &branch);
    let r = report("register_block_depth");
    assert_eq!(r.write_entries, 1);
    let (tx, payment_branch) = signet_payment(&env);
    spv.verify_transaction(&block, &payment_branch, &SIGNET_TX_INDEX, &tx, &1);
    let r = report("verify_transaction, depth recorded");
    assert_eq!(r.write_entries, 0);
}

// ── Tip freshness and configuration events ───────────────────────────────────

/// The last event the light client published. The test environment keeps
/// only the events of the most recent invocation, so read it right after.
fn last_spv_event(env: &Env, spv: &Address) -> soroban_sdk::xdr::ContractEvent {
    use soroban_sdk::testutils::Events as _;
    env.events().all().filter_by_contract(spv).events().last().unwrap().clone()
}

#[test]
fn tip_status_is_none_before_the_checkpoint() {
    let env = Env::default();
    let (client, _) = new_client(&env);
    assert_eq!(client.get_tip_status(), None);
}

/// `updated_at` is the ledger time of the last tip change, and the header
/// time is the tip header's own timestamp.
#[test]
fn tip_status_reports_both_clocks() {
    let env = Env::default();
    let light = new_light(&env);
    let cp = BytesN::<32>::from_array(&env, &CP_HASH);
    assert_eq!(
        light.client.get_tip_status(),
        Some(crate::TipStatus { height: CP_HEIGHT, hash: cp, header_time: T0, updated_at: LEDGER_NOW })
    );

    env.ledger().set_timestamp(LEDGER_NOW + 600);
    let chain = mine_chain(&env, &CP_HASH, &roots_tagged(0xa0, 3), T0 + 1);
    light.client.submit_headers(&to_sdk_headers(&env, &chain));
    assert_eq!(
        light.client.get_tip_status(),
        Some(crate::TipStatus {
            height: CP_HEIGHT + 3,
            hash: hash_header(&env, &chain[2]),
            header_time: T0 + 3,
            updated_at: LEDGER_NOW + 600,
        })
    );
}

/// Only a change of the tip moves `updated_at`: headers already stored, or a
/// fork with no more work than the tip, leave it where it was; a heavier
/// fork moves it.
#[test]
fn tip_update_time_moves_only_when_the_tip_changes() {
    let env = Env::default();
    let light = new_light(&env);
    let a = mine_chain(&env, &CP_HASH, &roots_tagged(0xa0, 2), T0 + 1);
    light.client.submit_headers(&to_sdk_headers(&env, &a));
    let updated_at = |l: &Light<'_>| l.client.get_tip_status().unwrap().updated_at;
    assert_eq!(updated_at(&light), LEDGER_NOW);

    env.ledger().set_timestamp(LEDGER_NOW + 100);
    light.client.submit_headers(&to_sdk_headers(&env, &a));
    let b = mine_chain(&env, &CP_HASH, &roots_tagged(0xb0, 3), T0 + 100);
    light.client.submit_headers(&to_sdk_headers(&env, &b[..2]));
    assert_eq!(light.client.get_best_tip().unwrap().hash, hash_header(&env, &a[1]));
    assert_eq!(updated_at(&light), LEDGER_NOW);

    env.ledger().set_timestamp(LEDGER_NOW + 200);
    light.client.submit_headers(&to_sdk_headers(&env, &b[2..]));
    assert_eq!(light.client.get_best_tip().unwrap().hash, hash_header(&env, &b[2]));
    assert_eq!(updated_at(&light), LEDGER_NOW + 200);
}

/// A chain switch too long for one call names its new tip at once, so
/// `updated_at` moves then; finishing the index rewrite does not move it
/// again, and a heavier tip adopted once the switch completes does.
#[test]
fn tip_update_time_follows_a_pending_reorg() {
    let env = Env::default();
    let light = new_light(&env);
    let a = mine_chain(&env, &CP_HASH, &roots_tagged(0xa0, 60), T0 + 1);
    for c in a.chunks(16) {
        light.client.submit_headers(&to_sdk_headers(&env, c));
    }
    let b = mine_chain(&env, &CP_HASH, &roots_tagged(0xb0, 80), T0 + 10_000);
    for c in b[..48].chunks(16) {
        light.client.submit_headers(&to_sdk_headers(&env, c));
    }
    env.ledger().set_timestamp(LEDGER_NOW + 100);
    light.client.submit_headers(&to_sdk_headers(&env, &b[48..64]));
    assert!(light.client.get_pending_reorg().is_some());
    assert_eq!(light.client.get_tip_status().unwrap().updated_at, LEDGER_NOW + 100);

    env.ledger().set_timestamp(LEDGER_NOW + 200);
    light.client.continue_reorg();
    assert_eq!(light.client.get_tip_status().unwrap().updated_at, LEDGER_NOW + 100);

    // A heavier tip arrives while the switch is pending, and is adopted
    // when it completes.
    light.client.submit_headers(&to_sdk_headers(&env, &b[64..80]));
    assert_eq!(light.client.get_tip_status().unwrap().updated_at, LEDGER_NOW + 100);
    env.ledger().set_timestamp(LEDGER_NOW + 300);
    finish_reorg(&light);
    let status = light.client.get_tip_status().unwrap();
    assert_eq!(status.hash, hash_header(&env, &b[79]));
    assert_eq!(status.updated_at, LEDGER_NOW + 300);
}

/// A contract that reads the tip the way the lending contract deployed
/// before `get_tip_status` existed does: `get_best_tip` decoded as the
/// three-field `BestTip`, then `get_header` for the tip's time.
#[soroban_sdk::contract]
struct BestTipReader;

#[soroban_sdk::contractimpl]
impl BestTipReader {
    pub fn tip_height_and_time(env: Env, spv: Address) -> Option<(u32, u32)> {
        use soroban_sdk::{IntoVal as _, Symbol};
        let tip: Option<spv_types::BestTip> =
            env.invoke_contract(&spv, &Symbol::new(&env, "get_best_tip"), Vec::new(&env));
        let tip = tip?;
        let header: Option<HeaderEntry> =
            env.invoke_contract(&spv, &Symbol::new(&env, "get_header"), (tip.hash,).into_val(&env));
        Some((tip.height, header?.time))
    }
}

/// The best-tip entry now carries `updated_at`, and a consumer that decodes
/// `get_best_tip` as the three-field `BestTip` keeps working.
#[test]
fn a_best_tip_reader_still_decodes_the_tip() {
    let env = Env::default();
    let light = new_light(&env);
    let reader = BestTipReaderClient::new(&env, &env.register(BestTipReader, ()));
    assert_eq!(reader.tip_height_and_time(&light.client.address), Some((CP_HEIGHT, T0)));

    let chain = mine_chain(&env, &CP_HASH, &roots_tagged(0xa0, 2), T0 + 1);
    light.client.submit_headers(&to_sdk_headers(&env, &chain));
    assert_eq!(reader.tip_height_and_time(&light.client.address), Some((CP_HEIGHT + 2, T0 + 2)));
}

#[test]
fn set_submitter_emits_submitter_set() {
    use soroban_sdk::Event as _;
    let env = Env::default();
    let light = new_light(&env);
    let submitter = Address::generate(&env);
    for value in [Some(submitter), None] {
        light.client.set_submitter(&light.admin, &value);
        let expected = crate::SubmitterSetEvent { admin: light.admin.clone(), submitter: value };
        assert_eq!(last_spv_event(&env, &light.client.address), expected.to_xdr(&env, &light.client.address));
    }
}

#[test]
fn set_admin_emits_admin_set() {
    use soroban_sdk::Event as _;
    let env = Env::default();
    let light = new_light(&env);
    let new_admin = Address::generate(&env);
    light.client.set_admin(&light.admin, &new_admin);
    let expected = crate::AdminSetEvent { admin: light.admin.clone(), new_admin };
    assert_eq!(last_spv_event(&env, &light.client.address), expected.to_xdr(&env, &light.client.address));
}
