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
import {
  Address,
  type FeeBumpTransaction,
  Keypair,
  type Operation,
  SorobanDataBuilder,
  StrKey,
  type Transaction,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { Client, type Position } from "writz-lend";
import { withAccountLock } from "../src/account-lock";
import type { EsploraClient } from "../src/bitcoin/esplora";
import { config } from "../src/config";
import { PUBLISH_TIMEOUT_SECONDS, handleRepayFull, isReleasePublished } from "../src/repay-watcher/handler";

const LEND = StrKey.encodeContract(Buffer.alloc(32, 7));
const NETWORK = btc.networks.testnet;
const RELAYER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9));
const PROTOCOL = keyPairFromPrivkey(Buffer.alloc(32, 1), NETWORK);
const USER = keyPairFromPrivkey(Buffer.alloc(32, 2), NETWORK);
const TIMELOCK = 400_000;
const AMOUNT = 250_000;
const FEE_SAT = 1_500;
const RESOURCE_FEE = 5_000_000;
const INCLUSION_FEE = 100;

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

// What the fake chain holds, and what the relayer did to it.
let position: Position | undefined;
let release: Buffer | undefined;
let sendStatus: "PENDING" | "ERROR";
let applied: "SUCCESS" | "FAILED";
let calls: string[];
let sent: Transaction[];

const spec = () =>
  new Client({ contractId: LEND, networkPassphrase: config.networkPassphrase, rpcUrl: "https://rpc.invalid" }).spec;
const encodeResult = (method: string, value: unknown) =>
  spec().nativeToScVal(value, spec().getFunc(method).outputs()[0]!);

const parseTx = (envelope: string): Transaction => {
  const tx: Transaction | FeeBumpTransaction = TransactionBuilder.fromXDR(envelope, config.networkPassphrase);
  if ("innerTransaction" in tx) throw new Error("unexpected fee bump");
  return tx;
};
function invocation(tx: Transaction) {
  const call = (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract();
  return {
    contract: Address.fromScAddress(call.contractAddress()).toString(),
    method: call.functionName().toString(),
    args: call.args().map((arg) => scValToNative(arg)),
  };
}

function simulate(envelope: string) {
  const { contract, method, args } = invocation(parseTx(envelope));
  if (contract !== LEND) throw new Error(`unexpected contract ${contract}`);
  calls.push(method);
  const outpoint = method === "publish_release_psbt" ? args[1] : args[0];
  const known = OUTPOINT.txid.equals(Buffer.from(outpoint.txid)) && outpoint.vout === VOUT;
  const data = new SorobanDataBuilder().setResourceFee(RESOURCE_FEE);
  let retval: xdr.ScVal;
  if (method === "get_position") retval = encodeResult(method, known ? position : undefined);
  else if (method === "get_release_psbt") retval = encodeResult(method, known ? release : undefined);
  else if (method === "publish_release_psbt") {
    // A write has a read-write footprint; without one the SDK refuses to sign.
    data.setReadWrite([
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: new Address(LEND).toScAddress(),
          key: nativeToScVal("ReleasePsbt", { type: "symbol" }),
          durability: xdr.ContractDataDurability.persistent(),
        }),
      ),
    ]);
    retval = xdr.ScVal.scvVoid();
  } else throw new Error(`unexpected call ${method}`);
  return {
    latestLedger: 100,
    minResourceFee: String(RESOURCE_FEE),
    transactionData: data.build().toXDR("base64"),
    events: [],
    results: [{ auth: [], xdr: retval.toXDR("base64") }],
  };
}

function accountEntry(key: string) {
  calls.push("account");
  const accountId = xdr.LedgerKey.fromXDR(key, "base64").account().accountId();
  const entry = new xdr.AccountEntry({
    accountId,
    balance: xdr.Int64.fromString("10000000000"),
    seqNum: xdr.Int64.fromString("41"),
    numSubEntries: 0,
    inflationDest: null,
    flags: 0,
    homeDomain: "",
    thresholds: Buffer.from([1, 0, 0, 0]),
    signers: [],
    ext: new xdr.AccountEntryExt(0),
  });
  return {
    latestLedger: 100,
    entries: [{ key, xdr: xdr.LedgerEntryData.account(entry).toXDR("base64"), lastModifiedLedgerSeq: 1 }],
  };
}

function send(envelope: string) {
  const tx = parseTx(envelope);
  sent.push(tx);
  return { status: sendStatus, hash: tx.hash().toString("hex"), latestLedger: 100, latestLedgerCloseTime: "1" };
}

/** The outcome of the last transaction sent. The release is only stored if it succeeded. */
function confirmed() {
  calls.push("getTransaction");
  if (applied === "SUCCESS") release = Buffer.from(invocation(sent.at(-1)!).args[2]);
  const result = new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString("100"),
    result: applied === "SUCCESS" ? xdr.TransactionResultResult.txSuccess([]) : xdr.TransactionResultResult.txFailed([]),
    ext: new xdr.TransactionResultExt(0),
  });
  const meta = new xdr.TransactionMeta(
    3,
    new xdr.TransactionMetaV3({
      ext: new xdr.ExtensionPoint(0),
      txChangesBefore: [],
      operations: [],
      txChangesAfter: [],
      sorobanMeta: new xdr.SorobanTransactionMeta({
        ext: new xdr.SorobanTransactionMetaExt(0),
        events: [],
        returnValue: xdr.ScVal.scvVoid(),
        diagnosticEvents: [],
      }),
    }),
  );
  return {
    status: applied,
    latestLedger: 101,
    ledger: 101,
    createdAt: 1,
    applicationOrder: 1,
    feeBump: false,
    envelopeXdr: sent.at(-1)!.toXDR(),
    resultXdr: result.toXDR("base64"),
    resultMetaXdr: meta.toXDR("base64"),
  };
}

interface RpcRequest {
  id: unknown;
  method: string;
  params: { keys?: string[]; transaction?: string };
}

function rpc({ method, params }: RpcRequest): unknown {
  switch (method) {
    case "getLedgerEntries":
      return accountEntry(params.keys![0]!);
    case "simulateTransaction":
      return simulate(params.transaction!);
    case "sendTransaction":
      return send(params.transaction!);
    case "getTransaction":
      return confirmed();
    default:
      throw new Error(`unexpected RPC method ${method}`);
  }
}

let server: ReturnType<typeof Bun.serve>;
const original = { ...config };
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const body = (await request.json()) as RpcRequest;
      const { id } = body;
      try {
        return Response.json({ jsonrpc: "2.0", id, result: rpc(body) });
      } catch (error) {
        return Response.json({ jsonrpc: "2.0", id, error: { code: -32_000, message: String(error) } });
      }
    },
  });
  // `config` is read from the environment once and shared by every test file
  // in the process, so these fields are set here and restored afterwards.
  Object.assign(config, {
    bitcoinNetwork: "signet",
    writzLendId: LEND,
    stellarRpcUrl: `http://127.0.0.1:${server.port}`,
    releaseFeeSat: FEE_SAT,
  });
});
afterAll(() => {
  Object.assign(config, original);
  server.stop(true);
});

let signatures: number;
let rawTx: string;
let fetched: string[];
beforeEach(() => {
  position = closedPosition();
  release = undefined;
  sendStatus = "PENDING";
  applied = "SUCCESS";
  calls = [];
  sent = [];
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
  });

const publishedPsbt = () => btc.Psbt.fromBuffer(Buffer.from(invocation(sent[0]!).args[2]), { network: NETWORK });

async function expectRefused(pattern: RegExp, attempt = run()) {
  await expect(attempt).rejects.toThrow(pattern);
  expect(signatures).toBe(0);
  expect(sent).toHaveLength(0);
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
    expect(sent).toHaveLength(1);
    const tx = sent[0]!;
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

  test("a second run finds the published release and signs nothing more", async () => {
    expect(await isReleasePublished(OUTPOINT)).toBe(false);
    await run();
    expect(await isReleasePublished(OUTPOINT)).toBe(true);
    await run();
    expect(signatures).toBe(1);
    expect(sent).toHaveLength(1);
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
      expect(calls).not.toContain("publish_release_psbt");
    } finally {
      unlock(); // Always, or every later test would queue behind this lock.
      await Promise.all([held, publishing]);
    }
    expect(sent).toHaveLength(1);
  });

  test("a publish the network refuses is an error, so the sweep keeps the release pending", async () => {
    sendStatus = "ERROR";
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
      next = withAccountLock(RELAYER.publicKey(), () => [...calls]);
    } finally {
      unlock();
      await Promise.all([held, publishing]);
    }
    expect(await next).toContain("getTransaction");
  });

  test("a publish that fails on chain leaves no release, which is what the sweep checks", async () => {
    applied = "FAILED";
    await run(); // The SDK does not throw for a transaction that was included and failed.
    expect(sent).toHaveLength(1);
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
