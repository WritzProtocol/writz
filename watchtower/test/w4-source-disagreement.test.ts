import { describe, expect, test } from "bun:test";
import { loadChainChecks } from "../src/config.ts";
import { sourceDisagreementCheck } from "../src/checks/w4-source-disagreement.ts";
import { checkContext, FakeSource, FakeStellar, hashAt } from "./helpers.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const CONFIG = loadChainChecks({});

describe("W4 source disagreement", () => {
  const TIP = 1_000;
  /** A source on branch "a" up to `tip`, except where `branchAt` says otherwise. */
  function source(label: string, opts: { tip?: number; branchAt?: Record<number, string> } = {}) {
    const s = new FakeSource(label);
    s.tip = opts.tip ?? TIP;
    for (let h = TIP - 10; h <= TIP + 1; h++) s.hashes.set(h, h > s.tip ? null : hashAt(h, opts.branchAt?.[h] ?? "a"));
    return s;
  }
  async function run(sources: FakeSource[]) {
    const { ctx, inconclusive } = await checkContext(new FakeStellar(), sources, NOW);
    return { findings: await sourceDisagreementCheck(CONFIG).run(ctx), inconclusive };
  }

  test("sources on the same chain are clean", async () => {
    expect(await run([source("a"), source("b"), source("c")])).toEqual({ findings: [], inconclusive: [] });
  });

  test("a two-block race raises nothing", async () => {
    const { findings } = await run([source("a"), source("b"), source("c", { branchAt: { [TIP]: "b", [TIP - 1]: "b" } })]);
    expect(findings).toEqual([]);
  });

  test("a source on another chain for more than two blocks is a warning naming it", async () => {
    const { findings } = await run([source("a"), source("b"), source("own-node", { branchAt: { [TIP]: "b", [TIP - 1]: "b", [TIP - 2]: "b" } })]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ key: "source:own-node", values: { source: "own-node", state: "other-chain" }, sources: ["own-node", "a", "b"] });
    expect(findings[0]!.severity).toBeUndefined();
    expect(findings[0]!.summary).toContain(hashAt(TIP - 2, "b"));
  });

  test("a source more than two blocks behind is a warning naming it", async () => {
    const { findings } = await run([source("a"), source("b"), source("c", { tip: TIP - 3 })]);
    expect(findings.map((f) => [f.key, f.values.state])).toEqual([["source:c", "behind"]]);
  });

  test("its values do not change with every block, so it alerts once", async () => {
    const first = await run([source("a"), source("b"), source("c", { tip: TIP - 3 })]);
    const later = await run([source("a", { tip: TIP + 1 }), source("b", { tip: TIP + 1 }), source("c", { tip: TIP - 3 })]);
    expect(later.findings[0]!.values).toEqual(first.findings[0]!.values);
  });

  test("a source that does not answer is not an outlier", async () => {
    const down = source("c");
    down.hashes.set(TIP - 2, new Error("down"));
    expect((await run([source("a"), source("b"), down])).findings).toEqual([]);
  });

  test("without a quorum the run is inconclusive", async () => {
    const { findings, inconclusive } = await run([source("a"), source("b", { branchAt: { [TIP - 2]: "b" } }), source("c", { branchAt: { [TIP - 2]: "c" } })]);
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual([`no quorum on the block hash at ${TIP - 2}`]);
  });
});
