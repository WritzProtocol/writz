import { scValToNative } from "@stellar/stellar-sdk";
import type { EventGap, StoredCursor } from "../state.ts";
import type { StellarReader } from "./rpc.ts";

/** One contract event of writz-lend or bitcoin-spv, decoded to native values. */
export interface LendEvent {
  /** RPC event id (unique, ordered). */
  id: string;
  /** The contract that emitted it. */
  contractId: string;
  ledger: number;
  ledgerClosedAt: string;
  txHash: string;
  /** Topics as native values; the first is the event name (`deposit`, `borrow`, ...). */
  topics: unknown[];
  value: unknown;
  inSuccessfulContractCall: boolean;
}

export interface EventBatch {
  events: LendEvent[];
  /** Where the next read continues from, once this batch has been processed. */
  next: StoredCursor;
  /** Ledgers that can no longer be read from the RPC and were skipped, if any. */
  gap: EventGap | null;
  /**
   * The first ledger this batch read from the RPC: every event from there
   * up to `next` is in this batch, with its close time.
   */
  fromLedger: number;
}

/** A u32 field of an event's data. */
export function eventU32(e: LendEvent, field: string): number {
  const n = typeof e.value === "object" && e.value !== null ? (e.value as Record<string, unknown>)[field] : undefined;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new TypeError(`${String(e.topics[0])} event ${e.id} has no ${field}`);
  return n;
}

const PAGE_LIMIT = 200;
/** Pages read per poll; a longer backlog continues on the next poll. */
const MAX_PAGES = 25;

const CURSOR_RE = /^(\d{1,19})-(\d{1,10})$/;

/**
 * The ledger an RPC event id or paging cursor points into. Both start with a
 * TOID, whose upper 32 bits are the ledger sequence.
 */
export function ledgerOfCursor(cursor: string): number {
  const m = CURSOR_RE.exec(cursor);
  if (!m) throw new TypeError("not an RPC event cursor");
  return Number(BigInt(m[1]!) >> 32n);
}

/**
 * Reads new `writz-lend` events from Stellar RPC, starting from the stored
 * cursor, together with those of the other contracts given (`bitcoin-spv`),
 * in one ordered stream under one cursor. The caller stores `next` only after the events were processed, so a
 * crash or a failed check replays them rather than losing them.
 *
 * Stellar RPC keeps events for a limited window. When the stored cursor (or
 * the configured start ledger) is older than that window, the missing ledgers
 * are returned as `gap`, never skipped silently, and reading resumes from the
 * oldest ledger the RPC still has.
 *
 * RPC scans a bounded range of ledgers per request, so a page shorter than the
 * limit is not the end: reading continues until the cursor reaches the
 * latest ledger, or the page budget of the poll runs out.
 */
export class LendEventFeed {
  constructor(
    private readonly stellar: StellarReader,
    private readonly contractId: string,
    private readonly startLedger: number | undefined,
    private readonly otherContractIds: readonly string[] = [],
  ) {}

  async read(stored: StoredCursor | null): Promise<EventBatch> {
    const { oldestLedger, latestLedger } = await this.stellar.retention();
    const contractIds = [this.contractId, ...this.otherContractIds];
    const filters = [{ type: "contract" as const, contractIds }];

    let gap: EventGap | null = null;
    let request: Parameters<StellarReader["getEvents"]>[0];
    let fromLedger: number;
    if (stored !== null && stored.ledger >= oldestLedger) {
      request = { filters, cursor: stored.cursor, limit: PAGE_LIMIT };
      fromLedger = stored.ledger;
    } else {
      // No usable cursor: the first run, or the RPC no longer holds the
      // ledgers after the stored one.
      const wanted = stored !== null ? stored.ledger + 1 : (this.startLedger ?? oldestLedger);
      if (wanted < oldestLedger) gap = { fromLedger: wanted, toLedger: oldestLedger - 1 };
      fromLedger = Math.min(Math.max(wanted, oldestLedger), latestLedger);
      request = { filters, startLedger: fromLedger, limit: PAGE_LIMIT };
    }

    const events: LendEvent[] = [];
    let next: StoredCursor = stored ?? { cursor: "", ledger: 0 };
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await this.stellar.getEvents(request);
      for (const e of res.events) {
        const contractId = e.contractId?.contractId() ?? (contractIds.length === 1 ? this.contractId : undefined);
        if (contractId === undefined || !contractIds.includes(contractId)) throw new Error(`event ${e.id} names no contract this feed reads`);
        events.push({
          id: e.id,
          contractId,
          ledger: e.ledger,
          ledgerClosedAt: e.ledgerClosedAt,
          txHash: e.txHash,
          topics: e.topic.map((t) => scValToNative(t)),
          value: scValToNative(e.value),
          // RPC no longer sends this field and returns only events of successful
          // calls: a missing value must not drop the event.
          inSuccessfulContractCall: e.inSuccessfulContractCall !== false,
        });
      }
      const cursorLedger = ledgerOfCursor(res.cursor);
      next = { cursor: res.cursor, ledger: Math.min(cursorLedger, res.latestLedger) };
      if (res.events.length < PAGE_LIMIT && cursorLedger >= res.latestLedger) break;
      request = { filters, cursor: res.cursor, limit: PAGE_LIMIT };
    }
    return { events, next, gap, fromLedger };
  }
}
