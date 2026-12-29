import { deriveP2WSH } from "@/lib/bitcoin/address";
import type { PendingDeposit } from "@/lib/flow/pendingDeposit";

export type ReclaimWindow =
  | { kind: "unknown" }
  | { kind: "future"; blocksLeft: number }
  | { kind: "reached" };

/** Where the chain stands against a loan's timelock block. CLTV accepts the block itself. */
export function reclaimWindow(height: number, tip: number | null): ReclaimWindow {
  if (tip === null) return { kind: "unknown" };
  return tip >= height ? { kind: "reached" } : { kind: "future", blocksLeft: height - tip };
}

/** What the reference reclaim script in the docs takes, for a deposit no position on chain holds. */
export interface DepositDetails {
  version: 1;
  kind: "writz-deposit-details";
  stellarAddress: string;
  txid: string;
  /** Null when this device never located it: the output paying `lockAddress`. */
  vout: number | null;
  amountSats: string;
  lockAddress: string;
  timelockHeight: number;
  btcPubkey: string;
  protocolPubkey: string | null;
  /** Hex. Null when the scripts can't be rebuilt to match `lockAddress`. */
  redeemScript: string | null;
  scriptPubKey: string | null;
}

/**
 * The details file for a deposit. The scripts are rebuilt from the keys and
 * the timelock and kept only when they pay the saved lock address.
 */
export function depositDetails(pd: PendingDeposit, protocolPubkey: string | null): DepositDetails {
  let scripts: { redeemScript: string; scriptPubKey: string } | null = null;
  if (protocolPubkey) {
    try {
      const lock = deriveP2WSH(protocolPubkey, pd.btcPubkey, pd.timelockHeight);
      if (lock.address === pd.p2wsh) {
        scripts = { redeemScript: lock.redeemScript.toString("hex"), scriptPubKey: lock.scriptPubKey.toString("hex") };
      }
    } catch {
      scripts = null;
    }
  }
  return {
    version: 1,
    kind: "writz-deposit-details",
    stellarAddress: pd.stellarAddress,
    txid: pd.btcTxid,
    vout: pd.vout ?? null,
    amountSats: pd.sats,
    lockAddress: pd.p2wsh,
    timelockHeight: pd.timelockHeight,
    btcPubkey: pd.btcPubkey,
    protocolPubkey,
    redeemScript: scripts?.redeemScript ?? null,
    scriptPubKey: scripts?.scriptPubKey ?? null,
  };
}

export const depositDetailsFileName = (txid: string) => `writz-deposit-${txid.slice(0, 8)}.json`;
