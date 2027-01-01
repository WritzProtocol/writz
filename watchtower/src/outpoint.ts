/** The Bitcoin output that is a position's collateral, which is how writz-lend keys it. */
export interface Outpoint {
  /** Display order (explorer order). */
  txid: string;
  vout: number;
}

/** `txid:vout`, as alerts name a position. */
export function outpointId(o: Outpoint): string {
  return `${o.txid}:${o.vout}`;
}
