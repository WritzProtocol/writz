import { describe, expect, it, mock } from "bun:test";
import { createHash } from "crypto";
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import * as bitcoin from "bitcoinjs-lib";
import type { ChainPosition } from "@/lib/contracts/writzLend";
import type { Position } from "@/lib/position";
import {
  depositCallOf,
  discoverPositions,
  horizonDepositCalls,
  mergeChainPosition,
  nextIndex,
  txidOfRawTx,
  voutPaying,
  type DiscoverDeps,
  type HorizonInvokeOp,
} from "./discover";

const CONTRACT = "CCMSOCBVX2S645MQFFXJRHVHRWH2NY62KLOJXNDYFOJRYHIC47EO6ZZK";
const OWNER = Keypair.random().publicKey();
const OTHER = Keypair.random().publicKey();
const SCRIPT = Buffer.from("0020" + "33".repeat(32), "hex");
const OTHER_SCRIPT = Buffer.from("0020" + "44".repeat(32), "hex");
/** A transaction whose outputs pay `scripts`, in order. */
function rawTx(scripts: Buffer[]): Buffer {
  const tx = new bitcoin.Transaction();
  tx.addInput(Buffer.alloc(32, 9), 0);
  for (const script of scripts) tx.addOutput(script, 20_000);
  return tx.toBuffer();
}
const RAW_TX = rawTx([OTHER_SCRIPT, OTHER_SCRIPT, SCRIPT]);
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest();
const TXID = Buffer.from(sha256(sha256(RAW_TX))).reverse().toString("hex");

const param = (v: xdr.ScVal, type: string) => ({ type, value: v.toXDR("base64") });

/** A Horizon `invoke_host_function` record calling `fn` on `contract` with writz-lend's deposit arguments. */
function op(over: { contract?: string; fn?: string; depositor?: string; raw?: Buffer; script?: Buffer; ok?: boolean; hash?: string } = {}): HorizonInvokeOp {
  const bytes = (b: Buffer) => param(xdr.ScVal.scvBytes(b), "Bytes");
  return {
    type: "invoke_host_function",
    transaction_successful: over.ok ?? true,
    transaction_hash: over.hash ?? "f".repeat(64),
    created_at: "2026-10-20T10:00:00Z",
    parameters: [
      param(new Address(over.contract ?? CONTRACT).toScVal(), "Address"),
      param(xdr.ScVal.scvSymbol(over.fn ?? "deposit"), "Sym"),
      param(new Address(over.depositor ?? OWNER).toScVal(), "Address"),
      bytes(Buffer.alloc(32, 1)),
      param(xdr.ScVal.scvVec([xdr.ScVal.scvBytes(Buffer.alloc(32, 2))]), "Vec"),
      param(nativeToScVal(0, { type: "u32" }), "U32"),
      bytes(over.raw ?? RAW_TX),
      bytes(over.script ?? SCRIPT),
      param(nativeToScVal(300_000, { type: "u32" }), "U32"),
      bytes(Buffer.alloc(33, 4)),
      bytes(Buffer.alloc(65, 5)),
    ],
  };
}

describe("txidOfRawTx", () => {
  it("is the double SHA-256 of the transaction in explorer byte order", () => {
    expect(txidOfRawTx(RAW_TX)).toBe(TXID);
  });
});

describe("depositCallOf", () => {
  it("reads the deposit txid and the output paying the deposited script from this wallet's writz-lend deposit call", () => {
    expect(depositCallOf(op(), CONTRACT, OWNER)).toEqual({
      txid: TXID,
      vout: 2,
      stellarTxHash: "f".repeat(64),
      at: Date.parse("2026-10-20T10:00:00Z"),
    });
  });

  it("finds a deposit built with eleven arguments, the depositor at 0 and raw_tx at 4", () => {
    const base = op();
    const appended = [
      param(xdr.ScVal.scvBytes(Buffer.alloc(22, 6)), "Bytes"),
      param(xdr.ScVal.scvVec([xdr.ScVal.scvBytes(Buffer.alloc(65, 7)), xdr.ScVal.scvBytes(Buffer.alloc(65, 8))]), "Vec"),
    ];
    const eleven = { ...base, parameters: [...(base.parameters ?? []), ...appended] };
    expect(eleven.parameters).toHaveLength(2 + 11);
    expect(depositCallOf(eleven, CONTRACT, OWNER)?.txid).toBe(TXID);
    expect(depositCallOf(eleven, CONTRACT, OTHER)).toBeNull();
  });

  it("ignores failed calls, other functions, other contracts and other depositors", () => {
    expect(depositCallOf(op({ ok: false }), CONTRACT, OWNER)).toBeNull();
    expect(depositCallOf(op({ fn: "borrow" }), CONTRACT, OWNER)).toBeNull();
    expect(depositCallOf(op({ contract: "CAQBLCAPGXXCZTJDAJLY7E4PTJYGR6CY4YWH4JSJKFXYIHW3GANP6RFM" }), CONTRACT, OWNER)).toBeNull();
    expect(depositCallOf(op({ depositor: OTHER }), CONTRACT, OWNER)).toBeNull();
    expect(depositCallOf({ ...op(), type: "payment", parameters: undefined }, CONTRACT, OWNER)).toBeNull();
  });

  it("ignores a call whose transaction has no output paying its script, or is not a transaction", () => {
    expect(depositCallOf(op({ raw: rawTx([OTHER_SCRIPT]) }), CONTRACT, OWNER)).toBeNull();
    expect(depositCallOf(op({ raw: Buffer.from("0200000001" + "ab".repeat(40), "hex") }), CONTRACT, OWNER)).toBeNull();
  });
});

describe("voutPaying", () => {
  it("is the first output paying the script, the one the contract takes", () => {
    expect(voutPaying(rawTx([OTHER_SCRIPT, SCRIPT, SCRIPT]), SCRIPT)).toBe(1);
    expect(voutPaying(rawTx([OTHER_SCRIPT]), SCRIPT)).toBe(-1);
  });
});

describe("horizonDepositCalls", () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it("follows the pages of the account's operations and returns deposits oldest first", async () => {
    const newer = op({ raw: rawTx([SCRIPT]), hash: "1".repeat(64) });
    const older = op({ hash: "2".repeat(64) });
    const first = [newer, ...Array.from({ length: 199 }, () => ({ ...op(), type: "payment" }))];
    const get = mock(async (url: string) =>
      url.includes("cursor=next")
        ? json({ _embedded: { records: [older] } })
        : json({ _embedded: { records: first }, _links: { next: { href: "https://horizon.test/next?cursor=next" } } }),
    );
    const calls = await horizonDepositCalls(OWNER, { horizonUrl: "https://horizon.test", contractId: CONTRACT, get });
    expect(calls.map((c) => c.stellarTxHash)).toEqual(["2".repeat(64), "1".repeat(64)]);
    expect(get.mock.calls[0][0]).toBe(`https://horizon.test/accounts/${OWNER}/operations?order=desc&limit=200`);
  });

  it("an account Horizon has never seen has no deposits", async () => {
    const calls = await horizonDepositCalls(OWNER, {
      horizonUrl: "https://horizon.test",
      contractId: CONTRACT,
      get: async () => json({ status: 404 }, 404),
    });
    expect(calls).toEqual([]);
  });
});

const chain = (txid: string, over: Partial<ChainPosition> = {}): ChainPosition => ({
  txid,
  vout: 1,
  status: "active",
  depositor: OWNER,
  collateralSats: 5_000_000n,
  debtStroops: 0n,
  storedDebtStroops: 0n,
  timelockHeight: 300_000,
  maturityHeight: 295_680,
  userPubkey: "02" + "11".repeat(32),
  scriptPubKey: "0020" + "22".repeat(32),
  ledger: 1_000,
  ...over,
});

/** `onChain` holds each position under `txid:vout`, as the contract does. */
function deps(over: Partial<DiscoverDeps> & { onChain?: Record<string, ChainPosition | null>; local?: Position[] } = {}) {
  const saved = new Map<string, Position>((over.local ?? []).map((p) => [p.id, p]));
  const d: DiscoverDeps = {
    depositCalls: async () => [],
    readPosition: async (txid, vout) => over.onChain?.[`${txid}:${vout}`] ?? null,
    list: () => [...saved.values()],
    save: (p) => void saved.set(p.id, p),
    pending: () => null,
    ...over,
  };
  return { d, saved };
}

const txid = (n: number) => n.toString(16).padStart(2, "0").repeat(32);
const at = (n: number, vout = 1) => `${txid(n)}:${vout}`;

describe("discoverPositions", () => {
  it("rebuilds loans from the wallet's deposits, numbered in deposit order, with the chain's figures", async () => {
    const { d, saved } = deps({
      depositCalls: async () => [
        { txid: txid(1), vout: 1, stellarTxHash: "a".repeat(64), at: 1_000 },
        { txid: txid(2), vout: 1, stellarTxHash: "b".repeat(64), at: 2_000 },
      ],
      onChain: { [at(1)]: chain(txid(1), { status: "closed" }), [at(2)]: chain(txid(2), { debtStroops: 42n }) },
    });
    expect(await discoverPositions(OWNER, d)).toEqual({ found: 2, scanned: 2 });
    expect(saved.get(txid(1))).toMatchObject({ index: 0, status: "closed", vout: 1, stellarTxHash: "a".repeat(64), createdAt: 1_000 });
    expect(saved.get(txid(2))).toMatchObject({ index: 1, debtStroops: "42", btcPubkey: "02" + "11".repeat(32), timelockHeight: 300_000 });
  });

  it("skips a position another wallet deposited", async () => {
    const { d, saved } = deps({
      depositCalls: async () => [{ txid: txid(1), vout: 1, stellarTxHash: "a".repeat(64), at: 1 }],
      onChain: { [at(1)]: chain(txid(1), { depositor: OTHER }) },
    });
    expect((await discoverPositions(OWNER, d)).found).toBe(0);
    expect(saved.size).toBe(0);
  });

  it("keeps a loan's number and its release, and refreshes the rest from the chain", async () => {
    const known: Position = {
      id: txid(3),
      owner: OWNER,
      txid: txid(3),
      collateralSats: "5000000",
      debtStroops: "100",
      index: 4,
      status: "released",
      createdAt: 5,
      vout: 0,
      releaseTxid: "e".repeat(64),
    };
    const { d, saved } = deps({ local: [known], onChain: { [at(3, 0)]: chain(txid(3), { status: "closed", vout: 0 }) } });
    await discoverPositions(OWNER, d);
    expect(saved.get(txid(3))).toMatchObject({ index: 4, status: "released", debtStroops: "0", vout: 0, releaseTxid: "e".repeat(64) });
  });

  it("reads a loan at the output this device recorded, else its deposit call's, else its deposit in progress's", async () => {
    const known: Position = { id: txid(5), owner: OWNER, txid: txid(5), collateralSats: "1", debtStroops: "0", index: 0, status: "active", createdAt: 0, vout: 2 };
    const asked: [string, number][] = [];
    const { d, saved } = deps({
      local: [known],
      depositCalls: async () => [
        { txid: txid(5), vout: 8, stellarTxHash: "c".repeat(64), at: 0 },
        { txid: txid(6), vout: 3, stellarTxHash: "a".repeat(64), at: 1 },
      ],
      pending: () => ({ txid: txid(6), vout: 7, index: 1 }),
      readPosition: async (id, vout) => {
        asked.push([id, vout]);
        return chain(id, { vout });
      },
    });
    await discoverPositions(OWNER, d);
    expect(asked).toEqual([[txid(5), 2], [txid(6), 3]]);
    expect([...saved.values()].map((p) => p.vout)).toEqual([2, 3]);
  });

  it("finds a position at a higher output than another depositor's position in the same transaction", async () => {
    const { d, saved } = deps({
      depositCalls: async () => [{ txid: txid(1), vout: 3, stellarTxHash: "a".repeat(64), at: 1 }],
      onChain: { [at(1, 0)]: chain(txid(1), { vout: 0, depositor: OTHER }), [at(1, 3)]: chain(txid(1), { vout: 3 }) },
    });
    expect((await discoverPositions(OWNER, d)).found).toBe(1);
    expect(saved.get(txid(1))).toMatchObject({ owner: OWNER, vout: 3 });
  });

  it("saves the output the deposit call's script matched, not one the read answers with", async () => {
    const { d, saved } = deps({
      depositCalls: async () => [depositCallOf(op(), CONTRACT, OWNER)!],
      readPosition: async (id) => chain(id, { vout: 0 }),
    });
    await discoverPositions(OWNER, d);
    expect(saved.get(TXID)?.vout).toBe(2);
  });

  it("does not read a loan whose output nothing on this device or in its history names", async () => {
    const known: Position = { id: txid(4), owner: OWNER, txid: txid(4), collateralSats: "1", debtStroops: "0", index: 0, status: "active", createdAt: 0 };
    let reads = 0;
    const { d, saved } = deps({
      local: [known],
      readPosition: async (id) => {
        reads++;
        return chain(id);
      },
    });
    expect((await discoverPositions(OWNER, d)).found).toBe(1);
    expect(reads).toBe(0);
    expect(saved.get(txid(4))).toEqual(known);
  });

  it("does not drop a known loan when the chain read lags", async () => {
    const known: Position = { id: txid(4), owner: OWNER, txid: txid(4), collateralSats: "1", debtStroops: "0", index: 0, status: "active", createdAt: 0 };
    const { d, saved } = deps({ local: [known] });
    expect((await discoverPositions(OWNER, d)).found).toBe(1);
    expect(saved.get(txid(4))).toEqual(known);
  });

  it("gives a deposit in progress the number it reserved, and new loans the next free one", async () => {
    const { d, saved } = deps({
      depositCalls: async () => [
        { txid: txid(5), vout: 1, stellarTxHash: "a".repeat(64), at: 1 },
        { txid: txid(6), vout: 1, stellarTxHash: "b".repeat(64), at: 2 },
      ],
      onChain: { [at(5)]: chain(txid(5)), [at(6)]: chain(txid(6)) },
      pending: () => ({ txid: txid(6), vout: 1, index: 0 }),
    });
    await discoverPositions(OWNER, d);
    expect(saved.get(txid(6))?.index).toBe(0);
    expect(saved.get(txid(5))?.index).toBe(1);
  });
});

describe("helpers", () => {
  it("nextIndex fills the lowest gap", () => {
    expect(nextIndex([])).toBe(0);
    expect(nextIndex([0, 1, 3])).toBe(2);
  });

  it("a liquidation on chain overrides a local release hint", () => {
    const prior = { status: "released" } as Position;
    for (const status of ["liquidated", "liquidating"] as const) {
      expect(mergeChainPosition(chain(txid(1), { status }), prior, { owner: OWNER, vout: 1, index: 0, createdAt: 0 }).status).toBe(
        "liquidated",
      );
    }
  });

  it("a refunded liquidation makes a locally liquidated loan active again", () => {
    const prior = { status: "liquidated" } as Position;
    expect(mergeChainPosition(chain(txid(1), { status: "active" }), prior, { owner: OWNER, vout: 1, index: 0, createdAt: 0 }).status).toBe("active");
  });
});
