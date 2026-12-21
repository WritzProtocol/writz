import type { Read } from "@/lib/loan/model";
import type { MockWorld, Reading } from "@/lib/mock/types";

export interface ProtocolData {
  pool: Read<{ totalSupplied: bigint; totalBorrowed: bigint; available: bigint }>;
  /** When the server read these, epoch ms. */
  at: number;
}

const read = <T,>(r: Reading<T>): Read<T> =>
  r.state === "loading" ? { kind: "checking" } : r.state === "failed" ? { kind: "failed" } : { kind: "ok", value: r.value };

export function mockProtocolData(world: MockWorld, now: number): ProtocolData {
  const p = world.protocol;
  if (!p) return { pool: { kind: "failed" }, at: now };
  return { pool: read(p.pool), at: now };
}
