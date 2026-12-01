import { describe, expect, test } from "bun:test";
import { ConfigError, loadConfig } from "../src/config.ts";
import { LEND_ID, SPV_ID } from "./helpers.ts";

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
});
