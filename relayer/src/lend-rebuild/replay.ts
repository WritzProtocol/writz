/** What the archived events say the contract's state must be. */
import type { LendEventRow } from "../lend-events/store.js";

export type ExpectedStatus = "Active" | "Closed" | "Liquidating" | "Liquidated" | "Defaulted";

/** A position's collateral outpoint, txid in internal byte order, hex. */
export interface PositionOutpoint {
  txid: string;
  vout: number;
}

export interface ReplayedPosition extends PositionOutpoint {
  status: ExpectedStatus;
}

export const outpointKey = ({ txid, vout }: PositionOutpoint): string => `${txid}:${vout}`;

export interface ReplayedState {
  /** By `outpointKey`. */
  positions: Map<string, ReplayedPosition>;
  /** Scaled supply by supplier address. */
  scaledBySupplier: Map<string, bigint>;
  totalScaled: bigint;
  /** Positions repaid in full, which are owed a release. */
  repaidInFull: PositionOutpoint[];
  /** The rung whose co-signature was published, by `outpointKey`. */
  cosignedRungs: Map<string, number>;
  /** Positions whose liquidation escrow is neither settled nor refunded, by `outpointKey`. */
  openEscrows: Set<string>;
  /**
   * Positions both repaid in full and co-signed for liquidation: the same
   * Bitcoin output promised twice. Must stay empty.
   */
  conflicts: PositionOutpoint[];
}

function outpointOf(row: LendEventRow): PositionOutpoint {
  const { vout } = JSON.parse(row.data) as { vout?: unknown };
  if (typeof vout !== "number" || !Number.isInteger(vout) || vout < 0) {
    throw new Error(`${row.name} event ${row.id} has no vout`);
  }
  return { txid: row.subject, vout };
}

function cosignedRung(row: LendEventRow): number {
  const { rung } = JSON.parse(row.data) as { rung?: unknown };
  if (typeof rung !== "number") throw new Error(`${row.name} event ${row.id} has no rung`);
  return rung;
}

function scaledAmount(row: LendEventRow): bigint {
  const { scaled_amount: scaled } = JSON.parse(row.data) as { scaled_amount?: string };
  if (scaled === undefined) throw new Error(`${row.name} event ${row.id} has no scaled_amount`);
  return BigInt(scaled);
}

export function replay(rows: LendEventRow[]): ReplayedState {
  const positions = new Map<string, ReplayedPosition>();
  const setStatus = (row: LendEventRow, status: ExpectedStatus): PositionOutpoint => {
    const outpoint = outpointOf(row);
    positions.set(outpointKey(outpoint), { ...outpoint, status });
    return outpoint;
  };
  const scaledBySupplier = new Map<string, bigint>();
  const repaidInFull: PositionOutpoint[] = [];
  const cosignedRungs = new Map<string, number>();
  const openEscrows = new Set<string>();

  for (const row of rows) {
    switch (row.name) {
      case "deposit":
        setStatus(row, "Active");
        break;
      case "repay_full":
        repaidInFull.push(setStatus(row, "Closed"));
        break;
      case "liquidate":
        setStatus(row, "Liquidated");
        break;
      case "liquidation_opened":
        openEscrows.add(outpointKey(setStatus(row, "Liquidating")));
        break;
      case "rung_cosigned":
        cosignedRungs.set(outpointKey(outpointOf(row)), cosignedRung(row));
        break;
      case "liquidation_settled":
        openEscrows.delete(outpointKey(setStatus(row, "Liquidated")));
        break;
      case "liquidation_refunded":
        openEscrows.delete(outpointKey(setStatus(row, "Active")));
        break;
      case "written_off":
        setStatus(row, "Defaulted");
        break;
      case "supply":
        scaledBySupplier.set(row.subject, (scaledBySupplier.get(row.subject) ?? 0n) + scaledAmount(row));
        break;
      case "withdraw":
        scaledBySupplier.set(row.subject, (scaledBySupplier.get(row.subject) ?? 0n) - scaledAmount(row));
        break;
    }
  }

  let totalScaled = 0n;
  for (const scaled of scaledBySupplier.values()) totalScaled += scaled;
  const conflicts = repaidInFull.filter((position) => cosignedRungs.has(outpointKey(position)));
  return { positions, scaledBySupplier, totalScaled, repaidInFull, cosignedRungs, openEscrows, conflicts };
}
