import { describe, expect, test } from "bun:test";
import { Keypair } from "@stellar/stellar-sdk";
import { ConfigError, GUARDIAN_KEY_VAR, loadConfig, WRITE_OFF_KEY_VAR } from "../src/config.ts";
import { LEND_ID, RELAYER, SPV_ID } from "./helpers.ts";

const SOURCES = JSON.stringify([
  { kind: "esplora", url: "https://a.example/signet/api", label: "a" },
  { kind: "esplora", url: "https://b.example/signet/api", label: "b" },
  { kind: "bitcoin-core", url: "http://user:secret@10.0.0.5:38332", label: "own-node" },
]);

const ENV = {
  WATCHTOWER_NETWORK: "signet",
  WATCHTOWER_SOURCES: SOURCES,
  WATCHTOWER_RELAYER_SOURCES: "https://mempool.space/signet/api, https://blockstream.info/signet/api",
  STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  WATCHTOWER_BITCOIN_SPV_ID: SPV_ID,
  WATCHTOWER_WRITZ_LEND_ID: LEND_ID,
  WATCHTOWER_ALERT_SINK: "log",
  WATCHTOWER_RELAYER_ACCOUNT: RELAYER,
  WATCHTOWER_HORIZON_URL: "https://horizon-testnet.stellar.org",
};

const load = (overrides: Record<string, string | undefined>) => loadConfig({ ...ENV, ...overrides });

describe("loadConfig", () => {
  test("reads a complete configuration with defaults", () => {
    const c = load({});
    expect(c.network).toBe("signet");
    expect(c.sources.map((s) => s.label)).toEqual(["a", "b", "own-node"]);
    expect(c.relayerSources).toEqual(["https://mempool.space/signet/api", "https://blockstream.info/signet/api"]);
    expect(c.pollIntervalMs).toBe(60_000);
    expect(c.realertAfterMs).toBe(3_600_000);
    expect(c.stellarNetworkPassphrase).toBe("Test SDF Network ; September 2015");
    expect(c.alertSink).toEqual({ kind: "log" });
    expect(c.startLedger).toBeUndefined();
  });

  test.each([
    ["WATCHTOWER_NETWORK", undefined, /WATCHTOWER_NETWORK is not set/],
    ["WATCHTOWER_NETWORK", "testnet3", /must be "signet" or "mainnet"/],
    ["WATCHTOWER_SOURCES", undefined, /WATCHTOWER_SOURCES is not set/],
    ["WATCHTOWER_SOURCES", "not json", /JSON array/],
    ["WATCHTOWER_SOURCES", '[{"kind":"electrum","url":"https://x.example","label":"x"}]', /kind must be/],
    ["WATCHTOWER_SOURCES", '[{"kind":"esplora","url":"ftp://x.example","label":"x"}]', /http or https/],
    ["WATCHTOWER_SOURCES", '[{"kind":"esplora","url":"https://x.example","label":"has space"}]', /label must be/],
    ["WATCHTOWER_RELAYER_SOURCES", undefined, /WATCHTOWER_RELAYER_SOURCES is not set/],
    ["WATCHTOWER_RELAYER_SOURCES", "not a url", /not a valid URL/],
    ["WATCHTOWER_BITCOIN_SPV_ID", "GABC", /Stellar contract ID/],
    ["WATCHTOWER_POLL_INTERVAL_MS", "1000", /at least 5000/],
    ["WATCHTOWER_POLL_INTERVAL_MS", "60s", /whole number/],
    ["WATCHTOWER_ALERT_SINK", "email", /must be "webhook" or "log"/],
  ])("refuses %s=%p", (key, value, message) => {
    expect(() => load({ [key]: value })).toThrow(message);
    expect(() => load({ [key]: value })).toThrow(ConfigError);
  });

  test("a webhook sink needs an https URL and a known format", () => {
    expect(() => load({ WATCHTOWER_ALERT_SINK: "webhook" })).toThrow(/WATCHTOWER_ALERT_WEBHOOK_URL is not set/);
    expect(() => load({ WATCHTOWER_ALERT_SINK: "webhook", WATCHTOWER_ALERT_WEBHOOK_URL: "http://hooks.example/x" })).toThrow(/must be https/);
    expect(() => load({ WATCHTOWER_ALERT_SINK: "webhook", WATCHTOWER_ALERT_WEBHOOK_URL: "https://hooks.example/x", WATCHTOWER_ALERT_FORMAT: "teams" })).toThrow(/discord" or "slack/);
    expect(load({ WATCHTOWER_ALERT_SINK: "webhook", WATCHTOWER_ALERT_WEBHOOK_URL: "https://hooks.example/x", WATCHTOWER_ALERT_FORMAT: "slack" }).alertSink).toEqual({
      kind: "webhook",
      url: "https://hooks.example/x",
      format: "slack",
    });
  });

  test("the log sink is refused on mainnet", () => {
    expect(() => load({ WATCHTOWER_NETWORK: "mainnet" })).toThrow(/refused on mainnet/);
  });

  test("errors name a source by label, never by its URL", () => {
    const sources = JSON.stringify([{ kind: "esplora", url: "nope://user:hunter2@x", label: "x" }]);
    let message = "";
    try {
      load({ WATCHTOWER_SOURCES: sources });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("(x)");
    expect(message).not.toContain("hunter2");
  });

  test("the chain check thresholds default to the specification", () => {
    expect(load({}).chain).toEqual({
      tipLag: { warning: { blocks: 2, minutes: 30 }, page: { blocks: 3, minutes: 60 }, critical: { blocks: 6, minutes: 120 } },
      canonicalHeights: 12,
      canonicalCriticalDepth: 3,
      sourceToleranceBlocks: 2,
      workHeadersPerPoll: 50,
      reorgHeights: 12,
      reorgPageDepth: 3,
      reorgCriticalDepth: 6,
    });
  });

  test("the chain check thresholds are configurable", () => {
    const c = load({ WATCHTOWER_W2_CRITICAL_BLOCKS: "10", WATCHTOWER_W2_WARNING_MINUTES: "20", WATCHTOWER_W3_HEIGHTS: "20", WATCHTOWER_W3_CRITICAL_DEPTH: "4" }).chain;
    expect(c.tipLag.critical.blocks).toBe(10);
    expect(c.tipLag.warning.minutes).toBe(20);
    expect(c.canonicalHeights).toBe(20);
    expect(c.canonicalCriticalDepth).toBe(4);
    const d = load({ WATCHTOWER_W4_TOLERANCE_BLOCKS: "3", WATCHTOWER_W5_HEADERS_PER_POLL: "10", WATCHTOWER_W6_HEIGHTS: "20", WATCHTOWER_W6_PAGE_DEPTH: "2", WATCHTOWER_W6_CRITICAL_DEPTH: "8" }).chain;
    expect([d.sourceToleranceBlocks, d.workHeadersPerPoll, d.reorgHeights, d.reorgPageDepth, d.reorgCriticalDepth]).toEqual([3, 10, 20, 2, 8]);
  });

  test.each([
    [{ WATCHTOWER_W2_WARNING_BLOCKS: "4" }, /BLOCKS must be ordered WARNING <= PAGE <= CRITICAL/],
    [{ WATCHTOWER_W2_CRITICAL_MINUTES: "59" }, /MINUTES must be ordered WARNING <= PAGE <= CRITICAL/],
    [{ WATCHTOWER_W2_PAGE_BLOCKS: "0" }, /WATCHTOWER_W2_PAGE_BLOCKS must be a whole number of at least 1/],
    [{ WATCHTOWER_W3_HEIGHTS: "101" }, /at most 100/],
    [{ WATCHTOWER_W3_CRITICAL_DEPTH: "13" }, /must not exceed WATCHTOWER_W3_HEIGHTS/],
    [{ WATCHTOWER_W4_TOLERANCE_BLOCKS: "0" }, /WATCHTOWER_W4_TOLERANCE_BLOCKS must be a whole number of at least 1/],
    [{ WATCHTOWER_W5_HEADERS_PER_POLL: "1001" }, /at most 1000/],
    [{ WATCHTOWER_W6_HEIGHTS: "101" }, /at most 100/],
    [{ WATCHTOWER_W6_PAGE_DEPTH: "7" }, /WATCHTOWER_W6_PAGE_DEPTH must not exceed WATCHTOWER_W6_CRITICAL_DEPTH/],
    [{ WATCHTOWER_W6_CRITICAL_DEPTH: "13" }, /must not exceed WATCHTOWER_W6_HEIGHTS/],
  ])("refuses chain thresholds %p", (env, error) => {
    expect(() => load(env)).toThrow(error);
  });

  test("the relayer check reads its account, Horizon and thresholds, with the specification as defaults", () => {
    expect(load({}).relayer).toEqual({
      account: RELAYER,
      horizonUrl: "https://horizon-testnet.stellar.org",
      healthUrl: undefined,
      runwayDays: 30,
      spendWindowDays: 7,
      failedSubmits: 3,
      feeMultiple: 10,
      healthFailures: 3,
    });
    const c = load({ WATCHTOWER_RELAYER_HEALTH_URL: "https://relayer.example/health", WATCHTOWER_W7_RUNWAY_DAYS: "14", WATCHTOWER_W7_FEE_MULTIPLE: "5" }).relayer;
    expect([c.healthUrl, c.runwayDays, c.feeMultiple]).toEqual(["https://relayer.example/health", 14, 5]);
  });

  test.each([
    [{ WATCHTOWER_RELAYER_ACCOUNT: undefined }, /WATCHTOWER_RELAYER_ACCOUNT is not set/],
    [{ WATCHTOWER_RELAYER_ACCOUNT: SPV_ID }, /must be a Stellar account ID/],
    [{ WATCHTOWER_HORIZON_URL: undefined }, /WATCHTOWER_HORIZON_URL is not set/],
    [{ WATCHTOWER_HORIZON_URL: "ftp://horizon.example" }, /WATCHTOWER_HORIZON_URL must be an http or https URL/],
    [{ WATCHTOWER_RELAYER_HEALTH_URL: "not a url" }, /WATCHTOWER_RELAYER_HEALTH_URL is not a valid URL/],
    [{ WATCHTOWER_W7_SPEND_WINDOW_DAYS: "31" }, /at most 30/],
    [{ WATCHTOWER_W7_FAILED_SUBMITS: "0" }, /WATCHTOWER_W7_FAILED_SUBMITS must be a whole number of at least 1/],
  ])("refuses relayer settings %p", (env, error) => {
    expect(() => load(env)).toThrow(error);
  });

  test("the deposit check verifies 50 deposits per poll by default", () => {
    expect(load({}).deposits).toEqual({ verifyPerPoll: 50 });
    expect(load({ WATCHTOWER_W9_VERIFY_PER_POLL: "10" }).deposits).toEqual({ verifyPerPoll: 10 });
  });

  test("the anomaly thresholds have conservative defaults and are configurable", () => {
    expect(load({}).anomaly).toEqual({
      volumeMultiple: 10,
      volumeFloor: 1_000n * 10_000_000n,
      capSharePagePercent: 10,
      capShareCriticalPercent: 25,
      positionsMultiple: 10,
      positionsFloor: 5,
      depositorPositions: 3,
    });
    const c = load({ WATCHTOWER_W10_VOLUME_FLOOR_USDC: "250", WATCHTOWER_W10_CAP_SHARE_PAGE_PERCENT: "5", WATCHTOWER_W10_DEPOSITOR_POSITIONS: "4" }).anomaly;
    expect([c.volumeFloor, c.capSharePagePercent, c.depositorPositions]).toEqual([250n * 10_000_000n, 5, 4]);
  });

  test.each([
    [{ WATCHTOWER_W9_VERIFY_PER_POLL: "0" }, /at least 1/],
    [{ WATCHTOWER_W10_CAP_SHARE_CRITICAL_PERCENT: "101" }, /at most 100/],
    [{ WATCHTOWER_W10_CAP_SHARE_PAGE_PERCENT: "30" }, /must not exceed WATCHTOWER_W10_CAP_SHARE_CRITICAL_PERCENT/],
    [{ WATCHTOWER_W10_DEPOSITOR_POSITIONS: "1" }, /at least 2/],
    [{ WATCHTOWER_W10_VOLUME_MULTIPLE: "2.5" }, /whole number/],
  ])("refuses deposit and anomaly settings %p", (env, error) => {
    expect(() => load(env)).toThrow(error);
  });
});

describe("pause mode and the guardian key", () => {
  // A throwaway key generated for this run only.
  const keypair = Keypair.random();
  const secret = keypair.secret();

  test("is off by default and needs no key", () => {
    const c = load({});
    expect(c.guardian).toEqual({ pauseMode: false, keyIgnored: false });
  });

  test("reads the key in pause mode, with the default fee", () => {
    const c = load({ WATCHTOWER_PAUSE_MODE: "on", [GUARDIAN_KEY_VAR]: secret });
    if (!c.guardian.pauseMode) throw new Error("expected pause mode");
    expect(c.guardian.signer.publicKey).toBe(keypair.publicKey());
    expect(c.guardian.feeStroops).toBe(100_000);
    expect(c.guardian.maxResourceFeeStroops).toBe(10_000_000);
  });

  test("removes the key from the environment it was read from, in either mode", () => {
    for (const mode of ["on", "off"]) {
      const env: Record<string, string | undefined> = { ...ENV, WATCHTOWER_PAUSE_MODE: mode, [GUARDIAN_KEY_VAR]: secret };
      loadConfig(env);
      expect(GUARDIAN_KEY_VAR in env).toBe(false);
    }
  });

  test("removes the key even when another value is invalid", () => {
    const env: Record<string, string | undefined> = { ...ENV, WATCHTOWER_NETWORK: "regtest", WATCHTOWER_PAUSE_MODE: "on", [GUARDIAN_KEY_VAR]: secret };
    expect(() => loadConfig(env)).toThrow(/WATCHTOWER_NETWORK/);
    expect(GUARDIAN_KEY_VAR in env).toBe(false);
  });

  test("a key set while pause mode is off is ignored and flagged", () => {
    expect(load({ [GUARDIAN_KEY_VAR]: secret }).guardian).toEqual({ pauseMode: false, keyIgnored: true });
  });

  test("never shows the key: not in errors, JSON or inspection", () => {
    const c = load({ WATCHTOWER_PAUSE_MODE: "on", [GUARDIAN_KEY_VAR]: secret });
    if (!c.guardian.pauseMode) throw new Error("expected pause mode");
    expect(JSON.stringify(c, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))).not.toContain(secret);
    expect(Bun.inspect(c)).not.toContain(secret);
    expect(String(c.guardian.signer)).not.toContain(secret);
    const almost = secret.slice(0, -1) + (secret.endsWith("A") ? "B" : "A");
    let message = "";
    try {
      load({ WATCHTOWER_PAUSE_MODE: "on", [GUARDIAN_KEY_VAR]: almost });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe(`${GUARDIAN_KEY_VAR} is not a Stellar secret key (S...)`);
  });

  test.each([
    [{ WATCHTOWER_PAUSE_MODE: "yes" }, /WATCHTOWER_PAUSE_MODE must be "on" or "off"/],
    [{ WATCHTOWER_PAUSE_MODE: "on" }, /WATCHTOWER_GUARDIAN_SECRET_KEY is not set/],
    [{ WATCHTOWER_PAUSE_MODE: "on", [GUARDIAN_KEY_VAR]: keypair.publicKey() }, /is not a Stellar secret key/],
    [{ WATCHTOWER_PAUSE_MODE: "on", [GUARDIAN_KEY_VAR]: secret, WATCHTOWER_GUARDIAN_FEE_STROOPS: "50" }, /at least 100/],
    [{ WATCHTOWER_PAUSE_MODE: "on", [GUARDIAN_KEY_VAR]: secret, WATCHTOWER_GUARDIAN_FEE_STROOPS: "10000001" }, /at most 10000000/],
    [{ WATCHTOWER_PAUSE_MODE: "on", [GUARDIAN_KEY_VAR]: secret, WATCHTOWER_GUARDIAN_MAX_RESOURCE_FEE_STROOPS: "9999" }, /at least 10000/],
    [{ WATCHTOWER_PAUSE_MODE: "on", [GUARDIAN_KEY_VAR]: secret, WATCHTOWER_GUARDIAN_MAX_RESOURCE_FEE_STROOPS: "100000001" }, /at most 100000000/],
  ])("refuses pause settings %#", (env, error) => {
    expect(() => load(env)).toThrow(error);
  });

  test("the fee is configurable", () => {
    const c = load({ WATCHTOWER_PAUSE_MODE: "on", [GUARDIAN_KEY_VAR]: secret, WATCHTOWER_GUARDIAN_FEE_STROOPS: "250000" });
    expect(c.guardian.pauseMode && c.guardian.feeStroops).toBe(250_000);
  });
});

describe("the write-off job and its key", () => {
  // Throwaway keys generated for this run only.
  const keypair = Keypair.random();
  const secret = keypair.secret();

  test("is off without a key, with the W12 defaults", () => {
    const c = load({});
    expect(c.writeOff).toEqual({ enabled: false });
    expect(c.defaults).toEqual({ unpaidBlocks: 1_008, noLiquidationBlocks: 144, readsPerRun: 200, writeOffsPerRun: 10, maxConsecutiveFailures: 3, dailyFeeCapStroops: 200_000_000 });
  });

  test("reads the key, with the default fee", () => {
    const c = load({ [WRITE_OFF_KEY_VAR]: secret });
    if (!c.writeOff.enabled) throw new Error("expected the job on");
    expect(c.writeOff.signer.publicKey).toBe(keypair.publicKey());
    expect(c.writeOff.feeStroops).toBe(100_000);
    expect(c.writeOff.maxResourceFeeStroops).toBe(10_000_000);
  });

  test("removes the key from the environment, even when another value is invalid", () => {
    const env: Record<string, string | undefined> = { ...ENV, [WRITE_OFF_KEY_VAR]: secret };
    loadConfig(env);
    expect(WRITE_OFF_KEY_VAR in env).toBe(false);
    // The guardian loads first and fails here: the write-off key still leaves.
    const failing: Record<string, string | undefined> = { ...ENV, WATCHTOWER_PAUSE_MODE: "on", [WRITE_OFF_KEY_VAR]: secret };
    expect(() => loadConfig(failing)).toThrow(/WATCHTOWER_GUARDIAN_SECRET_KEY is not set/);
    expect(WRITE_OFF_KEY_VAR in failing).toBe(false);
  });

  test("never shows the key: not in errors, JSON or inspection", () => {
    const c = load({ [WRITE_OFF_KEY_VAR]: secret });
    if (!c.writeOff.enabled) throw new Error("expected the job on");
    expect(JSON.stringify(c, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))).not.toContain(secret);
    expect(Bun.inspect(c)).not.toContain(secret);
    expect(String(c.writeOff.signer)).not.toContain(secret);
    const almost = secret.slice(0, -1) + (secret.endsWith("A") ? "B" : "A");
    let message = "";
    try {
      load({ [WRITE_OFF_KEY_VAR]: almost });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe(`${WRITE_OFF_KEY_VAR} is not a Stellar secret key (S...)`);
  });

  test("takes the heartbeat URL out of the environment even when the write-off key is invalid", () => {
    const env: Record<string, string | undefined> = { ...ENV, WATCHTOWER_HEARTBEAT_URL: "https://hb.example/token", [WRITE_OFF_KEY_VAR]: "not-a-key" };
    expect(() => loadConfig(env)).toThrow(/is not a Stellar secret key/);
    expect("WATCHTOWER_HEARTBEAT_URL" in env).toBe(false);
    expect(WRITE_OFF_KEY_VAR in env).toBe(false);
  });

  test("refuses the guardian key as the write-off key", () => {
    expect(() => load({ WATCHTOWER_PAUSE_MODE: "on", [GUARDIAN_KEY_VAR]: secret, [WRITE_OFF_KEY_VAR]: secret })).toThrow(/is the guardian key/);
    const other = Keypair.random().secret();
    expect(load({ WATCHTOWER_PAUSE_MODE: "on", [GUARDIAN_KEY_VAR]: other, [WRITE_OFF_KEY_VAR]: secret }).writeOff.enabled).toBe(true);
  });

  test.each([
    [{ [WRITE_OFF_KEY_VAR]: keypair.publicKey() }, /is not a Stellar secret key/],
    [{ [WRITE_OFF_KEY_VAR]: secret, WATCHTOWER_WRITE_OFF_FEE_STROOPS: "50" }, /at least 100/],
    [{ [WRITE_OFF_KEY_VAR]: secret, WATCHTOWER_WRITE_OFF_FEE_STROOPS: "10000001" }, /at most 10000000/],
    [{ [WRITE_OFF_KEY_VAR]: secret, WATCHTOWER_WRITE_OFF_MAX_RESOURCE_FEE_STROOPS: "9999" }, /at least 10000/],
    [{ [WRITE_OFF_KEY_VAR]: secret, WATCHTOWER_WRITE_OFF_MAX_RESOURCE_FEE_STROOPS: "100000001" }, /at most 100000000/],
    [{ WATCHTOWER_W12_NO_LIQUIDATION_BLOCKS: "1008" }, /must be below WATCHTOWER_W12_UNPAID_BLOCKS/],
    [{ WATCHTOWER_W12_UNPAID_BLOCKS: "52561" }, /at most 52560/],
    [{ WATCHTOWER_W12_READS_PER_RUN: "1001" }, /at most 1000/],
    [{ WATCHTOWER_W12_WRITE_OFFS_PER_RUN: "0" }, /at least 1/],
    [{ WATCHTOWER_W12_MAX_CONSECUTIVE_FAILURES: "101" }, /at most 100/],
    [{ [WRITE_OFF_KEY_VAR]: secret, WATCHTOWER_W12_DAILY_FEE_CAP_STROOPS: "10099999" }, /must allow at least one write-off at its highest fee/],
  ])("refuses write-off settings %#", (env, error) => {
    expect(() => load(env)).toThrow(error);
  });
});

describe("dead-man switch heartbeat", () => {
  const URL_WITH_TOKEN = "https://hc.example/ping/very-secret-token";

  test("is off by default", () => {
    expect(load({}).heartbeat).toBeUndefined();
  });

  test("reads the URL and method, GET by default", () => {
    expect(load({ WATCHTOWER_HEARTBEAT_URL: URL_WITH_TOKEN }).heartbeat).toEqual({ url: URL_WITH_TOKEN, method: "GET" });
    expect(load({ WATCHTOWER_HEARTBEAT_URL: URL_WITH_TOKEN, WATCHTOWER_HEARTBEAT_METHOD: "post" }).heartbeat).toEqual({ url: URL_WITH_TOKEN, method: "POST" });
  });

  test("refuses a URL that is not https, without echoing it", () => {
    for (const url of ["http://hc.example/ping/very-secret-token", "not a url very-secret-token"]) {
      let message = "";
      try {
        load({ WATCHTOWER_HEARTBEAT_URL: url });
      } catch (err) {
        expect(err).toBeInstanceOf(ConfigError);
        message = (err as Error).message;
      }
      expect(message).toMatch(/WATCHTOWER_HEARTBEAT_URL/);
      expect(message).not.toContain("very-secret-token");
    }
  });

  test("removes the URL from the environment it was read from", () => {
    const env: Record<string, string | undefined> = { ...ENV, WATCHTOWER_HEARTBEAT_URL: URL_WITH_TOKEN };
    loadConfig(env);
    expect("WATCHTOWER_HEARTBEAT_URL" in env).toBe(false);
  });

  test("refuses an unknown method", () => {
    expect(() => load({ WATCHTOWER_HEARTBEAT_URL: URL_WITH_TOKEN, WATCHTOWER_HEARTBEAT_METHOD: "PUT" })).toThrow(/GET" or "POST/);
  });
});
