<p align="center">
  <a href="https://writz.xyz">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/brand/writz-lockup-white.svg">
      <img alt="Writz" src="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/brand/writz-lockup-black.svg" width="220">
    </picture>
  </a>
</p>

<h1 align="center">writz-spv-client</h1>

<p align="center">Prove a Bitcoin transaction from your Soroban contract,<br>with the Writz <code>bitcoin-spv</code> light client.</p>

<p align="center">
  <a href="https://crates.io/crates/writz-spv-client"><img alt="crates.io version" src="https://img.shields.io/crates/v/writz-spv-client"></a>
  <a href="https://docs.rs/writz-spv-client"><img alt="docs.rs" src="https://img.shields.io/docsrs/writz-spv-client"></a>
  <a href="https://github.com/WritzProtocol/writz/actions/workflows/ci.yml?query=branch%3Amain"><img alt="CI" src="https://github.com/WritzProtocol/writz/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-spv-client/LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-blue"></a>
</p>

<p align="center">
  <a href="https://docs.writz.xyz/developers/integrate">Guide</a> &nbsp;·&nbsp;
  <a href="https://docs.rs/writz-spv-client">API reference</a> &nbsp;·&nbsp;
  <a href="https://github.com/WritzProtocol/writz/tree/main/examples/spv-payment-check">Example contract</a> &nbsp;·&nbsp;
  <a href="https://www.npmjs.com/package/@writz/sdk">TypeScript SDK</a>
</p>

> **Testnet only.** `bitcoin-spv` runs on Stellar testnet and follows Bitcoin signet. It is not audited. Do not use real funds.

`bitcoin-spv` stores Bitcoin block headers on Stellar, checks their proof-of-work and difficulty, and follows the most-work chain. This crate gives your contract a typed client for it, the result and error types, and a parser that reads what a Bitcoin transaction paid. No oracle and no bridge is involved.

Signet blocks are authorised by a signature that `bitcoin-spv` does not check. For that reason only one account, run by Writz, may submit headers on testnet, and a signet proof also relies on that account.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/diagrams/spv-client-flow-dark.svg">
  <img alt="Your contract asks three questions: bitcoin-spv proves the transaction is included, find_output_value reads what it paid, and consume_outpoint records the output so it is accepted once." src="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/diagrams/spv-client-flow.svg" width="900">
</picture>

## Contents

- [Install](#install)
- [Try it](#try-it)
- [Usage](#usage)
- [What is in it](#what-is-in-it)
- [What is checked](#what-is-checked)
- [Arguments and byte order](#arguments-and-byte-order)
- [Block tree depth](#block-tree-depth)
- [Replay registry](#replay-registry)
- [Errors you will meet](#errors-you-will-meet)
- [Deployment](#deployment)
- [Security](#security)

## Install

```toml
[dependencies]
soroban-sdk = "30"
writz-spv-client = "0.2"
```

`no_std`, for `soroban-sdk` 30 and Rust 1.91 or later. Build your contract with `stellar contract build` (stellar-cli 30 or later), which `soroban-sdk` 30 requires.

## Try it

See a proof verified before you write any Rust. This is a simulation: no keys, no fees. It needs `stellar-cli`, `curl` and `jq`.

```bash
SPV=CABEI3A4JZ7BWXYA6GMMNDKNM2IIGI2X4DAQFQQYVPYJH5BIDWGPUKLX     # bitcoin-spv on testnet
READER=GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF  # the null account: nobody signs
TXID=3f6ffafb3c4bdd821ae69bbc9a4700875065e846ead5cc3b26418202f6b20f28

curl -s "https://api.testnet.writz.xyz/spv-proof/$TXID" | jq .sorobanArgs > proof.json
stellar contract invoke --id $SPV --network testnet --source-account $READER --send=no -- \
  verify_transaction \
  --block_hash "$(jq -r .block_hash proof.json)" \
  --merkle_proof "$(jq -c .merkle_proof proof.json)" \
  --tx_index "$(jq .tx_index proof.json)" \
  --raw_tx "$(jq -r .raw_tx proof.json)" \
  --min_confirmations 6
```

It returns the block height, 337360, and the confirmations. If it does not, check that the contract ID is still the one in [Deployment](#deployment).

## Usage

```rust
use writz_spv_client::{find_output_value, BitcoinSpvClient};

// `spv` is the bitcoin-spv contract ID, stored at construction.
let proof = match BitcoinSpvClient::new(&env, &spv)
    .try_verify_transaction(&block_hash, &merkle_proof, &tx_index, &raw_tx, &6)
{
    Ok(Ok(result)) => result,          // SpvVerificationResult { txid, block_hash, block_height, confirmations }
    _ => return Err(Error::ProofRejected),
};

// Inclusion is proven; what the transaction paid is your check. The script
// and the minimum come from your contract, never from the caller.
let sats = find_output_value(&raw_tx, &expected_script_pubkey).ok_or(Error::NotPaid)?;
if sats < min_sats {
    return Err(Error::AmountTooLow);
}

// verify_transaction is a pure check: accept each transaction once. Always
// record the same index, here 0. bitcoin-spv does not check that the index
// exists, so one chosen by the caller would let a payment in again.
BitcoinSpvClient::new(&env, &spv).consume_outpoint(&env.current_contract_address(), &proof.txid, &0);
```

A complete contract with tests: [`examples/spv-payment-check`](https://github.com/WritzProtocol/writz/tree/main/examples/spv-payment-check). It makes the same checks without this crate: it declares the client itself and keeps the accepted txids in its own storage.

## What is in it

| Item | What it is |
|---|---|
| `BitcoinSpvClient` | Generated by `#[contractclient]` from `BitcoinSpvInterface`: `verify_transaction`, `register_block_depth`, `get_block_depth`, `get_best_tip`, `get_tip_status`, `get_header`, `get_canonical_hash`, `get_checkpoint`, `consume_outpoint`, `is_outpoint_consumed`, each with a `try_` variant |
| `SpvVerificationResult`, `BestTip`, `TipStatus`, `HeaderEntry`, `Checkpoint`, `Namespace` | The contract's types, decoded by field name |
| `SPVError` | The contract's error codes (stable, never reassigned) |
| `find_output_value(raw_tx, script_pubkey)` | Satoshi value of the first output paying exactly that scriptPubKey, for any script type; `None` if there is none or the transaction is malformed |
| `txid(env, raw_tx)` | SHA256d of `raw_tx`, internal byte order, the same value `verify_transaction` returns |

## What is checked

`verify_transaction` proves that a transaction is in a block of the most-work chain with at least `min_confirmations` confirmations.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/diagrams/spv-client-proof-dark.svg">
  <img alt="raw_tx is hashed to the txid, the Merkle branch folds it to the Merkle root of header N, and header N is on the most-work chain between the checkpoint and the best tip." src="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/diagrams/spv-client-proof.svg" width="900">
</picture>

It does not look at the outputs. The amount, the recipient and whether you already accepted the payment are your contract's checks.

## Arguments and byte order

Get the five arguments of `verify_transaction` from the Writz relayer, `GET https://api.testnet.writz.xyz/spv-proof/:txid`, field `sorobanArgs`. They are already in internal byte order (the reverse of what explorers show) and `raw_tx` has no witness data. The returned `txid` and `block_hash` are in internal byte order too.

## Block tree depth

`merkle_proof` must be exactly as long as the block's transaction tree is deep, and `tx_index` must be below `2^merkle_proof.len()`. The light client records each block's depth once, from its coinbase: `register_block_depth(block_hash, coinbase_raw_tx, coinbase_merkle_proof)` checks that the transaction has the shape of a coinbase without witness data (one input, null previous outpoint) and that it folds to the block's Merkle root at index 0, then stores the branch length. Anyone can call it, and calling it again returns the recorded depth. Until a block's depth is recorded, `verify_transaction` returns `BlockDepthUnknown`; `get_block_depth` tells you whether it is.

The transaction at index 0 is the block's coinbase. `verify_transaction` accepts it only once the block has at least 100 confirmations, whatever `min_confirmations` is, and returns `CoinbaseImmature` before that.

## Replay registry

The light client records each Bitcoin output (`txid`, `vout`) at most once per namespace. `consume_outpoint(consumer, txid, vout)` records it in your contract's own namespace, `Namespace::Caller(your address)`, and fails with `OutpointAlreadyConsumed` if it is already there, so it can serve as your replay guard; your contract authorizes it by calling with its own address. It records the output only, so prove the transaction with `verify_transaction` first. It does not check that `vout` exists in the transaction: never take it from the caller unchecked. `is_outpoint_consumed(namespace, txid, vout)` reads any namespace, including `Namespace::Writz`, where the Writz lending pools record the deposits they credit. Entries in one namespace never block another.

## Errors you will meet

`SPVError` lists every code. These are the ones a caller of `verify_transaction` sees most:

| Error | Code | Meaning |
|---|---|---|
| `InsufficientConfirmations` | 2 | The block is shallower than `min_confirmations` |
| `MerkleProofInvalid` | 5 | Wrong `tx_index`, siblings in display order, or `raw_tx` with witness data |
| `HeaderNotFound` | 22 | The light client does not store that block: it is not synced yet, or it is older than the checkpoint |
| `NotOnBestChain` | 23 | The block is not on the most-work chain |
| `ReorgPending` | 29 | The light client is switching chains. Try again shortly |
| `BlockDepthUnknown` | 33 | Call `register_block_depth` for that block first |

## Deployment

The `bitcoin-spv` contract ID of record is in [`contracts/deployments/testnet.md`](https://github.com/WritzProtocol/writz/blob/main/contracts/deployments/testnet.md). Writz contracts are never upgraded in place: a redeploy gets a new ID, so store the ID at construction instead of hard-coding it.

## Security

Each release is published from GitHub Actions. This crate's tests check every type, error code and the parser against the `bitcoin-spv` source in the same repository.

Found a vulnerability? Report it in private through [GitHub security advisories](https://github.com/WritzProtocol/writz/security/advisories/new), never in a public issue.

## License

[Apache-2.0](https://github.com/WritzProtocol/writz/blob/main/contracts/contracts/writz-spv-client/LICENSE)
