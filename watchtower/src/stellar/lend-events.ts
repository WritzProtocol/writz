import { scValToNative } from "@stellar/stellar-sdk";
import type { EventGap, StoredCursor } from "../state.ts";
import type { StellarReader } from "./rpc.ts";

/** One `writz-lend` contract event, decoded to native values. */
export interface LendEvent {
  /** RPC event id (unique, ordered). */
  id: string;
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
}

const PAGE_LIMIT = 200;
/** Pages read per poll; a longer backlog continues on the next poll. */
const MAX_PAGES = 25;

/**
 * Reads new `writz-lend` events from Stellar RPC, starting from the stored
 * cursor. The caller stores `next` only after the events were processed, so a
 * crash or a failed check replays them rather than losing them.
 *
 * Stellar RPC keeps events for a limited window. When the stored cursor (or
 * the configured start ledger) is older than that window, the missing ledgers
 * are returned as `gap`, never skipped silently, and reading resumes from the
 * oldest ledger the RPC still has.
 */
export class LendEventFeed {
  constructor(
    private readonly stellar: StellarReader,
    private readonly contractId: string,
    private readonly startLedger: number | undefined,
  ) {}

  async read(stored: StoredCursor | null): Promise<EventBatch> {
    const { oldestLedger, latestLedger } = await this.stellar.retention();
    const filters = [{ type: "contract" as const, contractIds: [this.contractId] }];

    let gap: EventGap | null = null;
    let request: Parameters<StellarReader["getEvents"]>[0];
    if (stored !== null && stored.ledger >= oldestLedger) {
      request = { filters, cursor: stored.cursor, limit: PAGE_LIMIT };
    } else {
      // No usable cursor: the first run, or the RPC no longer holds the
      // ledgers after the stored one.
      const wanted = stored !== null ? stored.ledger + 1 : (this.startLedger ?? oldestLedger);
      if (wanted < oldestLedger) gap = { fromLedger: wanted, toLedger: oldestLedger - 1 };
      request = { filters, startLedger: Math.min(Math.max(wanted, oldestLedger), latestLedger), limit: PAGE_LIMIT };
    }

    const events: LendEvent[] = [];
    let next: StoredCursor = stored ?? { cursor: "", ledger: 0 };
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await this.stellar.getEvents(request);
      for (const e of res.events) {
        events.push({
          id: e.id,
          ledger: e.ledger,
          ledgerClosedAt: e.ledgerClosedAt,
          txHash: e.txHash,
          topics: e.topic.map((t) => scValToNative(t)),
          value: scValToNative(e.value),
          inSuccessfulContractCall: e.inSuccessfulContractCall,
        });
      }
      const lastLedger = res.events.at(-1)?.ledger;
      next = { cursor: res.cursor, ledger: res.events.length < PAGE_LIMIT ? res.latestLedger : (lastLedger ?? res.latestLedger) };
      if (res.events.length < PAGE_LIMIT) break;
      request = { filters, cursor: res.cursor, limit: PAGE_LIMIT };
    }
    return { events, next, gap };
  }
}
