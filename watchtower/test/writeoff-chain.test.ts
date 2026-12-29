import { afterEach, describe, expect, test } from "bun:test";
import { Account, Address, Keypair, Networks, Operation, scValToNative, SorobanDataBuilder, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { internalHash } from "../src/stellar/spv.ts";
import { sorobanWriteOff, WriteOffSendError } from "../src/writeoff/chain.ts";
import { WriteOffSigner } from "../src/writeoff/signer.ts";
import { LEND_ID, SPV_ID } from "./helpers.ts";

const PASSPHRASE = Networks.TESTNET;
const HASH = "ef".repeat(32);
const TXID = "c0".repeat(31) + "01";
const VOUT = 1;

/** The `Outpoint` argument of writz-lend for a txid in internal byte order. */
const outpointArg = (txid: Uint8Array, vout: number, extra: xdr.ScMapEntry[] = []) =>
  xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("txid"), val: xdr.ScVal.scvBytes(Buffer.from(txid)) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("vout"), val: xdr.ScVal.scvU32(vout) }),
    ...extra,
  ]);

type Mode = "accept" | "not-defaulted" | "not-active" | "failed" | "inflated-fee";

/**
 * A local Stellar RPC that answers the calls the contract client makes for
 * `write_off`, and keeps the envelope it was sent.
 */
function fakeRpc(signer: WriteOffSigner, mode: Mode) {
  const sent: string[] = [];
  const methods: string[] = [];
  const positionKey = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(LEND_ID).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Position"), outpointArg(internalHash(TXID), VOUT)]),
      durability: xdr.ContractDataDurability.persistent(),
    }),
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
          if (mode === "not-defaulted") return result({ error: "HostError: Error(Contract, #83)", latestLedger: 100, events: [] });
          if (mode === "not-active") return result({ error: "HostError: Error(Contract, #9)", latestLedger: 100, events: [] });
          const resourceFee = mode === "inflated-fee" ? 50_000_000 : 5_000;
          // write_off needs no authorisation: no auth entries, and it writes the position.
          return result({
            latestLedger: 100,
            minResourceFee: String(resourceFee),
            transactionData: new SorobanDataBuilder().setReadWrite([positionKey]).setResourceFee(resourceFee).build().toXDR("base64"),
            results: [{ auth: [], xdr: xdr.ScVal.scvVoid().toXDR("base64") }],
            events: [],
          });
        }
        case "sendTransaction":
          sent.push(params.transaction as string);
          return result({ status: "PENDING", hash: HASH, latestLedger: 100, latestLedgerCloseTime: "0" });
        case "getTransaction": {
          const tx = TransactionBuilder.fromXDR(sent[0]!, PASSPHRASE);
          const meta = new xdr.TransactionMeta(3, new xdr.TransactionMetaV3({ ext: new xdr.ExtensionPoint(0), txChangesBefore: [], operations: [], txChangesAfter: [], sorobanMeta: null }));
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
  const signer = WriteOffSigner.random();
  const rpc = fakeRpc(signer, mode);
  stops.push(rpc.stop);
  const chain = sorobanWriteOff({ writzLendId: LEND_ID, rpcUrl: rpc.url, networkPassphrase: PASSPHRASE, feeStroops: fee, maxResourceFeeStroops: 1_000_000, timeoutSeconds: 5 }, signer);
  return { chain, rpc, signer };
}

describe("write_off through the writz-lend bindings", () => {
  test("sends one transaction from the write-off account, signed by it, calling write_off with the position's outpoint", async () => {
    const { chain, rpc, signer } = chainFor("accept");
    expect(chain.account).toBe(signer.publicKey);
    expect(chain.maxFeeStroops).toBe(123_456 + 1_000_000);
    const outcome = await chain.writeOff(TXID, VOUT);
    expect(rpc.sent).toHaveLength(1);
    const tx = TransactionBuilder.fromXDR(rpc.sent[0]!, PASSPHRASE);
    if (!("source" in tx)) throw new Error("expected a plain transaction");
    // The fee reported is the signed envelope's: the most it could be charged.
    expect(outcome).toEqual({ kind: "sent", transaction: HASH, feeStroops: Number(tx.fee) });
    expect(tx.source).toBe(signer.publicKey);
    expect(tx.signatures).toHaveLength(1);
    expect(Keypair.fromPublicKey(signer.publicKey).verify(tx.hash(), tx.signatures[0]!.signature())).toBe(true);
    expect(Number(tx.fee)).toBeGreaterThanOrEqual(123_456 + 5_000);
    expect(Number(tx.fee)).toBeLessThan(123_456 + 20_000);
    const call = (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract();
    expect(Address.fromScAddress(call.contractAddress()).toString()).toBe(LEND_ID);
    expect(call.functionName().toString()).toBe("write_off");
    // The contract keys positions by the outpoint, its txid in internal byte order.
    expect(call.args().map((a) => scValToNative(a) as unknown)).toEqual([{ txid: Buffer.from(internalHash(TXID)), vout: VOUT }]);
  });

  test("a refusal by writz-lend is reported by the error's name and sends nothing", async () => {
    for (const [mode, error] of [
      ["not-defaulted", "NotDefaulted"],
      ["not-active", "PositionNotActive"],
    ] as const) {
      const { chain, rpc } = chainFor(mode);
      expect(await chain.writeOff(TXID, VOUT)).toEqual({ kind: "refused", error });
      expect(rpc.methods).not.toContain("sendTransaction");
    }
  });

  test("a resource fee above the ceiling is refused by the signer and nothing is sent", async () => {
    const { chain, rpc } = chainFor("inflated-fee");
    const err = await chain.writeOff(TXID, VOUT).catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/write-off signer refuses a fee of \d+ stroops, above the 1123456 allowed/);
    // Refused before signing: nothing could be charged.
    expect((err as WriteOffSendError).feeStroops).toBeNull();
    expect(rpc.methods).not.toContain("sendTransaction");
  });

  test("a transaction that fails on chain throws with its hash", async () => {
    const { chain, rpc } = chainFor("failed");
    const err = await chain.writeOff(TXID, VOUT).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WriteOffSendError);
    expect((err as Error).message).toBe(`write_off transaction ${HASH} ended FAILED`);
    // It was signed and sent, so it may have been charged: the fee of the signed envelope.
    expect((err as WriteOffSendError).feeStroops).toBe(Number(TransactionBuilder.fromXDR(rpc.sent[0]!, PASSPHRASE).fee));
  });

  test("errors never show the RPC URL", async () => {
    const { chain, rpc } = chainFor("accept");
    rpc.stop();
    let message = "";
    try {
      await chain.writeOff(TXID, VOUT);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).not.toBe("");
    expect(message).not.toContain(rpc.url);
  });
});

describe("WriteOffSigner", () => {
  const txid = internalHash(TXID);
  const expected = { writzLendId: LEND_ID, outpoint: { txid, vout: VOUT }, maxFeeStroops: 1_000_000 };
  const position = outpointArg(txid, VOUT);
  const envelope = (source: string, op: xdr.Operation, fee = "100") =>
    new TransactionBuilder(new Account(source, "1"), { fee, networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(30).build().toXDR();
  const call = (contract: string, fn: string, args: xdr.ScVal[]) => Operation.invokeContractFunction({ contract, function: fn, args });
  const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));

  test("signs write_off of the position asked for on writz-lend", async () => {
    const signer = WriteOffSigner.random();
    const { signedTxXdr } = await signer.signWriteOff(envelope(signer.publicKey, call(LEND_ID, "write_off", [position])), PASSPHRASE, expected);
    expect(TransactionBuilder.fromXDR(signedTxXdr, PASSPHRASE).signatures).toHaveLength(1);
  });

  test("refuses anything else", async () => {
    const signer = WriteOffSigner.random();
    const other = Keypair.random().publicKey();
    const otherTxid = internalHash("d0".repeat(32));
    const cases: [string, string, RegExp][] = [
      [envelope(other, call(LEND_ID, "write_off", [position])), "another source", /write-off signer refuses a transaction from another source/],
      [envelope(signer.publicKey, Operation.bumpSequence({ bumpTo: "2" })), "a classic operation", /one contract call/],
      [envelope(signer.publicKey, call(LEND_ID, "liquidate", [new Address(signer.publicKey).toScVal(), position])), "another function", /write_off of the position asked for/],
      [envelope(signer.publicKey, call(SPV_ID, "write_off", [position])), "another contract", /write_off of the position asked for/],
      [envelope(signer.publicKey, call(LEND_ID, "write_off", [outpointArg(otherTxid, VOUT)])), "another position", /write_off of the position asked for/],
      [envelope(signer.publicKey, call(LEND_ID, "write_off", [outpointArg(txid, VOUT + 1)])), "another output of the same transaction", /write_off of the position asked for/],
      [envelope(signer.publicKey, call(LEND_ID, "write_off", [outpointArg(txid, 0)])), "output 0 of the same transaction", /write_off of the position asked for/],
      [envelope(signer.publicKey, call(LEND_ID, "write_off", [bytes(txid)])), "a bare txid", /write_off of the position asked for/],
      [
        envelope(signer.publicKey, call(LEND_ID, "write_off", [outpointArg(txid, VOUT, [new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("x"), val: xdr.ScVal.scvU32(0) })])])),
        "an outpoint with an extra field",
        /write_off of the position asked for/,
      ],
      [envelope(signer.publicKey, call(LEND_ID, "write_off", [xdr.ScVal.scvVec([bytes(txid), xdr.ScVal.scvU32(VOUT)])])), "the outpoint as a tuple", /write_off of the position asked for/],
      [envelope(signer.publicKey, call(LEND_ID, "write_off", [position, position])), "extra arguments", /write_off of the position asked for/],
      [envelope(signer.publicKey, call(LEND_ID, "write_off", [position]), "1000001"), "a fee above the ceiling", /fee of 1000001 stroops/],
    ];
    for (const [txXdr, what, error] of cases) {
      await expect(signer.signWriteOff(txXdr, PASSPHRASE, expected), what).rejects.toThrow(error);
    }
  });

  test("refuses a call carrying any authorisation entry", async () => {
    const signer = WriteOffSigner.random();
    const op = (auth: xdr.SorobanAuthorizationEntry[]) =>
      Operation.invokeHostFunction({ func: xdr.HostFunction.hostFunctionTypeInvokeContract(new xdr.InvokeContractArgs({ contractAddress: new Address(LEND_ID).toScAddress(), functionName: "write_off", args: [position] })), auth });
    const entry = (fn: string, args: xdr.ScVal[]) =>
      new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
        rootInvocation: new xdr.SorobanAuthorizedInvocation({
          function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(LEND_ID).toScAddress(), functionName: fn, args })),
          subInvocations: [],
        }),
      });
    // Even an entry for write_off itself: the call needs none.
    for (const e of [entry("write_off", [position]), entry("set_paused", [new Address(signer.publicKey).toScVal(), xdr.ScVal.scvBool(false)])]) {
      await expect(signer.signWriteOff(envelope(signer.publicKey, op([e])), PASSPHRASE, expected)).rejects.toThrow(/refuses a call carrying authorisation entries/);
    }
    // Without entries the same call is signed.
    await expect(signer.signWriteOff(envelope(signer.publicKey, op([])), PASSPHRASE, expected)).resolves.toBeDefined();
  });

  test("refuses a fee-bump envelope", async () => {
    const signer = WriteOffSigner.random();
    const inner = TransactionBuilder.fromXDR(envelope(signer.publicKey, call(LEND_ID, "write_off", [position])), PASSPHRASE);
    if (!("source" in inner)) throw new Error("expected a plain transaction");
    const bump = TransactionBuilder.buildFeeBumpTransaction(signer.publicKey, "200", inner, PASSPHRASE).toXDR();
    await expect(signer.signWriteOff(bump, PASSPHRASE, expected)).rejects.toThrow(/write-off signer refuses a transaction from another source/);
  });

  test("shows only its public key", () => {
    const signer = WriteOffSigner.random();
    expect(JSON.stringify(signer)).toBe(JSON.stringify({ publicKey: signer.publicKey }));
    expect(String(signer)).toBe(`WriteOffSigner(${signer.publicKey})`);
    expect(Bun.inspect(signer)).not.toMatch(/S[A-Z2-7]{55}/);
    expect(Object.keys(signer)).not.toContain("keypair");
  });

  test("returns null for text that is not a secret key", () => {
    expect(WriteOffSigner.fromSecret(Keypair.random().publicKey())).toBeNull();
    expect(WriteOffSigner.fromSecret("")).toBeNull();
  });
});
