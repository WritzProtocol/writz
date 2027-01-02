#!/usr/bin/env node
/**
 * End-to-end check on a LOCAL Stellar network (no testnet, no real keys).
 *
 * Deploys bitcoin-spv and writz-lend through their constructors and runs a
 * real SPV-verified deposit, with supply and withdrawal of the pool. It also
 * runs the attacks the security remediation closed and expects each to fail:
 *   - a deposit claiming an output locked to another key, or with a timelock
 *     outside the allowed window (#177)
 *   - a deposit without a signature from the Bitcoin key it names, or with
 *     that signature replayed from another account (GHSA-862g)
 *   - the same Bitcoin output deposited into a second lender after the first,
 *     and into a lender deployed after that deposit
 *   - a deposit into a block whose transaction tree depth is not recorded yet
 *   - a deposit without its pre-signed liquidation transactions, or with one
 *     signature in the place of another
 *
 * Then two loans of the same depositor default, and each liquidation ends in
 * one of its two ways:
 *   - loan A is healthy but unpaid at its maturity. The keeper liquidates it,
 *     an account with no role publishes the protocol's signature for the
 *     selected liquidation transaction, that transaction is mined, and a third
 *     account settles the liquidation with its SPV proof
 *   - loan B falls below the liquidation threshold before its maturity. Its
 *     transaction is never co-signed, so after 144 blocks a third account
 *     refunds the keeper and the loan is active again
 *
 * The borrower's signatures come from `bitcoin-script`, as in the app, and are
 * compared with a second construction written out here. Bitcoin's own rules on
 * those transactions are checked elsewhere, against Bitcoin Core (`bun run
 * vectors:regtest` in bitcoin-script).
 *
 * What the deposit and that signature cost (instructions, bytes, transaction
 * size, resource fee) is printed from the simulation, which meters the Wasm
 * build.
 *
 * Unit tests run with mocked auth; this runs with real auth, including the
 * lending contract calling bitcoin-spv's outpoint registry on its own
 * behalf, with no registration step. The oracle is a mock with a price this
 * script sets (contracts/test-support/mock-oracle).
 *
 * Usage:
 *   docker run -d --rm --name writz-local-stellar -p 8000:8000 \
 *     stellar/quickstart:latest --local --enable rpc
 *   (cd bitcoin-script && bun install && bun run build)
 *   (cd contracts && for p in bitcoin-spv writz-lend mock-oracle; do stellar contract build --package $p; done)
 *   node scripts/deploy/e2e_local.mjs
 *
 * It refuses to run against anything but the local standalone network.
 */
import * as StellarSdk from '@stellar/stellar-sdk';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { deployWithConstructor } from './constructor_deploy.mjs';
import { secp256k1 } from '@noble/curves/secp256k1';

const {
  Keypair, Address, Contract, TransactionBuilder, Operation, Asset, xdr, nativeToScVal, scValToNative,
  rpc: SorobanRpc,
} = StellarSdk;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const bitcoinScript = createRequire(import.meta.url)(path.join(ROOT, 'bitcoin-script', 'dist', 'index.js'));
const WASM = (name) => fs.readFileSync(path.join(ROOT, 'contracts', 'target/wasm32v1-none/release', `${name}.wasm`));

const RPC_URL = process.env.RPC_URL ?? 'http://localhost:8000/soroban/rpc';
const FRIENDBOT = process.env.FRIENDBOT_URL ?? 'http://localhost:8000/friendbot';
const PASSPHRASE = 'Standalone Network ; February 2017';
if (process.env.NETWORK_PASSPHRASE && process.env.NETWORK_PASSPHRASE !== PASSPHRASE) {
  throw new Error('e2e_local only runs against the local standalone network');
}

const server = new SorobanRpc.Server(RPC_URL, { allowHttp: true });

// ── constants shared with the contracts ──────────────────────────────────────
const COLLATERAL = 1_000_000n;            // sats paid to the vault
const EASY_BITS = 0x207f_ffff;
const CHECKPOINT_HEIGHT = 100_000;
const DEPOSIT_HEIGHT = CHECKPOINT_HEIGHT + 1;   // the first mined header holds deposit A
const MATURITY_MARGIN = 4_320;                 // a loan matures this many blocks before its timelock
const MATURITY = DEPOSIT_HEIGHT + 10;          // of loan A
const TIMELOCK = MATURITY + MATURITY_MARGIN;
const LATER_TIMELOCK = DEPOSIT_HEIGHT + 52_560; // of loan B: ~1 year, so it never matures in this run
const CONFIRMATIONS = 6;
const SETTLEMENT_WINDOW = 144;
const MAX_HEADERS_PER_SUBMIT = 16;
const KEEPER_SCRIPT = Buffer.concat([Buffer.from([0x00, 0x14]), Buffer.alloc(20, 0x22)]); // P2WPKH
const PAYOUT_SCRIPT = Buffer.concat([Buffer.from([0x00, 0x14]), Buffer.alloc(20, 0x33)]); // P2WPKH
// Real Bitcoin keys: deposits must be signed by the key they name (GHSA-862g).
const USER_KEY = Buffer.alloc(32, 0x42);
const OTHER_KEY = Buffer.alloc(32, 0x77);
const PROTOCOL_KEY = Buffer.alloc(32, 0x11);
const PROTOCOL_PUBKEY = Buffer.from(secp256k1.getPublicKey(PROTOCOL_KEY, true));
const USER_PUBKEY = Buffer.from(secp256k1.getPublicKey(USER_KEY, true));
const OTHER_PUBKEY = Buffer.from(secp256k1.getPublicKey(OTHER_KEY, true));

// Error numbers, from writz-lend and from bitcoin-spv through its registry.
const ERR = {
  PositionNotActive: 9, PositionHealthy: 14, ScriptMismatch: 21, BadTimelock: 22, BadKeySig: 25, TimelockTooSoon: 30, NotKeeper: 37,
  EscrowNotOpen: 40, SettlementTxMismatch: 41, SettlementDeadlineNotReached: 43, RungCosigned: 44,
  LadderMissing: 60, LadderSignatureInvalid: 62, CosignTargetNotOpen: 67, RungNotSelected: 68, CosignatureInvalid: 69, AlreadyCosigned: 70,
  PositionNotClosed: 80,
};
const SPV_ERR = { BlockDepthUnknown: 33, OutpointAlreadyConsumed: 37 };

// ── output ───────────────────────────────────────────────────────────────────
let passed = 0;
const ok = (msg) => { passed++; console.log(`  ✓ ${msg}`); };
const check = (condition, msg) => { if (!condition) throw new Error(`not true: ${msg}`); ok(msg); };
const step = (msg) => console.log(`\n${msg}`);

// ── chain helpers ────────────────────────────────────────────────────────────
// The friendbot inside the quickstart image starts after the RPC reports healthy, so
// a fresh container answers 502 for a while. Retry instead of failing the run.
async function fund(pub) {
  let last = '';
  for (let attempt = 1; attempt <= 40; attempt++) {
    try {
      const res = await fetch(`${FRIENDBOT}?addr=${pub}`);
      if (res.ok) return;
      last = `${res.status} ${(await res.text()).slice(0, 120)}`;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`friendbot never became ready for ${pub}: ${last}`);
}

async function sendAndWait(tx) {
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error(`submit failed: ${JSON.stringify(sent.errorResult)}`);
  for (let i = 0; i < 60; i++) {
    const res = await server.getTransaction(sent.hash);
    if (res.status === 'SUCCESS') return res;
    if (res.status === 'FAILED') throw new Error(`tx ${sent.hash} failed`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`tx ${sent.hash} timed out`);
}

async function build(source, contractId, method, args) {
  const account = await server.getAccount(source.publicKey());
  return new TransactionBuilder(account, { fee: '10000000', networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();
}

/** Simulates a call and returns its decoded result, or throws with the contract error. */
async function simulate(source, contractId, method, args) {
  const sim = await server.simulateTransaction(await build(source, contractId, method, args));
  if (SorobanRpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return sim.result?.retval ? scValToNative(sim.result.retval) : undefined;
}

async function invoke(source, contractId, method, args) {
  const res = await invokeTx(source, contractId, method, args);
  return res.returnValue ? scValToNative(res.returnValue) : undefined;
}

/** Like `invoke`, but returns the confirmed transaction (with its events). */
async function invokeTx(source, contractId, method, args) {
  const tx = await build(source, contractId, method, args);
  const sim = await server.simulateTransaction(tx);
  if (SorobanRpc.Api.isSimulationError(sim)) throw new Error(`${method} simulation failed: ${sim.error}`);
  const prepared = SorobanRpc.assembleTransaction(tx, sim).build();
  prepared.sign(source);
  return sendAndWait(prepared);
}

/** Prints what the simulation says a call costs, and the size of its signed transaction. */
async function printResources(source, contractId, method, args) {
  const tx = await build(source, contractId, method, args);
  const sim = await server.simulateTransaction(tx);
  if (SorobanRpc.Api.isSimulationError(sim)) throw new Error(`${method} simulation failed: ${sim.error}`);
  const resources = sim.transactionData.build().resources();
  const footprint = resources.footprint();
  const signed = SorobanRpc.assembleTransaction(tx, sim).build();
  signed.sign(source);
  const figures = {
    instructions: resources.instructions(),
    'disk read bytes': resources.diskReadBytes(),
    'write bytes': resources.writeBytes(),
    'footprint entries': footprint.readOnly().length + footprint.readWrite().length,
    'transaction bytes': signed.toEnvelope().toXDR().length,
    'resource fee (stroops)': Number(sim.minResourceFee),
  };
  for (const [name, value] of Object.entries(figures)) console.log(`    ${name.padEnd(24)}${value.toLocaleString('en-US')}`);
}

/** Asserts a call is rejected with the given contract error number. */
async function expectError(source, contractId, method, args, errorNumber, what) {
  let message = '';
  try {
    await simulate(source, contractId, method, args);
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  if (!message.includes(`Error(Contract, #${errorNumber})`)) {
    throw new Error(`${what}: expected Error(Contract, #${errorNumber}), got: ${message || 'success'}`);
  }
  ok(`${what} is rejected (#${errorNumber})`);
}

// ── ScVal encoding ───────────────────────────────────────────────────────────
const addr = (pub) => Address.fromString(pub).toScVal();
const bytes = (buf) => xdr.ScVal.scvBytes(Buffer.from(buf));
const u32 = (n) => nativeToScVal(n, { type: 'u32' });
const i128 = (n) => nativeToScVal(n, { type: 'i128' });
const outpointOf = (txid, vout = 0) => nativeToScVal({ txid, vout }, { type: { txid: ['symbol', 'bytes'], vout: ['symbol', 'u32'] } });

// ── Bitcoin helpers ──────────────────────────────────────────────────────────
const sha256d = (d) => crypto.createHash('sha256').update(crypto.createHash('sha256').update(d).digest()).digest();

/** A BIP-137 signature (what a wallet's ECDSA "sign message" returns) over the
 * deposit authorization `spv-types::key_proof` rebuilds on-chain. */
function signDeposit(key, contractId, depositor, txidInternal) {
  const msg = Buffer.from(
    `Writz deposit\ncontract:${contractId}\ndepositor:${depositor}\ntxid:${Buffer.from(txidInternal).reverse().toString('hex')}`,
  );
  const magic = Buffer.from('Bitcoin Signed Message:\n');
  const framed = Buffer.concat([Buffer.from([magic.length]), magic, Buffer.from([msg.length]), msg]);
  const digest = sha256d(framed);
  const sig = secp256k1.sign(digest, key, { lowS: true });
  return Buffer.concat([Buffer.from([31 + sig.recovery]), Buffer.from(sig.toCompactRawBytes())]);
}

/** Minimal Bitcoin script number push, as `spv-types::script` encodes it. */
function scriptNumber(n) {
  const le = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) le.push(v % 256);
  if (le[le.length - 1] & 0x80) le.push(0);
  return Buffer.from([le.length, ...le]);
}

/** The Writz redeem script, as `spv-types::script` builds it. */
function writzRedeemScript(protocolPubkey, userPubkey, timelock) {
  const push33 = (k) => Buffer.concat([Buffer.from([0x21]), k]);
  return Buffer.concat([
    Buffer.from([0x63]), push33(protocolPubkey), Buffer.from([0xad]), push33(userPubkey), Buffer.from([0xac]),
    Buffer.from([0x67]), scriptNumber(timelock), Buffer.from([0xb1, 0x75]), push33(userPubkey), Buffer.from([0xac]),
    Buffer.from([0x68]),
  ]);
}

/** The Writz P2WSH scriptPubKey both lending contracts rebuild on deposit. */
function writzScriptPubKey(...args) {
  return Buffer.concat([Buffer.from([0x00, 0x20]), crypto.createHash('sha256').update(writzRedeemScript(...args)).digest()]);
}

const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const txOutput = (sats, spk) => {
  const value = Buffer.alloc(8);
  value.writeBigUInt64LE(sats);
  return Buffer.concat([value, Buffer.from([spk.length]), spk]);
};

/**
 * The signatures `deposit` asks for: by `key`, over the BIP 143 digest of each
 * of the 10 liquidation transactions `spv-types::ladder` rebuilds, each as
 * r || s || recovery id. Written out here, apart from `bitcoin-script`, so the
 * contract is checked against a second construction.
 */
function signLadder(key, { txidInternal, vout, sats, redeemScript, keeperSpk, payoutSpk }) {
  const outpoint = Buffer.concat([txidInternal, u32le(vout)]);
  const sequence = u32le(0xffff_fffd);
  const anchor = txOutput(240n, Buffer.from('51024e73', 'hex'));
  return [2000n, 3000n, 4000n, 5000n, 6000n, 7000n, 8000n, 8750n, 9500n, 10000n].map((bp) => {
    const gross = (sats * bp) / 10_000n;
    const outputs = Buffer.concat([
      txOutput(gross - 250n - 240n, keeperSpk),
      ...(sats > gross ? [txOutput(sats - gross, payoutSpk)] : []),
      anchor,
    ]);
    const value = Buffer.alloc(8);
    value.writeBigUInt64LE(sats);
    const digest = sha256d(Buffer.concat([
      u32le(3), sha256d(outpoint), sha256d(sequence), outpoint,
      Buffer.from([redeemScript.length]), redeemScript, value, sequence,
      sha256d(outputs), u32le(0), u32le(1), // locktime, SIGHASH_ALL
    ]));
    const sig = secp256k1.sign(digest, key, { lowS: true });
    return Buffer.concat([Buffer.from(sig.toCompactRawBytes()), Buffer.from([sig.recovery])]);
  });
}

function buildDepositTx(valueSat, spk) {
  const parts = [
    Buffer.from([1, 0, 0, 0]),                                  // version
    Buffer.from([1]), crypto.randomBytes(32), Buffer.alloc(4),  // 1 input, spending output 0 of some transaction
    Buffer.from([0]), Buffer.from([0xfe, 0xff, 0xff, 0xff]),    // empty scriptSig, sequence
    Buffer.from([1]),                                           // 1 output
  ];
  const value = Buffer.alloc(8); value.writeBigUInt64LE(valueSat);
  parts.push(value, Buffer.from([spk.length]), spk, Buffer.alloc(4)); // locktime
  return Buffer.concat(parts);
}

/** A coinbase without witness data: one input with a null previous outpoint. */
function buildCoinbaseTx(height) {
  const value = Buffer.alloc(8); value.writeBigUInt64LE(5_000_000_000n);
  const scriptSig = scriptNumber(height);
  const spk = Buffer.from([0x00, 0x14, ...crypto.randomBytes(20)]); // P2WPKH
  return Buffer.concat([
    Buffer.from([1, 0, 0, 0]),                                  // version
    Buffer.from([1]), Buffer.alloc(32), Buffer.from([0xff, 0xff, 0xff, 0xff]), // 1 input, null prevout
    Buffer.from([scriptSig.length]), scriptSig, Buffer.from([0xff, 0xff, 0xff, 0xff]), // height in scriptSig, sequence
    Buffer.from([1]), value, Buffer.from([spk.length]), spk,    // 1 output
    Buffer.alloc(4),                                            // locktime
  ]);
}

function bitsToTarget(bits) {
  const exponent = (bits >>> 24) & 0xff;
  const mantissa = BigInt(bits & 0x007f_ffff);
  return mantissa << BigInt(8 * (exponent - 3));
}

/** Mines an 80-byte header at the easy difficulty (about two attempts on average). */
function mineHeader(prevHash, merkleRoot, time) {
  const h = Buffer.alloc(80);
  h.writeUInt32LE(1, 0);
  prevHash.copy(h, 4);
  merkleRoot.copy(h, 36);
  h.writeUInt32LE(time, 68);
  h.writeUInt32LE(EASY_BITS, 72);
  const target = bitsToTarget(EASY_BITS);
  for (let nonce = 0; nonce < 1_000_000; nonce++) {
    h.writeUInt32LE(nonce, 76);
    if (BigInt('0x' + Buffer.from(sha256d(h)).reverse().toString('hex')) < target) return h;
  }
  throw new Error('could not mine a header');
}

/** Display byte order, which `bitcoin-script` takes and returns. */
const display = (txidInternal) => Buffer.from(txidInternal).reverse().toString('hex');

/** The chain `bitcoin-spv` follows: mines blocks on its tip and submits their headers. */
class Chain {
  constructor(submitter, spvId, tip) {
    Object.assign(this, { submitter, spvId, height: tip.height, hash: tip.hash, time: tip.time });
  }

  /** Mines one block per entry: a transaction to hold next to a coinbase, or null for an empty one. */
  async mine(txs) {
    const headers = [];
    const blocks = txs.map((rawTx) => {
      this.height += 1;
      this.time += 1;
      const coinbase = buildCoinbaseTx(this.height);
      const root = rawTx ? sha256d(Buffer.concat([sha256d(coinbase), sha256d(rawTx)])) : sha256d(coinbase);
      const header = mineHeader(this.hash, root, this.time);
      headers.push(header);
      this.hash = sha256d(header);
      return { height: this.height, hash: this.hash, coinbase, rawTx };
    });
    for (let i = 0; i < headers.length; i += MAX_HEADERS_PER_SUBMIT) {
      const batch = headers.slice(i, i + MAX_HEADERS_PER_SUBMIT);
      await invoke(this.submitter, this.spvId, 'submit_headers', [xdr.ScVal.scvVec(batch.map(bytes))]);
    }
    return blocks;
  }

  mineTo(height) {
    return this.mine(Array(height - this.height).fill(null));
  }
}

/** Records how deep a block's transaction tree is, which a proof in that block needs. */
const registerDepth = (source, spvId, block) => invoke(source, spvId, 'register_block_depth', [
  bytes(block.hash), bytes(block.coinbase), xdr.ScVal.scvVec([bytes(sha256d(block.rawTx))]),
]);

/** The proof arguments of the transaction a block holds: the second of two leaves. */
const proofArgs = (block) => [bytes(block.hash), xdr.ScVal.scvVec([bytes(sha256d(block.coinbase))]), u32(1)];

/** A deposit of `COLLATERAL` under `timelock`, with the 10 rungs of its ladder from `bitcoin-script`. */
function buildVault(timelock) {
  const script = writzScriptPubKey(PROTOCOL_PUBKEY, USER_PUBKEY, timelock);
  const rawTx = buildDepositTx(COLLATERAL, script);
  const txid = sha256d(rawTx);
  const network = { messagePrefix: '', bech32: 'bcrt', bip32: { public: 0, private: 0 }, pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef };
  const rungs = bitcoinScript.buildLadder({
    txid: display(txid), vout: 0, valueSats: COLLATERAL, userPubkey: USER_PUBKEY, protocolPubkey: PROTOCOL_PUBKEY,
    timelockHeight: timelock, keeperScript: KEEPER_SCRIPT, payoutScript: PAYOUT_SCRIPT, network,
  });
  const { signer } = bitcoinScript.keyPairFromPrivkey(USER_KEY, network);
  for (const rung of rungs) rung.psbt.signInput(0, signer);
  const byHand = {
    txidInternal: txid, vout: 0, sats: COLLATERAL, redeemScript: writzRedeemScript(PROTOCOL_PUBKEY, USER_PUBKEY, timelock),
    keeperSpk: KEEPER_SCRIPT, payoutSpk: PAYOUT_SCRIPT,
  };
  return {
    timelock, script, rawTx, txid, rungs, byHand,
    outpoint: outpointOf(txid),
    ladder: bitcoinScript.ladderSubmission(rungs, USER_PUBKEY),
    cosignatures: signLadder(PROTOCOL_KEY, byHand),
  };
}

// ── the run ──────────────────────────────────────────────────────────────────
async function main() {
  step('Accounts');
  const admin = Keypair.random();
  const borrower = Keypair.random();
  const attacker = Keypair.random();
  const keeper = Keypair.random();
  await Promise.all([admin, borrower, attacker, keeper].map((k) => fund(k.publicKey())));
  ok('funded admin, borrower, attacker and keeper through the local friendbot');

  step('Token (the native asset stands in for USDC)');
  const nativeSac = Asset.native().contractId(PASSPHRASE);
  try {
    const account = await server.getAccount(admin.publicKey());
    const tx = new TransactionBuilder(account, { fee: '1000000', networkPassphrase: PASSPHRASE })
      .addOperation(Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeCreateContract(new xdr.CreateContractArgs({
          contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAsset(Asset.native().toXDRObject()),
          executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
        })),
        auth: [],
      })).setTimeout(60).build();
    const sim = await server.simulateTransaction(tx);
    if (!SorobanRpc.Api.isSimulationError(sim)) {
      const prepared = SorobanRpc.assembleTransaction(tx, sim).build();
      prepared.sign(admin);
      await sendAndWait(prepared);
    }
  } catch { /* already deployed */ }
  ok(`native asset contract ${nativeSac}`);

  step('Deploy through constructors (no separate initialize transaction)');
  const deployer = { server, networkPassphrase: PASSPHRASE, keypair: admin };
  const spvId = await deployWithConstructor({
    ...deployer, wasm: WASM('bitcoin_spv'), constructorArgs: [addr(admin.publicKey()), u32(EASY_BITS), u32(90 * 17_280), u32(90 * 17_280)],
  });
  ok(`bitcoin-spv  ${spvId}`);
  const oracleId = await deployWithConstructor({ ...deployer, wasm: WASM('mock_oracle'), constructorArgs: [] });
  ok(`mock oracle  ${oracleId}`);
  const deployLender = () => deployWithConstructor({
    ...deployer, wasm: WASM('writz_lend'),
    constructorArgs: [
      addr(admin.publicKey()), addr(spvId), addr(nativeSac), addr(oracleId),
      addr(keeper.publicKey()), bytes(KEEPER_SCRIPT), addr(admin.publicKey()), bytes(PROTOCOL_PUBKEY),
      u32(CONFIRMATIONS), nativeToScVal(100_000n, { type: 'u64' }), u32(180 * 17_280),
    ],
  });
  const lendId = await deployLender();
  ok(`writz-lend  ${lendId}`);
  const secondLendId = await deployLender();
  ok(`second writz-lend  ${secondLendId}`);

  step('Bitcoin side: a checkpoint, then a block with each deposit and its confirmations');
  const loanA = buildVault(TIMELOCK);
  const loanB = buildVault(LATER_TIMELOCK);
  for (const { ladder, byHand } of [loanA, loanB]) {
    const second = signLadder(USER_KEY, byHand);
    if (!ladder.every((sig, i) => sig.equals(second[i]))) throw new Error('bitcoin-script signed other liquidation transactions');
  }
  ok('bitcoin-script signs the same 10 liquidation transactions as the construction in this script');
  const now = Math.floor(Date.now() / 1000);
  const checkpointHash = crypto.randomBytes(32);
  await invoke(admin, spvId, 'set_checkpoint', [
    addr(admin.publicKey()), u32(CHECKPOINT_HEIGHT), bytes(checkpointHash), u32(EASY_BITS), u32(now - 3600), u32(now - 7200),
  ]);
  const chain = new Chain(admin, spvId, { height: CHECKPOINT_HEIGHT, hash: checkpointHash, time: now - 600 });
  const [blockA, blockB] = await chain.mine([loanA.rawTx, loanB.rawTx, ...Array(CONFIRMATIONS - 1).fill(null)]);
  ok('bitcoin-spv accepted the header chain (proof-of-work and parentage checked on-chain)');

  step('Lending pool');
  const supplied = 10_000_000_000n;
  await invoke(admin, lendId, 'supply_usdc', [addr(admin.publicKey()), i128(supplied)]);
  ok('pool funded');
  await invoke(admin, lendId, 'withdraw_supply', [addr(admin.publicKey()), i128(1_000_000_000n)]);
  const balance = await simulate(admin, lendId, 'get_supply_balance', [addr(admin.publicKey())]);
  if (BigInt(balance) !== supplied - 1_000_000_000n) throw new Error(`unexpected supply balance ${balance}`);
  ok('a lender withdrew part of their supply and the balance followed');

  step('Deposit: real SPV verification');
  const { txid, outpoint } = loanA;
  const signFor = (key, contractId, who = borrower.publicKey(), id = txid) => signDeposit(key, contractId, who, id);
  // The same ladder for every lender: they share the keeper and the protocol key.
  const depositArgs = (contractId, {
    loan = loanA, block = blockA, pubkey = USER_PUBKEY, timelock = loan.timelock, script = loan.script,
    keySig = signFor(USER_KEY, contractId, borrower.publicKey(), loan.txid), ladder = loan.ladder,
  } = {}) => [
    addr(borrower.publicKey()), ...proofArgs(block), bytes(loan.rawTx),
    bytes(script), u32(timelock), bytes(pubkey), bytes(keySig), bytes(PAYOUT_SCRIPT), xdr.ScVal.scvVec(ladder.map(bytes)),
  ];
  await expectError(borrower, lendId, 'deposit', depositArgs(lendId), SPV_ERR.BlockDepthUnknown,
    "a deposit before the block's tree depth is recorded");
  const depth = await registerDepth(borrower, spvId, blockA);
  if (Number(depth) !== 1) throw new Error(`unexpected block depth ${depth}`);
  ok("a non-admin account recorded the block's tree depth from its coinbase (depth 1)");
  await expectError(borrower, lendId, 'deposit', depositArgs(lendId, { keySig: signFor(OTHER_KEY, lendId) }), ERR.BadKeySig,
    "a deposit of someone else's Writz output, without their Bitcoin key");
  await expectError(borrower, lendId, 'deposit', depositArgs(lendId, { keySig: signFor(USER_KEY, lendId, attacker.publicKey()) }), ERR.BadKeySig,
    'a key proof replayed from another account');
  await expectError(borrower, lendId, 'deposit', depositArgs(lendId, { pubkey: OTHER_PUBKEY, keySig: signFor(OTHER_KEY, lendId) }), ERR.ScriptMismatch,
    'a deposit claiming an output locked to another Bitcoin key');
  // The script commits to the same timelock, or the script check answers first.
  const earlyTimelock = DEPOSIT_HEIGHT + 1_007;
  await expectError(borrower, lendId, 'deposit', depositArgs(lendId, {
    timelock: earlyTimelock, script: writzScriptPubKey(PROTOCOL_PUBKEY, USER_PUBKEY, earlyTimelock),
  }), ERR.BadTimelock,
    'a deposit whose timelock opens under 1,008 blocks after confirmation');
  await expectError(borrower, lendId, 'deposit', depositArgs(lendId, { ladder: [] }), ERR.LadderMissing,
    'a deposit without its pre-signed liquidation transactions');
  await expectError(borrower, lendId, 'deposit', depositArgs(lendId, { ladder: [loanA.ladder[1], ...loanA.ladder.slice(1)] }), ERR.LadderSignatureInvalid,
    'a liquidation transaction with the signature of another');
  console.log(`  cost of the deposit (writz-lend is ${WASM('writz_lend').length.toLocaleString('en-US')} bytes, bitcoin-spv ${WASM('bitcoin_spv').length.toLocaleString('en-US')}):`);
  await printResources(borrower, lendId, 'deposit', depositArgs(lendId));
  await invoke(borrower, lendId, 'deposit', depositArgs(lendId));
  ok('deposit to the depositor\'s own Writz script accepted');
  const writzNamespace = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Writz')]);
  if (!(await simulate(admin, spvId, 'is_outpoint_consumed', [writzNamespace, bytes(txid), u32(0)]))) {
    throw new Error('the deposit output was not recorded in the outpoint registry');
  }
  ok('the deposit output is now recorded in bitcoin-spv (the lending contract called the registry with real auth)');
  const stored = await simulate(admin, lendId, 'get_ladder', [outpoint]);
  if (stored?.sigs.length !== 10 || !stored.sigs.every((sig, i) => loanA.ladder[i].equals(Buffer.from(sig)))) {
    throw new Error('get_ladder does not return the signatures of the deposit');
  }
  ok('get_ladder returns the 10 signatures');
  await registerDepth(borrower, spvId, blockB);
  await invoke(borrower, lendId, 'deposit', depositArgs(lendId, { loan: loanB, block: blockB }));
  const position = (loan) => simulate(admin, lendId, 'get_position', [loan.outpoint]);
  check((await position(loanA)).maturity_height === MATURITY && (await position(loanB)).maturity_height === LATER_TIMELOCK - MATURITY_MARGIN,
    `each loan matures ${MATURITY_MARGIN} blocks before its timelock: A at ${MATURITY}, B at ${LATER_TIMELOCK - MATURITY_MARGIN}`);

  await expectError(borrower, secondLendId, 'deposit', depositArgs(secondLendId), SPV_ERR.OutpointAlreadyConsumed,
    'the same output deposited into a second lender');
  const laterLendId = await deployLender();
  await expectError(borrower, laterLendId, 'deposit', depositArgs(laterLendId), SPV_ERR.OutpointAlreadyConsumed,
    'the same output deposited into a lender deployed after the deposit, with no setup call');

  // ── the two defaults ──
  const status = async (loan) => (await position(loan)).status[0];
  const escrowStatus = async (loan) => (await simulate(admin, lendId, 'get_escrow', [loan.outpoint])).status[0];
  const totals = () => simulate(admin, lendId, 'get_pool_totals', []);
  const tokens = async (who) => BigInt(await simulate(admin, nativeSac, 'balance', [addr(who)]));
  const setPrice = (usd) => invoke(admin, oracleId, 'set_usd', [u32(usd)]);
  const borrowArgs = (loan, amount) => [addr(borrower.publicKey()), loan.outpoint, i128(amount)];
  const liquidateArgs = (who, loan) => [addr(who.publicKey()), loan.outpoint, i128(3_000_000_000n)];
  const cosignArgs = (loan, rung, sig = loan.cosignatures[rung]) => [addr(attacker.publicKey()), loan.outpoint, u32(rung), bytes(sig)];
  const rungTx = async (loan, rung) => Buffer.from(await simulate(admin, lendId, 'get_rung_tx', [loan.outpoint, u32(rung)]));
  const openedEvent = (res) => res.events.contractEventsXdr.flat()
    .map((event) => event.body().v0())
    .filter((body) => scValToNative(body.topics()[0]) === 'liquidation_opened')
    .map((body) => scValToNative(body.data()))[0];

  step('Borrow on both loans');
  await setPrice(60_000);
  for (const loan of [loanA, loanB]) await invoke(borrower, lendId, 'borrow', borrowArgs(loan, 2_000_000_000n));
  ok('the depositor borrowed 200 on each loan, against 600 of collateral');
  await expectError(keeper, lendId, 'liquidate', liquidateArgs(keeper, loanA), ERR.PositionHealthy,
    'the liquidation of a healthy loan before its maturity');
  await expectError(attacker, lendId, 'publish_rung_cosignature', cosignArgs(loanA, 2), ERR.CosignTargetNotOpen,
    'a co-signature with no liquidation open');

  step(`Loan A: unpaid at its maturity, block ${MATURITY}`);
  await chain.mineTo(MATURITY);
  await expectError(borrower, lendId, 'borrow', borrowArgs(loanA, 1n), ERR.TimelockTooSoon, 'a borrow at maturity');
  await expectError(attacker, lendId, 'liquidate', liquidateArgs(attacker, loanA), ERR.NotKeeper, 'a liquidation by an account that is not the keeper');
  const quote = await simulate(keeper, lendId, 'quote_liquidation', [loanA.outpoint]);
  const { rung } = quote;
  check(quote.trigger[0] === 'Maturity' && rung === 2, 'the quote gives maturity as the reason, with the loan still healthy, and selects rung 2 (40% of the collateral)');
  const opened = await invokeTx(keeper, lendId, 'liquidate', liquidateArgs(keeper, loanA));
  const receipt = scValToNative(opened.returnValue);
  const event = openedEvent(opened);
  const selected = loanA.rungs[rung];
  check(event?.rung === rung && display(event.rung_txid) === selected.txid && display(receipt.rung_txid) === selected.txid,
    'the keeper opened the liquidation, and its event names the rung and the txid bitcoin-script computed');
  check((await status(loanA)) === 'Liquidating' && (await totals()).pending_liquidation === receipt.debt,
    'the debt is pending, backed by the keeper\'s USDC in escrow');

  step('Loan B: below the liquidation threshold before its maturity');
  await setPrice(23_900);
  const keeperBefore = await tokens(keeper.publicKey());
  const openedB = await invokeTx(keeper, lendId, 'liquidate', liquidateArgs(keeper, loanB));
  const receiptB = scValToNative(openedB.returnValue);
  check(receiptB.trigger[0] === 'Price' && receiptB.rung === 8, 'the keeper opened the liquidation at 23,900 and the contract selected rung 8');
  await setPrice(60_000);

  step('Loan A: the co-signature of the selected transaction');
  await expectError(attacker, lendId, 'publish_rung_cosignature', cosignArgs(loanA, rung + 1), ERR.RungNotSelected,
    'a co-signature of a transaction the contract did not select');
  await expectError(attacker, lendId, 'publish_rung_cosignature', cosignArgs(loanA, rung, loanA.ladder[rung]), ERR.CosignatureInvalid,
    'a co-signature by a key other than the protocol key');
  if ((await simulate(admin, lendId, 'get_liquidation_tx', [outpoint])) != null) throw new Error('a transaction was returned before its co-signature');
  console.log('  cost of the co-signature:');
  await printResources(attacker, lendId, 'publish_rung_cosignature', cosignArgs(loanA, rung));
  await invoke(attacker, lendId, 'publish_rung_cosignature', cosignArgs(loanA, rung));
  check(await simulate(admin, lendId, 'is_rung_cosigned', [outpoint]), 'an account that is neither the relayer nor the keeper published the co-signature');
  await expectError(attacker, lendId, 'publish_rung_cosignature', cosignArgs(loanA, rung), ERR.AlreadyCosigned, 'a second co-signature');
  await expectError(admin, lendId, 'publish_release_psbt', [addr(admin.publicKey()), outpoint, bytes(Buffer.from('70736274ff', 'hex'))],
    ERR.PositionNotClosed, 'a release published by the relayer while the position is in liquidation');

  // Version, marker and flag, inputs and outputs, the witness, locktime.
  const unsigned = await rungTx(loanA, rung);
  const der = (sig) => Buffer.from([...secp256k1.Signature.fromCompact(sig.subarray(0, 64)).toDERRawBytes(), 0x01]);
  const witness = [der(loanA.ladder[rung]), der(loanA.cosignatures[rung]), Buffer.from([0x01]), loanA.byHand.redeemScript];
  const expectedTx = Buffer.concat([
    unsigned.subarray(0, 4), Buffer.from([0x00, 0x01]), unsigned.subarray(4, -4),
    Buffer.from([witness.length]), ...witness.flatMap((item) => [Buffer.from([item.length]), item]), unsigned.subarray(-4),
  ]);
  const signedTx = Buffer.from(await simulate(admin, lendId, 'get_liquidation_tx', [outpoint]));
  const fromPackage = bitcoinScript.finalizeRung(selected, loanA.ladder[rung], loanA.cosignatures[rung]).toBuffer();
  check(signedTx.equals(expectedTx) && signedTx.equals(fromPackage),
    'get_liquidation_tx returns that transaction with both signatures, ready to broadcast');

  step('Loan A: another transaction does not settle it');
  await expectError(attacker, lendId, 'settle_liquidation', [outpoint, ...proofArgs(blockA), bytes(loanA.rawTx)], ERR.SettlementTxMismatch,
    'a settlement with a valid proof of another transaction');

  step(`Loan B: no co-signature, and a refund ${SETTLEMENT_WINDOW} blocks later`);
  const deadline = receiptB.deadline_height;
  check(deadline === MATURITY + SETTLEMENT_WINDOW, `its deadline is block ${deadline}, ${SETTLEMENT_WINDOW} above the tip it opened at`);
  await chain.mineTo(deadline - 1);
  await expectError(attacker, lendId, 'refund_liquidation', [loanB.outpoint], ERR.SettlementDeadlineNotReached,
    'a refund one block before the deadline');
  await chain.mineTo(deadline);
  // Both liquidations opened at the same tip, so this one is past its deadline too.
  await expectError(attacker, lendId, 'refund_liquidation', [outpoint], ERR.RungCosigned, 'a refund of a co-signed liquidation');
  await invoke(attacker, lendId, 'refund_liquidation', [loanB.outpoint]);
  const reopened = await position(loanB);
  check(reopened.status[0] === 'Active' && reopened.usdc_debt >= receiptB.debt && (await escrowStatus(loanB)) === 'Refunded',
    'an account with no role refunded it, and the loan is active again with its debt');
  const fees = BigInt(openedB.resultXdr.feeCharged().toString());
  check((await tokens(keeper.publicKey())) === keeperBefore - fees, 'the keeper got back everything it had paid');
  await expectError(attacker, lendId, 'publish_rung_cosignature', cosignArgs(loanB, 8), ERR.CosignTargetNotOpen,
    'a co-signature after the refund');

  step('Loan A: its transaction confirms on Bitcoin and settles the liquidation');
  const [settlementBlock] = await chain.mine([unsigned, ...Array(CONFIRMATIONS - 1).fill(null)]);
  await registerDepth(attacker, spvId, settlementBlock);
  const settleArgs = [outpoint, ...proofArgs(settlementBlock), bytes(unsigned)];
  const before = await totals();
  const borrowerBefore = await tokens(borrower.publicKey());
  const poolBefore = await tokens(lendId);
  await invoke(attacker, lendId, 'settle_liquidation', settleArgs);
  const after = await totals();
  check((await status(loanA)) === 'Liquidated' && (await escrowStatus(loanA)) === 'Settled', 'an account with no role settled it with the proof');
  // Loan B keeps earning interest meanwhile, and the reserve's share of it
  // leaves `available`. Rounding can move each of the two by a stroop or so.
  const gained = after.available + after.reserve_usdc - before.available - before.reserve_usdc;
  const drift = gained - receipt.debt;
  check(after.pending_liquidation === 0n && drift >= -5n && drift <= 5n && (await position(loanA)).usdc_debt === 0n,
    'the debt is paid and the pool can lend it again');
  check(receipt.overshoot > 0n && (await tokens(borrower.publicKey())) === borrowerBefore + receipt.overshoot && (await tokens(lendId)) === poolBefore - receipt.overshoot,
    'what the keeper paid above the debt went to the depositor, and the rest stayed in the pool');
  await expectError(attacker, lendId, 'settle_liquidation', settleArgs, ERR.EscrowNotOpen, 'a second settlement');
  await expectError(keeper, lendId, 'liquidate', liquidateArgs(keeper, loanA), ERR.PositionNotActive, 'a second liquidation of the same loan');

  console.log(`\nAll ${passed} checks passed on the local network.`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(`\nFAILED: ${e instanceof Error ? e.message : JSON.stringify(e)}`); process.exit(1); });
