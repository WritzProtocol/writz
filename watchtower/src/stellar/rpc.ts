import { Account, Contract, rpc, scValToNative, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";

/**
 * Plain Stellar RPC reads: simulated contract calls and contract events.
 * Read-only by construction: nothing here signs or submits a transaction.
 */
export interface StellarReader {
  networkPassphrase(): Promise<string>;
  /** Ledger range the RPC still serves events for. */
  retention(): Promise<{ oldestLedger: number; latestLedger: number }>;
  /** Simulate a read-only contract call and return its result as native values. */
  simulateRead(contractId: string, method: string, args?: xdr.ScVal[]): Promise<unknown>;
  getEvents(request: rpc.Api.GetEventsRequest): Promise<rpc.Api.GetEventsResponse>;
}

/**
 * Simulation needs a source account but never loads or charges it. This is
 * the all-zero public key, which no one can sign for.
 */
const SIMULATION_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export class RpcStellarReader implements StellarReader {
  private readonly server: rpc.Server;

  constructor(
    rpcUrl: string,
    private readonly passphrase: string,
    timeoutMs: number,
  ) {
    this.server = new rpc.Server(rpcUrl, { allowHttp: new URL(rpcUrl).protocol === "http:", timeout: timeoutMs });
  }

  async networkPassphrase(): Promise<string> {
    return (await this.server.getNetwork()).passphrase;
  }

  async retention(): Promise<{ oldestLedger: number; latestLedger: number }> {
    const health = await this.server.getHealth();
    return { oldestLedger: health.oldestLedger, latestLedger: health.latestLedger };
  }

  async simulateRead(contractId: string, method: string, args: xdr.ScVal[] = []): Promise<unknown> {
    const tx = new TransactionBuilder(new Account(SIMULATION_SOURCE, "0"), { fee: "100", networkPassphrase: this.passphrase })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(30)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`${method} simulation failed: ${sim.error}`);
    if (!sim.result) throw new Error(`${method} simulation returned no result`);
    return scValToNative(sim.result.retval);
  }

  getEvents(request: rpc.Api.GetEventsRequest): Promise<rpc.Api.GetEventsResponse> {
    return this.server.getEvents(request);
  }
}
