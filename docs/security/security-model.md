---
title: "Security Model"
---

**What Writz protects, what it cannot protect, and what happens when things go wrong.**

No protocol is risk-free. This page explains Writz's security model honestly: what the system protects, what the trust assumptions are, and what happens in every relevant failure scenario.

---

## Security Properties

Writz v1 (Writz Lend on `bitcoin-spv` and `writz-lend`) is designed to provide two security properties to users:

**1. Self-custody:** Your BTC cannot be taken by Writz, by an attacker, or by anyone - unless your Bitcoin wallet private key is compromised. The P2WSH script enforces this at the Bitcoin Script level.

**2. Recoverability:** Even if Writz shuts down permanently, you can recover your BTC after the time-lock expires using only your Bitcoin wallet. No dependence on Writz's co-signing service after the lock expires.

**Not a property of v1: privacy.** Writz Lend positions are plaintext. Your Stellar address, the Bitcoin deposit it is linked to, your collateral, debt and health ratio are all public on chain.

---

## Trust Assumptions

Every component Writz relies on, what it holds, what it is trusted for and what happens if it fails, is in one table: [Trust Model](/security/trust-model). This page explains the mechanisms behind each row and walks through the failure scenarios.

Bitcoin's and Stellar's signature schemes both rest on the hardness of the elliptic curve discrete logarithm. A cryptographically relevant quantum computer would break secp256k1 (Bitcoin) and Ed25519 (Stellar) at once. This is not something Writz can fix by itself: the protocol's BTC custody depends on Bitcoin's own signature scheme remaining secure, and its USDC settlement depends on Stellar's. It is an acknowledged, industry-wide limitation, not a roadmap item.

---

## Component-Level Security Mechanisms

The properties above are enforced by specific mechanisms in `bitcoin-spv`, `writz-lend` and the relayer. This section documents how each one works and what its residual trade-offs are.

### Bitcoin SPV verification

`bitcoin-spv` is a header-chain light client, and `verify_transaction` is the sole gate a Bitcoin deposit must pass before Writz recognizes it. A caller no longer supplies a header chain: it proves a transaction against block headers the contract already stored, so a chain mined privately can never be presented. How this compares with wrapped Bitcoin and bridges, and which of their risks a light client still shares, is set out in [SPV vs Wrapped Bitcoin](/security/spv-vs-wrapped).

- **Anchored to a checkpoint.** `set_checkpoint` (admin-gated, callable exactly once) stores a real block's height, hash, `bits`, timestamp and the start time of its difficulty period. Every header accepted by `submit_headers` must descend from a stored header, so it must descend from that block. A header whose `prev_block_hash` is not stored is rejected with `UnknownParent`. Because the checkpoint can only be set once, the admin cannot later swap the trusted chain.
- **Proof-of-work and exact difficulty.** Each header must satisfy `SHA256d(header) < target(header.bits)` (`difficulty.rs::validate_proof_of_work`, replicating Bitcoin Core's `arith_uint256::SetCompact`), and must carry exactly the `bits` Bitcoin's rules require at its height: unchanged inside a 2016-block period, and at each boundary the retargeted value (`parent_target * clamp(timespan, 1/4, 4x) / 2 weeks`, capped at the network's proof-of-work limit, compact-encoded like `GetCompact`), so an attacker must expend the network's real difficulty. Testnet3/testnet4's minimum-difficulty exception is not modelled; only mainnet and signet are supported.
- **Most-work chain.** Headers accumulate chainwork, and the contract tracks the tip with the most work and a height-to-hash index. A transaction is only provable in a block on that chain, buried under at least `min_confirmations` blocks. A heavier fork becomes the best tip at once and re-points the index down to where the two chains meet, at most 16 slots per `submit_headers` call and 28 per `continue_reorg`; a longer switch continues across calls, with no depth limit, and while it is pending `verify_transaction` refuses every proof (`ReorgPending`). When it completes, a transaction that existed only in the orphaned branch is no longer provable, also after a switch to a shorter but heavier chain and back: index slots above the best tip are never trusted. The testnet instance has this behaviour.
- **Timestamps.** Headers more than two hours ahead of ledger time are rejected, and from the 11th block after the checkpoint on a header must be later than the median time of the 11 blocks before it, as in Bitcoin.
- **Tip freshness in ledger time.** The light client records the ledger timestamp of every change of its tip, and `get_tip_status` returns it with the tip's header time. `writz-lend` refuses a borrow when either is more than `max_tip_age_secs` (six hours by default) old (`StaleBitcoinTip` for the header time, `BitcoinTipNotUpdated` for the last change), so a header timestamped up to two hours ahead cannot keep an outdated tip looking fresh, and a stop in header submission ends in no new loans, never in loans against an old tip. Repayment, withdrawal, liquidation and the release are not affected by the ledger-time rule.
- **No inner-node forgery.** `verify_transaction` rejects a 64-byte `raw_tx`, the size of a Merkle inner-node preimage, so an inner node can never be proven as a transaction.
- **Merkle branch bound to the index and the block's tree depth.** A branch is at most 24 hashes, `tx_index` must be below `2^len(branch)`, and the branch must be exactly as long as the block's tree depth. The depth is recorded once per block by `register_block_depth` from the block's coinbase: a transaction with exactly one input, whose previous outpoint is null, not 64 bytes long, folding to the block's Merkle root at index 0. Until a block's depth is recorded, its transactions cannot be proven (`BlockDepthUnknown`).
- **Coinbase proven only once mature.** The transaction at index 0 is the block's coinbase, whose outputs cannot be spent for 100 blocks and disappear if the block is reorganized away. `verify_transaction` refuses it below 100 confirmations, whatever `min_confirmations` the caller asks for (`CoinbaseImmature`).
- **Permissionless ingestion, optional allowlist.** `submit_headers` is open to anyone unless the admin names a submitter; the relayer submits routinely. The testnet deployment restricts it to the relayer account. **On signet, restrict it with `set_submitter`:** signet blocks are authenticated by a block signature that this contract does not verify, and signet's proof-of-work is trivially cheap, so on signet the header source must be a trusted submitter. On mainnet, proof-of-work at real difficulty is the security and submission can stay open.
- **Admin governance.** The admin cannot rewrite the trusted chain after the fact, but it chooses the checkpoint and the submitter, sets the storage windows (`set_ttls`) and can hand the role to another account (`set_admin`), so the `bitcoin-spv` admin account is a Stellar account intended to be configured as a 2-of-3 multisig via native `SetOptions` before mainnet - no contract code is involved, since `caller.require_auth()` already validates against whatever signing thresholds the admin account carries.

The contract is configured by its constructor at deployment. Until `set_checkpoint` has been called, `verify_transaction` and `submit_headers` fail closed with `CheckpointNotSet`.

**This same requirement extends to `writz-lend`'s admin account.** Its admin gates `set_oracle`, `set_spv_contract`, `set_relayer`, `set_max_total_borrowed`, `set_borrow_timelock_margin` (raise only), `set_max_tip_age`, `set_entry_ttl`, `set_paused` and `set_guardian`, which govern the lending flow's trust assumptions and who can publish a BTC release. `writz-lend` has no function to change its admin, so its admin account is fixed for the contract's lifetime, as are its keeper address and the keeper's Bitcoin output script. Neither contract enforces multisig in contract logic: both depend on the underlying Stellar account being configured as a multisig externally. **Before mainnet, both admin accounts need the same 2-of-3 (or stricter) multisig configuration.**

**The `writz-lend` guardian is deliberately not the admin.** It is a single key the admin sets after deployment with `set_guardian`, so that an automated monitor can stop new exposure without waking the multisig. It can call `guardian_pause` and nothing else: it cannot unpause, call any admin entry point or move funds, so a stolen guardian key can cause a pause and nothing more, which the admin reverses with `set_paused` and ends by replacing or clearing the guardian with `set_guardian`. The pause lives in the lending contract, not in the light client: `bitcoin-spv` has no pause, because stopping header submission would only make its tip stale. The testnet instance has a guardian since 2026-12-31, reserved for the watchtower; until the watchtower runs, nothing pauses the pool automatically.

The contract already is a stateful light client: it accumulates its own validated chainwork across calls and follows the most-work chain, as described above. What it still trusts is its starting point, the checkpoint, which is set once and is public, so anyone can compare it with a Bitcoin node. Planned hardening (proof-depth binding, redundant relayers and an independent monitor) and how this model compares with wrapped Bitcoin and bridges are set out in [SPV vs Wrapped Bitcoin](/security/spv-vs-wrapped).

### Deposit script binding (`writz-lend`)

An SPV proof shows a Bitcoin transaction is real and confirmed; it does not show who controls its outputs. `writz-lend::deposit` therefore never trusts the caller's scriptPubKey. It rebuilds the Writz redeem script from three values - the protocol co-signing key fixed in the contract's config, the depositor's key and the timelock - hashes it, and requires the deposit output to be exactly that P2WSH. An output the depositor can spend alone, or someone else's UTXO, cannot match, so it can never be registered as collateral. (`bitcoin-script`'s `buildRedeemScript` and the contract's `script.rs` are kept byte-identical; the contract tests pin them against reference vectors from the TypeScript builder.)

The timelock must also fall 1,008 to 105,000 blocks (about 7 days to 2 years) above the block that confirmed the deposit, so the CLTV escape hatch is never an instant exit for a freshly-deposited position. The protocol key is fixed for the contract's lifetime; rotating it means deploying a new contract.

### Deposit key ownership (`writz-lend`)

Rebuilding the Writz script proves an output is locked under the protocol's co-signing key, not that the Stellar caller owns it. The user key appears in the deposit transaction's own input witness and the timelock is guessable, so anyone watching Bitcoin could register someone else's deposit as their own position and borrow against it (GHSA-862g-739q-x6h8). `deposit` therefore takes `key_sig`: a standard Bitcoin signed message (BIP-137, a wallet's ECDSA "sign message") by `user_pubkey` over

```text
Writz deposit
contract:<this contract>
depositor:<the depositor's address>
txid:<the deposit txid, display order>
```

The contract rebuilds that text, recovers the signer with `secp256k1_recover`, and requires it to be `user_pubkey` (`spv-types::key_proof`). Naming the contract and the depositor means a signature cannot be replayed into another contract, another deployment, or another account. The app asks the connected Bitcoin wallet for this signature right before the deposit transaction.

### Interest accrual (`writz-lend`)

If interest were charged at the rate in force when a position is next touched, a borrower could supply a large amount right before repaying, crash utilization and the rate, and reprice months of debt at almost nothing, then withdraw (GHSA-c9gg-c476-9vc8, GHSA-frj5-5wmv-wvm3). `writz-lend` therefore keeps a global borrow index that grows at the rate in force over each interval and is brought up to date before anything changes utilization: supply, withdraw, borrow, repay, liquidate, settle and refund. A position's debt scales with the index since it was last settled, so a past interval is always priced at the rate that applied during it.

### Merkle proof integrity (duplicate-leaf ambiguity)

Bitcoin's block Merkle tree duplicates the last transaction when a block has an odd transaction count - a well-known quirk (the class of issue behind CVE-2012-2459) that lets the same txid produce a valid-looking inclusion proof at two adjacent indices. Rather than special-casing the Merkle verifier (which would incorrectly reject the *legitimate* proof for the last transaction in any odd-count block - covered by the `merkle_seven_tx_odd_count` test), `writz-lend::deposit` rejects any deposit whose Bitcoin txid has already been recorded, independent of which Merkle index was supplied: it refuses a txid it already holds as a position, and `bitcoin-spv::consume_writz_outpoint` refuses an output already in the registry's Writz namespace, which every Writz pool on the light client shares. This closes the double-collateralization path at the layer that actually needs to enforce uniqueness, rather than in the Merkle math itself.

### Contract initialization (constructors)

Both contracts (`bitcoin-spv` and `writz-lend`) take their admin and configuration in a `__constructor` that runs atomically as part of deployment, so there is no separate initialization transaction for anyone to front-run (GHSA-422m-f73x-fh58).

### SegWit transaction handling

For SegWit deposits, `verify_transaction` computes the txid as `SHA256d` of the caller-supplied raw transaction bytes, which must be the non-witness serialization (Bitcoin's block Merkle tree is built over non-witness txids, not `wtxid`). The contract has no way to verify on-chain that witness data was stripped correctly - if it wasn't, the computed hash won't match the Merkle root and the deposit simply fails with `MerkleProofInvalid`. This is a liveness concern only (a failed proof can be retried with correctly stripped bytes); no funds are ever at risk from a stripping mistake. The relayer's transaction-stripping logic carries dedicated test coverage for legacy, P2WPKH, P2WSH, and P2TR shapes, including multi-input transactions with distinct per-input witness stacks.

### Emergency recovery timelock (CLTV / nSequence)

The P2WSH cooperative-release path requires the protocol's co-signature; the fallback path uses `OP_CHECKLOCKTIMEVERIFY` so a user can always recover BTC unilaterally once the timelock expires. CLTV has a sharp edge: if the spending input's `nSequence` is `0xFFFFFFFF` (Bitcoin's "final" value, and many wallets' default), the Script interpreter fails the CLTV check immediately regardless of whether the timelock has actually expired, with no clear error message. Writz's own tooling (`buildEmergencyTransaction`/`finalizePathB` in `bitcoin-script`) hardcodes `nSequence = 0xFFFFFFFE` and gives `SpendParams` no caller-settable sequence field for this path, so it cannot regress. Users constructing this recovery transaction by hand with a third-party wallet must set this themselves - see [Manual Emergency Recovery](/how-it-works/manual-emergency-recovery).

### Protocol co-signing key

The relayer's repay watcher co-signs a Bitcoin release in response to a `repay_full` event recorded on Stellar, and publishes the half-signed transaction on `writz-lend` so it can be read even if Writz is down. `publish_release_psbt` accepts only the configured relayer account, and in the contract code only for a position that is `Closed`, by full repayment or by the zero-debt close: an `Active` or `Liquidated` position is refused with `PositionNotClosed`. A position holds one release. Publishing the same PSBT again succeeds without a write, so a relayer retry is harmless, and a different one is refused with `ReleaseAlreadyPublished`, so a stored release is never replaced. The relayer checks the same status before it co-signs.

The protocol key cannot move Bitcoin on its own: the cooperative path also requires the user's signature, and the time-lock path needs only the user's key. The planned design replaces the single protocol key with a 2-of-3 protocol side written into the P2WSH script, three keys held separately, so Bitcoin enforces the threshold natively. The signing policy, what the protocol signers can and cannot sign, will be published.

### Cross-chain repayment automation

Repayment isn't atomic across Stellar and Bitcoin: a user repays USDC on Soroban, and only afterward does the protocol co-sign the Bitcoin release. For `writz-lend`'s plaintext flow, a relayer service (`relayer/src/repay-watcher/`) closes the gap between those two steps automatically - it polls Soroban RPC for repayment events from a cursor persisted in SQLite (never "from now" on restart, so no event that fires during an outage is silently skipped), records each owed release in the same transaction that advances the cursor, reconstructs and co-signs the release PSBT, and publishes it on-chain for the user to broadcast, retrying until the contract shows it.

### Keeper model

Only the registered keeper, fixed at deployment, can call `writz-lend::liquidate`; any other caller is refused with `NotKeeper`, however long the keeper has been inactive. There are two triggers: the loan is unpaid at its maturity, whatever its health, or its health is below 120% before then. The keeper cannot liquidate a position unless a trigger holds on chain. Liveness does depend on it: if the keeper is absent, nobody else can liquidate, and a loan that is not repaid runs to its write-off, a loss the reserve and then the lenders absorb.

In the contract code a liquidation has two steps. The keeper's USDC goes into an escrow that can be neither lent nor withdrawn, and `writz-lend` selects one of the liquidation transactions the borrower pre-signed at deposit. Anyone can then prove that transaction confirmed on Bitcoin, which releases the escrow to the lenders. The keeper is paid in that transaction, never from the reserve, and a depositor whose account cannot receive USDC cannot hold the settlement back. The transaction also needs the protocol's co-signature, which `publish_rung_cosignature` checks and stores; the relayer produces it (`relayer/src/rung-cosigner/`), in the code but not yet run against a deployed contract. It rebuilds the transaction from the position and refuses one that differs from what the contract selected, one whose collateral is already spent, and any output for which it already claimed a release or sent out the signature of another liquidation transaction. As long as the relayer keeps its database, it therefore never publishes signatures for both a release and a liquidation of the same Bitcoin.

Until the transaction is co-signed, the escrow does not hold the keeper's USDC forever: from 144 Bitcoin blocks after the liquidation opened, anyone can call `refund_liquidation`, which returns the USDC to the keeper and reopens the loan with the debt it had. The debt earns no interest while in escrow. Once the transaction is co-signed it can confirm at any time, so the refund is refused and only a settlement closes the escrow.

A co-signature is public from the moment it is submitted to Stellar, even if it lands after the refund and is refused. The co-signer therefore stops six blocks before the escrow's `deadline_height`, measured on the higher of Bitcoin's own tip and the light client's, which can lag. It checks again right before submitting, with a transaction that expires in 60 seconds.

The testnet instance deployed on 2026-12-30 predates the escrow: the keeper pays the full debt into the pool and receives a 10% bonus in USDC from the protocol reserve, capped at what the reserve holds (GHSA-5rxp-7f9g-r66x), and no Bitcoin moves, so the borrower can spend the collateral alone after the time-lock. Liquidation is refused within 288 blocks of the time-lock, and both borrowing and liquidation fail when the light client's tip header is older than six hours (`StaleBitcoinTip`). The whole path is described in the [Technical architecture](/architecture/technical-overview#liquidation).

---

## What Writz Can Do

- Co-sign BTC release transactions when a loan is fully repaid
- Refuse to co-sign if a loan is outstanding (keeping BTC locked)
- Operate the keeper service that monitors for undercollateralized positions
- Manually pause new deposits/borrows/USDC supply via `set_paused` (admin-gated, `writz-lend`) - an emergency brake on new exposure, not a freeze; `repay`/`withdraw_supply`/`liquidate`/BTC release all keep working during a pause so users can always exit. The guardian (`guardian_pause`) can trigger the same pause, but never lift it. This is distinct from the line below.
- **Not yet implemented:** an automatic pause of borrowing and liquidation when oracle prices go stale. Today `writz-lend` calls Reflector live and a stale or unavailable price makes the calling operation fail (`OraclePriceStale`/`OraclePriceUnavailable`), which blocks it without a global pause. Today's `set_paused` is manual and admin-triggered, not automatic.
- Update the oracle contract address (`set_oracle`, admin-gated). It takes effect immediately and changes the price every borrow, liquidation and health check uses, so it is a trusted admin action; a public delay for address changes is designed

## What Writz Cannot Do

- Move BTC unilaterally - no valid Bitcoin transaction can be constructed without the user's signature
- Block the emergency time-lock recovery - Condition B in the P2WSH script requires no Writz involvement
- Censor a specific user's repayment - any user can call `repay` on the Stellar contract

---

## Failure Scenarios

### "Writz stops operating"

**During an active loan:**
- The user waits for the time-lock to expire (the app sets it about one year after the deposit)
- The user broadcasts the Condition B Bitcoin transaction using only their own key
- The user keeps the USDC they borrowed; Writz cannot recover it

**No active loans:**
- No BTC is locked; nothing is at risk

**Impact on USDC lenders:**
- If borrowers do not repay before Writz shuts down, and liquidations cannot occur, USDC lenders may face losses
- This risk is bounded by the global borrow cap (50,000 USDC by default) and the protocol reserve; a per-borrower cap is planned

### "The protocol co-signing key is compromised"

An attacker with the protocol co-signing key cannot:
- Move BTC from any P2WSH address (user signature still required for Condition A)
- Change any position's recorded state on Stellar (positions are plaintext and public, but only `writz-lend`'s own logic can modify them)

An attacker could:
- Refuse to co-sign repayment releases (effectively locking users out of Condition A) - users fall back to Condition B time-lock
- Co-sign a release for a loan that has not been repaid. That transaction still needs the user's signature, so it helps only the borrower: a borrower holding or colluding with the stolen key could take the BTC back while the debt stays open, leaving a loss for the reserve and then lenders

**Planned mitigation:** the single co-signing key is replaced by a 2-of-3 protocol side written into the P2WSH script, three keys held separately. Bitcoin enforces the threshold natively, so co-signing a release requires compromising two independent keys at once. The signing policy will be published.

### "The oracle reports a wrong price"

If the BTC/USD price is manipulated downward:
- Healthy positions could appear undercollateralized and be liquidated: `liquidate` selects a rung of the pre-signed ladder at that price, and once the rung is co-signed and confirms, the keeper receives its Bitcoin and the borrower its change

If it is manipulated upward, a borrower could draw more USDC than the collateral supports.

**Today:** only Reflector is wired into `writz-lend` (`contracts/contracts/writz-lend/src/oracle.rs`). A stale or unavailable Reflector price blocks the call (`OraclePriceStale`, `OraclePriceUnavailable`) rather than mispricing it, but a wrong price that is fresh cannot yet be cross-checked against a second source. Do not treat this as the finished manipulation-resistance story until RedStone is also wired.

**Mitigations:**
- Staleness check: a price older than 60 minutes is rejected today; with two sources, the limit for each is set from its measured update cadence
- The global borrow cap limits the maximum exposure; a per-borrower cap is planned
- Planned: two independent sources, Reflector and RedStone, with a divergence guard: a borrow uses the lower price and a price-based liquidation needs the position to be unhealthy at both, so moving one feed is not enough ([Technical architecture](/architecture/technical-overview#price-oracles))

### "A bug exists in the Soroban contracts"

**Before audit:** The protocol operates on testnet only with no real funds.

**After audit, pre-mainnet:** Critical, High and Medium findings are fixed before mainnet launch. The external audit before v1 mainnet covers the Soroban contracts (`bitcoin-spv`, `writz-lend`).

**Post-mainnet:** A paid bug bounty starts at mainnet, with planned rewards of up to $50,000 for critical findings ([Bug Bounty](/security/bug-bounty)). Borrow caps limit damage during early operation, and the protocol reserve is the first buffer for losses.

## The Protocol Reserve

15% of the interest borrowers pay goes to the protocol reserve in `writz-lend` (`reserve_usdc`). The reserve is the first to absorb a loss, a written-off debt or a liquidation that does not cover its loan, and any remainder is shared by lenders pro rata, bounded by the launch caps. The testnet instance deployed on 2026-12-30 also pays liquidation bonuses from it. There is no separate insurance fund.

---

**Next:** [SPV vs Wrapped Bitcoin →](/security/spv-vs-wrapped)
