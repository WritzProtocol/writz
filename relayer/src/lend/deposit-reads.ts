/**
 * Reads `writz-lend` position state from Stellar, for GET /deposit-status and
 * GET /timeline.
 *
 * Two questions, each answered from the chain rather than inferred:
 *
 *   - How many Bitcoin confirmations does this deployment require? That is
 *     `Config::min_confirmations`, read from the contract's persistent
 *     storage. The contract has no getter for its config, and the constructor
 *     is the only writer of that field, so one read per process is enough.
 *
 *   - Which Stellar transactions acted on this position? The events in
 *     `POSITION_EVENT_KINDS` are published only by a successful call, each
 *     with the Bitcoin txid (internal byte order) as its second topic. Stellar RPC keeps events for a rolling window (about 7
 *     days on testnet), so a position older than that has no events left; its
 *     `Position` entry still proves it was registered, and that is reported
 *     without a hash rather than not at all.
 *
 * Stellar RPC scans at most 10,000 ledgers per `getEvents` request, so a
 * one-shot search of the whole window is about a dozen sequential requests.
 * The index below does that walk once, then follows the tip from its cursor:
 * each later refresh is one request, shared by every caller in flight.
 *
 * Deliberately does not statically import `@stellar/stellar-sdk` at module
 * scope (see `../repay-watcher/poller.ts` for why).
 */

/** One `deposit` event: the Stellar transaction that registered a deposit. */
export interface DepositRecord {
  stellarTxHash: string;
  ledger: number;
  /** ISO 8601 close time of `ledger`. */
  ledgerClosedAt: string;
}

/** The writz-lend events that name a position, by their first topic. */
export const POSITION_EVENT_KINDS = [
  "deposit",
  "borrow",
  "repay",
  "repay_full",
  // Emitted only by contracts deployed before liquidations settled by proof.
  "liquidate",
  "liquidation_opened",
  "rung_cosigned",
  "liquidation_settled",
  "liquidation_refunded",
] as const;
export type PositionEventKind = (typeof POSITION_EVENT_KINDS)[number];

/** What a position event says, decoded from its topics and data. */
export interface DecodedPositionEvent {
  kind: PositionEventKind;
  /** Bitcoin txid, internal byte order. */
  txid: string;
  /** Index of the collateral output in `txid`; absent when the event data was not read. */
  vout?: number;
  /** `borrower` of a borrow, `repayer` of a full repay, `keeper` of a liquidation. */
  account?: string;
  /** USDC stroops of a borrow or a partial repay. */
  amount?: string;
  /** Index of the selected pre-signed transaction, of an opened or co-signed liquidation. */
  rung?: number;
  /**
   * Bitcoin txid of that transaction, internal byte order. For a settled
   * liquidation, the txid that was proved.
   */
  rungTxid?: string;
  /** Bitcoin height an opened liquidation must be co-signed by. */
  deadlineHeight?: number;
}

/** One position event and the Stellar transaction that emitted it. */
export interface PositionEventRecord extends DecodedPositionEvent, DepositRecord {}

/** The subset of `rpc.Server` the index needs, so tests can pass a plain mock. */
export interface DepositEventsServer {
  getHealth(): Promise<{ oldestLedger: number; latestLedger: number }>;
  getEvents(
    request:
      | { filters: DepositEventFilter[]; startLedger: number; limit: number }
      | { filters: DepositEventFilter[]; cursor: string; limit: number },
  ): Promise<{
    events: { topic: unknown[]; value?: unknown; txHash: string; ledger: number; ledgerClosedAt: string }[];
    cursor: string;
    latestLedger: number;
  }>;
}

export interface DepositEventFilter {
  type: "contract";
  contractIds: string[];
  topics: string[][];
}

const PAGE_LIMIT = 200;
/** Pages one refresh may walk; the next refresh continues from the cursor. */
const MAX_PAGES_PER_REFRESH = 20;

/** The ledger a `getEvents` cursor points at (the high 32 bits of its TOID). */
export function ledgerOfCursor(cursor: string): number {
  return Number(BigInt(cursor.split("-")[0]) >> 32n);
}

/** Decodes a `deposit` event's txid topic to internal-order hex; undefined for any other shape. */
export function decodeDepositTxid(topic: unknown[]): string | undefined {
  const decoded = decodePositionEvent({ topic });
  return decoded?.kind === "deposit" ? decoded.txid : undefined;
}

/**
 * Decodes a writz-lend position event: the kind and txid from its topics,
 * and from its data (a map, the `contractevent` default) the account and
 * amount the timeline shows. Undefined for any other event or shape.
 */
export function decodePositionEvent(event: { topic: unknown[]; value?: unknown }): DecodedPositionEvent | undefined {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { scValToNative } = require("@stellar/stellar-sdk") as typeof import("@stellar/stellar-sdk");
  const { topic } = event;
  if (topic.length < 2) return undefined;
  const kind = scValToNative(topic[0] as never) as unknown;
  if (typeof kind !== "string" || !(POSITION_EVENT_KINDS as readonly string[]).includes(kind)) return undefined;
  const txid = scValToNative(topic[1] as never) as unknown;
  if (!(txid instanceof Uint8Array) || txid.length !== 32) return undefined;
  const out: DecodedPositionEvent = { kind: kind as PositionEventKind, txid: Buffer.from(txid).toString("hex") };
  if (event.value === undefined) return out;
  const data = scValToNative(event.value as never) as Record<string, unknown> | null;
  if (!data || typeof data !== "object") return out;
  if (typeof data.vout === "number") out.vout = data.vout;
  // The keeper is a third topic in the events that settle by proof.
  const keeper = topic.length > 2 ? (scValToNative(topic[2] as never) as unknown) : data.keeper;
  const account = data.borrower ?? data.repayer ?? keeper;
  if (typeof account === "string") out.account = account;
  if (typeof data.usdc_amount === "bigint") out.amount = data.usdc_amount.toString();
  if (typeof data.rung === "number") out.rung = data.rung;
  if (data.rung_txid instanceof Uint8Array) out.rungTxid = Buffer.from(data.rung_txid).toString("hex");
  if (typeof data.deadline_height === "number") out.deadlineHeight = data.deadline_height;
  return out;
}

/** Topic patterns one RPC event filter may hold. */
const MAX_TOPICS_PER_FILTER = 5;
/** Events with a third topic, the keeper. A pattern matches only events with its number of topics. */
const KEEPER_TOPIC_KINDS: readonly PositionEventKind[] = ["liquidation_opened", "liquidation_refunded"];

/** One topic pattern per kind, split over as many filters as they need, for one `getEvents` request. */
export function positionEventsFilters(contractId: string): DepositEventFilter[] {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { xdr } = require("@stellar/stellar-sdk") as typeof import("@stellar/stellar-sdk");
  const patterns = POSITION_EVENT_KINDS.map((kind) => [
    xdr.ScVal.scvSymbol(kind).toXDR("base64"),
    "*",
    ...(KEEPER_TOPIC_KINDS.includes(kind) ? ["*"] : []),
  ]);
  const filters: DepositEventFilter[] = [];
  for (let i = 0; i < patterns.length; i += MAX_TOPICS_PER_FILTER) {
    filters.push({ type: "contract", contractIds: [contractId], topics: patterns.slice(i, i + MAX_TOPICS_PER_FILTER) });
  }
  return filters;
}

export interface PositionEventIndexOptions {
  server: DepositEventsServer;
  contractId: string;
  /** A refresh younger than this is reused instead of asking the RPC again. */
  freshForMs: number;
  now?: () => number;
  /** Default to the real position-event topic filters and XDR decoding. */
  filters?: DepositEventFilter[];
  decode?: (event: { topic: unknown[]; value?: unknown }) => DecodedPositionEvent | undefined;
}

/**
 * In-memory index of `writz-lend` position events, keyed by the Bitcoin txid
 * in internal byte order. Per process like the proof cache; a restart
 * rebuilds it from the RPC's retention window (the routes warm it at boot).
 * GET /deposit-status reads the `deposit` event of a position, GET /timeline
 * all of them; both share one index, so one walk serves the two.
 */
export class PositionEventIndex {
  private readonly records = new Map<string, PositionEventRecord[]>();
  private cursor: string | null = null;
  private refreshedAt = -Infinity;
  private inflight: Promise<void> | null = null;
  private readonly now: () => number;
  private readonly decode: (event: { topic: unknown[]; value?: unknown }) => DecodedPositionEvent | undefined;
  private filterValues: DepositEventFilter[] | undefined;

  constructor(private readonly options: PositionEventIndexOptions) {
    this.now = options.now ?? Date.now;
    this.decode = options.decode ?? decodePositionEvent;
    this.filterValues = options.filters;
  }

  /** The `deposit` record for `txidInternal`, after bringing the index up to the tip. */
  async lookup(txidInternal: string): Promise<DepositRecord | undefined> {
    const deposit = (await this.history(txidInternal)).find((e) => e.kind === "deposit");
    return deposit
      ? { stellarTxHash: deposit.stellarTxHash, ledger: deposit.ledger, ledgerClosedAt: deposit.ledgerClosedAt }
      : undefined;
  }

  /** Every indexed event of the position, in ledger order, after bringing the index up to the tip. */
  async history(txidInternal: string): Promise<PositionEventRecord[]> {
    await this.refresh();
    return [...(this.records.get(txidInternal.toLowerCase()) ?? [])];
  }

  /**
   * Coalesced: concurrent callers share one walk, and a fresh one is reused.
   * `force` skips the freshness check and, if a walk is already running,
   * runs one more after it, since that walk may have started before the
   * event the caller is looking for.
   */
  async refresh(force = false): Promise<void> {
    if (!force && this.now() - this.refreshedAt < this.options.freshForMs) return;
    if (this.inflight) {
      await this.inflight;
      if (!force) return;
    }
    this.inflight ??= this.walk()
      .then(() => {
        this.refreshedAt = this.now();
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }

  private filters(): DepositEventFilter[] {
    this.filterValues ??= positionEventsFilters(this.options.contractId);
    return this.filterValues;
  }

  private async walk(): Promise<void> {
    const filters = this.filters();
    for (let page = 0; page < MAX_PAGES_PER_REFRESH; page++) {
      let res: Awaited<ReturnType<DepositEventsServer["getEvents"]>>;
      if (this.cursor) {
        try {
          res = await this.options.server.getEvents({ filters, cursor: this.cursor, limit: PAGE_LIMIT });
        } catch (e) {
          // A cursor that has fallen out of the retention window (a relayer
          // idle for longer than it) is rejected; restart from the oldest
          // retained ledger. Records already indexed stay, they are final.
          const { oldestLedger } = await this.options.server.getHealth();
          if (ledgerOfCursor(this.cursor) >= oldestLedger) throw e;
          this.cursor = null;
          continue;
        }
      } else {
        const { oldestLedger } = await this.options.server.getHealth();
        res = await this.options.server.getEvents({ filters, startLedger: oldestLedger, limit: PAGE_LIMIT });
      }

      for (const event of res.events) {
        const decoded = this.decode(event);
        if (!decoded) continue;
        const list = this.records.get(decoded.txid) ?? [];
        // A restart from the oldest retained ledger walks events it already
        // holds; a transaction emits at most one event per position.
        if (list.some((e) => e.kind === decoded.kind && e.vout === decoded.vout && e.stellarTxHash === event.txHash)) continue;
        list.push({ ...decoded, stellarTxHash: event.txHash, ledger: event.ledger, ledgerClosedAt: event.ledgerClosedAt });
        this.records.set(decoded.txid, list);
      }
      this.cursor = res.cursor;
      // A page that is not full ends at the last ledger it scanned; once that
      // is the RPC's latest ledger, the index is at the tip. A full page ends
      // at its last event, so there may be more in the same range.
      if (res.events.length < PAGE_LIMIT && ledgerOfCursor(res.cursor) >= res.latestLedger) return;
    }
  }
}

/** The subset of `rpc.Server` the storage reads need. */
export interface LedgerEntriesServer {
  getLedgerEntries(...keys: unknown[]): Promise<{ entries: { val: unknown }[] }>;
}

function persistentKey(contractId: string, key: unknown): unknown {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Address, xdr } = require("@stellar/stellar-sdk") as typeof import("@stellar/stellar-sdk");
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key: key as import("@stellar/stellar-sdk").xdr.ScVal,
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
}

async function readPersistent(server: LedgerEntriesServer, contractId: string, key: unknown): Promise<unknown> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { scValToNative } = require("@stellar/stellar-sdk") as typeof import("@stellar/stellar-sdk");
  const res = await server.getLedgerEntries(persistentKey(contractId, key));
  const entry = res.entries[0] as { val: import("@stellar/stellar-sdk").xdr.LedgerEntryData } | undefined;
  return entry ? scValToNative(entry.val.contractData().val()) : undefined;
}

/** `Config::min_confirmations` of the `writz-lend` deployment. */
export async function readMinConfirmations(server: LedgerEntriesServer, contractId: string): Promise<number> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { xdr } = require("@stellar/stellar-sdk") as typeof import("@stellar/stellar-sdk");
  const config = (await readPersistent(server, contractId, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Config")]))) as
    | { min_confirmations?: unknown }
    | undefined;
  const value = config?.min_confirmations;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`writz-lend ${contractId} has no readable Config::min_confirmations on this network`);
  }
  return value;
}

// Outputs probed for a position known only by its txid: the most keys one
// `getLedgerEntries` request takes. A later issue removes the probe.
export const POSITION_PROBE_OUTPUTS = 200;

/**
 * The decoded `Position` at `vout` of this txid (internal byte order). Without
 * a `vout`, the one at the lowest of the first `POSITION_PROBE_OUTPUTS`
 * outputs: for display only, never to pick the position a transaction acts on.
 */
async function readPositionEntry(
  server: LedgerEntriesServer,
  contractId: string,
  txidInternal: string,
  vout?: number,
): Promise<Record<string, unknown> | undefined> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { scValToNative, xdr } = require("@stellar/stellar-sdk") as typeof import("@stellar/stellar-sdk");
  const txid = Buffer.from(txidInternal, "hex");
  const key = (index: number) =>
    persistentKey(
      contractId,
      xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol("Position"),
        xdr.ScVal.scvMap([
          new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("txid"), val: xdr.ScVal.scvBytes(txid) }),
          new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("vout"), val: xdr.ScVal.scvU32(index) }),
        ]),
      ]),
    );
  const keys = vout === undefined ? Array.from({ length: POSITION_PROBE_OUTPUTS }, (_, i) => key(i)) : [key(vout)];
  const res = await server.getLedgerEntries(...keys);
  const positions = res.entries.map((entry) => {
    const { val } = entry as { val: import("@stellar/stellar-sdk").xdr.LedgerEntryData };
    const position = scValToNative(val.contractData().val()) as Record<string, unknown>;
    if (typeof position.collateral_vout !== "number" || (vout !== undefined && position.collateral_vout !== vout)) {
      throw new Error(`writz-lend ${contractId} holds a Position for ${txidInternal} in an unexpected shape`);
    }
    return position;
  });
  return positions.sort((a, b) => (a.collateral_vout as number) - (b.collateral_vout as number))[0];
}

/** True when `writz-lend` holds a `Position` for this txid (internal byte order). */
export async function positionExists(
  server: LedgerEntriesServer,
  contractId: string,
  txidInternal: string,
): Promise<boolean> {
  return (await readPositionEntry(server, contractId, txidInternal)) !== undefined;
}

/** The fields of a writz-lend `Position` the timeline reads. */
export interface PositionSummary {
  /** The depositor's Stellar address; the only account that can borrow against it. */
  depositor: string;
  /** "Active", "Closed", "Liquidating", "Liquidated" or "Defaulted". */
  status: string;
  /** The deposit's 34-byte P2WSH scriptPubKey, hex: the output a release spends. */
  p2wshScriptPubkey: string;
  /** Index of that output in the Bitcoin transaction. */
  vout: number;
}

/**
 * The `Position` at `vout` of this txid (internal byte order), or undefined
 * when writz-lend holds none. A caller that knows the output passes it.
 */
export async function readPosition(
  server: LedgerEntriesServer,
  contractId: string,
  txidInternal: string,
  vout?: number,
): Promise<PositionSummary | undefined> {
  const pos = (await readPositionEntry(server, contractId, txidInternal, vout)) as
    | { depositor?: unknown; status?: unknown; p2wsh_script_pubkey?: unknown; collateral_vout: number }
    | undefined;
  if (!pos) return undefined;
  // A unit enum variant decodes as a one-element vector of its name.
  const status = Array.isArray(pos.status) ? pos.status[0] : pos.status;
  if (typeof pos.depositor !== "string" || !(pos.p2wsh_script_pubkey instanceof Uint8Array)) {
    throw new Error(`writz-lend ${contractId} holds a Position for ${txidInternal} in an unexpected shape`);
  }
  return {
    depositor: pos.depositor,
    status: typeof status === "string" ? status : "unknown",
    p2wshScriptPubkey: Buffer.from(pos.p2wsh_script_pubkey).toString("hex"),
    vout: pos.collateral_vout,
  };
}

/** `Config::usdc_token` of the writz-lend deployment: the USDC a borrow pays out. */
export async function readUsdcToken(server: LedgerEntriesServer, contractId: string): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { xdr } = require("@stellar/stellar-sdk") as typeof import("@stellar/stellar-sdk");
  const config = (await readPersistent(server, contractId, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Config")]))) as
    | { usdc_token?: unknown }
    | undefined;
  if (typeof config?.usdc_token !== "string") {
    throw new Error(`writz-lend ${contractId} has no readable Config::usdc_token on this network`);
  }
  return config.usdc_token;
}

/** The fields of a `writz-lend` `Position` the onboarding funnel checks. */
export interface PositionFacts {
  depositor: string;
  status: "active" | "closed" | "liquidating" | "liquidated";
  debtStroops: bigint;
}

/**
 * Reads the `Position` found for a txid (internal byte order); null when none exists.
 * `usdc_debt` is the stored debt, without the interest accrued since its
 * last update, which is enough to tell a borrowed position from one that
 * never was.
 */
export async function readPositionFacts(
  server: LedgerEntriesServer,
  contractId: string,
  txidInternal: string,
): Promise<PositionFacts | null> {
  const raw = await readPositionEntry(server, contractId, txidInternal);
  if (!raw) return null;
  return positionFactsOf(raw);
}

/** Normalizes a decoded `Position`: a unit enum decodes as `["Active"]`, amounts as bigint or number. */
export function positionFactsOf(raw: Record<string, unknown>): PositionFacts {
  const statusRaw = Array.isArray(raw.status) ? raw.status[0] : raw.status;
  const status = String(statusRaw).toLowerCase();
  if (status !== "active" && status !== "closed" && status !== "liquidating" && status !== "liquidated") {
    throw new Error(`writz-lend returned an unknown position status: ${String(statusRaw)}`);
  }
  const debt = raw.usdc_debt;
  return {
    depositor: String(raw.depositor),
    status,
    debtStroops: typeof debt === "bigint" ? debt : BigInt(String(debt ?? 0)),
  };
}
