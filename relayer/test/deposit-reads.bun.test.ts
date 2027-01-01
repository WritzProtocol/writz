import { describe, expect, it } from "bun:test";
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  POSITION_PROBE_OUTPUTS,
  decodeDepositTxid,
  POSITION_EVENT_KINDS,
  PositionEventIndex,
  positionEventsFilters,
  positionExists,
  positionFactsOf,
  readMinConfirmations,
  readPositionFacts,
  type DepositEventFilter,
} from "../src/lend/deposit-reads";
import { cursorForLedger } from "../src/rpc-cursor";

// The writz-lend testnet deployment; only its address encoding matters here.
const LEND = "CCMSOCBVX2S645MQFFXJRHVHRWH2NY62KLOJXNDYFOJRYHIC47EO6ZZK";
const TXID_INTERNAL = "6e8b2b7c864669f8d564ad3af9a50e80e4844837c7fe970f215f9f3e274db7b7";

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const bytes = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex, "hex"));

/** A server that answers getLedgerEntries from a map keyed by the XDR of the ledger key. */
function ledger(entries: Map<string, xdr.ScVal>) {
  const requested: string[] = [];
  return {
    requested,
    /** Answers in the opposite order to the request, as an RPC may. */
    reversed: false,
    async getLedgerEntries(...keys: unknown[]) {
      const out = [];
      for (const k of keys as xdr.LedgerKey[]) {
        const data = k.contractData();
        requested.push(data.key().toXDR("base64"));
        expect(Address.fromScAddress(data.contract()).toString()).toBe(LEND);
        expect(data.durability().name).toBe("persistent");
        const val = entries.get(data.key().toXDR("base64"));
        if (!val) continue;
        out.push({
          val: xdr.LedgerEntryData.contractData(
            new xdr.ContractDataEntry({
              ext: new xdr.ExtensionPoint(0),
              contract: data.contract(),
              key: data.key(),
              durability: data.durability(),
              val,
            }),
          ),
        });
      }
      return { entries: this.reversed ? out.reverse() : out };
    },
  };
}

describe("decodeDepositTxid", () => {
  it("reads the txid topic of a writz-lend deposit event, in internal byte order", () => {
    expect(decodeDepositTxid([sym("deposit"), bytes(TXID_INTERNAL)])).toBe(TXID_INTERNAL);
  });

  it("ignores other events and other shapes", () => {
    expect(decodeDepositTxid([sym("borrow"), bytes(TXID_INTERNAL)])).toBeUndefined();
    expect(decodeDepositTxid([sym("deposit")])).toBeUndefined();
    expect(decodeDepositTxid([sym("deposit"), bytes("abcd")])).toBeUndefined();
  });
});

describe("position event index", () => {
  const KEEPER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  const RUNG = "0f".repeat(32);
  const keeper = Address.fromString(KEEPER).toScVal();
  const map = (fields: Record<string, xdr.ScVal>) =>
    xdr.ScVal.scvMap(Object.entries(fields).map(([k, val]) => new xdr.ScMapEntry({ key: sym(k), val })));
  const u32 = (n: number) => nativeToScVal(n, { type: "u32" });
  const event = (kind: string, ledger: number, extra: xdr.ScVal[], data: Record<string, xdr.ScVal>) => ({
    topic: [sym(kind), bytes(TXID_INTERNAL), ...extra], value: map(data), txHash: `h${ledger}`, ledger, ledgerClosedAt: `t${ledger}`,
  });
  /** RPC's rule: a pattern matches events with the same number of topics. */
  const matches = (filters: DepositEventFilter[], topic: xdr.ScVal[]) =>
    filters.some((f) => f.topics.some((p) => p.length === topic.length && p.every((t, i) => t === "*" || t === topic[i]!.toXDR("base64"))));

  it("covers every kind within RPC's five patterns per filter", () => {
    const filters = positionEventsFilters(LEND);
    expect(filters).toHaveLength(2);
    for (const f of filters) expect(f.topics.length).toBeLessThanOrEqual(5);
    expect(filters.flatMap((f) => f.topics.map((t) => t[0]))).toEqual(POSITION_EVENT_KINDS.map((k) => sym(k).toXDR("base64")));
  });

  it("sends two filters and returns the liquidation events in ledger order", async () => {
    const events = [
      event("deposit", 10, [], {}),
      event("liquidation_opened", 11, [keeper], { deadline_height: u32(900), rung: u32(2), rung_txid: bytes(RUNG) }),
      event("rung_cosigned", 12, [], { rung: u32(2), rung_txid: bytes(RUNG) }),
      event("liquidation_settled", 13, [], { rung_txid: bytes(RUNG) }),
      event("liquidation_refunded", 14, [keeper], {}),
    ];
    const requests: { filters: DepositEventFilter[] }[] = [];
    const index = new PositionEventIndex({
      contractId: LEND,
      freshForMs: 1_000,
      server: {
        getHealth: async () => ({ oldestLedger: 1, latestLedger: 20 }),
        getEvents: async (request) => {
          requests.push(request);
          return { events: events.filter((e) => matches(request.filters, e.topic)), cursor: cursorForLedger(20), latestLedger: 20 };
        },
      },
    });
    const history = await index.history(TXID_INTERNAL);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.filters).toHaveLength(2);
    expect(history.map(({ kind, account, rung, rungTxid, deadlineHeight }) => ({ kind, account, rung, rungTxid, deadlineHeight }))).toEqual([
      { kind: "deposit", account: undefined, rung: undefined, rungTxid: undefined, deadlineHeight: undefined },
      { kind: "liquidation_opened", account: KEEPER, rung: 2, rungTxid: RUNG, deadlineHeight: 900 },
      { kind: "rung_cosigned", account: undefined, rung: 2, rungTxid: RUNG, deadlineHeight: undefined },
      { kind: "liquidation_settled", account: undefined, rung: undefined, rungTxid: RUNG, deadlineHeight: undefined },
      { kind: "liquidation_refunded", account: KEEPER, rung: undefined, rungTxid: undefined, deadlineHeight: undefined },
    ]);
  });
});

describe("positionFactsOf", () => {
  it("reads a position in liquidation", () => {
    expect(positionFactsOf({ depositor: "G", status: ["Liquidating"], usdc_debt: 5n })).toEqual({ depositor: "G", status: "liquidating", debtStroops: 5n });
  });
});

describe("writz-lend storage reads", () => {
  const configKey = xdr.ScVal.scvVec([sym("Config")]).toXDR("base64");
  const positionKey = (vout: number, txid = TXID_INTERNAL) =>
    xdr.ScVal.scvVec([
      sym("Position"),
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: sym("txid"), val: bytes(txid) }),
        new xdr.ScMapEntry({ key: sym("vout"), val: xdr.ScVal.scvU32(vout) }),
      ]),
    ]).toXDR("base64");
  const position = (vout: number, depositor: string) =>
    nativeToScVal(
      { collateral_vout: vout, depositor, status: [sym("Active")], usdc_debt: 0n },
      { type: { collateral_vout: ["symbol", "u32"], depositor: ["symbol", "string"], status: ["symbol", null], usdc_debt: ["symbol", "i128"] } },
    );

  it("reads min_confirmations from Config", async () => {
    const config = nativeToScVal(
      { min_confirmations: 1, min_deposit_satoshis: 5000n },
      { type: { min_confirmations: ["symbol", "u32"], min_deposit_satoshis: ["symbol", "u64"] } },
    );
    const server = ledger(new Map([[configKey, config]]));
    expect(await readMinConfirmations(server, LEND)).toBe(1);
  });

  it("refuses a missing Config rather than inventing a minimum", async () => {
    await expect(readMinConfirmations(ledger(new Map()), LEND)).rejects.toThrow("min_confirmations");
  });

  it("finds a Position by its internal-order txid, at any of the outputs one request can ask for", async () => {
    const last = POSITION_PROBE_OUTPUTS - 1;
    const server = ledger(new Map([[positionKey(last), position(last, "a")]]));
    expect(await positionExists(server, LEND, TXID_INTERNAL)).toBe(true);
    expect(server.requested).toEqual(Array.from({ length: POSITION_PROBE_OUTPUTS }, (_, i) => positionKey(i)));
    expect(await positionExists(server, LEND, "00".repeat(32))).toBe(false);
  });

  it("does not look past the outputs one request can ask for", async () => {
    const server = ledger(new Map([[positionKey(POSITION_PROBE_OUTPUTS), position(POSITION_PROBE_OUTPUTS, "a")]]));
    expect(await positionExists(server, LEND, TXID_INTERNAL)).toBe(false);
  });

  it("with several positions on one transaction, reads the one at the lowest output", async () => {
    const server = ledger(new Map([[positionKey(7), position(7, "seven")], [positionKey(2), position(2, "two")]]));
    server.reversed = true;
    expect((await readPositionFacts(server, LEND, TXID_INTERNAL))?.depositor).toBe("two");
  });

  it("refuses a Position that records no output", async () => {
    const noVout = ledger(new Map([[positionKey(2), nativeToScVal({ btc_satoshis: 10000n })]]));
    await expect(positionExists(noVout, LEND, TXID_INTERNAL)).rejects.toThrow("unexpected shape");
  });
});
