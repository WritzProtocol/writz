import { describe, expect, test } from "bun:test";
import { targetFromBits, workFromBits } from "../src/bitcoin/work.ts";
import { workCheck } from "../src/checks/w5-work.ts";
import { StateStore } from "../src/state.ts";
import { internalHash } from "../src/stellar/spv.ts";
import { checkContext, contractHash, FakeSource, FakeStellar, hashAt, SPV_ID } from "./helpers.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const SIGNET_BITS = 0x1e0377ae;
const internalHex = (hash: string) => Buffer.from(internalHash(hash)).toString("hex");

describe("work from bits", () => {
  test("matches the chainwork Bitcoin Core reports for one block", () => {
    // Difficulty 1 (mainnet genesis): 0x100010001.
    expect(workFromBits(0x1d00ffff)).toBe(0x100010001n);
    // Signet genesis: chainwork 0x49d414.
    expect(workFromBits(SIGNET_BITS)).toBe(0x49d414n);
    // Regtest's highest target.
    expect(workFromBits(0x207fffff)).toBe(2n);
  });

  test("decodes small exponents and refuses targets no block can have", () => {
    expect(targetFromBits(0x02123400)).toBe(0x1234n);
    expect(() => targetFromBits(0x1d000000)).toThrow(/zero target/);
    expect(() => targetFromBits(0x1d800001)).toThrow(/negative target/);
    expect(() => targetFromBits(0xff123456)).toThrow(/above 256 bits/);
  });
});

describe("W5 work sanity", () => {
  const CP = 200_000;
  const WORK = workFromBits(SIGNET_BITS);

  /** A contract holding the checkpoint and `length` headers on branch "a" above it, each with the right work unless `wrongAt` says otherwise. */
  function chain(length: number, opts: { wrongAt?: number; tipBranch?: { from: number; to: number } } = {}) {
    const stellar = new FakeStellar();
    stellar.reads.set(`${SPV_ID}.get_checkpoint`, { block_hash: contractHash(hashAt(CP)), height: CP, bits: SIGNET_BITS, time: 1, period_start_time: 1, set_at_ledger: 1 });
    const put = (height: number, branch: string, prev: string, work: bigint) => {
      stellar.reads.set(`${SPV_ID}.get_header(${internalHex(hashAt(height, branch))})`, {
        prev: contractHash(prev),
        merkle_root: Buffer.alloc(32),
        height,
        bits: SIGNET_BITS,
        time: 1,
        period_start_time: 1,
        chainwork: work,
      });
      stellar.reads.set(`${SPV_ID}.get_canonical_hash(${height})`, contractHash(hashAt(height, branch)));
    };
    put(CP, "a", "00".repeat(32), 0n);
    let work = 0n;
    for (let h = CP + 1; h <= CP + length; h++) {
      work += h === opts.wrongAt ? WORK * 2n : WORK;
      put(h, "a", hashAt(h - 1), work);
    }
    const setTip = (height: number, branch: string) =>
      stellar.reads.set(`${SPV_ID}.get_best_tip`, { hash: contractHash(hashAt(height, branch)), height, chainwork: 1n });
    setTip(CP + length, "a");
    return { stellar, put, setTip, workAt: (h: number) => WORK * BigInt(h - CP) };
  }

  function sources(labels = ["a", "b", "c"], bitsOf: (hash: string) => number | null = () => SIGNET_BITS) {
    return labels.map((label) => {
      const s = new FakeSource(label);
      s.header = async (hash: string) => {
        const bits = bitsOf(hash);
        return bits === null ? null : { hash, height: 0, version: 0x20000000, time: 1, bits, nonce: 0, merkleRoot: "00".repeat(32), prevHash: null };
      };
      return s;
    });
  }

  async function run(stellar: FakeStellar, store: StateStore, srcs = sources(), perPoll = 50) {
    const { ctx, inconclusive } = await checkContext(stellar, srcs, NOW);
    return { findings: await workCheck({ workHeadersPerPoll: perPoll }, store).run(ctx), inconclusive };
  }

  test("headers with the work their bits imply are clean, the first one after the checkpoint included", async () => {
    const store = new StateStore(":memory:");
    expect(await run(chain(5).stellar, store)).toEqual({ findings: [], inconclusive: [] });
    expect(store.checkedHeader(hashAt(CP + 1))).toEqual({ hash: hashAt(CP + 1), height: CP + 1, failure: null });
  });

  test("a header credited with the wrong work is critical, and stays open while it is canonical", async () => {
    const store = new StateStore(":memory:");
    const { stellar } = chain(5, { wrongAt: CP + 3 });
    const { findings } = await run(stellar, store);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      key: `work:${hashAt(CP + 3)}`,
      values: { height: CP + 3, sourceBits: SIGNET_BITS, chainworkAdded: (WORK * 2n).toString(), expectedWork: WORK.toString() },
      sources: ["a", "b", "c"],
    });
    expect((await run(stellar, store)).findings).toHaveLength(1);
  });

  test("the work is judged by the sources' bits, not the contract's", async () => {
    const store = new StateStore(":memory:");
    const { findings } = await run(chain(3).stellar, store, sources(["a", "b", "c"], (h) => (h === hashAt(CP + 2) ? 0x1d00ffff : SIGNET_BITS)));
    expect(findings.map((f) => f.key)).toEqual([`work:${hashAt(CP + 2)}`]);
  });

  test("one source with other bits cannot raise it", async () => {
    const srcs = sources(["a", "b"]).concat(sources(["c"], () => 0x1d00ffff));
    expect((await run(chain(3).stellar, new StateStore(":memory:"), srcs)).findings).toEqual([]);
  });

  test("each header is checked once; a later poll checks only the new ones", async () => {
    const store = new StateStore(":memory:");
    const c = chain(5);
    await run(c.stellar, store);
    c.put(CP + 6, "a", hashAt(CP + 5), c.workAt(CP + 6));
    c.setTip(CP + 6, "a");
    let asked = 0;
    const srcs = sources(["a", "b", "c"], (h) => {
      asked++;
      expect(h).toBe(hashAt(CP + 6));
      return SIGNET_BITS;
    });
    expect((await run(c.stellar, store, srcs)).findings).toEqual([]);
    expect(asked).toBe(3);
  });

  test("a reorg is walked down to the fork, and a wrong header on the new branch is found", async () => {
    const store = new StateStore(":memory:");
    const c = chain(5);
    await run(c.stellar, store);
    // Branch "b" forks after CP + 3 and is credited too much work at its second block.
    c.put(CP + 4, "b", hashAt(CP + 3), c.workAt(CP + 4));
    c.put(CP + 5, "b", hashAt(CP + 4, "b"), c.workAt(CP + 5) + WORK);
    c.put(CP + 6, "b", hashAt(CP + 5, "b"), c.workAt(CP + 6) + WORK);
    c.setTip(CP + 6, "b");
    const { findings } = await run(c.stellar, store);
    expect(findings.map((f) => f.key)).toEqual([`work:${hashAt(CP + 5, "b")}`]);
  });

  test("a wrong header that is no longer canonical resolves", async () => {
    const store = new StateStore(":memory:");
    const c = chain(5, { wrongAt: CP + 5 });
    expect((await run(c.stellar, store)).findings).toHaveLength(1);
    c.put(CP + 5, "b", hashAt(CP + 4), c.workAt(CP + 5));
    c.setTip(CP + 5, "b");
    expect((await run(c.stellar, store)).findings).toEqual([]);
  });

  test("the first run starts at the budget; a later backlog is resumed and inconclusive until done", async () => {
    const store = new StateStore(":memory:");
    const c = chain(10);
    expect(await run(c.stellar, store, sources(), 3)).toEqual({ findings: [], inconclusive: [] });
    expect(store.checkedHeader(hashAt(CP + 7))).toBeNull();
    for (let h = CP + 11; h <= CP + 15; h++) c.put(h, "a", hashAt(h - 1), c.workAt(h));
    c.setTip(CP + 15, "a");
    const second = await run(c.stellar, store, sources(), 3);
    expect(second.inconclusive).toEqual(["more than 3 new headers: the rest are checked on the next polls"]);
    expect(store.checkedHeader(hashAt(CP + 12))).toBeNull();
    const third = await run(c.stellar, store, sources(), 3);
    expect(third).toEqual({ findings: [], inconclusive: [] });
    for (let h = CP + 11; h <= CP + 15; h++) expect(store.checkedHeader(hashAt(h))).not.toBeNull();
  });

  test("a header without a quorum is inconclusive and checked again on the next poll", async () => {
    const store = new StateStore(":memory:");
    const c = chain(3);
    const down = sources(["a", "b", "c"]).map((s, i) => {
      if (i > 0) s.header = async () => Promise.reject(new Error("down"));
      return s;
    });
    const first = await run(c.stellar, store, down);
    expect(first.inconclusive).toEqual(["no quorum on the bits of 3 header(s)"]);
    expect(await run(c.stellar, store)).toEqual({ findings: [], inconclusive: [] });
    expect(store.checkedHeader(hashAt(CP + 3))).not.toBeNull();
  });

  test("a header the sources agree does not exist is left to W3", async () => {
    const store = new StateStore(":memory:");
    expect(await run(chain(2).stellar, store, sources(["a", "b", "c"], () => null))).toEqual({ findings: [], inconclusive: [] });
  });
});
