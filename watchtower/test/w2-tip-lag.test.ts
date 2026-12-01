import { describe, expect, test } from "bun:test";
import type { QuorumResult } from "../src/bitcoin/quorum.ts";
import { loadChainChecks } from "../src/config.ts";
import type { PolledCheck } from "../src/checks/types.ts";
import { majorityTipHeight, tipLagCheck } from "../src/checks/w2-tip-lag.ts";
import { checkContext, contractHash, FakeSource, FakeStellar, hashAt, SPV_ID } from "./helpers.ts";

const TIP = 333_290;
/** Close time of the ledger that last wrote BestTip. */
const CHANGED_AT = Date.parse("2026-12-01T12:00:00Z");
const MIN = 60_000;
const DEFAULTS = loadChainChecks({}).tipLag;

function stellarAt(tip: number | null = TIP, hash = hashAt(TIP)) {
  const stellar = new FakeStellar();
  stellar.reads.set(`${SPV_ID}.get_best_tip`, tip === null ? null : { hash: contractHash(hash), height: tip, chainwork: 1n });
  stellar.lastModified = 150;
  stellar.closeTimes.set(150, CHANGED_AT);
  return stellar;
}

function sourcesAt(...tips: (number | null)[]) {
  return tips.map((tip, i) => {
    const s = new FakeSource(String.fromCharCode(97 + i));
    if (tip !== null) s.tip = tip;
    else s.tip = new Error("down");
    return s;
  });
}

async function run(opts: { lag: number; afterMs: number; check?: PolledCheck; stellar?: FakeStellar; sources?: FakeSource[] }) {
  const sources = opts.sources ?? sourcesAt(TIP + opts.lag, TIP + opts.lag, TIP + opts.lag);
  const { ctx, inconclusive } = await checkContext(opts.stellar ?? stellarAt(), sources, new Date(CHANGED_AT + opts.afterMs));
  const findings = await (opts.check ?? tipLagCheck(DEFAULTS)).run(ctx);
  return { findings, inconclusive, severity: findings[0]?.severity ?? null };
}

describe("W2 tip lag", () => {
  test("a tip level with the sources is clean however long it is unchanged", async () => {
    const { findings, inconclusive } = await run({ lag: 0, afterMs: 600 * MIN });
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual([]);
  });

  test("a contract tip above the sources is not lag", async () => {
    expect((await run({ lag: -1, afterMs: 600 * MIN })).findings).toEqual([]);
  });

  test("warning: 2 blocks for 30 minutes", async () => {
    expect((await run({ lag: 2, afterMs: 30 * MIN - 1 })).severity).toBeNull();
    expect((await run({ lag: 2, afterMs: 30 * MIN })).severity).toBe("warning");
    expect((await run({ lag: 1, afterMs: 30 * MIN })).severity).toBeNull();
  });

  test("page: 3 blocks, or 60 minutes", async () => {
    expect((await run({ lag: 2, afterMs: 0 })).severity).toBeNull();
    expect((await run({ lag: 3, afterMs: 0 })).severity).toBe("page");
    expect((await run({ lag: 1, afterMs: 60 * MIN - 1 })).severity).toBeNull();
    expect((await run({ lag: 1, afterMs: 60 * MIN })).severity).toBe("page");
  });

  test("critical: 6 blocks, or 2 hours", async () => {
    expect((await run({ lag: 5, afterMs: 0 })).severity).toBe("page");
    expect((await run({ lag: 6, afterMs: 0 })).severity).toBe("critical");
    expect((await run({ lag: 1, afterMs: 120 * MIN - 1 })).severity).toBe("page");
    expect((await run({ lag: 1, afterMs: 120 * MIN })).severity).toBe("critical");
  });

  test("the finding carries the values compared, stable between polls", async () => {
    const check = tipLagCheck(DEFAULTS);
    const first = await run({ lag: 3, afterMs: 5 * MIN, check });
    const second = await run({ lag: 3, afterMs: 6 * MIN, check });
    expect(first.findings[0]!.key).toBe("tip-lag");
    expect(first.findings[0]!.values).toMatchObject({ contractTipHeight: TIP, sourceTipHeight: TIP + 3, lagBlocks: 3, tipChangedLedger: 150, tipChangedRetained: true });
    expect(second.findings[0]!.values).toEqual(first.findings[0]!.values);
  });

  test("the stall counts from when the sources went ahead, not from a quiet Bitcoin", async () => {
    const check = tipLagCheck(DEFAULTS);
    // No new Bitcoin block for 70 minutes: nothing is late.
    expect((await run({ lag: 0, afterMs: 70 * MIN, check })).findings).toEqual([]);
    // A block arrives; ten minutes later the relayer has still not submitted it.
    expect((await run({ lag: 1, afterMs: 71 * MIN, check })).findings).toEqual([]);
    const later = await run({ lag: 1, afterMs: 81 * MIN, check });
    expect(later.findings).toEqual([]);
    expect((await run({ lag: 1, afterMs: 131 * MIN, check })).severity).toBe("page");
  });

  test("after a restart the stall counts from the tip change on chain, so alerts come earlier, never later", async () => {
    expect((await run({ lag: 1, afterMs: 71 * MIN, check: tipLagCheck(DEFAULTS) })).severity).toBe("page");
  });

  test("a new contract tip restarts the stall", async () => {
    const check = tipLagCheck(DEFAULTS);
    expect((await run({ lag: 1, afterMs: 50 * MIN, check })).severity).toBeNull();
    const moved = stellarAt(TIP + 1, hashAt(TIP + 1));
    const sources = sourcesAt(TIP + 2, TIP + 2, TIP + 2);
    expect((await run({ lag: 1, afterMs: 65 * MIN, check, stellar: moved, sources })).severity).toBeNull();
  });

  test("a tip change older than the RPC's retention counts from the oldest ledger it serves", async () => {
    const stellar = stellarAt();
    stellar.lastModified = 50; // below oldestLedger 100
    stellar.closeTimes.set(100, CHANGED_AT);
    const { findings } = await run({ lag: 1, afterMs: 120 * MIN, stellar });
    expect(findings[0]!.severity).toBe("critical");
    expect(findings[0]!.values.tipChangedRetained).toBe(false);
  });

  test("a source a block ahead while a block propagates still gives a height", async () => {
    const { findings, inconclusive } = await run({ lag: 0, afterMs: 0, sources: sourcesAt(TIP, TIP + 1, TIP + 2) });
    expect(inconclusive).toEqual([]);
    expect(findings).toEqual([]);
  });

  test("a single source far ahead cannot raise the lag", async () => {
    const { findings, inconclusive } = await run({ lag: 0, afterMs: 0, sources: sourcesAt(TIP, TIP, TIP + 50) });
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual([]);
  });

  test("with every source answering, the majority-th highest height is used", async () => {
    // Honest sources one block apart, a faulty one far behind: the height is the honest lower one.
    const { findings, inconclusive } = await run({ lag: 0, afterMs: 0, sources: sourcesAt(TIP + 1, TIP, TIP - 50) });
    expect(inconclusive).toEqual([]);
    expect(findings).toEqual([]);
    const behind = await run({ lag: 0, afterMs: 0, stellar: stellarAt(TIP - 3), sources: sourcesAt(TIP + 1, TIP, TIP - 50) });
    expect(behind.findings[0]!.values.sourceTipHeight).toBe(TIP);
  });

  test("a source down and the others disagreeing is inconclusive: a single faulty source cannot pick the height", async () => {
    // Honest TIP + 3 and faulty TIP: taking the lower one would clear a real lag.
    const { findings, inconclusive } = await run({ lag: 0, afterMs: 0, sources: sourcesAt(TIP + 3, TIP, null) });
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual(["no quorum on the sources' tip height"]);
  });

  test("an inconclusive run neither resets nor restarts the stall clock", async () => {
    const check = tipLagCheck(DEFAULTS);
    expect((await run({ lag: 0, afterMs: 70 * MIN, check })).findings).toEqual([]);
    // The sources go one block ahead at 71 min.
    expect((await run({ lag: 1, afterMs: 71 * MIN, check })).findings).toEqual([]);
    // One source down, a faulty one claiming the contract's height: no height, no change.
    const blind = await run({ lag: 0, afterMs: 100 * MIN, check, sources: sourcesAt(TIP + 1, TIP, null) });
    expect(blind.inconclusive).toHaveLength(1);
    // The stall still counts from 71 min.
    const later = await run({ lag: 1, afterMs: 131 * MIN, check });
    expect(later.severity).toBe("page");
    expect(later.findings[0]!.values.stalledSince).toBe(new Date(CHANGED_AT + 71 * MIN).toISOString());
  });

  test("fewer than a majority of tip heights is inconclusive", async () => {
    const { findings, inconclusive } = await run({ lag: 0, afterMs: 0, sources: sourcesAt(TIP + 10, null, null) });
    expect(findings).toEqual([]);
    expect(inconclusive).toHaveLength(1);
  });

  test("no best tip is critical", async () => {
    const { findings } = await run({ lag: 0, afterMs: 0, stellar: stellarAt(null) });
    expect(findings[0]!.severity).toBe("critical");
  });

  test("a failed Stellar read throws, so the runner records the run as failed", async () => {
    const stellar = stellarAt();
    stellar.lastModified = new Error("rpc down");
    await expect(run({ lag: 1, afterMs: 0, stellar })).rejects.toThrow("rpc down");
  });

  test("configured thresholds replace the defaults", async () => {
    const config = loadChainChecks({ WATCHTOWER_W2_PAGE_BLOCKS: "4", WATCHTOWER_W2_PAGE_MINUTES: "90" }).tipLag;
    expect((await run({ lag: 3, afterMs: 0, check: tipLagCheck(config) })).severity).toBeNull();
    expect((await run({ lag: 4, afterMs: 0, check: tipLagCheck(config) })).severity).toBe("page");
    expect((await run({ lag: 1, afterMs: 89 * MIN, check: tipLagCheck(config) })).severity).toBeNull();
  });
});

describe("majorityTipHeight", () => {
  const votes = (...v: (number | null)[]): QuorumResult<number> => ({
    ok: false,
    votes: v.map((value, i) => (value === null ? { label: `s${i}`, ok: false, error: "down" } : { label: `s${i}`, ok: true, value })),
  });

  test("is the height a majority reach", () => {
    expect(majorityTipHeight(votes(10, 11, 12), 3)).toBe(11);
    expect(majorityTipHeight(votes(901, 900, 850), 3)).toBe(900);
    expect(majorityTipHeight(votes(10, 11, 12, 13, 14), 5)).toBe(12);
    expect(majorityTipHeight({ ok: true, value: 7, agreeing: ["a", "b"], dissenting: [], unavailable: [] }, 3)).toBe(7);
  });

  test("is unknown when a source is missing and no exact quorum holds", () => {
    expect(majorityTipHeight(votes(900, null, 850), 3)).toBeNull();
    expect(majorityTipHeight(votes(10, null, 12), 3)).toBeNull();
    expect(majorityTipHeight(votes(10, null, null), 3)).toBeNull();
    expect(majorityTipHeight(votes(10, 11, 12, 13, null), 5)).toBeNull();
  });
});
