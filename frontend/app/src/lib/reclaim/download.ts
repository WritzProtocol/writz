import { config } from "@/config";
import { downloadJson } from "@/lib/download";
import type { PendingDeposit } from "@/lib/flow/pendingDeposit";
import { depositDetails, depositDetailsFileName } from "./model";

/** Downloads a deposit's details file for the reference reclaim script. */
export function downloadDepositDetails(pd: PendingDeposit): void {
  downloadJson(depositDetailsFileName(pd.btcTxid), JSON.stringify(depositDetails(pd, config.bitcoin.protocolPubkey || null), null, 2));
}
