import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Alert, AlertSink } from "../src/alerts/types.ts";
import { QuorumReads } from "../src/bitcoin/reads.ts";
import type { EventCheck, EventCheckContext } from "../src/checks/types.ts";
import { silentLogger } from "../src/log.ts";
import { Runner } from "../src/runner.ts";
import { StateStore } from "../src/state.ts";
import { LendEventFeed } from "../src/stellar/lend-events.ts";
import { endCursor, FakeSource, FakeStellar, LEND_ID, SPV_ID } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function stateFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "watchtower-"));
  dirs.push(dir);
  return path.join(dir, "state", "watchtower.sqlite");
}

/** Records the events it sees and reports one finding per event ledger. */
class LendEventCheck implements EventCheck {
  readonly readsLendEvents = true;
  readonly id = "W9" as const;
  readonly severity = "critical" as const;
  seen: string[] = [];
  async run(ctx: EventCheckContext) {
    this.seen.push(...ctx.lendEvents.map((e) => e.id));
    return [{ key: "always", summary: "ongoing", values: { v: 1 }, sources: [] }];
  }
}

/** One process lifetime: open the state file, build the runner, close on stop. */
async function boot(file: string, stellar: FakeStellar, startLedger?: number) {
  const sent: Alert[] = [];
  const sink: AlertSink = { name: "test", send: async (a) => void sent.push(a) };
  const bitcoin = new QuorumReads([new FakeSource("a"), new FakeSource("b"), new FakeSource("c")], "signet", 100, silentLogger);
  await bitcoin.verifyNetworks();
  const store = new StateStore(file);
  const check = new LendEventCheck();
  const runner = new Runner(
    { network: "signet", contracts: { bitcoinSpv: SPV_ID, writzLend: LEND_ID }, blindAfterRuns: 3, realertAfterMs: 3_600_000 },
    { checks: [check], bitcoin, stellar, feed: new LendEventFeed(stellar, LEND_ID, startLedger), store, sink, log: silentLogger },
  );
  return { runner, store, check, sent };
}

describe("restart", () => {
  test("a state file is refused for another writz-lend, and left as it was", () => {
    const file = stateFile();
    const first = new StateStore(file);
    first.claim(LEND_ID);
    first.setLendCursor({ cursor: endCursor(200), ledger: 200 }, 0);
    first.close();

    const other = new StateStore(file);
    expect(() => other.claim(SPV_ID)).toThrow(`belongs to writz-lend ${LEND_ID}`);
    other.close();

    const again = new StateStore(file);
    again.claim(LEND_ID);
    expect(again.lendCursor()?.ledger).toBe(200);
    again.close();
  });

  test("resumes from the stored cursor: no event replayed or missed, no alert repeated", async () => {
    const file = stateFile();
    const stellar = new FakeStellar();
    stellar.events = [
      { id: "e1", ledger: 120 },
      { id: "e2", ledger: 130 },
    ];

    const first = await boot(file, stellar);
    await first.runner.tick();
    expect(first.check.seen).toEqual(["e1", "e2"]);
    expect(first.sent).toHaveLength(1);
    first.store.close();

    // Events that arrive while the service is down.
    stellar.latestLedger = 220;
    stellar.events.push({ id: "e3", ledger: 210 });
    stellar.requests = [];

    const second = await boot(file, stellar);
    await second.runner.tick();
    expect(stellar.requests[0]).toMatchObject({ cursor: endCursor(200) });
    expect(second.check.seen).toEqual(["e3"]);
    expect(second.sent).toHaveLength(0);
    second.store.close();
  });

  test("a first run starts at the oldest ledger the RPC still holds", async () => {
    const stellar = new FakeStellar();
    const { runner, store } = await boot(stateFile(), stellar);
    await runner.tick();
    expect(stellar.requests[0]).toMatchObject({ startLedger: 100 });
    expect(store.eventGaps()).toEqual([]);
    store.close();
  });

  test("a start ledger before the RPC window is recorded as a gap and alerted, not skipped silently", async () => {
    const stellar = new FakeStellar();
    const { runner, store, sent } = await boot(stateFile(), stellar, 40);
    await runner.tick();
    expect(stellar.requests[0]).toMatchObject({ startLedger: 100 });
    expect(store.eventGaps()).toEqual([{ fromLedger: 40, toLedger: 99 }]);
    expect(sent.find((a) => a.source === "watchtower")).toMatchObject({ key: "lend-events-gap:40-99", severity: "page" });
    store.close();
  });

  test("a stored cursor older than the RPC window is recorded as a gap and reading resumes at the window", async () => {
    const file = stateFile();
    const stellar = new FakeStellar();
    stellar.events = [{ id: "e1", ledger: 120 }];
    const first = await boot(file, stellar);
    await first.runner.tick();
    first.store.close();

    // Down long enough for the RPC to drop the ledgers after the cursor.
    stellar.oldestLedger = 500;
    stellar.latestLedger = 600;
    stellar.events.push({ id: "e2", ledger: 550 });
    stellar.requests = [];

    const second = await boot(file, stellar);
    await second.runner.tick();
    expect(stellar.requests[0]).toMatchObject({ startLedger: 500 });
    expect(second.check.seen).toEqual(["e2"]);
    expect(second.store.eventGaps()).toEqual([{ fromLedger: 201, toLedger: 499 }]);
    second.store.close();
  });
});
