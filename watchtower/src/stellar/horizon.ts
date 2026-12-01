/**
 * Plain Horizon reads of one Stellar account (its balance and reserve, and its
 * transactions) and of ledger close times. Read-only: nothing here signs or submits a transaction.
 *
 * Errors name the request path, never the Horizon URL: a provider URL can
 * carry an API key.
 */

export interface HorizonAccount {
  balanceStroops: bigint;
  sellingLiabilitiesStroops: bigint;
  subentryCount: number;
  numSponsoring: number;
  numSponsored: number;
}

export interface HorizonTx {
  hash: string;
  /** Orders transactions; also the cursor to page from. */
  pagingToken: string;
  createdAtMs: number;
  successful: boolean;
  feeChargedStroops: bigint;
  /** The account that paid the fee (the fee-bump payer, if any). */
  feeAccount: string;
  /** The transaction's source account (the inner transaction's, for a fee bump). */
  sourceAccount: string;
  envelopeXdr: string;
}

export interface HorizonReader {
  networkPassphrase(): Promise<string>;
  /** The account, or `null` when Horizon affirms it does not exist. */
  account(accountId: string): Promise<HorizonAccount | null>;
  /** Base reserve of the latest ledger. */
  baseReserveStroops(): Promise<bigint>;
  /** One page of the account's transactions, failed ones included. */
  transactions(accountId: string, page: { order: "asc" | "desc"; cursor?: string; limit: number }): Promise<HorizonTx[]>;
  /** Close time of a ledger in milliseconds, or `null` when Horizon affirms it does not have that ledger. */
  ledgerCloseTime(sequence: number): Promise<number | null>;
}

type Json = Record<string, unknown>;

/** A decimal XLM amount ("12.3456789") as stroops. */
export function xlmToStroops(value: unknown, what: string): bigint {
  if (typeof value !== "string" || !/^\d+(\.\d{1,7})?$/.test(value)) throw new TypeError(`${what} is not an XLM amount`);
  const [whole, frac = ""] = value.split(".");
  return BigInt(whole!) * 10_000_000n + BigInt(frac.padEnd(7, "0"));
}

function int(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new TypeError(`${what} is not a non-negative integer`);
  return value;
}

function str(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "") throw new TypeError(`${what} is not a string`);
  return value;
}

function stroops(value: unknown, what: string): bigint {
  if (typeof value !== "string" || !/^\d+$/.test(value)) throw new TypeError(`${what} is not a whole number of stroops`);
  return BigInt(value);
}

function records(body: Json, what: string): Json[] {
  const list = (body._embedded as Json | undefined)?.records;
  if (!Array.isArray(list)) throw new TypeError(`${what} has no records`);
  return list as Json[];
}

export class HttpHorizon implements HorizonReader {
  private readonly base: string;
  private readonly fetchFn: typeof fetch;

  constructor(
    url: string,
    private readonly timeoutMs: number,
    fetchFn?: typeof fetch,
  ) {
    this.base = new URL(url).href.replace(/\/+$/, "");
    this.fetchFn = fetchFn ?? fetch;
  }

  async networkPassphrase(): Promise<string> {
    const body = await this.get("/");
    return str(body?.network_passphrase, "network_passphrase");
  }

  async account(accountId: string): Promise<HorizonAccount | null> {
    const body = await this.get(`/accounts/${encodeURIComponent(accountId)}`, true);
    if (body === null) return null;
    const balances = body.balances;
    if (!Array.isArray(balances)) throw new TypeError("account has no balances");
    const native = (balances as Json[]).find((b) => b.asset_type === "native");
    if (!native) throw new TypeError("account has no native balance");
    return {
      balanceStroops: xlmToStroops(native.balance, "native balance"),
      sellingLiabilitiesStroops: xlmToStroops(native.selling_liabilities, "native selling liabilities"),
      subentryCount: int(body.subentry_count, "subentry_count"),
      numSponsoring: int(body.num_sponsoring ?? 0, "num_sponsoring"),
      numSponsored: int(body.num_sponsored ?? 0, "num_sponsored"),
    };
  }

  async baseReserveStroops(): Promise<bigint> {
    const body = await this.get("/ledgers?order=desc&limit=1");
    const latest = records(body!, "ledgers")[0];
    if (!latest) throw new TypeError("no ledger returned");
    return BigInt(int(latest.base_reserve_in_stroops, "base_reserve_in_stroops"));
  }

  async transactions(accountId: string, page: { order: "asc" | "desc"; cursor?: string; limit: number }): Promise<HorizonTx[]> {
    const query = new URLSearchParams({ order: page.order, limit: String(page.limit), include_failed: "true" });
    if (page.cursor !== undefined) query.set("cursor", page.cursor);
    const body = await this.get(`/accounts/${encodeURIComponent(accountId)}/transactions?${query}`);
    return records(body!, "transactions").map((r, i) => {
      const what = `transaction ${i}`;
      const createdAtMs = Date.parse(str(r.created_at, `${what} created_at`));
      if (Number.isNaN(createdAtMs)) throw new TypeError(`${what} created_at is not a time`);
      if (typeof r.successful !== "boolean") throw new TypeError(`${what} successful is not a boolean`);
      return {
        hash: str(r.hash, `${what} hash`),
        pagingToken: str(r.paging_token, `${what} paging_token`),
        createdAtMs,
        successful: r.successful,
        feeChargedStroops: stroops(r.fee_charged, `${what} fee_charged`),
        feeAccount: str(r.fee_account, `${what} fee_account`),
        sourceAccount: str(r.source_account, `${what} source_account`),
        envelopeXdr: str(r.envelope_xdr, `${what} envelope_xdr`),
      };
    });
  }

  async ledgerCloseTime(sequence: number): Promise<number | null> {
    const body = await this.get(`/ledgers/${int(sequence, "ledger sequence")}`, true);
    if (body === null) return null;
    if (body.sequence !== sequence) throw new TypeError(`Horizon answered for another ledger than ${sequence}`);
    const closedAtMs = Date.parse(str(body.closed_at, "closed_at"));
    if (Number.isNaN(closedAtMs)) throw new TypeError("closed_at is not a time");
    return closedAtMs;
  }

  private async get(path: string, allowNotFound = false): Promise<Json | null> {
    let res: Response;
    try {
      res = await this.fetchFn(this.base + path, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      throw new Error(`Horizon ${path.split("?")[0]}: ${err instanceof Error ? err.message : String(err)}`);
    }
    // Only Horizon's own "not found" problem counts as absent, never a proxy's 404 page.
    if (allowNotFound && res.status === 404) {
      const problem = (await res.json().catch(() => null)) as Json | null;
      if (problem?.type === "https://stellar.org/horizon-errors/not_found") return null;
    }
    if (!res.ok) throw new Error(`Horizon ${path.split("?")[0]}: HTTP ${res.status}`);
    try {
      return (await res.json()) as Json;
    } catch {
      throw new Error(`Horizon ${path.split("?")[0]}: answer is not JSON`);
    }
  }
}
