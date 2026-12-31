---
title: "Contract Reference"
---

The public interface of the two Soroban contracts of Writz, `bitcoin-spv` and `writz-lend`, as defined on `main`.
Every signature below is copied from the contract source, with a short
description; `env: Env` is omitted. The source is the authority:
`contracts/contracts/<name>/src/lib.rs`.

Every contract is configured by its `__constructor`, which runs inside the
deploy transaction. There is no separate `initialize` call. To deploy and
wire up both, use `scripts/deploy/deploy_stack.mjs`.

**Testnet addresses:**

| Contract | Address |
|---|---|
| `bitcoin-spv` | `CABEI3A4JZ7BWXYA6GMMNDKNM2IIGI2X4DAQFQQYVPYJH5BIDWGPUKLX` |
| `writz-lend` | `CCCWOS3DI6JBDAOSPAUWHNMFO5D73FCEWEH2A4JRSET3XXYQTKTUANBO` |

Both were deployed on 2026-12-30; the
deployment record, with superseded IDs, is `contracts/deployments/testnet.md`.

Storage windows are deployment parameters, so testnet runs short ones and
mainnet long ones. They are the `header_ttl_ledgers` and `consumed_ttl_ledgers` arguments of
`bitcoin-spv`'s `__constructor` and the `entry_ttl_ledgers` argument of
`writz-lend`'s (both below); what each entry keeps and when it is extended is in
[Storage and TTL management](/how-it-works/stellar-side#storage-and-ttl-management).

---

## bitcoin-spv

### `__constructor`

Runs exactly once, atomically, as part of deployment (`__constructor`): no separate initialize transaction exists for anyone to front-run (GHSA-422m-f73x-fh58).

```rust
pub fn __constructor(admin: Address, pow_limit_bits: u32, header_ttl_ledgers: u32, consumed_ttl_ledgers: u32)
```

### `set_checkpoint`

Sets the trust-root checkpoint. Admin-gated and callable exactly once: after this the chain only grows through `submit_headers`, so the admin cannot later rewrite which chain is trusted.

```rust
pub fn set_checkpoint(caller: Address, height: u32, block_hash: BytesN<32>, bits: u32, time: u32, period_start_time: u32) -> Result<(), SPVError>
```

### `consume_writz_outpoint`

Records output `vout` of `raw_tx` in the Writz namespace of the replay registry, for a lending contract crediting it as a deposit. Every Writz pool on the light client shares this namespace with no registration step, so an output credited by one pool is refused by every other, including pools deployed later. Called by `writz-lend`'s `deposit` after its own checks. In order: `consumer` authorizes the call; `raw_tx` (without witness data) has an output at `vout` (`OutputNotFound`, 38); that output's scriptPubKey is exactly the Writz P2WSH for `protocol_pubkey`, `user_pubkey` and `timelock_height` (`OutputScriptMismatch`, 39); `key_sig` is `user_pubkey`'s BIP-137 signature over the deposit message naming `consumer`, `depositor` and the txid, rebuilt with the real caller (`InvalidKeyProof`, 40); and the output is not yet recorded (`OutpointAlreadyConsumed`, 37). It does not prove inclusion: the consumer calls `verify_transaction` first. Returns the txid.

```rust
pub fn consume_writz_outpoint(consumer: Address, depositor: Address, raw_tx: Bytes, vout: u32, protocol_pubkey: BytesN<33>, user_pubkey: BytesN<33>, timelock_height: u32, key_sig: BytesN<65>) -> Result<BytesN<32>, SPVError>
```

### `consume_outpoint`

Records output (`txid`, `vout`) in the caller's own namespace, `Caller(consumer)`, for any contract that keeps a replay guard here. `consumer` must authorize the call. Entries in one namespace never block another. Fails with `OutpointAlreadyConsumed` (37) if the output is already recorded in this namespace.

```rust
pub fn consume_outpoint(consumer: Address, txid: BytesN<32>, vout: u32) -> Result<(), SPVError>
```

### `is_outpoint_consumed`

Returns whether output (`txid`, `vout`) is recorded in `namespace` (`Namespace::Writz` or `Namespace::Caller(address)`). A marker is never removed: past its window it is archived, and restored unchanged before any call reads it again.

```rust
pub fn is_outpoint_consumed(namespace: Namespace, txid: BytesN<32>, vout: u32) -> bool
```

### `set_submitter`

Restricts `submit_headers` to `submitter`, or reopens it to everyone with `None`. Admin-gated. Emits `submitter_set` with the caller and the new value.

```rust
pub fn set_submitter(caller: Address, submitter: Option<Address>) -> Result<(), SPVError>
```

### `set_ttls`

Sets how long stored headers (with their height index) and consumed deposit markers are kept live, in ledgers. Admin-gated, same bounds as the constructor (17,280 to 3,110,400, else `InvalidEntryTtl`). Applies to entries written or touched after the change only; emits `ttls_set`.

```rust
pub fn set_ttls(caller: Address, header_ttl_ledgers: u32, consumed_ttl_ledgers: u32) -> Result<(), SPVError>
```

### `set_admin`

Rotates the admin address. Admin-gated. Emits `admin_set` with the caller and the new admin.

```rust
pub fn set_admin(caller: Address, new_admin: Address) -> Result<(), SPVError>
```

### `get_checkpoint`

Returns the checkpoint, or `None` if never set.

```rust
pub fn get_checkpoint() -> Option<Checkpoint>
```

### `get_best_tip`

Returns the tip of the most-work chain, or `None` before the checkpoint is set.

```rust
pub fn get_best_tip() -> Option<BestTip>
```

### `get_tip_status`

Returns how fresh the best tip is: its `height` and `hash`, the `header_time` in its Bitcoin header, and `updated_at`, the ledger timestamp of the last change of the tip. `None` before the checkpoint is set. A header time is set by its miner and can be up to two hours ahead, so a consumer that measures time against the tip checks both.

```rust
pub fn get_tip_status() -> Option<TipStatus>
```

### `get_header`

Returns the stored header for `block_hash`, if any.

```rust
pub fn get_header(block_hash: BytesN<32>) -> Option<HeaderEntry>
```

### `get_block_depth`

Returns the depth of the block's transaction tree recorded by `register_block_depth`, or `None` if it has not been recorded.

```rust
pub fn get_block_depth(block_hash: BytesN<32>) -> Option<u32>
```

### `get_canonical_hash`

Returns the most-work chain's block hash at `height`, if known. `None` above the best tip, and, while a chain switch is pending, at heights it has not rewritten yet.

```rust
pub fn get_canonical_hash(height: u32) -> Option<BytesN<32>>
```

### `get_pending_reorg`

Returns the chain switch still rewriting the height index, if any: the next block and height to write, the best height before the switch, and the heaviest tip submitted meanwhile. While it exists `verify_transaction` returns `ReorgPending`.

```rust
pub fn get_pending_reorg() -> Option<PendingReorg>
```

### `refresh_ttl`

Extends the TTL of the Config, Checkpoint and best-tip entries, and of the contract instance and code. Permissionless: anyone can call this to keep an inactive deployment from expiring.

```rust
pub fn refresh_ttl()
```

### `submit_headers`

Adds a run of contiguous block headers to the light client (at most 16). If the last one makes a heavier chain, the best tip switches to it and the height index is rewritten down to where the chains meet, at most 16 slots per call; a longer switch stays pending and every later call advances it first. Returns the best height.

```rust
pub fn submit_headers(headers: Vec<BytesN<80>>) -> Result<u32, SPVError>
```

### `continue_reorg`

Advances a pending chain switch by up to 28 height-index slots, then adopts any heavier tip submitted while it was pending. Returns whether a switch is still pending; with none pending it changes nothing. Permissionless even with a submitter configured: it adds no header.

```rust
pub fn continue_reorg() -> Result<bool, SPVError>
```

### `register_block_depth`

Record the depth of a stored block's transaction tree from its coinbase. Permissionless. `coinbase_merkle_proof` must be at most 24 hashes (`MerkleProofTooLong`); the block must be stored (`HeaderNotFound`) and after the checkpoint (`BlockNotAfterCheckpoint`). If the depth is already recorded it is returned unchanged. Otherwise `coinbase_raw_tx` must have the shape of a coinbase without witness data, not 64 bytes long, with exactly one input whose previous outpoint is null (`CoinbaseMalformed`), and it must fold to the block's Merkle root at index 0 (`MerkleProofInvalid`). The branch length is stored for the same window as the block's header and returned.

```rust
pub fn register_block_depth(block_hash: BytesN<32>, coinbase_raw_tx: Bytes, coinbase_merkle_proof: Vec<BytesN<32>>) -> Result<u32, SPVError>
```

### `verify_transaction`

Verify that a Bitcoin transaction is included in a confirmed block of the most-work chain this contract tracks. `merkle_proof` must be at most 24 hashes (`MerkleProofTooLong`), `tx_index` below `2^merkle_proof.len()` (`TxIndexOutOfRange`), and `merkle_proof` exactly as long as the block's tree depth recorded with `register_block_depth` (`BlockDepthUnknown` until it is recorded, `MerkleDepthMismatch` otherwise). The transaction at index 0 is the block's coinbase, accepted only once the block has at least 100 confirmations, whatever `min_confirmations` is (`CoinbaseImmature`).

```rust
pub fn verify_transaction(block_hash: BytesN<32>, merkle_proof: Vec<BytesN<32>>, tx_index: u32, raw_tx: Bytes, min_confirmations: u32) -> Result<SpvVerificationResult, SPVError>
```

---

## writz-lend

### `__constructor`

Runs exactly once, atomically, as part of deployment (`__constructor`): no separate initialize transaction exists for anyone to front-run (GHSA-422m-f73x-fh58).

```rust
pub fn __constructor(admin: Address, spv_contract: Address, usdc_token: Address, oracle: Address, keeper: Address, keeper_script_pubkey: Bytes, relayer: Address, protocol_pubkey: BytesN<33>, min_confirmations: u32, min_deposit_satoshis: u64, entry_ttl_ledgers: u32)
```

`keeper` and `keeper_script_pubkey`, the Bitcoin output script pre-signed liquidation transactions will pay the keeper to, are fixed for the contract's lifetime: changing either is a redeploy. The script must be P2WPKH, P2WSH or P2TR, else `InvalidKeeperScript`.

### `deposit`

Register a BTC deposit by submitting an SPV proof. `user_pubkey` must differ from the protocol key, else `UserKeyIsProtocolKey`.

The position is keyed by its collateral outpoint, the deposit transaction's txid and the index of the output locked under the script, and `deposit` returns it: `Outpoint { txid: BytesN<32>, vout: u32 }`, the txid in internal byte order. Every call that names a position takes that outpoint. Two outputs of one transaction are two positions; a second deposit of the same outpoint is refused with `PositionAlreadyExists`.

The position stores `maturity_height`, the Bitcoin height at which the loan is due: `timelock_height` minus the `borrow_timelock_margin_blocks` in force at the deposit (4,320 by default), or zero if the margin is larger. It never changes. A deposit whose maturity is already reached is accepted: it can never borrow, and its depositor closes it with a zero `repay`.

```rust
pub fn deposit(depositor: Address, block_hash: BytesN<32>, merkle_proof: Vec<BytesN<32>>, tx_index: u32, raw_tx: Bytes, p2wsh_script_pubkey: Bytes, timelock_height: u32, user_pubkey: BytesN<33>, key_sig: BytesN<65>, payout_spk: Bytes, ladder: Vec<BytesN<65>>) -> Result<Outpoint, WritzLendError>
```

`ladder` holds the depositor's signature over each of the 10 pre-signed liquidation transactions of the deposited output, in order, as `r || s || recovery_id`. The contract rebuilds each transaction itself (`spv_types::ladder`, the same as `buildLadder` in `@writz/bitcoin-script`) and refuses the deposit unless every signature is by `user_pubkey` over that exact transaction with `SIGHASH_ALL` and a low s. `payout_spk` is the script that receives the depositor's remainder in those transactions: P2WPKH, P2WSH or P2TR, and neither the deposit script nor the keeper's. The contract cannot tell whether the depositor can spend it, so the client that builds the call must. Nothing is recorded, here or in `bitcoin-spv`, for a deposit it refuses.

The stored signatures are public and each needs only the protocol key's signature to spend the output, from the deposit until the Bitcoin is spent, also after the position is closed. Each of the 10 transactions pays only the keeper and `payout_spk`, in the shares of `LADDER_RUNGS_BP` (the last one has no remainder for `payout_spk`). After a full repayment, broadcast the release promptly.

The transaction must pay the deposit script in exactly one output, else `VaultOutputAmbiguous`. A transaction that pays it twice can never be registered, so that Bitcoin stays locked until its timelock: send each deposit as one output. The smallest deposit any pool can accept is 6,581 sats (`MIN_DEPOSIT_FLOOR_SATS`): below it, one of the 10 transactions would have an output under the Bitcoin dust limit.

The raw transaction is carried twice in the Stellar transaction, once as an argument and once in the authorization, so the largest one a deposit can prove is about 64,000 bytes, which is about 2,060 P2WPKH outputs. The testnet instance deployed on 2026-12-30 predates `payout_spk`, `ladder`, `get_ladder`, `get_rung_tx` and the `ladder_stored` event.

### `supply_usdc`

Lender supplies USDC to the pool, making it available for borrowing. Lenders earn `supply_rate_bp()` APR on their supplied amount. A balance can also fall, when a loss exceeds the reserve: a written-off debt (see `write_off`) or a liquidation's shortfall (see `settle_liquidation`). Refused with `PoolImpaired` while the supply index is below one tenth of its starting value or `unabsorbed_loss` is not zero.

```rust
pub fn supply_usdc(supplier: Address, amount: i128) -> Result<(), WritzLendError>
```

### `withdraw_supply`

Lender withdraws previously supplied USDC from the pool.

```rust
pub fn withdraw_supply(supplier: Address, amount: i128) -> Result<(), WritzLendError>
```

### `borrow`

Borrow USDC against an existing BTC deposit. Every borrow, including a top-up, requires the `bitcoin-spv` tip to be below the position's `maturity_height` (4,320 blocks before the timelock height by default), and the tip to be no older than `max_tip_age_secs` (6 hours by default) by two clocks: its header time, and the ledger time it last changed (`get_tip_status`). Else `TimelockTooSoon`, `StaleBitcoinTip` when the tip is missing or its header too old, or `BitcoinTipNotUpdated` when the tip has not changed for longer than `max_tip_age_secs`. A `usdc_amount` of zero or below is refused with `InvalidBorrowAmount`, any borrow with `PoolImpaired` while the supply index is below one tenth of its starting value or `unabsorbed_loss` is not zero, and any borrow on a position with no stored ladder with `LadderMissing` (the testnet instance deployed on 2026-12-30 stores no ladder and does not require one).

```rust
pub fn borrow(borrower: Address, outpoint: Outpoint, usdc_amount: i128) -> Result<(), WritzLendError>
```

### `repay`

Repay some or all of the USDC debt on a position. The `repayer` signs and the USDC moves from its account. A repayment that clears the debt (after interest accrues) closes the position and emits `repay_full`, which the relayer's repay watcher answers with the co-signed release. The amount and caller rules, against the debt after accrual:

- `usdc_amount` below zero: refused with `InvalidRepayAmount`.
- `usdc_amount` above zero: accepted from any account up to the debt, so anyone can repay a position's debt; above the debt, `RepayExceedsDebt`.
- `usdc_amount` of zero: refused with `InvalidRepayAmount` while debt is outstanding. On a position that owes nothing (never borrowed against, or already paid down to zero), it closes the position only when `repayer` is the depositor; any other account gets `NotPositionOwner`. This is how the app closes a deposit that was never borrowed against.

```rust
pub fn repay(repayer: Address, outpoint: Outpoint, usdc_amount: i128) -> Result<(), WritzLendError>
```

### `liquidate`

Opens the liquidation of an unpaid position that is due or undercollateralized, and holds the keeper's USDC in escrow until `settle_liquidation` or `refund_liquidation`. Only the registered keeper (`get_keeper`) may call it, whatever its recent activity; any other caller is refused with `NotKeeper` before anything else is checked. The `liquidation_opened` event records the trigger:

- `Maturity`: the `bitcoin-spv` tip has reached the position's `maturity_height`, whatever its health. Reported when both hold.
- `Price`: before that, its health ratio is below 120%.

Otherwise refused with `PositionHealthy`, or with `NothingToLiquidate` when the position owes nothing. Both triggers need a fresh oracle price (`OraclePriceStale`, `OraclePriceUnavailable`) and work while the pool is paused.

Accepted only while H is at least `LIQUIDATION_CUTOFF_BLOCKS` (288) above the `bitcoin-spv` tip, read from a tip header no older than `max_tip_age_secs`; else `LiquidationWindowClosed`, or `StaleBitcoinTip`. The ledger time of the tip's last change does not block a liquidation.

The receipt names the rung of the position's ladder the liquidation uses: the smallest whose keeper output, at the oracle price, is worth the debt plus the 10% bonus, or the top one (`rung` 9) if none is. USDC amounts are in stroops:

| Field | Meaning |
|---|---|
| `trigger` | `Maturity` or `Price`. |
| `debt` | Outstanding debt, interest included. |
| `rung`, `keeper_sats`, `rung_txid` | The selected rung, what it pays the keeper in satoshis, and its txid in internal byte order. |
| `keeper_pays` | What the keeper puts in escrow for that rung: its value less the bonus. When the rung covers, `debt + overshoot`; when not even the top one does, its value divided by 1.1, rounded down. |
| `overshoot` | The part of `keeper_pays` above the debt, paid to the borrower at settlement. |
| `shortfall` | Debt that `keeper_pays` leaves uncovered, absorbed at settlement; zero when the rung covers. |
| `deadline_height` | `bitcoin-spv` tip height from which `refund_liquidation` accepts the escrow, while its rung is not co-signed: the current tip plus 144. |

The contract pulls exactly `max_usdc_in`, the amount the keeper signed for, and sends back `max_usdc_in - keeper_pays` in the same call, so the signature still matches when the call lands ledgers later and `keeper_pays` has changed with the debt. The keeper must hold `max_usdc_in`. Refused with `SlippageExceeded`, and nothing moved, when `keeper_pays` is above it. A position with no stored ladder is refused with `LadderMissing`.

The escrow is neither lent nor withdrawn. The debt moves from `total_borrowed` to `total_pending_liquidation`, where it earns no interest and still counts under `max_total_borrowed`. The position is `Liquidating`, its `usdc_debt` frozen: `borrow`, `repay`, `liquidate` and `write_off` refuse it with `PositionNotActive`. The keeper's bonus is the Bitcoin the rung pays it above what it put in; no USDC bonus is paid.

The testnet instance deployed on 2026-12-30 takes no `max_usdc_in`, returns no receipt and has no `quote_liquidation`. It has no escrow either: the keeper pays the debt straight into the pool and receives a USDC bonus from the reserve, the position is `Liquidated` at once, and the event is `liquidate`.

```rust
pub fn liquidate(keeper: Address, outpoint: Outpoint, max_usdc_in: i128) -> Result<LiquidationReceipt, WritzLendError>
// { trigger, debt, rung, keeper_sats, keeper_pays, overshoot, shortfall, rung_txid, deadline_height }
```

### `publish_rung_cosignature`

Stores the protocol's signature for the rung an open liquidation selected. With the borrower's, stored at the deposit, it completes a Bitcoin transaction that anyone can read with `get_liquidation_tx` and broadcast.

Permissionless: `submitter` signs the call but needs no role, and it works while the pool is paused. The contract rebuilds the rung from the position and its ladder, and checks `sig` against the protocol key in its configuration, so only a signature by that key over that exact transaction, with SIGHASH_ALL, is stored. `sig` has the form of the ladder's signatures: `r || s || recovery_id`, 65 bytes. Each liquidation takes one co-signature, and it is never replaced.

Refused, in this order, with:

- `PositionNotFound`, or `LadderMissing` when the position has no stored ladder.
- `CosignTargetNotOpen` when the position has no open liquidation: never liquidated, already settled or refunded, closed or written off.
- `RungNotSelected` when `rung` is not the one the liquidation selected.
- `AlreadyCosigned` when the co-signature is already stored, whatever `sig` is.
- `LadderSignatureHighS`, or `CosignatureInvalid` when the signature is not the protocol key's over the rung.

Emits `rung_cosigned`. The testnet instance deployed on 2026-12-30 has neither this call nor its two views, `get_liquidation_tx` and `is_rung_cosigned`.

```rust
pub fn publish_rung_cosignature(submitter: Address, outpoint: Outpoint, rung: u32, sig: BytesN<65>) -> Result<(), WritzLendError>
```

### `settle_liquidation`

Settles an open liquidation on an SPV proof that the selected rung confirmed on Bitcoin. Permissionless: anyone can submit the proof, no signature is required, and it works while the pool is paused. The proof is checked by `bitcoin-spv` as `deposit`'s is, with the same `min_confirmations`, and `raw_tx` is the rung's serialization without witness data, as `get_rung_tx` returns it. The age of the tip is not checked, and there is no height limit: a rung that confirmed settles its open escrow however late the proof comes, `deadline_height` included.

- The keeper's USDC, up to the debt, becomes liquidity of the lenders.
- `overshoot` is sent to the position's depositor. If that account cannot receive USDC (no trustline, at its limit, not authorized), the settlement still goes ahead and the amount waits in `Escrow::overshoot_due` for `claim_overshoot`.
- `shortfall` is a loss, absorbed in the order `write_off` uses: the reserve, then every lender through `supply_index`, then `unabsorbed_loss`. It can impair the pool the same way. It is known since `liquidate` but taken only at settlement: a lender who withdraws in between does not bear it, and one who supplies in between does.
- The position becomes `Liquidated` with `usdc_debt` zero, the escrow `Settled`, and a `liquidation_settled` event records the proof and the split.

Refused with `EscrowNotFound` when the position was never liquidated, `EscrowNotOpen` when its escrow is settled or refunded, and `SettlementTxMismatch` when the proven transaction is not the selected rung. When the proof itself does not hold, the call fails with the code of the `bitcoin-spv` error (`MerkleProofInvalid`, `InsufficientConfirmations`, `NotOnBestChain`, `BlockDepthUnknown`, `ReorgPending`), which is not a `WritzLendError` even where the numbers coincide.

A caller that builds the transaction footprint itself should declare the depositor's USDC balance or trustline as read-write even if the simulation could not pay it, since the payment is attempted on execution.

```rust
pub fn settle_liquidation(outpoint: Outpoint, block_hash: BytesN<32>, merkle_proof: Vec<BytesN<32>>, tx_index: u32, raw_tx: Bytes) -> Result<(), WritzLendError>
```

### `claim_overshoot`

Pays a position's depositor the overshoot its settlement could not deliver, and returns the amount. Permissionless: no signature is required, it works while the pool is paused, and it never pays anyone but the depositor. Refused with `EscrowNotFound` when the position was never liquidated, and with `NothingToClaim` when nothing is owed. While the account still cannot receive USDC the call fails with the token's error and the amount stays owed. Emits `overshoot_claimed`.

```rust
pub fn claim_overshoot(outpoint: Outpoint) -> Result<i128, WritzLendError>
```

### `refund_liquidation`

Undoes an open liquidation whose selected rung was not co-signed in time: the keeper gets its USDC back and the position its debt. Permissionless: anyone may call it, no signature is required, and it works while the pool is paused.

Accepted from the escrow's `deadline_height` on, `SETTLEMENT_WINDOW_BLOCKS` (144) above the `bitcoin-spv` tip the liquidation opened at, and only while the rung is not co-signed: a co-signed rung can confirm on Bitcoin at any time, so its escrow only ever settles. The deadline closes nothing by itself. Until someone calls `refund_liquidation`, the rung can still be co-signed and settled.

- `keeper_pays`, whole, is sent to the escrow's keeper. If that account cannot receive USDC (no trustline, at its limit, not authorized), the refund still goes ahead and the amount waits for `claim_keeper_refund`.
- The debt the liquidation opened with moves back from `total_pending_liquidation` to `total_borrowed`. It earned no interest in escrow and earns it again from this ledger.
- The position is `Active` again and the escrow `Refunded`: it can be repaid, borrowed on, liquidated again or written off, under the usual rules. No overshoot is paid and no shortfall is taken.
- A `liquidation_refunded` event records the amount and whether it was paid.

Refused, in this order, with `EscrowNotFound` when the position was never liquidated, `EscrowNotOpen` when its escrow is settled or refunded, `StaleBitcoinTip` when `bitcoin-spv` has no tip or its header is older than `max_tip_age_secs`, `SettlementDeadlineNotReached` below the deadline, and `RungCosigned` when the rung is co-signed.

**Rule for the co-signer.** A co-signature is public from the moment its transaction is submitted, even if the transaction lands after the refund and is refused. The co-signer must therefore stop signing with a safety margin before `deadline_height`, and submit with short transaction time bounds. It must measure that margin on the higher of Bitcoin's own tip and the light client's: a lagging light client can be brought past the deadline and the refund called in the same ledger. That tip may also be as old as `max_tip_age_secs` when the liquidation opens, which shortens the window: about a day less the tip's age.

A caller that builds the transaction footprint itself should declare the keeper's USDC balance or trustline as read-write even if the simulation could not pay it, since the payment is attempted on execution.

```rust
pub fn refund_liquidation(outpoint: Outpoint) -> Result<(), WritzLendError>
```

### `claim_keeper_refund`

Pays a keeper every refund `refund_liquidation` could not deliver, in one amount, and returns it. Permissionless: no signature is required, it works while the pool is paused, and it never pays anyone but `keeper`. Refused with `NothingToClaim` when that keeper is owed nothing. While the account still cannot receive USDC the call fails with the token's error and the amount stays owed. Emits `keeper_refund_claimed`.

```rust
pub fn claim_keeper_refund(keeper: Address) -> Result<i128, WritzLendError>
```

### `get_keeper_refund_due`

What `claim_keeper_refund` would pay a keeper now, in stroops; zero when nothing is owed.

```rust
pub fn get_keeper_refund_due(keeper: Address) -> i128
```

### `get_escrow`

The liquidation of a position on the terms it was opened with, or `None` if it was never liquidated. Kept after it settles or is refunded, until another liquidation of the position replaces it. `price` is the oracle price the rung was selected at, in stroops per BTC, `opened_tip` the `bitcoin-spv` tip at that moment, and `rung_txid` the only transaction that settles it. `overshoot_due` is non-zero only on a `Settled` escrow whose payment to the depositor failed. `deadline_height` is the tip height from which `refund_liquidation` accepts it.

```rust
pub fn get_escrow(outpoint: Outpoint) -> Option<Escrow>
// { keeper, trigger, debt, keeper_pays, overshoot, shortfall, price, rung, keeper_sats, rung_txid, opened_tip, overshoot_due, deadline_height, status: Open | Settled | Refunded }
```

### `write_off`

Writes off the debt of a defaulted position. Permissionless: no signature is required, no USDC moves, and it works while the pool is paused. A position is in default when it is `Active`, owes debt, and the `bitcoin-spv` tip has reached its timelock height H minus 287, exactly where `liquidate` stops accepting it, so every tip height from the loan's maturity on admits one of the two and none admits both. From there the protocol can no longer enforce collection: liquidation is closed, and the borrower can reclaim the BTC alone from H + 1. A voluntary `repay` is still accepted until someone writes the position off; once `write_off` is called, it wins.

The debt, with interest accrued to the current ledger, leaves `total_borrowed`, so it stops accruing interest and stops counting in utilization. The loss is absorbed in a fixed order: the protocol reserve first, in full; then every lender at once through `supply_index`, the decrease rounded up, against the lenders; then anything beyond what the lenders hold goes to `ProtocolState::unabsorbed_loss`. The position becomes `Defaulted` with `usdc_debt` zero, and a `written_off` event records the split. A `Defaulted` position is final: `repay`, `borrow` and `liquidate` refuse it with `PositionNotActive`, and `publish_release_psbt` with `PositionNotClosed`. Its BTC stays in its script until the timelock height.

Refused with `PositionNotFound`, `PositionNotActive` (closed, being liquidated, liquidated or already written off), `NotDefaulted` (no debt, or the tip below H - 287), or `StaleBitcoinTip` when `bitcoin-spv` has no tip or a chain switch is pending (`get_pending_reorg`). The tip's age is not checked: an old tip under-reports the height, so it can only delay a write-off.

After a write-off that leaves the supply index below one tenth of its starting value, or any `unabsorbed_loss`, the pool is impaired: `supply_usdc` and `borrow` are refused with `PoolImpaired`. The loss that impairs the pool records the supply index just before it as `ProtocolState::recovery_index`, the most `cover_loss` can restore the index to; a further loss while the pool stays impaired keeps that target. No admin call lifts the impairment. Interest from remaining borrowers can lift the index back above one tenth, and `cover_loss` can repair the loss.

The `written_off` event also carries `impaired_after` and `recovery_index` (`0` when no recovery is open).

```rust
pub fn write_off(outpoint: Outpoint) -> Result<(), WritzLendError>
```

### `cover_loss`

Brings USDC from `from` into an impaired pool to repair a loss in full, and returns the USDC it used. Permissionless: `from` signs and pays, no other authorization is needed, and it works while the pool is paused. A cover is voluntary: nothing in the protocol commits anyone, Writz included, to cover a loss.

A cover pays the whole need or is refused: `amount` must be at least `get_recovery_need` when the call executes, otherwise it fails with `CoverBelowNeed` and no USDC moves. Payers who want to share a cover pool their funds first. The need pays `unabsorbed_loss` first, then raises `supply_index` for every lender at once, in proportion to their scaled balance, to `recovery_index` and never above it. A cover therefore restores each lender to at most the value they held just before the impairing loss, and lender assets rise by at most the USDC brought in, the index raise rounded down. It clears `recovery_index` and reopens the pool; a further cover is refused with `PoolNotImpaired`. The reserve and `total_borrowed` are not touched, and the covered USDC can be withdrawn at once.

The contract pulls exactly `amount`, the amount `from` signed for, and sends `amount - used` back in the same call. Interest only lowers the need, so an amount that met the need at simulation still meets it when the call lands ledgers later. The `loss_covered` event records `used` and `refunded`.

It is accepted only while the pool is impaired, when `supply_usdc` is refused, so every scaled unit that receives a cover was held when the loss was absorbed and a new supplier cannot capture it. A lender who withdraws during the impairment takes what is there and receives nothing from a later cover. A pool that interest lifts back above one tenth reopens on its own; its recovery ends there and `recovery_index` is cleared at the next accrual. An impaired pool that every lender has left has no need to cover and stays closed to new supply and borrows.

Refused with `InvalidCoverAmount` (zero or negative amount), `PoolNotImpaired`, `NothingToCover` (impaired, but the need is zero: no lender holds a claim and nothing is unabsorbed), `CoverBelowNeed` or `Overflow`. Emits `loss_covered`.

```rust
pub fn cover_loss(from: Address, amount: i128) -> Result<i128, WritzLendError>
```

### `get_recovery_need`

The USDC, in stroops, a `cover_loss` would use now to repair the pool in full: any `unabsorbed_loss` plus what restores `supply_index` to `recovery_index`, rounded up, on the state projected to the current ledger. It is the least a `cover_loss` must offer. `0` when the pool is not impaired, or when no lender holds a claim and nothing is unabsorbed.

```rust
pub fn get_recovery_need() -> Result<i128, WritzLendError>
```

### `set_max_total_borrowed`

Sets the pool's exposure cap, the most USDC that can be borrowed in total (`max_total_borrowed`, 50,000 USDC by default); a borrow past it fails with `ExposureCapExceeded`. Admin only; emits `max_total_borrowed_set`.

```rust
pub fn set_max_total_borrowed(caller: Address, max: i128) -> Result<(), WritzLendError>
```

### `set_borrow_timelock_margin`

Sets how many Bitcoin blocks before its timelock height a position matures. It applies to deposits made after the change only: the `maturity_height` of an existing position never moves. Admin only; 4,320 to 105,000, else `InvalidTimelockParams`: the margin can be raised, never lowered below the default. Emits `borrow_timelock_margin_set`.

```rust
pub fn set_borrow_timelock_margin(caller: Address, blocks: u32) -> Result<(), WritzLendError>
```

### `set_max_tip_age`

Sets how old the `bitcoin-spv` tip may be, in seconds, for `borrow`, `liquidate` and `refund_liquidation` to rely on it: its header time for all three, and for `borrow` also the ledger time it last changed. Admin only; 1 to 48 hours, else `InvalidTimelockParams`. Emits `max_tip_age_set`.

```rust
pub fn set_max_tip_age(caller: Address, secs: u64) -> Result<(), WritzLendError>
```

### `set_relayer`

Updates the relayer address authorized to call `publish_release_psbt`. Admin only; emits `relayer_set`.

```rust
pub fn set_relayer(caller: Address, new_relayer: Address) -> Result<(), WritzLendError>
```

### `set_oracle`

Updates the oracle contract address used for BTC/USD pricing. Admin only.

```rust
pub fn set_oracle(caller: Address, new_oracle: Address) -> Result<(), WritzLendError>
```

### `set_entry_ttl`

Sets how long per-user entries (positions, supply balances, release PSBTs) are kept live, in ledgers. A new position and its ladder live longer than this when their timelock is further away (see [Storage and TTL management](/how-it-works/stellar-side#storage-and-ttl-management)). Admin only, same bounds as the constructor's `entry_ttl_ledgers` (17,280 to 3,110,400, else `InvalidEntryTtl`). Applies to entries written or touched after the change only; emits `entry_ttl_set`.

```rust
pub fn set_entry_ttl(caller: Address, entry_ttl_ledgers: u32) -> Result<(), WritzLendError>
```

### `set_spv_contract`

Updates the `bitcoin-spv` contract every later call reads: the proofs of `deposit` and `settle_liquidation`, and the Bitcoin tip. Admin only. Deposits already credited are not verified again. An open escrow settles against the contract set when the proof is submitted, and a rung mined at or below the new contract's checkpoint can never be proven there: change it only while `total_pending_liquidation` is zero. Pointing back to the previous contract makes the escrow provable again. The deadline of `refund_liquidation` is measured on the contract set, too. Emits `spv_contract_set`.

```rust
pub fn set_spv_contract(caller: Address, new_spv_contract: Address) -> Result<(), WritzLendError>
```

### `set_paused`

Pauses or unpauses new deposits/borrows/USDC supply. Admin only.

```rust
pub fn set_paused(caller: Address, paused: bool) -> Result<(), WritzLendError>
```

### `set_guardian`

Sets the guardian, the one account besides the admin that can pause the pool, or disables the role with `None`. Admin only; emits `guardian_set`. There is no guardian until the admin sets one: the guardian is set after deployment, not by the constructor. The testnet instance has no guardian set.

```rust
pub fn set_guardian(caller: Address, guardian: Option<Address>) -> Result<(), WritzLendError>
```

### `guardian_pause`

Pauses new deposits, borrows and USDC supply. Guardian only: refused with `Unauthorized` when no guardian is set or the caller is not the configured one. It sets the same flag as `set_paused`, so `repay`, `withdraw_supply`, `liquidate`, `settle_liquidation`, `refund_liquidation`, `claim_overshoot`, `claim_keeper_refund`, `write_off` and `publish_release_psbt` keep working, and it emits `guardian_paused`. On a pool that is already paused the call succeeds without a write or an event. The guardian cannot unpause and has no other privilege; only the admin unpauses, with `set_paused`.

```rust
pub fn guardian_pause(guardian: Address) -> Result<(), WritzLendError>
```

### `get_guardian`

Returns the configured guardian, or `None` when the role is disabled.

```rust
pub fn get_guardian() -> Option<Address>
```

### `publish_release_psbt`

Publishes a co-signed Path A release PSBT for a repaid position. Relayer only.

Only a `Closed` position takes a release, whether it was closed by repaying its debt or by the zero-debt close: an `Active`, `Liquidating`, `Liquidated` or `Defaulted` position is refused with `PositionNotClosed`. A position holds one release. Publishing the same bytes again succeeds without a write, so a relayer retry is harmless, and different bytes are refused with `ReleaseAlreadyPublished`, so a stored release is never replaced.

```rust
pub fn publish_release_psbt(relayer: Address, outpoint: Outpoint, psbt: Bytes) -> Result<(), WritzLendError>
```

### `get_release_psbt`

Returns the relayer-published release PSBT for a position, or `None` if the relayer hasn't published one yet (or the position was never fully repaid).

```rust
pub fn get_release_psbt(outpoint: Outpoint) -> Option<Bytes>
```

### `get_position`

Returns the position at the given collateral outpoint, or `None`. `Position::btc_txid` and `Position::collateral_vout` are that outpoint. An `Active` position is projected to the current ledger, as the next write would compute it: `usdc_debt` includes the interest accrued since the position was last touched, `debt_index` is the projected borrow index (the value of `get_borrow_index`) and `last_update_ledger` is the current ledger. Nothing is written. `Closed`, `Liquidating`, `Liquidated` and `Defaulted` positions are returned as stored. Repaying the returned `usdc_debt` in the same ledger closes the position.

```rust
pub fn get_position(outpoint: Outpoint) -> Option<Position>
```

### `get_ladder`

Returns the pre-signed liquidation transactions of a position, whatever its status, or `None` if there is no such position: `LadderView { collateral_vout, collateral_sats, payout_spk, keeper_spk, sigs, rung_txids }`, with one signature and one txid (internal byte order) per rung, in rung order. With the position's `user_pubkey` and `timelock_height` and the protocol key, it is enough to rebuild each rung and check its signature.

```rust
pub fn get_ladder(outpoint: Outpoint) -> Option<LadderView>
```

### `get_rung_tx`

Returns the unsigned serialization of rung `rung` (0 to 9) of a position's ladder, or `None` if there is no such position or rung.

```rust
pub fn get_rung_tx(outpoint: Outpoint, rung: u32) -> Option<Bytes>
```

### `get_liquidation_tx`

Returns the rung a liquidation selected as a complete Bitcoin transaction, witness included, ready to broadcast, or `None` until its co-signature is stored. It is still returned after the liquidation settles. Its txid is the `rung_txid` of the escrow. `settle_liquidation` takes the serialization without witness data instead, from `get_rung_tx`.

```rust
pub fn get_liquidation_tx(outpoint: Outpoint) -> Option<Bytes>
```

### `is_rung_cosigned`

Whether the protocol's signature for the selected rung is stored.

```rust
pub fn is_rung_cosigned(outpoint: Outpoint) -> bool
```

### `get_health_ratio_bp`

Returns the health ratio (in basis points) for a position, on its debt with interest accrued to the current ledger (the same debt `get_position` returns). `15000` is 150%; below `12000` the position is under the liquidation threshold (from its maturity an unpaid position is liquidatable at any ratio); `i128::MAX` means no debt.

```rust
pub fn get_health_ratio_bp(outpoint: Outpoint) -> Result<i128, WritzLendError>
```

### `quote_liquidation`

The terms `liquidate` would accept for a position now, on its debt with interest accrued to the current ledger, with the fields of its receipt, or the error it would return. Anyone may call it. It has no caller and no bound to check, so it never returns `NotKeeper` or `SlippageExceeded`.

```rust
pub fn quote_liquidation(outpoint: Outpoint) -> Result<LiquidationQuote, WritzLendError>
```

### `get_keeper`

The registered keeper's Stellar address and Bitcoin output script, as set at construction.

```rust
pub fn get_keeper() -> Result<KeeperInfo, WritzLendError> // { address: Address, script_pubkey: Bytes }
```

### `get_borrow_timelock_margin`

Blocks before its timelock height at which a position created now matures (see `set_borrow_timelock_margin`). An existing position keeps its own `maturity_height`.

```rust
pub fn get_borrow_timelock_margin() -> Result<u32, WritzLendError>
```

### `get_max_tip_age`

Oldest the `bitcoin-spv` tip may be, in seconds, for `borrow`, `liquidate` and `refund_liquidation` to rely on it (see `set_max_tip_age`).

```rust
pub fn get_max_tip_age() -> Result<u64, WritzLendError>
```

Every view below except `get_protocol_state` is projected: it applies the interest accrued since the last write to the current ledger, without writing it, so it returns what the next write would compute in the same ledger. Amounts are USDC stroops (7 decimals); indexes are scaled by `10^18`.

### `get_borrow_rate_bp`

Annual borrow rate in basis points (e.g. 800 = 8%), on the projected pool totals.

```rust
pub fn get_borrow_rate_bp() -> i128
```

### `get_supply_rate_bp`

Annual supply rate in basis points, on the projected pool totals.

```rust
pub fn get_supply_rate_bp() -> i128
```

### `get_protocol_state`

The protocol state exactly as stored at the last write. Its indexes and totals exclude interest accrued since `index_ledger`; use the projected views for current values. `total_pending_liquidation` is the debt of every open liquidation escrow. `unabsorbed_loss` is the uncollected debt neither the reserve nor the lenders could absorb, and `recovery_index` the supply index just before the loss that impaired the pool (`0` when no recovery is open; see `cover_loss`).

```rust
pub fn get_protocol_state() -> ProtocolState
```

### `get_supply_balance`

A lender's current value in USDC stroops, interest included: `floor(scaled * supply_index / 10^18)` at the projected supply index. It grows between writes while anything is borrowed.

```rust
pub fn get_supply_balance(lender: Address) -> i128
```

### `get_supply_position`

A lender's scaled units as stored, and their current value as `get_supply_balance` returns it.

```rust
pub fn get_supply_position(lender: Address) -> SupplyPosition // { scaled: i128, value: i128 }
```

### `get_supply_index` / `get_borrow_index`

The supply and borrow indexes projected to the current ledger, scaled by `10^18`.

```rust
pub fn get_supply_index() -> i128
pub fn get_borrow_index() -> i128
```

### `get_pool_totals`

Projected pool totals in USDC stroops. `available` is `total_supply_assets - total_borrowed - pending_liquidation`, never below zero: what a lender could withdraw or a borrower draw now. `pending_liquidation` is the debt of every open liquidation escrow.

```rust
pub fn get_pool_totals() -> PoolTotals // { total_supply_assets, total_borrowed, reserve_usdc, available, pending_liquidation }
```

### `refresh_position_ttl`

Extend the TTL of a position entry, and of its ladder, escrow and rung co-signature, to the full `entry_ttl_ledgers` window (180 days on mainnet).

```rust
pub fn refresh_position_ttl(outpoint: Outpoint) -> bool
```

### `refresh_supply_balance_ttl`

Extend the TTL of a lender's supply balance entry to the full `entry_ttl_ledgers` window.

```rust
pub fn refresh_supply_balance_ttl(lender: Address) -> bool
```

### `refresh_protocol_ttl`

Extend the TTL of the global protocol accounting entry, the configuration, and the contract instance and code to their full 90-day window.

```rust
pub fn refresh_protocol_ttl()
```

### `refresh_release_psbt_ttl`

Extend the TTL of a published release PSBT to another window.

```rust
pub fn refresh_release_psbt_ttl(outpoint: Outpoint) -> bool
```

### Events

Topic fields are in **bold**.

| Event | Topic | Fields |
|---|---|---|
| `DepositEvent` | `deposit` | **txid**, btc_satoshis, timelock_height, vout, maturity_height |
| `LadderStoredEvent` | `ladder_stored` | **txid**, vout, payout_spk, keeper_spk, rung_txids, sigs |
| `BorrowEvent` | `borrow` | **txid**, borrower, usdc_amount, vout |
| `RepayFullEvent` | `repay_full` | **txid**, repayer, p2wsh_script_pubkey, vout |
| `RepayEvent` | `repay` | **txid**, usdc_amount, vout |
| `LiquidationOpenedEvent` | `liquidation_opened` | **txid**, **keeper**, vout, trigger, debt, keeper_pays, price, rung, keeper_sats, rung_txid, tip_height, deadline_height |
| `RungCosignedEvent` | `rung_cosigned` | **txid**, vout, rung, rung_txid, sig |
| `LiquidationSettledEvent` | `liquidation_settled` | **txid**, vout, rung_txid, block_hash, block_height, confirmations, to_lenders, overshoot, shortfall, overshoot_paid (`false` when the overshoot waits for `claim_overshoot`) |
| `LiquidationRefundedEvent` | `liquidation_refunded` | **txid**, **keeper**, vout, amount, tip_height, refund_paid (`false` when the amount waits for `claim_keeper_refund`) |
| `OvershootClaimedEvent` | `overshoot_claimed` | **txid**, **depositor**, vout, amount |
| `KeeperRefundClaimedEvent` | `keeper_refund_claimed` | **keeper**, amount |
| `WrittenOffEvent` | `written_off` | **txid**, debt, from_reserve, from_lenders, unabsorbed, supply_index_before, supply_index_after, tip_height, vout, impaired_after, recovery_index |
| `LossCoveredEvent` | `loss_covered` | **from**, used, refunded, to_unabsorbed, to_lenders, supply_index_before, supply_index_after, recovery_index, unabsorbed_after, impaired_after |
| `SupplyEvent` | `supply` | **supplier**, usdc_amount, scaled_amount, supply_index, total_supply_assets |
| `WithdrawEvent` | `withdraw` | **supplier**, usdc_amount, scaled_amount, supply_index, total_supply_assets |
| `PausedSetEvent` | `paused_set` | **admin**, paused |
| `OracleSetEvent` | `oracle_set` | **admin**, new_oracle |
| `EntryTtlSetEvent` | `entry_ttl_set` | **admin**, entry_ttl_ledgers |
| `GuardianSetEvent` | `guardian_set` | **admin**, guardian (`None` when the role is disabled) |
| `GuardianPausedEvent` | `guardian_paused` | **guardian** |
| `MaxTotalBorrowedSetEvent` | `max_total_borrowed_set` | **admin**, max_total_borrowed |
| `BorrowTimelockMarginSetEvent` | `borrow_timelock_margin_set` | **admin**, borrow_timelock_margin_blocks |
| `MaxTipAgeSetEvent` | `max_tip_age_set` | **admin**, max_tip_age_secs |
| `RelayerSetEvent` | `relayer_set` | **admin**, new_relayer |
| `SpvContractSetEvent` | `spv_contract_set` | **admin**, new_spv_contract |

`scaled_amount` is the number of scaled units minted (`supply`, rounded down) or burned (`withdraw`, rounded up, or the whole balance on a full withdrawal), and `supply_index` is the index it was scaled at, after accrual. A lender's `scaled_amount` summed over its `supply` events, minus its `withdraw` events, equals its stored scaled balance; that balance times the current supply index, divided by `10^18`, is what `get_supply_balance` returns. `total_supply_assets` is the pool's total lender assets after the call.

Every admin setter emits its `_set` event with the new value.

### Errors

`WritzLendError`, returned as a contract error code.

| Code | Error | Meaning |
|---|---|---|
| 1 | `AlreadyInitialized` | Contract has already been initialized. |
| 2 | `NotInitialized` | Contract has not been initialized yet. |
| 3 | `Unauthorized` | Caller is not the account the entry point is restricted to: the admin, the relayer, the guardian or the position's depositor. |
| 4 | `SpvVerificationFailed` | The SPV verification call to the bitcoin-spv contract failed. |
| 5 | `OutputNotFound` | No P2WSH output matching the provided scriptPubKey was found in the transaction. |
| 6 | `DepositTooSmall` | The BTC deposit is below the minimum required amount. |
| 7 | `PositionAlreadyExists` | A position already exists for this collateral outpoint. |
| 8 | `PositionNotFound` | No position found for the given collateral outpoint. |
| 9 | `PositionNotActive` | The position is not in Active status (closed, being liquidated, liquidated or written off as defaulted). |
| 10 | `ExceedsCollateralRatio` | The borrow amount would exceed the maximum loan-to-value ratio. |
| 11 | `InsufficientLiquidity` | Not enough USDC liquidity in the pool. |
| 12 | `RepayExceedsDebt` | Repayment amount exceeds the outstanding debt. |
| 13 | `InsufficientSupply` | The withdrawal is above the lender's balance, interest included. |
| 14 | `PositionHealthy` | The loan is not due yet and its health ratio is at or above the liquidation threshold, so it cannot be liquidated. |
| 15 | `Overflow` | An integer overflow or underflow was detected. |
| 16 | `InvalidScriptPubKey` | The provided scriptPubKey is not a valid 34-byte P2WSH scriptPubKey. |
| 17 | `Paused` | The contract is paused: new deposits, borrows, and USDC supply are refused. Existing positions can still repay, withdraw, liquidate, and release BTC; a pause only blocks new risk-taking. |
| 18 | `OraclePriceUnavailable` | The oracle returned no price for BTC/USD, or its raw price converted to a zero or negative USDC-stroops value. |
| 19 | `OraclePriceStale` | The oracle's last price update is older than `oracle::MAX_PRICE_STALENESS_SECS`. |
| 20 | `InvalidUserPubkey` | `user_pubkey` is not a compressed secp256k1 public key encoding. |
| 21 | `ScriptPubKeyMismatch` | The supplied scriptPubKey is not the P2WSH of the Writz redeem script derived from the protocol key, `user_pubkey` and `timelock_height`, so the output is not locked under the protocol's control. |
| 22 | `InvalidTimelock` | `timelock_height` is not within the allowed window above the deposit block: too soon (an instant exit for a fresh position) or too far. |
| 23 | `InvalidProtocolPubkey` | The configured protocol public key is not a compressed secp256k1 public key encoding. |
| 24 | `ExposureCapExceeded` | The borrow would take the pool past its total exposure cap (see `Config::max_total_borrowed`). |
| 25 | `InvalidKeyProof` | `key_sig` is not a Bitcoin signed message by `user_pubkey` over this contract, the depositor and the deposit txid (GHSA-862g-739q-x6h8), or it is malformed, which includes an s above half the curve order. A signature that no key could have made can still abort the call instead (`spv_types::key_proof::signed_by`). |
| 26 | `ZeroShareAmount` | The amount is too small to mint or burn a single scaled unit at the current supply index, or is not positive. |
| 27 | `InvalidDepositParams` | A constructor `min_confirmations` is 0 or above `MAX_MIN_CONFIRMATIONS`, or `min_deposit_satoshis` is below `MIN_DEPOSIT_FLOOR_SATS`. |
| 28 | `InvalidEntryTtl` | A constructor or `set_entry_ttl` `entry_ttl_ledgers` is outside `MIN_ENTRY_TTL_LEDGERS..=MAX_ENTRY_TTL_LEDGERS`. |
| 29 | `UserKeyIsProtocolKey` | `user_pubkey` equals the protocol's co-signing key. Every key in the Writz script must be distinct, or the holder of that one key could complete the cooperative path alone. |
| 30 | `TimelockTooSoon` | The `bitcoin-spv` tip has reached the position's `maturity_height` (4,320 blocks before its timelock height by default), so not enough time is left before the timelock to borrow. |
| 31 | `StaleBitcoinTip` | The current Bitcoin height is not known well enough to measure a timelock against: `bitcoin-spv` has no tip yet, or, for `borrow`, `liquidate` and `refund_liquidation`, its tip header is older than `max_tip_age_secs`, or, for `write_off`, a chain switch is still rewriting its height index. |
| 32 | `LiquidationWindowClosed` | Fewer than `LIQUIDATION_CUTOFF_BLOCKS` (288) blocks remain between the `bitcoin-spv` tip and the position's timelock height, so the borrower's unilateral exit is about to open and a liquidation is no longer accepted. |
| 33 | `InvalidTimelockParams` | A `set_borrow_timelock_margin` or `set_max_tip_age` value is outside its allowed range. |
| 34 | `InvalidRepayAmount` | The `repay` amount is negative, or is zero while the position still owes debt. |
| 35 | `NotPositionOwner` | A zero-amount `repay`, which closes a position that owes nothing, was called by an account other than the position's depositor. |
| 36 | `InvalidBorrowAmount` | The `borrow` amount is zero or negative. |
| 37 | `NotKeeper` | `liquidate` was called by an account other than the registered keeper. |
| 38 | `NothingToLiquidate` | The position owes nothing, so there is nothing to liquidate. |
| 39 | `EscrowNotFound` | The position was never liquidated, so it has no escrow. |
| 40 | `EscrowNotOpen` | The position's escrow is already settled or refunded. |
| 41 | `SettlementTxMismatch` | The transaction proven to `settle_liquidation` is not the rung the liquidation selected. |
| 42 | `SlippageExceeded` | `liquidate` would cost the keeper more USDC than its `max_usdc_in`. |
| 43 | `SettlementDeadlineNotReached` | `refund_liquidation` was called while the `bitcoin-spv` tip is still below the escrow's `deadline_height`. |
| 44 | `RungCosigned` | `refund_liquidation` was refused because the selected rung is co-signed: it can confirm on Bitcoin, so only a settlement closes the escrow. |
| 45 | `InvalidKeeperScript` | The constructor `keeper_script_pubkey` is not a P2WPKH, P2WSH or P2TR scriptPubKey. |
| 46 | `NothingToClaim` | `claim_overshoot` was called for an escrow that owes the depositor nothing, or `claim_keeper_refund` for a keeper that is owed nothing. |
| 60 | `LadderMissing` | `deposit` was called with no ladder signatures, or `borrow`, `liquidate` or `quote_liquidation` for a position with no stored ladder. |
| 61 | `LadderLength` | The ladder does not have exactly one signature for each of the 10 rungs. |
| 62 | `LadderSignatureInvalid` | A ladder signature is not by `user_pubkey` over the rung the contract rebuilds. |
| 63 | `LadderSignatureHighS` | A ladder signature, or the co-signature of a rung, has an s value in the upper half of the curve order, which Bitcoin nodes do not relay. |
| 64 | `LadderAmountTooSmall` | The deposit is too small: an output of some rung would be below the Bitcoin dust limit. |
| 65 | `InvalidPayoutScript` | `payout_spk` is not a P2WPKH, P2WSH or P2TR scriptPubKey, or is the deposit's own script or the keeper's. |
| 66 | `VaultOutputAmbiguous` | The transaction pays the deposit script in more than one output, so the output to use as collateral is ambiguous. |
| 67 | `CosignTargetNotOpen` | `publish_rung_cosignature` was called for a position with no open liquidation: never liquidated, or already settled. |
| 68 | `RungNotSelected` | The rung given to `publish_rung_cosignature` is not the one the liquidation selected. |
| 69 | `CosignatureInvalid` | The co-signature is not by the protocol key over the selected rung. |
| 70 | `AlreadyCosigned` | The liquidation already has its co-signature, which is never replaced. |
| 80 | `PositionNotClosed` | `publish_release_psbt` was called for a position that is not `Closed`: it still owes debt, was never closed, is being liquidated, or was liquidated or written off. |
| 81 | `ReleaseAlreadyPublished` | `publish_release_psbt` was called with a PSBT that differs from the release already stored for the position. A stored release is never replaced; publishing the same bytes again succeeds. |
| 82 | `BitcoinTipNotUpdated` | `borrow` was refused because the `bitcoin-spv` tip last changed more than `max_tip_age_secs` of ledger time ago: the light client has stopped receiving headers, whatever time its tip header claims. |
| 83 | `NotDefaulted` | `write_off` was refused because the position is not in default: it owes nothing, or the `bitcoin-spv` tip is still more than 287 blocks below its timelock height, so it can still be repaid or liquidated. |
| 84 | `PoolImpaired` | `supply_usdc` or `borrow` was refused because uncollected debt has impaired the pool: the supply index is below one tenth of its starting value, or some loss exceeded what the reserve and the lenders could absorb. Repay, withdraw, liquidate, write-off and `cover_loss` keep working. |
| 85 | `InvalidCoverAmount` | The `cover_loss` amount is zero or negative. |
| 86 | `PoolNotImpaired` | `cover_loss` was refused because the pool is not impaired: it accepts new supply, so a cover could be shared with lenders who joined after the loss. |
| 87 | `NothingToCover` | `cover_loss` was refused because the pool is impaired but its need is zero: no lender holds a claim on it and no loss is unabsorbed. |
| 88 | `CoverBelowNeed` | `cover_loss` was refused because `amount` is less than the whole need (`get_recovery_need`). A cover pays the whole need or is refused; payers who want to share a cover pool their funds first. |
