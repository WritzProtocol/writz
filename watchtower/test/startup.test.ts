import { describe, expect, test } from "bun:test";
import { jsonLogger, silentLogger } from "../src/log.ts";
import { GuardianSigner } from "../src/guardian/signer.ts";
import { startup, StartupError } from "../src/startup.ts";
import { WriteOffSigner } from "../src/writeoff/signer.ts";
import { baseConfig, certFor, fakeFetch, FakeHorizon, FakeProbe, FakeStellar, LEND_ID, MAINNET_GENESIS, RELAYER, SIGNET_BLOCK_1, SIGNET_GENESIS, SPV_ID } from "./helpers.ts";

type Net = "signet" | "mainnet" | "custom" | "down";

/** Answers the network probes of the three configured sources (two Esplora, one Bitcoin Core). */
function networkFetch(nets: { a: Net; b: Net; node: Net; nodeChain?: string }) {
  const hashes = (net: Net): Record<number, string> =>
    net === "mainnet" ? { 0: MAINNET_GENESIS } : net === "custom" ? { 0: SIGNET_GENESIS, 1: "11".repeat(32) } : { 0: SIGNET_GENESIS, 1: SIGNET_BLOCK_1 };
  return fakeFetch(async (url, init) => {
    const host = new URL(url).hostname;
    if (host === "10.0.0.5") {
      if (nets.node === "down") throw new Error("connection refused");
      const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: number[] };
      if (method === "getblockchaininfo") return Response.json({ result: { chain: nets.nodeChain ?? (nets.node === "mainnet" ? "main" : "signet") }, error: null });
      if (method === "getblockhash") return Response.json({ result: hashes(nets.node)[params[0]!], error: null });
      return Response.json({ result: null, error: { code: -32601, message: "Method not found" } }, { status: 404 });
    }
    const net = host === "a.example" ? nets.a : nets.b;
    if (net === "down") return new Response("bad gateway", { status: 502 });
    const height = Number(url.split("/block-height/")[1]);
    const hash = hashes(net)[height];
    return hash ? new Response(hash) : new Response("Block not found", { status: 404 });
  });
}

function stellar() {
  const s = new FakeStellar();
  s.reads.set(`${SPV_ID}.get_checkpoint`, { height: 331476 });
  return s;
}

/** The hosts of `baseConfig`, each a service of its own. */
const independentHosts = () => ({
  "a.example": { addresses: ["192.0.2.1"], certificate: certFor("a.example") },
  "b.example": { addresses: ["192.0.2.2"], certificate: certFor("b.example") },
  "10.0.0.5": { addresses: ["10.0.0.5"] },
  "mempool.space": { addresses: ["192.0.2.8"], certificate: certFor("mempool.space") },
  "blockstream.info": { addresses: ["192.0.2.9"], certificate: certFor("blockstream.info") },
});

const run = (nets: Parameters<typeof networkFetch>[0], overrides: Parameters<typeof baseConfig>[0] = {}, st = stellar(), lendProbe = async () => {}, horizon = new FakeHorizon(), probe = new FakeProbe(independentHosts()), log = silentLogger) =>
  startup(baseConfig(overrides), { stellar: st, lendProbe, horizon, probe, log, fetch: networkFetch(nets).fetch });

describe("startup", () => {
  test("starts when every source is on the configured network", async () => {
    const reads = await run({ a: "signet", b: "signet", node: "signet" });
    expect(reads.verifiedCount()).toBe(3);
  });

  test("fails when a source overlaps a relayer source, before any network call", async () => {
    const f = networkFetch({ a: "signet", b: "signet", node: "signet" });
    const config = baseConfig({ relayerSources: ["https://a.example/signet/api"] });
    const probe = new FakeProbe(independentHosts());
    await expect(startup(config, { stellar: stellar(), lendProbe: async () => {}, horizon: new FakeHorizon(), probe, log: silentLogger, fetch: f.fetch })).rejects.toThrow(
      /source "a" shares host a\.example with a relayer source/,
    );
    expect(f.calls).toHaveLength(0);
    expect(probe.calls).toHaveLength(0);
  });

  test("fails when a source is a relayer source under another name, naming both hosts", async () => {
    const hosts = independentHosts();
    hosts["b.example"].addresses = hosts["mempool.space"].addresses;
    const go = () => run({ a: "signet", b: "signet", node: "signet" }, {}, stellar(), async () => {}, new FakeHorizon(), new FakeProbe(hosts));
    await expect(go()).rejects.toThrow(StartupError);
    await expect(go()).rejects.toThrow(/source "b" \(b\.example\) is the same service as the relayer source mempool\.space/);
  });

  test("starts when the relayer hosts cannot be probed, and logs it", async () => {
    const { "a.example": a, "b.example": b, "10.0.0.5": node } = independentHosts();
    const lines: string[] = [];
    const reads = await run({ a: "signet", b: "signet", node: "signet" }, {}, stellar(), async () => {}, new FakeHorizon(), new FakeProbe({ "a.example": a, "b.example": b, "10.0.0.5": node }), jsonLogger((l) => void lines.push(l)));
    expect(reads.verifiedCount()).toBe(3);
    for (const host of ["mempool.space", "blockstream.info"]) expect(lines.some((l) => l.includes('"level":"warn"') && l.includes(`"host":"${host}"`))).toBe(true);
    expect(lines.join()).not.toContain("secret");
  });

  test("fails with fewer than three sources", async () => {
    await expect(run({ a: "signet", b: "signet", node: "signet" }, { sources: baseConfig().sources.slice(0, 2) })).rejects.toThrow(/at least 3 are required/);
  });

  test("fails when a source is on another network", async () => {
    await expect(run({ a: "signet", b: "mainnet", node: "signet" })).rejects.toThrow(/sources disagree on the Bitcoin network: .*block 0 is 000000000019d6/);
  });

  test("fails when a source is on a custom signet", async () => {
    await expect(run({ a: "signet", b: "custom", node: "signet" })).rejects.toThrow(/block 1 is 1111/);
  });

  test("fails when Bitcoin Core reports another chain", async () => {
    await expect(run({ a: "signet", b: "signet", node: "signet", nodeChain: "main" })).rejects.toThrow(/reports chain "main", expected "signet"/);
  });

  test("fails when the sources are on mainnet and the watchtower is configured for signet", async () => {
    await expect(run({ a: "mainnet", b: "mainnet", node: "mainnet" })).rejects.toThrow(StartupError);
  });

  test("starts with one source unreachable, which stays unverified", async () => {
    const reads = await run({ a: "signet", b: "signet", node: "down" });
    expect(reads.verifiedCount()).toBe(2);
    expect(reads.statuses().find((s) => s.label === "own-node")?.networkVerified).toBe(false);
  });

  test("fails when fewer than a majority of sources can be verified", async () => {
    await expect(run({ a: "signet", b: "down", node: "down" })).rejects.toThrow(/only 1 of 3 sources confirmed the signet network/);
  });

  test("fails when the Stellar RPC serves another network", async () => {
    const st = stellar();
    st.passphrase = "Public Global Stellar Network ; September 2015";
    await expect(run({ a: "signet", b: "signet", node: "signet" }, {}, st)).rejects.toThrow(/Stellar RPC serves the network/);
  });

  test("fails when the writz-lend ID does not answer as writz-lend", async () => {
    const probe = async () => {
      throw new Error("contract not found");
    };
    await expect(run({ a: "signet", b: "signet", node: "signet" }, {}, stellar(), probe)).rejects.toThrow(/WATCHTOWER_WRITZ_LEND_ID does not answer as writz-lend/);
  });

  test("fails when the bitcoin-spv ID does not answer or has no checkpoint", async () => {
    const missing = new FakeStellar();
    await expect(run({ a: "signet", b: "signet", node: "signet" }, {}, missing)).rejects.toThrow(/WATCHTOWER_BITCOIN_SPV_ID does not answer as bitcoin-spv/);
    const unset = new FakeStellar();
    unset.reads.set(`${SPV_ID}.get_checkpoint`, null);
    await expect(run({ a: "signet", b: "signet", node: "signet" }, {}, unset)).rejects.toThrow(/no checkpoint set/);
  });

  test("fails when Horizon serves another network or does not answer", async () => {
    const other = new FakeHorizon();
    other.passphrase = "Public Global Stellar Network ; September 2015";
    await expect(run({ a: "signet", b: "signet", node: "signet" }, {}, stellar(), async () => {}, other)).rejects.toThrow(/WATCHTOWER_HORIZON_URL serves the network/);
    const down = new FakeHorizon();
    down.passphrase = new Error("Horizon /: HTTP 502");
    await expect(run({ a: "signet", b: "signet", node: "signet" }, {}, stellar(), async () => {}, down)).rejects.toThrow(/WATCHTOWER_HORIZON_URL does not answer as Horizon/);
  });

  test("fails when the relayer account does not exist", async () => {
    const empty = new FakeHorizon();
    empty.accounts.clear();
    await expect(run({ a: "signet", b: "signet", node: "signet" }, {}, stellar(), async () => {}, empty)).rejects.toThrow(StartupError);
    await expect(run({ a: "signet", b: "signet", node: "signet" }, {}, stellar(), async () => {}, empty)).rejects.toThrow(/WATCHTOWER_RELAYER_ACCOUNT does not exist/);
  });
});

describe("startup in pause mode", () => {
  const ADMIN = GuardianSigner.random().publicKey;
  const SIGNETS = { a: "signet", b: "signet", node: "signet" } as const;

  /** A Stellar fake whose writz-lend has the given guardian and admin, and a Horizon where the guardian exists. */
  function pauseSetup(signer: GuardianSigner, guardian: string | null | Error = signer.publicKey, admin: string = ADMIN) {
    const st = stellar();
    st.reads.set(`${LEND_ID}.get_guardian`, guardian);
    st.data.set(`${LEND_ID}.["Config"]`, { admin, paused: false, min_confirmations: 1, max_total_borrowed: 1n });
    const horizon = new FakeHorizon();
    horizon.accounts.add(signer.publicKey);
    const overrides = { guardian: { pauseMode: true as const, signer, feeStroops: 100_000, maxResourceFeeStroops: 10_000_000 } };
    return { st, horizon, go: () => run(SIGNETS, overrides, st, async () => {}, horizon) };
  }

  test("starts when the key is writz-lend's guardian and a dedicated account", async () => {
    const { go } = pauseSetup(GuardianSigner.random());
    expect((await go()).verifiedCount()).toBe(3);
  });

  test("refuses when writz-lend has no guardian", async () => {
    const signer = GuardianSigner.random();
    await expect(pauseSetup(signer, null).go()).rejects.toThrow(/writz-lend has no guardian; the admin must set it to G/);
  });

  test("refuses when the guardian is another account", async () => {
    const signer = GuardianSigner.random();
    const other = GuardianSigner.random().publicKey;
    await expect(pauseSetup(signer, other).go()).rejects.toThrow(`is not writz-lend's guardian (${other})`);
  });

  test("refuses when get_guardian cannot be read", async () => {
    await expect(pauseSetup(GuardianSigner.random(), new Error("rpc down")).go()).rejects.toThrow(/could not read get_guardian/);
  });

  test("refuses a guardian that is the writz-lend admin", async () => {
    const signer = GuardianSigner.random();
    await expect(pauseSetup(signer, signer.publicKey, signer.publicKey).go()).rejects.toThrow(/is the writz-lend admin/);
  });

  test("refuses a guardian that is the relayer account", async () => {
    const signer = GuardianSigner.random();
    const { st, horizon } = pauseSetup(signer);
    const config = { guardian: { pauseMode: true as const, signer, feeStroops: 100_000, maxResourceFeeStroops: 10_000_000 }, relayer: { ...baseConfig().relayer, account: signer.publicKey } };
    horizon.accounts.add(RELAYER);
    await expect(run(SIGNETS, config, st, async () => {}, horizon)).rejects.toThrow(/is the relayer account/);
  });

  test("refuses when the guardian account does not exist", async () => {
    const signer = GuardianSigner.random();
    const { horizon, go } = pauseSetup(signer);
    horizon.accounts.delete(signer.publicKey);
    await expect(go()).rejects.toThrow(/guardian account G.* does not exist/);
  });

  test("read-only mode reads nothing about the guardian", async () => {
    // No get_guardian answer, no configuration entry and no guardian account: still starts.
    expect((await run(SIGNETS)).verifiedCount()).toBe(3);
  });
});

describe("startup with the write-off job", () => {
  const SIGNETS = { a: "signet", b: "signet", node: "signet" } as const;
  const ADMIN = WriteOffSigner.random().publicKey;
  const KEEPER = WriteOffSigner.random().publicKey;
  const GUARDIAN = WriteOffSigner.random().publicKey;

  /** A writz-lend with the given roles, and a Horizon where the write-off account exists. */
  const LEND_RELAYER = WriteOffSigner.random().publicKey;

  function writeOffSetup(signer: WriteOffSigner, roles: { admin?: string; keeper?: string; lendRelayer?: string; guardian?: string | null | Error; relayer?: string } = {}) {
    const st = stellar();
    st.reads.set(`${LEND_ID}.get_guardian`, roles.guardian === undefined ? GUARDIAN : roles.guardian);
    st.data.set(`${LEND_ID}.["Config"]`, { admin: roles.admin ?? ADMIN, keeper: roles.keeper ?? KEEPER, relayer: roles.lendRelayer ?? LEND_RELAYER, paused: false, min_confirmations: 1, max_total_borrowed: 1n });
    const horizon = new FakeHorizon();
    horizon.accounts.add(signer.publicKey);
    if (roles.relayer !== undefined) horizon.accounts.add(roles.relayer);
    const overrides = {
      writeOff: { enabled: true as const, signer, feeStroops: 100_000, maxResourceFeeStroops: 10_000_000 },
      ...(roles.relayer === undefined ? {} : { relayer: { ...baseConfig().relayer, account: roles.relayer } }),
    };
    return { st, horizon, go: () => run(SIGNETS, overrides, st, async () => {}, horizon) };
  }

  test("starts when the write-off key is a dedicated account", async () => {
    expect((await writeOffSetup(WriteOffSigner.random()).go()).verifiedCount()).toBe(3);
  });

  test("starts when writz-lend has no guardian", async () => {
    expect((await writeOffSetup(WriteOffSigner.random(), { guardian: null }).go()).verifiedCount()).toBe(3);
  });

  test("refuses a write-off key that holds another role", async () => {
    const cases: [string, (me: string) => Parameters<typeof writeOffSetup>[1], RegExp][] = [
      ["relayer", (me) => ({ relayer: me }), /is the relayer account/],
      ["guardian", (me) => ({ guardian: me }), /is the writz-lend guardian/],
      ["admin", (me) => ({ admin: me }), /is the writz-lend admin/],
      ["keeper", (me) => ({ keeper: me }), /is the writz-lend keeper/],
      ["writz-lend relayer", (me) => ({ lendRelayer: me }), /is the writz-lend relayer/],
    ];
    for (const [role, roles, error] of cases) {
      const signer = WriteOffSigner.random();
      await expect(writeOffSetup(signer, roles(signer.publicKey)).go(), role).rejects.toThrow(error);
    }
  });

  test("refuses when writz-lend's roles cannot be read", async () => {
    await expect(writeOffSetup(WriteOffSigner.random(), { guardian: new Error("rpc down") }).go()).rejects.toThrow(/could not read writz-lend's roles/);
  });

  test("refuses when the write-off account does not exist", async () => {
    const signer = WriteOffSigner.random();
    const { horizon, go } = writeOffSetup(signer);
    horizon.accounts.delete(signer.publicKey);
    await expect(go()).rejects.toThrow(/write-off account G.* does not exist/);
  });

  test("with the job off nothing about it is read", async () => {
    // No get_guardian answer and no configuration entry: still starts.
    expect((await run(SIGNETS)).verifiedCount()).toBe(3);
  });
});
