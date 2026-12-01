import { describe, expect, test } from "bun:test";
import type { SourceConfig } from "../src/config.ts";
import { checkIsolation, hostOf, hostsOverlap } from "../src/isolation.ts";

const RELAYER = ["https://mempool.space/signet/api", "https://blockstream.info/signet/api"];
const src = (label: string, url: string, kind: SourceConfig["kind"] = "esplora"): SourceConfig => ({ kind, url, label });
const GOOD = [src("a", "https://a.example/api"), src("b", "https://b.example/api"), src("node", "http://u:p@10.0.0.5:38332", "bitcoin-core")];

describe("hosts", () => {
  test("normalize case, port and trailing dot", () => {
    expect(hostOf("https://MemPool.Space.:443/signet/api")).toBe("mempool.space");
  });

  test("overlap on the same host or a subdomain either way", () => {
    expect(hostsOverlap("mempool.space", "mempool.space")).toBe(true);
    expect(hostsOverlap("signet.mempool.space", "mempool.space")).toBe(true);
    expect(hostsOverlap("mempool.space", "signet.mempool.space")).toBe(true);
    expect(hostsOverlap("notmempool.space", "mempool.space")).toBe(false);
  });
});

describe("checkIsolation", () => {
  test("accepts three sources on their own hosts", () => {
    expect(() => checkIsolation(GOOD, RELAYER)).not.toThrow();
  });

  test("refuses fewer than three sources", () => {
    expect(() => checkIsolation(GOOD.slice(0, 2), RELAYER)).toThrow(/2 source\(s\); at least 3 are required/);
  });

  test("refuses a source on a relayer host", () => {
    const sources = [...GOOD.slice(0, 2), src("m", "https://mempool.space/api")];
    expect(() => checkIsolation(sources, RELAYER)).toThrow(/source "m" shares host mempool\.space with a relayer source/);
  });

  test("refuses a source on a relayer host whatever the path, port or case", () => {
    const sources = [...GOOD.slice(0, 2), src("bs", "https://BLOCKSTREAM.info:8443/testnet/api")];
    expect(() => checkIsolation(sources, RELAYER)).toThrow(/shares host blockstream\.info with a relayer source/);
  });

  test("refuses a subdomain of a relayer host", () => {
    const sources = [...GOOD.slice(0, 2), src("sub", "https://signet.mempool.space/api")];
    expect(() => checkIsolation(sources, RELAYER)).toThrow(/with a relayer source/);
  });

  test("refuses an empty relayer source list", () => {
    expect(() => checkIsolation(GOOD, [])).toThrow(/WATCHTOWER_RELAYER_SOURCES is empty/);
  });

  test("refuses two sources on the same host", () => {
    const sources = [src("a", "https://a.example/signet/api"), src("a2", "https://a.example/other/api"), GOOD[2]!];
    expect(() => checkIsolation(sources, RELAYER)).toThrow(/sources "a" and "a2" share host a\.example/);
  });

  test("refuses duplicate labels", () => {
    expect(() => checkIsolation([GOOD[0]!, { ...GOOD[1]!, label: "a" }, GOOD[2]!], RELAYER)).toThrow(/labelled "a"/);
  });

  test("never puts credentials in the message", () => {
    const sources = [...GOOD.slice(0, 2), src("m", "http://user:hunter2@mempool.space:8332", "bitcoin-core")];
    let message = "";
    try {
      checkIsolation(sources, RELAYER);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("mempool.space");
    expect(message).not.toContain("hunter2");
  });
});
