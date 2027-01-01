# Contract Migration Runbook

**Status:** Written, not yet rehearsed - see the checklist at the end. This is the required follow-up to [ADR 0001](/architecture/adr/0001-contract-immutability) (Accepted: contracts stay immutable). Immutability without this document is not actually safer than upgradeability with a weak key - it just moves the risk to an unplanned, panicked migration. This is the plan for it to be planned instead.

---

## The model this runbook uses: wind-down, not state transplant

There are two ways to think about "migrating" a contract: (a) forcibly move every position's state into a new contract in one operation, or (b) deploy the new contract for new activity, leave the old contract running exactly as-is for existing positions, and let it wind down naturally as users repay/withdraw/release. **This runbook recommends (b) as the default for every non-emergency migration**, for two independent reasons:

1. **It moves no state.** The old contract keeps exactly the state its users already rely on, so nothing can be lost or altered in a transfer.
2. **It's what Blend does.** Per Blend's own FAQ: "the closest thing to an upgrade for Blend is an emissions fork - the old version of the protocol still functions as expected; it just stops receiving emissions." Same shape of answer, one layer up.

## Two tracks

### Track 1 - Planned migration (bug fix, feature, parameter change; no funds at risk on the old contract)

This is the common case: something needs to change that isn't security-critical on the currently-deployed contract.

1. Deploy the new contract version. Run the full test suite and a testnet soak period before mainnet deployment - same bar as the original launch.
2. **`bitcoin-spv` first, since it holds no funds.** A new light client starts with an empty replay registry, and the only thing that separates it from the old one is its checkpoint: a light client proves only blocks above its checkpoint and at or below its tip. Do these in order:
   - **Pause the old pools first.** Before choosing the new checkpoint, pause every `writz-lend` that shares the protocol key and still points at the old light client, with `set_paused(admin, true)` or `guardian_pause(guardian)`. Repay, withdraw, liquidation and release keep working on a paused pool.
   - **Fence the new checkpoint above the old tip.** Read the old light client's tip with `get_best_tip` and choose the new checkpoint above that height, so that no block can be proven in both light clients. Record both heights, the new checkpoint and the old light client's tip when it was chosen, in the redeploy's section of `contracts/deployments/testnet.md`.
   - `bitcoin-spv`: deploy with its constructor arguments (admin, PoW limit, TTLs), then `set_checkpoint` with that checkpoint (see `contracts/scripts/check-checkpoint-age.sh` for how to check the old one's freshness before copying it forward; don't copy a stale checkpoint into a fresh deployment). On signet, restrict header submission with `set_submitter`. Lending contracts need no registration: every Writz pool on the light client records its deposits in the same outpoint registry.
   - It does hold the outpoint replay registry, and a new instance starts with an empty one. An output consumed on the old instance is unknown to the new one, so a lending contract that did not use the old instance could accept that deposit again. `writz-lend` refusing a txid it already holds as a position only protects a pool that was repointed, since that pool still holds its positions; a new pool holds none, and relies on the pause and the checkpoint fence above.
   - A pool built before the outpoint registry calls `consume_deposit`, which a new light client no longer has, so it cannot be repointed to one: it stays on its old light client, in wind-down. Before any new pool on the same protocol key accepts deposits, every older pool is paused and its open positions are closed, or the new pools use a new protocol key. Otherwise an output that backs a position in an old pool is unknown to the new registry.
3. **Repoint the lending contract's dependencies** with `set_spv_contract` and `set_oracle`: if only `bitcoin-spv` changed, `writz-lend` does not need to redeploy at all; repoint it at the new dependency address. This applies only to a pool built with the outpoint registry; a pool built before it is not repointed (step 2).
   - **Settle open liquidations first.** Call `set_spv_contract` only when `total_pending_liquidation`, from `get_protocol_state`, is 0. An open escrow settles against the light client set when its proof arrives, and a rung mined at or below the new checkpoint can never be proven there. If escrows are open, settle them with `settle_liquidation`, or refund with `refund_liquidation` those past their `deadline_height` whose rung is not co-signed, before repointing. Liquidation keeps working on a paused pool, so read the total again right before the call. If one is left behind, point the pool back to the old light client, settle it there and repoint again, with the pool paused meanwhile. Never point back to a light client whose headers or checkpoint are in doubt: a false proof would settle there.
4. **If `writz-lend` itself is what's changing:** deploy the new lending contract, point it at the (possibly unchanged) `bitcoin-spv`/oracle/USDC token addresses, and update the frontend/relayer configuration (`NEXT_PUBLIC_WRITZ_LEND_ID` and the relayer's `WRITZ_LEND_ID`) to send **new** deposits to the new contract. Do not attempt to move existing positions. They stay on the old contract, which keeps functioning:
   - Existing borrowers can still repay and get their BTC released (the co-signing backend's protocol Bitcoin key is not tied to any specific Soroban contract address - the P2WSH script only references the protocol's Bitcoin pubkey and the user's, never the Soroban contract - so releases keep working regardless of which Soroban contract is doing the accounting).
   - Existing lenders can still withdraw from the old contract's pool.
   - The relayer's repay watcher must keep watching the old contract's `repay_full` events during the wind-down period. The relayer is configured with a single `WRITZ_LEND_ID`, so this takes a second relayer instance pointed at the old contract, signing with the account set as that contract's `relayer` and with its own `WATCHER_SQLITE_PATH`: two instances never share a database file. An instance that keys positions by txid, as every `writz-lend` did before positions were keyed by the collateral outpoint, needs the relayer build that matches it: the current one names a position by its outpoint and co-signs nothing for a repayment recorded without one.
   - The watchtower's state file is replaced when `writz-lend` is redeployed: start the watchtower for the new contract with a new `WATCHTOWER_STATE_PATH` and `WATCHTOWER_START_LEDGER` at the new contract's deployment ledger. It refuses to start on a state file of another `writz-lend`, or one written with another version of its tables ([Watchtower runbook](/architecture/watchtower-runbook#state-file-refused-at-startup)).
5. Communicate clearly (docs, in-app banner) that the old contract is in wind-down: still fully functional for exit, not accepting new deposits. Set an expectation for how long you'll keep supporting it (e.g., "old contract stays live indefinitely for existing users" is the safe default - there's no cost to leaving it running).

**Invariant, on either track:** every unpaused `writz-lend` that shares a protocol key points at the same `bitcoin-spv`. Check it before unpausing a repointed pool and before a new pool accepts its first deposit. The watchtower also watches it (W13 in the [Watchtower runbook](/architecture/watchtower-runbook)), over every pool listed in its configuration: list each new pool there, and plan a deliberate migration window in `WATCHTOWER_W13_PLANNED` beforehand.

### Track 2 - Emergency migration (active exploit or critical bug with funds at risk on the currently-deployed contract)

This is harder, because "just let it wind down" isn't good enough when the old contract itself is the danger.

1. **Pause new risk-taking on the old contract.** `writz-lend` has a `Config.paused` flag, admin-gated via `set_paused(caller, paused)`, checked at the top of `deposit`/`borrow`/`supply_usdc`. `repay`/`withdraw_supply`/`liquidate`/BTC release never check it, so users can always exit during a pause. If a guardian is set, it can trigger the same pause with `guardian_pause(guardian)` without the admin; only the admin lifts it. Call `set_paused(admin, true)` (or `guardian_pause`) on the affected contract as the first containment step - it's the difference between "contain the incident in minutes" and "contain it whenever the next transaction happens to fail some other way."
2. **Get existing users' funds moving toward safety, using the exit paths that already exist, in priority order:**
   - Normal `repay` → `release` flow, if the vulnerability doesn't affect that path.
   - The CLTV timelock emergency path (Path B); see [Manual Emergency Recovery](/how-it-works/manual-emergency-recovery). This works entirely on the Bitcoin side and needs no cooperation from the Soroban contract at all, which is exactly what makes it the right fallback when you don't trust the contract's normal logic anymore. Its one limitation: it's only available once each position's individual timelock height has passed - it is not an instant exit for a freshly-deposited position.
3. **For `writz-lend` specifically**, if a genuine forced snapshot is ever justified (e.g. the normal repay path is what's broken, so users can't self-serve out): positions are enumerable. Scan `deposit` events (topic `deposit`) from contract genesis to collect every collateral outpoint that ever deposited (the `txid` topic and the `vout` field), then call `get_position(outpoint)` on each to read the current authoritative state directly (this is a state *read*, not a *reconstruction from event payloads*: a `deposit` event does not carry the debt). A new contract could then be seeded with equivalent `Position` entries via a one-time admin-gated `import_position`-style function - **this function does not exist today; it would need to be written and reviewed at the time, not improvised under incident pressure.** Treat "we might need this" as a reason to sketch it in a calmer moment, not as something already available.

### Enumerating lenders

`writz-lend` emits `supply`/`withdraw` events (topic on `supplier`, carrying `usdc_amount`, `scaled_amount`, `supply_index` and the resulting `total_supply_assets`). Lenders can be enumerated the same way borrowers are: scan `supply` events from genesis, then confirm current balance with `get_supply_balance(lender)` for each address found (the event tells you *who*, the getter tells you *how much right now* - the same two-step pattern as `writz-lend` positions above).

## Governance: who can declare and execute a migration

Matches the multisig policy in the [Security Model](/security/security-model) (both contract admins on a 2-of-3 or stricter multisig) - arguably stricter here, since a migration decision affects every user at once, not just one contract's parameters. Recommend: the same multisig that governs each contract's admin key must jointly approve (a) declaring an emergency (Track 2) vs. planned (Track 1) migration, and (b) the specific new contract address(es) being pointed to, before the frontend/relayer configuration changes. Nobody should be able to unilaterally redirect where user deposits go.

## Communication checklist (either track)

- An issue in the repository of every project known to use the replaced contract, the day of the switch: old and new ID, what stops working for that project, what it has to change, and where the live IDs are kept. Find them by searching for the contract IDs, the packages and the relayer's address, and by reading which contracts called ours on chain. If the interface changes, tell active projects before the switch too. In Track 2, only after the old contract is paused.
- Old contract address(es), clearly labeled "wind-down - do not deposit," linked from the app.
- New contract address(es), with a note on what changed and why.
- Explicit statement of what still works on the old contract (repay, release, withdraw) and for how long you're committing to keep it operational.
- For Track 2 specifically: what happened, in plain language, before speculation fills the gap.

---

## Rehearsal checklist (do this before trusting this runbook)

- [ ] Run a full Track 1 migration on testnet: deploy a second `writz-lend` instance, repoint a test deposit's dependent config, confirm the old instance still lets a test position repay and release BTC end-to-end while pointed at "wind-down."
- [ ] On a `bitcoin-spv` redeploy, pause every `writz-lend` that shares the protocol key and points at the old light client before choosing the new checkpoint.
- [ ] Choose the new checkpoint above the old light client's tip (`get_best_tip`) and record both heights in `contracts/deployments/testnet.md`.
- [ ] Before unpausing a repointed pool or opening a new one, confirm that every unpaused `writz-lend` sharing a protocol key points at the same `bitcoin-spv`, and that every pool built before the outpoint registry on that key is paused with no open positions, or that the new pools use a new protocol key.
- [ ] Confirm the `deposit`-event-scan-then-`get_position` methodology actually reconstructs a correct `Position` for a handful of testnet positions - this is described here, not yet executed.
- [ ] Rehearse `set_paused` on testnet: confirm `deposit`/`borrow`/`supply_usdc` all reject while paused, and `repay`/`withdraw_supply`/`liquidate` all still succeed. Tested at the unit level (the `*_while_paused*` tests in `writz-lend`'s `test.rs`) - this checklist item is about confirming the same behavior end-to-end against a live deployment, not re-proving the logic.
- [ ] Decide, before an incident, whether the `import_position` admin function (for Track 2 forced-migration on `writz-lend`) is worth building now, calmly, rather than during a live incident. This runbook takes no position on urgency - that's a product/risk-tolerance call, not an architecture one. `paused` and the `supply`/`withdraw` events are already done; this is the one item from the original list still open.
- [ ] Assign an owner for keeping this document current as the contracts evolve - a migration runbook that drifts from the real getters/events is worse than no runbook, because it creates false confidence.
