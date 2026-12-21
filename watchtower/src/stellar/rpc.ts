import { createHash } from "node:crypto";
import { Account, Address, Contract, rpc, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-sdk";

/**
 * Plain Stellar RPC reads: simulated contract calls, contract events, ledger
 * entries and ledger close times.
 * Read-only by construction: nothing here signs or submits a transaction.
 */
export interface StellarReader {
  networkPassphrase(): Promise<string>;
  /** Ledger range the RPC still serves events for. */
  retention(): Promise<{ oldestLedger: number; latestLedger: number }>;
  /** Simulate a read-only contract call and return its result as native values. */
  simulateRead(contractId: string, method: string, args?: xdr.ScVal[]): Promise<unknown>;
  getEvents(request: rpc.Api.GetEventsRequest): Promise<rpc.Api.GetEventsResponse>;
  /** Ledger that last wrote a persistent contract-data entry, or `null` when the entry does not exist. */
  contractDataLastModified(contractId: string, key: xdr.ScVal): Promise<number | null>;
  /** Value of a persistent contract-data entry as native values, or `null` when the entry does not exist. */
  contractData(contractId: string, key: xdr.ScVal): Promise<unknown>;
  /**
   * SHA-256 (hex) of a persistent contract-data entry's XDR (`LedgerEntryData`,
   * without its TTL) and the ledger that last wrote it, or `null` when the
   * entry does not exist. Compares an entry without decoding its layout.
   */
  contractDataHash(contractId: string, key: xdr.ScVal): Promise<{ hash: string; lastModified: number } | null>;
  /**
   * Close time of a ledger, in milliseconds. Past the RPC's retention window
   * the oldest ledger it still serves is returned instead, with `retained`
   * false: the ledger asked for closed before `closedAtMs`.
   */
  ledgerCloseTime(ledger: number): Promise<{ closedAtMs: number; retained: boolean }>;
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

  async contractDataLastModified(contractId: string, key: xdr.ScVal): Promise<number | null> {
    const entry = await this.persistentEntry(contractId, key);
    if (entry === undefined) return null;
    if (entry.lastModifiedLedgerSeq === undefined) throw new Error("getLedgerEntries returned no lastModifiedLedgerSeq");
    return entry.lastModifiedLedgerSeq;
  }

  async contractData(contractId: string, key: xdr.ScVal): Promise<unknown> {
    const entry = await this.persistentEntry(contractId, key);
    return entry === undefined ? null : scValToNative(entry.val.contractData().val());
  }

  async contractDataHash(contractId: string, key: xdr.ScVal): Promise<{ hash: string; lastModified: number } | null> {
    const entry = await this.persistentEntry(contractId, key);
    if (entry === undefined) return null;
    if (entry.lastModifiedLedgerSeq === undefined) throw new Error("getLedgerEntries returned no lastModifiedLedgerSeq");
    return { hash: createHash("sha256").update(entry.val.toXDR()).digest("hex"), lastModified: entry.lastModifiedLedgerSeq };
  }

  private async persistentEntry(contractId: string, key: xdr.ScVal): Promise<rpc.Api.LedgerEntryResult | undefined> {
    const ledgerKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({ contract: new Address(contractId).toScAddress(), key, durability: xdr.ContractDataDurability.persistent() }),
    );
    const { entries } = await this.server.getLedgerEntries(ledgerKey);
    return entries[0];
  }

  async ledgerCloseTime(ledger: number): Promise<{ closedAtMs: number; retained: boolean }> {
    const { oldestLedger } = await this.retention();
    const start = Math.max(ledger, oldestLedger);
    const { ledgers } = await this.server.getLedgers({ startLedger: start, pagination: { limit: 1 } });
    const found = ledgers[0];
    if (found?.sequence !== start) throw new Error(`getLedgers did not return ledger ${start}`);
    const seconds = Number(found.ledgerCloseTime);
    if (!Number.isSafeInteger(seconds) || seconds <= 0) throw new Error(`ledger ${start} has no valid close time`);
    return { closedAtMs: seconds * 1000, retained: start === ledger };
  }
}
