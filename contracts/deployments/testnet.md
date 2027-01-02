# Writz Protocol - Testnet Deployments

**Network:** Soroban Testnet (`Test SDF Network ; September 2015`)
**Soroban RPC:** `https://soroban-testnet.stellar.org`
**Relayer:** `https://api.testnet.writz.xyz`
**Machine-readable:** `testnet.json` and the `@writz/sdk` network preset are generated from this file by `scripts/sync-deployments.mjs`; record a redeploy here first.
**Deployer:** `writz-deployer`

---

> **`zk-verifier` and `commitment-tree` were retired on 2026-11-02 and are not part of Writz.** Their code left this repository. The entries below that mention them are the historical record of past deployments; nothing in the app or the relayer calls them.

## TTL of the live contracts

The live `bitcoin-spv` `CABEI3A4…` and `writz-lend` `CCCWOS3D…`, deployed on 2026-12-30, and the pair they replaced (2026-11-19) carry #422 and #424: every call that reads their configuration extends the contract instance and its wasm code entry once less than 30 days remain, so activity keeps them live without a manual extension. Persistent data entries (positions, pool records, headers) keep their own windows from [Storage TTL parameters](#storage-ttl-parameters).

The superseded `writz-lend` `CD3BRE32…` and `bitcoin-spv` `CBX23YKC…` predate that change. On 2026-11-09 their instance and wasm entries were extended to about 2027-01-31 (about ledger 7,066,000) with `scripts/deploy/extend_ttl.mjs`; on 2026-11-14 the RPC reported them live until ledgers 7,065,999 to 7,066,013. `CD3BRE32…` still holds open loans and supply, so it is kept live while those positions can be repaid or reclaimed.

## USDT0 testnet token

No official USDT0 exists on any testnet. The app's swap to USDT0 uses the USDT0 testnet token (Writz-deployed LayerZero OFT), which also moves between Stellar testnet and Arbitrum Sepolia over LayerZero V2, the way USDT0 runs on Stellar mainnet. It has no value and is never called USDT0 alone. Its code, build, every transaction and how to send it live in [WritzProtocol/usdt0-stellar-testnet](https://github.com/WritzProtocol/usdt0-stellar-testnet) ([`deployments/testnet.md`](https://github.com/WritzProtocol/usdt0-stellar-testnet/blob/main/deployments/testnet.md)).

| Field | Value |
|---|---|
| Classic asset | `USDT0:GCZS6UMPQDE5QVDFCJWRKLM3NR77IT7KSGEH3THSZNTWOH53E66KZ2CC` (issuer locked) |
| SAC (the token the app swaps into) | `CBBUGWDNLXMEFRECTRWUE2AV7VISS5ICC5OKPKY3B4ZEYXSQE2LTVKN6` |
| LayerZero OFT on Stellar testnet (EID 40600) | `CDQLOSDFZKRZLHYHDGOPBNF2EW6ZW3YVOPROH2CVNMNEVR3CLWRDVFCC` |
| SAC admin (LayerZero SAC Manager) | `CADASTNHPST6XBYXR5A5Y56BSOHLEC3TXO355EMCUAF54QGELAY3H2TO` |
| Peer on Arbitrum Sepolia (EID 40231) | `0x21a5553a83655d024361E510f32Da165bDd7758D` |
| Soroswap pool | Circle USDC / USDT0 testnet token |

## `bitcoin-spv` and `writz-lend` redeploy (2026-12-30)

Both protocol contracts redeployed together, built at `e64a673` (#579) with `stellar contract build --locked` (stellar-cli 30.1.0) and deployed by `writz-deployer`, with the testnet storage windows from [Storage TTL parameters](#storage-ttl-parameters). The reason is the position key: since #567 the app and the relayer address a position by its Bitcoin outpoint, and the 2026-11-19 `writz-lend` addressed it by txid. `e64a673` is the last commit before a deposit has to carry the pre-signed liquidation transactions (#581), which the app does not sign yet (#512); another redeploy follows when it does (#522). They carry:

- `writz-lend`: positions keyed by outpoint (#567), maturity fixed at deposit (#569) and liquidation from maturity (#571) by the registered keeper only (#572), the keeper's Bitcoin output script (#568), write-off of defaulted positions (#555, #562), the guardian role (#543) and an event from every admin setter (#548).
- `bitcoin-spv`: the replay registry keyed by outpoint (#553), proofs bound to the block's tree depth (#539), immature coinbases refused (#540), and the ledger time of the last tip change (#542). There is no consumer allowlist any more, so no consumer is registered.

The protocol key and the relayer account are new. The checkpoint is the first block above the tip the previous `bitcoin-spv` had when the older pools were paused, so no block proven there can be proven here.

The six earlier `writz-lend` pools were paused before the deployment and stay paused: repayment and withdrawal still work on them, deposits and borrowing do not. The relayer no longer co-signs releases for their positions, and each depositor keeps the timelock exit. Pause transactions: `CBI4AGUL…` [`c1f945526b…`](https://stellar.expert/explorer/testnet/tx/c1f945526bf3a9660ca8d93ba0793783b14105b7da35103b0fa1f6a781a36c29), `CD3BRE32…` [`ec773efa97…`](https://stellar.expert/explorer/testnet/tx/ec773efa97bbd2224b064c696ec4910fbd5b8c5e42e0c13ccee247f9207fa972), `CC7XGEWA…` [`029b5a9dcd…`](https://stellar.expert/explorer/testnet/tx/029b5a9dcd42866efeb9dc378960cc43ebc2db96312ef661e8a6af80899b6957), `CDKXFBHU…` [`4a59825e84…`](https://stellar.expert/explorer/testnet/tx/4a59825e8463d6788000b42b0e3ad543a6f3ea7a5e889aed5534b07089e5bbda), `CABF7VK7…` [`13f22492f9…`](https://stellar.expert/explorer/testnet/tx/13f22492f9bc326d478455ae1852ff17e6a033a5334c40af6737ee2e85893c4e), `CCMSOCBV…` [`6ea43ca175…`](https://stellar.expert/explorer/testnet/tx/6ea43ca1758d879c16297ed8e289c0cbe97de9872470de58060d47e131d5f287).

The relayer has run on these contracts since 2026-12-30 17:47 UTC, with `WRITZ_LEND_DEPLOY_LEDGER=6515262` and `SPV_SYNC_FROM_HEIGHT=337352`. It brought `bitcoin-spv` from the checkpoint to the signet tip, block 337,455, in 8 transactions by 17:49 UTC. The testnet app takes the new contract IDs and protocol key with its first build after this record.

### bitcoin-spv

| Field | Value |
|---|---|
| **Contract ID** | `CABEI3A4JZ7BWXYA6GMMNDKNM2IIGI2X4DAQFQQYVPYJH5BIDWGPUKLX` |
| wasm sha256 | `4f02273c43476917c49199e67f6b4f56a651fecafe4a37e872dcd4bbec5c7b06` (38,956 bytes) |
| Upload tx | [`92d1269cbd…`](https://stellar.expert/explorer/testnet/tx/92d1269cbd6274a91bfec80410f335b6fe450ba97a5953df91994eaa116f57b5) |
| Deploy tx | [`209fb4c320…`](https://stellar.expert/explorer/testnet/tx/209fb4c3200f4dec05a5ab2603cbd8f3a4c95bb877a7b38496d26e0affc13e9b) |
| `admin` | `writz-deployer` |
| `pow_limit_bits` | `0x1e0377ae` (signet) |
| `header_ttl_ledgers` | `120960` (7 days, the network minimum; 90 days on mainnet) |
| `consumed_ttl_ledgers` | `120960` (7 days; 90 days on mainnet) |
| Checkpoint | signet block 337,352, `0000000befc84432c2a4d93ffb804ae34d677c3ddd1cac278cf24cc36aff7b76`, bits `0x1d1518e7`, time `1798599222`, period start time `1798186256` (height 336,672) - [`8df5a26925…`](https://stellar.expert/explorer/testnet/tx/8df5a26925246474d01f1a6b054cdf14ff1470670bb58f53fe7ae1fd77409ecb) |
| Submitter | `GAC5QKKJEG6UA2JSRUX62PSRWRYWRNLETS5UMXTWPTKELSIZJQVKWENZ` (the relayer account; signet blocks are signature-authenticated, which this contract does not check) - [`7cdf655fd0…`](https://stellar.expert/explorer/testnet/tx/7cdf655fd091ef7460c50bfabd3492a64574423e6e5147f5b497061c2e8cd357) |

### writz-lend

| Field | Value |
|---|---|
| **Contract ID** | `CCCWOS3DI6JBDAOSPAUWHNMFO5D73FCEWEH2A4JRSET3XXYQTKTUANBO` |
| wasm sha256 | `01f7827a905b24bd60b31468e729b6f7c379b12259a9684fdfc0754e3018b361` (76,443 bytes) |
| Deployment ledger | 6515262 |
| Upload tx | [`3924de9b96…`](https://stellar.expert/explorer/testnet/tx/3924de9b96510a856af0995a8d2b67a4cb78659d3e87803280a39b33ae84fadd) |
| Deploy tx | [`6728f25f55…`](https://stellar.expert/explorer/testnet/tx/6728f25f554f4ac5a2e4e76925dec71a76181926201509e1e1063b4fb05152ba) |
| Supply | 20 USDC from `writz-deployer` ([`f26316f699…`](https://stellar.expert/explorer/testnet/tx/f26316f69902783a41855703c541b3e7153a66ccb3516711be69fd63b9b8a95b)) |
| `admin`, `keeper` | `writz-deployer` |
| `keeper_script_pubkey` | `0014fb395a956bc7ab6496671a4c7ffe514389b3c872` (P2WPKH, `tb1qlvu449ttc74kf9n8rfx8llj3gwym8jrjfwu3jt`) |
| `guardian` | `GBTJLQW4L3S537Z4BPEMKUZASE7QKNOM5DAOD7I3JMZGK422G63OOMFV`, set on 2026-12-31 ([`c86518fd71…`](https://stellar.expert/explorer/testnet/tx/c86518fd7122b542a4718ed62195ab3fd09493e2bc8fb42029cf2ffb7f8598d8)). A dedicated account for the watchtower's pause mode: it can only call `guardian_pause` |
| `relayer` | `GAC5QKKJEG6UA2JSRUX62PSRWRYWRNLETS5UMXTWPTKELSIZJQVKWENZ` |
| `spv_contract` | `CABEI3A4JZ7BWXYA6GMMNDKNM2IIGI2X4DAQFQQYVPYJH5BIDWGPUKLX` |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| `oracle` | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (Reflector, external CEXs & DEXs) |
| `protocol_pubkey` | `02777fb8830a878523411bdd43b4fe0ce42b6fc943822b38bad3b739db1181c0b4` |
| `min_confirmations` | `1` (testnet) |
| `min_deposit_satoshis` | `5,000` (testnet; 100,000 on mainnet) |
| `entry_ttl_ledgers` | `691200` (40 days; 180 days on mainnet) |
| `borrow_timelock_margin_blocks` | `4320` (default and minimum) |
| `max_tip_age_secs` | `21600` (6 hours, default) |
| `max_total_borrowed` | 50,000 USDC (default) |

## `writz-lend` with liquidation transactions, under test (2027-01-01)

A second `writz-lend`, deployed beside the live one so that the keeper bot (#519), the co-signer (#520) and the ladder signing (#510, #512) can be tried on a real contract before the switch (#522). **The relayer and the testnet app do not use it:** they stay on `CCCWOS3D…`, and so do `testnet.json` and the `@writz/sdk` preset.

Built at `65fbf6c` (contracts as of #600) with `stellar contract build --locked` (stellar-cli 30.1.0) and deployed by `writz-deployer`. Over the live pool it adds:

- A deposit must carry its ten pre-signed liquidation transactions (#581), which are kept live with the position until the timelock (#594).
- A liquidation selects the smallest transaction that covers the debt (#586) and holds the keeper's USDC in escrow until that transaction is proven on Bitcoin (#587).
- The protocol co-signature is published on Stellar (#593), and the keeper is refunded when it does not arrive in time (#600).

It reads the live `bitcoin-spv`, whose registry both pools share, so an output registered in one is refused by the other. The relayer does not follow this pool: a loan repaid here gets no co-signed release until the switch, and the depositor keeps the timelock exit.

| Field | Value |
|---|---|
| **Contract ID** | `CACZFIGIFEAAJHVAE6COVG7YSNXI4JXE5EZTMJ7PKSWQITLEZGZ3FLEZ` |
| wasm sha256 | `b0c22cc925f413a096dc4ee4c5d2ee17c528a9ca9b5caf5053398a8f2bee37da` (109,664 bytes) |
| Deployment ledger | 6560065 |
| Upload tx | [`71c2d1f64e…`](https://stellar.expert/explorer/testnet/tx/71c2d1f64e295b2aafaf41e27ae570a7cb5dde6eee247e255300ce04063a521d) |
| Deploy tx | [`0203e6914b…`](https://stellar.expert/explorer/testnet/tx/0203e6914bef4ae397e767d29487d86a49e6da7486774b334de5c40fb62720d0) |
| Supply | 50 USDC from `writz-deployer` ([`2b094a95dd…`](https://stellar.expert/explorer/testnet/tx/2b094a95dd3edf984d66d4ba1c25513ff1fc838ffdf18e810790a2eb534f5e81)) |
| `admin` | `writz-deployer` |
| `keeper` | `GBP2PMUD3XVZH5NIES2UYKHAXGE6MEFQCIMDJRSC4NTYGP67NWXMN3WD`, an account of its own, fixed for the contract's lifetime. Holds 50 USDC ([`2f83b7cc50…`](https://stellar.expert/explorer/testnet/tx/2f83b7cc50e067dd209ac1f0654294e990fc47dfde3733d84343fc31c4108106)) |
| `keeper_script_pubkey` | `0014fb395a956bc7ab6496671a4c7ffe514389b3c872` (P2WPKH, `tb1qlvu449ttc74kf9n8rfx8llj3gwym8jrjfwu3jt`), fixed too |
| `guardian` | `GBTJLQW4L3S537Z4BPEMKUZASE7QKNOM5DAOD7I3JMZGK422G63OOMFV` ([`8d36f89872…`](https://stellar.expert/explorer/testnet/tx/8d36f89872cf2001f6dd872e7513e5c92f7e1080fcfd080fb33bbd2a13431a18)) |
| `relayer` | `GAC5QKKJEG6UA2JSRUX62PSRWRYWRNLETS5UMXTWPTKELSIZJQVKWENZ` |
| `spv_contract` | `CABEI3A4JZ7BWXYA6GMMNDKNM2IIGI2X4DAQFQQYVPYJH5BIDWGPUKLX` (the live one) |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| `oracle` | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (Reflector, external CEXs & DEXs) |
| `protocol_pubkey` | `02777fb8830a878523411bdd43b4fe0ce42b6fc943822b38bad3b739db1181c0b4` |
| `min_confirmations` | `1` (testnet) |
| `min_deposit_satoshis` | `10,000` (testnet; the contract refuses less than 6,581, the dust floor of the ten transactions) |
| `entry_ttl_ledgers` | `691200` (40 days) |

## `bitcoin-spv` and `writz-lend` redeploy (2026-11-19)

Both protocol contracts redeployed together, built at `ec46267` with `cargo build --release --target wasm32v1-none --locked -p bitcoin-spv -p writz-lend` and deployed by `writz-deployer` with `stellar contract deploy` and `stellar contract invoke`, the same steps as `scripts/deploy/deploy_stack.mjs`, with the testnet storage windows from [Storage TTL parameters](#storage-ttl-parameters). They carry:

- `writz-lend`: the `repay` amount and caller rules (#458: `InvalidRepayAmount` (34) for a negative amount, or zero while debt is owed; a zero-amount close only by the depositor, otherwise `NotPositionOwner` (35)), and `get_position` and `get_health_ratio_bp` projected to the current ledger (#459).
- `bitcoin-spv`: chain switches of any depth, rewritten across calls (16 slots per `submit_headers`, 28 per `continue_reorg`) with proofs refused with `ReorgPending` (29) until the switch completes, and the median-time-past check from the 11th block after the checkpoint (#462).
- Both: the contract instance and code TTL extended on every call (#422, #424), see [TTL of the live contracts](#ttl-of-the-live-contracts).

The relayer ran on these contracts from 2026-11-19 until the 2026-12-30 redeploy. The superseded `writz-lend` `CD3BRE32…` keeps its open loans (about 2 USDC borrowed) and its supply: borrowers can still repay or reclaim against it directly, and the app and the relayer no longer show it. `bitcoin-spv` `CBX23YKC…` keeps serving `CD3BRE32…` as its consumer.

### bitcoin-spv (superseded 2026-12-30)

| Field | Value |
|---|---|
| **Contract ID** | `CCCQXNWQGLAAVGOB7YCZNWNHIC456LZXML55Z65OOXRTAZ5BIPNIZ3HB` |
| wasm sha256 | `0eeba0ad12a38c6faec4179b3ef3371506de0cd59e274dad48db8b9c7ab0ecb0` (51,841 bytes) |
| Upload tx | [`7e56362be6…`](https://stellar.expert/explorer/testnet/tx/7e56362be66feb2a5849dcd8b13bb656115a565974af7b29ae179f253f0ab92d) |
| Deploy tx | [`f0457b8ca3…`](https://stellar.expert/explorer/testnet/tx/f0457b8ca313037c934186f588336675d16e944636c42dfcf8591e7ee69fa31f) |
| `admin` | `writz-deployer` |
| `pow_limit_bits` | `0x1e0377ae` (signet) |
| `header_ttl_ledgers` | `120960` (7 days, the network minimum; 90 days on mainnet) |
| `consumed_ttl_ledgers` | `120960` (7 days; 90 days on mainnet) |
| Checkpoint | signet block 331,476, `00000001d8ccef01604aff466db891c48e6332cdfe3e751e8d5bdd110f996645`, bits `0x1d14fcee`, time `1795047027`, period start time `1794548169` (height 330,624) - [`da35d5de8e…`](https://stellar.expert/explorer/testnet/tx/da35d5de8e59b70b41dde98dd3012d5660724f2cff0bb9de0ec55ee3b46ce7de) |
| Submitter | `GCNBKRZO5T24SF7EPLVUABSFO76TFWXJBIHKL4TH6ZAX7IJOFRQ5GWN4` (the relayer account; signet blocks are signature-authenticated, which this contract does not check) - [`a37babf21f…`](https://stellar.expert/explorer/testnet/tx/a37babf21f9b635040aa03aa413e4304efde6e11c76c16ef2e4221b63508aafd) |
| Consumers | `writz-lend` `CBI4AGUL…` [`37df6189f7…`](https://stellar.expert/explorer/testnet/tx/37df6189f72e7cff67d155db677f17bf26a5a24aa73520a991ff02ce100b5669) |

### writz-lend (superseded 2026-12-30)

| Field | Value |
|---|---|
| **Contract ID** | `CBI4AGULYDCCNYHKAC5HBCIF7X3YEZCYFXLYVLQWUOKPLXWO7LJCKG4Q` |
| wasm sha256 | `6372a1f16fbf7f11591ce8bb2ea7ab0deaac40e2cde191830753f3c9c067a768` (96,483 bytes) |
| Deployment ledger | 5805054 |
| Upload tx | [`f74ee8de14…`](https://stellar.expert/explorer/testnet/tx/f74ee8de14eefca9bbd6eabc9fd4c542059988886672e82a454c3d7fd8c4d1c8) |
| Deploy tx | [`8c5953348b…`](https://stellar.expert/explorer/testnet/tx/8c5953348b8898ddea754b9408601b7c9839a8def1354587f661d6964db10fea) |
| `bitcoin-spv` consumer | [`37df6189f7…`](https://stellar.expert/explorer/testnet/tx/37df6189f72e7cff67d155db677f17bf26a5a24aa73520a991ff02ce100b5669) |
| Supply | 5 USDC from `writz-deployer` ([`bf9d1bdb8c…`](https://stellar.expert/explorer/testnet/tx/bf9d1bdb8cc5f4398acc6b6a84994478e05289c4f5b52407248d4611e62fb1dc)) |
| `admin`, `keeper` | `writz-deployer` |
| `relayer` | `GCNBKRZO5T24SF7EPLVUABSFO76TFWXJBIHKL4TH6ZAX7IJOFRQ5GWN4` |
| `spv_contract` | `CCCQXNWQGLAAVGOB7YCZNWNHIC456LZXML55Z65OOXRTAZ5BIPNIZ3HB` |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| `oracle` | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (Reflector, external CEXs & DEXs) |
| `protocol_pubkey` | `03d2f0699b167138988bf8d14a4655a8708066473b4c59ef40ee4ac500564fb70d` |
| `min_confirmations` | `1` (testnet) |
| `min_deposit_satoshis` | `5,000` (testnet; 100,000 on mainnet) |
| `entry_ttl_ledgers` | `691200` (40 days; 180 days on mainnet) |
| `borrow_timelock_margin_blocks` | `4320` (default and minimum) |
| `max_tip_age_secs` | `21600` (6 hours, default) |
| `max_total_borrowed` | 50,000 USDC (default) |

## `writz-lend` redeploy (2026-11-02, superseded 2026-11-19)

Carries the projected views of #256 (`get_pool_totals`, `get_supply_position`, and the projected meaning of `get_supply_balance`, `get_supply_index`, `get_borrow_index` and the rates) and the invariant-tested code of #258 (#377). Same constructor arguments as `CC7XGEWA…`; `bitcoin-spv` is unchanged.

Built at `76bc557` (#381) with `cargo build --release --target wasm32v1-none --locked -p writz-lend`, deployed by `writz-deployer` with `stellar contract deploy`, which runs the same steps as `deploy_stack.mjs --lend-only`.

The pool was seeded with 100 USDC, down from 989. `CC7XGEWA…` had no open loans and an empty reserve at the switch. On 2026-11-02 the deployer supply was reduced to 5 USDC ([`72456533…`](https://stellar.expert/explorer/testnet/tx/72456533715dcf0ae4bccd6a9e3c245dbe7ac36425c30985a90ca9ec2da28318)), so that small Signet loans move the rate visibly. After the lender yield run ([evidence](../../docs/developers/evidence/lender-yield-testnet.md)) the pool holds about 5 USDC supplied and 2 borrowed, about 40% utilization and a 426 bp borrow rate.

| Field | Value |
|---|---|
| **Contract ID** | `CD3BRE32LDNDHAEVI6H35UC3NIRREW5BLH64AZMHSQY3LEKYDLKYWBXS` |
| wasm sha256 | `4f85af033a9631841d37e9244604bb8ad13cdd53abd27b9c3eedc5d9c47857ee` (94,648 bytes) |
| Deployment ledger | 5516974 |
| Upload tx | [`18176b03a8…`](https://stellar.expert/explorer/testnet/tx/18176b03a87817074e0506fc946aa98a7c5525a715aecd542a1d024baab16ced) |
| Deploy tx | [`a8e881b3b9…`](https://stellar.expert/explorer/testnet/tx/a8e881b3b9c63fb163379c35e428089268dc7fcf1fc69641baf01e44f5f408ec) |
| `bitcoin-spv` consumer | [`8e19461fdd…`](https://stellar.expert/explorer/testnet/tx/8e19461fddb78e255dfecd88f2d184268c01f0d4bb0fe82f9ebe5de57e42b0a3) |
| Supply moved | 989 USDC withdrawn from `CC7XGEWA…` ([`b04ae6c1ce…`](https://stellar.expert/explorer/testnet/tx/b04ae6c1ce73d5dddce09a797db66f4188c5822de9df54d11ab7e3bd44cf5b63)), 100 USDC supplied here ([`98b35f5849…`](https://stellar.expert/explorer/testnet/tx/98b35f584979f22f6837389a23b60aa5f4ed1fdd929fd6c749a76b1e2b803d77)) |
| `admin`, `keeper` | `writz-deployer` |
| `relayer` | `GCNBKRZO5T24SF7EPLVUABSFO76TFWXJBIHKL4TH6ZAX7IJOFRQ5GWN4` |
| `spv_contract` | `CBX23YKCCJMAMBMSCNP6YVKEXUIYK2CTKSR4TQ3RVBPAFYZFVCW7W4EO` |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| `oracle` | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (Reflector, external CEXs & DEXs) |
| `protocol_pubkey` | `03d2f0699b167138988bf8d14a4655a8708066473b4c59ef40ee4ac500564fb70d` |
| `min_confirmations` | `1` (testnet) |
| `min_deposit_satoshis` | `5,000` (testnet; 100,000 on mainnet) |
| `entry_ttl_ledgers` | `691200` (40 days; 180 days on mainnet) |
| `borrow_timelock_margin_blocks` | `4320` (default and minimum) |
| `max_tip_age_secs` | `21600` (6 hours, default) |
| `max_total_borrowed` | 50,000 USDC (default) |

## `writz-lend` redeploy (2026-11-01, superseded 2026-11-02)

Carries #257 (`supply` and `withdraw` events with `scaled_amount`, `supply_index` and `total_supply_assets`) on top of #356 (#260). The relayer (`WRITZ_LEND_ID`) and the app (`NEXT_PUBLIC_WRITZ_LEND_ID`, `testnet.writz.xyz`) run on it from 2026-11-01; `bitcoin-spv` is unchanged. It replaces `CABF7VK7…` below and supersedes `CDKXFBHU…`, which was staged on 2026-10-26 without #257 and never activated.

Supply moved at the switch by `writz-deployer`: 990 USDC withdrawn from `CABF7VK7…` ([`9faa88c9a5…`](https://stellar.expert/explorer/testnet/tx/9faa88c9a50bd1938506851d59b1d2376f78652986e4fc2da15eaeb900250cf7)) and supplied here ([`9c6e540d81…`](https://stellar.expert/explorer/testnet/tx/9c6e540d81677e7a9f05d38ee81634e06e679b9be43cfee147d41b4cfc2ab1ea)), then 1 USDC withdrawn to check withdrawals ([`bc0ebe71b9…`](https://stellar.expert/explorer/testnet/tx/bc0ebe71b9856a3b71acdbe9856325cf54dd22154ff745556b02ff87e99120ab)). About 1 USDC of supply stays on `CABF7VK7…` behind its open 7 USDC loan, withdrawable once that loan is repaid.

Built at `9d9114e` (#370) with `cargo build --release --target wasm32v1-none --locked -p writz-lend`, deployed with `scripts/deploy/deploy_stack.mjs --lend-only` (#372) against the existing `bitcoin-spv`. Same constructor arguments as `CDKXFBHU…`; `bitcoin-spv` is unchanged. Charged 5.21 XLM in total (upload 5.07, deploy 0.12, consumer registration 0.02).

| Field | Value |
|---|---|
| **Contract ID** | `CC7XGEWAUNUHZYKM5CED6KQXGFS6UWVI5H6XOB76YTMZRWCEH6DKT62A` |
| wasm sha256 | `cb6f8741c78ca80f62a0096d0f0368de75ed7c5f3835e23155998452d754ee4d` (90,961 bytes) |
| Upload tx | [`52a0d95387…`](https://stellar.expert/explorer/testnet/tx/52a0d95387ae6b2f8e0914cc51514a8843dc05811b4fc6da9b818ce67551d421) |
| Deploy tx | [`f53c8f5678…`](https://stellar.expert/explorer/testnet/tx/f53c8f5678cbf8dc1380f813352210fe265f9e07ad068712e6654d5a54888a10) |
| `admin`, `keeper` | `writz-deployer` |
| `relayer` | `GCNBKRZO5T24SF7EPLVUABSFO76TFWXJBIHKL4TH6ZAX7IJOFRQ5GWN4` |
| `spv_contract` | `CBX23YKCCJMAMBMSCNP6YVKEXUIYK2CTKSR4TQ3RVBPAFYZFVCW7W4EO` |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| `oracle` | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (Reflector, external CEXs & DEXs) |
| `protocol_pubkey` | `03d2f0699b167138988bf8d14a4655a8708066473b4c59ef40ee4ac500564fb70d` |
| `min_confirmations` | `1` (testnet) |
| `min_deposit_satoshis` | `5,000` (testnet; 100,000 on mainnet) |
| `entry_ttl_ledgers` | `691200` (40 days; 180 days on mainnet) |
| `borrow_timelock_margin_blocks` | `4320` (default and minimum) |
| `max_tip_age_secs` | `21600` (6 hours, default) |
| `max_total_borrowed` | 50,000 USDC (default) |
| `bitcoin-spv` consumer | [`78d3f6c6df…`](https://stellar.expert/explorer/testnet/tx/78d3f6c6df07f5209aacdc221ed9bb1f39f68932f2c57386273162d2164e7453); `CABF7VK7…` and `CDKXFBHU…` stay consumers |
| Supply | 989 USDC from `writz-deployer` (see above) |

## `bitcoin-spv` and `writz-lend` redeploy (2026-10-25)

Both protocol contracts redeployed together, built at `477788f` (`cargo build --release --target wasm32v1-none --locked -p bitcoin-spv -p writz-lend`) through `scripts/deploy/deploy_stack.mjs`, with the testnet storage windows from [Storage TTL parameters](#storage-ttl-parameters). The reason is testnet rent: testnet's live state is above its target size, so rent rose sharply, and the previous contracts gave every entry they created the long mainnet windows built in. A deposit on the previous contracts was charged about 428 XLM in fees; with the testnet windows it was charged about 89 XLM (measured 2026-10-25; the rate keeps moving). Positions on the previous contracts were closed and their BTC released before the switch (#307). The previous `bitcoin-spv` and `writz-lend` are kept below, marked superseded; the app and the relayer no longer use them.

The relayer and the app (`testnet.writz.xyz`) ran on these contracts from the same day; the relayer moved to the 2026-11-19 contracts on that day, and the app follows when its environment is updated. Both instances and both wasm entries were extended to about 2026-11-15, and again on 2026-11-09, see [TTL of the live contracts](#ttl-of-the-live-contracts). The first deposit on them, [`eac0f95c…07e269`](https://mempool.space/signet/tx/eac0f95c531b4bd5307597f74bedd7379928539056b9a1467ea6d1159507e269) (6,000 sats, signet block 327,928), was the example transaction in the developer docs until the 2026-11-19 redeploy, whose checkpoint is above its block.

### bitcoin-spv (superseded 2026-11-19)

| Field | Value |
|---|---|
| **Contract ID** | `CBX23YKCCJMAMBMSCNP6YVKEXUIYK2CTKSR4TQ3RVBPAFYZFVCW7W4EO` |
| wasm sha256 | `a3fe9c195c31879ea6dd11ed928a1ba2e9890764f872d8737c7895900f07ee71` (45,230 bytes) |
| Upload tx | [`80ed274292…`](https://stellar.expert/explorer/testnet/tx/80ed274292ee72cae24a83e2d612e9b5a22d9ed873fc58651ecb09aa43e6cfd6) |
| Deploy tx | [`2cf8c78c2c…`](https://stellar.expert/explorer/testnet/tx/2cf8c78c2cdabdba85aca822b8611b76f9809de2d69cea1dcaa2d6d001c2c7b9) |
| `admin` | `writz-deployer` |
| `pow_limit_bits` | `0x1e0377ae` (signet) |
| `header_ttl_ledgers` | `120960` (7 days, the network minimum; 90 days on mainnet) |
| `consumed_ttl_ledgers` | `120960` (7 days; 90 days on mainnet) |
| Checkpoint | signet block 327,925, `00000003fa4e4447fb47656a7a548e21619507061339416a78b364ce23e1f3d1`, bits `0x1d154f9b`, time `1792943300`, period start time `1792145465` - [`bc15bf2d19…`](https://stellar.expert/explorer/testnet/tx/bc15bf2d19570d56c90d9754bd908b1b4b3c6de51a51057b617185374f696072) |
| Submitter | `GCNBKRZO5T24SF7EPLVUABSFO76TFWXJBIHKL4TH6ZAX7IJOFRQ5GWN4` (the relayer account; signet blocks are signature-authenticated, which this contract does not check) - [`2bf80f58aa…`](https://stellar.expert/explorer/testnet/tx/2bf80f58aae1a39a202f07626b8bcc12ed0b3ea490eca2e51dedf5cc8fb0ff8a) |
| Consumers | `writz-lend` `CABF7VK7…` [`335c3fc541…`](https://stellar.expert/explorer/testnet/tx/335c3fc5415489cbd26b3d684f56f235c95ae2b66716679f45c74cb3a2012490), `CDKXFBHU…` [`866be44e00…`](https://stellar.expert/explorer/testnet/tx/866be44e00e8c4beed1f035e6f0814470847a7737c4abf928fb5bd504a474e55), `CC7XGEWA…` [`78d3f6c6df…`](https://stellar.expert/explorer/testnet/tx/78d3f6c6df07f5209aacdc221ed9bb1f39f68932f2c57386273162d2164e7453), `CD3BRE32…` [`8e19461fdd…`](https://stellar.expert/explorer/testnet/tx/8e19461fddb78e255dfecd88f2d184268c01f0d4bb0fe82f9ebe5de57e42b0a3) |

### writz-lend (superseded 2026-11-01)

| Field | Value |
|---|---|
| **Contract ID** | `CABF7VK7F25ZGDLV6EWSAU3NYQYKDQNDSJIISDMDZAUASMSXUADSHZGG` |
| wasm sha256 | `b1293743833f513726cb32cd6c819c6d56c5ab6c72083f41138ac142f764c1f3` (83,209 bytes) |
| Upload tx | [`c8b3626dca…`](https://stellar.expert/explorer/testnet/tx/c8b3626dcaf4aa356b3d0c5b2a383813feadbe87acd0eed77d02bacff5a47208) |
| Deploy tx | [`d47b0c83b5…`](https://stellar.expert/explorer/testnet/tx/d47b0c83b52b7e957428e7b9ed52c229c9878db7f06cfd47ef6be617c5b8fed1) |
| `admin`, `keeper` | `writz-deployer` |
| `relayer` | `GCNBKRZO5T24SF7EPLVUABSFO76TFWXJBIHKL4TH6ZAX7IJOFRQ5GWN4` |
| `spv_contract` | `CBX23YKCCJMAMBMSCNP6YVKEXUIYK2CTKSR4TQ3RVBPAFYZFVCW7W4EO` |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| `oracle` | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (Reflector, external CEXs & DEXs) |
| `protocol_pubkey` | `03d2f0699b167138988bf8d14a4655a8708066473b4c59ef40ee4ac500564fb70d` |
| `min_confirmations` | `1` (testnet) |
| `min_deposit_satoshis` | `5,000` (testnet; 100,000 on mainnet) |
| `entry_ttl_ledgers` | `691200` (40 days; 180 days on mainnet) |
| `max_total_borrowed` | 50,000 USDC (default) |
| Initial supply | 1,000 test USDC [`a7e0029d47…`](https://stellar.expert/explorer/testnet/tx/a7e0029d4710f0e82fd296eff0cb14bc3ab5702176844d7cb99cc4b07016f5af) |

## `writz-lend` redeploy (2026-10-26, never activated, superseded 2026-11-01)

Deployed, not yet active: the switch is scheduled for 2026-10-26 18:37 UTC. Until then the app, the relayer, `testnet.json` and the `@writz/sdk` preset stay on `CABF7VK7…SHZGG` above, which keeps its supply, its positions and its `bitcoin-spv` consumer registration. This section is placed below the current one on purpose, so `scripts/sync-deployments.mjs` keeps reading `CABF7VK7…` as current; at the switch, the `writz-lend` section above is marked superseded and this one moves to the top.

Built at `49e4a4e` (#356: borrow timelock margin against the `bitcoin-spv` tip, liquidation cutoff, distinct user and protocol keys) with `cargo build --release --target wasm32v1-none --locked -p writz-lend`. Same constructor arguments as `CABF7VK7…`; `bitcoin-spv` is unchanged. Charged 5.19 XLM in total (upload 5.05, deploy 0.12, consumer registration 0.02), against about 13,973 XLM for the upload on 2026-10-25: testnet rent has come down.

| Field | Value |
|---|---|
| **Contract ID** | `CDKXFBHUBIEUD2OXBSB44RJYZ2KM6NIPJF2EFVVA3UCACWJETN4O5VBG` |
| wasm sha256 | `9229dd3a2e3783c24fc660935b8d228749789684af1f89c10b3153a2bd19cf22` (90,167 bytes) |
| Upload tx | [`aa650caecd…`](https://stellar.expert/explorer/testnet/tx/aa650caecdccf6ed813294826053b2a95cbdc2be8156fbf1e6de3d7d13694dec) |
| Deploy tx | [`60980ef54a…`](https://stellar.expert/explorer/testnet/tx/60980ef54a52aee362ca82f9a771ff58b3533a8dfc699408f22adf7e3a593f8e) |
| `admin`, `keeper` | `writz-deployer` |
| `relayer` | `GCNBKRZO5T24SF7EPLVUABSFO76TFWXJBIHKL4TH6ZAX7IJOFRQ5GWN4` |
| `spv_contract` | `CBX23YKCCJMAMBMSCNP6YVKEXUIYK2CTKSR4TQ3RVBPAFYZFVCW7W4EO` |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| `oracle` | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (Reflector, external CEXs & DEXs) |
| `protocol_pubkey` | `03d2f0699b167138988bf8d14a4655a8708066473b4c59ef40ee4ac500564fb70d` |
| `min_confirmations` | `1` (testnet) |
| `min_deposit_satoshis` | `5,000` (testnet; 100,000 on mainnet) |
| `entry_ttl_ledgers` | `691200` (40 days; 180 days on mainnet) |
| `borrow_timelock_margin_blocks` | `4320` (default and minimum) |
| `max_tip_age_secs` | `21600` (6 hours, default) |
| `max_total_borrowed` | 50,000 USDC (default) |
| `bitcoin-spv` consumer | [`866be44e00…`](https://stellar.expert/explorer/testnet/tx/866be44e00e8c4beed1f035e6f0814470847a7737c4abf928fb5bd504a474e55); `CABF7VK7…` stays a consumer |
| Supply | None yet; added at the switch |

Checked on chain after the deploy: the stored `Config` matches the table, `get_borrow_timelock_margin` returns 4,320 and `get_max_tip_age` 21,600, and a simulated `borrow` on an unknown txid fails with `PositionNotFound` (#8). The instance and the wasm live for the network minimum (about 7 days) until they are extended at the switch.

## Storage TTL parameters

From the 2026-10-25 redeploy of both contracts, the storage windows of entries created per use are constructor parameters, in ledgers (17,280 a day). The transaction that creates an entry pays rent for its whole window, and testnet's live state is above its target size, so rent is priced far above mainnet's: with the windows below, a deposit declares about 118 XLM of resource fee instead of about 566 XLM, a release PSBT about 73 XLM instead of about 329, and each header the relayer submits about 17 XLM instead of about 224 (measured 2026-10-25 on throwaway instances; the rate keeps moving).

| Contract | Parameter | Testnet | Mainnet |
|---|---|---|---|
| `bitcoin-spv` | `header_ttl_ledgers` (header and height index, two per block) | `120960` (7 days, the network minimum) | `1555200` (90 days) |
| `bitcoin-spv` | `consumed_ttl_ledgers` (consumed deposit txid) | `120960` (7 days) | `1555200` (90 days) |
| `writz-lend` | `entry_ttl_ledgers` (position, supply balance, release PSBT) | `691200` (40 days) | `3110400` (180 days) |

Constructor order: `bitcoin-spv` `(admin, pow_limit_bits, header_ttl_ledgers, consumed_ttl_ledgers)`; `writz-lend` `(admin, spv_contract, usdc_token, oracle, keeper, keeper_script_pubkey, relayer, protocol_pubkey, min_confirmations, min_deposit_satoshis, entry_ttl_ledgers)`. The admin can change the windows later without a redeploy: `set_entry_ttl(admin, entry_ttl_ledgers)` on `writz-lend`, `set_ttls(admin, header_ttl_ledgers, consumed_ttl_ledgers)` on `bitcoin-spv`. `scripts/deploy/deploy_stack.mjs` reads them from `SPV_HEADER_TTL_LEDGERS`, `SPV_CONSUMED_TTL_LEDGERS` and `ENTRY_TTL_LEDGERS`, defaulting to the mainnet values.

An entry past its window is archived, not deleted: it cannot be read or overwritten until it is restored unchanged, which the RPC does automatically for any transaction that touches it. A consumed txid therefore stays consumed, and an archived position comes back with its debt. Uploading either wasm costs more resource fee than a plain transaction can carry (about 7,400 XLM for `bitcoin-spv` and 13,400 XLM for `writz-lend` on 2026-10-25), so `deploy_stack.mjs` wraps such transactions in a fee bump.

## `writz-lend` redeploy (2026-10-24, second, superseded 2026-10-25)

The same build as the instance below (`c1fdae0`, wasm sha256 `b917558060268cf1665937726b99e4145ffab72b33ec01f8e3355cd173a34b4c`), deployed again later the same day with a rotated protocol co-signing key and a relayer account of its own, separate from the admin. `bitcoin-spv`'s header submitter moved to the same relayer account. It replaces `CAVAD3NGIJPDTFLBLJQ5FMLT6UNFE3UFOI3RTQVOVS5RWAD5EDVI5EX4`; that instance's 1,000 USDC of supply moved here and it is no longer a `bitcoin-spv` consumer.

| Field | Value |
|---|---|
| **Contract ID** | `CCMSOCBVX2S645MQFFXJRHVHRWH2NY62KLOJXNDYFOJRYHIC47EO6ZZK` |
| wasm sha256 | `b917558060268cf1665937726b99e4145ffab72b33ec01f8e3355cd173a34b4c` |
| Deploy tx | [`ce4a65fa1f…`](https://stellar.expert/explorer/testnet/tx/ce4a65fa1f0af04627dee9fab8a26530c36d84d8d8c75ae22e2ff8a95b5b1aa3) |
| `admin`, `keeper` | `writz-deployer` |
| `relayer` | `GCNBKRZO5T24SF7EPLVUABSFO76TFWXJBIHKL4TH6ZAX7IJOFRQ5GWN4` (also `bitcoin-spv`'s header submitter, [`8b8751c23c…`](https://stellar.expert/explorer/testnet/tx/8b8751c23c873e58f85e929b95a9597a8cf6535abb8a2d0759bd51b438bde0fc)) |
| `spv_contract` | `CAHHY4S4WCIFU4LBSKBI3IP6A4QYR2COV6EACDEBXGPJFDWBJWGOMCLP` |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| `oracle` | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (Reflector, external CEXs & DEXs) |
| `protocol_pubkey` | `03d2f0699b167138988bf8d14a4655a8708066473b4c59ef40ee4ac500564fb70d` |
| `min_confirmations` | `1` (testnet) |
| `min_deposit_satoshis` | `5,000` (testnet; 100,000 on mainnet) |
| `max_total_borrowed` | 50,000 USDC (default) |
| `bitcoin-spv` consumer | [`7dcae0b3fb…`](https://stellar.expert/explorer/testnet/tx/7dcae0b3fb96d7545ee2b9a5a5b69d499617180f071ed5604e099dcb3c93874b); `CAVAD3NG…` removed in [`543c16081d…`](https://stellar.expert/explorer/testnet/tx/543c16081dd2c253e8e10c2b0b1227b252189172dd68ad3f4ef100e62e5555a6) |
| Supply moved | Withdrawn from `CAVAD3NG…` [`2fd055a2cc…`](https://stellar.expert/explorer/testnet/tx/2fd055a2cc64bc71ddb8b7b01363e95c4768568eec818e9dbeb004f661b5dc89), 1,000 USDC supplied here [`eb577b6191…`](https://stellar.expert/explorer/testnet/tx/eb577b6191134b6474d6024b354009cafe785e57b7778bcce678239e3208f141) |

The app's `NEXT_PUBLIC_PROTOCOL_BTC_PUBKEY` is `03d2f0699b167138988bf8d14a4655a8708066473b4c59ef40ee4ac500564fb70d` from this deployment on.

## `writz-lend` redeploy (2026-10-24, first, superseded)

`writz-lend` deployed alone from `feat/writz-lend-deposit-params` at `c1fdae0` (`cargo build --release --target wasm32v1-none --locked -p writz-lend`). The constructor now takes `min_confirmations` and `min_deposit_satoshis`. The 2026-10-23 instance had the mainnet values built in (6 confirmations, 100,000 sats), so a testnet deposit needed six Signet blocks while the app waited for one, and more BTC than a Signet faucet pays out. This instance runs 1 confirmation and 5,000 sats, which one faucet payout covers with room for the fee. It replaces `CDR3RWSGSA6ADQANZ55S4H6J7SW5O4LCRV3AIU2WQBLGWC3477GE5QXV`, which held no positions; its 1,000 USDC of supply moved here and `bitcoin-spv` no longer accepts it as a consumer.

| Field | Value |
|---|---|
| **Contract ID** | `CAVAD3NGIJPDTFLBLJQ5FMLT6UNFE3UFOI3RTQVOVS5RWAD5EDVI5EX4` |
| wasm sha256 | `b917558060268cf1665937726b99e4145ffab72b33ec01f8e3355cd173a34b4c` |
| Deploy tx | [`fdf4a0e162…`](https://stellar.expert/explorer/testnet/tx/fdf4a0e162e7288ed6249ca93656fa6d8be213743f81fbdc7a77195913539980) |
| `admin`, `keeper`, `relayer` | `writz-deployer` |
| `spv_contract` | `CAHHY4S4WCIFU4LBSKBI3IP6A4QYR2COV6EACDEBXGPJFDWBJWGOMCLP` |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| `oracle` | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (Reflector, external CEXs & DEXs) |
| `protocol_pubkey` | `022b9711f185db1d54aa841d949d9ea1e5644dece224dba8f1acbb3275e04e8458` |
| `min_confirmations` | `1` (testnet) |
| `min_deposit_satoshis` | `5,000` (testnet; 100,000 on mainnet) |
| `max_total_borrowed` | 50,000 USDC (default) |
| `bitcoin-spv` consumer | [`969285d9de…`](https://stellar.expert/explorer/testnet/tx/969285d9de40f00a030a5594d1bd18e88c665f0df1f994a20d58a18b2ccad11a); `CDR3RWSG…` removed in [`e8ee8faa32…`](https://stellar.expert/explorer/testnet/tx/e8ee8faa32396a0b3abb5cf76af894eff0980a6f8482f4f2d825eddbc0d747ba) |
| Supply moved | Withdrawn from `CDR3RWSG…` [`ceabc2d49b…`](https://stellar.expert/explorer/testnet/tx/ceabc2d49bfd39a0ec3c80036f1e4926636f1c28c9d6530000908959908e51ba), 1,000 USDC supplied here [`a42b4d9c26…`](https://stellar.expert/explorer/testnet/tx/a42b4d9c26b885ec787336dd947a3e20e0c89f61074d53871412f1f710f68ba5) |

## `writz-lend` redeploy (2026-10-23, superseded)

`writz-lend` deployed alone from `refactor/rename-writz-lend` at `c0722e7` (`cargo build --release --target wasm32v1-none --locked -p writz-lend`), to bring the deposit key signature and the supply index on chain for the app. Superseded on 2026-10-24 (above). It replaced `CA3T7T2S7HV27BXO7OLIHSMGAMQ37BMOOUHQLTBGUQVL4B6Y2CDJPHHX` for new positions; the other contracts of the 2026-10-11 deployment are unchanged.

| Field | Value |
|---|---|
| **Contract ID** | `CDR3RWSGSA6ADQANZ55S4H6J7SW5O4LCRV3AIU2WQBLGWC3477GE5QXV` |
| wasm sha256 | `5eb185e80d67243e3bda22e1606c5acca4ce51d3b19878549da6d4c7f707fa40` |
| Deploy tx | [`fed4e3fd63…`](https://stellar.expert/explorer/testnet/tx/fed4e3fd63286df080454b6c4905a222ac272f4da71c00f8b49171f48614e549) |
| `admin`, `keeper`, `relayer` | `writz-deployer` |
| `spv_contract` | `CAHHY4S4WCIFU4LBSKBI3IP6A4QYR2COV6EACDEBXGPJFDWBJWGOMCLP` |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| `oracle` | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (Reflector, external CEXs & DEXs) |
| `protocol_pubkey` | `022b9711f185db1d54aa841d949d9ea1e5644dece224dba8f1acbb3275e04e8458` |
| `max_total_borrowed` | 50,000 USDC (default) |
| `bitcoin-spv` consumer | [`59c67ba820…`](https://stellar.expert/explorer/testnet/tx/59c67ba820a0ef057c8d828f4d50a6579650804e1b8b3959cd49fb4239bc44b2) |
| Initial supply | 1,000 test USDC from `writz-deployer` [`d63d43fb10…`](https://stellar.expert/explorer/testnet/tx/d63d43fb10ca7f8f7218097d84c36be603a427b7f4e0c8984360f52c7fa9b3c4) |

## Coordinated deployment (2026-10-11)

The coordinated redeploy of #177: every security-advisory fix merged in #171-#213, deployed together through `scripts/deploy/deploy_stack.mjs`. Each contract was configured by its `__constructor` inside the deploy transaction, so there was no separate `initialize` call to front-run (GHSA-422m). Built from `main` at `c7eba49` (`cargo build --release --target wasm32v1-none --locked`). The verification keys are the **development** keys in `privacy/circuits/keys/`; the production ceremony is still pending.

| Contract | Contract ID | wasm sha256 |
|---|---|---|
| `zk-verifier` | `CB5XAP6MF2GVVFATFTVCKVEXUODWWRQP4B3QFDMRTM55REP7N2YMXEUD` | `4c2c8529…01333` |
| `bitcoin-spv` | `CAHHY4S4WCIFU4LBSKBI3IP6A4QYR2COV6EACDEBXGPJFDWBJWGOMCLP` | `bbc23a81…5ba01` |
| `commitment-tree` | `CAQBLCAPGXXCZTJDAJLY7E4PTJYGR6CY4YWH4JSJKFXYIHW3GANP6RFM` | `a869a6d4…8a06e` |
| `writz-lend` | `CA3T7T2S7HV27BXO7OLIHSMGAMQ37BMOOUHQLTBGUQVL4B6Y2CDJPHHX` | `14910b78…1cbf1` |

### bitcoin-spv (superseded 2026-10-25)

| Field | Value |
|---|---|
| **Contract ID** | `CAHHY4S4WCIFU4LBSKBI3IP6A4QYR2COV6EACDEBXGPJFDWBJWGOMCLP` |
| `admin` | `GB2BSYQS3FRJ5LZSSIDF3ZCSG5MKWJT5SZ3OZO4QRCAMCR357YAVPTWT` (`writz-deployer`) |
| `pow_limit_bits` | `0x1e0377ae` (signet) |
| Checkpoint | signet block 325,554, `0000000fd28d108b1223f665bb714297dc5e637bf4ff69475db2c6285cf4ba41`, bits `0x1d14cbb2`, period start time `1790905711` (block 324,576); hash and fields checked against mempool.space and Blockstream - [`1fa9a34862…`](https://stellar.expert/explorer/testnet/tx/1fa9a3486269b86d444c0ba97800d3792b98db1579e0a16c25aa0a09ce931199) |
| Submitter | `writz-deployer` only (signet blocks are signature-authenticated, which this contract does not check) - [`991882fd64…`](https://stellar.expert/explorer/testnet/tx/991882fd6469ae1052b1b00eb3a2d996cd7b2ce82c843d904c6511ffe8cb205e) |
| Consumers | `commitment-tree` [`082f8a54c1…`](https://stellar.expert/explorer/testnet/tx/082f8a54c123a6a4b39c2242e6e67a324fb3c96a10d92bdeaad0881e76021fa1), `writz-lend` [`2f274e40fd…`](https://stellar.expert/explorer/testnet/tx/2f274e40fd8d64c18c16a0ca78d0ba098d86b7e129a7d0310e5c51ed20d05411) |

### zk-verifier (retired 2026-11-02, superseded)

| Field | Value |
|---|---|
| **Contract ID** | `CB5XAP6MF2GVVFATFTVCKVEXUODWWRQP4B3QFDMRTM55REP7N2YMXEUD` |
| `admin` | `writz-deployer` |
| Verification keys | `Deposit` [`87105032b6…`](https://stellar.expert/explorer/testnet/tx/87105032b617bdc87721298864cdfe3d7bcc2a0eb0ac677313c32d28386306e0), `BorrowRepay` [`76bf639959…`](https://stellar.expert/explorer/testnet/tx/76bf63995932230dcdf8e3249b9d6052f110da4512bf70269ef5258606a2a5a2), `Liquidation` [`67f214a175…`](https://stellar.expert/explorer/testnet/tx/67f214a1756059e7dc956336e3dc8bcc649f7e36fb146e7aabc81b063bbe47a2), `ZeroDebt` [`78408d9deb…`](https://stellar.expert/explorer/testnet/tx/78408d9deb522dd15829f955af9cab158256a4529a74f1337ef27c834667bbaa), `Insert` [`5439ac3523…`](https://stellar.expert/explorer/testnet/tx/5439ac352383c36caab8238db1690d418d4fe1372c4baf0cf1237e62d76c1a58) |

### commitment-tree (retired 2026-11-02, superseded)

| Field | Value |
|---|---|
| **Contract ID** | `CAQBLCAPGXXCZTJDAJLY7E4PTJYGR6CY4YWH4JSJKFXYIHW3GANP6RFM` |
| `admin` | `writz-deployer` (the relayer's `ADMIN_SECRET`) |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (testnet USDC SAC) |
| `oracle` | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (Reflector, external CEXs & DEXs; ignored by this contract's fixed-price stub) |
| `min_confirmations` | `6` |
| `protocol_pubkey` | `022b9711f185db1d54aa841d949d9ea1e5644dece224dba8f1acbb3275e04e8458` (the key `/api/cosign` signs with on `testnet.writz.xyz`) |
| `max_total_borrowed` | 50,000 USDC (default) |

### writz-lend (superseded 2026-10-23)

| Field | Value |
|---|---|
| **Contract ID** | `CA3T7T2S7HV27BXO7OLIHSMGAMQ37BMOOUHQLTBGUQVL4B6Y2CDJPHHX` |
| `admin`, `keeper`, `relayer` | `writz-deployer` |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| `oracle` | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (Reflector, external CEXs & DEXs) |
| `protocol_pubkey` | `022b9711f185db1d54aa841d949d9ea1e5644dece224dba8f1acbb3275e04e8458` |
| `max_total_borrowed` | 50,000 USDC (default) |

### Verified after deploy (read-only simulation, 2026-10-11)

- `commitment-tree`: root is the depth-20 empty-tree root, `get_next_leaf_index` = 0, pool empty.
- `bitcoin-spv`: checkpoint stored at 325,554 (internal byte order).
- `zk-verifier`: all five keys set, IC lengths 7 / 11 / 6 / 4 / 5.
- Refused as expected: `insert_commitment` for a commitment never deposited (`CommitmentNotFound`, #8), `consume_deposit` by an unregistered account (`NotAConsumer`, #27), a second `set_checkpoint` (`CheckpointAlreadySet`, #16); `initialize` no longer exists on `commitment-tree`.

### Funded and exercised with real signet data (2026-10-11)

- **Pools:** 400 testnet USDC supplied to `commitment-tree` [`97e873c7a0…`](https://stellar.expert/explorer/testnet/tx/97e873c7a08e4210c13db991b4044a7cd73294a21f2eb5d0f3ae0d22791ab7c9) and 100 to `writz-lend` [`11bb049602…`](https://stellar.expert/explorer/testnet/tx/11bb0496025f2a4518f362a8bc5a3aba97e68495916c588a119b156c85d50c56), swapped from testnet XLM on the testnet DEX.
- **Header sync:** the relayer at `main` (run locally with this deployment's IDs) synced real signet headers 325,555 → 325,995 into `bitcoin-spv`; every header was proof-of-work and parentage checked on-chain. Blockstream's public API throttled the sync (429 on every pass), so the relayer now defaults to mempool.space's Esplora and backs off on 429.
- **SPV on a real transaction:** `verify_transaction` accepted signet tx `e80765d8…ee24` (block 325,980, index 1) with a relayer-built Merkle proof, and refused it at 50 confirmations (`InsufficientConfirmations`, #2).
- **Deposit checks on that real transaction (simulated):** `commitment-tree` passes SPV, the timelock bound, the shared txid registry and the txid binding, then refuses because the transaction pays no Writz script (`VaultOutputNotFound`, #17); a timelock 100 blocks out is refused (`InvalidTimelock`, #21); `writz-lend` refuses a non-Writz script (`ScriptPubKeyMismatch`, #21).
- **Relayer endpoints:** `/notes` and `/merkle-path` reflect the empty tree; `/insert-commitment` refuses a missing or invalid `authTxXdr`; `/spv-proof` refuses a transaction with fewer than the requested 6 confirmations.

Still to do on this deployment: point the hosted relayer and frontend at these IDs, run a real signet deposit through the UI (deposit → borrow → repay → `mark_released` → cosign), and put `writz-deployer` behind the multisig (#177).

---

## Superseded deployment (2026-08-19)

Redeployed all four contracts together after the Elliot code-quality pass:
`is_borrow` soundness fix + collateral/price range checks in the ZK circuits
(new verification keys, since the constraint system changed), the
`Config.paused` flag, the `set_spv_contract`/`set_zk_verifier`/`set_oracle`
setters, `supply`/`withdraw` events, and the oracle-stub dedup into
`spv-types`, per `docs/architecture/contract-migration-runbook.md` § Track 1
(planned migration, no funds at risk on the superseded testnet contracts -
straight redeploy rather than a wind-down). Built via `stellar contract
build` (wasm-opt applied). Per the immutability ADR
(`docs/architecture/adr/0001-contract-immutability.md`) there is no in-place
upgrade path, so this is four fresh Contract IDs, not an upgrade of the ones
below.

### bitcoin-spv

| Field | Value |
|---|---|
| **Contract ID** | `CB2BD6QCSZVNZN5NLI7C5NF356WXVJDSXT6LVAQFWHHS4SZ4NCKKNIVA` |
| **WASM Hash** | `5b9de530d01873fa78baf03f6064321b5ce68742eff6ce0be34bcabe6846e3ff` |
| **WASM Size** | 12,030 bytes |
| **Deploy tx** | [`67377456f5...`](https://stellar.expert/explorer/testnet/tx/67377456f55360c5f3c2cfcf9bf6d945faffdec21833f1a08037cdfcae3b250e) |
| **Initialize tx** | [`bf8279224e...`](https://stellar.expert/explorer/testnet/tx/bf8279224e607db4b9ea5cdb339a04db84be49dd1dd640e58a23ccbb1d41091e) |
| **set_checkpoint tx** | [`d5fb18330e...`](https://stellar.expert/explorer/testnet/tx/d5fb18330eefb85ab840579f213a8ccfae98641623c7d296397f9b23a77910fe) |
| **Deployed** | 2026-08-19 |

Checkpoint anchored to Bitcoin Signet tip at deploy time:

| Field | Value |
|---|---|
| `height` | `318363` |
| `block_hash` (internal order) | `66a086bdd1ad395d75bec65805ecc1734b8c8a7f9bb62ca0304d3f560f000000` |
| `bits` | `0x1d146a9f` (`487877279`) |

**Verified:** `get_checkpoint` reads back exactly these values. ✓ The checkpoint must be refreshed periodically (recommended: weekly) - see `docs/security/security-model.md` for the full trust-model discussion. Before mainnet, convert the admin account to a multisig (2-of-3) rather than a single key.

### zk-verifier (retired 2026-11-02, superseded)

| Field | Value |
|---|---|
| **Contract ID** | `CBNZU23QGCZATJB2QMNF2K6IST2SVP7FSGCKASQNBULTWDWGANDBYLFY` |
| **WASM Hash** | `2fc6bcc24c8bb4f6a0646d2fd3fd9aee8a1126f39b593dba9745ad41d7a06f88` |
| **WASM Size** | 14,498 bytes |
| **Deploy tx** | [`be52af6018...`](https://stellar.expert/explorer/testnet/tx/be52af6018255608c7f82dc4a40e6fc4083f97752bce8efcb25ff85a764924a6) |
| **Admin** | `GB2BSYQS3FRJ5LZSSIDF3ZCSG5MKWJT5SZ3OZO4QRCAMCR357YAVPTWT` (`writz-deployer`) |
| **Deployed** | 2026-08-19 |

Verification keys set (regenerated from the range-checked circuits - IC lengths unchanged, but the key material itself differs from the superseded deployment since the constraint system changed):

| Circuit | IC length | Set tx |
|---------|-----------|--------|
| Deposit | 6 | [`81bb495360...`](https://stellar.expert/explorer/testnet/tx/81bb495360217ae5438f70a3311ff1ed6b9665d1cfffebc556c60cc09a7f1861) |
| BorrowRepay | 9 | [`ff1f320b5c...`](https://stellar.expert/explorer/testnet/tx/ff1f320b5c30eec4d936c300307ddd1c1b2a9f7615fdba9e21e51b717bb6e5cb) |
| Liquidation | 6 | [`5d4c843f73...`](https://stellar.expert/explorer/testnet/tx/5d4c843f732b3d78b0d73dfee174f16ad8aa3e1ca5cd5d4f4d41dd15d53a9924) |

**Verified:** `get_verification_key --circuit BorrowRepay` reads back IC length 9 with all four curve-point fields populated. ✓

> **Note:** These keys are from the development trusted setup (`pot15`). They were for testnet only.

### commitment-tree (retired 2026-11-02, superseded)

| Field | Value |
|---|---|
| **Contract ID** | `CDQCTFO3FK3M47QS47O2A4WLNPSQAQBSXBFPJ6RZEHFO5D7RY34FSBBP` |
| **WASM Hash** | `1acf95d04afb85c98f88b844e1b9eabbfa60965728e084e533b057e754896097` |
| **WASM Size** | 31,692 bytes |
| **Deploy tx** | [`4e88f6a592...`](https://stellar.expert/explorer/testnet/tx/4e88f6a592c688800210f33bca047c072cdc2ee988270eaae28f40a4340c69d3) |
| **Init tx** | [`0e71dc8304...`](https://stellar.expert/explorer/testnet/tx/0e71dc8304cd7cec65be60bf478988a51f71889861603ffaa2ab7a9da8eaabb2) |
| **Deployed** | 2026-08-19 |
| **Interface** | Adds `Config.paused` + `set_paused`, `set_spv_contract`, `set_zk_verifier`, `set_oracle`, `supply`/`withdraw` events (Tyler architecture pass, #26-adjacent) on top of the existing `enc_note` interface (#18) |

#### Configuration

| Parameter | Value |
|-----------|-------|
| `admin` | `GB2BSYQS3FRJ5LZSSIDF3ZCSG5MKWJT5SZ3OZO4QRCAMCR357YAVPTWT` (`writz-deployer`) |
| `spv_contract` | `CB2BD6QCSZVNZN5NLI7C5NF356WXVJDSXT6LVAQFWHHS4SZ4NCKKNIVA` |
| `zk_verifier` | `CBNZU23QGCZATJB2QMNF2K6IST2SVP7FSGCKASQNBULTWDWGANDBYLFY` |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (testnet USDC SAC - `USDC:GBBD47IF…`, DEX-liquid, 7 decimals) |
| `oracle` | `GB2BSYQS3FRJ5LZSSIDF3ZCSG5MKWJT5SZ3OZO4QRCAMCR357YAVPTWT` (stub - `writz-deployer`) |
| `min_confirmations` | `1` (testnet) |

**Verified:** `get_merkle_root` → `"2134e76ac5d21aab186c2be1dd8f84ee880a1e46eaf712f9d371b6df22191f3e"`, matching the Poseidon-2 empty Merkle tree root at depth 20. ✓

**Pool seeded:** 500 USDC supplied by `writz-deployer` - [`5241a90817...`](https://stellar.expert/explorer/testnet/tx/5241a908176a0ae32e0b1b8ce108608e51ae30dbe6f87e8c97aa69a95a025f21). `get_pool_state` → `total_supplied: 5,000,000,000` stroops (500 USDC), `total_borrowed: 0`. ✓

### writz-lend

| Field | Value |
|---|---|
| **Contract ID** | `CAAWVMDRUPEJNELSQ6RU2VMVX5EJLQ2E77T7IXDWGMW4DGSNAGECGSWR` |
| **WASM Hash** | `fcd672a16cb62393b7c24965c817076df0d219c402b8d8219f9ebf6fff7c9e0d` |
| **WASM Size** | 36,005 bytes |
| **Deploy tx** | [`0438ac105b...`](https://stellar.expert/explorer/testnet/tx/0438ac105beed426a5c24fa1168125bf9af83a2b81da15de593443c2e626b8e9) |
| **Init tx** | [`1e18318538...`](https://stellar.expert/explorer/testnet/tx/1e183185380df3be5284c13134f13df2eb9632868eeebd90c4d9d2ebd3c07738) |
| **Deployed** | 2026-08-19 |
| **Interface** | Adds `Config.paused` + `set_paused`, `set_keeper`, `set_keeper_stale_window`, `set_relayer`, `set_oracle`, `set_spv_contract`, keeper stale-window liquidation fallback, `supply`/`withdraw` events |

#### Configuration

| Parameter | Value |
|-----------|-------|
| `admin` | `GB2BSYQS3FRJ5LZSSIDF3ZCSG5MKWJT5SZ3OZO4QRCAMCR357YAVPTWT` (`writz-deployer`) |
| `spv_contract` | `CB2BD6QCSZVNZN5NLI7C5NF356WXVJDSXT6LVAQFWHHS4SZ4NCKKNIVA` |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| `oracle` | `GB2BSYQS3FRJ5LZSSIDF3ZCSG5MKWJT5SZ3OZO4QRCAMCR357YAVPTWT` (stub - `writz-deployer`) |
| `keeper` | `GB2BSYQS3FRJ5LZSSIDF3ZCSG5MKWJT5SZ3OZO4QRCAMCR357YAVPTWT` (`writz-deployer` - no separate keeper bot running on testnet yet) |
| `relayer` | `GB2BSYQS3FRJ5LZSSIDF3ZCSG5MKWJT5SZ3OZO4QRCAMCR357YAVPTWT` (`writz-deployer` - same caveat) |

**Verified:** `get_protocol_state` → `total_supplied: 0`, `total_borrowed: 0`, `last_keeper_heartbeat` set to init time. ✓

**Pool seeded:** 500 USDC supplied by `writz-deployer` - [`baf32ae36b...`](https://stellar.expert/explorer/testnet/tx/baf32ae36be8bd4d57a60b7e417115bc8064f103a52d5047614c2ffe5e2450e4). `get_protocol_state` → `total_supplied: 5,000,000,000` stroops (500 USDC). ✓

### End-to-End ZK Flow Test ✓ (2026-08-19, against that deployment)

**Test instance:** `CCCT2CQUOMICS3IULYYQKCZ6PBUMUKE7EA77NQPDHHHVLUPLNOVQR2UU`
**Token:** XLM native SAC (`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`)

Running `scripts/deploy/e2e_zkflow.js` against the new `zk-verifier`
(`CBNZU23Q…`) surfaced a real gap: the script's synthetic single-tx-block
header had always used `bits = 0`/`nonce = 0` (no actual mining), which the
*current* `bitcoin-spv` correctly rejects with `InsufficientProofOfWork` -
this only ever "worked" historically against a build that didn't yet
enforce real proof-of-work. Rather than weaken the shared production
`bitcoin-spv`'s checkpoint (which is anchored to real Bitcoin Signet
difficulty specifically to reject easy fake chains), the script now deploys
its **own throwaway `bitcoin-spv` per run** with an easy checkpoint
(`EASY_TEST_BITS = 0x207fffff`, same constant the Rust test suite uses) and
mines its test header for real against it. Production `bitcoin-spv`'s
security is unaffected.

| Step | Transaction |
|------|-------------|
| bitcoin-spv (test) deploy + initialize | [`9f0713766b…`](https://stellar.expert/explorer/testnet/tx/9f0713766b95ee183f11b452e63c628bb3d6ef8652fdae60d8762538061438e4) |
| bitcoin-spv (test) set_checkpoint (easy) | [`9829cc94ab…`](https://stellar.expert/explorer/testnet/tx/9829cc94ab1736ec5007ab3b2f96e9c74d9435bd5a37467e9aaf32319ef3da86) |
| initialize (commitment-tree test instance) | [`953e198668…`](https://stellar.expert/explorer/testnet/tx/953e198668f64d606b6f41a37152b78e57511693b1614507a9dc2f2f5abc99b4) |
| supply_usdc (500 XLM) | [`a2f0fa8db6…`](https://stellar.expert/explorer/testnet/tx/a2f0fa8db6c3ca51fd105af126d32d42c14967cf252e42812e0ba64804c2366f) |
| **deposit** (ZK proof ✓) | [`9d749fdc08…`](https://stellar.expert/explorer/testnet/tx/9d749fdc08f7ac48725479916653f566596affa059550e9fee6f3ad75b73e73f) |
| insert_commitment | [`4bc0a30a76…`](https://stellar.expert/explorer/testnet/tx/4bc0a30a76fee3bc2259363f441111bd5408dca667bf4735f789cef1e5b544fd) |
| **borrow** 200 XLM (ZK proof ✓) | [`33b50b0dc1…`](https://stellar.expert/explorer/testnet/tx/33b50b0dc1895896e1199f62efd2a2c21793b4ecf088e2297ea78b3b59504055) |
| **repay** 200 XLM (ZK proof ✓) | [`aa963eed8b…`](https://stellar.expert/explorer/testnet/tx/aa963eed8b7e00fc7d4804d4cb5938f2d9ed2a3466ea4b22f4b8ecfd4bc59b02) |

**What this confirms:** the freshly-generated `borrow_repay` verification
key (with the `is_borrow` soundness fix + the new collateral/price range
checks, both from the Elliot pass) correctly verifies real Groth16 proofs
from the current circuits - deposit, borrow, and a full repay all passed
on-chain against `zk-verifier` `CBNZU23Q…`. ✓

### Follow-ups this redeploy did not do

- **Doc sweep:** done - every non-historical reference to the superseded Contract IDs across `docs/`, `README.md`, `docs.json`, `mint.json`, `relayer/README.md`, and `packages/commitment-tree/README.md` now points at the current deployment; `scripts/check-docs-sync.mjs` reports zero drift. Test counts across all docs were re-synced from `docs/_data/facts.json` (191 contract tests + 60 bitcoin-script + 59 relayer + 29 circuits = 339 total) via `scripts/update-test-counts.mjs`.
- **Relayer live `.env`:** no relayer instance's real `.env` exists in this checkout (only `.env.example`, which had no hardcoded contract IDs to begin with) - nothing to update. If a deployed relayer instance exists elsewhere, its env needs the new `COMMITMENT_TREE_ID`/`WRITZ_LEND_ID` by hand.
- **`docs/developers/contract-reference.md` and a couple of quick-start/milestone-plan snippets** document function signatures and CLI calls (`set_vkey`, `verify_groth16`, commitment-tree/writz-lend `initialize` argument lists, a `bitcoin-spv::get_version` call) that don't match the actual current contract interfaces - this predates this redeploy and is a separate, larger doc-accuracy gap (API reference, not contract addresses). Contract IDs and test counts in those files are now correct; the signatures themselves were not rewritten here - flag if a full rewrite is wanted.

---

## Superseded deployment (2026-06-22 / 2026-06-30)

Left running per the migration runbook's default (no forced state transplant); kept here for history. No known funds are at risk on these - they predate real usage.

### bitcoin-spv

| Field | Value |
|---|---|
| **Contract ID** | `CAE5L7BO2GNF7MIZWXB2BTUMLYNIMQZUSWN2BWLZQS7HRHLOUSL6VLWJ` |
| **WASM Hash** | `cd7df01c483149dcde2db7921b51270329b980db0e8c605238dc2ce612bbe2e9` |
| **WASM Size** | 5,225 bytes |
| **Deploy tx** | [`8d2427337f...`](https://stellar.expert/explorer/testnet/tx/8d2427337f3907914841c7c0e8cfbe529992c229725d35a7903822e098f86986) |
| **First invocation** | [`c9aacc05b2...`](https://stellar.expert/explorer/testnet/tx/c9aacc05b298bd7306ad63c899da23fa563572f322e32159c5053b47127f4944) |
| **Deployed** | 2026-06-22 |

### Verified call

```bash
stellar contract invoke \
  --id CAE5L7BO2GNF7MIZWXB2BTUMLYNIMQZUSWN2BWLZQS7HRHLOUSL6VLWJ \
  --source writz-deployer \
  --network testnet \
  --send=yes \
  -- \
  verify_transaction \
  --headers '["010000000000000000000000000000000000000000000000000000000000000000000000e5d196bfb21caca9dbd654cafb3b4dc0c4882c8927d2eb300d9539dd0b93422800f153650000000000000000"]' \
  --merkle_proof '[]' \
  --tx_index 0 \
  --raw_tx '010000000000000000' \
  --min_confirmations 1
```

**Result:**
```json
{
  "block_hash": "72778d2b274a779441240c90f6faba8dfbfe75497393fb4f6c3b6e13821013c6",
  "confirmations": 1,
  "txid": "e5d196bfb21caca9dbd654cafb3b4dc0c4882c8927d2eb300d9539dd0b934228"
}
```

**Verified:** `txid` and `block_hash` match SHA256d values exactly. ✓

> **[SUPERSEDED]** This deployment predates the current contract build (pre-dates the `is_borrow`/range-check circuit fixes, the `paused` flag, and the `VerificationResult` → `SpvVerificationResult` rename). Use the "Current deployment" section above instead.

---

## zk-verifier (superseded)

| Field | Value |
|---|---|
| **Contract ID** | `CDV45GLXG4AOU6BDZSY5YHHVNGQIAYAPD3PUGXIIIYLIO6V2XGO6SMFV` |
| **WASM Hash** | `f3943a2b22c9d3e653735736803a1781bdc6802fbb02bf14550e3c1e072c1c77` |
| **WASM Size** | 11,781 bytes |
| **Deploy tx** | [`5e9e47a9c4...`](https://stellar.expert/explorer/testnet/tx/5e9e47a9c4dbb2e555e81c17114760e0c1aa530f21306a89e37515c6e2de693f) |
| **Admin** | `GB2BSYQS3FRJ5LZSSIDF3ZCSG5MKWJT5SZ3OZO4QRCAMCR357YAVPTWT` (`writz-deployer`) |
| **Deployed** | 2026-06-22 |

### Verification keys set

| Circuit | IC length | Set tx |
|---------|-----------|--------|
| Deposit | 6 | [`64488e2acc...`](https://stellar.expert/explorer/testnet/tx/64488e2accecc1051e7761d3c4359db4a448db891f6f58c2dfefa5a8a47097c2) |
| BorrowRepay | 9 | [`2f7e21ab5b...`](https://stellar.expert/explorer/testnet/tx/2f7e21ab5b67a5aa98d3036bfac823c06f79095336439e4a61c20604ebdcb7b8) |
| Liquidation | 6 | [`b5d6613498...`](https://stellar.expert/explorer/testnet/tx/b5d66134982611ffbdcba3b568de644698791c35ede4521f70469a66de043193) |

> **[SUPERSEDED]** VKs here are from the pre-range-check circuits - proofs generated by later circuits did NOT verify against this instance. Use the "Current deployment" section above.

---

## commitment-tree (superseded)

| Field | Value |
|---|---|
| **Contract ID** | `CC2OZ3LG5U6RE3U7QC2R5QMID5GHQBE7QXTJQ4ZSTP5W73WDTKQPRW7E` |
| **WASM Hash** | `679af82a7441649a69bdba3be88bd8ce1f4d6e9693d96c2e50a6d2196a117e1b` |
| **WASM Size** | 26,580 bytes |
| **Init tx** | [`1502ecb851...`](https://stellar.expert/explorer/testnet/tx/1502ecb851bf6109a66b37ed3d6fb80406379e1af58e97360d8b426079a99bfc) |
| **Deployed** | 2026-06-30 |
| **Interface** | `deposit`/`borrow`/`repay` carry `enc_note` (sealed recovery note, #18) |

### Configuration

| Parameter | Value |
|-----------|-------|
| `admin` | `GB2BSYQS3FRJ5LZSSIDF3ZCSG5MKWJT5SZ3OZO4QRCAMCR357YAVPTWT` (`writz-deployer`) |
| `spv_contract` | `CAE5L7BO2GNF7MIZWXB2BTUMLYNIMQZUSWN2BWLZQS7HRHLOUSL6VLWJ` |
| `zk_verifier` | `CDV45GLXG4AOU6BDZSY5YHHVNGQIAYAPD3PUGXIIIYLIO6V2XGO6SMFV` |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (testnet USDC SAC - `USDC:GBBD47IF…`, DEX-liquid, 7 decimals) |
| `min_confirmations` | `1` (testnet) |
| `min_deposit_satoshis` | `10,000` (0.0001 BTC - lowered for signet faucet testing) |
| `min_collateral_ratio_bp` | `15,000` (150%) |
| `liquidation_threshold_bp` | `12,000` (120%) |

### Verified call

```bash
stellar contract invoke \
  --id CC2OZ3LG5U6RE3U7QC2R5QMID5GHQBE7QXTJQ4ZSTP5W73WDTKQPRW7E \
  --source writz-deployer \
  --network testnet \
  -- \
  get_merkle_root
```

**Result:** `"2134e76ac5d21aab186c2be1dd8f84ee880a1e46eaf712f9d371b6df22191f3e"`

**Verified:** matches the Poseidon-2 empty Merkle tree root at depth 20. ✓

> **[SUPERSEDED]** Predates `paused`/setters/`supply`/`withdraw` events and the current `zk-verifier`'s keys. Use the "Current deployment" section above.

---

## writz-lend (superseded)

| Field | Value |
|---|---|
| **Contract ID** | `CCLH2GJYG3QSHZJI7V7VK3DNMNK3I3QJCECBSFGX3AC6CK4I7EF7ZJ2G` |
| **WASM Hash** | `43a60a269ecc20e62653513e45a7eb4f585258f112cd7d8fc4a4a3e814407f40` |
| **WASM Size** | 26,477 bytes |
| **Deploy tx** | [`4bf1edc3ee...`](https://stellar.expert/explorer/testnet/tx/4bf1edc3eea480e0b1aa568128e39ee103033ce2e50b995920e28d569337e044) |
| **Deployed** | 2026-06-22 |

> **[SUPERSEDED]** Predates `paused`/setters/`supply`/`withdraw` events and the keeper stale-window liquidation fallback. Use the "Current deployment" section above.

---

## P2WSH End-to-End Test (Bitcoin Signet)

**Script:** `bitcoin-script/scripts/e2e_testnet.mjs`  
**Run:** `node scripts/e2e_testnet.mjs --dry-run` · `node scripts/e2e_testnet.mjs` (live broadcast)  
**Date:** 2026-06-23  
**Network:** Bitcoin Signet (Blockstream Esplora)

### Deposit address

```
tb1q2ewa3444emmn80sxg9ncfsr9v8pn0cc2ae2fy5u2qqm4a4jewwhsqwjt2m
```

| Key | Value |
|-----|-------|
| Protocol pubkey | `031918f1cf7f7c5ce714251bc1c757ea9c855fb11fca316aec6108668379f231ed` |
| User pubkey | `02bbcf244d0b968684729fc7d82722466048e584907f045d8b8810d7f831655ad7` |
| CLTV timelock | `700,000` (fixed for test reproducibility; Signet tip ~310k) |
| User return addr | `tb1qx8kdpw7aj8v2dppxggfw9mm2ckjwvp7mx00325` |

### Live broadcast results ✓

| Field | Value |
|-------|-------|
| Funding tx | [`61deea44`](https://blockstream.info/signet/tx/61deea4439ecd6c325c5b23ecf4b27694ce3cb0474adbbcc6221968ecbd583a4) (89,631 sat to P2WSH) |
| Release tx | [`11932100`](https://blockstream.info/signet/tx/119321009b2f92dac8f25f6bcddb2ed6a3ae778e8748ec52910cce90742e4098) (88,131 sat → user) |
| TX size | 347 bytes / **149 vbytes** |
| Fee | 1,500 sat (10.1 sat/vbyte) |
| Witness items | 4: `[user_sig (72B), protocol_sig (71B), 0x01, redeemScript (114B)]` |

**What was verified:**
- P2WSH address derived correctly from (protocol_key, user_key, CLTV=700,000) ✓
- Both keys signed the PSBT independently (multi-party flow) ✓
- `finalizePathA` assembled witness `[user_sig, protocol_sig, 0x01, redeemScript]` correctly ✓
- Transaction broadcast and accepted by Bitcoin Signet mempool ✓

---

## End-to-End ZK Flow Test ✓

**Test instance:** `CDCH7C5TBJOZWIUKVSDGLWPTLTBIC55WH4447ZVIOA4NRDWKOXPVKOHB`  
**Token:** XLM native SAC (`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`)  
**Date:** 2026-06-22

| Step | Transaction |
|------|-------------|
| initialize | [`b6527209c4...`](https://stellar.expert/explorer/testnet/tx/b6527209c4b9a7dfafaad54232319161f649534ff4f22958bc979b1ada2bb599) |
| supply_usdc (500 XLM) | [`d340e51655...`](https://stellar.expert/explorer/testnet/tx/d340e51655b7d2ec3b2ac4fcf46a89f43fe13fb5bd457f756088927b2685540c) |
| **deposit** (ZK proof ✓) | [`ae3c8eeba4...`](https://stellar.expert/explorer/testnet/tx/ae3c8eeba4462872087f3ab11f0f737845b7af0d94fc400df01e725e4305e4db) |
| insert_commitment | [`32d263a550...`](https://stellar.expert/explorer/testnet/tx/32d263a5508efb006dfffc2535a19d89df0f6d636d639765f13c8290de5ce111) |
| **borrow** 200 XLM (ZK proof ✓) | [`046a116582...`](https://stellar.expert/explorer/testnet/tx/046a1165822ab754600174299a0a0fe5683c3939aef8efab2a6c28f8e21dd0df) |
| **repay** 200 XLM (ZK proof ✓) | [`11c94e34d8...`](https://stellar.expert/explorer/testnet/tx/11c94e34d8be2c8ea1836354fd178715d88ded5717ac0dea59943feaafb1e6ce) |

**What was verified on-chain:**
- Groth16 deposit proof: BN254 pairing check via `bn254.pairing_check` host function ✓
- Commitment inserted into Poseidon Merkle tree (root updated) ✓
- Groth16 borrow proof: collateral ratio enforced by ZK circuit (150% min) ✓
- USDC (XLM) transferred from pool to borrower ✓
- Groth16 repay proof: field-negation repay amount recovered correctly ✓
- Pool accounting updated after each operation ✓
- All proofs verified against `zk-verifier` contract `CDV45GLXG4AOU6BDZSY5YHHVNGQIAYAPD3PUGXIIIYLIO6V2XGO6SMFV` ✓

### Re-run after the `enc_note` interface change (#18)

The 2026-06-22 run above predates `enc_note`. `e2e_zkflow.js` was not updated
alongside the contract, so it failed at the deposit step until fixed (#15).
Re-verified against the current interface:

**Test instance:** `CBM5OUBYBICB3QB4T5PAGYUWWLZOIVWQCUHKV3HCSNZGB72GYM5Q5ID4`
**Token:** XLM native SAC (`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`)
**Date:** 2026-07-30 · whole run completes in about a minute

| Step | Transaction |
|------|-------------|
| initialize | [`aed32de63b…`](https://stellar.expert/explorer/testnet/tx/aed32de63bcb4888defb564f703e01eb50907732ee10f2b966a9b286b675a034) |
| supply_usdc (500 XLM) | [`512b91d750…`](https://stellar.expert/explorer/testnet/tx/512b91d750d39bdcc196b2ec38266b6e9ffc5f0ebda4573bd1a4ac1c76936ffa) |
| **deposit** (ZK proof ✓) | [`c3320d79f9…`](https://stellar.expert/explorer/testnet/tx/c3320d79f955ad35ad32ebae2d849024d6d69d597a0b355d8ec2ebb5e22f7e29) |
| insert_commitment | [`9fbed23db3…`](https://stellar.expert/explorer/testnet/tx/9fbed23db3b91e2520cf54ab54f715284d700fb011c16d2b64d5e9fade2635bb) |
| **borrow** 200 XLM (ZK proof ✓) | [`b7b83f7501…`](https://stellar.expert/explorer/testnet/tx/b7b83f750128df68b1cd2f91a375b6e5393d7daac764bba1fa87cf3484a6541a) |
| **repay** 200 XLM (ZK proof ✓) | [`261d8b14ab…`](https://stellar.expert/explorer/testnet/tx/261d8b14ab83414b712a0ba8a817ccbc0a6b36de2ef03896ea986beecdb82f14) |

Reproduction steps, build prerequisites, and the trusted-setup caveat:
[`docs/developers/runbook.md`](../../docs/developers/runbook.md).
