import { describe, expect, test } from "bun:test";
import { loadChainChecks } from "../src/config.ts";
import { canonicalCheck } from "../src/checks/w3-canonical.ts";
import { checkContext, contractHash, FakeSource, FakeStellar, hashAt, SPV_ID } from "./helpers.ts";

const TIP = 1_000;
const NOW = new Date("2026-12-01T12:00:00Z");
const DEFAULTS = loadChainChecks({});

/** The contract holding branch "a" at every height up to its tip, except where `branchAt` says otherwise. */
function stellarWith(branchAt: Record<number, string | null> = {}, tip = TIP) {
  const stellar = new FakeStellar();
  stellar.reads.set(`${SPV_ID}.get_best_tip`, { hash: contractHash(hashAt(tip, branchAt[tip] ?? "a")), height: tip, chainwork: 1n });
  for (let h = tip - 20; h <= tip; h++) {
    const branch = h in branchAt ? branchAt[h] : "a";
    stellar.reads.set(`${SPV_ID}.get_canonical_hash(${h})`, branch === null ? null : contractHash(hashAt(h, branch)));
  }
  return stellar;
}

/** A source holding branch "a", except where `branchAt` says otherwise (null: no block there). */
function source(label: string, branchAt: Record<number, string | null> = {}) {
  const s = new FakeSource(label);
  for (let h = TIP - 20; h <= TIP; h++) {
    const branch = h in branchAt ? branchAt[h] : "a";
    s.hashes.set(h, branch === null ? null : hashAt(h, branch!));
  }
  return s;
}

async function run(stellar: FakeStellar, sources: FakeSource[], config = DEFAULTS) {
  const { ctx, inconclusive } = await checkContext(stellar, sources, NOW);
  const findings = await canonicalCheck(config).run(ctx);
  return { findings, inconclusive };
}

/** Every source on branch "b" at the given heights: the contract disagrees with a quorum there. */
const sourcesOn = (branchAt: Record<number, string | null>) => [source("a", branchAt), source("b", branchAt), source("c", branchAt)];

describe("W3 canonical divergence", () => {
  test("the same chain as the sources is clean", async () => {
    const { findings, inconclusive } = await run(stellarWith(), sourcesOn({}));
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual([]);
  });

  test("a mismatch at depth 1 or 2 is a warning (a normal race)", async () => {
    for (const height of [TIP, TIP - 1]) {
      const { findings } = await run(stellarWith(), sourcesOn({ [height]: "b" }));
      expect(findings).toHaveLength(1);
      expect(findings[0]!.severity).toBe("warning");
      expect(findings[0]!.values.deepestDepth).toBe(TIP - height + 1);
    }
  });

  test("a mismatch at depth 3 or more is critical", async () => {
    for (const height of [TIP - 2, TIP - 11]) {
      const { findings } = await run(stellarWith(), sourcesOn({ [height]: "b" }));
      expect(findings[0]!.severity).toBe("critical");
      expect(findings[0]!.values.deepestDepth).toBe(TIP - height + 1);
      expect(findings[0]!.values.mismatches).toEqual([{ height, depth: TIP - height + 1, contract: hashAt(height), sources: hashAt(height, "b") }]);
    }
  });

  test("the deepest mismatch decides", async () => {
    const { findings } = await run(stellarWith(), sourcesOn({ [TIP]: "b", [TIP - 3]: "b" }));
    expect(findings[0]!.severity).toBe("critical");
    expect(findings[0]!.values.deepestDepth).toBe(4);
  });

  test("only the tip and the 11 heights below it are compared", async () => {
    expect((await run(stellarWith(), sourcesOn({ [TIP - 12]: "b" }))).findings).toEqual([]);
  });

  test("a block the contract holds and the sources do not is a mismatch", async () => {
    const { findings } = await run(stellarWith(), sourcesOn({ [TIP]: null }));
    expect(findings[0]!.severity).toBe("warning");
    expect(findings[0]!.values.mismatches).toEqual([{ height: TIP, depth: 1, contract: hashAt(TIP), sources: null }]);
  });

  test("a single disagreeing source raises nothing", async () => {
    const { findings, inconclusive } = await run(stellarWith(), [source("a"), source("b"), source("c", { [TIP - 5]: "b", [TIP]: "b" })]);
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual([]);
  });

  test("a single source agreeing with a wrong contract chain cannot clear it", async () => {
    const { findings } = await run(stellarWith({ [TIP - 5]: "b" }), [source("a"), source("b"), source("c", { [TIP - 5]: "b" })]);
    expect(findings[0]!.severity).toBe("critical");
  });

  test("one disagreeing source and one down is inconclusive, never a finding", async () => {
    const down = new FakeSource("c");
    const { findings, inconclusive } = await run(stellarWith(), [source("a"), source("b", { [TIP - 5]: "b" }), down]);
    expect(findings).toEqual([]);
    expect(inconclusive).toHaveLength(1);
    expect(inconclusive[0]).toContain(String(TIP - 5));
  });

  test("a height the contract does not answer for while a chain switch is pending is inconclusive", async () => {
    const { findings, inconclusive } = await run(stellarWith({ [TIP - 4]: null }), sourcesOn({ [TIP - 8]: "b" }));
    expect(inconclusive).toHaveLength(1);
    // What could be established is still reported.
    expect(findings[0]!.values.deepestDepth).toBe(9);
  });

  test("a tip that moves during the comparison is inconclusive", async () => {
    const stellar = stellarWith();
    let reads = 0;
    stellar.reads.set(`${SPV_ID}.get_best_tip`, () => ({ hash: contractHash(hashAt(TIP + reads++)), height: TIP, chainwork: 1n }));
    const { findings, inconclusive } = await run(stellar, sourcesOn({ [TIP - 5]: "b" }));
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual(["the bitcoin-spv tip moved during the comparison"]);
  });

  test("configured depth and height count replace the defaults", async () => {
    const config = loadChainChecks({ WATCHTOWER_W3_HEIGHTS: "6", WATCHTOWER_W3_CRITICAL_DEPTH: "5" });
    expect((await run(stellarWith(), sourcesOn({ [TIP - 3]: "b" }), config)).findings[0]!.severity).toBe("warning");
    expect((await run(stellarWith(), sourcesOn({ [TIP - 4]: "b" }), config)).findings[0]!.severity).toBe("critical");
    expect((await run(stellarWith(), sourcesOn({ [TIP - 6]: "b" }), config)).findings).toEqual([]);
  });
});
