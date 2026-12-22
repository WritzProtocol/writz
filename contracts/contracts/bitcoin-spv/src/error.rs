use soroban_sdk::contracterror;

/// All error conditions that can arise during SPV verification.
///
/// Error codes are stable - never reassign or remove an existing code,
/// as on-chain callers may branch on them.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum SPVError {
    /// The `headers` vector is empty.
    NoHeaders = 1,

    /// Fewer headers were supplied than `min_confirmations` requires.
    InsufficientConfirmations = 2,

    /// `min_confirmations` was passed as zero, which is meaningless.
    ZeroMinConfirmations = 3,

    /// A header's `prev_block_hash` field does not match SHA256d of the
    /// preceding header, breaking the chain.
    HeaderChainBroken = 4,

    /// The Merkle inclusion proof did not reproduce the block's Merkle root.
    MerkleProofInvalid = 5,

    /// A header byte slice could not be interpreted as the expected sub-field.
    /// This should not occur when valid 80-byte headers are supplied.
    InvalidHeaderSlice = 6,

    /// The raw transaction bytes are empty.
    EmptyTransaction = 7,

    /// SHA256d(header) is not less than target(bits) - no valid
    /// proof-of-work behind this header.
    InsufficientProofOfWork = 8,

    /// The `bits` field encodes a negative or overflowing target per
    /// Bitcoin consensus rules (mirrors bitcoind's
    /// `arith_uint256::SetCompact` checks).
    InvalidDifficultyBits = 9,

    /// The contract has not been initialized yet - call `initialize` first.
    NotInitialized = 10,

    /// The contract has already been initialized.
    AlreadyInitialized = 11,

    /// The caller is not the admin.
    Unauthorized = 12,

    /// No checkpoint has been set - call `set_checkpoint` before
    /// `verify_transaction` will succeed.
    CheckpointNotSet = 13,

    /// A submitted header's target is easier than the checkpoint's
    /// difficulty floor allows - prevents a privately-mined,
    /// historically-easy chain from being accepted.
    DifficultyBelowCheckpointFloor = 14,

    /// `raw_tx` is exactly 64 bytes, the size of a Merkle inner-node
    /// preimage (`left || right`). Accepting it would let an attacker prove
    /// an inner node as if it were a transaction.
    AmbiguousTransactionLength = 15,

    /// `set_checkpoint` was already called. The trust root is set once;
    /// after that the chain only grows through `submit_headers`.
    CheckpointAlreadySet = 16,

    /// The checkpoint's fields are inconsistent (e.g. `bits` easier than the
    /// network's proof-of-work limit, or a period start after its time).
    InvalidCheckpoint = 17,

    /// `submit_headers` received more headers than fit in one call.
    TooManyHeaders = 18,

    /// A submitted header's `prev_block_hash` is not a header this contract
    /// already stores, so it does not descend from the checkpoint.
    UnknownParent = 19,

    /// A submitted header's `bits` differ from what Bitcoin's difficulty
    /// rules require at its height.
    UnexpectedDifficulty = 20,

    /// A submitted header's timestamp is more than two hours ahead of the
    /// ledger time.
    TimestampTooFarInFuture = 21,

    /// The block hash passed to `verify_transaction` is not stored.
    HeaderNotFound = 22,

    /// The block is stored but is not on the most-work chain (it was
    /// orphaned, or is not yet buried under the current tip).
    NotOnBestChain = 23,

    /// The block is the checkpoint itself or older; only blocks after the
    /// checkpoint can be proven.
    BlockNotAfterCheckpoint = 24,

    /// No longer returned: a chain switch larger than one call's
    /// height-index budget now continues across calls (see `ReorgPending`).
    /// Kept so codes stay stable.
    ReorgTooDeep = 25,
    /// No longer returned: the replay registry is keyed by outpoint (see
    /// `OutpointAlreadyConsumed`). Kept so codes stay stable.
    TxidAlreadyConsumed = 26,
    /// No longer returned: the registry has no list of consumers. Kept so
    /// codes stay stable.
    NotAConsumer = 27,
    /// A constructor or `set_ttls` `header_ttl_ledgers` or `consumed_ttl_ledgers` is
    /// outside `MIN_ENTRY_TTL_LEDGERS..=MAX_ENTRY_TTL_LEDGERS`.
    InvalidEntryTtl = 28,
    /// `verify_transaction` was called while a chain switch is still
    /// rewriting the height index. Call `continue_reorg` (or submit headers)
    /// until `get_pending_reorg` is `None`, then retry.
    ReorgPending = 29,
    /// A submitted header's timestamp is not later than the median of the
    /// 11 blocks before it (Bitcoin's median-time-past rule).
    TimestampNotAfterMedianTimePast = 30,
    /// A Merkle branch is longer than 24 hashes, deeper than the transaction
    /// tree of any block within Bitcoin's weight limit.
    MerkleProofTooLong = 31,
    /// `tx_index` does not fit the Merkle branch: it must be below
    /// `2^merkle_proof.len()`.
    TxIndexOutOfRange = 32,
    /// The block's transaction tree depth has not been recorded yet. Call
    /// `register_block_depth` with the block's coinbase first.
    BlockDepthUnknown = 33,
    /// The Merkle branch length differs from the block's recorded tree depth.
    MerkleDepthMismatch = 34,
    /// The transaction given to `register_block_depth` is not a coinbase in
    /// the non-witness serialization: it must have exactly one input, whose
    /// previous outpoint is null (32 zero bytes, index `0xFFFFFFFF`), and it
    /// must not be empty or 64 bytes long.
    CoinbaseMalformed = 35,
    /// The transaction proven is the block's coinbase (index 0) and the block
    /// has fewer than 100 confirmations. A coinbase output cannot be spent
    /// before then and vanishes if its block is reorganized away.
    CoinbaseImmature = 36,
    /// The output (`txid`, `vout`) is already recorded in this namespace of
    /// the replay registry.
    OutpointAlreadyConsumed = 37,
    /// `raw_tx` has no output at `vout`, or its bytes are malformed.
    OutputNotFound = 38,
    /// The output at `vout` is not locked under the Writz script built from
    /// the given protocol key, depositor key and timelock.
    OutputScriptMismatch = 39,
    /// `key_sig` is not a signature by the depositor key over the deposit
    /// message naming the calling contract, the depositor and the txid.
    InvalidKeyProof = 40,
}
