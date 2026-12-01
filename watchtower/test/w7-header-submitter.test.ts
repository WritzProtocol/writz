import { describe, expect, test } from "bun:test";
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import type { Alert, AlertSink } from "../src/alerts/types.ts";
import { QuorumReads } from "../src/bitcoin/reads.ts";
import { loadRelayerCheck, type RelayerCheckConfig } from "../src/config.ts";
import { relayerHealthCheck, relayerHealthProbe } from "../src/checks/w7-header-submitter.ts";
import { silentLogger } from "../src/log.ts";
import { Runner } from "../src/runner.ts";
import { StateStore } from "../src/state.ts";
import { HttpHorizon } from "../src/stellar/horizon.ts";
import { LendEventFeed } from "../src/stellar/lend-events.ts";
import { SubmitterHistory, submitterTx } from "../src/stellar/submitter-history.ts";
import { checkContext, fakeFetch, FakeSource, FakeStellar, LEND_ID, RELAYER, SPV_ID } from "./helpers.ts";
import account from "./fixtures/horizon/account.json";
import ledgers from "./fixtures/horizon/ledgers.json";
import root from "./fixtures/horizon/root.json";
import recorded from "./fixtures/horizon/transactions.json";

/**
 * Recorded public testnet Horizon answers for the header relayer account
 * (fixtures/horizon/): its account, the latest ledger, and its 12 latest
 * transactions, every one a `submit_headers` call. Each test changes only
 * what its rule reads.
 */
type TxRecord = (typeof recorded._embedded.records)[number];

const NOW = Date.parse("2026-12-01T16:35:00Z");
const DAY = 86_400_000;
const CONFIG: RelayerCheckConfig = loadRelayerCheck({ WATCHTOWER_RELAYER_ACCOUNT: RELAYER, WATCHTOWER_HORIZON_URL: "https://horizon.example" });
const BASE_RESERVE = 5_000_000n;

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** A Horizon serving the recorded answers, with paging, over a list of transactions newest first. */
class RecordedHorizon {
  txs: TxRecord[] = copy(recorded._embedded.records);
  balance = account.balances[0]!.balance;
  accountExists = true;
  failTransactions = false;
  requests: string[] = [];
  readonly fetch = fakeFetch((url) => {
    const u = new URL(url);
    this.requests.push(u.pathname + u.search);
    if (u.pathname === "/") return Response.json(root);
    if (u.pathname === "/ledgers") return Response.json(ledgers);
    if (u.pathname === `/accounts/${RELAYER}`) {
      if (!this.accountExists) return Response.json({ type: "https://stellar.org/horizon-errors/not_found", status: 404 }, { status: 404 });
      const body = copy(account);
      body.balances[0]!.balance = this.balance;
      return Response.json(body);
    }
    if (u.pathname === `/accounts/${RELAYER}/transactions`) {
      if (this.failTransactions) return new Response("upstream error", { status: 500 });
      const limit = Number(u.searchParams.get("limit"));
      const cursor = u.searchParams.get("cursor");
      const token = (r: TxRecord) => BigInt(r.paging_token);
      const page =
        u.searchParams.get("order") === "desc"
          ? this.txs.filter((r) => cursor === null || token(r) < BigInt(cursor))
          : [...this.txs].reverse().filter((r) => cursor === null || token(r) > BigInt(cursor));
      return Response.json({ _embedded: { records: page.slice(0, limit) } });
    }
    return new Response("not found", { status: 404 });
  }).fetch;
  readonly horizon = new HttpHorizon("https://horizon.example", 1_000, this.fetch);
}

const spentStroops = (txs: TxRecord[]) => txs.reduce((s, t) => s + BigInt(t.fee_charged), 0n);
const xlm = (stroops: bigint) => `${stroops / 10_000_000n}.${(stroops % 10_000_000n).toString().padStart(7, "0")}`;

async function run(h: RecordedHorizon, opts: { now?: number; probe?: () => Promise<void>; check?: ReturnType<typeof relayerHealthCheck>; config?: RelayerCheckConfig } = {}) {
  const check = opts.check ?? relayerHealthCheck(opts.config ?? CONFIG, { horizon: h.horizon, healthProbe: opts.probe, networkPassphrase: Networks.TESTNET }, SPV_ID);
  const { ctx, inconclusive } = await checkContext(new FakeStellar(), [], new Date(opts.now ?? NOW));
  const findings = await check.run(ctx);
  return { findings, inconclusive, keys: findings.map((f) => f.key) };
}

describe("W7 header relayer health", () => {
  test("the recorded relayer is healthy", async () => {
    const { findings, inconclusive } = await run(new RecordedHorizon());
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual([]);
  });

  test("the recorded transactions are read as submit_headers calls with their header count", async () => {
    const h = new RecordedHorizon();
    const history = new SubmitterHistory(h.horizon, RELAYER, SPV_ID, Networks.TESTNET, 7 * DAY);
    await history.refresh(NOW);
    const txs = history.transactions();
    expect(txs).toHaveLength(12);
    expect(txs.every((t) => t.submitHeaders !== null && t.submitHeaders.headerCount >= 8 && t.successful)).toBe(true);
    expect(txs.at(-1)!.hash).toBe(recorded._embedded.records[0]!.hash);
    expect(txs.reduce((s, t) => s + t.feeStroops, 0n)).toBe(spentStroops(h.txs));
    // A call on another contract is not a submit_headers call of the watched light client.
    const other = new SubmitterHistory(h.horizon, RELAYER, LEND_ID, Networks.TESTNET, 7 * DAY);
    await other.refresh(NOW);
    expect(other.transactions().every((t) => t.submitHeaders === null)).toBe(true);
  });

  test("runway: pages under 30 days of spend, not at 30", async () => {
    const h = new RecordedHorizon();
    // The recorded history began 1 h 49 min before NOW: spend is averaged over the 1-day floor.
    const daily = spentStroops(h.txs);
    const reserve = 2n * BASE_RESERVE;
    h.balance = xlm(reserve + 30n * daily);
    expect((await run(h)).keys).toEqual([]);
    h.balance = xlm(reserve + 30n * daily - 1n);
    const { findings } = await run(h);
    expect(findings.map((f) => [f.key, f.values.runwayDays])).toEqual([["runway", 29]]);
  });

  test("runway: spend is averaged over the 7-day window once the history is longer", async () => {
    const h = new RecordedHorizon();
    // The same 12 transactions, but an older one exists: the window is the full 7 days.
    const older = copy(h.txs.at(-1)!);
    older.created_at = new Date(NOW - 8 * DAY).toISOString();
    older.paging_token = "1";
    h.txs.push(older);
    const weekly = spentStroops(h.txs.slice(0, 12));
    const reserve = 2n * BASE_RESERVE;
    h.balance = xlm(reserve + (30n * weekly) / 7n + 1n);
    expect((await run(h)).keys).toEqual([]);
    h.balance = xlm(reserve + (30n * weekly) / 7n - 1n);
    expect((await run(h)).keys).toEqual(["runway"]);
  });

  test("submit-failures: pages at 3 consecutive failed submit_headers, not at 2", async () => {
    const h = new RecordedHorizon();
    h.txs[0]!.successful = false;
    h.txs[1]!.successful = false;
    h.txs[3]!.successful = false;
    expect((await run(h)).keys).toEqual([]);
    h.txs[2]!.successful = false;
    const { findings } = await run(h);
    expect(findings.map((f) => [f.key, f.values.consecutiveFailed])).toEqual([["submit-failures", 4]]);
  });

  test("fee: pages above 10 times the median, not at it", async () => {
    const h = new RecordedHorizon();
    const others = h.txs.slice(1).map((t) => BigInt(t.fee_charged)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    // With the newest call the most expensive, the median of 12 is the mean of the 6th and 7th.
    const median = (others[5]! + others[6]!) / 2n;
    h.txs[0]!.fee_charged = String(10n * median);
    expect((await run(h)).keys).toEqual([]);
    h.txs[0]!.fee_charged = String(10n * median + 1n);
    const { findings } = await run(h);
    expect(findings[0]!.key).toBe("fee");
    expect(findings[0]!.values).toEqual({ tx: h.txs[0]!.hash, feeStroops: 10n * median + 1n, medianStroops: median, headerCount: 8 });
  });

  test("health: pages after 3 failed /health polls in a row, and a good poll resets the count", async () => {
    const h = new RecordedHorizon();
    let answer: Response | Error = new Error("connection refused");
    const probe = relayerHealthProbe("https://relayer.example/health", 1_000, fakeFetch(() => {
      if (answer instanceof Error) throw answer;
      return answer.clone();
    }).fetch);
    const check = relayerHealthCheck(CONFIG, { horizon: h.horizon, healthProbe: probe, networkPassphrase: Networks.TESTNET }, SPV_ID);
    expect((await run(h, { check })).keys).toEqual([]);
    answer = new Response("bad gateway", { status: 502 });
    expect((await run(h, { check })).keys).toEqual([]);
    answer = Response.json({ status: "degraded" });
    const third = await run(h, { check });
    expect(third.keys).toEqual(["health"]);
    expect(third.findings[0]!.summary).toContain('status is "degraded"');
    expect(third.findings[0]!.summary).not.toContain("relayer.example");
    answer = Response.json({ status: "ok", service: "writz-relayer" });
    expect((await run(h, { check })).keys).toEqual([]);
    answer = new Error("timed out");
    expect((await run(h, { check })).keys).toEqual([]);
  });

  test("missing history: an account with no transaction raises nothing", async () => {
    const h = new RecordedHorizon();
    h.txs = [];
    const { findings, inconclusive } = await run(h);
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual([]);
  });

  test("a new account is measured over its own history, at least a day", async () => {
    const h = new RecordedHorizon();
    h.txs.forEach((t, i) => (t.created_at = new Date(NOW - 2 * DAY - i * 60_000).toISOString()));
    const history = new SubmitterHistory(h.horizon, RELAYER, SPV_ID, Networks.TESTNET, 7 * DAY);
    await history.refresh(NOW);
    expect(history.coveredMs(NOW)).toBe(2 * DAY + 11 * 60_000);
    h.txs = [];
    const empty = new SubmitterHistory(h.horizon, RELAYER, SPV_ID, Networks.TESTNET, 7 * DAY);
    await empty.refresh(NOW);
    expect(empty.coveredMs(NOW)).toBe(7 * DAY);
  });

  test("later polls read only newer transactions and drop those out of the window", async () => {
    const h = new RecordedHorizon();
    const all = h.txs;
    h.txs = all.slice(2);
    const history = new SubmitterHistory(h.horizon, RELAYER, SPV_ID, Networks.TESTNET, 7 * DAY);
    await history.refresh(NOW);
    expect(history.transactions()).toHaveLength(10);
    h.txs = all;
    h.requests.length = 0;
    await history.refresh(NOW);
    expect(history.transactions().map((t) => t.hash)).toEqual(all.map((t) => t.hash).reverse());
    expect(h.requests).toEqual([`/accounts/${RELAYER}/transactions?order=asc&limit=200&include_failed=true&cursor=${all[2]!.paging_token}`]);
    // A week later every one of them is out of the window.
    await history.refresh(NOW + 7 * DAY + 1);
    expect(history.transactions()).toEqual([]);
  });

  test("an account with no transaction yet picks up its first one on a later poll", async () => {
    const h = new RecordedHorizon();
    const all = h.txs;
    h.txs = [];
    const history = new SubmitterHistory(h.horizon, RELAYER, SPV_ID, Networks.TESTNET, 7 * DAY);
    await history.refresh(NOW);
    h.txs = all;
    await history.refresh(NOW);
    expect(history.transactions()).toHaveLength(12);
    expect(history.coveredMs(NOW)).toBe(NOW - Date.parse(all.at(-1)!.created_at));
  });

  test("a Horizon error is not a W7 finding: the run is inconclusive and the watchtower pages that it is blind", async () => {
    const h = new RecordedHorizon();
    h.failTransactions = true;
    const { findings, inconclusive } = await run(h);
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual(["Horizon: Horizon /accounts/" + RELAYER + "/transactions: HTTP 500"]);

    const sent: Alert[] = [];
    const sink: AlertSink = { name: "test", send: async (a) => void sent.push(a) };
    const stellar = new FakeStellar();
    const sources = [new FakeSource("a"), new FakeSource("b"), new FakeSource("c")];
    const bitcoin = new QuorumReads(sources, "signet", 100, silentLogger);
    await bitcoin.verifyNetworks();
    const runner = new Runner(
      { network: "signet", contracts: { bitcoinSpv: SPV_ID, writzLend: LEND_ID }, blindAfterRuns: 3, realertAfterMs: 3_600_000 },
      {
        checks: [relayerHealthCheck(CONFIG, { horizon: h.horizon, networkPassphrase: Networks.TESTNET }, SPV_ID)],
        bitcoin,
        stellar,
        feed: new LendEventFeed(stellar, LEND_ID, undefined),
        store: new StateStore(":memory:"),
        sink,
        log: silentLogger,
        now: () => NOW,
      },
    );
    for (let i = 0; i < 3; i++) await runner.tick();
    expect(sent.map((a) => [a.source, a.key])).toEqual([["watchtower", "blind:W7"]]);
    expect(runner.health().checks[0]!.result).toBe("inconclusive");
  });

  test("the /health poll is still evaluated while Horizon is down", async () => {
    const h = new RecordedHorizon();
    h.failTransactions = true;
    const probe = async () => {
      throw new Error("HTTP 503");
    };
    const check = relayerHealthCheck(CONFIG, { horizon: h.horizon, healthProbe: probe, networkPassphrase: Networks.TESTNET }, SPV_ID);
    await run(h, { check });
    await run(h, { check });
    const { keys, inconclusive } = await run(h, { check });
    expect(keys).toEqual(["health"]);
    expect(inconclusive).toHaveLength(1);
  });

  test("more transactions than the page bound is inconclusive", async () => {
    const h = new RecordedHorizon();
    const template = h.txs[0]!;
    h.txs = Array.from({ length: 50 * 200 + 1 }, (_, i) => ({ ...template, paging_token: String(10_000_000 - i), created_at: new Date(NOW - i).toISOString() }));
    const { inconclusive } = await run(h);
    expect(inconclusive).toEqual(["Horizon: more than 10000 relayer transactions in the window"]);
  });

  test("a relayer account that no longer exists pages", async () => {
    const h = new RecordedHorizon();
    h.accountExists = false;
    expect((await run(h)).keys).toEqual(["account"]);
  });

  test("configured thresholds replace the defaults", async () => {
    const h = new RecordedHorizon();
    h.txs[0]!.successful = false;
    const config = { ...CONFIG, failedSubmits: 1 };
    expect((await run(h, { config })).keys).toEqual(["submit-failures"]);
  });
});

describe("submitterTx", () => {
  const relayer = Keypair.random().publicKey();
  const other = Keypair.random().publicKey();
  const envelope = (source: string, ops: ReturnType<typeof Operation.payment>[]) => {
    const builder = new TransactionBuilder(new Account(source, "1"), { fee: "100", networkPassphrase: Networks.TESTNET }).setTimeout(0);
    for (const op of ops) builder.addOperation(op);
    return builder.build().toXDR();
  };
  const horizonTx = (envelopeXdr: string, over: { successful?: boolean; feeAccount?: string } = {}) => ({
    hash: "aa".repeat(32),
    pagingToken: "5",
    createdAtMs: NOW,
    successful: over.successful ?? true,
    feeChargedStroops: 300n,
    feeAccount: over.feeAccount ?? relayer,
    envelopeXdr,
  });

  test("counts the XLM the relayer sends, not what others send or what a failed transaction would have", () => {
    const xdr = envelope(relayer, [
      Operation.payment({ destination: other, asset: Asset.native(), amount: "2.5" }),
      Operation.createAccount({ destination: Keypair.random().publicKey(), startingBalance: "1" }),
      Operation.payment({ destination: relayer, asset: Asset.native(), amount: "100", source: other }),
      Operation.payment({ destination: other, asset: new Asset("USDC", other), amount: "7" }),
    ]);
    expect(submitterTx(horizonTx(xdr), relayer, SPV_ID, Networks.TESTNET)).toMatchObject({ nativeSentStroops: 35_000_000n, feeStroops: 300n, submitHeaders: null });
    expect(submitterTx(horizonTx(xdr, { successful: false }), relayer, SPV_ID, Networks.TESTNET).nativeSentStroops).toBe(0n);
  });

  test("a fee another account paid is not the relayer's spend", () => {
    const xdr = envelope(relayer, [Operation.payment({ destination: other, asset: Asset.native(), amount: "1" })]);
    expect(submitterTx(horizonTx(xdr, { feeAccount: other }), relayer, SPV_ID, Networks.TESTNET)).toMatchObject({ feeStroops: 0n, feeChargedStroops: 300n });
  });
});
