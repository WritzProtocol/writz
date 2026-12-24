# Positions on this device

`writz-lend` keeps every loan in plaintext on Stellar, keyed by its collateral
outpoint (the Bitcoin deposit txid and output index): amounts, debt, depositor, the Bitcoin key and the timelock are
all public on chain. Nothing secret lives on this device, and there is no
signature to unlock.

## Data model (`types.ts`)

`Position` is a cache of what the chain says plus what it does not answer
directly: the loan's number for this wallet (`index`) and the release this
device sent. `txid` and `vout` name the position on chain; borrow, repay and
release act on that output and never on one found by searching the
transaction. `id` is the deposit txid in display order, so this device keeps
one loan per Bitcoin transaction. Status on screen never comes from this record alone; it is
derived from `get_position` (see `lib/status`).

## Storage (`store.ts`)

`localStorage`, keyed per lending contract and owner address: **`writz.positions.<writz-lend contract id>.<address>`**. After a redeploy the list starts empty and the wallet's loans on the new contract are found again from the chain.
CRUD: `listPositions`, `getPosition`, `savePosition`, `removePosition`.
Backup: `exportPositions` / `importPositions` (versioned envelope).

## Finding positions

`writz-lend` has no owner index. `lib/flows/discover.ts` rebuilds the list
from the chain: it reads the wallet's own `deposit` calls to `writz-lend`
from Horizon's operation history, hashes each call's raw Bitcoin
transaction into the deposit txid, finds in that transaction the output
paying the script the call deposited, and confirms the position at that
outpoint with `get_position` (the depositor must be this wallet). The output
index saved with a loan always comes from that match or from the deposit
this device made, never from a search of the contract's storage. Positions
already on this device are refreshed at the output they recorded.
