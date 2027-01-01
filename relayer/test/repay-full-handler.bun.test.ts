/**
 * `handleRepayFull`: the path that signs a BTC release with the protocol key
 * and publishes it on writz-lend.
 *
 * The handler and the generated client are the real ones. They talk to a
 * Soroban RPC served from this process, so what is checked is the signed
 * Stellar transaction the relayer would send and the PSBT inside it. Keys are
 * throwaway test keys and nothing leaves the machine.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { deriveDepositAddress, finalizePathA, keyPairFromPrivkey, pubkeyToP2WPKHAddress } from "@writz/bitcoin-script";
import * as btc from "bitcoinjs-lib";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import type { Position } from "writz-lend";
import { withAccountLock } from "../src/account-lock";
import type { EsploraClient } from "../src/bitcoin/esplora";
import { config } from "../src/config";
import { ConflictingProtocolSpend, openSpendGuard, type ProtocolSpendGuard } from "../src/protocol-spend-guard";
import { PUBLISH_TIMEOUT_SECONDS, handleRepayFull, isReleasePublished } from "../src/repay-watcher/handler";
import { FakeSoroban, INCLUSION_FEE, RESOURCE_FEE, invocation } from "./helpers/fake-soroban";

const LEND = StrKey.encodeContract(Buffer.alloc(32, 7));
const NETWORK = btc.networks.testnet;
const RELAYER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9));
const PROTOCOL = keyPairFromPrivkey(Buffer.alloc(32, 1), NETWORK);
const USER = keyPairFromPrivkey(Buffer.alloc(32, 2), NETWORK);
const TIMELOCK = 400_000;
const AMOUNT = 250_000;
const FEE_SAT = 1_500;

const vault = deriveDepositAddress(
  { protocolPubkey: PROTOCOL.publicKey, userPubkey: USER.publicKey, timelockHeight: TIMELOCK },
  NETWORK,
);
const OTHER_SCRIPT = btc.payments.p2wpkh({ pubkey: USER.publicKey, network: NETWORK }).output!;

// Outputs 0 and 1 both pay the vault, so a release that looked for the script
// instead of using the event's output index would spend the wrong one.
const VOUT = 1;
const depositTx = new btc.Transaction();
depositTx.addInput(Buffer.alloc(32, 5), 0);
depositTx.addOutput(vault.scriptPubKey, 90_000);
depositTx.addOutput(vault.scriptPubKey, AMOUNT);
depositTx.addOutput(OTHER_SCRIPT, 40_000);
const OUTPOINT = { txid: depositTx.getHash(), vout: VOUT };

const closedPosition = (): Position => ({
  btc_satoshis: BigInt(AMOUNT),
  btc_txid: OUTPOINT.txid,
  collateral_vout: VOUT,
  debt_index: 1n,
  depositor: Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8)).publicKey(),
  last_update_ledger: 1,
  maturity_height: TIMELOCK - 4_320,
  p2wsh_script_pubkey: vault.scriptPubKey,
  status: { tag: "Closed", values: undefined },
  timelock_height: TIMELOCK,
  usdc_debt: 0n,
  user_pubkey: USER.publicKey,
});

// What the fake chain holds.
let position: Position | undefined;
let release: Buffer | undefined;
const known = (outpoint: { txid: Uint8Array; vout: number }) =>
  OUTPOINT.txid.equals(Buffer.from(outpoint.txid)) && outpoint.vout === VOUT;

let chain: FakeSoroban;
let guard: ProtocolSpendGuard;
const original = { ...config };
beforeAll(() => {
  chain = new FakeSoroban({
    contractId: LEND,
    views: {
      get_position: ([outpoint]) => (known(outpoint) ? position : undefined),
      get_release_psbt: ([outpoint]) => (known(outpoint) ? release : undefined),
    },
    writes: { publish_release_psbt: ([, , psbt]) => (release = Buffer.from(psbt)) },
  });
  // `config` is read from the environment once and shared by every test file
  // in the process, so these fields are set here and restored afterwards.
  Object.assign(config, { bitcoinNetwork: "signet", writzLendId: LEND, stellarRpcUrl: chain.url, releaseFeeSat: FEE_SAT });
});
afterAll(() => {
  Object.assign(config, original);
  chain.stop();
});

let signatures: number;
let rawTx: string;
let fetched: string[];
beforeEach(() => {
  position = closedPosition();
  release = undefined;
  chain.reset();
  guard = openSpendGuard(":memory:");
  signatures = 0;
  rawTx = depositTx.toHex();
  fetched = [];
});

/** A protocol signer that counts its signatures and answers asynchronously, as KMS does. */
const countingSigner = (keys = PROTOCOL) => ({
  publicKey: keys.publicKey,
  async sign(hash: Buffer) {
    signatures++;
    return Buffer.from(keys.signer.sign(hash));
  },
});
const run = (signer = countingSigner(), outpoint = OUTPOINT) =>
  handleRepayFull(outpoint, {
    esplora: { getRawTx: async (txid: string) => (fetched.push(txid), rawTx) } as unknown as EsploraClient,
    signer,
    relayerKeypair: RELAYER,
    guard,
  });

const publishedPsbt = () => btc.Psbt.fromBuffer(Buffer.from(invocation(chain.sent[0]!).args[2]), { network: NETWORK });

async function expectRefused(pattern: RegExp, attempt = run()) {
  await expect(attempt).rejects.toThrow(pattern);
  expect(signatures).toBe(0);
  expect(chain.sent).toHaveLength(0);
}

describe("handleRepayFull publishes the release of a closed position", () => {
  test("the PSBT spends the event's outpoint and pays the borrower the collateral minus the fee", async () => {
    await run();
    expect(fetched).toEqual([depositTx.getId()]);
    const psbt = publishedPsbt();
    expect(psbt.txInputs.map(({ hash, index }) => [hash.toString("hex"), index])).toEqual([
      [OUTPOINT.txid.toString("hex"), VOUT],
    ]);
    expect(psbt.data.inputs[0]!.witnessUtxo).toEqual({ script: vault.scriptPubKey, value: AMOUNT });
    expect(psbt.txOutputs.map(({ address, value }) => [address, value])).toEqual([
      [pubkeyToP2WPKHAddress(USER.publicKey, NETWORK), AMOUNT - FEE_SAT],
    ]);
  });

  test("it carries the protocol signature only, and the borrower's completes it", async () => {
    await run();
    const verify = (pubkey: Buffer, hash: Buffer, signature: Buffer) =>
      (pubkey.equals(PROTOCOL.publicKey) ? PROTOCOL : USER).signer.verify(hash, signature);
    const psbt = publishedPsbt();
    expect(signatures).toBe(1);
    expect(psbt.data.inputs[0]!.partialSig!.map(({ pubkey }) => pubkey.toString("hex"))).toEqual([
      PROTOCOL.publicKey.toString("hex"),
    ]);
    expect(psbt.data.inputs[0]!.finalScriptWitness).toBeUndefined();

    psbt.signInput(0, USER.signer);
    expect(psbt.validateSignaturesOfInput(0, verify)).toBe(true);
    finalizePathA(psbt, 0, USER.publicKey, PROTOCOL.publicKey);
    expect(psbt.extractTransaction(true).ins[0]!.witness.at(-1)).toEqual(vault.redeemScript);
  });

  test("the relayer account signs one publish_release_psbt for that outpoint", async () => {
    const before = Math.floor(Date.now() / 1_000);
    await run();
    expect(chain.sent).toHaveLength(1);
    const tx = chain.sent[0]!;
    const { contract, method, args } = invocation(tx);
    expect([contract, method, args[0]]).toEqual([LEND, "publish_release_psbt", RELAYER.publicKey()]);
    expect(Buffer.from(args[1].txid).equals(OUTPOINT.txid)).toBe(true);
    expect(args[1].vout).toBe(VOUT);

    expect(tx.source).toBe(RELAYER.publicKey());
    expect(tx.signatures).toHaveLength(1);
    expect(RELAYER.verify(tx.hash(), tx.signatures[0]!.signature())).toBe(true);
    // The resource fee is bid once (see soroban-fee.ts), and the transaction
    // expires with the wait, so a retry can never land next to it.
    expect(tx.fee).toBe(String(INCLUSION_FEE + RESOURCE_FEE));
    const expiry = Number(tx.timeBounds!.maxTime);
    expect(expiry).toBeGreaterThanOrEqual(before + PUBLISH_TIMEOUT_SECONDS);
    expect(expiry).toBeLessThanOrEqual(Math.floor(Date.now() / 1_000) + PUBLISH_TIMEOUT_SECONDS);
  });

  test("the release is claimed before it is signed, so a rung can no longer be", async () => {
    await run();
    const spend = { contractId: LEND, txid: OUTPOINT.txid.toString("hex"), vout: VOUT };
    expect(() => guard.claimSpend({ ...spend, kind: "rung", spendTxid: "ab".repeat(32) })).toThrow(ConflictingProtocolSpend);
  });

  test("a release that failed to publish can be retried after RELEASE_FEE_SAT changed", async () => {
    const fee = config.releaseFeeSat;
    chain.sendStatus = "ERROR";
    await expect(run()).rejects.toThrow("failed");
    chain.sendStatus = "PENDING";
    try {
      Object.assign(config, { releaseFeeSat: fee + 500 });
      await run();
    } finally {
      Object.assign(config, { releaseFeeSat: fee });
    }
    expect(await isReleasePublished(OUTPOINT)).toBe(true);
  });

  test("a second run finds the published release and signs nothing more", async () => {
    expect(await isReleasePublished(OUTPOINT)).toBe(false);
    await run();
    expect(await isReleasePublished(OUTPOINT)).toBe(true);
    await run();
    expect(signatures).toBe(1);
    expect(chain.sent).toHaveLength(1);
  });

  test("the publish waits for the relayer account's lock before it is built", async () => {
    let unlock!: () => void;
    const held = withAccountLock(RELAYER.publicKey(), () => new Promise<void>((resolve) => (unlock = resolve)));
    const publishing = run();
    try {
      const deadline = Date.now() + 2_000;
      while (signatures === 0 && Date.now() < deadline) await Bun.sleep(1);
      await Bun.sleep(50);
      expect(signatures).toBe(1);
      expect(chain.calls).not.toContain("publish_release_psbt");
    } finally {
      unlock(); // Always, or every later test would queue behind this lock.
      await Promise.all([held, publishing]);
    }
    expect(chain.sent).toHaveLength(1);
  });

  test("a publish the network refuses is an error, so the sweep keeps the release pending", async () => {
    chain.sendStatus = "ERROR";
    await expect(run()).rejects.toThrow("Sending the transaction to the network failed");
    expect(await isReleasePublished(OUTPOINT)).toBe(false);
  });

  test("the lock is held until the publish is confirmed", async () => {
    let unlock!: () => void;
    const held = withAccountLock(RELAYER.publicKey(), () => new Promise<void>((resolve) => (unlock = resolve)));
    const publishing = run();
    let next: Promise<string[]> | undefined;
    try {
      const deadline = Date.now() + 2_000;
      while (signatures === 0 && Date.now() < deadline) await Bun.sleep(1);
      await Bun.sleep(50); // The publish is queued by now, so this task runs right after it.
      next = withAccountLock(RELAYER.publicKey(), () => [...chain.calls]);
    } finally {
      unlock();
      await Promise.all([held, publishing]);
    }
    expect(await next).toContain("getTransaction");
  });

  test("a publish that fails on chain leaves no release, which is what the sweep checks", async () => {
    chain.applied = "FAILED";
    await run(); // The SDK does not throw for a transaction that was included and failed.
    expect(chain.sent).toHaveLength(1);
    expect(await isReleasePublished(OUTPOINT)).toBe(false);
  });
});

describe("handleRepayFull refuses without signing or publishing", () => {
  test("an outpoint writz-lend has no position for", () =>
    expectRefused(/unknown position .*:0$/, run(undefined, { ...OUTPOINT, vout: 0 })));

  test.each(["Active", "Liquidated", "Defaulted"] as const)("a position that is %s", async (tag) => {
    position = { ...closedPosition(), status: { tag, values: undefined } };
    await expectRefused(new RegExp(`is ${tag}, not Closed`));
  });

  test("a protocol key other than the one the vault was built with", () =>
    expectRefused(/possible protocol key mismatch/, run(countingSigner(keyPairFromPrivkey(Buffer.alloc(32, 3), NETWORK)))));

  test("a position that records another output", async () => {
    position = { ...closedPosition(), collateral_vout: 0 };
    await expectRefused(/records output 0/);
  });

  test("a deposit the protocol already signed a liquidation rung for", async () => {
    const rung = { contractId: LEND, txid: OUTPOINT.txid.toString("hex"), vout: VOUT, kind: "rung" as const, spendTxid: "ab".repeat(32) };
    guard.claimSpend(rung);
    guard.markPublic(rung);
    await expectRefused(/already signed rung/);
  });

  test("a Bitcoin output that does not pay the position's script", async () => {
    const other = depositTx.clone();
    other.outs[VOUT]!.script = OTHER_SCRIPT;
    rawTx = other.toHex();
    await expectRefused(/does not pay the position's script/);
  });

  test("a deposit transaction that cannot be read", async () => {
    rawTx = "";
    await expectRefused(/out of range/);
  });

  test("a protocol signer that fails", async () => {
    const signer = { publicKey: PROTOCOL.publicKey, sign: async () => Promise.reject(new Error("KMS unavailable")) };
    await expectRefused(/KMS unavailable/, run(signer));
  });
});
