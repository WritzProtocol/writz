import { describe, expect, test } from "bun:test";
import { QuorumReads } from "../src/bitcoin/reads.ts";
import { handleHealth, healthReport } from "../src/health.ts";
import { silentLogger } from "../src/log.ts";
import { Runner } from "../src/runner.ts";
import { StateStore } from "../src/state.ts";
import { LendEventFeed } from "../src/stellar/lend-events.ts";
import { BitcoinCoreSource } from "../src/bitcoin/core-rpc.ts";
import { WebhookSink } from "../src/alerts/webhook.ts";
import type { Check, Finding } from "../src/checks/types.ts";
import { Heartbeat } from "../src/heartbeat.ts";
import { FakeSource, FakeStellar, LEND_ID, SPV_ID } from "./helpers.ts";

const WEBHOOK = "https://discord.com/api/webhooks/123/very-secret-token";

async function setup() {
  let now = Date.parse("2026-12-01T00:00:00Z");
  const core = new BitcoinCoreSource({ label: "own-node", url: "http://watch:s3cret@10.0.0.5:38332", timeoutMs: 100, fetch: (async () => new Response("", { status: 503 })) as unknown as typeof fetch });
  const bitcoin = new QuorumReads([new FakeSource("a"), new FakeSource("b"), core], "signet", 100, silentLogger);
  await bitcoin.verifyNetworks();
  const stellar = new FakeStellar();
  const store = new StateStore(":memory:");
  const behaviour: { findings: Finding[]; inconclusive: boolean } = { findings: [], inconclusive: false };
  const check: Check = {
    id: "W2",
    severity: "page",
    run: async (ctx) => {
      if (behaviour.inconclusive) ctx.inconclusive("no quorum");
      return behaviour.findings;
    },
  };
  const hook = { status: 204 };
  const sink = new WebhookSink(WEBHOOK, "discord", 100, (async () => new Response(null, { status: hook.status })) as unknown as typeof fetch);
  const runner = new Runner(
    { network: "signet", contracts: { bitcoinSpv: SPV_ID, writzLend: LEND_ID }, blindAfterRuns: 3, realertAfterMs: 3_600_000 },
    { checks: [check], bitcoin, stellar, feed: new LendEventFeed(stellar, LEND_ID, undefined), store, sink, log: silentLogger, now: () => now },
  );
  const deps = { network: "signet" as const, pollIntervalMs: 60_000, startedAt: now, runner, bitcoin, store, now: () => now };
  return { runner, deps, hook, behaviour, advance: (ms: number) => (now += ms) };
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

  test("is 503 degraded while the last alert delivery failed, and 200 once one succeeds", async () => {
    const { runner, deps, hook, behaviour, advance } = await setup();
    behaviour.findings = [{ key: "lag", summary: "tip lag", values: { blocks: 4 }, sources: ["a", "b"] }];
    hook.status = 500;
    await runner.tick();
    expect(healthReport(deps)).toMatchObject({ status: 503, body: { status: "degraded", degraded: ["alert delivery failing: webhook answered HTTP 500"] } });
    hook.status = 204;
    advance(60_000);
    await runner.tick();
    expect(healthReport(deps)).toMatchObject({ status: 200, body: { status: "ok", degraded: [] } });
  });

  test("is 503 degraded while a check has been blind for the configured number of runs", async () => {
    const { runner, deps, behaviour, advance } = await setup();
    behaviour.inconclusive = true;
    for (let i = 0; i < 2; i++) {
      await runner.tick();
      advance(60_000);
    }
    expect(healthReport(deps).status).toBe(200);
    await runner.tick();
    expect(healthReport(deps)).toMatchObject({ status: 503, body: { status: "degraded", degraded: ["check W2 blind for 3 runs"] } });
    behaviour.inconclusive = false;
    advance(60_000);
    await runner.tick();
    expect(healthReport(deps).status).toBe(200);
  });

  test("reports read-only mode and no heartbeat by default", async () => {
    const { runner, deps } = await setup();
    await runner.tick();
    const { body } = healthReport(deps);
    expect(body.guardian).toEqual({ mode: "read-only" });
    expect(body.heartbeat).toEqual({ configured: false, lastOkAt: null, lastError: null });
  });

  test("is 503 degraded while the dead-man switch ping fails, and never shows its URL", async () => {
    const { runner, deps, advance } = await setup();
    const hb = { status: 500 };
    const heartbeat = new Heartbeat("https://hc.example/ping/very-secret-token", "GET", 100, silentLogger, (async () => new Response(null, { status: hb.status })) as unknown as typeof fetch);
    const withHeartbeat = { ...deps, heartbeat };
    await runner.tick();
    await heartbeat.ping();
    const res = handleHealth(new Request("http://localhost/health"), withHeartbeat);
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).toContain("dead-man switch heartbeat failing: heartbeat answered HTTP 500");
    expect(text).not.toContain("very-secret-token");
    hb.status = 200;
    advance(60_000);
    await runner.tick();
    await heartbeat.ping();
    expect(healthReport(withHeartbeat)).toMatchObject({ status: 200, body: { status: "ok", heartbeat: { configured: true, lastError: null } } });
  });
});
