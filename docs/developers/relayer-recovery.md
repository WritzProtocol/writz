# Relayer recovery

How to diagnose the relayer's `writz-lend` state, rebuild it from the chain, and start a new relayer from nothing.

**Audience:** whoever operates a relayer, including a third party running their own.

## What the relayer holds

Positions and balances live in `writz-lend`. Losing the relayer's data loses no funds, and every position stays readable on chain. The relayer keeps these things of its own:

| State | Where | What it is for |
|---|---|---|
| Event archive | `data/lend-events.db` | Every `deposit`, `borrow`, `repay`, `repay_full`, `liquidate`, `supply` and `withdraw`, kept past RPC retention |
| Repay watcher cursor | `data/watcher.db` | Its place in the event stream |
| Pending releases | `data/watcher.db` | Full repayments whose co-signed release is not on chain yet |
| Co-signer cursor and pending liquidations | `data/watcher.db` | Open liquidations whose selected transaction is not co-signed on chain yet |
| Protocol spends | `data/watcher.db` | The transaction the protocol key claimed for each collateral output, so it never publishes signatures for both a release and a liquidation |

The cursor belongs to one contract. Without one for `WRITZ_LEND_ID`, the repay watcher starts from `WRITZ_LEND_DEPLOY_LEDGER`, never from the chain tip. A lost database therefore delays a borrower's release. It does not drop it, as long as that ledger is inside RPC retention, or an exported archive covers what RPC no longer holds ([Past RPC retention](#past-rpc-retention)).

## Diagnose

Everything starts at `GET /health`:

```json
{
  "releases": { "pending": 0, "oldestPendingAt": null, "stuck": 0, "lastError": null },
  "rungCosigns": { "pending": 0, "failed": 0, "lastError": null },
  "lendEvents": { "ok": true, "lastLedger": 5517628, "lastError": null }
}
```

| What you see | What it means | What to do |
|---|---|---|
| `releases.pending` above 0, going down | Normal: releases are being published | Nothing |
| `releases.pending` above 0, `oldestPendingAt` old | Publishing keeps failing and is backing off | Read the `[repay-watcher]` log lines |
| `releases.stuck` above 0 | A release used up its 24 attempts, about 20 hours. It is kept, not dropped | See [Stuck releases](#stuck-releases) |
| `releases.lastError` set | The watcher cannot read events | If it mentions the ledger range, the cursor left RPC retention: rebuild |
| `rungCosigns.pending` above 0 | A liquidation waits for the protocol's signature. It has about 138 Bitcoin blocks to get it, then it can only be refunded | If it lasts more than a few minutes, read the `[rung-cosigner]` log lines |
| `rungCosigns.failed` above 0 | A co-signature used up its 24 attempts | See [Liquidations without a co-signature](#liquidations-without-a-co-signature) |
| `rungCosigns.lastError` set | The co-signer cannot read events | If it mentions the ledger range, see [Liquidations without a co-signature](#liquidations-without-a-co-signature) |
| `lendEvents.ok` is false | The archive stopped, on purpose, instead of skipping events | `empty archive and WRITZ_LEND_DEPLOY_LEDGER is not set`: set the variable. A malformed event: read the `[lend-events]` log line |

## Recover

Stop the relayer first. The command refuses to run while a live relayer on the same host holds the data directory.

```bash
cd relayer

# Check first. It does everything except the swap, and changes nothing.
bun run rebuild-lend-state --dry-run

# Then for real.
bun run rebuild-lend-state
```

The output is the same in both:

```
Events replayed:      8
Positions verified:   2
Suppliers verified:   2
Total scaled supply:  1500000000
Repaid in full:       0
Missing releases:     0
Verified against the chain and swapped in.
```

The result is accepted only if all of these hold:

- Every `deposit` has a position, and its status matches the replay: `repay_full` gives `Closed`, `liquidate` gives `Liquidated`, `written_off` gives `Defaulted`, otherwise `Active`.
- For each supplier, `supply` minus `withdraw` in scaled units equals `get_supply_position`.
- The sum over all suppliers equals `total_scaled_supply`.

Contract views can only be read at the current ledger, so the command reads the events again after the views. If a new event arrived, it checks again, and after five rounds it fails instead of accepting a mixed state. Run it again when the contract is quieter.

**If a check fails,** it prints the first difference, exits non-zero, and changes nothing. Do not work around it: the chain is right and the events are not.

**If it passes,** the archive is swapped in atomically, the watcher's cursor moves to the replayed position, and every `repay_full` without a release is queued. Start the relayer: the sweep publishes those releases with no manual step. Existing pending rows are kept.

## Start a new relayer

The rebuild needs public RPC access only, with no copy of anyone's database, and a source of events never has to be trusted, because the chain proves or rejects the result.

The relayer depends on two packages of this repository through `file:` paths, and Bun resolves them in place, so each needs its own install first, as the relayer's `Dockerfile` does. Without them the command stops with `Cannot find module`.

```bash
(cd bitcoin-script && bun install --frozen-lockfile && bun run build)
(cd packages/writz-lend && bun install --frozen-lockfile)
cd relayer && bun install --frozen-lockfile
export WRITZ_LEND_ID=<the current writz-lend, from contracts/deployments/testnet.md>
export WRITZ_LEND_DEPLOY_LEDGER=<its deployment ledger, from the same file>
bun run rebuild-lend-state
```

Then configure the rest of the relayer as in [Deploy targets](/developers/deploy-targets) and start it. Publishing releases needs the relayer account and the protocol signer. Rebuilding does not.

## Limits

- **RPC retention.** Testnet RPC keeps 120,960 ledgers, 7 days. The rebuild reads from `WRITZ_LEND_DEPLOY_LEDGER`, so past that window it stops with `outside RPC retention`. Rebuild from an archive file instead.
- **An archive file proves what it contains, not that nothing is missing.** The chain checks reject any event that disagrees with the contract, including a removed `supply`, `withdraw` or `repay_full` of a position the file still lists. The contract has no list of its positions, though, so a file that leaves out a position entirely, its `deposit` and everything after, passes. That position's release would not be queued. Use a file you exported yourself or one from a relayer you can name, and keep exporting on a schedule shorter than RPC retention. The borrower is never locked out: the timelock exit does not depend on the relayer.
- **After each `writz-lend` redeploy,** update `WRITZ_LEND_ID` and `WRITZ_LEND_DEPLOY_LEDGER` together, within the RPC retention window. The watcher and the archive then read the new contract from its deployment ledger, so nothing that happened on it before the change is skipped. Check that `lendEvents.lastLedger` on `/health` reaches its first event. Rows of the old contract stay in the tables, and the sweep ignores them.
- **A relayer updated from a version with a single cursor** (before 2026-12-31) reads its contract again from `WRITZ_LEND_DEPLOY_LEDGER`, because that cursor did not say which contract it followed. If that ledger is outside RPC retention, rebuild from an archive exported before the update.

### Past RPC retention

Export the archive while the relayer is healthy, on a schedule shorter than RPC retention, and keep the newest file somewhere other than the relayer's disk. The export reads the rows and the cursor in one transaction and is safe while the relayer runs:

```bash
cd relayer
WRITZ_LEND_ID=<contract> bun run export-lend-events --out lend-events.ndjson
```

The same file is served at `GET /lend-events/export`, so a relayer can also rebuild from another relayer's archive:

```bash
bun run rebuild-lend-state --source archive --file lend-events.ndjson --dry-run
bun run rebuild-lend-state --source archive --file https://<relayer>/lend-events/export
```

The file is NDJSON: a header line with the network passphrase, the contract ID, the first and last event ledger, the event count and the archive's cursor, then one event per line. The rebuild refuses it, and changes nothing, if any of these fail:

- The network and the contract are this relayer's.
- Each event ID is in order, names the event's ledger and is not past the cursor, and the event count and ledgers match the header.
- Each event's `rawXdr` decodes to exactly its `name`, `subject` and `data`, so a file whose columns were edited fails even when they look consistent.
- The file's cursor is inside RPC retention and not past the chain tip. RPC then serves every event after the file, so nothing falls between the two. A file older than that fails with `before RPC retention`: use a newer one.

It then replays the file, continues on RPC from the file's cursor, and runs the same chain checks and atomic swap as a rebuild from RPC. `WRITZ_LEND_DEPLOY_LEDGER` is not needed.

Measured on 2026-11-02 with 10,000 events, a 4.1 MB file: parsing and checking the file took 57 ms, and the replay, the swap and the checks took 120 ms with the chain stubbed (`test/lend-archive-file.bun.test.ts`). A real rebuild adds one contract read per position, per supplier and per repaid position, plus one for the total, about 6,000 reads for that file, and those dominate: their time depends on the RPC provider.

**With no archive at all,** recover the releases by hand. Positions and balances are still safe on chain.

1. List the `repay_full` events from a source with longer history: a second RPC provider, Hubble or Galexie, or an explorer for a small gap. You need each position's collateral outpoint: the txid in internal byte order, as in `topic[1]` of the event, and the `vout` field of its data.
2. Queue them. `handleRepayFull` is idempotent, so a position that already has its release is harmless, and the sweep does the rest.

```bash
bun -e '
import { openReleaseStore, watcherDbPath } from "./src/repay-watcher/release-store.js";
import { cursorForLedger } from "./src/rpc-cursor.js";
const repaid = [{ txid: "<hex>", vout: <output index> }];
openReleaseStore(watcherDbPath()).recordBatch(process.env.WRITZ_LEND_ID, repaid, cursorForLedger(<current ledger>), Date.now());
'
```

3. Start the relayer and confirm `get_release_psbt` returns a value for each one.

Never write ad-hoc PSBT signing for this. `handleRepayFull` also checks the position's script against the protocol key and against the output named, and refuses to co-sign on a mismatch. A row whose `vout` is `-1` names no output (it was recorded before positions were keyed by the collateral outpoint) and is never co-signed: its `last_error` says so. The table holds one row per collateral outpoint, so two outputs of one transaction are released independently.

## Stuck releases

A stuck row has used its attempts. The usual cause is a deterministic failure, such as the script mismatch above after a protocol key change. Read the error in the `pending_releases` table:

```bash
sqlite3 data/watcher.db "SELECT txid, vout, attempts, last_error FROM pending_releases WHERE attempts >= 24;"
```

Fix the cause, then let it retry:

```bash
sqlite3 data/watcher.db "UPDATE pending_releases SET attempts = 0, next_attempt = 0 WHERE attempts >= 24;"
```

The borrower is not locked out meanwhile: the timelock exit does not depend on the relayer.

## Liquidations without a co-signature

When a liquidation opens, the relayer signs the transaction `writz-lend` selected and publishes the signature. It refuses, and retries with backoff, when any check fails. Read the reason:

```bash
sqlite3 data/watcher.db "SELECT txid, vout, rung, attempts, last_error FROM pending_rungs;"
```

- **Too close to the refund deadline.** From six blocks before the escrow's `deadline_height` nothing is signed, because a signature is public once submitted and could spend the collateral of a refunded loan. Let the liquidation be refunded. The row goes away with the `liquidation_refunded` event.
- **The protocol already signed another transaction for the output.** The first signature was sent to an RPC server, so it may be public and the relayer does not sign a conflicting transaction, even if the first was never accepted. Do not delete the row in `protocol_spends`. This also blocks the release of a loan that was refunded and then repaid; the borrower keeps the timelock exit. A liquidation signature that never left the relayer blocks nothing, and a release can be retried with another `RELEASE_FEE_SAT`.
- **Anything else,** such as an unreachable Esplora: fix the cause and let it retry with `UPDATE pending_rungs SET attempts = 0, next_attempt = 0;`.

If the database is lost, so is `protocol_spends`, the relayer's record of what it signed. `writz-lend` still refuses a release while a liquidation is open, but the relayer no longer knows about a co-signature it sent for a liquidation that was later refunded. Restore that table from a backup if you have one.

The co-signer has its own cursor and starts from `WRITZ_LEND_DEPLOY_LEDGER` without one. `rebuild-lend-state` does not restore it. If the database is lost and that ledger is outside RPC retention, set the cursor to the current ledger and queue the open liquidations by hand: those whose `get_escrow` is `Open` and `is_rung_cosigned` is false, with the escrow's `rung`. Queue them with the txid in internal byte order. The relayer checks each one against the contract before it signs.

```bash
bun -e '
import { openRungStore } from "./src/rung-cosigner/rung-store.js";
import { watcherDbPath } from "./src/repay-watcher/release-store.js";
import { cursorForLedger } from "./src/rpc-cursor.js";
const open = [{ name: "liquidation_opened", txid: "<hex>", vout: <output index>, rung: <rung> }];
openRungStore(watcherDbPath()).recordBatch(process.env.WRITZ_LEND_ID, open, cursorForLedger(<current ledger>), Date.now());
'
```

## Reference

| Command | What it does |
|---|---|
| `bun run rebuild-lend-state` | Rebuilds, verifies and swaps in |
| `bun run rebuild-lend-state --dry-run` | The same, with no change |
| `bun run rebuild-lend-state --source archive --file <path-or-url>` | Starts from an archive file, then continues on RPC |
| `bun run export-lend-events --out <file>` | Writes the archive as an NDJSON file |
| `GET /lend-events/export` | The same file over HTTP, 6 requests per hour per address |

| Variable | Default | Used for |
|---|---|---|
| `WRITZ_LEND_ID` | none | The contract |
| `WRITZ_LEND_DEPLOY_LEDGER` | none | Where the archive, the watcher and a rebuild from RPC start |
| `LEND_EVENTS_POLL_INTERVAL_MS` | `30000` | How often the archive polls |
| `REPAY_WATCHER_POLL_INTERVAL_MS` | `30000` | How often the repay watcher and the co-signer poll and sweep |
| `LEND_EVENTS_SQLITE_PATH` | `data/lend-events.db` | The archive |
| `WATCHER_SQLITE_PATH` | `data/watcher.db` | The cursors, pending releases, pending co-signatures and protocol spends |
| `STELLAR_RPC_URL` | testnet | RPC endpoint |
| `STELLAR_NETWORK_PASSPHRASE` | testnet | Network |
