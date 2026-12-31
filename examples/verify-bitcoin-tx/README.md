# verify-bitcoin-tx

Proves a Bitcoin signet transaction against the Writz `bitcoin-spv` contract on Stellar testnet. Read-only: it simulates the calls, so it needs no keys, no account and no fees.

```bash
bun install
bun run start                      # default signet transaction, 6 confirmations
bun run start <signet txid> [n]    # your own transaction
```

What it does:

1. Reads the light client's best Bitcoin tip (`get_best_tip`).
2. Fetches a proof from `GET https://api.testnet.writz.xyz/spv-proof/:txid`.
3. Simulates `verify_transaction` with the proof's `sorobanArgs` and prints the result.

Expected output (heights and confirmations grow over time):

```text
bitcoin-spv best tip: { "chainwork": "21579400076", "hash": "a6edbd9d...00000000", "height": 337458 }
proof for 3f6ffafb...f6b20f28: block 337360, index 5, 6 siblings
verify_transaction: {
  "block_hash": "db0112616db5542670229e540cc71df8bac935b7630ae1194967930405000000",
  "block_height": 337360,
  "confirmations": 99,
  "txid": "280fb2f6028241263bccd5ea46e865508700479abc9be61a82dd4b3cfbfa6f3f"
}
```

`txid` and `block_hash` come back in internal byte order, reversed from what explorers show.

Errors are printed as one line, for example `error: relayer 409: insufficient_confirmations ...` for a block that is too recent, `error: relayer 409: light_client_behind ...` for a block the light client has not synced yet (retry after about a minute), or `error: HostError: Error(Contract, #22)` for a block older than the light client's checkpoint at signet height 337,352. The full error table is in [Build on Writz](https://docs.writz.xyz/developers/integrate#common-errors).
