/** What the archived events say the contract's state must be. */
import type { LendEventRow } from "../lend-events/store.js";

export type ExpectedStatus = "Active" | "Closed" | "Liquidating" | "Liquidated" | "Defaulted";

/**
 * A position's identity: `txid:vout`, the txid in internal byte order. An
 * event of a contract that did not publish the output index gives the txid
 * alone.
 */
export type PositionKey = string;

export interface ReplayedState {
  positions: Map<PositionKey, ExpectedStatus>;
  /** Scaled supply by supplier address. */
  scaledBySupplier: Map<string, bigint>;
  totalScaled: bigint;
  /** Positions repaid in full, which are owed a release. */
  repaidInFull: PositionKey[];
  /** The rung whose co-signature was published, by position. */
  cosignedRungs: Map<PositionKey, number>;
  /** Positions whose liquidation escrow is neither settled nor refunded. */
  openEscrows: Set<PositionKey>;
  /**
   * Positions both repaid in full and co-signed for liquidation: the same
   * Bitcoin output promised twice. Must stay empty.
   */
  conflicts: PositionKey[];
}

export function positionKey(row: Pick<LendEventRow, "subject" | "data">): PositionKey {
  const vout = (JSON.parse(row.data) as { vout?: number } | null)?.vout;
  return vout === undefined ? row.subject : `${row.subject}:${vout}`;
}

/** The Bitcoin txid of a position, internal byte order. */
export function txidOfKey(key: PositionKey): string {
  return key.split(":")[0]!;
}

function cosignedRung(row: LendEventRow): number {
  const { rung } = JSON.parse(row.data) as { rung?: number };
  if (rung === undefined) throw new Error(`${row.name} event ${row.id} has no rung`);
  return rung;
}

function scaledAmount(row: LendEventRow): bigint {
  const { scaled_amount: scaled } = JSON.parse(row.data) as { scaled_amount?: string };
  if (scaled === undefined) throw new Error(`${row.name} event ${row.id} has no scaled_amount`);
  return BigInt(scaled);
}

export function replay(rows: LendEventRow[]): ReplayedState {
  const positions = new Map<PositionKey, ExpectedStatus>();
  const scaledBySupplier = new Map<string, bigint>();
  const repaidInFull: PositionKey[] = [];
  const cosignedRungs = new Map<PositionKey, number>();
  const openEscrows = new Set<PositionKey>();

  for (const row of rows) {
    switch (row.name) {
      case "deposit":
        positions.set(positionKey(row), "Active");
        break;
      case "repay_full":
        positions.set(positionKey(row), "Closed");
        repaidInFull.push(positionKey(row));
        break;
      case "liquidate":
        positions.set(positionKey(row), "Liquidated");
        break;
      case "liquidation_opened":
        positions.set(positionKey(row), "Liquidating");
        openEscrows.add(positionKey(row));
        break;
      case "rung_cosigned":
        cosignedRungs.set(positionKey(row), cosignedRung(row));
        break;
      case "liquidation_settled":
        positions.set(positionKey(row), "Liquidated");
        openEscrows.delete(positionKey(row));
        break;
      case "liquidation_refunded":
        positions.set(positionKey(row), "Active");
        openEscrows.delete(positionKey(row));
        break;
      case "written_off":
        positions.set(positionKey(row), "Defaulted");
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
  const conflicts = repaidInFull.filter((key) => cosignedRungs.has(key));
  return { positions, scaledBySupplier, totalScaled, repaidInFull, cosignedRungs, openEscrows, conflicts };
}
