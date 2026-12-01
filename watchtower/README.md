# Writz watchtower

A read-only service that compares what the Bitcoin light client (`bitcoin-spv`) and `writz-lend` believe with what Bitcoin shows on several independent sources, and alerts when they differ. It holds no key, signs nothing and writes to no contract.

This package is the service base (Bitcoin sources, quorum, configuration, startup guards, the event cursor, alerting and health) and its checks. Each check (W1 to W11) is its own module under `src/checks/`, registered in `src/checks/index.ts`. A check either reads `writz-lend` events (`readsLendEvents: true`) and runs on every poll, or reads no events and may run on an interval (`everyMs`); the runner refuses a check that asks for both.

## Independence

The watchtower exists to catch failures of the relayer and of the verification code, so it shares neither:

- It never imports from `relayer/`, `bitcoin-script/`, the `spv-types` crate, `@writz/sdk` or a Bitcoin parsing library. ESLint refuses those imports and `test/independence.test.ts` checks them again.
- It never parses Bitcoin bytes. Every Bitcoin value comes from a source's own decoding: Esplora JSON, or Bitcoin Core's verbose RPC.
- It reads Stellar through plain RPC reads (simulated calls, ledger entries, ledgers) and through the generated `writz-lend` bindings (`packages/writz-lend`).
- It refuses to start if one of its Bitcoin sources shares a host with a source the relayers read (`WATCHTOWER_RELAYER_SOURCES`), or with another of its own sources.

## How it decides

- **Quorum.** A Bitcoin value counts only when a strict majority of the configured sources report it. With three sources two must agree, even when the third is down. A source that answers differently is logged and counted in `/health`, never trusted. Without a majority the value is unknown, and the check reporting it is inconclusive, never clean.
- **Not found.** A source votes that a block or transaction does not exist only when it can say so: Esplora's exact plain-text "Block not found" or "Transaction not found", or Bitcoin Core with a synced transaction index (or the block named). Any other answer, such as a proxy's 404 page, makes the source unavailable for that read. Bitcoin Core reports an output spent in a block only once its transaction is confirmed.
- **Network.** At startup every source must show the configured network's blocks: the genesis block, and on signet block 1 as well, since every signet shares the genesis block. A source on another network stops the service. A source that cannot be reached stays unverified and never votes until it answers, and a majority must be verified to start.
- **Contracts.** At startup the Stellar RPC must serve the configured network, `writz-lend` must answer `get_pool_totals`, and `bitcoin-spv` must have a checkpoint.
- **Horizon.** At startup Horizon must serve the same network, and the relayer account must exist on it.

## Checks

Every threshold is configuration; the defaults below are in [`.env.example`](.env.example).

| Check | Runs | Compares | Finding |
|---|---|---|---|
| W1 checkpoint | At startup, then hourly | `get_checkpoint` hash, height, `bits` and time with the block at that height on the sources, and `period_start_time` with the time of the first block of its difficulty period | `critical` on any difference |
| W2 tip lag | Every poll | `get_best_tip` height with the sources' tip, and the stall: time since the contract tip last changed while the sources were ahead | `warning` at 2 blocks and 30 min, `page` at 3 blocks or 60 min, `critical` at 6 blocks or 2 h |
| W3 canonical divergence | Every poll | `get_canonical_hash` with the sources' hash for the contract tip and the 11 heights below it; depth counts the tip as 1 | `warning` at depth 1 or 2 (a normal race), `critical` at depth 3 or more |
| W7 header relayer health | Every poll | The relayer account on Horizon: spendable XLM against its daily spend over 7 days, consecutive failed `submit_headers`, the fee of the last `submit_headers` against the 7-day median; and the relayer's `GET /health` when configured | `page` under 30 days of spend, at 3 failed calls, above 10 times the median, after 3 failed polls |
| W9 deposit re-verification | Every poll, on `deposit` events | Each deposit's position (`get_position`) with the sources' own decoding of its transaction: confirmed, in bitcoin-spv's canonical block at that height, an output with exactly the position's script and amount, and enough confirmations when it was credited | `critical` on any difference the sources agree on, with the position's debt; `page` for a deposit event without a position |
| W10 borrow anomaly | Every poll, on `borrow` and `deposit` events | Borrows in the last hour against the 7-day hourly median and against `max_total_borrowed`; new positions in the last hour against the 7-day hourly median; positions per depositor in 24 hours | `page` at 10 times the median and at least 1,000 USDC, at 10% of the cap (`critical` at 25%), at 10 times the median and at least 5 positions, at 3 positions; each lists the positions involved with their W9 result |

- **Byte order.** bitcoin-spv returns block hashes in internal byte order (the raw SHA256d digest); sources and explorers show them reversed. `src/stellar/spv.ts` is the only place that converts, tested against the digest of a real Signet header.
- **Tip height.** W2 takes the quorum's tip height. Without an exact quorum, and only when every configured source answered, it takes the highest height a majority report reaching, so one source a block ahead while a block propagates does not make it inconclusive. With a source missing and the others disagreeing it is inconclusive: one faulty source must never pick the height, raise it or clear a lag.
- **Stall.** The tip change is read from the chain: the ledger that last wrote bitcoin-spv's `BestTip` entry, which only a new tip writes. When the sources went ahead is the watchtower's own observation; after a restart it counts from the tip change alone, so a restart can make an alert earlier, never later.
- **Relayer health from outside.** W7 reads only public data: the relayer account on Horizon and, optionally, its `/health`. Its address is configuration and the watchtower never holds its key. Spendable XLM is the balance less the minimum reserve and selling liabilities; the spend is the fees the account paid plus the XLM it sent, averaged over 7 days, or over its whole history for a newer account (at least a day). The fee rule compares whole calls, as a call carries up to 16 headers: the header count is in the finding. Transactions are read once and kept for the window, so each poll reads only the new ones. Transactions the relayer neither sent nor paid for (anyone can pay the account) are skipped without being decoded. A poll reads at most 50 pages of 200: a first read cut short there measures the spend over the span it read, without the one-day floor, and a later poll cut short is inconclusive until it has caught up. A Horizon error is never a W7 finding: the run is inconclusive and the watchtower pages that it is blind. A transaction refused before reaching a ledger never shows on chain; W2 and the `/health` poll cover a relayer that stops that way.
- **Deposits from the sources, never a parser.** W9 checks the result of a deposit, not the verifier: whatever a verifier bug looks like, it ends as a position for a deposit that is not on Bitcoin as recorded. It takes the outputs and the confirming block from each source's own decoding (Esplora JSON, Bitcoin Core verbose RPC), so a parser bug elsewhere cannot hide itself. A Bitcoin Core source needs `txindex`: a position does not name its block.
- **Confirmations at credit time.** writz-lend counts confirmations as bitcoin-spv does, `tip - height + 1`, and requires `min_confirmations` (read from its configuration entry, which has no getter). W9 allows one block less: the block at `height + min_confirmations - 2` must be timestamped no later than the close time of the deposit's ledger. With `min_confirmations` 1 there is nothing more to check, since the transaction's block is already the contract's canonical block.
- **Deposit records.** W9 records each deposit before verifying it, so its findings stay open on later polls and across restarts until the sources agree the deposit is clean, and the event cursor moves on while verifications wait. A clean deposit is final; watching its output afterwards is a separate check. At most `WATCHTOWER_W9_VERIFY_PER_POLL` deposits are verified per poll, failed ones first: a backlog, such as a first run over a long history, is verified over several polls, and W9 is inconclusive until it is done.
- **Event archive.** Stellar RPC keeps events for a limited window. A first run can replay the archive the relayer exports (`WATCHTOWER_LEND_ARCHIVE`) and continue on RPC from its cursor. The archive is the relayer's own record and is checked only for consistency: an event it invents is caught, since a deposit without a position pages, but a deposit it leaves out is not seen, a known limit until an independent history source exists. Ledgers between the archive's cursor and the RPC window, or before the window without an archive, are recorded as a gap and alerted. An archived event has no close time: W9 reads it from Horizon.
- **Anomaly thresholds.** The W10 defaults are conservative public placeholders, not the values a deployment runs with; each is configuration. The two median rules wait for 24 hours of history, counted from the first ledger the watchtower read with close times, and stay silent before then; an empty history never alerts. A finding lists the positions involved with W9's result for each (`clean`, `failed: <reason>`, `pending`, or `not-seen` when no deposit event of it was read), verifying a pending one at once. Values that move every poll, the amounts and the median, are in the summary only.
- **Inconclusive.** W3 is inconclusive while a chain switch is pending (`get_canonical_hash` answers nothing below the tip) or when the tip moves during the comparison. W1 runs hourly, so an inconclusive W1 is retried an hour later.

## Findings and alerts

A check returns findings, each with a key, a severity (`info`, `warning`, `page`, `critical`), the values compared and the labels of the sources they came from.

- A finding alerts once, again when its severity or values change, and again every hour while it stays open.
- When a complete run no longer reports it, one resolved notice is sent and it is closed.
- An alert counts as sent only once the sink accepts it; otherwise it is retried on the next poll.
- A check that throws or lacks a quorum several polls in a row raises a `page` about the watchtower itself (`blind:<check>`).
- Alerts go to a Discord or Slack compatible webhook, and always to the structured JSON log on stdout.

## State

A SQLite file keeps the `writz-lend` event cursor, the open findings, any event gaps, the deposits W9 has recorded with their verdicts, and 8 days of borrows and deposits for W10. The cursor moves only after every check that ran has processed the events, or recorded them itself (W9 and W10), so a restart neither replays alerts nor skips events. RPC scans a bounded range of ledgers per request, so an empty page is read on until the cursor reaches the latest ledger. Stellar RPC keeps events for a limited window: ledgers older than that are recorded as a gap and alerted, never skipped silently.

## Running locally

```bash
(cd ../packages/writz-lend && bun install)
bun install
cp .env.example .env   # set the sources and the contract IDs of record
bun run start          # GET http://localhost:8080/health
```

Every variable is described in [`.env.example`](.env.example). The current contract IDs are in [`contracts/deployments/testnet.md`](../contracts/deployments/testnet.md).

`GET /health` returns the last run and result of every check, the status of each source by label, alert delivery and the event cursor. It answers 200 only when the status is `ok`, and 503 when it is `starting` (before the first poll), `stale` (no poll completed for three intervals) or `degraded` (the last alert delivery failed and none has succeeded since, or a check has been blind for `WATCHTOWER_BLIND_AFTER_RUNS` polls). It never shows a URL or a credential.

## Tests and image

```bash
bun run typecheck && bun run lint && bun run test
docker build -f watchtower/Dockerfile .   # from the repository root
```

The tests run offline, with fake sources and a fake Stellar RPC. The image is built from the repository root with its own `Dockerfile.dockerignore` (BuildKit), which keeps everything but the watchtower and the `writz-lend` bindings out of the build context.
