import { describe, expect, test } from "bun:test";
import type { Alert, AlertSink } from "../src/alerts/types.ts";
import { QuorumReads } from "../src/bitcoin/reads.ts";
import type { BlockHeader } from "../src/bitcoin/source.ts";
import { checkpointCheck, W1_EVERY_MS } from "../src/checks/w1-checkpoint.ts";
import { silentLogger } from "../src/log.ts";
import { Runner } from "../src/runner.ts";
import { StateStore } from "../src/state.ts";
import { LendEventFeed } from "../src/stellar/lend-events.ts";
import { checkContext, contractHash, FakeSource, FakeStellar, hashAt, LEND_ID, SPV_ID } from "./helpers.ts";

const HEIGHT = 331_476;
const PERIOD_START = HEIGHT - (HEIGHT % 2016);
const CHECKPOINT = { hash: hashAt(HEIGHT), bits: 0x1d2c13ee, time: 1_795_047_027, periodStartTime: 1_794_548_169 };
const NOW = new Date("2026-12-01T12:00:00Z");

function header(hash: string, height: number, over: Partial<BlockHeader> = {}): BlockHeader {
  return { hash, height, version: 0x20000000, time: CHECKPOINT.time, bits: CHECKPOINT.bits, nonce: 1, merkleRoot: "00".repeat(32), prevHash: "11".repeat(32), ...over };
}

/** A source holding the checkpoint block and the first block of its difficulty period. */
function source(label: string, over: { hash?: string; bits?: number; time?: number; periodTime?: number } = {}) {
  const s = new FakeSource(label);
  const hash = over.hash ?? CHECKPOINT.hash;
  s.hashes.set(HEIGHT, hash);
  s.headers.set(hash, header(hash, HEIGHT, { bits: over.bits ?? CHECKPOINT.bits, time: over.time ?? CHECKPOINT.time }));
  s.hashes.set(PERIOD_START, hashAt(PERIOD_START));
  s.headers.set(hashAt(PERIOD_START), header(hashAt(PERIOD_START), PERIOD_START, { time: over.periodTime ?? CHECKPOINT.periodStartTime }));
  return s;
}

function stellarWith(checkpoint: Partial<typeof CHECKPOINT> | null = {}) {
  const stellar = new FakeStellar();
  const c = { ...CHECKPOINT, ...checkpoint };
  stellar.reads.set(
    `${SPV_ID}.get_checkpoint`,
    checkpoint === null ? null : { block_hash: contractHash(c.hash), height: HEIGHT, bits: c.bits, time: c.time, period_start_time: c.periodStartTime, set_at_ledger: 5_805_048 },
  );
  return stellar;
}

async function run(stellar: FakeStellar, sources: FakeSource[]) {
  const { ctx, inconclusive } = await checkContext(stellar, sources, NOW);
  const findings = await checkpointCheck().run(ctx);
  return { findings, inconclusive };
}

describe("W1 checkpoint", () => {
  test("a checkpoint equal to the sources' block is clean", async () => {
    const { findings, inconclusive } = await run(stellarWith(), [source("a"), source("b"), source("c")]);
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual([]);
  });

  for (const [field, contract] of [
    ["hash", { hash: hashAt(HEIGHT, "b") }],
    ["bits", { bits: CHECKPOINT.bits + 1 }],
    ["time", { time: CHECKPOINT.time - 1 }],
    ["periodStartTime", { periodStartTime: CHECKPOINT.periodStartTime + 1 }],
  ] as const) {
    test(`a checkpoint ${field} that differs from the sources is critical`, async () => {
      const { findings, inconclusive } = await run(stellarWith(contract), [source("a"), source("b"), source("c")]);
      expect(inconclusive).toEqual([]);
      expect(findings).toHaveLength(1);
      expect(findings[0]!.key).toBe("checkpoint");
      expect(findings[0]!.severity).toBeUndefined(); // the check's own: critical
      expect(findings[0]!.values.mismatched).toEqual([field]);
      expect(findings[0]!.sources.sort()).toEqual(["a", "b", "c"]);
    });
  }

  test("the check's severity is critical", () => {
    expect(checkpointCheck().severity).toBe("critical");
  });

  test("a checkpoint above the sources' chain is critical", async () => {
    const sources = [source("a"), source("b"), source("c")];
    for (const s of sources) s.hashes.set(HEIGHT, null);
    const { findings } = await run(stellarWith(), sources);
    expect(findings[0]!.values.mismatched).toEqual(["block"]);
  });

  test("a missing checkpoint is critical", async () => {
    const { findings } = await run(stellarWith(null), [source("a"), source("b"), source("c")]);
    expect(findings.map((f) => f.key)).toEqual(["checkpoint"]);
  });

  test("a single disagreeing source raises nothing", async () => {
    const { findings, inconclusive } = await run(stellarWith(), [source("a"), source("b"), source("c", { hash: hashAt(HEIGHT, "b"), periodTime: 1 })]);
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual([]);
  });

  test("a single source agreeing with a wrong checkpoint cannot clear it", async () => {
    const wrong = hashAt(HEIGHT, "b");
    const { findings } = await run(stellarWith({ hash: wrong }), [source("a"), source("b"), source("c", { hash: wrong })]);
    expect(findings[0]!.values.mismatched).toEqual(["hash"]);
  });

  test("one disagreeing source and one down is inconclusive, never a finding", async () => {
    const down = new FakeSource("c");
    const { findings, inconclusive } = await run(stellarWith(), [source("a"), source("b", { bits: 1, periodTime: 1 }), down]);
    expect(findings).toEqual([]);
    expect(inconclusive).toHaveLength(2);
  });

  test("runs on the first poll and then once an hour", async () => {
    let now = NOW.getTime();
    const sources = [source("a"), source("b"), source("c")];
    const bitcoin = new QuorumReads(sources, "signet", 100, silentLogger);
    await bitcoin.verifyNetworks();
    const stellar = stellarWith();
    let reads = 0;
    const checkpoint = stellar.reads.get(`${SPV_ID}.get_checkpoint`);
    stellar.reads.set(`${SPV_ID}.get_checkpoint`, () => (reads++, checkpoint));
    const sink: AlertSink = { name: "test", send: async (_a: Alert) => {} };
    const runner = new Runner(
      { network: "signet", contracts: { bitcoinSpv: SPV_ID, writzLend: LEND_ID }, blindAfterRuns: 3, realertAfterMs: 3_600_000 },
      { checks: [checkpointCheck()], bitcoin, stellar, feed: new LendEventFeed(stellar, LEND_ID, undefined), store: new StateStore(":memory:"), sink, log: silentLogger, now: () => now },
    );
    await runner.tick();
    expect(reads).toBe(1);
    now += W1_EVERY_MS - 1;
    await runner.tick();
    expect(reads).toBe(1);
    now += 1;
    await runner.tick();
    expect(reads).toBe(2);
    expect(runner.health().checks[0]!.result).toBe("ok");
  });
});
