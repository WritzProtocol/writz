import {
  assertHash,
  assertHeight,
  type BitcoinSource,
  type BlockHeader,
  nonNegativeInt,
  normalizeHash,
  normalizeHex,
  type Outspend,
  SourceUnavailable,
  type Tx,
  type TxOutput,
  uint32,
} from "./source.ts";

export interface HttpSourceOptions {
  label: string;
  url: string;
  timeoutMs: number;
  fetch?: typeof fetch;
}

/**
 * Esplora's own "does not exist" answers, as mempool.space and Blockstream
 * send them: HTTP 404, `content-type: text/plain`, and exactly this body.
 */
const BLOCK_NOT_FOUND = "Block not found";
const TX_NOT_FOUND = "Transaction not found";

type Json = Record<string, unknown>;

/**
 * An Esplora REST API (mempool.space, Blockstream and compatible servers).
 *
 * A 404 counts as "does not exist" only when it is Esplora's own answer for
 * that endpoint: a plain-text "Block not found" or "Transaction not found".
 * Any other 404 (a wrong base path, an nginx or CDN error page, Esplora's
 * "endpoint does not exist") makes the source unavailable, so a misconfigured
 * source can never vote that a block or transaction is missing.
 */
export class EsploraSource implements BitcoinSource {
  readonly kind = "esplora" as const;
  readonly label: string;
  readonly host: string;
  private readonly base: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(opts: HttpSourceOptions) {
    const url = new URL(opts.url);
    this.label = opts.label;
    this.host = url.hostname;
    this.base = url.href.replace(/\/+$/, "");
    this.timeoutMs = opts.timeoutMs;
    this.fetchFn = opts.fetch ?? fetch;
  }

  async tipHeight(): Promise<number> {
    const body = await this.getText("/blocks/tip/height", null);
    return this.parse(() => {
      const text = body.trim();
      if (!/^\d+$/.test(text)) throw new TypeError("tip height is not a number");
      return nonNegativeInt(Number(text), "tip height");
    });
  }

  async blockHashAt(height: number): Promise<string | null> {
    assertHeight(height, "height");
    const body = await this.getText(`/block-height/${height}`, BLOCK_NOT_FOUND);
    if (body === null) return null;
    return this.parse(() => normalizeHash(body.trim(), "block hash"));
  }

  async header(hash: string): Promise<BlockHeader | null> {
    assertHash(hash, "hash");
    const b = await this.getJson(`/block/${hash}`, BLOCK_NOT_FOUND);
    if (b === null) return null;
    return this.parse(() => {
      const header: BlockHeader = {
        hash: normalizeHash(b.id, "id"),
        height: nonNegativeInt(b.height, "height"),
        version: uint32(b.version, "version"),
        time: nonNegativeInt(b.timestamp, "timestamp"),
        bits: uint32(b.bits, "bits"),
        nonce: uint32(b.nonce, "nonce"),
        merkleRoot: normalizeHash(b.merkle_root, "merkle_root"),
        prevHash: b.previousblockhash == null ? null : normalizeHash(b.previousblockhash, "previousblockhash"),
      };
      if (header.hash !== hash) throw new TypeError("answered for another block");
      return header;
    });
  }

  async tx(txid: string): Promise<Tx | null> {
    assertHash(txid, "txid");
    const t = await this.getJson(`/tx/${txid}`, TX_NOT_FOUND);
    if (t === null) return null;
    return this.parse(() => {
      if (normalizeHash(t.txid, "txid") !== txid) throw new TypeError("answered for another transaction");
      if (!Array.isArray(t.vout)) throw new TypeError("vout is not an array");
      const outputs: TxOutput[] = t.vout.map((o: Json, index: number) => ({
        index,
        scriptPubKey: normalizeHex(o.scriptpubkey, `vout[${index}].scriptpubkey`),
        valueSats: BigInt(nonNegativeInt(o.value, `vout[${index}].value`)),
      }));
      const status = t.status as Json | undefined;
      if (typeof status?.confirmed !== "boolean") throw new TypeError("status.confirmed is missing");
      const confirmation = status.confirmed
        ? { blockHash: normalizeHash(status.block_hash, "block_hash"), height: nonNegativeInt(status.block_height, "block_height") }
        : null;
      return { txid, outputs, confirmation };
    });
  }

  /**
   * Esplora indexes every transaction, so it needs no block hint. It answers
   * "unspent" for an output that never existed: ask only about outputs a
   * quorum confirmed.
   */
  async outspend(txid: string, vout: number): Promise<Outspend> {
    assertHash(txid, "txid");
    assertHeight(vout, "vout");
    const s = await this.getJson(`/tx/${txid}/outspend/${vout}`, null);
    return this.parse(() => {
      if (s.spent === false) return { status: "unspent", spendingTxid: null, spendingHeight: null };
      if (s.spent !== true) throw new TypeError("spent is not a boolean");
      const status = s.status as Json | undefined;
      if (typeof status?.confirmed !== "boolean") throw new TypeError("status.confirmed is missing");
      return {
        status: status.confirmed ? "spent-confirmed" : "spent-mempool",
        spendingTxid: normalizeHash(s.txid, "txid"),
        spendingHeight: status.confirmed ? nonNegativeInt(status.block_height, "status.block_height") : null,
      };
    });
  }

  /** The body, or `null` for Esplora's exact "not found" answer for this endpoint (`notFound`; `null`: none). */
  private async getText(path: string, notFound: null): Promise<string>;
  private async getText(path: string, notFound: string): Promise<string | null>;
  private async getText(path: string, notFound: string | null): Promise<string | null> {
    let res: Response;
    try {
      res = await this.fetchFn(this.base + path, { signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      throw this.unavailable(err instanceof Error && err.name === "TimeoutError" ? "timed out" : "request failed");
    }
    const body = await res.text().catch(() => {
      throw this.unavailable("could not read the response");
    });
    if (res.status === 404 && notFound !== null && body === notFound && isPlainText(res.headers.get("content-type"))) return null;
    if (!res.ok) throw this.unavailable(`HTTP ${res.status}`);
    return body;
  }

  private async getJson(path: string, notFound: null): Promise<Json>;
  private async getJson(path: string, notFound: string): Promise<Json | null>;
  private async getJson(path: string, notFound: string | null): Promise<Json | null> {
    const body = notFound === null ? await this.getText(path, null) : await this.getText(path, notFound);
    if (body === null) return null;
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      throw this.unavailable("malformed JSON");
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw this.unavailable("unexpected JSON shape");
    return value as Json;
  }

  private parse<T>(fn: () => T): T {
    try {
      return fn();
    } catch (err) {
      throw this.unavailable(`unexpected answer: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private unavailable(reason: string): SourceUnavailable {
    return new SourceUnavailable(this.label, reason);
  }
}

function isPlainText(contentType: string | null): boolean {
  return contentType !== null && /^text\/plain\s*(;|$)/i.test(contentType);
}
