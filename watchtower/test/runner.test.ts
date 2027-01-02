import { describe, expect, test } from "bun:test";
import { AliasGuard } from "../src/aliases.ts";
import type { Alert, AlertSink } from "../src/alerts/types.ts";
import { QuorumReads } from "../src/bitcoin/reads.ts";
import type { Check, CheckContext, CheckId, EventCheck, EventCheckContext, Finding, Severity } from "../src/checks/types.ts";
import { silentLogger } from "../src/log.ts";
import { Runner } from "../src/runner.ts";
import { StateStore } from "../src/state.ts";
import { LendEventFeed } from "../src/stellar/lend-events.ts";
import { certFor, endCursor, FakeProbe, FakeSource, FakeStellar, LEND_ID, SIGNET_BLOCK_1, SIGNET_GENESIS, SPV_ID } from "./helpers.ts";

class RecordingSink implements AlertSink {
  readonly name = "test";
  sent: Alert[] = [];
  failing = false;
  async send(alert: Alert) {
    if (this.failing) throw new Error("webhook answered HTTP 500");
    this.sent.push(alert);
  }
}

/** A check that reads writz-lend events, whose findings and behaviour each test sets. */
class FakeCheck implements EventCheck {
  readonly readsLendEvents = true;
  constructor(
    readonly id: CheckId = "W9",
    readonly severity: Severity = "critical",
  ) {}
  findings: Finding[] = [];
  throws = false;
  inconclusive: string | null = null;
  runs = 0;
  seenEvents: number[] = [];
  async run(ctx: EventCheckContext) {
    this.runs++;
    this.seenEvents.push(ctx.lendEvents.length);
    if (this.throws) throw new Error("boom");
    if (this.inconclusive) ctx.inconclusive(this.inconclusive);
    return this.findings;
  }
}

const finding = (values: Record<string, unknown> = { expected: 1000n, onBitcoin: 999n }): Finding => ({
  key: "deposit:abc",
  summary: "Deposit amount differs from Bitcoin",
  values,
  sources: ["a", "b"],
});

async function setup(opts: { checks?: Check[]; file?: string; stellar?: FakeStellar; withSpvEvents?: boolean; aliases?: AliasGuard; downAtStart?: boolean } = {}) {
  let now = Date.parse("2026-12-01T00:00:00Z");
  const sources = [new FakeSource("a"), new FakeSource("b"), new FakeSource("c")];
  if (opts.downAtStart) sources[2]!.hashes.clear();
  const bitcoin = new QuorumReads(sources, "signet", 100, silentLogger, opts.aliases);
  await bitcoin.verifyNetworks();
  const stellar = opts.stellar ?? new FakeStellar();
  const store = new StateStore(opts.file ?? ":memory:");
  const sink = new RecordingSink();
  const check = new FakeCheck();
  const runner = new Runner(
    { network: "signet", contracts: { bitcoinSpv: SPV_ID, writzLend: LEND_ID }, blindAfterRuns: 3, realertAfterMs: 3_600_000 },
    { checks: opts.checks ?? [check], bitcoin, stellar, feed: new LendEventFeed(stellar, LEND_ID, undefined, opts.withSpvEvents ? [SPV_ID] : []), store, sink, log: silentLogger, now: () => now },
  );
  return { runner, sink, check, store, stellar, sources, advance: (ms: number) => (now += ms) };
}

describe("Runner alerts", () => {
  test("a finding produces exactly one webhook call, and none on the next run while unchanged", async () => {
    const { runner, sink, check, advance } = await setup();
    check.findings = [finding()];
    await runner.tick();
    expect(sink.sent).toHaveLength(1);
    expect(sink.sent[0]).toMatchObject({ kind: "open", source: "W9", key: "deposit:abc", severity: "critical", sources: ["a", "b"] });
    expect(sink.sent[0]!.values).toEqual({ expected: 1000n, onBitcoin: 999n });
    advance(60_000);
    await runner.tick();
    expect(sink.sent).toHaveLength(1);
  });

  test("alerts again when the values change", async () => {
    const { runner, sink, check, advance } = await setup();
    check.findings = [finding()];
    await runner.tick();
    advance(60_000);
    check.findings = [finding({ expected: 1000n, onBitcoin: 0n })];
    await runner.tick();
    expect(sink.sent.map((a) => a.kind)).toEqual(["open", "changed"]);
  });

  test("alerts again when the severity changes", async () => {
    const { runner, sink, check, advance } = await setup();
    check.findings = [finding()];
    await runner.tick();
    advance(60_000);
    check.findings = [{ ...finding(), severity: "page" }];
    await runner.tick();
    expect(sink.sent.map((a) => [a.kind, a.severity])).toEqual([
      ["open", "critical"],
      ["changed", "page"],
    ]);
  });

  test("a source dropping out of the agreeing set is not a change", async () => {
    const { runner, sink, check, advance } = await setup();
    check.findings = [finding()];
    await runner.tick();
    advance(60_000);
    check.findings = [{ ...finding(), sources: ["a", "c"] }];
    await runner.tick();
    expect(sink.sent).toHaveLength(1);
  });

  test("an ongoing finding is re-alerted every hour", async () => {
    const { runner, sink, check, advance } = await setup();
    check.findings = [finding()];
    await runner.tick();
    advance(59 * 60_000);
    await runner.tick();
    expect(sink.sent).toHaveLength(1);
    advance(60_000);
    await runner.tick();
    expect(sink.sent.map((a) => a.kind)).toEqual(["open", "reminder"]);
  });

  test("a cleared finding sends one resolved notice and is closed", async () => {
    const { runner, sink, check, store, advance } = await setup();
    check.findings = [finding()];
    await runner.tick();
    check.findings = [];
    advance(60_000);
    await runner.tick();
    advance(60_000);
    await runner.tick();
    expect(sink.sent.map((a) => a.kind)).toEqual(["open", "resolved"]);
    expect(store.openFindings("W9")).toHaveLength(0);
  });

  test("an undelivered alert is retried on the next poll, once", async () => {
    const { runner, sink, check, advance } = await setup();
    check.findings = [finding()];
    sink.failing = true;
    await runner.tick();
    expect(sink.sent).toHaveLength(0);
    expect(runner.health().alerts.lastError).toBe("webhook answered HTTP 500");
    sink.failing = false;
    advance(60_000);
    await runner.tick();
    advance(60_000);
    await runner.tick();
    expect(sink.sent.map((a) => a.kind)).toEqual(["open"]);
    expect(runner.health().alerts.lastError).toBeNull();
  });

  test("an undelivered change is retried as a change", async () => {
    const { runner, sink, check, advance } = await setup();
    check.findings = [finding()];
    await runner.tick();
    check.findings = [finding({ changed: true })];
    sink.failing = true;
    advance(60_000);
    await runner.tick();
    sink.failing = false;
    advance(60_000);
    await runner.tick();
    expect(sink.sent.map((a) => a.kind)).toEqual(["open", "changed"]);
  });

  test("a resolved notice that fails is retried, and the finding stays open until it is delivered", async () => {
    const { runner, sink, check, store, advance } = await setup();
    check.findings = [finding()];
    await runner.tick();
    check.findings = [];
    sink.failing = true;
    advance(60_000);
    await runner.tick();
    expect(store.openFindings("W9")).toHaveLength(1);
    sink.failing = false;
    advance(60_000);
    await runner.tick();
    expect(sink.sent.map((a) => a.kind)).toEqual(["open", "resolved"]);
    expect(store.openFindings("W9")).toHaveLength(0);
  });
});

describe("Runner notices", () => {
  const notice = (): Finding => ({ ...finding(), key: "reorg:100:abc", severity: "info", notice: true });

  test("a notice is delivered once and closed silently when no longer reported", async () => {
    const { runner, sink, check, store, advance } = await setup();
    check.findings = [notice()];
    await runner.tick();
    expect(sink.sent).toHaveLength(1);
    expect(sink.sent[0]).toMatchObject({ kind: "notice", key: "reorg:100:abc", severity: "info" });
    check.findings = [];
    advance(60_000);
    await runner.tick();
    expect(sink.sent).toHaveLength(1);
    expect(store.openFindings("W9")).toHaveLength(0);
  });

  test("a notice reported on many polls is never reminded", async () => {
    const { runner, sink, check, advance } = await setup();
    check.findings = [notice()];
    for (let i = 0; i < 5; i++) {
      await runner.tick();
      advance(3_600_000);
    }
    expect(sink.sent.map((a) => a.kind)).toEqual(["notice"]);
  });

  test("an undelivered notice is sent on a later poll even when no longer reported, then closed", async () => {
    const { runner, sink, check, store, advance } = await setup();
    check.findings = [notice()];
    sink.failing = true;
    await runner.tick();
    expect(store.openFindings("W9")).toHaveLength(1);
    check.findings = [];
    advance(60_000);
    await runner.tick();
    expect(store.openFindings("W9")).toHaveLength(1);
    sink.failing = false;
    advance(60_000);
    await runner.tick();
    expect(sink.sent.map((a) => [a.kind, a.key])).toEqual([["notice", "reorg:100:abc"]]);
    expect(store.openFindings("W9")).toHaveLength(0);
    advance(60_000);
    await runner.tick();
    expect(sink.sent).toHaveLength(1);
  });

  test("an undelivered notice is resent even after an inconclusive run", async () => {
    const { runner, sink, check, store, advance } = await setup();
    check.findings = [notice()];
    sink.failing = true;
    await runner.tick();
    check.findings = [];
    check.inconclusive = "no quorum";
    sink.failing = false;
    advance(60_000);
    await runner.tick();
    expect(sink.sent.map((a) => a.kind)).toEqual(["notice"]);
    expect(store.openFindings("W9")).toHaveLength(0);
  });
});

describe("Runner failure semantics", () => {
  test("a check that throws does not stop the others", async () => {
    const broken = new FakeCheck();
    broken.throws = true;
    const healthy = new FakeCheck("W10", "page");
    healthy.findings = [finding()];
    const { runner, sink } = await setup({ checks: [broken, healthy] });
    await runner.tick();
    expect(sink.sent.map((a) => a.source)).toEqual(["W10"]);
    expect(runner.health().checks.map((c) => [c.id, c.result])).toEqual([
      ["W9", "error"],
      ["W10", "findings"],
    ]);
  });

  test("an inconclusive run keeps open findings open and sends no resolved notice", async () => {
    const { runner, sink, check, store, advance } = await setup();
    check.findings = [finding()];
    await runner.tick();
    check.findings = [];
    check.inconclusive = "no quorum on the block hash";
    advance(60_000);
    await runner.tick();
    expect(sink.sent.map((a) => a.kind)).toEqual(["open"]);
    expect(store.openFindings("W9")).toHaveLength(1);
    expect(runner.health().checks[0]).toMatchObject({ result: "inconclusive", reason: "no quorum on the block hash" });
  });

  test("a check that cannot complete three times in a row pages that the watchtower is blind, then resolves", async () => {
    const { runner, sink, check, advance } = await setup();
    check.inconclusive = "no quorum";
    for (let i = 0; i < 3; i++) {
      await runner.tick();
      advance(60_000);
    }
    expect(sink.sent).toHaveLength(1);
    expect(sink.sent[0]).toMatchObject({ kind: "open", source: "watchtower", key: "blind:W9", severity: "page" });
    check.inconclusive = null;
    await runner.tick();
    expect(sink.sent.map((a) => a.kind)).toEqual(["open", "resolved"]);
  });

  test("a check blind for many polls alerts once, then only as a reminder after the re-alert interval", async () => {
    const { runner, sink, check, advance } = await setup();
    for (let i = 0; i < 20; i++) {
      // The reason carries a count that changes on every poll.
      check.inconclusive = `${i + 1} deposits not verified yet`;
      await runner.tick();
      advance(60_000);
    }
    expect(sink.sent.map((a) => a.kind)).toEqual(["open"]);
    expect(sink.sent[0]!.values).toEqual({ check: "W9", lastResult: "inconclusive" });
    expect(sink.sent[0]!.summary).toBe("Check W9 has not completed for 3 runs in a row (last run inconclusive: 3 deposits not verified yet)");
    advance(3_600_000);
    await runner.tick();
    expect(sink.sent.map((a) => a.kind)).toEqual(["open", "reminder"]);
    expect(sink.sent[1]!.summary).toBe("Check W9 has not completed for 21 runs in a row (last run inconclusive: 20 deposits not verified yet)");
    advance(60_000);
    await runner.tick();
    expect(sink.sent).toHaveLength(2);
  });

  test("a blind check that goes from inconclusive to failing alerts as a change", async () => {
    const { runner, sink, check, advance } = await setup();
    check.inconclusive = "no quorum";
    for (let i = 0; i < 3; i++) {
      await runner.tick();
      advance(60_000);
    }
    check.throws = true;
    await runner.tick();
    expect(sink.sent.map((a) => a.kind)).toEqual(["open", "changed"]);
    expect(sink.sent[1]).toMatchObject({ key: "blind:W9", values: { check: "W9", lastResult: "error" } });
    expect(sink.sent[1]!.summary).toBe("Check W9 has not completed for 4 runs in a row (last run error: boom)");
  });

  test("a check with an interval runs only when due, and is given no writz-lend events", async () => {
    const contexts: CheckContext[] = [];
    const hourly: Check = { id: "W1", severity: "critical", everyMs: 3_600_000, run: async (ctx) => (contexts.push(ctx), []) };
    const stellar = new FakeStellar();
    stellar.events = [{ id: "e1", ledger: 150 }];
    const { runner, advance } = await setup({ checks: [hourly], stellar });
    await runner.tick();
    advance(60_000);
    await runner.tick();
    expect(contexts).toHaveLength(1);
    advance(3_600_000);
    await runner.tick();
    expect(contexts).toHaveLength(2);
    expect(contexts.every((ctx) => !("lendEvents" in ctx))).toBe(true);
  });

  test("refuses a check that reads writz-lend events and runs on an interval", async () => {
    // The type forbids it; the runtime check catches a check built around the types.
    const bad = { id: "W9", severity: "critical", readsLendEvents: true, everyMs: 600_000, run: async () => [] } as unknown as Check;
    await expect(setup({ checks: [bad] })).rejects.toThrow("check W9 reads writz-lend events, so it must run on every poll: remove everyMs");
  });

  test("refuses two checks with the same id", async () => {
    await expect(setup({ checks: [new FakeCheck(), new FakeCheck()] })).rejects.toThrow("check W9 is registered twice");
  });

  test("when the events cannot be read, checks are inconclusive, the cursor stays and the watchtower pages", async () => {
    const stellar = new FakeStellar();
    stellar.events = [{ id: "e1", ledger: 150 }];
    const { runner, sink, check, store, advance } = await setup({ stellar });
    await runner.tick();
    const cursor = store.lendCursor();
    stellar.failEvents = true;
    advance(60_000);
    await runner.tick();
    expect(check.runs).toBe(1);
    expect(store.lendCursor()).toEqual(cursor);
    expect(sink.sent.map((a) => [a.source, a.key])).toEqual([["watchtower", "lend-events"]]);
  });

  test("when the events cannot be read, a check that reads no events still runs", async () => {
    let runs = 0;
    const polled: Check = { id: "W2", severity: "page", run: async () => (runs++, []) };
    const stellar = new FakeStellar();
    stellar.failEvents = true;
    const { runner } = await setup({ checks: [polled], stellar });
    await runner.tick();
    expect(runs).toBe(1);
    expect(runner.health().checks[0]?.result).toBe("ok");
  });

  test("a check that stores the events itself lets the cursor move after an inconclusive run, not after a failed one", async () => {
    const stellar = new FakeStellar();
    stellar.events = [{ id: "e1", ledger: 150 }];
    const storing = Object.assign(new FakeCheck(), { storesEvents: true as const });
    const { runner, store, advance } = await setup({ checks: [storing], stellar });
    storing.throws = true;
    await runner.tick();
    expect(store.lendCursor()).toBeNull();
    storing.throws = false;
    storing.inconclusive = "3 deposits not verified yet";
    advance(60_000);
    await runner.tick();
    expect(runner.health().checks[0]?.result).toBe("inconclusive");
    expect(store.lendCursor()?.cursor).toBe(endCursor(200));
  });

  test("event checks are told the first ledger their events were read from", async () => {
    const stellar = new FakeStellar();
    const from: number[] = [];
    const check: EventCheck = { id: "W10", severity: "page", readsLendEvents: true, run: async (ctx) => (from.push(ctx.lendEventsFromLedger), []) };
    const { runner, advance } = await setup({ checks: [check], stellar });
    await runner.tick();
    advance(60_000);
    stellar.latestLedger = 210;
    await runner.tick();
    expect(from).toEqual([100, 200]);
  });

  test("event checks are given writz-lend and bitcoin-spv events apart, and the last ledger they cover", async () => {
    const stellar = new FakeStellar();
    stellar.events = [
      { id: "e1", ledger: 150 },
      { id: "e2", ledger: 151, contractId: SPV_ID },
    ];
    const seen: [string[], string[], number][] = [];
    const check: EventCheck = {
      id: "W8",
      severity: "page",
      readsLendEvents: true,
      run: async (ctx) => (seen.push([ctx.lendEvents.map((e) => e.id), ctx.spvEvents.map((e) => e.id), ctx.eventsToLedger]), []),
    };
    const { runner } = await setup({ checks: [check], stellar, withSpvEvents: true });
    await runner.tick();
    expect(seen).toEqual([[["e1"], ["e2"], 200]]);
  });

  test("the cursor does not move past events a failing check did not process", async () => {
    const stellar = new FakeStellar();
    stellar.events = [{ id: "e1", ledger: 150 }];
    const { runner, check, store, advance } = await setup({ stellar });
    check.throws = true;
    await runner.tick();
    expect(store.lendCursor()).toBeNull();
    check.throws = false;
    advance(60_000);
    await runner.tick();
    expect(check.seenEvents).toEqual([1, 1]);
    expect(store.lendCursor()?.cursor).toBe(endCursor(200));
  });
});

describe("Runner and source aliases", () => {
  test("a source that recovers as an alias raises one critical finding, and the checks still run", async () => {
    const host = (name: string, ip: string) => ({ addresses: [ip], certificate: certFor(name) });
    const probe = new FakeProbe({ "a.example": host("a.example", "192.0.2.1"), "b.example": host("b.example", "192.0.2.2"), "c.example": host("c.example", "192.0.2.9"), "r.example": host("r.example", "192.0.2.9") });
    const configs = ["a", "b", "c"].map((label) => ({ kind: "esplora" as const, label, url: `https://${label}.example` }));
    const aliases = new AliasGuard(configs, ["https://r.example"], probe, 50, silentLogger);
    const { runner, sink, check, sources, advance } = await setup({ aliases, downAtStart: true });
    await runner.tick();
    expect(sink.sent).toEqual([]);

    sources[2]!.hashes.set(0, SIGNET_GENESIS).set(1, SIGNET_BLOCK_1);
    for (let poll = 0; poll < 2; poll++) {
      advance(60_000);
      await runner.tick();
    }
    expect(sink.sent).toHaveLength(1);
    expect(sink.sent[0]).toMatchObject({ kind: "open", source: "watchtower", key: "alias:c", severity: "critical", sources: ["c"] });
    expect(String(sink.sent[0]!.values.reason)).toContain("r.example");
    expect(check.runs).toBe(3);
  });
});
