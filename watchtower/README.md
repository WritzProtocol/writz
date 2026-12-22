# Writz watchtower

A service that compares what the Bitcoin light client (`bitcoin-spv`) and `writz-lend` believe with what Bitcoin shows on several independent sources, and alerts when they differ. By default it is read-only: it holds no key, signs nothing and writes to no contract. In pause mode it also holds the `writz-lend` guardian key and uses it for one thing, calling `guardian_pause` when a critical check fires (see [Guardian pause](#guardian-pause)).

This package is the service base (Bitcoin sources, quorum, configuration, startup guards, the event cursor, alerting and health) and its checks. Each check (W1 to W11) is its own module under `src/checks/`, registered in `src/checks/index.ts`. A check either reads `writz-lend` events (`readsLendEvents: true`) and runs on every poll, or reads no events and may run on an interval (`everyMs`); the runner refuses a check that asks for both.

## Independence

The watchtower exists to catch failures of the relayer and of the verification code, so it shares neither:

- It never imports from `relayer/`, `bitcoin-script/`, the `spv-types` crate, `@writz/sdk` or a Bitcoin parsing library. ESLint refuses those imports and `test/independence.test.ts` checks them again.
- It never parses Bitcoin bytes. Every Bitcoin value comes from a source's own decoding: Esplora JSON, or Bitcoin Core's verbose RPC.
- It reads Stellar through plain RPC reads (simulated calls, ledger entries, ledgers) and through the generated `writz-lend` bindings (`packages/writz-lend`). In pause mode the same bindings build and send `guardian_pause`; nothing else is ever signed.
- It refuses to start if one of its Bitcoin sources shares a host with a source the relayers read (`WATCHTOWER_RELAYER_SOURCES`), or with another of its own sources.

## How it decides

- **Quorum.** A Bitcoin value counts only when a strict majority of the configured sources report it. With three sources two must agree, even when the third is down. A source that answers differently is logged and counted in `/health`, never trusted. Without a majority the value is unknown, and the check reporting it is inconclusive, never clean.
- **Not found.** A source votes that a block or transaction does not exist only when it can say so: Esplora's exact plain-text "Block not found" or "Transaction not found", or Bitcoin Core with a synced transaction index (or the block named). Any other answer, such as a proxy's 404 page, makes the source unavailable for that read. Bitcoin Core reports an output spent in a block only once its transaction is confirmed: in the block named (from the block header alone, which a pruned node keeps), or found through its transaction index. Esplora answers "unspent" for an output that never existed, so only outputs a quorum confirmed are asked about.
- **Network.** At startup every source must show the configured network's blocks: the genesis block, and on signet block 1 as well, since every signet shares the genesis block. A source on another network stops the service. A source that cannot be reached stays unverified and never votes until it answers, and a majority must be verified to start.
- **Contracts.** At startup the Stellar RPC must serve the configured network, `writz-lend` must answer `get_pool_totals`, and `bitcoin-spv` must have a checkpoint.
- **Horizon.** At startup Horizon must serve the same network, and the relayer account must exist on it.
- **Guardian.** In pause mode only, at startup the guardian key's account must be `writz-lend`'s `get_guardian`, must be neither the relayer account nor the `writz-lend` admin, and must exist on the network. Read-only mode reads nothing about the guardian.

## Checks

Every threshold is configuration; the defaults below are in [`.env.example`](.env.example).

| Check | Runs | Compares | Finding |
|---|---|---|---|
| W1 checkpoint | At startup, then hourly | `get_checkpoint` hash, height, `bits` and time with the block at that height on the sources, and `period_start_time` with the time of the first block of its difficulty period | `critical` on any difference |
| W2 tip lag | Every poll | `get_best_tip` height with the sources' tip, and the stall: time since the contract tip last changed while the sources were ahead | `warning` at 2 blocks and 30 min, `page` at 3 blocks or 60 min, `critical` at 6 blocks or 2 h |
| W3 canonical divergence | Every poll | `get_canonical_hash` with the sources' hash for the contract tip and the 11 heights below it; depth counts the tip as 1 | `warning` at depth 1 or 2 (a normal race), `critical` at depth 3 or more |
| W4 source disagreement | Every poll | Each source's block hash 2 blocks below the majority's tip with the quorum's | `warning` naming the outlier: on another chain, or more than 2 blocks behind |
| W5 work sanity | Every poll, on new contract headers | For each header the contract's best chain gains, the chainwork it adds over its parent (`get_header`) with the work the sources' `bits` for that block imply, `2^256 / (target + 1)` | `critical` on any difference |
| W6 reorg | Every poll | `get_canonical_hash` for the contract tip and the 11 heights below it with what the last poll saw | A notice: `info` at depth 1 or 2, `page` at 3 to 5, `critical` at 6 or more, listing the positions whose deposit block left the canonical chain |
| W7 header relayer health | Every poll | The relayer account on Horizon: spendable XLM against its daily spend over 7 days, consecutive failed `submit_headers`, the fee of the last `submit_headers` against the 7-day median; and the relayer's `GET /health` when configured | `page` under 30 days of spend, at 3 failed calls, above 10 times the median, after 3 failed polls |
| W8 configuration changes | Every poll, on writz-lend and bitcoin-spv events | Each configuration event (`paused_set`, `oracle_set`, `entry_ttl_set`, `guardian_set`, `guardian_paused`, `max_total_borrowed_set`, `borrow_timelock_margin_set`, `max_tip_age_set`, `relayer_set`, `spv_contract_set`; `ttls_set`, `submitter_set`, `admin_set`) against the planned changes; the hash of each contract's persistent configuration entry against the last one seen | A notice: `page` for each event, `info` when it matches a planned change; `page` for an event the watchtower cannot read, and for a configuration entry changed without an event |
| W9 deposit re-verification | Every poll, on `deposit` events | Each deposit's position (`get_position`) with the sources' own decoding of its transaction: confirmed, in bitcoin-spv's canonical block at that height, an output with exactly the position's script and amount, and enough confirmations when it was credited | `critical` on any difference the sources agree on, with the position's debt; `page` for a deposit event without a position |
| W10 borrow anomaly | Every poll, on `borrow` and `deposit` events | Borrows in the last hour against the 7-day hourly median and against `max_total_borrowed`; new positions in the last hour against the 7-day hourly median; positions per depositor in 24 hours | `page` at 10 times the median and at least 1,000 USDC, at 10% of the cap (`critical` at 25%), at 10 times the median and at least 5 positions, at 3 positions; each lists the positions involved with their W9 result |
| W11 collateral spent while its loan is open | Every 10 minutes | For every position W9 found clean, whether the output paying it is spent, on the quorum (spent or unspent only); for a spent one, the position read again and the spend height against `timelock_height` | `critical` when spent below the time lock, `page` at or after it, naming the position, the spending transaction and the debt; nothing once the position is closed or liquidated |

- **Byte order.** bitcoin-spv returns block hashes in internal byte order (the raw SHA256d digest); sources and explorers show them reversed. `src/stellar/spv.ts` is the only place that converts, tested against the digest of a real Signet header.
- **Tip height.** W2 takes the quorum's tip height. Without an exact quorum, and only when every configured source answered, it takes the highest height a majority report reaching, so one source a block ahead while a block propagates does not make it inconclusive. With a source missing and the others disagreeing it is inconclusive: one faulty source must never pick the height, raise it or clear a lag.
- **Stall.** The tip change is read from the chain: the ledger that last wrote bitcoin-spv's `BestTip` entry, which only a new tip writes. When the sources went ahead is the watchtower's own observation; after a restart it counts from the tip change alone, so a restart can make an alert earlier, never later.
- **Relayer health from outside.** W7 reads only public data: the relayer account on Horizon and, optionally, its `/health`. Its address is configuration and the watchtower never holds its key. Spendable XLM is the balance less the minimum reserve and selling liabilities; the spend is the fees the account paid plus the XLM it sent, averaged over 7 days, or over its whole history for a newer account (at least a day). The fee rule compares whole calls, as a call carries up to 16 headers: the header count is in the finding. Transactions are read once and kept for the window, so each poll reads only the new ones. Transactions the relayer neither sent nor paid for (anyone can pay the account) are skipped without being decoded. A poll reads at most 50 pages of 200: a first read cut short there measures the spend over the span it read, without the one-day floor, and a later poll cut short is inconclusive until it has caught up. A Horizon error is never a W7 finding: the run is inconclusive and the watchtower pages that it is blind. A transaction refused before reaching a ledger never shows on chain; W2 and the `/health` poll cover a relayer that stops that way.
- **Outliers.** W4 reads each source's block 2 blocks below the majority's tip (`majorityTipHeight`, as W2), so the race every new block starts raises nothing. A source with another hash there, or none because it is more than 2 blocks behind, is the outlier. The quorum already outvotes it; W4 tells the team it has gone wrong. The height and hashes are in the summary only, so the alert changes when the source's state does, not with every block. A source that does not answer is not an outlier: `/health` shows it.
- **Work.** W5 walks back from the contract's tip through each header's parent until it reaches a header already checked or the checkpoint, so a reorg is walked down to the fork. The work formula and the compact-target decoding are written in `src/bitcoin/work.ts`, not shared with the contract, and checked against the chainwork Bitcoin Core reports. At most `WATCHTOWER_W5_HEADERS_PER_POLL` headers are walked per poll; a longer backlog is resumed on the next polls, and W5 is inconclusive until it is done. The first run starts checking at that budget below the tip. A header the sources agree does not exist is left to W3, and a wrong header stays a finding while it is the contract's canonical block at its height.
- **Reorgs.** W6 keeps the canonical hashes it last saw for the contract tip and the heights below it, and also reads every height it saw that the contract still reaches, so a tip that jumped ahead is still compared. The depth runs from the lowest height whose block changed, or is gone above a lower tip, to the previous tip; a reorg that reaches the lowest height kept is reported as at least that deep. The positions listed come from the blocks W9 recorded for clean deposits, with their status and debt, and those deposits go back to W9 to be verified again on the new chain. W6 is inconclusive while a chain switch is pending or when the tip moves during the reads, and its record stays as it was until a poll sees a settled chain.
- **Configuration changes.** W8 reads bitcoin-spv's events in the same stream as writz-lend's, under the same cursor. Each alert names the contract, the event, the caller (its address topic), the transaction hash and the new values. An event of either contract that is not a known configuration event or a writz-lend user flow, or a known one with another shape, pages: an event is never dropped unread. Some privileged calls emit no event, so each poll also hashes the persistent configuration entry of each contract, raw XDR without decoding, so a new storage layout cannot raise a false alarm. A change pages unless that contract emitted a configuration event in the ledger that wrote the entry; an entry written after the last ledger the events cover is judged on the next poll. Several changes between two polls show as one, and a change that writes neither an event nor the configuration entry is not seen; on bitcoin-spv that is only `set_checkpoint`, which runs once, at deployment. The first poll records the hashes with an `info`.
- **Planned changes.** `WATCHTOWER_W8_PLANNED` lists changes the team plans, set in the deployment's configuration before the change and never committed with real values. An entry names a transaction hash, or a contract, an event, its expected fields (and optionally `caller`) and an expiry at most 30 days ahead. A matching event alerts as `info`. Each entry matches one event at most; a second change with the same parameters pages and names the entry already used. A configuration entry changed without an event cannot be planned: it always pages. Format, with placeholders:

  ```json
  [
    { "id": "<label>", "txHash": "<64 lowercase hex characters>" },
    { "id": "<label>", "contract": "writz-lend", "event": "oracle_set", "fields": { "new_oracle": "<C... address>", "caller": "<admin G... address>" }, "expires": "<ISO 8601 time>" }
  ]
  ```
- **Deposits from the sources, never a parser.** W9 checks the result of a deposit, not the verifier: whatever a verifier bug looks like, it ends as a position for a deposit that is not on Bitcoin as recorded. It takes the outputs and the confirming block from each source's own decoding (Esplora JSON, Bitcoin Core verbose RPC), so a parser bug elsewhere cannot hide itself. A Bitcoin Core source needs `txindex`: a position does not name its block.
- **Confirmations at credit time.** writz-lend counts confirmations as bitcoin-spv does, `tip - height + 1`, and requires `min_confirmations` (read from its configuration entry, which has no getter). W9 allows one block less: the block at `height + min_confirmations - 2` must be timestamped no later than the close time of the deposit's ledger. With `min_confirmations` 1 there is nothing more to check, since the transaction's block is already the contract's canonical block.
- **Deposit records.** W9 records each deposit before verifying it, so its findings stay open on later polls and across restarts until the sources agree the deposit is clean, and the event cursor moves on while verifications wait. A clean deposit is final, unless W6 sees its block leave the canonical chain and sends it back; its block and the outputs paying the position are recorded for the checks that watch it afterwards. A deposit found clean before blocks were recorded is verified again once. At most `WATCHTOWER_W9_VERIFY_PER_POLL` deposits are verified per poll: pending ones first, oldest first, then failed ones with what is left, least recently checked first, so failures never starve a new deposit. A backlog is verified over several polls, and W9 is inconclusive until it is done.
- **Coverage.** W9 sees the deposits whose events the watchtower read from Stellar RPC. RPC keeps events for a limited window, so deposits older than that window are reported as an event gap and alerted, never assumed clean. Backfill from an independent history source is future work.
- **Collateral.** W11 watches the outputs W9 recorded for each clean deposit, so a deposit not yet verified, or found failed, is not watched here. The spend height is the spending block's when a source agreeing on the spend names it (the lowest, if they differ), otherwise the sources' tip, as for a spend still in the mempool; the tip and the debt are in the summary only. The position is read again once a spend is seen, so a release or liquidation recorded meanwhile raises nothing, and a closed or liquidated position is never checked again. At most `WATCHTOWER_W11_CHECK_PER_RUN` positions are checked per run, least recently checked first, so with more positions each is checked every few runs. A position without a quorum keeps what it last found and makes the run inconclusive; a finding stays open until the position is read unspent, closed or liquidated.
- **Anomaly thresholds.** The W10 defaults are conservative public placeholders, not the values a deployment runs with; each is configuration. The two median rules wait for 24 hours of history, counted from the first ledger the watchtower read, and stay silent before then; an empty history never alerts. A finding lists the positions involved with W9's result for each (`clean`, `failed: <reason>`, `pending`, or `not-seen` when no deposit event of it was read), verifying a pending one at once. Values that move every poll, the amounts and the median, are in the summary only. The rules run at the poll time and at the time of each event stored in that poll, on the hour ending there, so a burst read late (after a restart or while catching up) is judged when it happened and still alerts; a key found at several instants alerts once, at its highest severity.
- **Inconclusive.** W3 and W6 are inconclusive while a chain switch is pending (`get_canonical_hash` answers nothing below the tip) or when the tip moves during the comparison. W1 runs hourly, so an inconclusive W1 is retried an hour later.

## Findings and alerts

A check returns findings, each with a key, a severity (`info`, `warning`, `page`, `critical`), the values compared and the labels of the sources they came from.

- A finding alerts once, again when its severity or values change, and again every hour while it stays open.
- When a complete run no longer reports it, one resolved notice is sent and it is closed.
- A one-off event (a reorg, a configuration change) is a notice instead: it alerts once, as `notice`, and is never reminded or resolved. Once delivered it is closed silently when a run no longer reports it; if it was never delivered, it is sent first.
- An alert counts as sent only once the sink accepts it; otherwise it is retried on the next poll.
- A check that throws or lacks a quorum several polls in a row raises a `page` about the watchtower itself (`blind:<check>`).
- Alerts go to a Discord or Slack compatible webhook, and always to the structured JSON log on stdout.

## Guardian pause

Pause mode (`WATCHTOWER_PAUSE_MODE=on`, off by default) turns the watchtower from an alarm into a circuit breaker. It holds the key of the `writz-lend` guardian, a dedicated account funded for fees only, and uses it to call `guardian_pause`, which stops new deposits, borrows and USDC supply. Repay, withdraw, liquidation and BTC release keep working, and only the admin unpauses, with `set_paused`.

- **Triggers.** Any `critical` finding of W1, W2 (6 blocks or 2 hours), W3, W5, W6 (6 blocks or more), W9, W10 (its critical cap share) and W11 (spent below the time lock). A `page` finding never pauses, and neither do the watchtower's own findings: a source on another network is a misconfiguration, not a reason to stop the pool.
- **One call per incident.** An incident is a critical finding, identified by its check, its key and when it was first seen; it is stored before anything is sent. A repeat of the finding, a reminder or a change of its values is the same incident and sends nothing. A finding that resolves and opens again is a new incident. One transaction pauses the whole pool, so the incidents of one poll share it.
- **Before the alert.** The pause is sent as soon as the incident is recorded, before the finding's own alert and before the remaining checks run.
- **Never skipped.** `guardian_pause` is sent for every new incident whatever the pool's state, so a pause never depends on what an RPC reports. On a pool already paused the contract changes nothing and emits no event, at the cost of one capped fee.
- **Alerts.** Each pause is a `critical` notice from `guardian` with the transaction hash, its stellar.expert link and the incidents it covers. A pause that fails (an RPC error, a refusal, too little XLM for the fee) keeps its incidents pending, raises a `critical` `guardian pause-failed` finding, marks `/health` degraded and is retried on every poll until it is sent. Incidents survive a restart, so a restart neither pauses twice nor drops a pending pause.
- **Turning it on.** Turning pause mode on while a `critical` finding of a trigger check is open pauses `writz-lend` on the first poll. Read the open findings in `/health` before turning it on.
- **The key.** `WATCHTOWER_GUARDIAN_SECRET_KEY` is read from the host's secret store, removed from the process environment at once, and held in memory only; it is never logged, shown in `/health` or included in an error. The host's secret store remains the control that matters: removing the variable does not erase it from the process's original environment block.
- **What it signs.** The key signs only a transaction from the guardian account holding exactly one call, `guardian_pause` of that account on the configured `writz-lend`. Its fee must stay within the bid `WATCHTOWER_GUARDIAN_FEE_STROOPS` (default 100,000 stroops, 0.01 XLM) plus `WATCHTOWER_GUARDIAN_MAX_RESOURCE_FEE_STROOPS` (default 10,000,000 stroops, 1 XLM) for the simulated resource fee. A faulty Stellar RPC can therefore neither have it sign anything else nor drain the account through an inflated fee; such a transaction is refused and counts as a failed pause.

## Dead-man switch

A silent watchtower looks the same as a healthy system. When `WATCHTOWER_HEARTBEAT_URL` is set, the watchtower pings it (GET by default, or POST) after every poll that completes. The URL belongs to a heartbeat monitor hosted on another provider than the watchtower, set to page the team after 10 minutes without a ping. A poll that fails sends no ping, so a watchtower that keeps failing goes silent too. A failed ping is logged and shown in `/health`, never stops a poll, and is reported by its HTTP status only: the URL carries the monitor's token and is never logged or shown.

## State

A SQLite file keeps the `writz-lend` event cursor, the open findings, any event gaps, the deposits W9 has recorded with their verdicts and, for clean ones, their block and outputs, 8 days of borrows and deposits for W10, the headers W5 has checked with where to resume, the canonical hashes W6 last saw, and for W8 the configuration entry hashes last seen, the ledgers of configuration events and the planned changes already used, and what W11 last found for each position's collateral; in pause mode, also every guardian incident with its pause transaction. The bitcoin-spv events are read in the same stream. The cursor moves only after every check that ran has processed the events, or recorded them itself (W9 and W10), so a restart neither replays alerts nor skips events. RPC scans a bounded range of ledgers per request, so an empty page is read on until the cursor reaches the latest ledger. Stellar RPC keeps events for a limited window: ledgers older than that are recorded as a gap and alerted, never skipped silently.

## Own Bitcoin node

One of the three sources is a Bitcoin Core node the team runs for the watchtower alone, so that no third party controls every source. It is never read by a relayer: the startup guard refuses a source that shares a host with a relayer source (`WATCHTOWER_RELAYER_SOURCES`).

- **Version.** Bitcoin Core 32.1, the current release when this was written. Update to each new release after reading its notes; the watchtower uses only `getblockchaininfo`, `getblockcount`, `getblockhash`, `getblockheader`, `getrawtransaction`, `getindexinfo`, `gettxout` and `getmempoolentry`.
- **Signet (testnet): unpruned, with a transaction index.** The signet chain is small, and a full node with `txindex` answers every read the checks make, so it votes in every check, deposits (W9) included.
- **Mainnet: pruned.** `prune` keeps only recent blocks (the minimum target is 550 MiB; set it from the disk available). A pruned node cannot keep `txindex`. It still answers the tip, the block hash at any height and every block header (W1 to W6), and the UTXO set (`gettxout`), so it votes on whether collateral is spent (W11): it is given the deposit's block and answers from the UTXO set and that block's header. It cannot answer a transaction by its txid, nor one whose block it has discarded: for those reads it is unavailable, never a "does not exist" vote, so W9 rests on the other sources agreeing.
- **RPC exposure.** RPC listens on localhost or a private network only, never on a public address: `rpcbind` and `rpcallowip` set to the watchtower's own host or private subnet, behind the host's firewall. Credentials come from `rpcauth` (a salted hash in the node's configuration, made with Bitcoin Core's `share/rpcauth/rpcauth.py`); the user and password go in the source URL in `WATCHTOWER_SOURCES`, kept in the host's secret store.
- **Rebuild.** The node holds no state of its own worth keeping: stop it, delete its data directory and start it again with the same configuration, and it syncs from the network. A corrupt transaction index is rebuilt with `-reindex`. Until it has synced, its tip lags the other sources and W4 names it as behind; the other two sources still form the quorum.

Signet configuration (`bitcoin.conf`):

```ini
signet=1
txindex=1
disablewallet=1
server=1
[signet]
rpcbind=127.0.0.1
rpcallowip=127.0.0.1
rpcport=38332
rpcauth=<user>:<salt$hash from rpcauth.py>
```

On mainnet, replace `signet=1` and `txindex=1` with `prune=<MiB>`, and the `[signet]` section with `[main]` on port 8332.

## Running locally

```bash
(cd ../packages/writz-lend && bun install)
bun install
cp .env.example .env   # set the sources and the contract IDs of record
bun run start          # GET http://localhost:8080/health
```

Every variable is described in [`.env.example`](.env.example). The current contract IDs are in [`contracts/deployments/testnet.md`](../contracts/deployments/testnet.md).

`GET /health` returns the last run and result of every check, the status of each source by label, alert delivery, the event cursor, the guardian's mode (`read-only` or `pause`, with its account and last pause attempt) and the heartbeat. It answers 200 only when the status is `ok`, and 503 when it is `starting` (before the first poll), `stale` (no poll completed for three intervals) or `degraded` (the last alert delivery failed and none has succeeded since, a check has been blind for `WATCHTOWER_BLIND_AFTER_RUNS` polls, a guardian pause is failing, or the last heartbeat ping failed). It never shows a URL or a credential.

## Tests and image

```bash
bun run typecheck && bun run lint && bun run test
docker build -f watchtower/Dockerfile .   # from the repository root
```

The tests run offline, with fake sources and a fake Stellar RPC. The image is built from the repository root with its own `Dockerfile.dockerignore` (BuildKit), which keeps everything but the watchtower and the `writz-lend` bindings out of the build context.
