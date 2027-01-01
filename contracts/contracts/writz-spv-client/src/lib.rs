#![no_std]

//! Client for the Writz `bitcoin-spv` contract, for Soroban contracts that
//! need to prove a Bitcoin transaction.
//!
//! `bitcoin-spv` is a Bitcoin light client running as a Soroban contract.
//! [`BitcoinSpvClient::verify_transaction`] proves that a transaction is in a
//! block of the most-work chain with at least `min_confirmations`
//! confirmations. It proves inclusion and depth only: what the transaction
//! paid, and to whom, is the caller's check, which [`find_output_value`]
//! does on chain.
//!
//! ```ignore
//! use writz_spv_client::{find_output_value, BitcoinSpvClient};
//!
//! let proof = match BitcoinSpvClient::new(&env, &spv_id)
//!     .try_verify_transaction(&block_hash, &merkle_proof, &tx_index, &raw_tx, &6)
//! {
//!     Ok(Ok(result)) => result,
//!     _ => return Err(Error::ProofRejected),
//! };
//! let sats = find_output_value(&raw_tx, &expected_script_pubkey).ok_or(Error::NotPaid)?;
//! ```
//!
//! The types here mirror the deployed contract. Field names and error codes
//! are part of the contract's on-chain interface and are checked against the
//! contract source by this crate's tests.

mod btc_parser;

pub use btc_parser::find_output_value;

use soroban_sdk::{contractclient, contracterror, contracttype, Address, Bytes, BytesN, Env, Vec, U256};

/// Result of a successful `verify_transaction`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpvVerificationResult {
    /// SHA256d of `raw_tx`, in internal byte order (reversed from explorers).
    pub txid: BytesN<32>,
    /// Hash of the block that contains the transaction, internal byte order.
    pub block_hash: BytesN<32>,
    /// Bitcoin height of that block.
    pub block_height: u32,
    /// The block's depth below the light client's tip (the tip itself is 1).
    pub confirmations: u32,
}

/// The tip of the most-work chain the light client knows about.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BestTip {
    pub hash: BytesN<32>,
    pub height: u32,
    /// Cumulative work since the checkpoint.
    pub chainwork: U256,
}

/// How fresh the light client's tip is, by both clocks.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TipStatus {
    pub height: u32,
    pub hash: BytesN<32>,
    /// Timestamp in the tip's Bitcoin header, set by its miner: it can be up
    /// to two hours ahead of the ledger time.
    pub header_time: u32,
    /// Ledger timestamp of the last change of the tip. A tip that has not
    /// changed for long means the light client stopped receiving headers.
    pub updated_at: u64,
}

/// A stored block header, keyed by its block hash.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HeaderEntry {
    pub prev: BytesN<32>,
    pub merkle_root: BytesN<32>,
    pub height: u32,
    pub bits: u32,
    pub time: u32,
    /// Timestamp of the first block of this header's difficulty period.
    pub period_start_time: u32,
    /// Cumulative work since the checkpoint (the checkpoint itself is 0).
    pub chainwork: U256,
}

/// A namespace of the light client's replay registry, which records each
/// Bitcoin output (`txid`, `vout`) at most once per namespace. Your contract
/// writes in `Caller(your contract's address)` with `consume_outpoint`;
/// `Writz` holds the deposits credited by the Writz lending pools.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Namespace {
    Writz,
    Caller(Address),
}

/// The light client's trust root. Only blocks after it can be proven.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Checkpoint {
    pub height: u32,
    pub block_hash: BytesN<32>,
    pub bits: u32,
    pub time: u32,
    pub period_start_time: u32,
    pub set_at_ledger: u32,
}

/// Error codes of `bitcoin-spv`. Codes are stable and never reassigned.
///
/// A caller of `verify_transaction` can hit 2, 3, 5, 7, 10, 13, 15, 22, 23,
/// 24, 29, 31, 32, 33, 34 and 36; a caller of `register_block_depth` 5, 10, 13,
/// 22, 24, 31 and 35; a caller of `consume_outpoint` 10 and 37. The others
/// come from header submission, the Writz deposit registry and admin
/// functions.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum SPVError {
    NoHeaders = 1,
    /// The block is shallower than `min_confirmations`.
    InsufficientConfirmations = 2,
    /// `min_confirmations` is 0.
    ZeroMinConfirmations = 3,
    HeaderChainBroken = 4,
    /// The Merkle proof does not reproduce the block's Merkle root: wrong
    /// `tx_index`, siblings in display order, or `raw_tx` with witness data.
    MerkleProofInvalid = 5,
    InvalidHeaderSlice = 6,
    /// `raw_tx` is empty.
    EmptyTransaction = 7,
    InsufficientProofOfWork = 8,
    InvalidDifficultyBits = 9,
    NotInitialized = 10,
    AlreadyInitialized = 11,
    Unauthorized = 12,
    CheckpointNotSet = 13,
    DifficultyBelowCheckpointFloor = 14,
    /// `raw_tx` is exactly 64 bytes, the size of a Merkle inner node.
    AmbiguousTransactionLength = 15,
    CheckpointAlreadySet = 16,
    InvalidCheckpoint = 17,
    TooManyHeaders = 18,
    UnknownParent = 19,
    UnexpectedDifficulty = 20,
    TimestampTooFarInFuture = 21,
    /// `block_hash` is not stored: before the checkpoint, not a block of the
    /// tracked network, in display order, or not submitted yet.
    HeaderNotFound = 22,
    /// The block is stored but not on the most-work chain.
    NotOnBestChain = 23,
    /// The block is the checkpoint or older.
    BlockNotAfterCheckpoint = 24,
    /// No longer returned by the contract; kept so codes stay stable.
    ReorgTooDeep = 25,
    /// No longer returned by the contract; kept so codes stay stable.
    TxidAlreadyConsumed = 26,
    /// No longer returned by the contract; kept so codes stay stable.
    NotAConsumer = 27,
    /// Admin only: a TTL window passed to the constructor or `set_ttls` is out of bounds.
    InvalidEntryTtl = 28,
    /// The light client is switching to a heavier chain and refuses every
    /// proof until the switch completes. Retry shortly.
    ReorgPending = 29,
    TimestampNotAfterMedianTimePast = 30,
    /// A Merkle branch is longer than 24 hashes.
    MerkleProofTooLong = 31,
    /// `tx_index` is not below `2^merkle_proof.len()`.
    TxIndexOutOfRange = 32,
    /// The block's transaction tree depth is not recorded yet: call
    /// `register_block_depth` with the block's coinbase first.
    BlockDepthUnknown = 33,
    /// The Merkle branch length differs from the block's recorded tree depth.
    MerkleDepthMismatch = 34,
    /// The transaction given to `register_block_depth` is not a coinbase
    /// without witness data (one input, null previous outpoint, not 64 bytes).
    CoinbaseMalformed = 35,
    /// The transaction proven is the block's coinbase (index 0) and the
    /// block has fewer than 100 confirmations.
    CoinbaseImmature = 36,
    /// The output is already recorded in this namespace of the replay
    /// registry.
    OutpointAlreadyConsumed = 37,
    /// Writz deposits only: the transaction has no output at `vout`.
    OutputNotFound = 38,
    /// Writz deposits only: the output is not locked under the Writz script.
    OutputScriptMismatch = 39,
    /// Writz deposits only: the depositor's key proof does not verify.
    InvalidKeyProof = 40,
}

/// The read interface of `bitcoin-spv`. `#[contractclient]` generates
/// [`BitcoinSpvClient`] from it; use its `try_` methods to receive a
/// rejection as a value instead of aborting your own call.
///
/// Header submission and the admin functions are left out on purpose: they
/// are restricted to the Writz operator on the deployed light client, and so
/// is the Writz deposit registry. `register_block_depth` and
/// `consume_outpoint` are open to any contract and included.
#[contractclient(name = "BitcoinSpvClient")]
pub trait BitcoinSpvInterface {
    /// Proves that `raw_tx` (without witness data) is in block `block_hash`
    /// of the most-work chain, at least `min_confirmations` deep (tip = 1).
    /// `block_hash` and every `merkle_proof` item are in internal byte order.
    /// `merkle_proof` must be exactly as long as the block's tree depth
    /// recorded with `register_block_depth`, and `tx_index` below
    /// `2^merkle_proof.len()`. A coinbase (`tx_index` 0) also needs at least
    /// 100 confirmations. Read-only and needs no authorisation.
    fn verify_transaction(
        env: Env,
        block_hash: BytesN<32>,
        merkle_proof: Vec<BytesN<32>>,
        tx_index: u32,
        raw_tx: Bytes,
        min_confirmations: u32,
    ) -> Result<SpvVerificationResult, SPVError>;

    /// Records the depth of a stored block's transaction tree from its
    /// coinbase (`raw_tx` without witness data, and its Merkle branch at
    /// index 0), and returns it. Returns the recorded depth unchanged if it
    /// already exists. Permissionless; writes one entry the first time.
    fn register_block_depth(
        env: Env,
        block_hash: BytesN<32>,
        coinbase_raw_tx: Bytes,
        coinbase_merkle_proof: Vec<BytesN<32>>,
    ) -> Result<u32, SPVError>;

    /// The block's recorded transaction tree depth, or `None` if not recorded.
    fn get_block_depth(env: Env, block_hash: BytesN<32>) -> Option<u32>;

    /// The tip of the most-work chain, or `None` before the checkpoint is set.
    fn get_best_tip(env: Env) -> Option<BestTip>;

    /// The tip's height and hash, its header time and the ledger time it
    /// last changed, or `None` before the checkpoint is set. Check both
    /// times before measuring anything against the tip.
    fn get_tip_status(env: Env) -> Option<TipStatus>;

    /// The stored header for `block_hash`, if any.
    fn get_header(env: Env, block_hash: BytesN<32>) -> Option<HeaderEntry>;

    /// The most-work chain's block hash at `height`, if known.
    fn get_canonical_hash(env: Env, height: u32) -> Option<BytesN<32>>;

    /// The trust root, or `None` if never set.
    fn get_checkpoint(env: Env) -> Option<Checkpoint>;

    /// Records output (`txid`, `vout`) in your contract's own namespace of
    /// the replay registry, `Caller(consumer)`, or fails with
    /// `OutpointAlreadyConsumed` if it is already there. `consumer` must
    /// authorize the call, which your contract does when it calls directly
    /// with its own address. It records the output only: prove the
    /// transaction with `verify_transaction` first. It does not check that
    /// `vout` exists in the transaction, so never take it from the caller
    /// unchecked. Writes one entry.
    fn consume_outpoint(env: Env, consumer: Address, txid: BytesN<32>, vout: u32) -> Result<(), SPVError>;

    /// Whether output (`txid`, `vout`) is recorded in `namespace`.
    fn is_outpoint_consumed(env: Env, namespace: Namespace, txid: BytesN<32>, vout: u32) -> bool;
}

/// The txid of a raw transaction without witness data, SHA256d, in internal
/// byte order: the same value `verify_transaction` returns as `txid`.
pub fn txid(env: &Env, raw_tx: &Bytes) -> BytesN<32> {
    let first: Bytes = env.crypto().sha256(raw_tx).into();
    env.crypto().sha256(&first).into()
}

#[cfg(test)]
mod test;
