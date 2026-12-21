import { describe, expect, test } from "bun:test";
import { EsploraSource } from "../src/bitcoin/esplora.ts";
import { SourceUnavailable } from "../src/bitcoin/source.ts";
import { fakeFetch, SIGNET_GENESIS } from "./helpers.ts";

const BASE = "https://esplora.example/signet/api";
const TXID = "2936c0587b07cf926e5d546ff5179ffb3ee9b7fed51d578fd048d98c59914b91";
const BLOCK = "00000005bd0c8ba9e28c400dc2d03ccc8bcf20db6cdeea10525efcb8dc514cae";
const SPENDER = "cd".repeat(32);

function source(routes: Record<string, () => Response>) {
  const f = fakeFetch((url) => {
    const path = url.slice(BASE.length);
    const route = routes[path];
    return route ? route() : new Response("Not Found", { status: 404 });
  });
  return { src: new EsploraSource({ label: "esplora", url: `${BASE}/`, timeoutMs: 1_000, fetch: f.fetch }), calls: f.calls };
}

describe("EsploraSource", () => {
  test("reads the tip height and a block hash", async () => {
    const { src } = source({ "/blocks/tip/height": () => new Response("331477\n"), "/block-height/0": () => new Response(SIGNET_GENESIS) });
    expect(await src.tipHeight()).toBe(331477);
    expect(await src.blockHashAt(0)).toBe(SIGNET_GENESIS);
    expect(src.host).toBe("esplora.example");
  });

  test("an Esplora 'not found' is a null answer", async () => {
    const { src } = source({
      // Recorded from mempool.space and Blockstream: 404, content-type text/plain.
      "/block-height/99999999": () => new Response("Block not found", { status: 404, headers: { "content-type": "text/plain" } }),
      [`/tx/${TXID}`]: () => new Response("Transaction not found", { status: 404, headers: { "content-type": "text/plain" } }),
      [`/block/${BLOCK}`]: () => new Response("Block not found", { status: 404, headers: { "content-type": "text/plain" } }),
    });
    expect(await src.blockHashAt(99999999)).toBeNull();
    expect(await src.tx(TXID)).toBeNull();
    expect(await src.header(BLOCK)).toBeNull();
  });

  test("only Esplora's exact plain-text 'not found' bodies are a null answer", async () => {
    const html404 = () =>
      new Response("<html><head><title>404 Not Found</title></head><body><center><h1>404 Not Found</h1></center><hr><center>nginx</center></body></html>", {
        status: 404,
        headers: { "content-type": "text/html" },
      });
    const { src } = source({
      // A proxy or CDN error page in front of the source.
      [`/tx/${TXID}`]: html404,
      [`/block/${BLOCK}`]: () => new Response("Not Found", { status: 404, headers: { "content-type": "text/plain" } }),
      // The right words with the wrong content type.
      "/block-height/7": () => new Response("Block not found", { status: 404, headers: { "content-type": "text/html" } }),
      // The wrong Esplora answer for the endpoint.
      "/block-height/8": () => new Response("Transaction not found", { status: 404, headers: { "content-type": "text/plain" } }),
      // Esplora's answer to an unknown path.
      "/block-height/9": () => new Response('endpoint does not exist "/block-height/9"', { status: 404, headers: { "content-type": "text/plain" } }),
    });
    await expect(src.tx(TXID)).rejects.toBeInstanceOf(SourceUnavailable);
    await expect(src.header(BLOCK)).rejects.toBeInstanceOf(SourceUnavailable);
    await expect(src.blockHashAt(7)).rejects.toBeInstanceOf(SourceUnavailable);
    await expect(src.blockHashAt(8)).rejects.toBeInstanceOf(SourceUnavailable);
    await expect(src.blockHashAt(9)).rejects.toBeInstanceOf(SourceUnavailable);
  });

  test("any other 404 makes the source unavailable, never 'not found'", async () => {
    // For example a wrong base path, answered by a proxy or a web server.
    const { src } = source({ [`/tx/${TXID}`]: () => new Response("<html>404</html>", { status: 404 }) });
    await expect(src.tx(TXID)).rejects.toBeInstanceOf(SourceUnavailable);
  });

  test("HTTP errors, network errors and malformed answers make the source unavailable", async () => {
    const { src } = source({
      "/blocks/tip/height": () => new Response("rate limited", { status: 429 }),
      "/block-height/5": () => new Response("not a hash"),
      [`/tx/${TXID}`]: () => new Response("{broken"),
    });
    await expect(src.tipHeight()).rejects.toThrow(/HTTP 429/);
    await expect(src.blockHashAt(5)).rejects.toBeInstanceOf(SourceUnavailable);
    await expect(src.tx(TXID)).rejects.toThrow(/malformed JSON/);
    const failing = new EsploraSource({
      label: "x",
      url: BASE,
      timeoutMs: 1_000,
      fetch: (async () => {
        throw new TypeError("fetch failed https://user:pw@esplora.example");
      }) as unknown as typeof fetch,
    });
    const err = await failing.tipHeight().catch((e: Error) => e);
    expect(err).toBeInstanceOf(SourceUnavailable);
    expect((err as Error).message).toBe("x: request failed");
  });

  test("normalizes a block header", async () => {
    const { src } = source({
      [`/block/${BLOCK}`]: () =>
        Response.json({ id: BLOCK.toUpperCase(), height: 331477, version: 536870912, timestamp: 1795047067, bits: 503543726, nonce: 12345, merkle_root: "aa".repeat(32), previousblockhash: "bb".repeat(32) }),
    });
    expect(await src.header(BLOCK)).toEqual({
      hash: BLOCK,
      height: 331477,
      version: 536870912,
      time: 1795047067,
      bits: 503543726,
      nonce: 12345,
      merkleRoot: "aa".repeat(32),
      prevHash: "bb".repeat(32),
    });
  });

  test("refuses an answer about another block or transaction", async () => {
    const { src } = source({
      [`/block/${BLOCK}`]: () => Response.json({ id: "00".repeat(32), height: 1, version: 1, timestamp: 1, bits: 1, nonce: 1, merkle_root: "aa".repeat(32), previousblockhash: null }),
      [`/tx/${TXID}`]: () => Response.json({ txid: "00".repeat(32), vout: [], status: { confirmed: false } }),
    });
    await expect(src.header(BLOCK)).rejects.toThrow(/another block/);
    await expect(src.tx(TXID)).rejects.toThrow(/another transaction/);
  });

  test("normalizes a confirmed transaction with the source's own decoding", async () => {
    const { src } = source({
      [`/tx/${TXID}`]: () =>
        Response.json({
          txid: TXID,
          vout: [
            { scriptpubkey: "51206161B959E6EE49F518F0E82D6CFF068CC37C4011A48542CEA3F91B5D4BC367D0", value: 12136500 },
            { scriptpubkey: "0020" + "ab".repeat(32), value: 2100000000000000 },
          ],
          status: { confirmed: true, block_height: 331477, block_hash: BLOCK, block_time: 1795047067 },
        }),
    });
    expect(await src.tx(TXID)).toEqual({
      txid: TXID,
      outputs: [
        { index: 0, scriptPubKey: "51206161b959e6ee49f518f0e82d6cff068cc37c4011a48542cea3f91b5d4bc367d0", valueSats: 12136500n },
        { index: 1, scriptPubKey: "0020" + "ab".repeat(32), valueSats: 2100000000000000n },
      ],
      confirmation: { blockHash: BLOCK, height: 331477 },
    });
  });

  test("an unconfirmed transaction has no confirmation", async () => {
    const { src } = source({ [`/tx/${TXID}`]: () => Response.json({ txid: TXID, vout: [], status: { confirmed: false } }) });
    expect((await src.tx(TXID))?.confirmation).toBeNull();
  });

  test("refuses a fractional or negative output value", async () => {
    const { src } = source({ [`/tx/${TXID}`]: () => Response.json({ txid: TXID, vout: [{ scriptpubkey: "00", value: 1.5 }], status: { confirmed: false } }) });
    await expect(src.tx(TXID)).rejects.toBeInstanceOf(SourceUnavailable);
  });

  test("reads the spend status of an output", async () => {
    const { src } = source({
      [`/tx/${TXID}/outspend/0`]: () => Response.json({ spent: false }),
      [`/tx/${TXID}/outspend/1`]: () => Response.json({ spent: true, txid: SPENDER, vin: 0, status: { confirmed: true, block_height: 5, block_hash: BLOCK } }),
      [`/tx/${TXID}/outspend/2`]: () => Response.json({ spent: true, txid: SPENDER, vin: 1, status: { confirmed: false } }),
    });
    expect(await src.outspend(TXID, 0)).toEqual({ status: "unspent", spendingTxid: null, spendingHeight: null });
    expect(await src.outspend(TXID, 1)).toEqual({ status: "spent-confirmed", spendingTxid: SPENDER, spendingHeight: 5 });
    expect(await src.outspend(TXID, 2)).toEqual({ status: "spent-mempool", spendingTxid: SPENDER, spendingHeight: null });
  });

  test("refuses malformed input before asking", async () => {
    const { src, calls } = source({});
    await expect(src.tx("XYZ")).rejects.toThrow(TypeError);
    await expect(src.blockHashAt(-1)).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });
});
