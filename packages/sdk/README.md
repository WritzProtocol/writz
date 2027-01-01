<p align="center">
  <a href="https://writz.xyz">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/brand/writz-lockup-white.svg">
      <img alt="Writz" src="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/brand/writz-lockup-black.svg" width="220">
    </picture>
  </a>
</p>

<h1 align="center">@writz/sdk</h1>

<p align="center">Verify Bitcoin transactions on Stellar and lend in the Writz pool,<br>from the browser, Node or Bun.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@writz/sdk"><img alt="npm version" src="https://img.shields.io/npm/v/@writz/sdk"></a>
  <a href="https://github.com/WritzProtocol/writz/actions/workflows/ci.yml?query=branch%3Amain"><img alt="CI" src="https://github.com/WritzProtocol/writz/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/WritzProtocol/writz/blob/main/packages/sdk/LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-blue"></a>
</p>

<p align="center">
  <a href="https://docs.writz.xyz/developers/integrate">Documentation</a> &nbsp;·&nbsp;
  <a href="https://docs.writz.xyz/developers/for-ai-agents">For AI agents</a> &nbsp;·&nbsp;
  <a href="https://crates.io/crates/writz-spv-client">Rust crate</a> &nbsp;·&nbsp;
  <a href="https://discord.gg/zDa4xRN9Xe">Discord</a>
</p>

> **Testnet only.** The SDK targets Stellar testnet and Bitcoin signet. The contracts are not audited. Do not use real funds.

## What it does

- **Bitcoin verification.** Fetches an SPV proof for a signet transaction from the Writz relayer and checks it against `bitcoin-spv`, a Bitcoin light client that runs as a Stellar contract.
- **Lending.** Builds the transactions that supply USDC to the `writz-lend` pool and withdraw it, and reads balances, rates, pool state and loans.
- **Network preset.** Contract IDs, RPC, passphrase and relayer URL for Stellar testnet, generated from the Writz deployment record.
- **Typed errors.** Relayer codes with `Retry-After` handling, and contract errors by name.

Use it when your app needs to know that a signet transaction is confirmed, or wants to offer lending in the testnet pool. It does not verify Bitcoin mainnet transactions, build Bitcoin transactions, or borrow and repay: borrowing is in the [testnet app](https://testnet.writz.xyz).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/diagrams/sdk-overview-dark.svg">
  <img alt="Your app calls @writz/sdk, which asks the Writz relayer for SPV proofs and calls the bitcoin-spv and writz-lend contracts on Stellar testnet. The wallet of the user signs every write." src="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/diagrams/sdk-overview.svg" width="900">
</picture>

## Contents

- [Install](#install)
- [Verify a Bitcoin transaction](#verify-a-bitcoin-transaction)
- [Lend in Writz Lend](#lend-in-writz-lend)
- [API](#api)
- [Errors](#errors)
- [Configuration](#configuration)
- [Upgrading from 0.2](#upgrading-from-02)
- [Security](#security)
- [Links](#links)

## Install

```bash
npm install @writz/sdk     # or: bun add @writz/sdk
```

ESM only, with TypeScript types. Node 22 or later, Bun, and modern browsers.

## Verify a Bitcoin transaction

```ts
// verify.mjs, run with: node verify.mjs
import { createWritzClient } from "@writz/sdk";

const writz = createWritzClient(); // Stellar testnet, Bitcoin signet

// A signet txid as explorers show it. Read-only: no keys, no fees.
const { proof, result } = await writz.verifyBitcoinTx(
  "3f6ffafb3c4bdd821ae69bbc9a4700875065e846ead5cc3b26418202f6b20f28",
);
console.log(result.blockHeight, result.confirmations); // 337360, and how deep it is now
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/diagrams/sdk-verify-dark.svg">
  <img alt="Six steps: the app passes a txid, the SDK gets the proof from the relayer, simulates verify_transaction on bitcoin-spv and returns the block height and confirmations." src="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/diagrams/sdk-verify.svg" width="900">
</picture>

`verifyBitcoinTx` asks the relayer for the proof (`GET /spv-proof/:txid`) and simulates `bitcoin-spv.verify_transaction` with it. It throws if the proof is for another transaction. The same steps by hand, with error handling:

```ts
import { createWritzClient, ContractError, RelayerError } from "@writz/sdk";

const writz = createWritzClient();
try {
  const proof = await writz.relayer.getSpvProof(txid, { confirmations: 6 });
  const result = await writz.spv.verifyTransaction(proof.sorobanArgs);
  if (result.txidDisplay !== txid) throw new Error("proof of another transaction");
  // result.txid and result.blockHash are internal byte order; result.txidDisplay is the explorer form.
} catch (err) {
  if (err instanceof RelayerError) err.code;      // "tx_not_found", "light_client_behind", "rate_limited", ...
  if (err instanceof ContractError) err.errorName; // "HeaderNotFound", "InsufficientConfirmations", ...
}
```

`verifyTransaction` proves inclusion and depth only. What the transaction paid, and to whom, is your check: parse `proof.rawTxNoWitness`, or do it on chain with the Rust crate [`writz-spv-client`](https://crates.io/crates/writz-spv-client). Store the txids you accept; the contract verifies the same transaction for anyone.

## Lend in Writz Lend

Lenders supply USDC to the `writz-lend` pool. Borrowers lock BTC on Bitcoin and borrow that USDC against it; the interest they pay accrues to lenders at the supply rate. Lenders can lose money: if a loan is written off, what the protocol reserve does not cover lowers every lender's balance.

```ts
const rateBp = await writz.lend.getSupplyRateBp(); // annual and variable, in basis points (500 is 5%)

const supply = await writz.lend.buildSupplyUsdc(address, 10_000_000n); // 1 USDC, 7 decimals
const { signedTxXdr } = await wallet.signTransaction(supply, {         // Freighter, Stellar Wallets Kit, ...
  networkPassphrase: writz.network.networkPassphrase,
});
await writz.submit(signedTxXdr);

const balance = await writz.lend.getSupplyBalance(address); // supplied USDC plus accrued interest, in stroops
const withdraw = await writz.lend.buildWithdrawSupply(address, 5_000_000n); // 0.5 USDC back; sign and submit it the same way
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/diagrams/sdk-lend-dark.svg">
  <img alt="The SDK builds and simulates a supply transaction, the wallet of the user signs it, and the SDK sends it and waits for it to land." src="https://raw.githubusercontent.com/WritzProtocol/writz/main/docs/diagrams/sdk-lend.svg" width="900">
</picture>

The SDK never signs. Writes come back as simulated and assembled transactions (base64 XDR) for the user's wallet, and `writz.submit` sends the signed one and waits for it to land. The rate is 0 while nothing is borrowed.

The supplier needs testnet XLM for fees, a trustline to the test USDC (issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`) and a balance, free from [faucet.circle.com](https://faucet.circle.com) on Stellar testnet. Without the trustline `buildSupplyUsdc` fails with code 13, shown as `InsufficientSupply`: that code comes from the token contract.

## API

`createWritzClient()` returns `verifyBitcoinTx`, `submit` and three clients that share one RPC server. Hashes are hex in internal byte order unless noted, and USDC amounts are `bigint` with 7 decimals (`10_000_000n` is 1 USDC).

**`relayer`**, proofs over HTTP

| Method | Returns |
|---|---|
| `getSpvProof(txid, { confirmations })` | The proof of a signet transaction. `txid` is in the order explorers show; `confirmations` goes from 1 to 20, 6 by default |

**`spv`**, the `bitcoin-spv` light client

| Method | Returns |
|---|---|
| `verifyTransaction(args, minConfirmations?)` | Block height and confirmations of a proven transaction. Simulated, so free |
| `buildVerifyTransaction(source, args)` | The same call as an unsigned transaction, for a verification that has to be on chain |
| `getBestTip()` | Tip of the most-work chain |
| `getTipStatus()` | How fresh that tip is, by its Bitcoin header time and by the ledger time it last changed |
| `getCheckpoint()` | The trust root. Only blocks after it can be proven |
| `getHeader(blockHash)` | A stored header, or `null` |
| `getCanonicalHash(height)` | The block hash at a height on the most-work chain, or `null` |

**`lend`**, the `writz-lend` pool

| Method | Returns |
|---|---|
| `buildSupplyUsdc(supplier, amount)` | Unsigned transaction that lends USDC to the pool |
| `buildWithdrawSupply(supplier, amount)` | Unsigned transaction that withdraws it |
| `getProtocolState()` | Total supply (scaled) and supply index, total borrowed, debt being liquidated, reserve, borrow index |
| `getSupplyRateBp()`, `getBorrowRateBp()` | Annual rates in basis points |
| `getSupplyBalance(lender)` | A lender's USDC including accrued interest |
| `getPosition({ txid, vout })` | A loan by its collateral outpoint (the BTC deposit txid in internal byte order and the output index), or `null`. An active loan's debt includes the interest accrued to the current ledger |
| `getHealthRatioBp({ txid, vout })` | Collateral to debt, interest included, in basis points (liquidation below 12000, or at any ratio from the loan's maturity) |

`getPosition` and `getHealthRatioBp` name a position by its collateral outpoint, as `writz-lend` does on testnet since 2026-12-30.

## Errors

Relayer and contract failures extend `WritzError`. Invalid arguments throw `TypeError` or `RangeError`. An account that does not exist, or a transaction that is rejected or fails on chain, throws a plain `Error`.

| Class | When | What it carries |
|---|---|---|
| `RelayerError` | The relayer answered with an error or could not be reached | `code`, `status`, `retryAfterSeconds` |
| `ContractError` | A contract refused the call | `contract`, `method`, `code` and `errorName`, named from `SPV_ERRORS` or `WRITZ_LEND_ERRORS` |

The relayer client retries a 409 `light_client_behind`, a 429 and a 503 after the wait the relayer asks for (`retryAfterSeconds` or `Retry-After`), up to `maxRetries` times (default 2, `0` turns it off), and never waits longer than `maxRetryWaitSeconds` (default 120). Every other error is thrown at once.

## Configuration

```ts
import { BitcoinSpvClient, RelayerClient, WritzLendClient, testnet } from "@writz/sdk";

const spv = new BitcoinSpvClient({ network: testnet, rpcUrl: "https://your-rpc.example" });
const lend = new WritzLendClient({ network: testnet });
const relayer = new RelayerClient({ network: testnet, maxRetries: 0 });
```

`testnet` holds the contract IDs of record. Writz contracts are never upgraded in place: a redeploy gets a new ID and a new release of this package. The record is [`contracts/deployments/testnet.md`](https://github.com/WritzProtocol/writz/blob/main/contracts/deployments/testnet.md), also as [`testnet.json`](https://github.com/WritzProtocol/writz/blob/main/contracts/deployments/testnet.json).

## Upgrading from 0.2

0.3.0 follows the testnet contracts deployed on 2026-12-30; 0.2.0 still points at the ones they replaced.

- `getPosition(txid)` and `getHealthRatioBp(txid)` now take `{ txid, vout }`.
- `Position` gains `collateralVout` and `maturityHeight`, and `PositionStatus` gains `Liquidating` and `Defaulted`.
- `ProtocolState` loses `lastKeeperHeartbeat`, which the contract no longer has, and gains `unabsorbedLoss`, `recoveryIndex` and `totalPendingLiquidation`.
- `getTipStatus()` is new: how fresh the light client's tip is.

## Security

- The SDK never asks for, holds or sends a private key. Your user's wallet signs.
- The contract checks each proof against the headers it stores, and `verifyBitcoinTx` checks that the proof is for the transaction you asked for, so a wrong answer from the relayer is rejected. The relayer can refuse to answer.
- On signet, blocks are authorised by a signature that `bitcoin-spv` does not check, so only the relayer's account may submit headers. A verification on testnet also relies on that account.
- The RPC server you configure is trusted to report the simulation honestly.
- Releases are published from GitHub Actions with [npm provenance](https://docs.npmjs.com/generating-provenance-statements), which links each version to its source commit.

Found a vulnerability? Report it in private through [GitHub security advisories](https://github.com/WritzProtocol/writz/security/advisories/new), never in a public issue.

## Links

- [Build on Writz](https://docs.writz.xyz/developers/integrate), the integration guide
- [`verify-bitcoin-tx`](https://github.com/WritzProtocol/writz/tree/main/examples/verify-bitcoin-tx), the same verification without this package, using only `@stellar/stellar-sdk`
- [`writz-spv-client`](https://crates.io/crates/writz-spv-client), the same verification from a Soroban contract
- [Source](https://github.com/WritzProtocol/writz/tree/main/packages/sdk) and [issues](https://github.com/WritzProtocol/writz/issues)

## License

[Apache-2.0](https://github.com/WritzProtocol/writz/blob/main/packages/sdk/LICENSE)
