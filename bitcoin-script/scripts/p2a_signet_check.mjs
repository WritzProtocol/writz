#!/usr/bin/env node
/**
 * Measures what Bitcoin Signet's public Esplora endpoints accept for a
 * pay-to-anchor (P2A) output and the child that pays its fee.
 *
 * Cases, each broadcast to every configured Esplora:
 *   parent-v2-floor      version 2, P2WPKH + 240-sat P2A output, 1 sat/vB
 *   parent-v3-floor      the same at version 3
 *   child-cpfp           spends the anchor of the unconfirmed parent-v3-floor
 *                        plus a wallet UTXO, package at 10 sat/vB
 *   parent-v3-zero-fee   version 3, no fee (a refusal is expected)
 *
 * Usage:
 *   bun run build
 *   P2A_CHECK_WIF=... bun scripts/p2a_signet_check.mjs --network signet \
 *     [--esplora <url>]... [--wait-minutes 60] [--dry-run]
 *
 * P2A_CHECK_WIF is a funded Signet P2WPKH key. It is never printed. A dry run
 * sends nothing, needs no network and uses a throwaway key if none is set.
 */

import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { ECPairFactory } from 'ecpair';
import pkg from '../dist/index.js';

const { pubkeyToP2WPKHAddress } = pkg;

bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);

const NETWORK = bitcoin.networks.testnet; // Signet shares address prefixes with testnet
const SIGNET_GENESIS = '00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6';
const DEFAULT_ESPLORAS = ['https://mempool.space/signet/api', 'https://blockstream.info/signet/api'];

const P2A_SCRIPT = Buffer.from('51024e73', 'hex');
const ANCHOR_SATS = 240;
const FLOOR_RATE = 1;
const PACKAGE_RATE = 10;
const CHILD_MAX_VSIZE = 1000;
const PARENT_SATS = 1_000; // input of each parent
const CHILD_SATS = 3_000; // the child's fee input: it pays for the whole package
// In the order buildCases takes them: v2 parent, v3 parent, child, zero-fee parent.
const FUNDING = [PARENT_SATS, PARENT_SATS, CHILD_SATS, PARENT_SATS];
const SPLIT_MIN_SATS = FUNDING.reduce((sum, v) => sum + v, 0) + 1_200; // plus its fee and change
const SPLIT_RATE = 2;
const POLL_MS = 30_000;
const POST_ATTEMPTS = 3;
const RETRY_MS = 5_000;
const PARENT_WAIT_MS = 60_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── Arguments ────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = { dryRun: false, network: null, esploras: [], waitMinutes: 60 };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--dry-run') args.dryRun = true;
    else if (flag === '--network') args.network = argv[++i];
    else if (flag === '--esplora') args.esploras.push(String(argv[++i]).replace(/\/+$/, ''));
    else if (flag === '--wait-minutes') args.waitMinutes = Number(argv[++i]);
    else throw new Error(`unknown argument at position ${i + 1}`); // not echoed: it could be a key
  }
  if (args.network !== 'signet') throw new Error('refusing to run: pass --network signet');
  if (!Number.isFinite(args.waitMinutes) || args.waitMinutes < 0) {
    throw new Error('--wait-minutes must be zero or more');
  }
  if (args.esploras.length === 0) args.esploras = DEFAULT_ESPLORAS;
  return args;
}

function loadKey(dryRun) {
  const wif = process.env.P2A_CHECK_WIF;
  if (!wif) {
    if (dryRun) return ECPair.makeRandom({ network: NETWORK });
    throw new Error('P2A_CHECK_WIF is not set');
  }
  try {
    return ECPair.fromWIF(wif, NETWORK);
  } catch {
    // The library's error can echo its input.
    throw new Error('P2A_CHECK_WIF is not a valid testnet/Signet WIF');
  }
}

// ── Esplora ──────────────────────────────────────────────────────────────────

async function getText(base, path) {
  const res = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(20_000) });
  const body = await res.text();
  if (!res.ok) throw new Error(`GET ${base}${path}: ${res.status} ${body.slice(0, 200)}`);
  return body.trim();
}

async function assertSignet(base) {
  const genesis = await getText(base, '/block-height/0');
  if (genesis !== SIGNET_GENESIS) throw new Error(`refusing to run: ${base} is not Signet`);
}

/** What one host knows about a transaction: absent, unconfirmed, confirmed or unknown. */
async function txState(base, txid) {
  try {
    // Not /tx/:txid/status: Esplora can answer "unconfirmed" there for a transaction it has never seen.
    const res = await fetch(`${base}/tx/${txid}`, { signal: AbortSignal.timeout(20_000) });
    if (res.status === 404) return { state: 'absent' };
    if (!res.ok) return { state: 'unknown' };
    const { status } = await res.json();
    return status.confirmed
      ? { state: 'confirmed', height: status.block_height }
      : { state: 'unconfirmed' };
  } catch {
    return { state: 'unknown' };
  }
}

/** Only an answer from the node counts as a rejection; any other failure is unknown. */
async function postOnce(base, hex) {
  try {
    const res = await fetch(`${base}/tx`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: hex,
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.text()).trim();
    if (res.ok) return { outcome: 'accepted' };
    if (/already[- ](known|in)/i.test(body)) return { outcome: 'accepted', note: body };
    const response = `${res.status} ${body}`;
    const fromNode = /sendrawtransaction RPC error/i.test(body);
    return { outcome: fromNode ? 'rejected' : 'unknown', response };
  } catch (err) {
    return { outcome: 'unknown', response: `request failed: ${err.cause?.message ?? err.message}` };
  }
}

async function post(base, hex) {
  let result;
  for (let attempt = 1; attempt <= POST_ATTEMPTS; attempt++) {
    result = { ...(await postOnce(base, hex)), attempts: attempt };
    if (result.outcome !== 'unknown') break;
    if (attempt < POST_ATTEMPTS) await sleep(RETRY_MS);
  }
  return result;
}

/**
 * Sends a child whose parent is unconfirmed. A host with several nodes can
 * list the parent and still answer "missing inputs" from a node that has not
 * received it, which says nothing about policy, so that answer is retried.
 */
async function postChild(base, hex, parentTxid) {
  const until = Date.now() + PARENT_WAIT_MS;
  for (let missingInputs = 0; ; missingInputs++) {
    const result = { ...(await post(base, hex)), missingInputs };
    if (result.outcome !== 'rejected' || !/missingorspent/i.test(result.response)) return result;
    if (Date.now() > until || (await txState(base, parentTxid)).state !== 'unconfirmed') {
      return { ...result, outcome: 'unknown' };
    }
    await sleep(RETRY_MS);
  }
}

/** Gives a parent sent through another host time to reach this one. */
async function waitForParent(base, txid) {
  const until = Date.now() + PARENT_WAIT_MS;
  for (;;) {
    const { state } = await txState(base, txid);
    if (state === 'unconfirmed' || state === 'confirmed' || Date.now() > until) return state;
    await sleep(RETRY_MS);
  }
}

// ── Transactions ─────────────────────────────────────────────────────────────

function p2wpkhScript(key) {
  return bitcoin.payments.p2wpkh({ pubkey: Buffer.from(key.publicKey), network: NETWORK }).output;
}

/**
 * Builds and signs a transaction. Inputs with `anchor: true` take an empty
 * witness; every other input is a P2WPKH output of `key`.
 */
function buildTx(key, version, inputs, outputs) {
  const tx = new bitcoin.Transaction();
  tx.version = version;
  for (const input of inputs) {
    tx.addInput(Buffer.from(input.txid, 'hex').reverse(), input.vout, 0xfffffffd);
  }
  for (const out of outputs) tx.addOutput(out.script, out.value);

  const pubkey = Buffer.from(key.publicKey);
  const scriptCode = bitcoin.payments.p2pkh({ pubkey, network: NETWORK }).output;
  inputs.forEach((input, i) => {
    if (input.anchor) return;
    const hash = tx.hashForWitnessV0(i, scriptCode, input.value, bitcoin.Transaction.SIGHASH_ALL);
    const signature = bitcoin.script.signature.encode(
      Buffer.from(key.sign(hash)),
      bitcoin.Transaction.SIGHASH_ALL,
    );
    tx.setWitness(i, [signature, pubkey]);
  });
  return tx;
}

/** Signs once to measure the size, then again with the fee that size needs. */
function withFee(key, version, inputs, fixedOutputs, feeFor) {
  const total = inputs.reduce((sum, i) => sum + i.value, 0);
  const fixed = fixedOutputs.reduce((sum, o) => sum + o.value, 0);
  const make = (fee) => {
    const change = total - fixed - fee;
    if (change < 546) throw new Error('inputs too small for the outputs and fee');
    const outputs = [{ script: p2wpkhScript(key), value: change }, ...fixedOutputs];
    return buildTx(key, version, inputs, outputs);
  };
  const draft = make(0);
  // One vbyte of margin: a DER signature can differ by a byte between signings.
  const fee = feeFor(draft.virtualSize() + 1);
  const tx = make(fee);
  return { tx, fee, vsize: tx.virtualSize() };
}

function buildCases(key, utxos) {
  const anchor = { script: P2A_SCRIPT, value: ANCHOR_SATS };
  const floor = (vsize) => Math.ceil(vsize * FLOOR_RATE);

  const v2 = withFee(key, 2, [utxos[0]], [anchor], floor);
  const v3 = withFee(key, 3, [utxos[1]], [anchor], floor);

  const anchorInput = { txid: v3.tx.getId(), vout: 1, value: ANCHOR_SATS, anchor: true };
  const child = withFee(key, 3, [anchorInput, utxos[2]], [], (vsize) =>
    Math.ceil((v3.vsize + vsize) * PACKAGE_RATE) - v3.fee,
  );
  if (child.vsize > CHILD_MAX_VSIZE) throw new Error('child exceeds the version 3 size limit');

  const zero = withFee(key, 3, [utxos[3]], [anchor], () => 0);

  // The child must follow its parent while the parent is still unconfirmed.
  return [
    { name: 'parent-v2-floor', ...v2 },
    { name: 'parent-v3-floor', ...v3 },
    { name: 'child-cpfp', parentTxid: v3.tx.getId(), ...child },
    { name: 'parent-v3-zero-fee', ...zero },
  ];
}

// ── Funding ──────────────────────────────────────────────────────────────────

async function walletUtxos(base, address) {
  const utxos = JSON.parse(await getText(base, `/address/${address}/utxo`));
  return {
    confirmed: utxos.filter((u) => u.status?.confirmed).sort((a, b) => b.value - a.value),
    unconfirmed: utxos.filter((u) => !u.status?.confirmed).length,
  };
}

/** The smallest confirmed outputs that fit each case, or null when some case has none. */
function pickInputs(confirmed) {
  const ascending = [...confirmed].sort((a, b) => a.value - b.value);
  const child = ascending.find((u) => u.value >= CHILD_SATS);
  const parents = ascending.filter((u) => u !== child && u.value >= PARENT_SATS).slice(0, 3);
  if (!child || parents.length < 3) return null;
  return [parents[0], parents[1], child, parents[2]];
}

/** Each case needs its own confirmed input; splits one UTXO when there are too few. */
async function fundingUtxos(base, key, address, deadline) {
  let split = false;
  for (;;) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the funding inputs; run again');
    let wallet;
    try {
      wallet = await walletUtxos(base, address);
    } catch (err) {
      console.error(`Reading the wallet failed, retrying: ${err.message}`);
      await sleep(POLL_MS);
      continue;
    }
    const { confirmed, unconfirmed } = wallet;
    const inputs = pickInputs(confirmed);
    if (inputs) return inputs;
    // Unconfirmed outputs may be an earlier run's split, so wait for them instead of splitting again.
    if (!split && unconfirmed === 0) {
      const source = confirmed.find((u) => u.value >= SPLIT_MIN_SATS);
      if (!source) {
        throw new Error(
          `fund ${address} with one payment of at least ${SPLIT_MIN_SATS} Signet sats`,
        );
      }
      const outputs = FUNDING.map((value) => ({ script: p2wpkhScript(key), value }));
      const { tx } = withFee(key, 2, [source], outputs, (vsize) => Math.ceil(vsize * SPLIT_RATE));
      const sent = await post(base, tx.toHex());
      if (sent.outcome !== 'accepted') {
        throw new Error(`split ${tx.getId()} ${sent.outcome}: ${sent.response}`);
      }
      console.error(`Split ${tx.getId()} sent; waiting for it to confirm.`);
      split = true;
    }
    await sleep(POLL_MS);
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const key = loadKey(args.dryRun);
  const address = pubkeyToP2WPKHAddress(Buffer.from(key.publicKey), NETWORK);
  console.error(`Address: ${address}`);

  if (args.dryRun) {
    const synthetic = FUNDING.map((value, i) => ({
      txid: String(i + 1).repeat(64),
      vout: 0,
      value,
    }));
    for (const c of buildCases(key, synthetic)) {
      console.log(
        JSON.stringify({ case: c.name, txid: c.tx.getId(), vsize: c.vsize, fee: c.fee, hex: c.tx.toHex() }),
      );
    }
    return;
  }

  for (const base of args.esploras) await assertSignet(base);

  const primary = args.esploras[0];
  const deadline = Date.now() + args.waitMinutes * 60_000;
  const cases = buildCases(key, await fundingUtxos(primary, key, address, deadline));

  const results = [];
  for (const c of cases) {
    for (const [postOrder, base] of args.esploras.entries()) {
      const parentState = c.parentTxid ? await waitForParent(base, c.parentTxid) : undefined;
      const { state: stateBeforePost } = await txState(base, c.tx.getId());
      const result = {
        case: c.name,
        esplora: new URL(base).host,
        postOrder,
        // Anything but "absent" means another host relayed it first, so this
        // host's answer says nothing about its own policy.
        stateBeforePost,
        ...(parentState && { parentState }),
        txid: c.tx.getId(),
        vsize: c.vsize,
        fee: c.fee,
        ...(c.parentTxid
          ? await postChild(base, c.tx.toHex(), c.parentTxid)
          : await post(base, c.tx.toHex())),
        confirmedBlock: null,
      };
      results.push({ base, result });
      // Logged at once: the inputs are spent even if the run is interrupted.
      console.error(JSON.stringify({ ...result, hex: c.tx.toHex() }));
    }
  }

  const pending = () =>
    results.filter(({ result: r }) => r.outcome !== 'rejected' && r.confirmedBlock === null);
  const until = Date.now() + args.waitMinutes * 60_000;
  while (pending().length > 0) {
    for (const { base, result } of pending()) {
      const { state, height } = await txState(base, result.txid);
      if (state === 'confirmed') result.confirmedBlock = height;
    }
    if (pending().length === 0 || Date.now() > until) break;
    console.error(`Waiting for ${pending().length} confirmation(s).`);
    await sleep(POLL_MS);
  }

  console.log(JSON.stringify(results.map(({ result }) => result), null, 2));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
