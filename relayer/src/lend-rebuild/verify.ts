/** Checks a replay against the contract, which is the only authority. */
import { outpointKey, type PositionOutpoint, type ReplayedState } from "./replay.js";

export interface LendChainReader {
  /** The position's status, or null if the contract has no such position. */
  positionStatus(position: PositionOutpoint): Promise<string | null>;
  scaledSupply(supplier: string): Promise<bigint>;
  totalScaledSupply(): Promise<bigint>;
  hasRelease(position: PositionOutpoint): Promise<boolean>;
  /** "Open", "Settled" or "Refunded", or null if the position never had an escrow. */
  escrowStatus(position: PositionOutpoint): Promise<string | null>;
  rungCosigned(position: PositionOutpoint): Promise<boolean>;
}

export interface VerifyResult {
  /** The first difference from the chain, or null when everything agrees. */
  mismatch: string | null;
  /** Positions repaid in full with no release on chain yet. */
  missingReleases: PositionOutpoint[];
}

export async function verifyAgainstChain(state: ReplayedState, chain: LendChainReader): Promise<VerifyResult> {
  const conflict = state.conflicts[0];
  if (conflict) {
    return {
      mismatch: `position ${outpointKey(conflict)}: both repaid in full and co-signed for liquidation`,
      missingReleases: [],
    };
  }
  for (const [key, position] of state.positions) {
    const status = await chain.positionStatus(position);
    if (status !== position.status) {
      return { mismatch: `position ${key}: replay says ${position.status}, chain says ${status ?? "no position"}`, missingReleases: [] };
    }
    // A closed escrow is already covered: it left the position Liquidated or Active.
    if (state.openEscrows.has(key)) {
      const escrow = await chain.escrowStatus(position);
      if (escrow !== "Open") {
        return { mismatch: `escrow of ${key}: replay says Open, chain says ${escrow ?? "no escrow"}`, missingReleases: [] };
      }
    }
    const expected = state.cosignedRungs.has(key);
    if (expected || state.openEscrows.has(key)) {
      const cosigned = await chain.rungCosigned(position);
      if (cosigned !== expected) {
        const says = (value: boolean) => (value ? "co-signed" : "not co-signed");
        return { mismatch: `rung of ${key}: replay says ${says(expected)}, chain says ${says(cosigned)}`, missingReleases: [] };
      }
    }
  }
  for (const [supplier, expected] of state.scaledBySupplier) {
    const scaled = await chain.scaledSupply(supplier);
    if (scaled !== expected) {
      return { mismatch: `supplier ${supplier}: replay says ${expected} scaled, chain says ${scaled}`, missingReleases: [] };
    }
  }
  const total = await chain.totalScaledSupply();
  if (total !== state.totalScaled) {
    return { mismatch: `total scaled supply: replay says ${state.totalScaled}, chain says ${total}`, missingReleases: [] };
  }
  const missingReleases: PositionOutpoint[] = [];
  for (const position of state.repaidInFull) {
    if (!(await chain.hasRelease(position))) missingReleases.push(position);
  }
  return { mismatch: null, missingReleases };
}
