/** Checks a replay against the contract, which is the only authority. */
import type { PositionKey, ReplayedState } from "./replay.js";

export interface LendChainReader {
  /** The position's status, or null if the contract has no such position. */
  positionStatus(position: PositionKey): Promise<string | null>;
  scaledSupply(supplier: string): Promise<bigint>;
  totalScaledSupply(): Promise<bigint>;
  hasRelease(position: PositionKey): Promise<boolean>;
  /** "Open", "Settled" or "Refunded", or null if the position never had an escrow. */
  escrowStatus(position: PositionKey): Promise<string | null>;
  rungCosigned(position: PositionKey): Promise<boolean>;
}

export interface VerifyResult {
  /** The first difference from the chain, or null when everything agrees. */
  mismatch: string | null;
  /** Positions repaid in full with no release on chain yet. */
  missingReleases: PositionKey[];
}

export async function verifyAgainstChain(state: ReplayedState, chain: LendChainReader): Promise<VerifyResult> {
  if (state.conflicts.length > 0) {
    return {
      mismatch: `position ${state.conflicts[0]}: both repaid in full and co-signed for liquidation`,
      missingReleases: [],
    };
  }
  for (const [position, expected] of state.positions) {
    const status = await chain.positionStatus(position);
    if (status !== expected) {
      return { mismatch: `position ${position}: replay says ${expected}, chain says ${status ?? "no position"}`, missingReleases: [] };
    }
  }
  // A closed escrow is already covered: it left the position Liquidated or Active.
  for (const position of state.openEscrows) {
    const escrow = await chain.escrowStatus(position);
    if (escrow !== "Open") {
      return { mismatch: `escrow of ${position}: replay says Open, chain says ${escrow ?? "no escrow"}`, missingReleases: [] };
    }
  }
  for (const position of new Set([...state.cosignedRungs.keys(), ...state.openEscrows])) {
    const expected = state.cosignedRungs.has(position);
    const cosigned = await chain.rungCosigned(position);
    if (cosigned !== expected) {
      const says = (value: boolean) => (value ? "co-signed" : "not co-signed");
      return { mismatch: `rung of ${position}: replay says ${says(expected)}, chain says ${says(cosigned)}`, missingReleases: [] };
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
  const missingReleases: PositionKey[] = [];
  for (const position of state.repaidInFull) {
    if (!(await chain.hasRelease(position))) missingReleases.push(position);
  }
  return { mismatch: null, missingReleases };
}
