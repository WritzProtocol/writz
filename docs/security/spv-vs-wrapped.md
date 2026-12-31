---
title: "SPV vs Wrapped Bitcoin"
description: "Where an SPV light client differs from wrapped Bitcoin and bridges, and where it shares their risks."
---

**Wrapped Bitcoin, bridges and SPV: what actually differs.**

Writz never wraps Bitcoin: no token anyone can hold, trade or redeem stands for it. Your BTC stays on Bitcoin, in a script that only your key can spend alone after the time-lock, and Stellar learns about it through an SPV light client: a Soroban contract (`bitcoin-spv`) that checks Bitcoin block headers and Merkle proofs. People sometimes ask whether an SPV light client is "just another bridge". It is not, but it is not free of trust either. The tables below say exactly where the difference lies.

Items marked **planned** are not built yet. They stay marked until they ship. The mechanisms that are live today are described in the [Security Model](/security/security-model) and in [How SPV Verification Works](/how-it-works/spv-verification).

---

## Who holds the Bitcoin, and who can move it

| | Custodial wrapped BTC | Multisig or federated bridge | Bitcoin staking with slashing | Writz (SPV light client) |
|---|---|---|---|---|
| Where the BTC sits | With a custodian | In an address controlled by a group of signers | In the staker's own script | In the user's own script, one output per position |
| Who can move it | The custodian | Any quorum of the signers | Only the script's paths; slashing needs proof of misbehaviour | Only the script's paths: user and protocol together, or the user alone after the time-lock |
| Can the operator take the BTC | Yes | Yes, with a quorum | No | No |
| Is there a pooled reserve to steal | Yes | Yes | No | No |
| What represents the BTC on the other chain | A token, transferable | A token, transferable | A staking position | A loan position. Through a lending-market adapter (designed), a Writz Vault Unit: not transferable, not redeemable, burned on release |
| If the operator disappears | Token holders hold an unbacked claim | Token holders hold an unbacked claim | The staker unbonds through the script | The user spends the time-lock path with their own key |

## Babylon Trustless Bitcoin Vaults

Babylon's [Trustless Bitcoin Vaults](https://babylonlabs.io/trustless-bitcoin-vaults) also keep BTC on Bitcoin, and in November 2026 Aave governance approved them as collateral for Aave V4. They are the closest design to Writz Lend. Both refuse custody and bridges; they differ in which chain checks the other, and in who else takes part. As of 2026-11-14 the vaults run on a public testnet, and so does Writz.

| | Babylon Trustless Bitcoin Vaults | Writz |
|---|---|---|
| Where the BTC sits | A Taproot output; every release path is signed at vault creation, before any BTC moves into it | A P2WSH output with two paths: user and protocol together, or the user alone after the time-lock |
| Which chain checks the other | Bitcoin checks a zero-knowledge proof of the lending chain's state, through pre-committed garbled circuits (Babylon's BABE construction) and a challenge window | Stellar checks Bitcoin, through a light client contract on the lending chain |
| Who else takes part | A vault provider, app keepers, a closed set of challengers ("not planned to open up to permissionless participation") and a security council that can block a payout but cannot direct BTC | One protocol co-signing key (2-of-3 **planned**), a relayer that submits headers, a keeper that liquidates |
| What represents the BTC on the lending chain | A collateral record on the lending chain, tied to one application | A loan position; no token |
| Default | Settled on Bitcoin: after a claim and a challenge window of about three days, a pre-signed payout path releases the BTC | Today no BTC moves in a liquidation; settlement on Bitcoin through transactions the borrower pre-signs at deposit is **planned** before mainnet |
| If the operator disappears | The depositor can claim or refund through their own paths | The user spends the time-lock path with their own key |

Sources: Babylon's [safety and trust assumptions](https://docs.babylonlabs.io/trustless-bitcoin-vault/start-here/safety-and-trust-assumptions/) and [protocol architecture](https://docs.babylonlabs.io/trustless-bitcoin-vault/technical-details/protocol-architecture/), read 2026-11-14. Babylon's Bitcoin staking, a different product that locks BTC to secure proof-of-stake chains, is the "Bitcoin staking with slashing" column of the first table.

## Trust assumptions

| Assumption | Custodial wrapped BTC | Multisig or federated bridge | Writz (SPV light client) |
|---|---|---|---|
| Honest custodian or signers | Required | Required (k of n) | Not required for custody |
| Bitcoin proof of work | Not used | Not used | Required: headers must carry real work, and the most-work chain wins |
| Data delivery | The custodian attests | Signers watch Bitcoin | At least one honest relayer submits headers in time. Relayers cannot forge mainnet headers, only delay them |
| Verifier code is correct | Minting logic | Bridge verifier (where Wormhole and Nomad failed) | Light client: headers, difficulty, chainwork, Merkle proofs. Open source, with no upgrade entry point, tested against the real genesis header and synthetic chains, and run against Bitcoin signet on testnet |
| Starting point | None | None | A checkpoint block, set once and never changed afterwards, publicly checkable against any Bitcoin node |
| Price oracle | For lending use | For lending use | For lending use (the same as any lending protocol) |

On testnet the light client follows Bitcoin signet. Signet blocks are authenticated by a block signature the contract does not check, and signet proof of work is cheap, so on testnet header submission is restricted to the Writz relayer. The proof-of-work argument on this page applies to Bitcoin mainnet.

## What happens when each part fails

| Failure | Custodial wrapped BTC | Multisig or federated bridge | Writz (SPV light client) |
|---|---|---|---|
| Keys stolen | All reserves at risk | All reserves at risk once a quorum is stolen | No key can spend a user's script alone. The protocol co-signing key can only refuse to co-sign, and the user still exits after the time-lock |
| Verifier bug | Unbacked tokens minted, redeemable for real BTC | Unbacked tokens minted, redeemable for real BTC | Collateral that does not exist could be credited, so lenders' USDC is at risk, bounded by the global borrow cap (a per-borrower cap is planned). Users' BTC is not touched |
| Relayers stop | Not applicable | Peg-ins and peg-outs stop | The light client's view of Bitcoin stops advancing. Once its tip header is more than six hours old, borrows and liquidations fail until it catches up. Existing BTC stays where it is |
| Deep Bitcoin reorg | The custodian absorbs or socialises it | The bridge may have minted against reorged deposits | A deposit confirmed by fewer blocks than the reorg could be undone. Writz plans 6 confirmations on mainnet; the deepest mainnet reorgs on record are from 2010 and 2013 |
| Operator shuts down | Redemption depends on the custodian | Redemption depends on the signers | Users recover their BTC with their own key after the time-lock |

## Where SPV really does share risk with a bridge

| Shared risk | Why | How Writz addresses it |
|---|---|---|
| Verification code can have bugs | A light client is code that decides what counts as a confirmed Bitcoin payment | A small, open-source verifier with no upgrade path, so code cannot be swapped under users (a fix ships as a new deployment). Planned: an independent audit before mainnet, and hardening of proof-depth binding |
| Someone must deliver data | Headers have to be submitted to Stellar | Borrows are refused on chain once the light client's tip is too old. An independent watchtower that compares the on-chain tip with several Bitcoin sources and can pause new loans is built, not yet running (see the last table). Planned: permissionless submission on mainnet and several independent relayers |
| Privileged roles | Whoever configures the verifier is trusted for what that role can do | No role can rewrite stored headers or the checkpoint once it is set. The admin can still choose who may submit headers, and the lending contract's admin can point it at a different verifier or price source, change the keeper and the relayer, or pause new loans. Planned: these admin accounts move to a 2-of-3 multisig before mainnet |
| Starting point | The checkpoint is trusted once | It is public, and anyone can compare it with a Bitcoin node |

## What it costs to attack each model

| Model | To forge a deposit or mint | Notes |
|---|---|---|
| Custodial wrapped BTC | Compromise or coerce one custodian | One organisation |
| Multisig or federated bridge | Compromise k of n signers, or find a verifier bug | Ronin: 5 of 9 keys. Harmony Horizon: two keys |
| Writz (SPV light client), relayers live | Out-mine the Bitcoin network | Majority hash power |
| Writz (SPV light client), relayers stalled, mainnet with open submission | Mine the required confirmations privately at full difficulty | About six blocks of mainnet work, at least 18.75 BTC in forgone block subsidy (3.125 BTC per block) plus fees. This is why new loans stop when the light client falls behind, and why exposure caps stay far below that figure |

## Track record

| System | Model | What happened |
|---|---|---|
| [Ronin bridge, 2022](https://home.treasury.gov/news/press-releases/jy0768) | Multisig of validators | About 625M USD taken with 5 of 9 validator keys |
| [Wormhole, 2022](https://kudelskisecurity.com/research/quick-analysis-of-the-wormhole-attack) | Guardian signatures | 120,000 wETH minted through a signature-verification bypass |
| [Nomad, 2022](https://immunefi.com/blog/bug-fix-reviews/hack-analysis-nomad-bridge-august-2022/) | Optimistic verifier | About 190M USD after an upgrade made every message valid |
| [Harmony Horizon, 2022](https://securityaffairs.com/141266/apt/harmony-horizon-bridge-lazarus-apt.html) | Multisig | About 100M USD after two multisig keys were compromised |
| [Multichain, 2023](https://www.dlnews.com/articles/defi/multichain-halts-use-of-crypto-bridge-saying-ceo-arrested/) | MPC custody | About 125M USD moved out; operational control of the keys sat with one person |
| [WBTC, 2024](https://bitgo.com/resources/blog/bitgo-to-move-wbtc-to-multi-jurisdictional-custody-to-accelerate-global/) | Custodian | Custody moved to a new joint venture; several integrators reduced or ended exposure |
| [BTC Relay, 2016](https://github.com/ethereum/btcrelay) | SPV relay on Ethereum | No forgery on record; depended on volunteers paid per header to keep relaying |
| [tBTC v1, 2020](https://blog.keep.network/details-of-the-tbtc-deposit-pause-on-may-18-2020/) | SPV relay plus bonded signers | Paused three days after launch for a redemption bug, not an SPV forgery; users' BTC was not at risk |

Figures are as reported by the linked post-mortems, announcements and press coverage.

## How Writz keeps the light client honest

| Layer | Status | What it does |
|---|---|---|
| Proof of work, difficulty and chainwork checks on every header | Live | Rejects headers without the required work and follows the most-work chain |
| Merkle proof against a stored header, 64-byte transaction refusal | Live | A transaction is accepted only if it is in a block the light client already accepted |
| Confirmation depth | Live, set per deployment | 6 confirmations planned on mainnet |
| Exposure caps | Global cap live, per-borrower cap planned | Bound what any verification failure could cost lenders |
| Proof-depth binding | Built, on testnet since 2026-12-30 | Binds a Merkle branch to the transaction index and the block's recorded tree depth |
| Median-time-past | Built, on testnet since 2026-11-19 | Rejects a header not later than the median time of the 11 blocks before it, from the 11th block after the checkpoint |
| On-chain freshness rule | Live | Borrows and liquidations are refused when the light client's tip header is older than six hours (admin-set, 1 to 48 hours) |
| Multiple relayers, permissionless submission | Planned for mainnet | Any honest relayer keeps the light client live |
| Independent monitor with automatic pause of new loans | Built, not yet running | A separate service, sharing no code with the relayer or the verifier, checks the light client against a quorum of independent Bitcoin sources (checkpoint, tip lag, canonical chain, chainwork, reorgs, relayer health, configuration changes), re-verifies every credited deposit on Bitcoin, watches each loan's collateral until it is released, and flags borrow anomalies. On a critical finding it can pause new deposits, borrows and USDC supply through a guardian role that can do nothing else; only the admin unpauses. The testnet instance has the role but no guardian set. Procedures: [Watchtower runbook](/architecture/watchtower-runbook) |

---

**Next:** [Audits →](/security/audits)
