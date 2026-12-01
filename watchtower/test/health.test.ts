import { describe, expect, test } from "bun:test";
import { QuorumReads } from "../src/bitcoin/reads.ts";
import { handleHealth, healthReport } from "../src/health.ts";
import { silentLogger } from "../src/log.ts";
import { Runner } from "../src/runner.ts";
import { StateStore } from "../src/state.ts";
import { LendEventFeed } from "../src/stellar/lend-events.ts";
import { BitcoinCoreSource } from "../src/bitcoin/core-rpc.ts";
import { WebhookSink } from "../src/alerts/webhook.ts";
import type { Check } from "../src/checks/types.ts";
import { FakeSource, FakeStellar, LEND_ID, SPV_ID } from "./helpers.ts";

const WEBHOOK = "https://discord.com/api/webhooks/123/very-secret-token";

async function setup() {
  let now = Date.parse("2026-12-01T00:00:00Z");
  const core = new BitcoinCoreSource({ label: "own-node", url: "http://watch:s3cret@10.0.0.5:38332", timeoutMs: 100, fetch: (async () => new Response("", { status: 503 })) as unknown as typeof fetch });
  const bitcoin = new QuorumReads([new FakeSource("a"), new FakeSource("b"), core], "signet", 100, silentLogger);
  await bitcoin.verifyNetworks();
  const stellar = new FakeStellar();
  const store = new StateStore(":memory:");
  const check: Check = { id: "W2", severity: "page", run: async () => [] };
  const sink = new WebhookSink(WEBHOOK, "discord", 100, (async () => new Response(null, { status: 204 })) as unknown as typeof fetch);
  const runner = new Runner(
    { network: "signet", contracts: { bitcoinSpv: SPV_ID, writzLend: LEND_ID }, blindAfterRuns: 3, realertAfterMs: 3_600_000 },
    { checks: [check], bitcoin, stellar, feed: new LendEventFeed(stellar, LEND_ID, undefined), store, sink, log: silentLogger, now: () => now },
  );
  const deps = { network: "signet" as const, pollIntervalMs: 60_000, startedAt: now, runner, bitcoin, store, now: () => now };
  return { runner, deps, advance: (ms: number) => (now += ms) };
}

describe("/health", () => {
  test("is 503 until the first poll completes", async () => {
    const { deps } = await setup();
    const { status, body } = healthReport(deps);
    expect(status).toBe(503);
    expect(body.status).toBe("starting");
  });

  test("reports every check's last run and result, the sources and the cursor", async () => {
    const { runner, deps } = await setup();
    await runner.tick();
    const res = handleHealth(new Request("http://localhost/health"), deps);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe("ok");
    expect(body.checks).toEqual([{ id: "W2", lastRunAt: "2026-12-01T00:00:00.000Z", result: "ok", reason: null, openFindings: 0, consecutiveBad: 0 }]);
    expect((body.sources as { label: string; networkVerified: boolean }[]).map((s) => [s.label, s.networkVerified])).toEqual([
      ["a", true],
      ["b", true],
      ["own-node", false],
    ]);
    expect(body.lendEvents).toEqual({ cursorLedger: 200, gaps: [] });
  });

  test("never exposes a source URL, a credential or the webhook", async () => {
    const { runner, deps } = await setup();
    await runner.tick();
    const text = await handleHealth(new Request("http://localhost/health"), deps).text();
    for (const secret of ["s3cret", "watch:", "10.0.0.5", "very-secret-token", "discord.com"]) expect(text).not.toContain(secret);
  });

  test("is 503 when no poll completed for three intervals", async () => {
    const { runner, deps, advance } = await setup();
    await runner.tick();
    advance(3 * 60_000 + 1);
    expect(healthReport(deps)).toMatchObject({ status: 503, body: { status: "stale" } });
  });

  test("answers only GET /health", async () => {
    const { deps } = await setup();
    expect(handleHealth(new Request("http://localhost/"), deps).status).toBe(404);
    expect(handleHealth(new Request("http://localhost/health", { method: "POST" }), deps).status).toBe(405);
  });
});
