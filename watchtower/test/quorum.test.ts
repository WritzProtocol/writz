import { describe, expect, test } from "bun:test";
import { canonicalKey, decide, quorumRead, type Vote } from "../src/bitcoin/quorum.ts";
import type { Outspend } from "../src/bitcoin/source.ts";
import { FakeSource } from "./helpers.ts";

const up = <T>(label: string, value: T): Vote<T> => ({ label, ok: true, value });
const down = (label: string): Vote<never> => ({ label, ok: false, error: "timed out" });

describe("decide", () => {
  test("three agreeing sources give the value", () => {
    const r = decide([up("a", "h1"), up("b", "h1"), up("c", "h1")], 3);
    expect(r).toEqual({ ok: true, value: "h1", agreeing: ["a", "b", "c"], dissenting: [], unavailable: [] });
  });

  test("two against one gives the majority value and reports the dissenter", () => {
    const r = decide([up("a", "h1"), up("b", "h2"), up("c", "h1")], 3);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toBe("h1");
    expect(r.agreeing).toEqual(["a", "c"]);
    expect(r.dissenting).toEqual([{ label: "b", value: "h2" }]);
  });

  test("three different answers give no value", () => {
    const r = decide([up("a", "h1"), up("b", "h2"), up("c", "h3")], 3);
    expect(r.ok).toBe(false);
  });

  test("one source down: the two that agree still decide", () => {
    const r = decide([up("a", "h1"), down("b"), up("c", "h1")], 3);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toBe("h1");
    expect(r.unavailable).toEqual([{ label: "b", error: "timed out" }]);
  });

  test("one source down and the other two disagreeing give no value", () => {
    expect(decide([up("a", "h1"), down("b"), up("c", "h2")], 3).ok).toBe(false);
  });

  test("a single answering source never decides alone", () => {
    expect(decide([up("a", "h1"), down("b"), down("c")], 3).ok).toBe(false);
  });

  test("the majority is of the configured sources, not of those that answered", () => {
    // 2 of 4 is not a majority, even with the other two down.
    expect(decide([up("a", "h1"), up("b", "h1"), down("c"), down("d")], 4).ok).toBe(false);
    expect(decide([up("a", "h1"), up("b", "h1"), up("c", "h2"), up("d", "h2")], 4).ok).toBe(false);
    expect(decide([up("a", 1), up("b", 1), up("c", 1), down("d"), down("e")], 5).ok).toBe(true);
  });

  test("not found (null) is a value like any other", () => {
    const r = decide([up("a", null), up("b", null), up("c", "tx")], 3);
    expect(r.ok && r.value).toBe(null);
  });

  test("a projection decides on the projected field only", () => {
    const votes: Vote<Outspend>[] = [
      up("a", { status: "spent-confirmed", spendingTxid: "t1", spendingHeight: 5 }),
      up("b", { status: "spent-confirmed", spendingTxid: null, spendingHeight: null }),
      up("c", { status: "unspent", spendingTxid: null, spendingHeight: null }),
    ];
    const r = decide(votes, 3, (v) => v.status);
    expect(r.ok && r.value.status).toBe("spent-confirmed");
    expect(decide(votes, 3).ok).toBe(false);
  });

  test("refuses a vote count that differs from the configured count", () => {
    expect(() => decide([up("a", 1)], 3)).toThrow();
  });
});

describe("canonicalKey", () => {
  test("ignores key order and keeps bigints distinct from numbers", () => {
    expect(canonicalKey({ a: 1, b: { y: 2n, x: [1, 2] } })).toBe(canonicalKey({ b: { x: [1, 2], y: 2n }, a: 1 }));
    expect(canonicalKey({ v: 2n })).not.toBe(canonicalKey({ v: 2 }));
    expect(canonicalKey({ v: 2n })).not.toBe(canonicalKey({ v: "2" }));
  });
});

describe("quorumRead", () => {
  test("a source that throws or hangs is unavailable", async () => {
    const a = new FakeSource("a");
    const b = new FakeSource("b");
    const c = new FakeSource("c");
    a.tip = 10;
    b.tip = () => new Promise<number>(() => {});
    c.tip = 10;
    const r = await quorumRead([a, b, c], (s) => s.tipHeight(), { timeoutMs: 20 });
    expect(r.ok && r.value).toBe(10);
    expect(r.ok && r.unavailable.map((u) => u.label)).toEqual(["b"]);
  });

  test("with every source failing there is no value", async () => {
    const sources = [new FakeSource("a"), new FakeSource("b"), new FakeSource("c")];
    const r = await quorumRead(sources, (s) => s.tipHeight().then(() => Promise.reject(new Error("x"))), { timeoutMs: 20 });
    expect(r.ok).toBe(false);
  });
});
