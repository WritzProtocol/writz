import { Client as WritzLendClient } from "writz-lend";
import type { StellarReader } from "./rpc.ts";

export interface ContractIds {
  bitcoinSpv: string;
  writzLend: string;
}

/** A read of `writz-lend` that only a writz-lend contract answers. */
export type LendProbe = () => Promise<void>;

/** `get_pool_totals` through the generated writz-lend bindings, simulated only. */
export function lendProbe(writzLendId: string, rpcUrl: string, networkPassphrase: string): LendProbe {
  const client = new WritzLendClient({ contractId: writzLendId, rpcUrl, networkPassphrase, allowHttp: new URL(rpcUrl).protocol === "http:" });
  return async () => {
    const tx = await client.get_pool_totals();
    if (typeof tx.result?.total_borrowed !== "bigint") throw new Error("get_pool_totals returned an unexpected value");
  };
}

/**
 * Prove the configuration points at the intended network and contracts
 * before watching anything: a mistyped contract ID would otherwise report
 * "clean" forever.
 */
export async function probeContracts(stellar: StellarReader, ids: ContractIds, expectedPassphrase: string, probeLend: LendProbe): Promise<void> {
  const passphrase = await stellar.networkPassphrase();
  if (passphrase !== expectedPassphrase) {
    throw new Error(`Stellar RPC serves the network "${passphrase}", expected "${expectedPassphrase}"`);
  }
  try {
    await probeLend();
  } catch (err) {
    throw new Error(`WATCHTOWER_WRITZ_LEND_ID does not answer as writz-lend: ${err instanceof Error ? err.message : String(err)}`);
  }
  let checkpoint: unknown;
  try {
    checkpoint = await stellar.simulateRead(ids.bitcoinSpv, "get_checkpoint");
  } catch (err) {
    throw new Error(`WATCHTOWER_BITCOIN_SPV_ID does not answer as bitcoin-spv: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (checkpoint === null || checkpoint === undefined) throw new Error("bitcoin-spv has no checkpoint set");
}
