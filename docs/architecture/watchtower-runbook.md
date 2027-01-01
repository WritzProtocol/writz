# Watchtower Runbook

**Status:** Written, not yet drilled. The [watchtower](https://github.com/WritzProtocol/writz/tree/main/watchtower) is built but not running yet. The testnet `writz-lend` has a guardian account since 2026-12-31, but no automatic pause is sent until the watchtower runs with its key and pause mode on. This runbook says what to do in the first minutes after a watchtower alert, one procedure per trigger. The checks, their thresholds and the pause itself are specified in the watchtower's [README](https://github.com/WritzProtocol/writz/blob/main/watchtower/README.md); contract calls are in the [Contract Reference](/developers/contract-reference). Redeploys and wind-downs follow the [Contract migration runbook](/architecture/contract-migration-runbook), which this page links to rather than repeats.

---

## Before any procedure

1. **Read `/health`.** It shows the last run of every check, each source's status, alert delivery, the event cursor, the guardian's mode and last pause attempt, and the heartbeat. A `blind:<check>` alert, an inconclusive check or a degraded status means the watchtower cannot see: never read it as "clean".
2. **Confirm independently.** Every confirmation below uses Bitcoin sources the watchtower did not use: a node or explorer that is neither in `WATCHTOWER_SOURCES` nor in `WATCHTOWER_RELAYER_SOURCES`. Contract state is read with the contract's own views (`get_checkpoint`, `get_best_tip`, `get_tip_status`, `get_canonical_hash`, `get_header`, `get_pending_reorg` on `bitcoin-spv`; `get_position`, `get_guardian` on `writz-lend`), never taken from the alert alone.
3. **Keep a record.** Note the time of the alert, every value compared, every transaction hash and every decision, in the order they happened. The incident note is written from it.
4. **Report the cause privately.** A finding that points at a defect in the contracts or the relayer is handled as a security issue through a private [GitHub Security Advisory](https://github.com/WritzProtocol/writz/security/advisories/new), never in a public issue.

## The pause

A pause stops new deposits, borrows and USDC supply on `writz-lend`. `repay`, `withdraw_supply`, `liquidate`, `publish_rung_cosignature`, `settle_liquidation`, `refund_liquidation`, `claim_overshoot`, `claim_keeper_refund` and `publish_release_psbt` keep working, and every borrower can still spend the time-lock path with their own key. It changes nothing in `bitcoin-spv`.

- **Automatic.** With pause mode on (`WATCHTOWER_PAUSE_MODE=on`), the watchtower calls `guardian_pause` for every new incident: a `critical` finding of W1, W2 (6 blocks or 2 hours), W3, W5, W6 (6 blocks or more), W9, W10 (its critical cap share) or W11 (spent below the time lock). The call is sent for every new incident whatever the pool's state; on a pool already paused it changes nothing. Each pause arrives as a `critical` notice from `guardian` with its transaction hash and the incidents it covers. A `page` finding never pauses.
- **Manual.** The admin pauses with `set_paused(admin, true)` whenever a procedure below says to pause and the pool is not paused yet, including when pause mode is off.
- **Pause failed.** A `critical` `guardian pause-failed` finding means the call was not sent: the watchtower retries on every poll. If the cause is the guardian account's XLM, fund it; if the pause is not on chain within minutes, the admin pauses with `set_paused`.
- **Guardian key.** The guardian can only pause. If its key may be exposed, or it pauses when it should not, the admin replaces it with `set_guardian` (a new account, or `None` to disable the role). An unwanted pause costs availability of new loans, never funds.

## Procedures

### Tip lag and relayer health (W2, W7)

The light client is behind Bitcoin, or the relayer that feeds it is failing (low XLM runway, failed `submit_headers` calls, high fees, failing `/health`).

- **Confirm.** Compare `get_best_tip` and `get_tip_status` with the tip on an independent source. Read the relayer's `GET /health`, `headerSync` section: `lastError`, `lastSubmissionAt`, `lastSubmittedThrough`, `lastFeeXlm`.
- **Immediate action.** By cause:
  - Low XLM: fund the relayer account.
  - A Bitcoin source failing: switch the relayer's `ESPLORA_URL` or `ESPLORA_FALLBACK_URL` to a working source and restart it.
  - Fees above `SPV_MAX_FEE_XLM`: the relayer sends nothing above its cap. Raise the cap only after checking the network fee, not to clear an alert.
  - The relayer is down or its data is lost: restart it, or start a new one as in [Relayer recovery](/developers/relayer-recovery).
  - Nothing else works: submit headers manually with `submit_headers` (at most 16 contiguous headers per call), from the account set with `set_submitter` (on testnet, the relayer account). Then call `continue_reorg`, which anyone can call, while `get_pending_reorg` returns a pending switch.
- **When to pause.** At `critical` (6 blocks or 2 hours) the watchtower pauses. A lag below that does not need a pause: `writz-lend` refuses borrows against a tip header older than `max_tip_age_secs` on its own (`StaleBitcoinTip`), and, on instances with the ledger-time rule, against a tip that has not changed for that long (`BitcoinTipNotUpdated`).
- **Resume.** Once the tip matches the independent sources, W2 and W3 are clean and W9 is clean for every deposit credited during the lag, the admin unpauses as in [Resuming](#resuming).

### Divergence and reorg (W3, W6)

The light client's canonical chain differs from the sources' (W3), or its own canonical chain changed between polls (W6).

- **Confirm.** Read `get_canonical_hash` for the heights in the finding and compare each with an independent source. The fork point is the highest height where both still agree. A `get_pending_reorg` that returns a switch means the light client is still rewriting its height index: read again after the next relayer pass.
- **Immediate action.** Make sure the heavier branch reaches the light client: the relayer submits it on its next pass, starting below the fork. If it does not, submit the branch from the fork point manually as above and complete it with `continue_reorg`. Take the positions W6 lists, those whose deposit block left the canonical chain, with their status and debt, and keep them in the record: they go back to W9, which verifies them again on the new chain.
- **When to pause.** At `critical` (W3 at depth 3 or more, W6 at 6 or more) the watchtower pauses. If the light client stays on a branch the independent sources do not show once the relayer has submitted theirs, follow [Trust root and work](#trust-root-and-work-w1-w5).
- **Resume.** Once W3 is clean, the reorg has settled, and W9 has verified every listed position again, the admin unpauses as in [Resuming](#resuming). A listed position W9 finds failed is handled under [Credited deposit mismatch](#credited-deposit-mismatch-w9).

### Trust root and work (W1, W5)

The light client's checkpoint differs from Bitcoin (W1), or a header on its best chain carries chainwork that does not match its difficulty (W5).

- **Confirm.** Compare `get_checkpoint` (hash, height, `bits`, time, `period_start_time`), or the header in the W5 finding (`get_header`), with at least two independent sources.
- **Immediate action.** Pause, if the watchtower has not. Treat it as a compromise of the light client until shown otherwise: stop everything that credits value against it, including manual header submission and every other lending contract that uses the same light client. List every position credited since the checkpoint or since the affected header, with its debt, and keep them in the record.
- **When to pause.** At once.
- **Resume.** Not on the same light client. The checkpoint is set once and stored headers cannot be rewritten, so the fix is a new `bitcoin-spv`, deployed with a checkpoint checked against independent sources, and `writz-lend` repointed with `set_spv_contract`, or redeployed, as in the [Contract migration runbook](/architecture/contract-migration-runbook) (Track 2). Positions credited against the old light client are verified again (W9) before any unpause.

### Credited deposit mismatch (W9)

`writz-lend` holds a position for a deposit that Bitcoin does not show as recorded: the transaction is missing or unconfirmed, its block is not the light client's canonical block at that height, the output at the position's index does not have exactly the position's script and amount, or it had too few confirmations when it was credited.

- **Confirm.** Check the deposit's txid, block and outputs on two sources the watchtower did not use, against `get_position` at the deposit's outpoint (the `txid` topic and `vout` field of its `deposit` event).
- **Immediate action.**
  1. Pause, if the watchtower has not.
  2. List every position credited since the last deposit W9 found clean: the `deposit` events from that ledger on, each read with `get_position` for its current state and debt (the enumeration method of the [Contract migration runbook](/architecture/contract-migration-runbook)). The total debt of the list is the exposure.
  3. Find the cause from the public proof: the arguments of the `deposit` call in the Stellar transaction (`block_hash`, `merkle_proof`, `tx_index`, `raw_tx`, `p2wsh_script_pubkey`, `timelock_height`), compared field by field with what the independent sources show. Record which field disagrees; report the cause privately.
- **When to pause.** At once.
- **Resume.** Only on a fixed redeploy of the contract that accepted the deposit, through the [Contract migration runbook](/architecture/contract-migration-runbook) (Track 2), never by unpausing the old code: the same input would be accepted again. The paused contract stays open for repay, withdraw, liquidation and release, and winds down.

### Collateral spent while its loan is open (W11)

The Bitcoin output backing an open position has been spent.

- **Confirm.** Check the spending transaction and its block on two independent sources, and read the position again with `get_position`: a position already released or liquidated is not an incident.
- **Spent while being liquidated.** A `Liquidating` position has one expected spend, the transaction `get_escrow` names in `rung_txid`, and only another one raises this. No height makes it expected: the selected transaction can no longer confirm. If it was not co-signed (`is_rung_cosigned`), `refund_liquidation` returns the keeper's USDC from `deadline_height` on; if it was, the USDC stays in escrow. Below the time lock treat it as a signer compromise, as below; tell the keeper in both cases. Once `refund_liquidation` returns the USDC the position is `Active` again, and a spend by that same transaction is judged like any other.
- **Spent below the time lock.** Only the cooperative path, which needs the protocol's co-signature, can spend the output before `timelock_height`. Treat it as a signer compromise:
  1. Pause, if the watchtower has not.
  2. Rotate the protocol keys. The protocol Bitcoin key is a `writz-lend` constructor argument (`protocol_pubkey`) with no setter, so a new key means a new `writz-lend`, deployed with it, through the [Contract migration runbook](/architecture/contract-migration-runbook) (Track 2), and the relayer configured with the new signer. The relayer account is replaced with `set_relayer`, and with `set_submitter` on `bitcoin-spv` if the same account submits headers.
  3. List every position co-signed by the same key: every open position of that `writz-lend` instance, from its `deposit` events and `get_position`, with its debt.
  4. Record the position, its outstanding debt and the spending transaction, and escalate to the admin.
- **Spent at or after the time lock.** The borrower can spend the time-lock path alone. Record the position, its outstanding debt and the spending transaction, escalate to the admin, and review the liquidation margin: why the position was neither repaid nor liquidated before `timelock_height`, against `borrow_timelock_margin_blocks` and the 288-block liquidation cutoff. The watchtower does not pause for this case.
- **Resume.** Below the time lock, only on the redeploy above. At or after it, there is no pause to lift.

### Unpaid loan and write-off (W12)

An open loan is still unpaid as its write-off height W (`timelock_height` - 287) approaches, or it is in default: the light client's tip has reached W with the debt outstanding. The loan reached its maturity long before (`maturity_height`, 4,320 blocks before `timelock_height` by default), so up to W - 1 the registered keeper, and nobody else, can still liquidate it whatever its health; from W liquidation is closed, anyone may call `write_off`, and the borrower can reclaim the Bitcoin alone from `timelock_height` + 1. A `Liquidating` position raises nothing here: its USDC is in escrow and `write_off` refuses it. If the liquidation is refunded the loan is unpaid again and is reported from the next run.

- **Confirm.** Read the position with `get_position` (status, `usdc_debt`, `timelock_height`) and the light client's tip with `get_best_tip`, and compare that tip with an independent source.
- **Unpaid, 1,008 blocks or fewer before write-off (`page`).** The debt can still be collected, but the loan has been liquidatable since its maturity and the keeper has not liquidated it. Only the registered keeper can: while it is absent the loan runs to write-off unless it is repaid. Check that it is running, and that the BTC price and the light client's tip are fresh: `liquidate` is refused without either.
- **Not liquidated, 144 blocks or fewer before write-off (`critical`).** Start the registered keeper, or call `liquidate` by hand from the keeper's own account, whatever the position's health: any other caller is refused with `NotKeeper`. If `liquidate` cannot go through before W, record the expected loss: the debt the reserve and then the lenders will absorb.
- **In default.** With the write-off job on, the watchtower calls `write_off` in the first run after both the light client and the Bitcoin sources reach W, and sends a `page` notice with the transaction. `critical` findings mean it was not written off:
  - **Job off.** No `WATCHTOWER_WRITE_OFF_SECRET_KEY` is set. Anyone may call `write_off(outpoint)`: call it from any funded account, or configure the job.
  - **Light client ahead of the Bitcoin sources.** The light client's tip is at or past W and the sources' is not. Do not write off: compare the light client's tip with independent sources and follow [Divergence and reorg](#divergence-and-reorg-w3-w6) or [Trust root and work](#trust-root-and-work-w1-w5).
  - **Unconfirmed by the Bitcoin sources.** The light client is at or past W but the sources have no quorum on their tip. Nothing is sent until they do; restore the sources (`/health`).
  - **Refused or failed.** `StaleBitcoinTip` means the light client is switching chains: it clears when the switch completes (`continue_reorg`). A send that failed after signing is retried after 1 minute, doubling up to once an hour; if the cause is the write-off account's XLM, fund it.
  - **Write-off job stopped (`write-off-stopped`).** Three signed sends failed in a row, the pattern of a Stellar RPC that fakes defaults or simulations. Check `STELLAR_RPC_URL` against another RPC before anything else. A restart clears the stop and resumes sending, so restart only once the cause is fixed; the fee window and each position's backoff are kept across the restart.
  - **Fee cap reached (`write-off-fee-cap`).** The write-off key has signed for `WATCHTOWER_W12_DAILY_FEE_CAP_STROOPS` in the last 24 hours. A restart does not reset it. Find where the fees went (the account's transactions on Horizon) before raising the cap; a position that must be written off now can be written off from any funded account.
- **When to pause.** Never for W12: a default is a credit loss, and a pause does not collect it. Repeated defaults are a reason to review the liquidation margin, `borrow_timelock_margin_blocks`, and the keeper's reliability.
- **Resume.** Nothing to lift. Record the position, the debt written off and the `written_off` event's split between reserve and lenders.

### Stuck liquidation (W14)

A liquidation is open and has stopped halfway: the keeper's USDC is in escrow and the lenders are not paid. The alert names the position (`txid:vout`), the Bitcoin transaction the liquidation selected and the step that is missing. `page` means it has been open for more than 144 blocks, or could have been settled for 6 blocks or more. `critical` means 144 blocks or fewer are left to `timelock_height`; once Bitcoin reaches it, the borrower can also spend the collateral.

- **Confirm.** Read `get_escrow` (`status`, `rung_txid`, `opened_tip`) and `get_position` (`timelock_height`), and look up `rung_txid` on an independent source. The contract returns it in internal byte order, reversed from what explorers show.
- **Not co-signed.** Do not sign: refund. With the default thresholds, Bitcoin has already reached the liquidation's deadline (`deadline_height` in `get_escrow`, 144 blocks after it opened) when this alert is sent. Bring the light client up to date if it lags, then call `refund_liquidation`. Any account may call it: it returns the keeper's USDC and reopens the loan, which can be liquidated again. Then find out why the signer did not sign.
  - **Why not sign late.** A signature is public as soon as it is submitted, even if a refund lands first and the contract refuses it. The keeper could then hold both the USDC and the Bitcoin.
  - **Do not judge the deadline by the light client alone.** Its tip can lag, and anyone can submit the missing headers and refund in the same moment. Sign by hand, with `publish_rung_cosignature`, only while the tip of independent Bitcoin sources is also well below `deadline_height`.
- **Co-signed and not seen on Bitcoin.** Read the complete transaction with `get_liquidation_tx` and broadcast it. Anyone can. If the node refuses it for its fee, broadcast it together with a child transaction that spends its anchor output and pays the fee of both.
- **Unconfirmed.** Raise its fee with a child transaction that spends its anchor output. If it already has some confirmations, wait for `min_confirmations`.
- **Confirmed and not settled.** Submit the proof with `settle_liquidation`. Anyone can, and it works while the pool is paused and with an old tip. If the light client has not reached the block, follow [Tip lag and relayer health](#tip-lag-and-relayer-health-w2-w7) first.
- **Critical.** Do the missing step now, by hand if the service that should do it is down. A liquidation past its deadline and not co-signed is refunded, never signed. Once the borrower's time-lock exit confirms, the selected transaction can no longer confirm. An escrow not co-signed can still be refunded; one co-signed has no way to close: record the position, the debt and the USDC in escrow, tell the keeper, and escalate to the admin. [Collateral spent while its loan is open](#collateral-spent-while-its-loan-is-open-w11) alerts on that spend.
- **When to pause.** Never for W14: a pause stops neither a liquidation nor the time lock.
- **Resume.** Nothing to lift. The alert clears when the escrow settles or is refunded. Record which step was missing and for how long.

### Pools on one protocol key with different light clients (W13)

Two or more unpaused `writz-lend` pools that share a protocol key point at different `bitcoin-spv` instances. Each light client keeps its own registry of credited Bitcoin outputs, so one output could be credited in each pool: the state the [Contract migration runbook](/architecture/contract-migration-runbook) forbids. W13 leaves paused pools out, since they take no deposits; for a paused pool that still has open positions, the checkpoint fence of the migration runbook remains the protection.

- **Confirm.** The alert names the protocol key and every unpaused pool with its light client. Read each pool's configuration (`protocol_pubkey`, `paused`, `spv_contract`) independently, and check that `WATCHTOWER_W13_WRITZ_LEND_IDS` lists every pool on the key: W13 compares only the pools it is given.
- **Immediate action.** Pause every pool that is not on the light client the new deposits should use, with `set_paused(admin, true)` (or `guardian_pause` on the guardian's own pool). Then list every deposit credited in any of the pools since the light clients diverged, from their `deposit` events, and check that no Bitcoin output backs a position in more than one pool.
- **When to pause.** At once, if the migration was not planned. An `info` finding names the planned entry (`WATCHTOWER_W13_PLANNED`) that covers the state; it turns `critical` when the entry expires or the state changes.
- **Resume.** Only once every unpaused pool on the key points at the same light client, as the migration runbook's invariant requires, and the deposit list shows no output credited twice. A pool built before the outpoint registry is never repointed: it stays paused in wind-down.

### Borrow anomaly (W10)

Borrows, new positions or positions per depositor far above their recent rate, or borrows near the global cap.

- **Confirm.** Every finding lists the positions involved with their W9 result. Read any that is `pending` or `not-seen` once W9 has verified it.
- **Immediate action.** If any position is failed, follow [Credited deposit mismatch](#credited-deposit-mismatch-w9). If all are clean, decide whether the demand is legitimate.
- **When to pause.** At the critical cap share the watchtower pauses. Below it, the admin pauses if a position is failed or the demand cannot be explained.
- **Resume.** Legitimate demand means the thresholds are wrong for the pool: recalibrate the `WATCHTOWER_W10_*` values in the deployment's configuration, then the admin unpauses as in [Resuming](#resuming).

### Configuration change (W8)

A configuration event, or a configuration entry changed without an event, that no planned change in `WATCHTOWER_W8_PLANNED` covers.

- **Confirm.** The alert names the contract, the event, the caller and the transaction hash. Ask the holder of the account that called it.
- **Immediate action.** If no one on the team made the change, treat the key that made it as exposed and pause; the guardian can pause without the admin key. On `bitcoin-spv` the admin role moves to a new key with `set_admin`. `writz-lend` has no setter for its admin, so an exposed `writz-lend` admin key means a new `writz-lend` through the [Contract migration runbook](/architecture/contract-migration-runbook) (Track 2). Reverse the change itself with the same setter, from a key known to be safe.
- **Resume.** Once the change is reversed or confirmed as intended and every role is held by a known key.

### Watchtower silent (dead-man switch)

The heartbeat monitor pages when no ping arrived for 10 minutes: no poll has completed. Nothing is watched while it lasts, and no automatic pause can be sent.

- **Confirm.** Read `/health`. If it does not answer, the host is down.
- **Immediate action.** Restart the watchtower. Its state survives a restart, so it neither replays alerts nor skips events, and pending pauses are kept. A source that keeps failing is replaced in `WATCHTOWER_SOURCES` with one that passes the startup guards.
- **When to pause.** Borrows against a stale tip are still refused on chain. If the watchtower cannot be restored while deposits are being credited, the admin decides whether to pause until it is back.

### State file refused at startup

The watchtower exits at startup when its state file belongs to another `writz-lend`, or was written with another version of its tables. The message names which. It changes nothing in the file.

- **Immediate action.** Start it with a new state file (`WATCHTOWER_STATE_PATH`) and `WATCHTOWER_START_LEDGER` set to the ledger this `writz-lend` was deployed in. Keep the old file for the record. Without the start ledger, the watchtower begins at the oldest ledger the Stellar RPC still holds and does not say what it missed.
- **Deposits older than the RPC window.** The ledgers are reported as a `lend-events-gap` finding and their deposits are not followed: list them from their `deposit` events in an independent history source, and check each by hand, as in [Credited deposit mismatch](#credited-deposit-mismatch-w9), until it is closed.
- **What starts over.** Open findings are alerted again. In pause mode a `critical` one that still holds is a new incident, so the watchtower sends one more pause. The write-off job's fee window and backoffs start empty. A position already written off is not sent again, since `writz-lend` no longer reports it active.

## Resuming

Only the admin unpauses, with `set_paused(admin, false)`. The guardian cannot. Before unpausing, all of these must be true:

1. The finding that caused the pause is resolved and confirmed on independent sources, and `/health` shows every check clean, none blind or inconclusive.
2. The trigger is not one that requires a redeploy: W1, W5, W9 and W11 below the time lock resume only on new contracts, never by unpausing the old one.
3. W9 is clean for every deposit credited since the pause's cause began.
4. The unpause is listed in `WATCHTOWER_W8_PLANNED` beforehand, so W8 reports it as `info`; an unplanned `paused_set` pages.
5. The decision is recorded with its reasons, under the governance of the [Contract migration runbook](/architecture/contract-migration-runbook#governance-who-can-declare-and-execute-a-migration).

---

## Drill checklist (do this before trusting this runbook)

- [ ] On testnet, with redeployed contracts, a guardian set and a hosted watchtower in pause mode: simulate a W9 mismatch, confirm the guardian pause, follow the W9 procedure, confirm repay and withdraw still work while paused, and unpause as the admin, recording timestamps and transaction hashes.
- [ ] Confirm the heartbeat monitor pages when the watchtower stops.
- [ ] On testnet, with redeployed contracts and the write-off job on: let a test loan pass its write-off height unpaid, confirm the `page` and `critical` alerts before it, the `write_off` transaction in the first run after it, and the `written_off` event's split.
