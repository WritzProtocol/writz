import { describe, expect, test } from "bun:test";
import { BitcoinCoreSource, btcToSats } from "../src/bitcoin/core-rpc.ts";
import { SourceUnavailable } from "../src/bitcoin/source.ts";
import { fakeFetch, SIGNET_GENESIS } from "./helpers.ts";

const TXID = "2936c0587b07cf926e5d546ff5179ffb3ee9b7fed51d578fd048d98c59914b91";
const BLOCK = "00000005bd0c8ba9e28c400dc2d03ccc8bcf20db6cdeea10525efcb8dc514cae";

type Handler = (params: unknown[]) => { result?: unknown; error?: { code: number; message: string } };

function node(methods: Record<string, Handler>) {
  const f = fakeFetch((_url, init) => {
    const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    const h = methods[method];
    if (!h) return Response.json({ result: null, error: { code: -32601, message: "Method not found" }, id: 1 }, { status: 404 });
    const { result = null, error = null } = h(params);
    return Response.json({ result, error, id: 1 }, { status: error ? 500 : 200 });
  });
  const src = new BitcoinCoreSource({ label: "node", url: "http://watch:s3cret@10.0.0.5:38332/", timeoutMs: 1_000, fetch: f.fetch });
  return { src, calls: f.calls };
}

const notFound = { error: { code: -5, message: "No such mempool or blockchain transaction. Use gettransaction for wallet transactions." } };
const rawTx = (blockhash?: string) => ({
  result: {
    txid: TXID,
    vout: [
      { n: 0, value: 0.121365, scriptPubKey: { hex: "5120" + "61".repeat(32) } },
      { n: 1, value: 20999999.99999999, scriptPubKey: { hex: "0014" + "ab".repeat(20) } },
    ],
    ...(blockhash ? { blockhash, confirmations: 3 } : {}),
  },
});
const header = (confirmations: number) => ({
  result: { hash: BLOCK, height: 331477, version: -1, time: 1795047067, bits: "1e0377ae", nonce: 7, merkleroot: "aa".repeat(32), previousblockhash: "bb".repeat(32), confirmations },
});

describe("BitcoinCoreSource", () => {
  test("sends credentials as Basic auth and keeps them out of the URL", async () => {
    const { src, calls } = node({ getblockcount: () => ({ result: 331477 }) });
    expect(await src.tipHeight()).toBe(331477);
    expect(calls[0]!.url).toBe("http://10.0.0.5:38332/");
    expect((calls[0]!.init?.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("watch:s3cret").toString("base64")}`);
  });

  test("reads the chain and block hashes; a height above the tip is null", async () => {
    const { src } = node({
      getblockchaininfo: () => ({ result: { chain: "signet" } }),
      getblockhash: ([h]) => (h === 0 ? { result: SIGNET_GENESIS } : { error: { code: -8, message: "Block height out of range" } }),
    });
    expect(await src.chain()).toBe("signet");
    expect(await src.blockHashAt(0)).toBe(SIGNET_GENESIS);
    expect(await src.blockHashAt(99999999)).toBeNull();
  });

  test("normalizes a header: unsigned version and numeric bits", async () => {
    const { src } = node({ getblockheader: () => header(3) });
    expect(await src.header(BLOCK)).toEqual({
      hash: BLOCK,
      height: 331477,
      version: 0xffffffff,
      time: 1795047067,
      bits: 0x1e0377ae,
      nonce: 7,
      merkleRoot: "aa".repeat(32),
      prevHash: "bb".repeat(32),
    });
  });

  test("an unknown block is null", async () => {
    const { src } = node({ getblockheader: () => ({ error: { code: -5, message: "Block not found" } }) });
    expect(await src.header(BLOCK)).toBeNull();
  });

  test("normalizes a confirmed transaction, with values in exact satoshis", async () => {
    const { src } = node({ getrawtransaction: () => rawTx(BLOCK), getblockheader: () => header(3) });
    expect(await src.tx(TXID)).toEqual({
      txid: TXID,
      outputs: [
        { index: 0, scriptPubKey: "5120" + "61".repeat(32), valueSats: 12136500n },
        { index: 1, scriptPubKey: "0014" + "ab".repeat(20), valueSats: 2099999999999999n },
      ],
      confirmation: { blockHash: BLOCK, height: 331477 },
    });
  });

  test("a transaction in a block off the node's best chain has no confirmation", async () => {
    const { src } = node({ getrawtransaction: () => rawTx(BLOCK), getblockheader: () => header(-1) });
    expect((await src.tx(TXID))?.confirmation).toBeNull();
  });

  test("'not found' without a transaction index is unavailable, never null", async () => {
    const { src } = node({ getrawtransaction: () => notFound, getindexinfo: () => ({ result: {} }) });
    await expect(src.tx(TXID)).rejects.toBeInstanceOf(SourceUnavailable);
  });

  test("'not found' with a synced transaction index is null", async () => {
    const { src } = node({ getrawtransaction: () => notFound, getindexinfo: () => ({ result: { txindex: { synced: true, best_block_height: 331477 } } }) });
    expect(await src.tx(TXID)).toBeNull();
  });

  test("with a block hint, only 'not in the provided block' is null", async () => {
    const inBlock = node({ getrawtransaction: () => ({ error: { code: -5, message: "No such transaction found in the provided block. Use gettransaction for wallet transactions." } }) });
    expect(await inBlock.src.tx(TXID, { blockHash: BLOCK })).toBeNull();
    const noBlock = node({ getrawtransaction: () => ({ error: { code: -5, message: "Block hash not found" } }) });
    await expect(noBlock.src.tx(TXID, { blockHash: BLOCK })).rejects.toBeInstanceOf(SourceUnavailable);
  });

  test("passes the block hint to getrawtransaction", async () => {
    const { src, calls } = node({ getrawtransaction: () => rawTx(BLOCK), getblockheader: () => header(3) });
    await src.tx(TXID, { blockHash: BLOCK });
    expect(JSON.parse(String(calls[0]!.init?.body)).params).toEqual([TXID, true, BLOCK]);
  });

  test("reads the spend status from the UTXO set", async () => {
    const utxo = { result: { value: 0.1 } };
    const spentInBlock = node({ gettxout: () => ({ result: null }), getrawtransaction: () => rawTx(BLOCK), getblockheader: () => header(3) });
    expect(await spentInBlock.src.outspend(TXID, 0)).toEqual({ status: "spent-confirmed", spendingTxid: null, spendingHeight: null });
    const spentInMempool = node({ gettxout: ([, , mempool]) => (mempool ? { result: null } : utxo) });
    expect(await spentInMempool.src.outspend(TXID, 0)).toEqual({ status: "spent-mempool", spendingTxid: null, spendingHeight: null });
    const unspent = node({ gettxout: () => utxo });
    expect(await unspent.src.outspend(TXID, 0)).toEqual({ status: "unspent", spendingTxid: null, spendingHeight: null });
  });

  test("an output of an unconfirmed parent is never reported spent in a block", async () => {
    const utxo = { result: { value: 0.1 } };
    // The parent is only in the mempool: the confirmed UTXO set does not have the output.
    const unspent = node({ gettxout: ([, , mempool]) => (mempool ? utxo : { result: null }), getrawtransaction: () => rawTx() });
    expect(await unspent.src.outspend(TXID, 0)).toEqual({ status: "unspent", spendingTxid: null, spendingHeight: null });
    const spent = node({ gettxout: () => ({ result: null }), getrawtransaction: () => rawTx(), getmempoolentry: () => ({ result: { vsize: 150 } }) });
    expect(await spent.src.outspend(TXID, 0)).toEqual({ status: "spent-mempool", spendingTxid: null, spendingHeight: null });
  });

  test("a spend in a block is reported only once the parent is confirmed", async () => {
    // No transaction index: the parent cannot be found, so the answer is unknown.
    const noIndex = node({ gettxout: () => ({ result: null }), getrawtransaction: () => notFound, getindexinfo: () => ({ result: {} }) });
    await expect(noIndex.src.outspend(TXID, 0)).rejects.toBeInstanceOf(SourceUnavailable);
    // The parent does not exist at all.
    const missing = node({ gettxout: () => ({ result: null }), getrawtransaction: () => notFound, getindexinfo: () => ({ result: { txindex: { synced: true } } }) });
    await expect(missing.src.outspend(TXID, 0)).rejects.toThrow(/parent transaction not found/);
    // The parent's block left the best chain and the parent is not in the mempool either.
    const stale = node({ gettxout: () => ({ result: null }), getrawtransaction: () => rawTx(BLOCK), getblockheader: () => header(-1), getmempoolentry: () => ({ error: { code: -5, message: "Transaction not in mempool" } }) });
    await expect(stale.src.outspend(TXID, 0)).rejects.toBeInstanceOf(SourceUnavailable);
  });

  test("with the parent's block named, a pruned node answers from the block header alone", async () => {
    const pruned = () => ({ error: { code: -1, message: "Block not available (pruned data)" } });
    const hinted = node({ gettxout: () => ({ result: null }), getrawtransaction: pruned, getblockheader: () => header(3) });
    expect(await hinted.src.outspend(TXID, 0, { blockHash: BLOCK })).toEqual({ status: "spent-confirmed", spendingTxid: null, spendingHeight: null });
    expect(hinted.calls.some((c) => String(c.init?.body).includes("getrawtransaction"))).toBe(false);
    expect(JSON.parse(String(hinted.calls.find((c) => String(c.init?.body).includes("getblockheader"))!.init?.body)).params).toEqual([BLOCK, true]);
    // The named block left this node's best chain: the answer is unknown.
    const stale = node({ gettxout: () => ({ result: null }), getblockheader: () => header(-1) });
    await expect(stale.src.outspend(TXID, 0, { blockHash: BLOCK })).rejects.toThrow(/not on this node's best chain/);
    // A block this node does not know: unknown too.
    const unknown = node({ gettxout: () => ({ result: null }), getblockheader: () => ({ error: { code: -5, message: "Block not found" } }) });
    await expect(unknown.src.outspend(TXID, 0, { blockHash: BLOCK })).rejects.toThrow(/unknown to this node/);
    // An unspent output needs no block at all.
    const unspent = node({ gettxout: () => ({ result: { value: 0.1 } }) });
    expect(await unspent.src.outspend(TXID, 0, { blockHash: BLOCK })).toEqual({ status: "unspent", spendingTxid: null, spendingHeight: null });
  });

  test("RPC errors, HTTP errors and bad answers make the source unavailable", async () => {
    const { src } = node({ getblockcount: () => ({ error: { code: -28, message: "Loading block index" } }), getblockhash: () => ({ result: 12 }) });
    await expect(src.tipHeight()).rejects.toThrow(/RPC error -28/);
    await expect(src.blockHashAt(1)).rejects.toBeInstanceOf(SourceUnavailable);
    const unauthorized = new BitcoinCoreSource({ label: "n", url: "http://10.0.0.5:38332", timeoutMs: 1_000, fetch: fakeFetch(() => new Response("", { status: 401 })).fetch });
    await expect(unauthorized.tipHeight()).rejects.toThrow(/HTTP 401/);
  });
});

describe("btcToSats", () => {
  test("converts exactly up to the supply cap", () => {
    expect(btcToSats(0)).toBe(0n);
    expect(btcToSats(0.00000001)).toBe(1n);
    expect(btcToSats(0.121365)).toBe(12136500n);
    expect(btcToSats(20999999.99999999)).toBe(2099999999999999n);
    expect(btcToSats(21000000)).toBe(2100000000000000n);
  });

  test("refuses values that are not whole satoshis or out of range", () => {
    expect(() => btcToSats(0.000000001)).toThrow();
    expect(() => btcToSats(-1)).toThrow();
    expect(() => btcToSats(21000000.00000001)).toThrow();
    expect(() => btcToSats("1")).toThrow();
    expect(() => btcToSats(Number.NaN)).toThrow();
  });
});
