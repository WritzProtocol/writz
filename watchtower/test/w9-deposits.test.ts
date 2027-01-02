import { describe, expect, test } from "bun:test";
import type { Tx } from "../src/bitcoin/source.ts";
import type { EventCheckContext, Finding } from "../src/checks/types.ts";
import { DepositVerifier, depositCheck } from "../src/checks/w9-deposits.ts";
import type { LendEvent } from "../src/stellar/lend-events.ts";
import { StateStore } from "../src/state.ts";
import { internalHash } from "../src/stellar/spv.ts";
import { checkContext, contractHash, FakeSource, FakeStellar, hashAt, LEND_ID, RELAYER, SPV_ID } from "./helpers.ts";

const HEIGHT = 300_000;
const TIP = 300_010;
const TXID = "c0ffee".padEnd(64, "1");
const VOUT = 1;
const POSITION = { txid: TXID, vout: VOUT };
const SPK = "0020" + "6b".repeat(32);
const SATS = 20_000n;
const CREDIT_ISO = "2026-11-30T19:56:20.000Z";
const CREDIT_S = Date.parse(CREDIT_ISO) / 1000;
const NOW = new Date("2026-12-01T12:00:00Z");
const ONE = 10n ** 18n;
const MINUTE = 60_000;

const internalHex = (txid: string) => Buffer.from(internalHash(txid)).toString("hex");

function depositEvent(txid = TXID, opts: { ledger?: number; id?: string; vout?: number } = {}): LendEvent {
  return {
    id: opts.id ?? `ev-${txid.slice(0, 8)}`,
    contractId: LEND_ID,
    ledger: opts.ledger ?? 6_008_987,
    ledgerClosedAt: CREDIT_ISO,
    txHash: "ff".repeat(32),
    topics: ["deposit", Buffer.from(internalHash(txid))],
    value: { btc_satoshis: SATS, timelock_height: 386_000, vout: opts.vout ?? VOUT, maturity_height: 381_680 },
    inSuccessfulContractCall: true,
  };
}

function goodTx(txid = TXID): Tx {
  return {
    txid,
    outputs: [
      { index: 0, scriptPubKey: "0014" + "aa".repeat(20), valueSats: 5_000n },
      { index: 1, scriptPubKey: SPK, valueSats: SATS },
    ],
    confirmation: { blockHash: hashAt(HEIGHT), height: HEIGHT },
  };
}

/** Block at `h` is timestamped (h - HEIGHT - 2) blocks of 10 minutes from the credit time: HEIGHT + 2 at exactly the credit time. */
function source(label: string, tx: Tx | null = goodTx()) {
  const s = new FakeSource(label);
  s.tip = TIP;
  s.txs.set(TXID, tx);
  for (let h = HEIGHT; h <= TIP; h++) {
    s.hashes.set(h, hashAt(h));
    s.headers.set(hashAt(h), { hash: hashAt(h), height: h, version: 0x20000000, time: CREDIT_S + (h - HEIGHT - 2) * 600, bits: 0x1e0377ae, nonce: 0, merkleRoot: "00".repeat(32), prevHash: hashAt(h - 1) });
  }
  return s;
}

function stellarWith(opts: { minConfirmations?: number; position?: unknown; canonical?: string | null; tip?: number; debt?: bigint } = {}) {
  const stellar = new FakeStellar();
  stellar.data.set(`${LEND_ID}.${JSON.stringify(["Config"])}`, { min_confirmations: opts.minConfirmations ?? 3, max_total_borrowed: 500_000_000_000n });
  stellar.reads.set(
    `${LEND_ID}.get_position(${internalHex(TXID)}:${VOUT})`,
    opts.position !== undefined
      ? opts.position
      : {
          btc_txid: Buffer.from(internalHash(TXID)),
          btc_satoshis: SATS,
          usdc_debt: opts.debt ?? 55_000_000n,
          debt_index: ONE,
          p2wsh_script_pubkey: Buffer.from(SPK, "hex"),
          timelock_height: 386_000,
          last_update_ledger: 6_008_998,
          depositor: RELAYER,
          status: ["Active"],
          user_pubkey: Buffer.alloc(33, 2),
          collateral_vout: VOUT,
          maturity_height: 381_680,
        },
  );
  const canonical = opts.canonical === undefined ? hashAt(HEIGHT) : opts.canonical;
  stellar.reads.set(`${SPV_ID}.get_canonical_hash(${HEIGHT})`, canonical === null ? null : contractHash(canonical));
  const tip = opts.tip ?? TIP;
  stellar.reads.set(`${SPV_ID}.get_best_tip`, { hash: contractHash(hashAt(tip)), height: tip, chainwork: 1n });
  return stellar;
}

function setup(opts: { verifyPerPoll?: number; store?: StateStore } = {}) {
  const store = opts.store ?? new StateStore(":memory:");
  const check = depositCheck(new DepositVerifier(store), store, { verifyPerPoll: opts.verifyPerPoll ?? 50 });
  return { store, check };
}

async function run(check: ReturnType<typeof setup>["check"], stellar: FakeStellar, sources: FakeSource[], events: LendEvent[] = [depositEvent()], now = NOW) {
  const { ctx, inconclusive } = await checkContext(stellar, sources, now);
  const findings = await check.run({ ...ctx, lendEvents: events, spvEvents: [], lendEventsFromLedger: 6_000_000, eventsToLedger: 6_100_000 } satisfies EventCheckContext);
  return { findings, inconclusive };
}

const three = (tx?: Tx | null) => [source("a", tx), source("b", tx), source("c", tx)];

async function failureOf(stellar: FakeStellar, sources: FakeSource[]): Promise<Finding | undefined> {
  const { check } = setup();
  const { findings, inconclusive } = await run(check, stellar, sources);
  expect(inconclusive).toEqual([]);
  expect(findings.length).toBeLessThanOrEqual(1);
  return findings[0];
}

describe("W9 deposit re-verification", () => {
  test("a deposit on Bitcoin as recorded is clean, and final", async () => {
    const { check, store } = setup();
    const { findings, inconclusive } = await run(check, stellarWith(), three());
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual([]);
    expect(store.deposit(POSITION)).toMatchObject({ verdict: "clean", depositor: RELAYER, closedAtMs: Date.parse(CREDIT_ISO) });
  });

  test("a clean deposit records its block", async () => {
    const { check, store } = setup();
    await run(check, stellarWith(), three());
    expect(store.depositsInBlocks([hashAt(HEIGHT)])).toEqual([{ ...POSITION, blockHash: hashAt(HEIGHT), height: HEIGHT }]);
    expect(store.depositsInBlocks([hashAt(HEIGHT, "b")])).toEqual([]);
  });

  test("a transaction the sources agree does not exist is critical, with the debt against it in the summary", async () => {
    const f = await failureOf(stellarWith(), three(null));
    expect(f).toMatchObject({ key: `deposit:${TXID}:${VOUT}`, severity: "critical", values: { txid: TXID, failure: "transaction-missing", positionStatus: "Active" } });
    expect(f!.summary).toContain("position Active, debt 5.5 USDC");
    expect(f!.sources).toEqual(["a", "b", "c"]);
  });

  test("a transaction not in any block is critical", async () => {
    const f = await failureOf(stellarWith(), three({ ...goodTx(), confirmation: null }));
    expect(f?.values.failure).toBe("transaction-unconfirmed");
  });

  test("a block that is not bitcoin-spv's canonical block at its height is critical", async () => {
    const f = await failureOf(stellarWith({ canonical: hashAt(HEIGHT, "b") }), three());
    expect(f?.values).toMatchObject({ failure: "block-not-canonical", height: HEIGHT, blockHash: hashAt(HEIGHT), contractHash: hashAt(HEIGHT, "b") });
  });

  test("a block above the contract's tip is not canonical", async () => {
    const f = await failureOf(stellarWith({ canonical: null, tip: HEIGHT - 5 }), three());
    expect(f?.values).toMatchObject({ failure: "block-not-canonical", contractHash: null, contractTip: HEIGHT - 5 });
  });

  test("no canonical hash below the contract's tip (a pending chain switch) is inconclusive, not a finding", async () => {
    const { check, store } = setup();
    const { findings, inconclusive } = await run(check, stellarWith({ canonical: null }), three());
    expect(findings).toEqual([]);
    expect(inconclusive[0]).toContain("a chain switch is pending");
    expect(store.deposit(POSITION)?.verdict).toBe("pending");
  });

  test("no output paying the position's script is critical", async () => {
    const tx = { ...goodTx(), outputs: [{ index: 0, scriptPubKey: "0020" + "6c".repeat(32), valueSats: SATS }] };
    const f = await failureOf(stellarWith(), three(tx));
    expect(f?.values).toMatchObject({ failure: "wrong-script", scriptPubKey: SPK });
  });

  test("an output paying the script another amount is critical", async () => {
    const tx = { ...goodTx(), outputs: [goodTx().outputs[0]!, { index: 1, scriptPubKey: SPK, valueSats: SATS - 1n }] };
    const f = await failureOf(stellarWith(), three(tx));
    expect(f?.values).toMatchObject({ failure: "wrong-amount", vout: VOUT, positionSats: "20000", outputSats: "19999" });
  });

  test("the position's script and amount at another output than the position's is critical", async () => {
    const other = { scriptPubKey: "0014" + "aa".repeat(20), valueSats: 5_000n };
    const swapped = { ...goodTx(), outputs: [{ index: 0, scriptPubKey: SPK, valueSats: SATS }, { index: 1, ...other }] };
    const f = await failureOf(stellarWith(), three(swapped));
    expect(f?.severity).toBe("critical");
    expect(f?.values).toMatchObject({ failure: "wrong-script", vout: VOUT, scriptPubKey: SPK, outputScriptPubKey: other.scriptPubKey });

    const short = { ...goodTx(), outputs: [{ index: 0, scriptPubKey: SPK, valueSats: SATS }] };
    expect((await failureOf(stellarWith(), three(short)))?.values).toMatchObject({ failure: "wrong-script", outputScriptPubKey: null });
  });

  test("fewer confirmations than required when credited is critical, with a tolerance of one block", async () => {
    // min_confirmations 4: required 3, so the block at HEIGHT + 2 must predate the credit. It is timestamped at it exactly.
    expect(await failureOf(stellarWith({ minConfirmations: 4 }), three())).toBeUndefined();
    // min_confirmations 5: the block at HEIGHT + 3 came 10 minutes after the credit.
    const f = await failureOf(stellarWith({ minConfirmations: 5 }), three());
    expect(f?.values).toMatchObject({ failure: "too-few-confirmations", minConfirmations: 5, requiredConfirmations: 4, neededHeight: HEIGHT + 3, creditedAt: CREDIT_ISO });
  });

  test("a sources' chain that does not reach the needed height is too few confirmations", async () => {
    const sources = three();
    for (const s of sources) s.hashes.set(HEIGHT + 18, null);
    const f = await failureOf(stellarWith({ minConfirmations: 20 }), sources);
    expect(f?.values).toMatchObject({ failure: "too-few-confirmations", neededHeight: HEIGHT + 18, neededBlock: null });
  });

  test("with min_confirmations 1 the transaction's block is enough: no block time is read", async () => {
    const sources = three();
    for (const s of sources) s.headers.clear();
    expect(await failureOf(stellarWith({ minConfirmations: 1 }), sources)).toBeUndefined();
  });

  test("one source that disagrees with the other two raises nothing", async () => {
    const sources = [source("a"), source("b"), source("c", null)];
    expect(await failureOf(stellarWith(), sources)).toBeUndefined();
    const wrong = [source("a", { ...goodTx(), outputs: [] }), source("b"), source("c")];
    expect(await failureOf(stellarWith(), wrong)).toBeUndefined();
  });

  test("one source alone cannot raise a finding", async () => {
    const { check, store } = setup();
    const sources = [source("a", null), source("b"), source("c")];
    sources[1]!.txs.set(TXID, new Error("down"));
    sources[2]!.txs.set(TXID, new Error("down"));
    const { findings, inconclusive } = await run(check, stellarWith(), sources);
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual(["1 deposits not verified yet: no quorum on a deposit transaction"]);
    expect(store.deposit(POSITION)?.verdict).toBe("pending");
  });

  test("a deposit event without a position on writz-lend pages", async () => {
    const f = await failureOf(stellarWith({ position: null }), three());
    expect(f).toMatchObject({ severity: "page", values: { txid: TXID, failure: "position-missing" } });
  });

  test("a deposit event without a vout is refused, never recorded", async () => {
    const { check, store } = setup();
    const event = { ...depositEvent(), value: { btc_satoshis: SATS, timelock_height: 386_000 } };
    await expect(run(check, stellarWith(), three(), [event])).rejects.toThrow(/deposit event ev-c0ffee11 has no vout/);
    expect(store.deposit(POSITION)).toBeNull();
  });

  test("a position read back for another output is not taken for the deposit's", async () => {
    const { check, store } = setup();
    const stellar = stellarWith();
    stellar.reads.set(`${LEND_ID}.get_position(${internalHex(TXID)}:${VOUT})`, { ...(stellar.reads.get(`${LEND_ID}.get_position(${internalHex(TXID)}:${VOUT})`) as object), collateral_vout: 0 });
    const { findings, inconclusive } = await run(check, stellar, three());
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual(["1 deposits not verified yet: position collateral_vout is not the output asked for"]);
    expect(store.deposit(POSITION)?.verdict).toBe("pending");
  });

  test("two outputs of one transaction are two deposits, verified, failing and clearing apart", async () => {
    const { check, store } = setup();
    const second = depositEvent(TXID, { id: "ev-second", vout: 0 });
    const stellar = stellarWith();
    const key = (vout: number) => `${LEND_ID}.get_position(${internalHex(TXID)}:${vout})`;
    /** Output 0 of `goodTx` pays 5,000 sats to another script. */
    const at0 = { ...(stellar.reads.get(key(VOUT)) as object), collateral_vout: 0, p2wsh_script_pubkey: Buffer.from("0014" + "aa".repeat(20), "hex") };

    stellar.reads.set(key(0), { ...at0, btc_satoshis: 6_000n });
    const failing = await run(check, stellar, three(), [depositEvent(), second]);
    expect(failing.inconclusive).toEqual([]);
    expect(failing.findings).toMatchObject([{ key: `deposit:${TXID}:0`, severity: "critical", values: { txid: TXID, vout: 0, failure: "wrong-amount" } }]);
    expect(store.deposit(POSITION)).toMatchObject({ verdict: "clean" });

    stellar.reads.set(key(0), { ...at0, btc_satoshis: 5_000n });
    expect((await run(check, stellar, three(), [second, depositEvent()])).findings).toEqual([]);
    expect(store.deposits("clean").map((d) => d.vout)).toEqual([VOUT, 0]);
    expect(store.depositsInBlocks([hashAt(HEIGHT)]).map((d) => d.vout)).toEqual([VOUT, 0]);
  });

  test("a contract read that fails leaves the deposit pending and the run inconclusive", async () => {
    const { check, store } = setup();
    const { findings, inconclusive } = await run(check, stellarWith({ position: new Error("simulation failed") }), three());
    expect(findings).toEqual([]);
    expect(inconclusive).toEqual(["1 deposits not verified yet: simulation failed"]);
    expect(store.deposit(POSITION)?.verdict).toBe("pending");
  });

  test("a failure stays a finding on later polls without new events, and after a restart", async () => {
    const store = new StateStore(":memory:");
    const first = setup({ store });
    const sources = three(null);
    const a = await run(first.check, stellarWith(), sources);
    const b = await run(first.check, stellarWith({ debt: 100_000_000n }), sources, []);
    expect(b.findings.map((f) => f.key)).toEqual([`deposit:${TXID}:${VOUT}`]);
    // Values are stable between polls; the debt, which grows, is in the summary only, as get_position projects it.
    expect(b.findings[0]!.values).toEqual(a.findings[0]!.values);
    expect(b.findings[0]!.summary).toContain("debt 10 USDC");
    const restarted = setup({ store });
    const c = await run(restarted.check, stellarWith(), sources, []);
    expect(c.findings.map((f) => f.key)).toEqual([`deposit:${TXID}:${VOUT}`]);
  });

  test("a failure that the sources later agree is clean resolves", async () => {
    const { check, store } = setup();
    await run(check, stellarWith(), three(null));
    const { findings } = await run(check, stellarWith(), three(), []);
    expect(findings).toEqual([]);
    expect(store.deposit(POSITION)?.verdict).toBe("clean");
  });

  test("a failed deposit whose re-verification lacks a quorum stays a finding", async () => {
    const { check } = setup();
    await run(check, stellarWith(), three(null));
    const down = three();
    for (const s of down) s.txs.set(TXID, new Error("down"));
    const { findings, inconclusive } = await run(check, stellarWith(), down, []);
    expect(findings.map((f) => f.values.failure)).toEqual(["transaction-missing"]);
    expect(inconclusive).toEqual([]);
  });

  test("a replayed event is recorded once", async () => {
    const { check, store } = setup();
    await run(check, stellarWith(), three(), [depositEvent(), depositEvent()]);
    await run(check, stellarWith(), three(), [depositEvent()]);
    expect(store.deposits("clean")).toHaveLength(1);
  });

  test("verifies at most the configured number of deposits per poll; the rest wait, recorded", async () => {
    const txids = ["01", "02", "03"].map((p) => p.padEnd(64, "0"));
    const stellar = stellarWith();
    const sources = three();
    for (const txid of txids) {
      stellar.reads.set(`${LEND_ID}.get_position(${internalHex(txid)}:${VOUT})`, stellar.reads.get(`${LEND_ID}.get_position(${internalHex(TXID)}:${VOUT})`));
      for (const s of sources) s.txs.set(txid, goodTx(txid));
    }
    const { check, store } = setup({ verifyPerPoll: 2 });
    const first = await run(check, stellar, sources, txids.map((t, i) => depositEvent(t, { id: `ev${i}`, ledger: 6_000_000 + i })));
    expect(first.inconclusive).toEqual(["1 deposits not verified yet"]);
    expect(store.deposits("clean").map((d) => d.txid)).toEqual(txids.slice(0, 2));
    expect(store.deposits("pending").map((d) => d.txid)).toEqual([txids[2]!]);
    const second = await run(check, stellar, sources, []);
    expect(second.inconclusive).toEqual([]);
    expect(store.deposits("clean")).toHaveLength(3);
  });

  /** `n` deposits at their own ledgers, each with a position and a transaction on every source, built with `tx`. */
  function many(n: number, stellar: FakeStellar, sources: FakeSource[], prefix: string, tx: (txid: string) => Tx | null) {
    const txids = Array.from({ length: n }, (_, i) => `${prefix}${i.toString(16).padStart(4, "0")}`.padEnd(64, "0"));
    for (const txid of txids) {
      stellar.reads.set(`${LEND_ID}.get_position(${internalHex(txid)}:${VOUT})`, stellar.reads.get(`${LEND_ID}.get_position(${internalHex(TXID)}:${VOUT})`));
      for (const s of sources) s.txs.set(txid, tx(txid));
    }
    return txids;
  }

  test("failed deposits never starve a pending one, and are re-checked in turn with the budget left", async () => {
    const stellar = stellarWith();
    const sources = three();
    const failing = many(60, stellar, sources, "f", () => null);
    const { check, store } = setup({ verifyPerPoll: 50 });
    // Two polls record the 60 failures (the budget is 50 per poll).
    await run(check, stellar, sources, failing.map((t, i) => depositEvent(t, { id: `f${i}`, ledger: 6_000_000 + i })), new Date(NOW.getTime()));
    await run(check, stellar, sources, [], new Date(NOW.getTime() + MINUTE));
    expect(store.deposits("failed")).toHaveLength(60);

    // A new deposit arrives behind 60 failed ones: it is verified on its first poll.
    const late = many(1, stellar, sources, "e", (txid) => goodTx(txid))[0]!;
    const third = await run(check, stellar, sources, [depositEvent(late, { id: "late", ledger: 6_100_000 })], new Date(NOW.getTime() + 2 * MINUTE));
    expect(store.deposit({ txid: late, vout: VOUT })?.verdict).toBe("clean");
    expect(third.inconclusive).toEqual([]);
    // Every failure stays a finding, re-checked or not.
    expect(third.findings).toHaveLength(60);
    // The 49 re-checked with the budget left were the least recently checked: all 10 left from the first poll, then 39 more.
    const checkedAt = (t: number) => store.deposits("failed").filter((d) => d.lastCheckedMs === NOW.getTime() + t * MINUTE).length;
    expect([checkedAt(0), checkedAt(1), checkedAt(2)]).toEqual([0, 11, 49]);
    // The next poll takes the rest, oldest check first: every failure is re-checked within two polls.
    await run(check, stellar, sources, [], new Date(NOW.getTime() + 3 * MINUTE));
    expect([checkedAt(0), checkedAt(1), checkedAt(2), checkedAt(3)]).toEqual([0, 0, 10, 50]);
  });

  test("ignores events other than deposits", async () => {
    const { check, store } = setup();
    const borrow = { ...depositEvent(), id: "b1", topics: ["borrow", Buffer.from(internalHash(TXID))] };
    await run(check, stellarWith(), three(), [borrow]);
    expect(store.deposit(POSITION)).toBeNull();
  });
});
