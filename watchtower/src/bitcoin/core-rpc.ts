import type { HttpSourceOptions } from "./esplora.ts";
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
  type TxHint,
  uint32,
} from "./source.ts";

type Json = Record<string, unknown>;

/** Bitcoin Core RPC error codes this client distinguishes. */
const RPC_INVALID_PARAMETER = -8; // getblockhash: height out of range
const RPC_INVALID_ADDRESS_OR_KEY = -5; // unknown block or transaction

const MAX_MONEY_BTC = 21_000_000;

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Bitcoin Core JSON-RPC. Credentials, when needed, go in the URL's userinfo
 * (`http://user:password@host:port`) and are sent as HTTP Basic auth.
 *
 * Bitcoin Core answers "No such mempool or blockchain transaction" both when
 * a transaction does not exist and when the node simply has no transaction
 * index (a pruned node never has one). That answer counts as "does not exist"
 * only when the node reports a synced transaction index, or when the caller
 * named the block and the node says the transaction is not in it. Otherwise
 * the source is unavailable for that read.
 */
export class BitcoinCoreSource implements BitcoinSource {
  readonly kind = "bitcoin-core" as const;
  readonly label: string;
  readonly host: string;
  private readonly endpoint: string;
  private readonly authorization: string | undefined;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private txIndexSynced = false;
  private nextId = 1;

  constructor(opts: HttpSourceOptions) {
    const url = new URL(opts.url);
    this.label = opts.label;
    this.host = url.hostname;
    if (url.username || url.password) {
      const user = decodeURIComponent(url.username);
      const pass = decodeURIComponent(url.password);
      this.authorization = "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
      url.username = "";
      url.password = "";
    }
    this.endpoint = url.href;
    this.timeoutMs = opts.timeoutMs;
    this.fetchFn = opts.fetch ?? fetch;
  }

  /** The `chain` field of `getblockchaininfo` ("main", "test", "signet", "regtest"). */
  async chain(): Promise<string> {
    const info = await this.call("getblockchaininfo", []);
    return this.parse(() => {
      const chain = (info as Json | null)?.chain;
      if (typeof chain !== "string") throw new TypeError("chain is missing");
      return chain;
    });
  }

  async tipHeight(): Promise<number> {
    const n = await this.call("getblockcount", []);
    return this.parse(() => nonNegativeInt(n, "block count"));
  }

  async blockHashAt(height: number): Promise<string | null> {
    assertHeight(height, "height");
    try {
      const hash = await this.rawCall("getblockhash", [height]);
      return this.parse(() => normalizeHash(hash, "block hash"));
    } catch (err) {
      if (err instanceof RpcError && err.code === RPC_INVALID_PARAMETER) return null;
      throw this.wrap(err);
    }
  }

  async header(hash: string): Promise<BlockHeader | null> {
    assertHash(hash, "hash");
    const h = await this.headerJson(hash);
    if (h === null) return null;
    return this.parse(() => {
      const header: BlockHeader = {
        hash: normalizeHash(h.hash, "hash"),
        height: nonNegativeInt(h.height, "height"),
        version: blockVersion(h.version),
        time: nonNegativeInt(h.time, "time"),
        bits: bitsFromHex(h.bits),
        nonce: uint32(h.nonce, "nonce"),
        merkleRoot: normalizeHash(h.merkleroot, "merkleroot"),
        prevHash: h.previousblockhash === undefined ? null : normalizeHash(h.previousblockhash, "previousblockhash"),
      };
      if (header.hash !== hash) throw new TypeError("answered for another block");
      return header;
    });
  }

  async tx(txid: string, hint: TxHint = {}): Promise<Tx | null> {
    assertHash(txid, "txid");
    if (hint.blockHash !== undefined) assertHash(hint.blockHash, "blockHash");
    let raw: unknown;
    try {
      raw = await this.rawCall("getrawtransaction", hint.blockHash ? [txid, true, hint.blockHash] : [txid, true]);
    } catch (err) {
      if (err instanceof RpcError && err.code === RPC_INVALID_ADDRESS_OR_KEY && (await this.notFoundIsAuthoritative(err, hint))) {
        return null;
      }
      throw this.wrap(err);
    }
    const t = this.parse(() => {
      if (typeof raw !== "object" || raw === null) throw new TypeError("not an object");
      return raw as Json;
    });
    const parsed = this.parse(() => {
      if (normalizeHash(t.txid, "txid") !== txid) throw new TypeError("answered for another transaction");
      if (!Array.isArray(t.vout)) throw new TypeError("vout is not an array");
      const outputs = t.vout.map((o: Json, i: number) => {
        const index = nonNegativeInt(o.n, `vout[${i}].n`);
        if (index !== i) throw new TypeError("vout is out of order");
        const spk = o.scriptPubKey as Json | undefined;
        return { index, scriptPubKey: normalizeHex(spk?.hex, `vout[${i}].scriptPubKey.hex`), valueSats: btcToSats(o.value) };
      });
      const blockHash = t.blockhash === undefined ? null : normalizeHash(t.blockhash, "blockhash");
      return { outputs, blockHash };
    });
    if (parsed.blockHash === null) return { txid, outputs: parsed.outputs, confirmation: null };
    // The block's height, and whether it is on this node's best chain.
    const h = await this.headerJson(parsed.blockHash);
    if (h === null) throw this.unavailable("confirming block not found");
    const onBestChain = this.parse(() => typeof h.confirmations === "number" && h.confirmations > 0);
    if (!onBestChain) return { txid, outputs: parsed.outputs, confirmation: null };
    const height = this.parse(() => nonNegativeInt(h.height, "height"));
    return { txid, outputs: parsed.outputs, confirmation: { blockHash: parsed.blockHash, height } };
  }

  /**
   * From the UTXO set, which cannot name the spender. `gettxout` answers null
   * both for a spent output and for one that never existed, and without the
   * mempool also for an output whose transaction is itself still in the
   * mempool. So "spent in a block" is reported only once the parent
   * transaction is known to be confirmed on this node's best chain:
   *
   * - With `hint` (the block a quorum found the parent in), from that block's
   *   header alone: on this node's best chain, the parent is confirmed and its
   *   output, absent from the UTXO set, is spent. A pruned node keeps every
   *   header, so this works whatever blocks it has discarded.
   * - Without it, from the parent transaction, which needs a transaction index.
   */
  async outspend(txid: string, vout: number, hint: TxHint = {}): Promise<Outspend> {
    assertHash(txid, "txid");
    assertHeight(vout, "vout");
    if (hint.blockHash !== undefined) assertHash(hint.blockHash, "blockHash");
    const inBlocks = await this.call("gettxout", [txid, vout, false]);
    const withMempool = await this.call("gettxout", [txid, vout, true]);
    const answer = (status: Outspend["status"]): Outspend => ({ status, spendingTxid: null, spendingHeight: null });
    if (inBlocks !== null) return answer(withMempool === null ? "spent-mempool" : "unspent");
    // Not in the confirmed UTXO set, but present once the mempool counts: the
    // parent is unconfirmed and nothing spends the output yet.
    if (withMempool !== null) return answer("unspent");

    if (hint.blockHash !== undefined) {
      const h = await this.headerJson(hint.blockHash);
      if (h === null) throw this.unavailable("the parent's block is unknown to this node");
      const onBestChain = this.parse(() => typeof h.confirmations === "number" && h.confirmations > 0);
      if (!onBestChain) throw this.unavailable("the parent's block is not on this node's best chain");
      return answer("spent-confirmed");
    }
    const parent = await this.tx(txid);
    if (parent === null) throw this.unavailable("parent transaction not found");
    if (parent.confirmation !== null) return answer("spent-confirmed");
    // An unconfirmed parent: its output is spent in the mempool, but only if the parent really is there.
    try {
      await this.rawCall("getmempoolentry", [txid]);
    } catch (err) {
      if (err instanceof RpcError && err.code === RPC_INVALID_ADDRESS_OR_KEY) throw this.unavailable("parent transaction neither confirmed nor in the mempool");
      throw this.wrap(err);
    }
    return answer("spent-mempool");
  }

  private async headerJson(hash: string): Promise<Json | null> {
    try {
      const h = await this.rawCall("getblockheader", [hash, true]);
      return this.parse(() => {
        if (typeof h !== "object" || h === null) throw new TypeError("not an object");
        return h as Json;
      });
    } catch (err) {
      if (err instanceof RpcError && err.code === RPC_INVALID_ADDRESS_OR_KEY) return null;
      throw this.wrap(err);
    }
  }

  /** Whether a "transaction not found" answer means the transaction does not exist. */
  private async notFoundIsAuthoritative(err: RpcError, hint: TxHint): Promise<boolean> {
    if (hint.blockHash !== undefined) {
      // Only the "not in the provided block" answer: "Block hash not found"
      // shares the same code and says nothing about the transaction.
      return /no such transaction found in the provided block/i.test(err.message);
    }
    if (!this.txIndexSynced) {
      const info = (await this.call("getindexinfo", ["txindex"]).catch(() => null)) as Json | null;
      this.txIndexSynced = (info?.txindex as Json | undefined)?.synced === true;
    }
    return this.txIndexSynced;
  }

  /** A call whose RPC errors make the source unavailable. */
  private async call(method: string, params: unknown[]): Promise<unknown> {
    try {
      return await this.rawCall(method, params);
    } catch (err) {
      throw this.wrap(err);
    }
  }

  /** A call that throws `RpcError` for an RPC error, for the callers that tell codes apart. */
  private async rawCall(method: string, params: unknown[]): Promise<unknown> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.authorization) headers.authorization = this.authorization;
    let res: Response;
    try {
      res = await this.fetchFn(this.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "1.0", id: this.nextId++, method, params }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw this.unavailable(err instanceof Error && err.name === "TimeoutError" ? `${method} timed out` : `${method} request failed`);
    }
    // Bitcoin Core answers RPC errors with a JSON body and an HTTP error status.
    let body: Json;
    try {
      body = (await res.json()) as Json;
    } catch {
      throw this.unavailable(`${method}: HTTP ${res.status}`);
    }
    if (typeof body !== "object" || body === null) throw this.unavailable(`${method}: unexpected JSON shape`);
    const error = body.error as Json | null | undefined;
    if (error) {
      if (typeof error.code !== "number") throw this.unavailable(`${method}: malformed error`);
      throw new RpcError(error.code, typeof error.message === "string" ? error.message : "");
    }
    if (!res.ok) throw this.unavailable(`${method}: HTTP ${res.status}`);
    if (!("result" in body)) throw this.unavailable(`${method}: no result`);
    return body.result;
  }

  private wrap(err: unknown): SourceUnavailable {
    if (err instanceof SourceUnavailable) return err;
    if (err instanceof RpcError) return this.unavailable(`RPC error ${err.code}`);
    return this.unavailable("unexpected error");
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

/** Bitcoin Core prints the block version as a signed 32-bit integer; read it as unsigned, like Esplora. */
function blockVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < -0x80000000 || value > 0xffffffff) {
    throw new TypeError("version is not a 32-bit integer");
  }
  return value >>> 0;
}

/** Bitcoin Core reports `bits` as 8 hex characters. */
function bitsFromHex(value: unknown): number {
  if (typeof value !== "string" || !/^[0-9a-fA-F]{8}$/.test(value)) throw new TypeError("bits is not 8 hex characters");
  return Number.parseInt(value, 16);
}

/**
 * Whole satoshis from a BTC amount as Bitcoin Core prints it (at most 8
 * decimals). Every amount up to 21 million BTC times 1e8 is below 2^53, so
 * rounding the product is exact; anything that is not a whole number of
 * satoshis within that range is refused.
 */
export function btcToSats(value: unknown): bigint {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > MAX_MONEY_BTC) {
    throw new TypeError("value is not a BTC amount");
  }
  const sats = Math.round(value * 1e8);
  if (Math.abs(value * 1e8 - sats) > 1e-3) throw new TypeError("value has more than 8 decimals");
  return BigInt(sats);
}
