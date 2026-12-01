import { describe, expect, test } from "bun:test";
import { HttpHorizon, xlmToStroops } from "../src/stellar/horizon.ts";
import { fakeFetch, RELAYER } from "./helpers.ts";
import account from "./fixtures/horizon/account.json";
import ledgers from "./fixtures/horizon/ledgers.json";
import root from "./fixtures/horizon/root.json";

const URL_WITH_KEY = "https://horizon.example/key-123";

describe("HttpHorizon", () => {
  test("reads the recorded network, account and base reserve", async () => {
    const f = fakeFetch((url) => {
      const path = url.slice(URL_WITH_KEY.length);
      if (path === "/") return Response.json(root);
      if (path.startsWith("/ledgers")) return Response.json(ledgers);
      return Response.json(account);
    });
    const h = new HttpHorizon(URL_WITH_KEY, 1_000, f.fetch);
    expect(await h.networkPassphrase()).toBe("Test SDF Network ; September 2015");
    expect(await h.account(RELAYER)).toEqual({ balanceStroops: 332_959_128_406n, sellingLiabilitiesStroops: 0n, subentryCount: 0, numSponsoring: 0, numSponsored: 0 });
    expect(await h.baseReserveStroops()).toBe(5_000_000n);
  });

  test("only Horizon's own not-found answer means the account does not exist", async () => {
    const notFound = new HttpHorizon(URL_WITH_KEY, 1_000, fakeFetch(() => Response.json({ type: "https://stellar.org/horizon-errors/not_found", status: 404 }, { status: 404 })).fetch);
    expect(await notFound.account(RELAYER)).toBeNull();
    const proxy = new HttpHorizon(URL_WITH_KEY, 1_000, fakeFetch(() => new Response("<html>404</html>", { status: 404 })).fetch);
    await expect(proxy.account(RELAYER)).rejects.toThrow(`Horizon /accounts/${RELAYER}: HTTP 404`);
  });

  test("errors name the path, never the Horizon URL", async () => {
    const down = new HttpHorizon(URL_WITH_KEY, 1_000, fakeFetch(() => new Response("bad gateway", { status: 502 })).fetch);
    const err = await down.transactions(RELAYER, { order: "desc", limit: 200 }).catch((e: Error) => e);
    expect((err as Error).message).toBe(`Horizon /accounts/${RELAYER}/transactions: HTTP 502`);
    expect((err as Error).message).not.toContain("key-123");
    const unreachable = new HttpHorizon(URL_WITH_KEY, 1_000, fakeFetch(() => {
      throw new Error("connect ECONNREFUSED");
    }).fetch);
    await expect(unreachable.networkPassphrase()).rejects.toThrow("Horizon /: connect ECONNREFUSED");
  });

  test("reads a ledger's close time; only Horizon's own not-found means it does not have the ledger", async () => {
    const f = fakeFetch((url) =>
      url.endsWith("/ledgers/6008987")
        ? Response.json({ sequence: 6008987, closed_at: "2026-11-30T19:56:20Z" })
        : Response.json({ type: "https://stellar.org/horizon-errors/not_found", status: 404 }, { status: 404 }),
    );
    const h = new HttpHorizon(URL_WITH_KEY, 1_000, f.fetch);
    expect(await h.ledgerCloseTime(6008987)).toBe(Date.parse("2026-11-30T19:56:20Z"));
    expect(await h.ledgerCloseTime(1)).toBeNull();
    const other = new HttpHorizon(URL_WITH_KEY, 1_000, fakeFetch(() => Response.json({ sequence: 5, closed_at: "2026-11-30T19:56:20Z" })).fetch);
    await expect(other.ledgerCloseTime(6)).rejects.toThrow("another ledger");
  });

  test("a malformed transaction page is refused", async () => {
    const h = new HttpHorizon(URL_WITH_KEY, 1_000, fakeFetch(() => Response.json({ _embedded: { records: [{ hash: "ab", successful: "yes" }] } })).fetch);
    await expect(h.transactions(RELAYER, { order: "asc", limit: 1 })).rejects.toThrow("transaction 0");
  });
});

describe("xlmToStroops", () => {
  test("converts exactly and refuses anything else", () => {
    expect(xlmToStroops("33295.9128406", "x")).toBe(332_959_128_406n);
    expect(xlmToStroops("1", "x")).toBe(10_000_000n);
    expect(xlmToStroops("0.0000001", "x")).toBe(1n);
    for (const bad of ["-1", "1.00000001", "1e3", "", 5]) expect(() => xlmToStroops(bad, "x")).toThrow("x is not an XLM amount");
  });
});
