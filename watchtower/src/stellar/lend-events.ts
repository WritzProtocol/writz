import { scValToNative } from "@stellar/stellar-sdk";
import type { EventGap, StoredCursor } from "../state.ts";
import type { LendArchive } from "./lend-archive.ts";
import type { StellarReader } from "./rpc.ts";

/** One `writz-lend` contract event, decoded to native values. */
export interface LendEvent {
  /** RPC event id (unique, ordered). */
  id: string;
  ledger: number;
  /** Close time of the event's ledger, or `null` for an event read from an archive file, which records none. */
  ledgerClosedAt: string | null;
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
 * cursor. The caller stores `next` only after the events were processed, so a
 * crash or a failed check replays them rather than losing them.
 *
 * Stellar RPC keeps events for a limited window. When the stored cursor (or
 * the configured start ledger) is older than that window, the missing ledgers
 * are returned as `gap`, never skipped silently, and reading resumes from the
 * oldest ledger the RPC still has.
 *
 * With no stored cursor and an archive file configured, the archive's events
 * come first and reading continues on RPC from the archive's cursor. When that
 * cursor is older than the RPC window, the ledgers in between are a gap.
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
    private readonly archive?: () => Promise<LendArchive>,
  ) {}

  async read(stored: StoredCursor | null): Promise<EventBatch> {
    const { oldestLedger, latestLedger } = await this.stellar.retention();
    const filters = [{ type: "contract" as const, contractIds: [this.contractId] }];

    const events: LendEvent[] = [];
    let gap: EventGap | null = null;
    let request: Parameters<StellarReader["getEvents"]>[0];
    let fromLedger: number;
    const archive = stored === null && this.archive !== undefined ? await this.archive() : null;
    const start = this.startLedger;
    if (stored !== null && stored.ledger >= oldestLedger) {
      request = { filters, cursor: stored.cursor, limit: PAGE_LIMIT };
      fromLedger = stored.ledger;
    } else if (archive !== null && (start === undefined || start <= archive.cursorLedger)) {
      events.push(...archive.events.filter((e) => start === undefined || e.ledger >= start));
      if (archive.cursorLedger >= oldestLedger) {
        request = { filters, cursor: archive.cursor, limit: PAGE_LIMIT };
        fromLedger = archive.cursorLedger;
      } else {
        gap = { fromLedger: archive.cursorLedger + 1, toLedger: oldestLedger - 1 };
        fromLedger = Math.min(oldestLedger, latestLedger);
        request = { filters, startLedger: fromLedger, limit: PAGE_LIMIT };
      }
    } else {
      // No usable cursor: the first run, or the RPC no longer holds the
      // ledgers after the stored one.
      const wanted = stored !== null ? stored.ledger + 1 : (start ?? oldestLedger);
      if (wanted < oldestLedger) gap = { fromLedger: wanted, toLedger: oldestLedger - 1 };
      fromLedger = Math.min(Math.max(wanted, oldestLedger), latestLedger);
      request = { filters, startLedger: fromLedger, limit: PAGE_LIMIT };
    }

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
