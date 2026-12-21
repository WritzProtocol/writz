import { afterEach, describe, expect, test } from "bun:test";
import { Account, Address, Keypair, Networks, Operation, scValToNative, SorobanDataBuilder, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { sorobanGuardian } from "../src/guardian/chain.ts";
import { GuardianSigner } from "../src/guardian/signer.ts";
import { FakeStellar, LEND_ID, SPV_ID } from "./helpers.ts";

const PASSPHRASE = Networks.TESTNET;
const HASH = "ef".repeat(32);

type Mode = "pause" | "paused-pool" | "unauthorized" | "failed" | "inflated-fee";

/**
 * A local Stellar RPC that answers the calls the contract client makes for
 * `guardian_pause`, and keeps the envelope it was sent.
 */
function fakeRpc(signer: GuardianSigner, mode: Mode) {
  const sent: string[] = [];
  const methods: string[] = [];
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(LEND_ID).toScAddress(), functionName: "guardian_pause", args: [new Address(signer.publicKey).toScVal()] }),
    ),
    subInvocations: [],
  });
  const auth = new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: invocation });
  const configKey = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({ contract: new Address(LEND_ID).toScAddress(), key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Config")]), durability: xdr.ContractDataDurability.persistent() }),
  );
  const account = xdr.LedgerEntryData.account(
    new xdr.AccountEntry({
      accountId: Keypair.fromPublicKey(signer.publicKey).xdrAccountId(),
      balance: xdr.Int64.fromString("100000000"),
      seqNum: xdr.Int64.fromString("42"),
      numSubEntries: 0,
      inflationDest: null,
      flags: 0,
      homeDomain: "",
      thresholds: Buffer.from([1, 0, 0, 0]),
      signers: [],
      ext: new xdr.AccountEntryExt(0),
    }),
  );
  const accountKey = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(signer.publicKey).xdrAccountId() }));
  const result = (body: unknown) => Response.json({ jsonrpc: "2.0", id: 1, result: body });
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const { method, params } = (await req.json()) as { method: string; params: Record<string, unknown> };
      methods.push(method);
      switch (method) {
        case "getLedgerEntries":
          return result({ entries: [{ key: accountKey.toXDR("base64"), xdr: account.toXDR("base64"), lastModifiedLedgerSeq: 10 }], latestLedger: 100 });
        case "simulateTransaction": {
          if (mode === "unauthorized") return result({ error: "HostError: Error(Contract, #3)", latestLedger: 100, events: [] });
          // On a paused pool the contract writes nothing, but its auth check still asks for the guardian.
          const writes = mode === "paused-pool" ? [] : [configKey];
          const resourceFee = mode === "inflated-fee" ? 50_000_000 : 5_000;
          return result({
            latestLedger: 100,
            minResourceFee: String(resourceFee),
            transactionData: new SorobanDataBuilder().setReadWrite(writes).setResourceFee(resourceFee).build().toXDR("base64"),
            results: [{ auth: [auth.toXDR("base64")], xdr: xdr.ScVal.scvVoid().toXDR("base64") }],
            events: [],
          });
        }
        case "sendTransaction":
          sent.push(params.transaction as string);
          return result({ status: "PENDING", hash: HASH, latestLedger: 100, latestLedgerCloseTime: "0" });
        case "getTransaction": {
          const tx = TransactionBuilder.fromXDR(sent[0]!, PASSPHRASE);
          const meta = xdr.TransactionMeta.fromXDR(
            new xdr.TransactionMeta(3, new xdr.TransactionMetaV3({ ext: new xdr.ExtensionPoint(0), txChangesBefore: [], operations: [], txChangesAfter: [], sorobanMeta: null })).toXDR(),
          );
          const txResult = new xdr.TransactionResult({
            feeCharged: xdr.Int64.fromString("100"),
            result: mode === "failed" ? xdr.TransactionResultResult.txFailed([]) : xdr.TransactionResultResult.txSuccess([]),
            ext: new xdr.TransactionResultExt(0),
          });
          return result({
            status: mode === "failed" ? "FAILED" : "SUCCESS",
            txHash: HASH,
            latestLedger: 101,
            latestLedgerCloseTime: "0",
            oldestLedger: 1,
            oldestLedgerCloseTime: "0",
            ledger: 101,
            createdAt: "0",
            applicationOrder: 1,
            feeBump: false,
            envelopeXdr: tx.toEnvelope().toXDR("base64"),
            resultXdr: txResult.toXDR("base64"),
            resultMetaXdr: meta.toXDR("base64"),
          });
        }
        default:
          return Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: `unexpected ${method}` } });
      }
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, sent, methods, stop: () => server.stop(true) };
}

let stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
});

function chainFor(mode: Mode, fee = 123_456) {
  const signer = GuardianSigner.random();
  const rpc = fakeRpc(signer, mode);
  stops.push(rpc.stop);
  const chain = sorobanGuardian({ writzLendId: LEND_ID, rpcUrl: rpc.url, networkPassphrase: PASSPHRASE, feeStroops: fee, maxResourceFeeStroops: 1_000_000, timeoutSeconds: 5 }, signer, new FakeStellar());
  return { chain, rpc, signer };
}

describe("guardian_pause through the writz-lend bindings", () => {
  test("sends one transaction from the guardian, signed by it, calling guardian_pause with its address", async () => {
    const { chain, rpc, signer } = chainFor("pause");
    expect(await chain.pause()).toBe(HASH);
    expect(rpc.sent).toHaveLength(1);
    const tx = TransactionBuilder.fromXDR(rpc.sent[0]!, PASSPHRASE);
    if (!("source" in tx)) throw new Error("expected a plain transaction");
    expect(tx.source).toBe(signer.publicKey);
    expect(tx.signatures).toHaveLength(1);
    expect(Keypair.fromPublicKey(signer.publicKey).verify(tx.hash(), tx.signatures[0]!.signature())).toBe(true);
    // The configured inclusion fee bid, with the simulated resource fee on top.
    expect(Number(tx.fee)).toBeGreaterThanOrEqual(123_456 + 5_000);
    expect(Number(tx.fee)).toBeLessThan(123_456 + 20_000);
    const op = tx.operations[0] as Operation.InvokeHostFunction;
    const call = op.func.invokeContract();
    expect(Address.fromScAddress(call.contractAddress()).toString()).toBe(LEND_ID);
    expect(call.functionName().toString()).toBe("guardian_pause");
    expect(call.args().map((a) => scValToNative(a))).toEqual([signer.publicKey]);
  });

  test("on a pool already paused (the flag unread) the call is still sent: the contract makes it a no-op", async () => {
    const { chain, rpc } = chainFor("paused-pool");
    expect(await chain.pause()).toBe(HASH);
    expect(rpc.sent).toHaveLength(1);
  });

  test("a resource fee above the ceiling is refused by the signer and nothing is sent", async () => {
    const { chain, rpc } = chainFor("inflated-fee");
    await expect(chain.pause()).rejects.toThrow(/guardian signer refuses a fee of \d+ stroops, above the 1123456 allowed/);
    expect(rpc.methods).not.toContain("sendTransaction");
  });

  test("errors never show the RPC URL", async () => {
    const { chain, rpc } = chainFor("failed");
    rpc.stop();
    let message = "";
    try {
      await chain.pause();
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).not.toBe("");
    expect(message).not.toContain(rpc.url);
  });

  test("a refusal by writz-lend throws with the contract error", async () => {
    const { chain, rpc } = chainFor("unauthorized");
    await expect(chain.pause()).rejects.toThrow(/^writz-lend refused guardian_pause: Caller is not the account/);
    expect(rpc.methods).not.toContain("sendTransaction");
  });

  test("a transaction that fails on chain throws with its hash", async () => {
    const { chain } = chainFor("failed");
    await expect(chain.pause()).rejects.toThrow(`guardian_pause transaction ${HASH} ended FAILED`);
  });
});

describe("GuardianSigner", () => {
  const expected = { writzLendId: LEND_ID, maxFeeStroops: 1_000_000 };
  const envelope = (source: string, op: xdr.Operation, fee = "100") =>
    new TransactionBuilder(new Account(source, "1"), { fee, networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(30).build().toXDR();
  const call = (contract: string, fn: string, args: xdr.ScVal[]) => Operation.invokeContractFunction({ contract, function: fn, args });

  test("signs guardian_pause of its own account on writz-lend", async () => {
    const signer = GuardianSigner.random();
    const { signedTxXdr } = await signer.signGuardianPause(envelope(signer.publicKey, call(LEND_ID, "guardian_pause", [new Address(signer.publicKey).toScVal()])), PASSPHRASE, expected);
    expect(TransactionBuilder.fromXDR(signedTxXdr, PASSPHRASE).signatures).toHaveLength(1);
  });

  test("refuses anything else", async () => {
    const signer = GuardianSigner.random();
    const me = new Address(signer.publicKey).toScVal();
    const other = Keypair.random().publicKey();
    const cases: [string, string, RegExp][] = [
      [envelope(other, call(LEND_ID, "guardian_pause", [me])), "another source", /another source/],
      [envelope(signer.publicKey, Operation.bumpSequence({ bumpTo: "2" })), "a classic operation", /one contract call/],
      [envelope(signer.publicKey, call(LEND_ID, "set_paused", [me, xdr.ScVal.scvBool(false)])), "another function", /guardian_pause of its own account/],
      [envelope(signer.publicKey, call(SPV_ID, "guardian_pause", [me])), "another contract", /guardian_pause of its own account/],
      [envelope(signer.publicKey, call(LEND_ID, "guardian_pause", [new Address(other).toScVal()])), "another guardian", /guardian_pause of its own account/],
      [envelope(signer.publicKey, call(LEND_ID, "guardian_pause", [me]), "1000001"), "a fee above the ceiling", /fee of 1000001 stroops/],
    ];
    for (const [txXdr, what, error] of cases) {
      await expect(signer.signGuardianPause(txXdr, PASSPHRASE, expected), what).rejects.toThrow(error);
    }
  });

  test("shows only its public key", () => {
    const signer = GuardianSigner.random();
    expect(JSON.stringify(signer)).toBe(JSON.stringify({ publicKey: signer.publicKey }));
    expect(String(signer)).toBe(`GuardianSigner(${signer.publicKey})`);
    expect(Bun.inspect(signer)).not.toMatch(/S[A-Z2-7]{55}/);
    expect(Object.keys(signer)).not.toContain("keypair");
  });

  test("returns null for text that is not a secret key", () => {
    expect(GuardianSigner.fromSecret(Keypair.random().publicKey())).toBeNull();
    expect(GuardianSigner.fromSecret("")).toBeNull();
  });
});
