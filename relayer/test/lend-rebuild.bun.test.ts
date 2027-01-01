import { describe, expect, mock, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { Client as WritzLendClient } from "writz-lend";
import { assertDataDirFree, claimDataDir } from "../src/data-lock";
import type { LendEventsCycleDeps } from "../src/lend-events/poller";
import { openLendEventStore, type LendEventRow } from "../src/lend-events/store";
import { RebuildMismatch, rebuildLendState, type RebuildServer } from "../src/lend-rebuild/rebuild";
import { outpointKey, replay } from "../src/lend-rebuild/replay";
import { totalScaledSupplyOf } from "../src/lend-rebuild/protocol-state";
import { verifyAgainstChain, type LendChainReader } from "../src/lend-rebuild/verify";
import { openReleaseStore } from "../src/repay-watcher/release-store";

const CONTRACT = "CCONTRACT";
const DEPLOY = 1_000;
const T1 = "11".repeat(32);
const T2 = "22".repeat(32);
const T3 = "33".repeat(32);
const LENDER = "GLENDER";
const cursorN = (n: number) => `00193273${String(n).padStart(11, "0")}-0000000000`;

let nextId = 0;
const row = (name: string, subject: string, data: object = {}): LendEventRow => ({
  id: `e${String(++nextId).padStart(6, "0")}`, contractId: CONTRACT, ledger: 2_000 + nextId, txHash: `h${nextId}`,
  name, subject, data: JSON.stringify(data), rawXdr: "{}",
});
const VOUT = 1;
const V = { vout: VOUT };
const at = (txid: string, vout = VOUT) => ({ txid, vout });
/** A clean history: one open loan, one repaid, one liquidated, one lender. */
const history = () => [
  row("supply", LENDER, { scaled_amount: "1000" }),
  row("withdraw", LENDER, { scaled_amount: "300" }),
  row("deposit", T1, V), row("borrow", T1, V),
  row("deposit", T2, V), row("borrow", T2, V), row("repay_full", T2, V),
  row("deposit", T3, V), row("liquidate", T3, V),
];
const honestChain = (over: Partial<LendChainReader> = {}): LendChainReader => ({
  positionStatus: async ({ txid, vout }) =>
    (vout === VOUT ? { [T1]: "Active", [T2]: "Closed", [T3]: "Liquidated" }[txid] : undefined) ?? null,
  scaledSupply: async () => 700n,
  totalScaledSupply: async () => 700n,
  hasRelease: async () => true,
  escrowStatus: async () => null,
  rungCosigned: async () => false,
  ...over,
});

/** Serves `events` on the first page, then empty pages from `later`. */
function serverWith(events: LendEventRow[], later: LendEventRow[][] = []): RebuildServer {
  const queue = [events, [], ...later.flatMap((page) => [page, []])];
  let call = 0;
  return {
    ledgerRange: async () => ({ oldest: 500, latest: 1_000_000 }),
    getEvents: mock(async () => {
      call++;
      return { events: queue.shift() ?? [], cursor: cursorN(call) };
    }),
  };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rebuild-"));
  return { dir, archivePath: path.join(dir, "lend-events.db"), watcherPath: path.join(dir, "watcher.db") };
}
const run = (server: RebuildServer, chain: LendChainReader, s: ReturnType<typeof setup>, dryRun = false) =>
  rebuildLendState({
    server, chain, contractId: CONTRACT, deployLedger: DEPLOY, archivePath: s.archivePath,
    openReleases: () => openReleaseStore(s.watcherPath),
    decodeEvent: ((e: LendEventRow) => e) as unknown as LendEventsCycleDeps["decodeEvent"],
    dryRun,
  });
const noTemp = (dir: string) => expect(fs.readdirSync(dir).filter((f) => f.includes(".rebuild-"))).toEqual([]);

describe("replay", () => {
  test("derives statuses, scaled balances and repayments", () => {
    const state = replay(history());
    expect(state.positions.get(outpointKey(at(T1)))).toEqual({ ...at(T1), status: "Active" });
    expect(state.positions.get(outpointKey(at(T2)))).toEqual({ ...at(T2), status: "Closed" });
    expect(state.positions.get(outpointKey(at(T3)))).toEqual({ ...at(T3), status: "Liquidated" });
    expect(state.positions.size).toBe(3);
    expect(state.scaledBySupplier.get(LENDER)).toBe(700n);
    expect(state.totalScaled).toBe(700n);
    expect(state.repaidInFull).toEqual([at(T2)]);
  });

  test("a written-off position replays as Defaulted, owed no release", () => {
    const state = replay([row("deposit", T1, V), row("borrow", T1, V), row("written_off", T1, V)]);
    expect(state.positions.get(outpointKey(at(T1)))?.status).toBe("Defaulted");
    expect(state.repaidInFull).toEqual([]);
  });

  test("two outputs of one transaction replay as two positions", () => {
    const state = replay([
      row("deposit", T1, { vout: 0 }), row("deposit", T1, { vout: 3 }),
      row("repay_full", T1, { vout: 3 }),
    ]);
    expect([...state.positions.values()]).toEqual([
      { ...at(T1, 0), status: "Active" },
      { ...at(T1, 3), status: "Closed" },
    ]);
    expect(state.repaidInFull).toEqual([at(T1, 3)]);
  });

  test("a position event with no output index throws", () => {
    expect(() => replay([row("deposit", T1)])).toThrow("has no vout");
    expect(() => replay([row("deposit", T1, V), row("repay_full", T1)])).toThrow("has no vout");
  });

  test("a supply event with no scaled amount throws", () => {
    expect(() => replay([row("supply", LENDER)])).toThrow("scaled_amount");
  });
});

describe("a liquidation settled by proof", () => {
  const P = `${T1}:0`;
  const at0 = { vout: 0 };
  const opened = () => [
    row("supply", LENDER, { scaled_amount: "700" }),
    row("deposit", T1, at0), row("borrow", T1, at0),
    row("liquidation_opened", T1, { ...at0, rung: 2 }),
  ];
  const cosigned = () => [...opened(), row("rung_cosigned", T1, { ...at0, rung: 2 })];
  const settled = () => [...cosigned(), row("liquidation_settled", T1, at0)];
  const refunded = () => [...opened(), row("liquidation_refunded", T1, at0)];
  const check = (rows: LendEventRow[], chain: Partial<LendChainReader>) => verifyAgainstChain(replay(rows), honestChain(chain));

  test("in liquidation: Liquidating with an open escrow", () => {
    const state = replay(cosigned());
    expect(state.positions.get(P)?.status).toBe("Liquidating");
    expect([...state.openEscrows]).toEqual([P]);
    expect(state.cosignedRungs.get(P)).toBe(2);
    expect(state.conflicts).toEqual([]);
  });

  test("settled: Liquidated, the escrow closed and lender balances untouched", () => {
    const state = replay(settled());
    expect(state.positions.get(P)?.status).toBe("Liquidated");
    expect(state.openEscrows.size).toBe(0);
    expect(state.scaledBySupplier).toEqual(replay(opened()).scaledBySupplier);
    expect(state.totalScaled).toBe(700n);
  });

  test("refunded: Active again, and it can be liquidated once more", () => {
    const state = replay(refunded());
    expect(state.positions.get(P)?.status).toBe("Active");
    expect(state.openEscrows.size).toBe(0);
    expect(replay([...refunded(), row("liquidation_opened", T1, { ...at0, rung: 3 })]).positions.get(P)?.status).toBe("Liquidating");
  });

  test("the chain agreeing on every step is no mismatch", async () => {
    const chain = (status: string, escrow: string, signed: boolean) => ({
      positionStatus: async () => status, escrowStatus: async () => escrow, rungCosigned: async () => signed,
    });
    expect((await check(opened(), chain("Liquidating", "Open", false))).mismatch).toBeNull();
    expect((await check(cosigned(), chain("Liquidating", "Open", true))).mismatch).toBeNull();
    expect((await check(settled(), chain("Liquidated", "Settled", true))).mismatch).toBeNull();
    expect((await check(refunded(), chain("Active", "Refunded", false))).mismatch).toBeNull();
  });

  test("a mismatched escrow or co-signature is reported", async () => {
    const base = { positionStatus: async () => "Liquidating" };
    expect((await check(opened(), { ...base, escrowStatus: async () => "Settled" })).mismatch).toContain("replay says Open, chain says Settled");
    expect((await check(opened(), base)).mismatch).toContain("no escrow");
    const open = { ...base, escrowStatus: async () => "Open" };
    expect((await check(cosigned(), { ...open, rungCosigned: async () => false })).mismatch).toContain("replay says co-signed");
    expect((await check(opened(), { ...open, rungCosigned: async () => true })).mismatch).toContain("chain says co-signed");
  });

  test("a position both repaid in full and co-signed is a conflict", async () => {
    const rows = [...refunded(), row("rung_cosigned", T1, { ...at0, rung: 2 }), row("repay_full", T1, at0)];
    expect(replay(rows).conflicts).toEqual([at(T1, 0)]);
    const agrees = { positionStatus: async () => "Closed", rungCosigned: async () => true };
    expect((await check(rows, agrees)).mismatch).toContain("both repaid in full and co-signed");
  });

  test("a co-signed output does not conflict with a repaid one of the same transaction", () => {
    const rows = [...settled(), row("deposit", T1, { vout: 1 }), row("repay_full", T1, { vout: 1 })];
    const state = replay(rows);
    expect(state.conflicts).toEqual([]);
    expect([...state.positions.values()].map((p) => p.status)).toEqual(["Liquidated", "Closed"]);
  });

  test("a co-signature with no rung throws", () => {
    expect(() => replay([...opened(), row("rung_cosigned", T1, at0)])).toThrow("has no rung");
  });
});

describe("rebuildLendState", () => {
  test("a clean replay swaps the archive in and sets the watcher cursor", async () => {
    const s = setup();
    const report = await run(serverWith(history()), honestChain(), s);
    expect(report).toMatchObject({ events: 9, positions: 3, suppliers: 1, totalScaled: 700n, repaidInFull: 1, swapped: true });
    expect(openLendEventStore(s.archivePath).list(CONTRACT)).toHaveLength(9);
    expect(openReleaseStore(s.watcherPath).readCursor(CONTRACT)).not.toBeNull();
    noTemp(s.dir);
  });

  test("a missing release is reported and queued", async () => {
    const s = setup();
    const report = await run(serverWith(history()), honestChain({ hasRelease: async () => false }), s);
    expect(report.missingReleases).toEqual([at(T2)]);
    expect(openReleaseStore(s.watcherPath).due(CONTRACT, Date.now()).map((r) => [r.txid, r.vout])).toEqual([[T2, VOUT]]);
  });

  test("the chain is asked for the outpoint the events name", async () => {
    const asked: unknown[] = [];
    const chain = honestChain({
      hasRelease: async (position) => {
        asked.push(position);
        return true;
      },
    });
    await run(serverWith(history()), chain, setup());
    expect(asked).toEqual([at(T2)]);
  });

  test("every repaid output of one transaction is queued in one run", async () => {
    const s = setup();
    const events = [
      row("deposit", T1, { vout: 0 }), row("deposit", T1, { vout: 1 }), row("deposit", T1, { vout: 2 }),
      row("repay_full", T1, { vout: 0 }), row("repay_full", T1, { vout: 2 }),
    ];
    const chain = honestChain({
      positionStatus: async ({ vout }) => (vout === 1 ? "Active" : "Closed"),
      scaledSupply: async () => 0n,
      totalScaledSupply: async () => 0n,
      hasRelease: async () => false,
    });
    const report = await run(serverWith(events), chain, s);
    expect(report.missingReleases).toEqual([at(T1, 0), at(T1, 2)]);
    expect(openReleaseStore(s.watcherPath).due(CONTRACT, Date.now()).map((r) => [r.txid, r.vout])).toEqual([[T1, 0], [T1, 2]]);
  });

  test("--dry-run reports and changes nothing", async () => {
    const s = setup();
    const report = await run(serverWith(history()), honestChain({ hasRelease: async () => false }), s, true);
    expect(report).toMatchObject({ swapped: false, missingReleases: [at(T2)] });
    expect(fs.existsSync(s.archivePath)).toBe(false);
    expect(fs.existsSync(s.watcherPath)).toBe(false);
    noTemp(s.dir);
  });

  const failing: [string, () => LendEventRow[], Partial<LendChainReader>, string][] = [
    ["a status mismatch", history, { positionStatus: async () => "Active" }, "replay says Closed"],
    ["a position the chain does not have", history, { positionStatus: async () => null }, "no position"],
    ["a supplier mismatch", history, { scaledSupply: async () => 701n }, "scaled"],
    ["a total mismatch", history, { totalScaledSupply: async () => 701n }, "total scaled supply"],
  ];
  for (const [name, events, chain, message] of failing) {
    test(`${name} fails and leaves the live data alone`, async () => {
      const s = setup();
      const live = openLendEventStore(s.archivePath);
      live.commit(CONTRACT, [row("supply", "GOLD", { scaled_amount: "5" })], cursorN(99));
      live.close();
      const liveBytes = fs.readFileSync(s.archivePath);
      const failure = await run(serverWith(events()), honestChain(chain), s).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(RebuildMismatch);
      expect((failure as Error).message).toContain(message);
      expect(fs.readFileSync(s.archivePath).equals(liveBytes)).toBe(true);
      expect(fs.existsSync(s.watcherPath)).toBe(false);
      noTemp(s.dir);
    });
  }

  test("a tampered source is rejected by the chain", async () => {
    const s = setup();
    const events = history();
    events[0] = { ...events[0]!, data: JSON.stringify({ scaled_amount: "9999" }) };
    await expect(run(serverWith(events), honestChain(), s)).rejects.toBeInstanceOf(RebuildMismatch);
    expect(fs.existsSync(s.archivePath)).toBe(false);
  });

  test("an event arriving during the checks verifies again against the newer state", async () => {
    const s = setup();
    let verified = 0;
    const chain = honestChain({
      totalScaledSupply: async () => (++verified === 1 ? 700n : 750n),
      scaledSupply: async () => (verified === 0 ? 700n : 750n),
    });
    const late = [row("supply", LENDER, { scaled_amount: "50" })];
    const report = await run(serverWith(history(), [late]), chain, s);
    expect(report.events).toBe(10);
    expect(report.totalScaled).toBe(750n);
  });

  test("a deployment ledger outside retention fails with a clear message", async () => {
    const s = setup();
    const server = { ...serverWith([]), ledgerRange: async () => ({ oldest: DEPLOY + 1, latest: 1_000_000 }) };
    await expect(run(server, honestChain(), s)).rejects.toThrow("outside RPC retention");
    expect(server.getEvents).not.toHaveBeenCalled();
    noTemp(s.dir);
  });

  test("an interrupted run leaves nothing behind and can run again", async () => {
    const s = setup();
    let calls = 0;
    const flaky: RebuildServer = {
      ledgerRange: async () => ({ oldest: 500, latest: 1_000_000 }),
      getEvents: async () => {
        if (++calls === 2) throw new Error("rpc went away");
        return { events: calls === 1 ? history().slice(0, 2) : [], cursor: cursorN(calls) };
      },
    };
    await expect(run(flaky, honestChain(), s)).rejects.toThrow("rpc went away");
    expect(fs.existsSync(s.archivePath)).toBe(false);
    noTemp(s.dir);
    expect((await run(serverWith(history()), honestChain(), s)).swapped).toBe(true);
  });

  test("a rebuild over an existing archive replaces it, with pending releases kept", async () => {
    const s = setup();
    const live = openLendEventStore(s.archivePath);
    live.commit(CONTRACT, [row("supply", "GOLD", { scaled_amount: "5" })], cursorN(99));
    live.close();
    openReleaseStore(s.watcherPath).recordBatch(CONTRACT, [at(T1)], cursorN(99), 1);
    await run(serverWith(history()), honestChain({ hasRelease: async () => false }), s);
    expect(openLendEventStore(s.archivePath).list(CONTRACT)).toHaveLength(9);
    expect(openReleaseStore(s.watcherPath).summary(CONTRACT).pending).toBe(2);
  });
});

describe("data dir lock", () => {
  const dirWith = (lock: object) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lock-"));
    fs.writeFileSync(path.join(dir, "relayer.lock"), JSON.stringify(lock));
    return dir;
  };

  test("refuses while another live process on this host holds the directory", () => {
    expect(() => assertDataDirFree(dirWith({ host: os.hostname(), pid: process.ppid }))).toThrow("Stop it first");
  });

  test("ignores a marker from another host, a dead process, or itself", () => {
    expect(() => assertDataDirFree(dirWith({ host: "another-container", pid: process.ppid }))).not.toThrow();
    expect(() => assertDataDirFree(dirWith({ host: os.hostname(), pid: 2 ** 22 + 1 }))).not.toThrow();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lock-"));
    claimDataDir(dir);
    expect(() => assertDataDirFree(dir)).not.toThrow();
  });

  test("a directory with no marker is free", () => {
    expect(() => assertDataDirFree(fs.mkdtempSync(path.join(os.tmpdir(), "lock-")))).not.toThrow();
  });
});

describe("total scaled supply", () => {
  const retvalOf = (fields: Record<string, bigint>) => {
    const type = Object.fromEntries(Object.keys(fields).map((k) => [k, ["symbol", "i128"]]));
    return xdr.ScVal.fromXDR(nativeToScVal(fields, { type }).toXDR("base64"), "base64");
  };
  const older = { borrow_index: 1n, index_ledger: 2n, last_keeper_heartbeat: 3n, reserve_usdc: 4n, supply_index: 5n, total_borrowed: 6n, total_scaled_supply: 700n };
  const newer = { borrow_index: 1n, index_ledger: 2n, recovery_index: 3n, reserve_usdc: 4n, supply_index: 5n, total_borrowed: 6n, total_pending_liquidation: 7n, total_scaled_supply: 700n, unabsorbed_loss: 8n };

  test("is read by name from a contract with and without the newer fields", () => {
    expect(totalScaledSupplyOf(retvalOf(older))).toBe(700n);
    expect(totalScaledSupplyOf(retvalOf(newer))).toBe(700n);
  });

  test("the generated decoder misreads the older struct", () => {
    const client = new WritzLendClient({ contractId: "CCMSOCBVX2S645MQFFXJRHVHRWH2NY62KLOJXNDYFOJRYHIC47EO6ZZK", networkPassphrase: "test", rpcUrl: "https://rpc.example" });
    expect(client.spec.funcResToNative("get_protocol_state", retvalOf(older).toXDR("base64")).total_scaled_supply).not.toBe(700n);
  });

  test("is an error when the contract returns none", () => {
    const { total_scaled_supply: _, ...rest } = newer;
    expect(() => totalScaledSupplyOf(retvalOf(rest))).toThrow("no total_scaled_supply");
    expect(() => totalScaledSupplyOf(xdr.ScVal.scvVoid())).toThrow("no total_scaled_supply");
  });
});
