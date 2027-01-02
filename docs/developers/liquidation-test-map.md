# Liquidation test map

Every rule of a liquidation settled by proof, and the tests that prove it.

- **Contract tests** run in the `contracts v1 (clippy + cargo test)` CI job. Each one below is also named in [`contracts/rule-tests.json`](https://github.com/WritzProtocol/writz/blob/main/contracts/rule-tests.json), the longer list CI checks: the job fails if a test named there is missing, ignored or failing.
- **The local run** is [`scripts/deploy/e2e_local.mjs`](https://github.com/WritzProtocol/writz/blob/main/scripts/deploy/e2e_local.mjs), in the `e2e (local Stellar network)` CI job. It takes two loans through a whole default with real signatures and SPV proofs of mined blocks.

When you rename a test, change it here and in `rule-tests.json`.

## Contract rules

| Rule | Test | File |
|---|---|---|
| A loan matures 4,320 blocks before its timelock, fixed at deposit | `test::deposit_stores_maturity_at_timelock_minus_margin`<br />`test::raising_the_margin_does_not_move_an_existing_maturity` | [`writz-lend/src/test.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test.rs) |
| A borrow is refused once maturity is reached | `test::borrow_one_block_before_maturity_succeeds`<br />`test::borrow_at_maturity_is_refused` | [`writz-lend/src/test.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test.rs) |
| A healthy loan is not liquidatable before maturity | `test::unpaid_loan_one_block_before_maturity_is_refused_while_healthy` | [`writz-lend/src/test.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test.rs) |
| An unpaid loan is liquidatable from its maturity, whatever its health | `test::unpaid_loan_is_liquidatable_at_maturity_while_healthy` | [`writz-lend/src/test.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test.rs) |
| Before maturity, a loan is liquidatable only below 120% health | `test::price_liquidation_below_120_percent_still_works_before_maturity`<br />`test::health_exactly_120_percent_is_refused_before_maturity` | [`writz-lend/src/test.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test.rs) |
| No liquidation within 288 blocks of the timelock | `test::liquidation_at_the_cutoff_succeeds`<br />`test::liquidation_past_the_cutoff_fails`<br />`test::maturity_liquidation_is_refused_past_the_cutoff` | [`writz-lend/src/test.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test.rs) |
| Only the registered keeper liquidates, however long it has been inactive | `test::non_keeper_cannot_liquidate`<br />`test::non_keeper_cannot_liquidate_after_any_keeper_inactivity` | [`writz-lend/src/test.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test.rs) |
| The smallest rung that covers the debt and the bonus is selected | `test::liquidation::select_rung_picks_the_smallest_covering_rung`<br />`test::liquidation::select_rung_at_an_exact_boundary_takes_the_lower_rung` | [`writz-lend/src/test/liquidation.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/liquidation.rs) |
| The keeper gains exactly the bonus | `test::liquidation::select_rung_keeper_gain_is_exactly_the_bonus` | [`writz-lend/src/test/liquidation.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/liquidation.rs) |
| The keeper's USDC waits in escrow and pays the lenders nothing until settlement | `test::escrow::liquidation_opens_an_escrow_and_moves_debt_to_pending` | [`writz-lend/src/test/escrow.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/escrow.rs) |
| No liquidation pays a USDC bonus | `test::escrow::no_usdc_bonus_on_any_liquidation_path` | [`writz-lend/src/test/escrow.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/escrow.rs) |
| The escrow is released only on a valid proof of the selected rung | `test::settle_with_a_valid_proof_releases_to_lenders`<br />`test::settle_rejects_a_bad_merkle_proof`<br />`test::settle_rejects_insufficient_confirmations` | [`bitcoin-spv/src/test.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/bitcoin-spv/src/test.rs) |
| A proof of another transaction does not settle | `test::settle_rejects_another_transaction`<br />`test::escrow::a_rung_settles_only_its_own_position` | [`bitcoin-spv/src/test.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/bitcoin-spv/src/test.rs)<br />[`writz-lend/src/test/escrow.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/escrow.rs) |
| Anyone can submit the proof | `test::anyone_can_settle` | [`bitcoin-spv/src/test.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/bitcoin-spv/src/test.rs) |
| A refund opens 144 blocks after the liquidation, and not before | `test::refund::refund_before_the_deadline_is_refused`<br />`test::refund::refund_after_the_deadline_without_cosignature`<br />`test::refund_opens_at_the_deadline_on_the_best_chain` | [`writz-lend/src/test/refund.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/refund.rs)<br />[`bitcoin-spv/src/test.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/bitcoin-spv/src/test.rs) |
| A co-signed liquidation is never refunded | `test::refund::refund_is_refused_once_the_rung_is_cosigned`<br />`test::refund::a_cosignature_after_the_deadline_bars_the_refund` | [`writz-lend/src/test/refund.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/refund.rs) |
| No release is published once a liquidation is open | `test::escrow::release_psbt_refused_once_a_liquidation_is_open` | [`writz-lend/src/test/escrow.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/escrow.rs) |
| A deposit needs 10 valid liquidation signatures | `test::ladder::deposit_with_valid_ladder_stores_it`<br />`test::ladder::deposit_without_ladder_refused`<br />`test::ladder::every_rung_signature_is_checked_in_its_place` | [`writz-lend/src/test/ladder.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/ladder.rs) |
| A high-S signature is refused | `test::ladder::ladder_signature_high_s_refused`<br />`sig::test::a_high_s_is_refused_before_the_host`<br />`test::cosignature::cosign_high_s_refused` | [`writz-lend/src/test/ladder.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/ladder.rs)<br />[`spv-types/src/sig.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/spv-types/src/sig.rs)<br />[`writz-lend/src/test/cosignature.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/cosignature.rs) |
| A borrow is refused for a position with no ladder | `test::ladder::borrow_without_ladder_refused` | [`writz-lend/src/test/ladder.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/ladder.rs) |
| Only the selected rung can be co-signed | `test::cosignature::cosign_selected_rung_accepted`<br />`test::cosignature::cosign_unselected_rung_refused` | [`writz-lend/src/test/cosignature.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/cosignature.rs) |
| No co-signature once the escrow is settled or refunded | `test::cosignature::cosign_after_settlement_refused`<br />`test::refund::cosignature_is_refused_after_a_refund` | [`writz-lend/src/test/cosignature.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/cosignature.rs)<br />[`writz-lend/src/test/refund.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/refund.rs) |
| The contract rebuilds the transactions of the shared vectors | `vectors::vectors_ladder_tx_and_sighash`<br />`vectors::vectors_witness`<br />`test::cosignature::liquidation_tx_matches_vector` | [`spv-types/src/vectors.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/spv-types/src/vectors.rs)<br />[`writz-lend/src/test/cosignature.rs`](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-lend/src/test/cosignature.rs) |

## Rules outside the contracts

| Rule | Test | File | CI job |
|---|---|---|---|
| The transactions the borrower signs match the shared vectors | `vectors ladder tx and sighash`<br />`vectors witness` | [`bitcoin-script/test/ladder.vectors.test.ts`](https://github.com/WritzProtocol/writz/blob/main/bitcoin-script/test/ladder.vectors.test.ts) | `bitcoin-script (bun · test)` |
| Bitcoin Core accepts every signed transaction (`testmempoolaccept`) | `bun run vectors:regtest` | [`bitcoin-script/scripts/ladder_regtest.ts`](https://github.com/WritzProtocol/writz/blob/main/bitcoin-script/scripts/ladder_regtest.ts) | `bitcoin-script ladder vectors (regtest)` |
| The relayer never signs both a release and a liquidation of one position | `release, then rung`<br />`rung, then release` | [`relayer/test/rung-cosigner.bun.test.ts`](https://github.com/WritzProtocol/writz/blob/main/relayer/test/rung-cosigner.bun.test.ts) | `relayer (bun · typecheck + test)` |

## What the local run adds

Unit tests mock authorization and build their proofs in the test. The local run uses real authorization across `writz-lend` and `bitcoin-spv`, and prints each refusal with its error number.

| Loan | What happens |
|---|---|
| A | Healthy but unpaid at maturity. The keeper liquidates it, the selected transaction is co-signed and mined, and an account with no role settles it with the proof |
| B | Below 120% health before maturity. Nobody co-signs, so an account with no role refunds the keeper 144 blocks later and the loan is active again |

It does not ask a Bitcoin node to accept the transaction: the regtest job above does.
