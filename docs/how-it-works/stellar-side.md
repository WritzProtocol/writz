---
title: "The Stellar Side"
---

**Two contracts, one system - how Writz lives on Soroban.**

The Stellar side of Writz v1 consists of two Soroban smart contracts (`bitcoin-spv` and `writz-lend`), Circle's native USDC, the Reflector BTC/USD oracle, and an off-chain relayer that submits Bitcoin headers and co-signs releases. This page walks through each component, how they interact, and the design decisions behind them. Positions are plaintext: amounts, collateral and addresses are public on chain.

---

## The Contracts

<img className="block dark:hidden" src="/diagrams/stellar-contracts.svg" alt="The contracts on Stellar: writz-lend, bitcoin-spv, Reflector, USDC and the relayer" />
<img className="hidden dark:block" src="/diagrams/stellar-contracts-dark.svg" alt="The contracts on Stellar: writz-lend, bitcoin-spv, Reflector, USDC and the relayer" />

### 1. bitcoin-spv

Verifies Bitcoin transactions on Soroban using Simplified Payment Verification. It keeps a compact header chain on Stellar, anchored at a checkpoint, and proves transactions against it (see [SPV Verification](/how-it-works/spv-verification)). `verify_transaction` takes a block hash, a Merkle proof, the transaction index and the raw transaction, and returns a `SpvVerificationResult` (defined once in the shared `spv-types` crate) containing the txid, block hash, block height and confirmation count.

It also holds the outpoint replay registry: `consume_writz_outpoint` records a Bitcoin output (`txid`, `vout`) in the Writz namespace the first time a lending pool credits it, so the same output can never back two positions. The namespace is defined by the Writz script itself: the output must be locked under it, and the call needs the depositor's key proof naming the calling pool, so every Writz pool on the light client shares it with no registration step. Any other contract records outputs in its own namespace with `consume_outpoint`.

**Deployed:** `CABEI3A4JZ7BWXYA6GMMNDKNM2IIGI2X4DAQFQQYVPYJH5BIDWGPUKLX`

---

### 2. writz-lend

The lending contract. It registers Bitcoin deposits as positions keyed by their collateral outpoint (`Outpoint { txid, vout }`: the deposit txid and the index of the output locked under the script), runs the USDC pool, accrues interest, handles liquidation and stores the co-signed release PSBT. Positions are plaintext.

**Key functions** (simplified - `deposit` also takes the full SPV arguments, see `contracts/contracts/writz-lend/src/lib.rs`):

```rust
// Deposit: rebuilds the Writz P2WSH from the protocol key, user_pubkey and timelock_height,
// verifies SPV, checks key_sig and the 10 pre-signed liquidation transactions, consumes the output and creates a
// position keyed by that outpoint, which it returns.
pub fn deposit(depositor: Address, /* SPV proof args */, p2wsh_script_pubkey: Bytes, timelock_height: u32, user_pubkey: BytesN<33>, key_sig: BytesN<65>, payout_spk: Bytes, ladder: Vec<BytesN<65>>) -> Result<Outpoint, WritzLendError>

// Supply / withdraw USDC to and from the pool (scaled balances that grow with interest).
pub fn supply_usdc(supplier: Address, amount: i128) -> Result<(), WritzLendError>
pub fn withdraw_supply(supplier: Address, amount: i128) -> Result<(), WritzLendError>

// Borrow: checks a fresh light-client tip is below the position's maturity (timelock - 4,320 blocks), pool liquidity,
// the total borrow cap and the 150% collateral ratio at the current oracle price.
pub fn borrow(borrower: Address, outpoint: Outpoint, usdc_amount: i128) -> Result<(), WritzLendError>

// Repay: reduces outstanding debt. Emits `repay`, or `repay_full` and closes the position when the debt reaches zero.
pub fn repay(repayer: Address, outpoint: Outpoint, usdc_amount: i128) -> Result<(), WritzLendError>

// Liquidate: the registered keeper only (`NotKeeper`). Needs an unpaid loan at its maturity, or one
// below 120% at the oracle price before it. Refused within 288 blocks of the timelock.
// The testnet instance deployed on 2026-12-30 predates the rung selection below: it takes no
// max_usdc_in, returns nothing and has no quote_liquidation.
// Returns the smallest pre-signed rung that covers the debt and the bonus at the oracle price, or the top one,
// and is refused when it would cost the keeper more than max_usdc_in. quote_liquidation returns the same terms.
// The keeper's USDC waits in escrow, neither lent nor withdrawn, until the rung is proven or the liquidation refunded.
pub fn liquidate(keeper: Address, outpoint: Outpoint, max_usdc_in: i128) -> Result<LiquidationReceipt, WritzLendError>
pub fn quote_liquidation(outpoint: Outpoint) -> Result<LiquidationQuote, WritzLendError>

// Co-sign: stores the protocol's signature for the selected rung. Anyone may submit it, because the contract checks it
// against the protocol key. From then on get_liquidation_tx returns the signed transaction, ready to broadcast.
pub fn publish_rung_cosignature(submitter: Address, outpoint: Outpoint, rung: u32, sig: BytesN<65>) -> Result<(), WritzLendError>
pub fn get_liquidation_tx(outpoint: Outpoint) -> Option<Bytes>
pub fn is_rung_cosigned(outpoint: Outpoint) -> bool

// Settle: anyone, with an SPV proof that the selected rung confirmed on Bitcoin. Releases the escrow to the lenders,
// sends what the keeper paid above the debt to the borrower, and takes any shortfall from the reserve, then the lenders.
// If the borrower's account cannot receive USDC, the amount waits for claim_overshoot, which anyone may call.
pub fn settle_liquidation(outpoint: Outpoint, /* SPV proof args */) -> Result<(), WritzLendError>
pub fn claim_overshoot(outpoint: Outpoint) -> Result<i128, WritzLendError>
pub fn get_escrow(outpoint: Outpoint) -> Option<Escrow>

// Refund: anyone, from 144 blocks above the tip the liquidation opened at, while its rung is not co-signed.
// The keeper gets its USDC back and the loan is open again, with the debt it had.
// If the keeper's account cannot receive USDC, the amount waits for claim_keeper_refund, which anyone may call.
pub fn refund_liquidation(outpoint: Outpoint) -> Result<(), WritzLendError>
pub fn claim_keeper_refund(keeper: Address) -> Result<i128, WritzLendError>

// Relayer only: store the co-signed Path A release PSBT for a repaid position; anyone can read it back.
pub fn publish_release_psbt(relayer: Address, outpoint: Outpoint, psbt: Bytes) -> Result<(), WritzLendError>
pub fn get_release_psbt(outpoint: Outpoint) -> Option<Bytes>
```

**Security properties:**
- The deposit output must be exactly the P2WSH of the Writz script for the protocol key in the contract's config, so BTC the depositor could spend alone can never become collateral
- `key_sig` is a BIP-137 signature by `user_pubkey` over a message naming this contract, the depositor and the txid, so nobody can register someone else's deposit
- The timelock must lie 1,008..=105,000 blocks above the confirming block
- A liquidation pays no USDC bonus: the keeper's gain is the Bitcoin its rung pays, and the lenders receive the keeper's USDC only once that rung is proven on Bitcoin. The testnet instance deployed on 2026-12-30 predates the escrow: the keeper pays the debt at once, receives a USDC bonus from the reserve, and no BTC moves (GHSA-5rxp-7f9g-r66x)
- Only the protocol's signature for the rung a liquidation selected is stored: no other rung can be co-signed through the contract, and a stored co-signature is never replaced (`RungNotSelected`, `AlreadyCosigned`)
- `publish_release_psbt` takes a release only for a `Closed` position, and a stored release is never replaced (`PositionNotClosed`, `ReleaseAlreadyPublished`)
- A pause (`set_paused`) stops new deposits, borrows and supply, never `repay`, `withdraw_supply`, `liquidate`, `publish_rung_cosignature`, `settle_liquidation`, `refund_liquidation`, `claim_overshoot`, `claim_keeper_refund` or `publish_release_psbt`
- The guardian, an account the admin sets after deployment with `set_guardian`, can trigger the same pause with `guardian_pause` and nothing else: it cannot unpause, move funds or change a parameter. On testnet the guardian is `GBTJLQW4L3S537Z4BPEMKUZASE7QKNOM5DAOD7I3JMZGK422G63OOMFV`, set for the [watchtower](https://github.com/WritzProtocol/writz/tree/main/watchtower), which is not running yet

**Events emitted** (topic strings, matching `contracts/contracts/writz-lend/src/events.rs` exactly): `deposit`, `ladder_stored`, `borrow`, `repay`, `repay_full` (emitted instead of `repay` when a repayment fully closes the debt), `liquidation_opened`, `rung_cosigned`, `liquidation_settled`, `liquidation_refunded`, `overshoot_claimed`, `keeper_refund_claimed`, `written_off`, `loss_covered`, `supply`, `withdraw`, `paused_set`, `oracle_set`, `entry_ttl_set`, `guardian_set`, `guardian_paused`, `max_total_borrowed_set`, `borrow_timelock_margin_set`, `max_tip_age_set`, `relayer_set`, `spv_contract_set`. The testnet instance deployed on 2026-12-30 predates `ladder_stored` and emits `liquidate` instead of the liquidation events.

**Deployed:** `CCCWOS3DI6JBDAOSPAUWHNMFO5D73FCEWEH2A4JRSET3XXYQTKTUANBO`

---

## Interest Rate Model

Writz uses a **kinked utilization curve** - the same model pioneered by Aave and Compound, adapted for Writz's parameters.

```
utilization = total_borrowed_usdc / total_supplied_usdc

if utilization ≤ Uoptimal (75%):
    borrow_rate = base_rate + (utilization / Uoptimal) × slope1
else:
    borrow_rate = base_rate + slope1 + ((utilization − Uoptimal) / (1 − Uoptimal)) × slope2
```

**Parameters:**

| Parameter | Value | Rationale |
|---|---|---|
| `base_rate` | 0% | No charge when pool is empty |
| `Uoptimal` | 75% | Target utilization where rates are attractive to both sides |
| `slope1` | 8% APR | Gradual increase up to target |
| `slope2` | 200% APR | Steep increase above target - strong incentive to repay/supply |
| Protocol fee | 15% | Share of interest kept as the protocol reserve; the rest goes to USDC suppliers |

**Rate examples:**

| Utilization | Borrow APR | Supply APR |
|---|---|---|
| 0% | 0% | 0% |
| 50% | 5.33% | 2.27% |
| 75% | 8.00% | 5.10% |
| 90% | 128.0% | 97.9% |
| 100% | 208.0% | 176.8% |

Supply APR = borrow APR x utilization x (1 - 15%), as in `contracts/contracts/writz-lend/src/rates.rs`.

Interest accrues per ledger through a global borrow index. Every call that changes the pool (supply, withdraw, borrow, repay, liquidate, settle, refund) first brings the index up to date, so each interval is priced at the utilization that held during it.

---

## Oracle Design

Writz prices BTC/USD from two independent sources, so a single bad feed cannot move a loan on its own.

**Reflector:** the external-prices instance (SEP-40, `lastprice({"Other":"BTC"})`), live in `writz-lend` today.
**RedStone:** its BTC/USD push feed on Stellar (`read_price_and_timestamp`), planned as the second source.

**Rules (planned):** a new borrow uses the lower of the two prices and is refused when they disagree beyond a set threshold; a liquidation by price needs the position to be unhealthy at both prices; when either source is stale, borrows and price-based liquidations pause, while repayments, withdrawals and liquidations at maturity continue. The thresholds are set from measured data on both feeds. See [Technical architecture](/architecture/technical-overview#price-oracles).

**Today:** only Reflector is wired into `writz-lend` (`contracts/contracts/writz-lend/src/oracle.rs`), and a price older than 60 minutes is rejected, so a stale or unavailable feed blocks the call (`OraclePriceStale`, `OraclePriceUnavailable`) instead of mispricing it. Until the second source is wired, the feed cannot be cross-checked.

**Manipulation resistance:**
- Two sources (planned): a borrow uses the lower price and a price-based liquidation needs the position to be unhealthy at both, so moving one feed is not enough
- Liquidation smoothing (design): large liquidations could be executed in parts to blunt single-block oracle manipulation; not implemented in `writz-lend` today

**SEP-40 interface:** `writz-lend` calls a real Reflector oracle live over the Stellar SEP-40 standard interface (`contracts/contracts/writz-lend/src/oracle.rs`). For `writz-lend`, switching oracle providers requires only updating the oracle contract address - no changes to lending logic.

---

## Storage and TTL Management

Soroban's storage has a time-to-live (TTL) system. Every persistent entry has an expiration point; an entry past it is archived, not deleted. An archived entry cannot be read or overwritten until it is restored, unchanged, which the RPC's simulation does automatically for any entry a transaction touches (the transaction pays the restore). So an archived position still blocks a second deposit of the same txid, and comes back with its debt when it is next used.

The transaction that creates an entry pays rent for its whole window, at the rate the network charges at that moment. The windows for entries created per use are therefore set at deployment:

| Entry type | Contract | TTL window | Mainnet | Testnet |
|---|---|---|---|---|
| Position and its ladder (by outpoint) | writz-lend | until the timelock, at least `entry_ttl_ledgers` and at most 180 days | 180 days | 40 to 180 days |
| Rung co-signature (by outpoint) | writz-lend | the same, counted from the liquidation | 180 days | 40 to 180 days |
| Liquidation escrow (by outpoint) | writz-lend | `entry_ttl_ledgers` | 180 days | 40 days |
| Per-lender supply balances | writz-lend | `entry_ttl_ledgers` | 180 days | 40 days |
| USDC refunds owed to a keeper (by address) | writz-lend | `entry_ttl_ledgers` | 180 days | 40 days |
| Published release PSBT (by outpoint) | writz-lend | `entry_ttl_ledgers` | 180 days | 40 days |
| Header and height index (two per block) | bitcoin-spv | `header_ttl_ledgers` | 90 days | 7 days |
| Consumed outpoint | bitcoin-spv | `consumed_ttl_ledgers` | 90 days | 7 days |
| Config / Protocol accounting | writz-lend | fixed | 90 days | 90 days |
| Contract instance and code | writz-lend, bitcoin-spv | fixed | 90 days | 90 days |
| Config / Checkpoint / best tip | bitcoin-spv | fixed | 90 days | 90 days |

A liquidation needs the position and its pre-signed transactions until the timelock, so `deposit` keeps both live until then, at 120 ledgers per Bitcoin block, or for 180 days, the most the network allows, when the timelock is further away (about 25,920 blocks). A longer lock stays live as long as someone extends it again: any borrow, repayment or liquidation in the last third of the window does, and so does `refresh_position_ttl`. The depositor pays that rent, so on a network with expensive rent a deposit costs less with a nearer timelock. The testnet instance deployed on 2026-12-30 predates this rule: it gives every position the 40 days.

The testnet contracts were redeployed with these parameters on 2026-10-25, after testnet rent rose sharply: a deposit was charged about 428 XLM in fees on the previous contracts, which used the mainnet windows, and about 89 XLM with the testnet windows (measured 2026-10-25). Positions on the previous contracts were closed and their BTC released. The constructor arguments are in the [Contract reference](/developers/contract-reference).

Testnet runs short windows because its live state is above the network's target size, which prices rent far higher than on mainnet: a 180-day position would cost more resource fee than one transaction can carry. Seven days is the network's minimum persistent TTL, so a 7-day window adds no rent beyond what creating the entry already costs. An entry that is read or rewritten in the last third of its window (at most its last 30 days) is extended back to its full window.

The admin can change these windows without a redeploy (`set_entry_ttl` on writz-lend, `set_ttls` on bitcoin-spv, same bounds as the constructors), so they can follow the rent rate. A change applies to entries written or touched after it; existing entries keep their TTL until a call tops them up or refreshes them.

**Contract instance and code:** every `writz-lend` call, and every `bitcoin-spv` call that ingests headers or verifies a transaction, reads the contract's configuration, and that read also extends the contract instance and its wasm code entry once less than 30 days remain, so any activity keeps the contract itself live. `refresh_protocol_ttl` (writz-lend) and `refresh_ttl` (bitcoin-spv) extend both to the full window. Without this, the instance and code keep only the network minimum TTL they get at deployment, and once archived every call fails until they are restored. The testnet contracts deployed on 2026-11-19 and 2026-12-30 carry this change; the superseded `CD3BRE32…` and `CBX23YKC…`, which predate it and still hold open loans, are kept live with `stellar contract extend`.

**Permissionless refresh:** positions, supply balances, release PSBTs, the protocol accounting and `bitcoin-spv`'s singletons each have a public `refresh_*` function that extends their TTL to the full window. Anyone (Writz's keeper, a third party, or the user) can call them; no permission is required. A position, balance or PSBT is also topped up when a call that uses it reads or writes it, but an idle entry (a position nobody touches for months) is only kept live by these functions. Stored headers other than the tip, and consumed-deposit markers, have no refresh function: once archived they are restored when next read.

```rust
// writz-lend
pub fn refresh_position_ttl(env: Env, outpoint: Outpoint) -> bool
pub fn refresh_supply_balance_ttl(env: Env, lender: Address) -> bool
pub fn refresh_protocol_ttl(env: Env)
pub fn refresh_release_psbt_ttl(env: Env, outpoint: Outpoint) -> bool

// bitcoin-spv
pub fn refresh_ttl(env: Env)  // extends Config, Checkpoint, the best tip and its header, and the instance and code
```

---

## Events

Contract state changes emit structured events using Soroban's `#[contractevent]` annotation. Topic strings below match the contracts' `#[contractevent]` definitions exactly - an indexer or the relayer's event watcher must filter on these, not on invented names.

| Topic | Contract | When emitted |
|---|---|---|
| `deposit` | writz-lend | SPV deposit accepted, position created |
| `ladder_stored` | writz-lend | The position's 10 pre-signed liquidation transactions stored, right after `deposit` |
| `borrow` | writz-lend | USDC loan issued |
| `repay` | writz-lend | Loan partially repaid |
| `repay_full` | writz-lend | Loan fully repaid, position closed (emitted instead of `repay`) |
| `liquidation_opened` | writz-lend | Liquidation opened, at the loan's maturity or below 120% (`trigger`), with the keeper's USDC in escrow |
| `rung_cosigned` | writz-lend | The protocol's signature for the selected rung stored, so anyone can broadcast it |
| `liquidation_settled` | writz-lend | The selected rung proven on Bitcoin, the escrow released to the lenders |
| `liquidation_refunded` | writz-lend | The rung not co-signed by the deadline: the keeper's USDC returned, the loan open again |
| `overshoot_claimed` | writz-lend | The borrower paid what settlement could not deliver |
| `keeper_refund_claimed` | writz-lend | A keeper paid the refunds that could not be delivered |
| `written_off` | writz-lend | A defaulted position's debt written off; the reserve absorbs the loss first, then the lenders |
| `loss_covered` | writz-lend | Someone brought USDC into an impaired pool to repair a loss (`cover_loss`) |
| `supply` | writz-lend | Lender supplied USDC to the pool |
| `withdraw` | writz-lend | Lender withdrew USDC from the pool |
| `paused_set` | writz-lend | Admin paused or unpaused new deposits/borrows/supply |
| `oracle_set` | writz-lend | Admin changed the oracle address |
| `entry_ttl_set` | writz-lend | Admin changed `entry_ttl_ledgers` |
| `guardian_set` | writz-lend | Admin set, changed or cleared the guardian |
| `guardian_paused` | writz-lend | Guardian paused new deposits/borrows/supply (not emitted when the pool was already paused) |
| `max_total_borrowed_set` | writz-lend | Admin changed the exposure cap `max_total_borrowed` |
| `borrow_timelock_margin_set` | writz-lend | Admin changed the borrow timelock margin of later deposits, in Bitcoin blocks |
| `max_tip_age_set` | writz-lend | Admin changed how old the `bitcoin-spv` tip may be, in seconds |
| `relayer_set` | writz-lend | Admin changed the relayer allowed to publish release PSBTs |
| `spv_contract_set` | writz-lend | Admin changed the `bitcoin-spv` contract used for deposit verification |
| `ttls_set` | bitcoin-spv | Admin changed the header and consumed-marker windows |
| `submitter_set` | bitcoin-spv | Admin restricted header submission to an address, or reopened it to everyone |
| `admin_set` | bitcoin-spv | Admin handed the role to a new address |

`supply`/`withdraw` carry `supplier`, `usdc_amount`, the `scaled_amount` minted or burned, the `supply_index` it was scaled at and the resulting `total_supply_assets` - enough to enumerate every lender and rebuild each scaled balance from events alone, the same way `deposit` events let you enumerate borrowers (see the [Contract migration runbook](/architecture/contract-migration-runbook)).

Events are the primary mechanism for the Writz backend to detect loan repayments (`repay_full` on `writz-lend`) and trigger the BTC co-signing release on the Bitcoin side - see `relayer/src/repay-watcher/`.

---

## Contract Interactions: Full Deposit Flow

<img className="block dark:hidden" src="/diagrams/deposit-calls.svg" alt="What happens inside a deposit: proof, deposit call, verification in bitcoin-spv, checks and the stored position" />
<img className="hidden dark:block" src="/diagrams/deposit-calls-dark.svg" alt="What happens inside a deposit: proof, deposit call, verification in bitcoin-spv, checks and the stored position" />

`writz-lend.deposit(spv_proof, p2wsh_script_pubkey, timelock_height, user_pubkey, key_sig, payout_spk, ladder)` runs these checks in one call, and reverts if any fails:

1. `p2wsh_script_pubkey` equals `P2WSH(protocol key, user_pubkey, timelock_height)`.
2. `bitcoin-spv.verify_transaction(block_hash, merkle_proof, tx_index, raw_tx, min_confirmations)` returns a `SpvVerificationResult { txid, block_hash, block_height, confirmations }`.
3. `timelock_height` is within 1,008..=105,000 blocks above `block_height`.
4. `key_sig` is `user_pubkey`'s signature over `(contract, depositor, txid)`, made with the Bitcoin wallet (BIP-137).
5. `raw_tx` pays the P2WSH in exactly one output, and the amount is at least `min_deposit_satoshis`.
6. `ladder` holds `user_pubkey`'s signature over each of the 10 liquidation transactions the contract rebuilds for that output, which return the remainder to `payout_spk`.
7. `bitcoin-spv.consume_writz_outpoint(writz-lend, depositor, raw_tx, vout, ...)` checks the output's script and the key proof again and records (`txid`, `vout`) in the Writz namespace, so one output backs one position.

It then stores `position[(txid, vout)] = { depositor, btc_satoshis, user_pubkey, collateral_vout, timelock_height, maturity_height, debt: 0 }` and `ladder[(txid, vout)] = { payout_spk, keeper_spk, sigs }`, emits `DepositEvent { txid, btc_satoshis, timelock_height, vout, maturity_height }` and `LadderStoredEvent { txid, vout, payout_spk, keeper_spk, rung_txids, sigs }`, and returns the outpoint. The two entries are extended together, by the same calls. The testnet instance deployed on 2026-12-30 predates the ladder: its `deposit` takes neither `payout_spk` nor `ladder`. A second deposit of the same outpoint is refused with `PositionAlreadyExists` before the registry is touched; another output of the same transaction opens its own position.

On full repayment, `writz-lend.repay(...)` emits `RepayFullEvent { txid, repayer, p2wsh_script_pubkey, vout }`. The relayer's repay watcher builds and co-signs the Path A PSBT and calls `writz-lend.publish_release_psbt(outpoint, psbt)` for the outpoint the event names. The user reads it with `writz-lend.get_release_psbt(outpoint)`, signs it with the Bitcoin wallet and broadcasts it.

---
