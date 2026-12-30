import { StrKey } from "@stellar/stellar-sdk";
import type { LendEvent } from "./lend-events.ts";

/**
 * The configuration events of the two watched contracts, as their contract
 * code defines them (`writz-lend/src/events.rs`, `bitcoin-spv/src/lib.rs`):
 * the event name is the first topic, the caller the second, and the other
 * fields are the event data, a map. Every other event of `writz-lend` is a
 * user flow; `bitcoin-spv` emits no other event.
 */

export type WatchedContract = "writz-lend" | "bitcoin-spv";

export const WATCHED_CONTRACTS: readonly WatchedContract[] = ["writz-lend", "bitcoin-spv"];

type FieldKind = "address" | "optional-address" | "bool" | "u32" | "u64" | "i128";

interface EventShape {
  /** What the caller topic is, for summaries. */
  caller: "admin" | "guardian";
  fields: Record<string, FieldKind>;
}

export const CONFIG_EVENTS: Record<WatchedContract, Record<string, EventShape>> = {
  "writz-lend": {
    paused_set: { caller: "admin", fields: { paused: "bool" } },
    oracle_set: { caller: "admin", fields: { new_oracle: "address" } },
    entry_ttl_set: { caller: "admin", fields: { entry_ttl_ledgers: "u32" } },
    guardian_set: { caller: "admin", fields: { guardian: "optional-address" } },
    guardian_paused: { caller: "guardian", fields: {} },
    max_total_borrowed_set: { caller: "admin", fields: { max_total_borrowed: "i128" } },
    borrow_timelock_margin_set: { caller: "admin", fields: { borrow_timelock_margin_blocks: "u32" } },
    max_tip_age_set: { caller: "admin", fields: { max_tip_age_secs: "u64" } },
    relayer_set: { caller: "admin", fields: { new_relayer: "address" } },
    spv_contract_set: { caller: "admin", fields: { new_spv_contract: "address" } },
  },
  "bitcoin-spv": {
    ttls_set: { caller: "admin", fields: { header_ttl_ledgers: "u32", consumed_ttl_ledgers: "u32" } },
    submitter_set: { caller: "admin", fields: { submitter: "optional-address" } },
    admin_set: { caller: "admin", fields: { new_admin: "address" } },
  },
};

/**
 * writz-lend's user-flow events: watched by other checks, never configuration.
 * `ladder_stored` follows each `deposit` with its pre-signed transactions.
 * `written_off` is the permissionless write-off of a defaulted position, and
 * `loss_covered` the permissionless cover of a loss with the payer's own USDC.
 * `rung_cosigned`, `liquidation_settled`, `liquidation_refunded`,
 * `overshoot_claimed` and `keeper_refund_claimed` are permissionless too.
 * `liquidate` is what instances from before the escrow emit.
 */
export const LEND_USER_EVENTS: ReadonlySet<string> = new Set(["deposit", "ladder_stored", "borrow", "repay", "repay_full", "liquidate", "liquidation_opened", "rung_cosigned", "liquidation_settled", "liquidation_refunded", "overshoot_claimed", "keeper_refund_claimed", "written_off", "loss_covered", "supply", "withdraw"]);

export interface ConfigEvent {
  contract: WatchedContract;
  name: string;
  /** The address in the caller topic. */
  caller: string;
  /** Each data field as text: an address, `true` or `false`, a decimal number, or `null` for an unset option. */
  fields: Record<string, string | null>;
}

const U64_MAX = (1n << 64n) - 1n;
const I128_MIN = -(1n << 127n);
const I128_MAX = (1n << 127n) - 1n;

function isAddress(value: unknown): value is string {
  return typeof value === "string" && (StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value));
}

function field(kind: FieldKind, value: unknown, what: string): string | null {
  switch (kind) {
    case "address":
      if (!isAddress(value)) throw new TypeError(`${what} is not an address`);
      return value;
    case "optional-address":
      if (value === null || value === undefined) return null;
      if (!isAddress(value)) throw new TypeError(`${what} is not an address or unset`);
      return value;
    case "bool":
      if (typeof value !== "boolean") throw new TypeError(`${what} is not a boolean`);
      return String(value);
    case "u32":
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new TypeError(`${what} is not a u32`);
      return String(value);
    case "u64":
      if (typeof value !== "bigint" || value < 0n || value > U64_MAX) throw new TypeError(`${what} is not a u64`);
      return value.toString();
    case "i128":
      if (typeof value !== "bigint" || value < I128_MIN || value > I128_MAX) throw new TypeError(`${what} is not an i128`);
      return value.toString();
  }
}

/**
 * Decode a configuration event, or throw a `TypeError` when its shape is not
 * the one the contract code defines. Returns `null` for a writz-lend user-flow
 * event. A name that is neither throws: an event this check does not know
 * must never pass unnoticed.
 */
export function decodeConfigEvent(contract: WatchedContract, e: Pick<LendEvent, "topics" | "value">): ConfigEvent | null {
  const name = e.topics[0];
  if (typeof name !== "string") throw new TypeError("the event has no name topic");
  if (contract === "writz-lend" && LEND_USER_EVENTS.has(name)) return null;
  const shape = CONFIG_EVENTS[contract][name];
  if (shape === undefined) throw new TypeError(`${contract} emitted an event this watchtower does not know: ${name}`);
  if (e.topics.length !== 2 || !isAddress(e.topics[1])) throw new TypeError(`${name} does not carry its caller as its one other topic`);
  const names = Object.keys(shape.fields);
  const value = names.length === 0 && (e.value === null || e.value === undefined) ? {} : e.value;
  if (typeof value !== "object" || value === null || Array.isArray(value) || value instanceof Uint8Array) throw new TypeError(`${name} data is not a map`);
  const data = value as Record<string, unknown>;
  const keys = Object.keys(data).sort();
  if (keys.join(",") !== [...names].sort().join(",")) throw new TypeError(`${name} data has fields ${keys.join(", ") || "none"}, expected ${names.join(", ") || "none"}`);
  const fields: Record<string, string | null> = {};
  for (const [f, kind] of Object.entries(shape.fields)) fields[f] = field(kind, data[f], `${name}.${f}`);
  return { contract, name, caller: e.topics[1], fields };
}
