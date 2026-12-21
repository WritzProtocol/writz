import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Alert, AlertSink } from "../src/alerts/types.ts";
import { QuorumReads } from "../src/bitcoin/reads.ts";
import type { CheckId, Finding, PolledCheck, Severity } from "../src/checks/types.ts";
import type { GuardianChain } from "../src/guardian/chain.ts";
import { explorerLink, Guardian, triggersPause } from "../src/guardian/guardian.ts";
import { silentLogger } from "../src/log.ts";
import { Runner } from "../src/runner.ts";
import { StateStore } from "../src/state.ts";
import { LendEventFeed } from "../src/stellar/lend-events.ts";
import { FakeSource, FakeStellar, LEND_ID, SPV_ID } from "./helpers.ts";

const TX = "ab".repeat(32);
const TX2 = "cd".repeat(32);
const GUARDIAN = "GDGUARDIANACCOUNTFORTESTSONLYXXXXXXXXXXXXXXXXXXXXXXXXXXX";
const PASSPHRASE = "Test SDF Network ; September 2015";

class RecordingSink implements AlertSink {
  readonly name = "test";
  constructor(private readonly order: string[]) {}
  sent: Alert[] = [];
  async send(alert: Alert) {
    this.order.push(`alert ${alert.source} ${alert.key}`);
    this.sent.push(alert);
  }
}

class FakeChain implements GuardianChain {
  constructor(private readonly order: string[]) {}
  paused: boolean | Error = false;
  results: (string | Error)[] = [];
  pauses = 0;
  async readPaused() {
    if (this.paused instanceof Error) throw this.paused;
    return this.paused;
  }
  async pause(): Promise<string> {
    this.pauses++;
    this.order.push("pause");
    const r = this.results.shift() ?? TX;
    if (r instanceof Error) throw r;
    return r;
  }
}

class FakeCheck implements PolledCheck {
  findings: Finding[] = [];
  constructor(
    readonly id: CheckId,
    readonly severity: Severity = "critical",
  ) {}
  async run() {
    return this.findings;
  }
}

const critical = (key = "k", extra: Partial<Finding> = {}): Finding => ({ key, severity: "critical", summary: `critical ${key}`, values: { key }, sources: ["a", "b"], ...extra });

async function setup(opts: { checks?: FakeCheck[]; file?: string; pauseMode?: boolean; chain?: FakeChain; order?: string[] } = {}) {
  let now = Date.parse("2026-12-01T00:00:00Z");
  const order = opts.order ?? [];
  const sources = [new FakeSource("a"), new FakeSource("b"), new FakeSource("c")];
  const bitcoin = new QuorumReads(sources, "signet", 100, silentLogger);
  await bitcoin.verifyNetworks();
  const stellar = new FakeStellar();
  const store = new StateStore(opts.file ?? ":memory:");
  const sink = new RecordingSink(order);
  const chain = opts.chain ?? new FakeChain(order);
  const checks = opts.checks ?? [new FakeCheck("W9")];
  const guardian = opts.pauseMode === false ? undefined : new Guardian(chain, store, silentLogger, GUARDIAN, explorerLink(PASSPHRASE));
  const runner = new Runner(
    { network: "signet", contracts: { bitcoinSpv: SPV_ID, writzLend: LEND_ID }, blindAfterRuns: 3, realertAfterMs: 3_600_000 },
    { checks, bitcoin, stellar, feed: new LendEventFeed(stellar, LEND_ID, undefined), store, sink, log: silentLogger, guardian, now: () => now },
  );
  return { runner, sink, chain, checks, store, guardian, order, advance: (ms: number) => (now += ms) };
}

const guardianAlerts = (sink: RecordingSink) => sink.sent.filter((a) => a.source === "guardian");

describe("guardian pause triggers", () => {
  for (const id of ["W1", "W2", "W3", "W5", "W6", "W9", "W10", "W11"] as const) {
    test(`a critical ${id} finding pauses writz-lend once and the notice links the transaction`, async () => {
      const check = new FakeCheck(id);
      const { runner, sink, chain } = await setup({ checks: [check] });
      // W6 reports a reorg as a notice; the others as conditions.
      check.findings = [critical("k", id === "W6" ? { notice: true } : {})];
      await runner.tick();
      expect(chain.pauses).toBe(1);
      const notices = guardianAlerts(sink);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ kind: "notice", key: `pause:${TX}`, severity: "critical" });
      expect(notices[0]!.values).toEqual({ transaction: TX, link: `https://stellar.expert/explorer/testnet/tx/${TX}`, guardian: GUARDIAN, incidents: [`${id} k`] });
      expect(notices[0]!.summary).toContain(`https://stellar.expert/explorer/testnet/tx/${TX}`);
    });
  }

  test("only critical findings of the trigger checks pause", () => {
    expect(triggersPause("W9", "page")).toBe(false);
    expect(triggersPause("W9", "warning")).toBe(false);
    for (const id of ["W4", "W7", "W8", "watchtower", "guardian"] as const) expect(triggersPause(id, "critical")).toBe(false);
  });

  test("a page finding never pauses, even from a trigger check", async () => {
    const check = new FakeCheck("W11");
    const { runner, chain, store } = await setup({ checks: [check] });
    check.findings = [{ ...critical(), severity: "page" }];
    await runner.tick();
    expect(chain.pauses).toBe(0);
    expect(store.incidents("pending")).toEqual([]);
  });

  test("a critical finding of a check outside the triggers never pauses", async () => {
    const check = new FakeCheck("W8");
    const { runner, chain } = await setup({ checks: [check] });
    check.findings = [critical()];
    await runner.tick();
    expect(chain.pauses).toBe(0);
  });

  test("a check whose own severity is critical pauses on a finding that sets none", async () => {
    const check = new FakeCheck("W1", "critical");
    const { runner, chain } = await setup({ checks: [check] });
    check.findings = [{ key: "checkpoint", summary: "differs", values: {}, sources: [] }];
    await runner.tick();
    expect(chain.pauses).toBe(1);
  });

  test("with pause mode off nothing is sent and no incident is recorded", async () => {
    const check = new FakeCheck("W9");
    const { runner, chain, store, sink } = await setup({ checks: [check], pauseMode: false });
    check.findings = [critical()];
    await runner.tick();
    expect(chain.pauses).toBe(0);
    expect(store.incidents("pending")).toEqual([]);
    expect(store.unannouncedIncidents()).toEqual([]);
    expect(guardianAlerts(sink)).toEqual([]);
    expect(runner.health().guardian).toEqual({ mode: "read-only" });
  });
});

describe("guardian incidents", () => {
  test("pauses before the finding is alerted", async () => {
    const check = new FakeCheck("W9");
    const { runner, order } = await setup({ checks: [check] });
    check.findings = [critical()];
    await runner.tick();
    expect(order).toEqual(["pause", "alert W9 k", `alert guardian pause:${TX}`]);
  });

  test("a repeat finding does not pause again, and the notice is sent once", async () => {
    const check = new FakeCheck("W9");
    const { runner, chain, sink, advance } = await setup({ checks: [check] });
    check.findings = [critical()];
    for (let i = 0; i < 3; i++) {
      await runner.tick();
      advance(60_000);
    }
    // Changed values are the same open finding: the same incident.
    check.findings = [critical("k", { values: { key: "other" } })];
    await runner.tick();
    expect(chain.pauses).toBe(1);
    expect(guardianAlerts(sink)).toHaveLength(1);
  });

  test("a restart does not pause again for an open incident", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "guardian-"));
    try {
      const file = path.join(dir, "state.sqlite");
      const first = await setup({ checks: [new FakeCheck("W9")], file });
      first.checks[0]!.findings = [critical()];
      await first.runner.tick();
      first.store.close();
      const second = await setup({ checks: [new FakeCheck("W9")], file });
      second.checks[0]!.findings = [critical()];
      await second.runner.tick();
      expect(first.chain.pauses).toBe(1);
      expect(second.chain.pauses).toBe(0);
      expect(guardianAlerts(second.sink)).toEqual([]);
      second.store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a finding that resolves and opens again is a new incident", async () => {
    const check = new FakeCheck("W9");
    const { runner, chain, advance } = await setup({ checks: [check] });
    check.findings = [critical()];
    await runner.tick();
    advance(60_000);
    check.findings = [];
    await runner.tick();
    advance(60_000);
    check.findings = [critical()];
    await runner.tick();
    expect(chain.pauses).toBe(2);
  });

  test("a finding that escalates from page to critical pauses once it is critical", async () => {
    const check = new FakeCheck("W2", "page");
    const { runner, chain, advance } = await setup({ checks: [check] });
    check.findings = [{ ...critical("tip-lag"), severity: "page" }];
    await runner.tick();
    expect(chain.pauses).toBe(0);
    advance(60_000);
    check.findings = [critical("tip-lag")];
    await runner.tick();
    advance(60_000);
    await runner.tick();
    expect(chain.pauses).toBe(1);
  });

  test("incidents of one poll share one transaction", async () => {
    const w1 = new FakeCheck("W1");
    const w9 = new FakeCheck("W9");
    const { runner, chain, sink } = await setup({ checks: [w1, w9] });
    w1.findings = [critical("checkpoint")];
    w9.findings = [critical("deposit:1"), critical("deposit:2")];
    await runner.tick();
    expect(chain.pauses).toBe(1);
    const notices = guardianAlerts(sink);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.values.incidents).toEqual(["W1 checkpoint", "W9 deposit:1", "W9 deposit:2"]);
  });
});

describe("guardian failures and an already paused pool", () => {
  test("a failed pause alerts, degrades health, is retried on the next poll and resolves once sent", async () => {
    const order: string[] = [];
    const chain = new FakeChain(order);
    chain.results = [new Error("insufficient balance for the fee")];
    const check = new FakeCheck("W9");
    const { runner, sink, advance } = await setup({ checks: [check], chain, order });
    check.findings = [critical()];
    await runner.tick();
    expect(chain.pauses).toBe(1);
    const failed = guardianAlerts(sink);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ kind: "open", key: "pause-failed", severity: "critical" });
    expect(failed[0]!.summary).toContain("insufficient balance for the fee");
    expect(failed[0]!.values).toEqual({ guardian: GUARDIAN, incidents: ["W9 k"] });
    expect(runner.health().guardian).toMatchObject({ mode: "pause", pendingIncidents: 1, failing: "insufficient balance for the fee" });

    advance(60_000);
    await runner.tick();
    expect(chain.pauses).toBe(2);
    expect(guardianAlerts(sink).slice(1).map((a) => [a.kind, a.key])).toEqual([
      ["notice", `pause:${TX}`],
      ["resolved", "pause-failed"],
    ]);
    expect(runner.health().guardian).toMatchObject({ pendingIncidents: 0, failing: null, lastAttempt: { outcome: "sent", transaction: TX } });
  });

  test("a failure is tried once per poll, and a new incident of that poll waits for the next", async () => {
    const order: string[] = [];
    const chain = new FakeChain(order);
    chain.results = [new Error("rpc down")];
    const w1 = new FakeCheck("W1");
    const w9 = new FakeCheck("W9");
    const { runner, sink, advance } = await setup({ checks: [w1, w9], chain, order });
    w1.findings = [critical("checkpoint")];
    w9.findings = [critical("deposit:1")];
    await runner.tick();
    expect(chain.pauses).toBe(1);
    expect(guardianAlerts(sink)[0]!.values.incidents).toEqual(["W1 checkpoint", "W9 deposit:1"]);
    advance(60_000);
    await runner.tick();
    expect(chain.pauses).toBe(2);
  });

  test("a pending incident whose notice finding is gone is still retried", async () => {
    const order: string[] = [];
    const chain = new FakeChain(order);
    chain.results = [new Error("timeout")];
    const check = new FakeCheck("W6");
    const { runner, sink, advance } = await setup({ checks: [check], chain, order });
    check.findings = [critical("reorg:100:x", { notice: true })];
    await runner.tick();
    advance(60_000);
    check.findings = [];
    await runner.tick();
    expect(chain.pauses).toBe(2);
    expect(guardianAlerts(sink).map((a) => a.key)).toEqual(["pause-failed", `pause:${TX}`, "pause-failed"]);
  });

  test("an already paused pool sends nothing and says so", async () => {
    const order: string[] = [];
    const chain = new FakeChain(order);
    chain.paused = true;
    const check = new FakeCheck("W9");
    const { runner, sink } = await setup({ checks: [check], chain, order });
    check.findings = [critical()];
    await runner.tick();
    expect(chain.pauses).toBe(0);
    const notices = guardianAlerts(sink);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ kind: "notice", severity: "page" });
    expect(notices[0]!.key).toStartWith("already-paused:");
    expect(notices[0]!.values).toEqual({ guardian: GUARDIAN, incidents: ["W9 k"] });
  });

  test("a read of the pause flag that fails never blocks the pause", async () => {
    const order: string[] = [];
    const chain = new FakeChain(order);
    chain.paused = new TypeError("writz-lend configuration paused is not a boolean");
    const check = new FakeCheck("W9");
    const { runner } = await setup({ checks: [check], chain, order });
    check.findings = [critical()];
    await runner.tick();
    expect(chain.pauses).toBe(1);
  });

  test("a later incident after a pause sends a new transaction", async () => {
    const order: string[] = [];
    const chain = new FakeChain(order);
    chain.results = [TX, TX2];
    const check = new FakeCheck("W9");
    const { runner, sink, advance } = await setup({ checks: [check], chain, order });
    check.findings = [critical("deposit:1")];
    await runner.tick();
    advance(60_000);
    check.findings = [critical("deposit:1"), critical("deposit:2")];
    await runner.tick();
    expect(chain.pauses).toBe(2);
    expect(guardianAlerts(sink).map((a) => a.key)).toEqual([`pause:${TX}`, `pause:${TX2}`]);
  });
});

describe("explorerLink", () => {
  test("links testnet and mainnet transactions, and nothing on another network", () => {
    expect(explorerLink("Test SDF Network ; September 2015")(TX)).toBe(`https://stellar.expert/explorer/testnet/tx/${TX}`);
    expect(explorerLink("Public Global Stellar Network ; September 2015")(TX)).toBe(`https://stellar.expert/explorer/public/tx/${TX}`);
    expect(explorerLink("Standalone Network ; February 2017")(TX)).toBeNull();
  });
});
