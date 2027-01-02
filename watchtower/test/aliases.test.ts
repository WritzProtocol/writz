import { describe, expect, test } from "bun:test";
import { AliasGuard, type HostCertificate } from "../src/aliases.ts";
import { QuorumReads } from "../src/bitcoin/reads.ts";
import type { SourceConfig } from "../src/config.ts";
import { jsonLogger, silentLogger } from "../src/log.ts";
import { certFor, FakeProbe, FakeSource, SIGNET_BLOCK_1, SIGNET_GENESIS } from "./helpers.ts";

const TIMEOUT_MS = 50;
const src = (label: string, url: string, kind: SourceConfig["kind"] = "esplora"): SourceConfig => ({ kind, url, label });

/** A guard over the given URLs, with sources labelled by position: s0, s1... */
function setup(sources: string[], relayers: string[], hosts: ConstructorParameters<typeof FakeProbe>[0]) {
  const probe = new FakeProbe(hosts);
  const lines: { level: string; msg: string; [k: string]: unknown }[] = [];
  const log = jsonLogger((line) => void lines.push(JSON.parse(line)));
  const configs = sources.map((url, i) => src(`s${i}`, url));
  const guard = new AliasGuard(configs, relayers, probe, TIMEOUT_MS, log);
  return { guard, probe, lines, labels: configs.map((c) => c.label), check: async () => Object.fromEntries(await guard.check(configs.map((c) => c.label))) };
}

describe("AliasGuard addresses", () => {
  test("refuses a source on another hostname with the relayer source's address, naming both", async () => {
    const { check } = setup(["https://alias.example/api"], ["https://relayer.example/api"], {
      "alias.example": { addresses: ["192.0.2.1", "192.0.2.2"], certificate: certFor("alias.example") },
      "relayer.example": { addresses: ["192.0.2.2", "192.0.2.3"], certificate: certFor("relayer.example") },
    });
    expect((await check()).s0).toBe('source "s0" (alias.example) is the same service as the relayer source relayer.example: both resolve to 192.0.2.2');
  });

  test("refuses the second of two sources on one address", async () => {
    const { check } = setup(["https://a.example", "https://b.example"], ["https://r.example"], {
      "a.example": { addresses: ["192.0.2.1"], certificate: certFor("a.example") },
      "b.example": { addresses: ["192.0.2.1"], certificate: certFor("b.example") },
      "r.example": { addresses: ["192.0.2.9"], certificate: certFor("r.example") },
    });
    const refused = await check();
    expect(Object.keys(refused)).toEqual(["s1"]);
    expect(refused.s1).toMatch(/source "s1" \(b\.example\) is the same service as source "s0" \(a\.example\)/);
  });

  test("compares IPv6 addresses, and IPv4 ones mapped into IPv6", async () => {
    const v6 = setup(["https://a.example"], ["https://r.example"], {
      "a.example": { addresses: ["192.0.2.1", "2001:db8::1"], certificate: certFor("a.example") },
      "r.example": { addresses: ["192.0.2.9", "2001:db8::1"], certificate: certFor("r.example") },
    });
    expect((await v6.check()).s0).toMatch(/both resolve to 2001:db8::1/);
    const mapped = setup(["https://a.example"], ["https://r.example"], {
      "a.example": { addresses: ["::ffff:192.0.2.1"], certificate: certFor("a.example") },
      "r.example": { addresses: ["192.0.2.1"], certificate: certFor("r.example") },
    });
    expect((await mapped.check()).s0).toMatch(/both resolve to 192\.0\.2\.1/);
  });

  test("refuses two names of one machine over plain http, asking for no certificate", async () => {
    const { check, probe } = setup(["http://user:s3cret@127.0.0.1:38332"], ["http://localhost:3000"], {
      "127.0.0.1": { addresses: ["127.0.0.1"] },
      localhost: { addresses: ["::1", "127.0.0.1"] },
    });
    const { s0 } = await check();
    expect(s0).toMatch(/\(127\.0\.0\.1\) is the same service as the relayer source localhost/);
    expect(s0).not.toContain("s3cret");
    expect(probe.calls.filter((c) => c.startsWith("certificate"))).toEqual([]);
  });

  test("probes an IPv6 literal without its brackets, on the URL's own port", async () => {
    const { check, probe } = setup(["https://[2001:db8::5]:8443/api"], ["https://r.example"], {
      "2001:db8::5": { addresses: ["2001:db8::5"], certificate: certFor("a.example") },
      "r.example": { addresses: ["192.0.2.9"], certificate: certFor("r.example") },
    });
    expect(await check()).toEqual({});
    expect(probe.calls).toContain("certificate 2001:db8::5:8443");
    expect(probe.calls).toContain("certificate r.example:443");
  });
});

describe("AliasGuard behind Cloudflare", () => {
  for (const [family, address] of [
    ["IPv4", "104.20.24.117"],
    ["IPv6", "2606:4700:10::6814:1875"],
  ] as const) {
    test(`accepts two unrelated services on one ${family} address, and logs it`, async () => {
      const { check, lines } = setup(["https://a.example"], ["https://r.example"], {
        "a.example": { addresses: [address], certificate: certFor("a.example") },
        "r.example": { addresses: [address], certificate: certFor("r.example") },
      });
      expect(await check()).toEqual({});
      expect(lines).toMatchObject([{ level: "info", address }]);
    });
  }

  test("refuses when the certificate names the other host", async () => {
    const { check } = setup(["https://a.example"], ["https://r.example"], {
      "a.example": { addresses: ["104.20.24.117"], certificate: certFor("a.example", "r.example") },
      "r.example": { addresses: ["104.20.24.117"], certificate: certFor("r.example") },
    });
    expect((await check()).s0).toMatch(/certificate/);
  });

  test("refuses when the hosts also share an address of their own", async () => {
    const { check } = setup(["https://a.example"], ["https://r.example"], {
      "a.example": { addresses: ["104.20.24.117", "192.0.2.1"], certificate: certFor("a.example") },
      "r.example": { addresses: ["104.20.24.117", "192.0.2.1"], certificate: certFor("r.example") },
    });
    expect((await check()).s0).toMatch(/both resolve to 192\.0\.2\.1/);
  });

  test("warns when a plain http host leaves no certificate to tell them apart", async () => {
    const { check, lines } = setup(["http://a.example"], ["https://r.example"], {
      "a.example": { addresses: ["104.20.24.117"] },
      "r.example": { addresses: ["104.20.24.117"], certificate: certFor("r.example") },
    });
    expect(await check()).toEqual({});
    expect(lines).toMatchObject([{ level: "warn", address: "104.20.24.117" }]);
  });
});

describe("AliasGuard certificates", () => {
  const disjoint = (a: HostCertificate, r: HostCertificate) =>
    setup(["https://a.example"], ["https://api.r.example"], {
      "a.example": { addresses: ["192.0.2.1"], certificate: a },
      "api.r.example": { addresses: ["198.51.100.1"], certificate: r },
    });

  test("refuses hosts with no common address when the source's certificate is valid for the relayer's host", async () => {
    const { check } = disjoint(certFor("a.example", "api.r.example"), certFor("api.r.example"));
    expect((await check()).s0).toMatch(/source "s0" \(a\.example\) .* relayer source api\.r\.example: the certificate of a\.example is valid for api\.r\.example/);
  });

  test("refuses when only the relayer's certificate is valid for the source's host", async () => {
    const { check } = disjoint(certFor("a.example"), certFor("api.r.example", "a.example"));
    expect((await check()).s0).toMatch(/the certificate of api\.r\.example is valid for a\.example/);
  });

  test("matches a wildcard name, one label deep", async () => {
    expect((await disjoint(certFor("a.example", "*.r.example"), certFor("api.r.example")).check()).s0).toMatch(/is valid for api\.r\.example/);
    expect(await disjoint(certFor("a.example", "*.example"), certFor("api.r.example")).check()).toEqual({});
  });
});

describe("AliasGuard on the hosts measured on 2027-01-01", () => {
  const MEMPOOL = certFor("mempool.space", "*.mempool.space", "liquid.network", "memepool.space", "mempool.ninja");
  const PUBLICNODE = { addresses: ["104.20.24.117", "172.66.150.162"], certificate: certFor("publicnode.com", "*.publicnode.com") };
  const HOSTS = {
    "mempool.space": { addresses: ["103.165.192.201", "103.165.192.202", "103.165.192.203"], certificate: MEMPOOL },
    "mempool.ninja": { addresses: ["103.165.192.202", "103.165.192.203"], certificate: MEMPOOL },
    "memepool.space": { addresses: ["103.99.168.203"], certificate: MEMPOOL },
    "blockstream.info": { addresses: ["23.155.96.128"], certificate: certFor("*.blockstream.info", "blockstream.info") },
    "mempool.emzy.de": { addresses: ["178.63.87.163"], certificate: certFor("mempool.emzy.de") },
    "bitcoin-signet-rpc.publicnode.com": PUBLICNODE,
    "bitcoin-rpc.publicnode.com": PUBLICNODE,
  };
  const RELAYERS = ["https://mempool.space/signet/api", "https://blockstream.info/signet/api"];

  test("refuses mempool.ninja and memepool.space next to mempool.space", async () => {
    const { check } = setup(["https://mempool.ninja/signet/api", "https://memepool.space/signet/api"], RELAYERS, HOSTS);
    expect(Object.keys(await check())).toEqual(["s0", "s1"]);
  });

  test("accepts mempool.emzy.de and bitcoin-signet-rpc.publicnode.com", async () => {
    const { check, lines } = setup(["https://mempool.emzy.de/signet/api", "https://bitcoin-signet-rpc.publicnode.com"], RELAYERS, HOSTS);
    expect(await check()).toEqual({});
    expect(lines).toEqual([]);
  });

  test("refuses two names of one provider under its wildcard certificate", async () => {
    const { check } = setup(["https://bitcoin-signet-rpc.publicnode.com", "https://bitcoin-rpc.publicnode.com"], RELAYERS, HOSTS);
    expect(Object.keys(await check())).toEqual(["s1"]);
  });
});

describe("AliasGuard with missing evidence", () => {
  const hosts = () => ({
    "a.example": { addresses: ["192.0.2.1"] as string[] | Error | "hang", certificate: certFor("a.example") as HostCertificate | Error | "hang" },
    "r.example": { addresses: new Error("getaddrinfo ENOTFOUND") as string[] | Error | "hang", certificate: new Error("getaddrinfo ENOTFOUND") as HostCertificate | Error | "hang" },
  });

  test("accepts for now, logs it once, and retries until the relayer host was checked", async () => {
    const h = hosts();
    const { check, probe, lines } = setup(["https://a.example"], ["https://r.example"], h);
    expect(await check()).toEqual({});
    expect(await check()).toEqual({});
    expect(lines).toMatchObject([{ level: "warn", host: "r.example", missing: ["addresses", "certificate"] }]);

    // Addresses alone are not enough: the certificate is still missing.
    h["r.example"].addresses = ["198.51.100.1"];
    expect(await check()).toEqual({});
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatchObject({ level: "warn", host: "r.example", missing: ["certificate"] });

    h["r.example"].certificate = certFor("r.example");
    expect(await check()).toEqual({});
    expect(lines).toHaveLength(3);
    expect(lines[2]).toMatchObject({ level: "info", host: "r.example" });

    // Checked in full: nothing is probed again.
    const calls = probe.calls.length;
    expect(await check()).toEqual({});
    expect(probe.calls).toHaveLength(calls);
  });

  test("refuses on a retry once the relayer host answers, and keeps refusing", async () => {
    const h = hosts();
    const { check } = setup(["https://a.example"], ["https://r.example"], h);
    expect(await check()).toEqual({});
    h["r.example"].addresses = ["192.0.2.1"];
    expect(Object.keys(await check())).toEqual(["s0"]);
    h["r.example"].addresses = new Error("down again");
    expect(Object.keys(await check())).toEqual(["s0"]);
  });

  test("retries a pair of sources whose evidence was incomplete", async () => {
    const h = { ...hosts(), "b.example": { addresses: new Error("SERVFAIL") as string[] | Error, certificate: certFor("b.example") } };
    h["r.example"] = { addresses: ["198.51.100.1"], certificate: certFor("r.example") };
    const { check } = setup(["https://a.example", "https://b.example"], ["https://r.example"], h);
    expect(await check()).toEqual({});
    h["b.example"].addresses = ["192.0.2.1"];
    expect(Object.keys(await check())).toEqual(["s1"]);
  });

  test("refuses on the source's certificate alone while the relayer host is down", async () => {
    const h = hosts();
    h["a.example"].certificate = certFor("a.example", "r.example");
    expect(Object.keys(await setup(["https://a.example"], ["https://r.example"], h).check())).toEqual(["s0"]);
  });

  test("treats an empty answer as missing", async () => {
    const h = hosts();
    h["r.example"] = { addresses: [], certificate: certFor("r.example") };
    const { check, lines } = setup(["https://a.example"], ["https://r.example"], h);
    expect(await check()).toEqual({});
    expect(lines).toMatchObject([{ host: "r.example", missing: ["addresses"] }]);
  });

  test("a probe that never answers costs one timeout, however many hosts hang", async () => {
    const hang = { addresses: "hang", certificate: "hang" } as const;
    const { check, lines } = setup(["https://a.example", "https://b.example"], ["https://r.example"], { "a.example": hang, "b.example": hang, "r.example": hang });
    const started = performance.now();
    expect(await check()).toEqual({});
    expect(performance.now() - started).toBeLessThan(TIMEOUT_MS * 2);
    expect(lines).toHaveLength(3);
  });
});

describe("QuorumReads with an alias guard", () => {
  const ok = (host: string, ip: string) => ({ addresses: [ip] as string[] | Error, certificate: certFor(host) as HostCertificate | Error });

  function quorum() {
    const hosts = { "a.example": ok("a.example", "192.0.2.1"), "b.example": ok("b.example", "192.0.2.2"), "c.example": ok("c.example", "192.0.2.3"), "r.example": ok("r.example", "192.0.2.9") };
    const fakes = ["a", "b", "c"].map((l) => new FakeSource(l));
    const configs = fakes.map((f) => src(f.label, `https://${f.host}`));
    const probe = new FakeProbe(hosts);
    const reads = new QuorumReads(fakes, "signet", 100, silentLogger, new AliasGuard(configs, ["https://r.example"], probe, TIMEOUT_MS, silentLogger));
    const voters = async () => {
      const r = await reads.quorum("block 0", (s) => s.blockHashAt(0));
      return r.ok ? r.agreeing : [];
    };
    return { hosts, fakes, probe, reads, voters };
  }

  test("a source that recovers as an alias is refused and never votes", async () => {
    const { hosts, fakes, probe, reads, voters } = quorum();
    hosts["c.example"].addresses = ["192.0.2.9"];
    fakes[2]!.hashes.clear();
    expect(await reads.verifyNetworks()).toEqual([]);
    expect(probe.calls.some((c) => c.includes("c.example"))).toBe(false);

    fakes[2]!.hashes.set(0, SIGNET_GENESIS).set(1, SIGNET_BLOCK_1);
    for (let poll = 0; poll < 2; poll++) {
      expect(await reads.verifyNetworks()).toMatchObject([{ label: "c", kind: "alias", reason: expect.stringContaining("r.example") }]);
      expect(reads.verifiedCount()).toBe(2);
      expect(await voters()).toEqual(["a", "b"]);
    }
    const status = reads.statuses()[2]!;
    expect(status).toMatchObject({ networkVerified: false, lastError: "c: refused: the same service as a relayer source or another source" });
  });

  test("a recovered source is the one refused when it is an alias of a voting one", async () => {
    const { hosts, fakes, reads, voters } = quorum();
    hosts["a.example"].addresses = ["192.0.2.3"];
    fakes[0]!.hashes.clear();
    await reads.verifyNetworks();
    fakes[0]!.hashes.set(0, SIGNET_GENESIS).set(1, SIGNET_BLOCK_1);
    expect((await reads.verifyNetworks()).map((p) => p.label)).toEqual(["a"]);
    expect(await voters()).toEqual(["b", "c"]);
  });

  test("a recovered source that is independent votes", async () => {
    const { fakes, reads, voters } = quorum();
    fakes[2]!.hashes.clear();
    await reads.verifyNetworks();
    fakes[2]!.hashes.set(0, SIGNET_GENESIS).set(1, SIGNET_BLOCK_1);
    expect(await reads.verifyNetworks()).toEqual([]);
    expect(await voters()).toEqual(["a", "b", "c"]);
  });

  test("a voting source loses its vote when a relayer host checked late turns out to be the same service", async () => {
    const { hosts, reads, voters } = quorum();
    hosts["r.example"] = { addresses: new Error("SERVFAIL"), certificate: new Error("SERVFAIL") };
    expect(await reads.verifyNetworks()).toEqual([]);
    expect(await voters()).toEqual(["a", "b", "c"]);
    hosts["r.example"] = ok("r.example", "192.0.2.2");
    expect((await reads.verifyNetworks()).map((p) => p.label)).toEqual(["b"]);
    expect(reads.verifiedCount()).toBe(2);
    expect(await voters()).toEqual(["a", "c"]);
  });
});
