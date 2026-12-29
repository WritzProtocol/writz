/**
 * Checks the ladder vectors against a Bitcoin Core regtest node.
 *
 *   BITCOIN_RPC_URL=http://user:password@127.0.0.1:18443 bun run vectors:regtest
 *
 * The node must be version 28 or later (pay-to-anchor and version 3 relay) and
 * run with -minrelaytxfee=0.00001, the 1 sat/vbyte the rung fee must cover.
 * Newer releases default to a tenth of that.
 *
 * For every `witness` vector:
 *   1. Core's script interpreter verifies the committed bytes as they are.
 *   2. The same rung, rebuilt on a live deposit, passes `testmempoolaccept`.
 * Then one rung is mined with a child that spends its anchor, and a rung signed
 * over another amount is refused.
 */

import { readFileSync } from 'node:fs';
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { deriveDepositAddress } from '../src/address.js';
import { keyPairFromPrivkey } from '../src/keys.js';
import { buildLadder, finalizeRung, rungWitness, ANCHOR_SATS, P2A_SCRIPT } from '../src/ladder.js';
import type { LadderRung } from '../src/ladder.js';
import { VECTORS_PATH } from './ladder_vectors.js';
import type { LadderTxVector, Vector, VectorFile, WitnessVector } from './ladder_vectors.js';

const MIN_CORE_VERSION = 280_000;
const RELAY_FEE_BTC_PER_KVB = 0.00001;
const NODE_WAIT_MS = 60_000;
/** One funding in four matches both signature lengths, so this many misses means a defect. */
const MAX_FUNDING_TRIES = 500;
/** The rung that is mined and whose anchor is spent. */
const MINED = 'witness-main-rung-3';
const SCRIPT_FAILURE = /^(mempool|mandatory)-script-verify-flag-failed \(/;

const network = bitcoin.networks.regtest;
const { SIGHASH_ALL } = bitcoin.Transaction;

const bytes = (value: string): Buffer => Buffer.from(value, 'hex');
const seedKey = (label: string) => keyPairFromPrivkey(bitcoin.crypto.sha256(Buffer.from(label)), network);

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

// ── RPC ──────────────────────────────────────────────────────────────────────

/** Splits the credentials out of the URL, so that no error can print them. */
function rpcEndpoint(): { url: string; authorization: string } {
  const value = process.env.BITCOIN_RPC_URL;
  assert(value, 'BITCOIN_RPC_URL is not set');
  assert(URL.canParse(value), 'BITCOIN_RPC_URL is not a valid URL');
  const url = new URL(value);
  const authorization = `Basic ${btoa(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`)}`;
  url.username = '';
  url.password = '';
  return { url: url.href, authorization };
}

const { url, authorization } = rpcEndpoint();

async function rpc<T>(method: string, ...params: unknown[]): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '1.0', id: method, method, params }),
    signal: AbortSignal.timeout(30_000),
  });
  assert(response.status !== 401, 'the node refused the RPC credentials');
  const { result, error } = (await response.json()) as { result: T; error: { message: string } | null };
  assert(!error, `${method}: ${error?.message}`);
  return result;
}

async function waitForNode(): Promise<void> {
  const deadline = Date.now() + NODE_WAIT_MS;
  for (;;) {
    try {
      await rpc('getblockcount');
      return;
    } catch (error) {
      if (Date.now() > deadline) throw new Error(`no Bitcoin Core node answered in ${NODE_WAIT_MS / 1000} s`, { cause: error });
      await Bun.sleep(1_000);
    }
  }
}

interface MempoolVerdict {
  allowed: boolean;
  vsize?: number;
  'reject-reason'?: string;
}

async function testAccept(tx: bitcoin.Transaction): Promise<MempoolVerdict> {
  const [verdict] = await rpc<MempoolVerdict[]>('testmempoolaccept', [tx.toHex()]);
  assert(verdict, 'testmempoolaccept returned nothing');
  return verdict;
}

// ── Coins ────────────────────────────────────────────────────────────────────

const miner = seedKey('writz ladder test miner');
const minerPayment = bitcoin.payments.p2wpkh({ pubkey: miner.publicKey, network });
const minerScript = minerPayment.output!;

interface Coin {
  txid: string;
  value: number;
}

/** `count` spendable block rewards. */
async function mineCoins(count: number): Promise<Coin[]> {
  const hashes = await rpc<string[]>('generatetoaddress', count + 100, minerPayment.address);
  const coins: Coin[] = [];
  for (const hash of hashes.slice(0, count)) {
    const { tx } = await rpc<{ tx: { txid: string; vout: { value: number }[] }[] }>('getblock', hash, 2);
    coins.push({ txid: tx[0]!.txid, value: Math.round(tx[0]!.vout[0]!.value * 1e8) });
  }
  return coins;
}

/** Spends the P2WPKH input at `index`, held by the miner key. */
function signMinerInput(tx: bitcoin.Transaction, index: number, value: number): void {
  const scriptCode = bitcoin.payments.p2pkh({ pubkey: miner.publicKey }).output!;
  const signature = miner.signer.sign(tx.hashForWitnessV0(index, scriptCode, value, SIGHASH_ALL));
  tx.setWitness(index, [bitcoin.script.signature.encode(signature, SIGHASH_ALL), miner.publicKey]);
}

const internal = (txid: string): Buffer => bytes(txid).reverse();

/** Pays `sats` to `script` at output 0. `nonce` moves the change, and so the txid. */
function fundingTx(coin: Coin, script: Buffer, sats: number, nonce: number): bitcoin.Transaction {
  const tx = new bitcoin.Transaction();
  tx.version = 2;
  tx.addInput(internal(coin.txid), 0);
  tx.addOutput(script, sats);
  tx.addOutput(minerScript, coin.value - sats - 1_000 - nonce);
  signMinerInput(tx, 0, coin.value);
  return tx;
}

// ── Rungs ────────────────────────────────────────────────────────────────────

const file = JSON.parse(readFileSync(VECTORS_PATH, 'utf8')) as VectorFile;
const witnessVectors = file.vectors.filter((v): v is Vector & WitnessVector => v.kind === 'witness');

function ladderTx(id: string): LadderTxVector {
  const vector = file.vectors.find((v) => v.id === id);
  assert(vector?.kind === 'ladder_tx', `no ladder_tx vector named ${id}`);
  return vector;
}

function vaultOf({ input }: LadderTxVector) {
  return deriveDepositAddress(
    {
      protocolPubkey: bytes(input.protocol_pubkey),
      userPubkey: bytes(input.user_pubkey),
      timelockHeight: input.timelock_height,
    },
    network,
  );
}

function sign65(label: string, digest: Buffer): Buffer {
  const { signature, recoveryId } = ecc.signRecoverable(digest, seedKey(label).signer.privateKey!);
  return Buffer.concat([signature, Buffer.from([recoveryId])]);
}

interface LiveRung {
  funding: bitcoin.Transaction;
  rung: LadderRung;
  signed: bitcoin.Transaction;
}

/** Lengths of the two signatures: they change with the outpoint, and the vsize with them. */
const signatureLengths = (witness: { length: number }[]): string => `${witness[0]!.length}/${witness[1]!.length}`;

/**
 * Funds the vault of a vector and rebuilds its rung on that deposit. Tries
 * funding transactions until both signatures are as long as the vector's, so
 * that the two transactions have the same vsize.
 */
function liveRung(vector: WitnessVector, coin: Coin): LiveRung {
  const base = ladderTx(vector.input.ladder_tx);
  const { input } = base;
  const { scriptPubKey } = vaultOf(base);
  const wanted = signatureLengths(vector.expected.witness_items.map(bytes));

  for (let nonce = 0; nonce < MAX_FUNDING_TRIES; nonce++) {
    const funding = fundingTx(coin, scriptPubKey, Number(input.collateral_sats), nonce);
    const rung = buildLadder({
      txid: funding.getId(),
      vout: 0,
      valueSats: BigInt(input.collateral_sats),
      userPubkey: bytes(input.user_pubkey),
      protocolPubkey: bytes(input.protocol_pubkey),
      timelockHeight: input.timelock_height,
      keeperScript: bytes(input.keeper_spk),
      payoutScript: bytes(input.payout_spk),
      network,
    })[input.rung]!;
    const signed = finalizeRung(
      rung,
      sign65(vector.input.user_seed_label, rung.sighash),
      sign65(vector.input.protocol_seed_label, rung.sighash),
    );
    if (signatureLengths(signed.ins[0]!.witness) === wanted) return { funding, rung, signed };
  }
  throw new Error(`no funding transaction in ${MAX_FUNDING_TRIES} gave signatures of ${wanted} bytes`);
}

// ── Checks ───────────────────────────────────────────────────────────────────

/**
 * Verifies the committed transaction itself. Given no keys, the RPC cannot
 * sign: `complete` is the result of running the script on the existing witness.
 */
async function checkCommittedBytes(vector: Vector & WitnessVector): Promise<void> {
  const base = ladderTx(vector.input.ladder_tx);
  const { scriptPubKey, redeemScript } = vaultOf(base);
  const verify = (sats: bigint) =>
    rpc<{ hex: string; complete: boolean }>('signrawtransactionwithkey', vector.expected.signed_tx, [], [
      {
        txid: base.input.outpoint.txid_display,
        vout: base.input.outpoint.vout,
        scriptPubKey: scriptPubKey.toString('hex'),
        witnessScript: redeemScript.toString('hex'),
        amount: (Number(sats) / 1e8).toFixed(8),
      },
    ]);

  const collateral = BigInt(base.input.collateral_sats);
  const { complete, hex } = await verify(collateral);
  assert(complete && hex === vector.expected.signed_tx, `${vector.id}: Core refuses the committed transaction`);
  assert(!(await verify(collateral + 1n)).complete, `${vector.id}: Core accepts it for another amount`);
}

async function checkLiveRung(vector: Vector & WitnessVector, { signed }: LiveRung): Promise<void> {
  const verdict = await testAccept(signed);
  assert(verdict.allowed, `${vector.id}: refused with "${verdict['reject-reason']}"`);
  assert(verdict.vsize === vector.expected.vsize, `${vector.id}: vsize ${verdict.vsize}, not ${vector.expected.vsize}`);
}

/** The borrower signs the same transaction over one sat more; the node must fail the script, not the policy. */
async function checkWrongAmount(vector: WitnessVector, { rung }: LiveRung): Promise<void> {
  const { witnessScript, witnessUtxo } = rung.psbt.data.inputs[0]!;
  assert(witnessScript && witnessUtxo, 'the rung has no witness data');
  const digest = rung.unsignedTx.hashForWitnessV0(0, witnessScript, witnessUtxo.value + 1, SIGHASH_ALL);
  const tx = rung.unsignedTx.clone();
  tx.setWitness(
    0,
    rungWitness(
      sign65(vector.input.user_seed_label, digest),
      sign65(vector.input.protocol_seed_label, rung.sighash),
      witnessScript,
    ),
  );
  const verdict = await testAccept(tx);
  const reason = verdict['reject-reason'] ?? '';
  assert(!verdict.allowed && SCRIPT_FAILURE.test(reason), `a rung signed over another amount: expected a script failure, got "${reason}"`);
  console.log(`rung signed over another amount: refused, ${reason}`);
}

/** Broadcasts the rung, spends its anchor from a version 3 child while unconfirmed, and mines both. */
async function checkAnchor({ signed }: LiveRung, coin: Coin): Promise<void> {
  const anchor = signed.outs.length - 1;
  assert(signed.outs[anchor]!.script.equals(P2A_SCRIPT), 'the last output is not the anchor');

  const child = new bitcoin.Transaction();
  child.version = 3;
  child.addInput(signed.getHash(), anchor);
  child.addInput(internal(coin.txid), 0);
  child.addOutput(minerScript, coin.value + Number(ANCHOR_SATS) - 3_000);
  signMinerInput(child, 1, coin.value);

  await rpc('sendrawtransaction', signed.toHex());
  await rpc('sendrawtransaction', child.toHex());
  const [hash] = await rpc<string[]>('generatetoaddress', 1, minerPayment.address);
  const { tx } = await rpc<{ tx: string[] }>('getblock', hash);
  assert(tx.includes(signed.getId()) && tx.includes(child.getId()), 'the rung and its child were not mined');
  console.log('rung and the child spending its anchor: mined in one block');
}

async function main(): Promise<void> {
  await waitForNode();
  const { chain } = await rpc<{ chain: string }>('getblockchaininfo');
  assert(chain === 'regtest', `refusing to run: the node is on ${chain}, not regtest`);
  const node = await rpc<{ version: number; subversion: string; relayfee: number }>('getnetworkinfo');
  assert(node.version >= MIN_CORE_VERSION, `Bitcoin Core 28 or later is needed, not ${node.subversion}`);
  assert(node.relayfee === RELAY_FEE_BTC_PER_KVB, `the node must run with -minrelaytxfee=0.00001, not ${node.relayfee}`);
  assert(witnessVectors.length > 0, 'the file has no witness vectors');
  console.log(`node ${node.subversion}, ${witnessVectors.length} witness vectors`);

  const coins = await mineCoins(witnessVectors.length + 1);
  const live = new Map<string, LiveRung>();
  for (const [i, vector] of witnessVectors.entries()) {
    const rung = liveRung(vector, coins[i]!);
    await rpc('sendrawtransaction', rung.funding.toHex());
    live.set(vector.id, rung);
  }
  await rpc('generatetoaddress', 1, minerPayment.address);

  for (const vector of witnessVectors) {
    await checkCommittedBytes(vector);
    await checkLiveRung(vector, live.get(vector.id)!);
    console.log(`${vector.id}: committed bytes valid, live rung accepted at ${vector.expected.vsize} vbytes`);
  }

  const mined = witnessVectors.find(({ id }) => id === MINED);
  assert(mined, `no witness vector named ${MINED}`);
  await checkWrongAmount(mined, live.get(MINED)!);
  await checkAnchor(live.get(MINED)!, coins.at(-1)!);
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exit(1);
}
