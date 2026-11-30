import { describe, expect, test } from "bun:test";
import { clearXverseSession, loadXverseSession, saveXverseSession } from "./xverseSession";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

const session = { address: "tb1qexample", pubkey: "02".padEnd(66, "a") };

describe("xverseSession", () => {
  test("round-trips the connected account per network", () => {
    const s = memoryStorage();
    saveXverseSession(s, "signet", session);
    expect(loadXverseSession(s, "signet")).toEqual(session);
    expect(loadXverseSession(s, "mainnet")).toBeNull();
  });

  test("clears on disconnect", () => {
    const s = memoryStorage();
    saveXverseSession(s, "signet", session);
    clearXverseSession(s, "signet");
    expect(loadXverseSession(s, "signet")).toBeNull();
  });

  test("drops a corrupt or malformed entry", () => {
    const s = memoryStorage();
    s.setItem("writz:xverse:signet", "{not json");
    expect(loadXverseSession(s, "signet")).toBeNull();
    expect(s.getItem("writz:xverse:signet")).toBeNull();
    s.setItem("writz:xverse:signet", JSON.stringify({ address: "tb1q", pubkey: "zz" }));
    expect(loadXverseSession(s, "signet")).toBeNull();
  });

  test("works without storage", () => {
    expect(loadXverseSession(null, "signet")).toBeNull();
    saveXverseSession(null, "signet", session);
    clearXverseSession(null, "signet");
  });
});
