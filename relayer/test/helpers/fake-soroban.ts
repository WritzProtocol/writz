/**
 * A Soroban RPC served from the test process, for handlers that build their
 * own `writz-lend` client: the real client simulates, signs and sends against
 * it, and the test reads what was sent. Nothing leaves the machine.
 */
import {
  Address,
  type FeeBumpTransaction,
  type Operation,
  SorobanDataBuilder,
  StrKey,
  type Transaction,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { Client } from "writz-lend";
import { config } from "../../src/config";

export const RESOURCE_FEE = 5_000_000;
export const INCLUSION_FEE = 100;

export interface Invocation {
  contract: string;
  method: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- decoded contract arguments, whose shape each test knows.
  args: any[];
}

export interface FakeSorobanOptions {
  contractId: string;
  /** What each view returns, by method name, given its arguments. */
  views: Record<string, (args: Invocation["args"]) => unknown>;
  /** The state-changing methods, each called when its transaction succeeds. */
  writes: Record<string, (args: Invocation["args"]) => void>;
}

export function invocation(tx: Transaction): Invocation {
  const call = (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract();
  return {
    contract: Address.fromScAddress(call.contractAddress()).toString(),
    method: call.functionName().toString(),
    args: call.args().map((arg) => scValToNative(arg)),
  };
}

interface RpcRequest {
  id: unknown;
  method: string;
  params: { keys?: string[]; transaction?: string };
}

export class FakeSoroban {
  /** Contract methods simulated, and "account" and "getTransaction" for those reads, in order. */
  calls: string[] = [];
  sent: Transaction[] = [];
  sendStatus: "PENDING" | "ERROR" = "PENDING";
  /** Outcome of a transaction that was accepted. */
  applied: "SUCCESS" | "FAILED" = "SUCCESS";
  /** An account whose lookup fails. Looking up its source is the first step of building a write. */
  unreadableAccount: string | undefined;
  /** A contract method whose simulation arrives here and then fails. */
  failingCall: string | undefined;
  private readonly server: ReturnType<typeof Bun.serve>;

  constructor(private readonly options: FakeSorobanOptions) {
    this.server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (request) => {
        const body = (await request.json()) as RpcRequest;
        const { id } = body;
        try {
          return Response.json({ jsonrpc: "2.0", id, result: this.answer(body) });
        } catch (error) {
          return Response.json({ jsonrpc: "2.0", id, error: { code: -32_000, message: String(error) } });
        }
      },
    });
  }

  get url(): string {
    return `http://127.0.0.1:${this.server.port}`;
  }

  reset(): void {
    this.calls = [];
    this.sent = [];
    this.sendStatus = "PENDING";
    this.applied = "SUCCESS";
    this.unreadableAccount = undefined;
    this.failingCall = undefined;
  }

  stop(): void {
    void this.server.stop(true);
  }

  private answer({ method, params }: RpcRequest): unknown {
    switch (method) {
      case "getLedgerEntries":
        return this.account(params.keys![0]!);
      case "simulateTransaction":
        return this.simulate(params.transaction!);
      case "sendTransaction": {
        const tx = parseTx(params.transaction!);
        this.sent.push(tx);
        return { status: this.sendStatus, hash: tx.hash().toString("hex"), latestLedger: 100, latestLedgerCloseTime: "1" };
      }
      case "getTransaction":
        return this.outcome();
      default:
        throw new Error(`unexpected RPC method ${method}`);
    }
  }

  private simulate(envelope: string) {
    const { contractId, views, writes } = this.options;
    const { contract, method, args } = invocation(parseTx(envelope));
    if (contract !== contractId) throw new Error(`unexpected contract ${contract}`);
    this.calls.push(method);
    if (method === this.failingCall) throw new Error(`${method} failed`);
    const data = new SorobanDataBuilder().setResourceFee(RESOURCE_FEE);
    let retval: xdr.ScVal;
    if (views[method]) {
      const { spec } = new Client({ contractId, networkPassphrase: config.networkPassphrase, rpcUrl: "https://rpc.invalid" });
      const output = spec.getFunc(method).outputs()[0]!;
      // By name: the client's SDK build has its own copy of the enum.
      const isResult = output.switch().name === "scSpecTypeResult";
      retval = spec.nativeToScVal(views[method](args), isResult ? output.result().okType() : output);
    } else if (writes[method]) {
      // A write has a read-write footprint; without one the SDK refuses to sign.
      data.setReadWrite([
        xdr.LedgerKey.contractData(
          new xdr.LedgerKeyContractData({
            contract: new Address(contractId).toScAddress(),
            key: nativeToScVal(method, { type: "symbol" }),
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

  private account(key: string) {
    this.calls.push("account");
    const accountId = xdr.LedgerKey.fromXDR(key, "base64").account().accountId();
    if (StrKey.encodeEd25519PublicKey(accountId.ed25519()) === this.unreadableAccount) throw new Error("RPC is down");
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

  /** The outcome of the last transaction sent. Its write only happens if it succeeded. */
  private outcome() {
    this.calls.push("getTransaction");
    const success = this.applied === "SUCCESS";
    const { method, args } = invocation(this.sent.at(-1)!);
    if (success) this.options.writes[method]!(args);
    const result = new xdr.TransactionResult({
      feeCharged: xdr.Int64.fromString("100"),
      result: success ? xdr.TransactionResultResult.txSuccess([]) : xdr.TransactionResultResult.txFailed([]),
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
      status: this.applied,
      latestLedger: 101,
      ledger: 101,
      createdAt: 1,
      applicationOrder: 1,
      feeBump: false,
      envelopeXdr: this.sent.at(-1)!.toXDR(),
      resultXdr: result.toXDR("base64"),
      resultMetaXdr: meta.toXDR("base64"),
    };
  }
}

function parseTx(envelope: string): Transaction {
  const tx: Transaction | FeeBumpTransaction = TransactionBuilder.fromXDR(envelope, config.networkPassphrase);
  if ("innerTransaction" in tx) throw new Error("unexpected fee bump");
  return tx;
}
