import { describe, expect, it } from "bun:test";
import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { config } from "@/config";
import type { Position as RawPosition } from "./writzLendGenerated";
import {
  INDEX_ONE,
  POSITION_PROBE_OUTPUTS,
  READ_ONLY_SOURCE,
  accrueBalance,
  supplyRate,
  borrowRateBp,
  debtAt,
  displayTxid,
  findPositionVout,
  getLendPool,
  getProtocolState,
  internalTxid,
  poolStateAt,
  positionLedgerKey,
  positionOutpoint,
  projectRates,
  readPosition,
  toChainPosition,
  type PositionReads,
  writzLendClient,
  type RateState,
} from "./writzLend";

const STROOP = 10_000_000n;

/** 10,000 USDC supplied, `borrowed` out, indexes at one, last accrued at ledger 1,000. */
const state = (borrowed: bigint, over: Partial<RateState> = {}): RateState => ({
  borrow_index: INDEX_ONE,
  supply_index: INDEX_ONE,
  index_ledger: 1_000,
  total_borrowed: borrowed,
  total_scaled_supply: 10_000n * STROOP,
  total_pending_liquidation: 0n,
  ...over,
});

const spec = writzLendClient(READ_ONLY_SOURCE, "CCMSOCBVX2S645MQFFXJRHVHRWH2NY62KLOJXNDYFOJRYHIC47EO6ZZK").spec;

/** A simulated read that returned the struct `fields`, whose `result` is what the generated client makes of it. */
const read = (method: string, fields: Record<string, bigint | number>) => {
  const type = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, ["symbol", typeof v === "number" ? "u32" : "i128"]]));
  const retval = xdr.ScVal.fromXDR(nativeToScVal(fields, { type }).toXDR("base64"), "base64");
  return {
    simulationData: { result: { auth: [], retval } },
    get result() {
      return spec.funcResToNative(method, retval);
    },
  };
};

describe("structs of a contract that predates a field", () => {
  const totals = { available: 1n, reserve_usdc: 2n, total_borrowed: 3n, total_supply_assets: 4n };
  const pool = (fields: Record<string, bigint>) =>
    getLendPool({
      get_pool_totals: async () => read("get_pool_totals", fields),
      get_borrow_rate_bp: async () => ({ result: 5n }),
    } as unknown as Parameters<typeof getLendPool>[0]);
  const stored = { borrow_index: 1n, index_ledger: 2, supply_index: 3n, total_borrowed: 4n, total_scaled_supply: 5n };
  const older = { ...stored, last_keeper_heartbeat: 6n, reserve_usdc: 7n };
  const newer = { ...stored, recovery_index: 6n, reserve_usdc: 7n, total_pending_liquidation: 8n, unabsorbed_loss: 9n };
  const protocol = (fields: Record<string, bigint | number>) =>
    getProtocolState({ get_protocol_state: async () => read("get_protocol_state", fields) } as unknown as Parameters<typeof getProtocolState>[0]);

  it("reads the pool totals by name, with and without the pending liquidations", async () => {
    const expected = { available: 1n, totalBorrowed: 3n, totalSupplied: 4n, borrowRateBp: 5n };
    expect(await pool(totals)).toEqual(expected);
    expect(await pool({ ...totals, pending_liquidation: 9n })).toEqual(expected);
  });

  it("reads the protocol state by name, with no pending liquidation where the contract has none", async () => {
    expect(await protocol(older)).toEqual({ ...stored, total_pending_liquidation: 0n });
    expect(await protocol(newer)).toEqual({ ...stored, total_pending_liquidation: 8n });
  });

  const without = <T extends object>(fields: T, name: string) =>
    Object.fromEntries(Object.entries(fields).filter(([k]) => k !== name));

  it("refuses a struct without any other field", async () => {
    for (const field of Object.keys(totals)) {
      await expect(pool(without(totals, field))).rejects.toThrow(`writz-lend returned no ${field}`);
    }
    for (const field of Object.keys(stored)) {
      await expect(protocol(without(newer, field))).rejects.toThrow(`writz-lend returned no ${field}`);
    }
  });
});

describe("borrowRateBp, the contract's kinked model", () => {
  it("is 0 with nothing borrowed, 8% at 75% utilization, and climbs steeply above", () => {
    expect(borrowRateBp(0n, 10_000n)).toBe(0n);
    expect(borrowRateBp(7_500n, 10_000n)).toBe(800n);
    expect(borrowRateBp(3_750n, 10_000n)).toBe(400n);
    expect(borrowRateBp(8_000n, 10_000n)).toBe(4_800n);
  });
});

describe("projectRates", () => {
  it("does nothing within the same ledger", () => {
    const p = state(7_500n * STROOP);
    expect(projectRates(p, 1_000)).toEqual({ borrowIndex: INDEX_ONE, supplyIndex: INDEX_ONE, totalBorrowed: 7_500n * STROOP });
  });

  it("grows the borrow index at the annual rate, simple within the interval", () => {
    const p = state(7_500n * STROOP);
    // One year of ledgers at 8%.
    const { borrowIndex, totalBorrowed, supplyIndex } = projectRates(p, 1_000 + 6_311_520);
    expect(borrowIndex).toBe((INDEX_ONE * 108n) / 100n);
    expect(totalBorrowed).toBe(8_100n * STROOP);
    // Lenders get 85% of the 600 USDC of interest on 10,000 supplied.
    expect(supplyIndex).toBe(INDEX_ONE + (510n * STROOP * INDEX_ONE) / (10_000n * STROOP));
  });
});

describe("debtAt", () => {
  it("scales the stored debt by the index growth since it was last touched", () => {
    expect(debtAt({ usdc_debt: 1_000n * STROOP, debt_index: INDEX_ONE }, (INDEX_ONE * 101n) / 100n)).toBe(1_010n * STROOP);
    expect(debtAt({ usdc_debt: 0n, debt_index: INDEX_ONE }, 2n * INDEX_ONE)).toBe(0n);
  });
});

describe("txid byte order", () => {
  it("reverses between the explorer's order and the contract's", () => {
    const display = "00".repeat(31) + "ff";
    expect(internalTxid(display)[0]).toBe(0xff);
    expect(displayTxid(internalTxid(display))).toBe(display);
  });
});

describe("toChainPosition", () => {
  it("shapes get_position with the debt brought up to the given ledger", () => {
    const raw: RawPosition = {
      btc_txid: internalTxid("ab".repeat(31) + "cd"),
      btc_satoshis: 5_000_000n,
      usdc_debt: 1_000n * STROOP,
      p2wsh_script_pubkey: Buffer.from("0020" + "11".repeat(32), "hex"),
      timelock_height: 300_000,
      last_update_ledger: 1_000,
      debt_index: INDEX_ONE,
      depositor: "GOWNER",
      status: { tag: "Active", values: undefined },
      user_pubkey: Buffer.from("02" + "22".repeat(32), "hex"),
      collateral_vout: 3,
      maturity_height: 295_680,
    };
    const c = toChainPosition(raw, state(7_500n * STROOP), 1_000 + 6_311_520);
    expect(c).toMatchObject({
      txid: "ab".repeat(31) + "cd",
      vout: 3,
      status: "active",
      depositor: "GOWNER",
      collateralSats: 5_000_000n,
      debtStroops: 1_080n * STROOP,
      storedDebtStroops: 1_000n * STROOP,
      timelockHeight: 300_000,
      maturityHeight: 295_680,
      userPubkey: "02" + "22".repeat(32),
      scriptPubKey: "0020" + "11".repeat(32),
    });
    expect(toChainPosition({ ...raw, status: { tag: "Closed", values: undefined } }, state(0n), 1_000).status).toBe("closed");
    // Being liquidated the debt is frozen, whatever interest the pool earns since.
    const liquidating = toChainPosition({ ...raw, status: { tag: "Liquidating", values: undefined } }, state(7_500n * STROOP), 1_000 + 6_311_520);
    expect(liquidating).toMatchObject({ status: "liquidating", debtStroops: 1_000n * STROOP, storedDebtStroops: 1_000n * STROOP });
  });

  it("does not count interest twice when get_position already projected it", () => {
    // get_position returns an active position accrued to the ledger it ran
    // at: usdc_debt includes the interest and debt_index is the projected
    // borrow index, while get_protocol_state stays as stored.
    const proto = state(7_500n * STROOP);
    const ledger = 1_000 + 6_311_520;
    const stored = { usdc_debt: 1_000n * STROOP, debt_index: INDEX_ONE };
    const { borrowIndex } = projectRates(proto, ledger);
    const projected = { usdc_debt: debtAt(stored, borrowIndex), debt_index: borrowIndex };
    expect(projected.usdc_debt).toBe(1_080n * STROOP);
    const raw: RawPosition = {
      btc_txid: internalTxid("ab".repeat(32)),
      btc_satoshis: 5_000_000n,
      ...projected,
      p2wsh_script_pubkey: Buffer.from("0020" + "11".repeat(32), "hex"),
      timelock_height: 300_000,
      last_update_ledger: ledger,
      depositor: "GOWNER",
      status: { tag: "Active", values: undefined },
      user_pubkey: Buffer.from("02" + "22".repeat(32), "hex"),
      collateral_vout: 0,
      maturity_height: 295_680,
    };
    // Same ledger: the projected debt as is.
    expect(toChainPosition(raw, proto, ledger).debtStroops).toBe(1_080n * STROOP);
    // A later ledger adds only the interest since the view ran.
    const later = ledger + 6_311_520;
    expect(toChainPosition(raw, proto, later).debtStroops).toBe(debtAt(stored, projectRates(proto, later).borrowIndex));
  });
});

describe("poolStateAt", () => {
  it("reports supplied, borrowed and what is left to borrow", () => {
    expect(poolStateAt(state(4_000n * STROOP), 1_000)).toEqual({
      totalSupplied: 10_000n * STROOP,
      totalBorrowed: 4_000n * STROOP,
      available: 6_000n * STROOP,
    });
  });

  it("does not offer the debt of an open liquidation", () => {
    const pending = (total: bigint) => poolStateAt(state(4_000n * STROOP, { total_pending_liquidation: total }), 1_000);
    expect(pending(1_000n * STROOP)).toEqual({ totalSupplied: 10_000n * STROOP, totalBorrowed: 4_000n * STROOP, available: 5_000n * STROOP });
    expect(pending(7_000n * STROOP).available).toBe(0n);
  });
});

describe("supplyRate, the lenders' share of the borrow rate", () => {
  it("is borrow rate x utilization x 0.85", () => {
    expect(supplyRate(800n, 7_500n * STROOP, 10_000n * STROOP)).toBeCloseTo(0.08 * 0.75 * 0.85, 12);
  });

  it("is above 0 where get_supply_rate_bp rounds to 0", () => {
    const supplied = 150n * STROOP;
    const borrowed = 4n * STROOP;
    const rate = supplyRate(borrowRateBp(borrowed, supplied), borrowed, supplied);
    expect(rate).toBeGreaterThan(0);
    expect(rate).toBeLessThan(0.0001);
  });

  it("is 0 with nothing borrowed or nothing supplied", () => {
    expect(supplyRate(0n, 0n, 100n * STROOP)).toBe(0);
    expect(supplyRate(800n, 0n, 100n * STROOP)).toBe(0);
    expect(supplyRate(800n, 10n, 0n)).toBe(0);
  });
});

describe("accrueBalance", () => {
  const YEAR_MS = 6_311_520 * 5_000;

  it("grows a balance by the rate over the elapsed time, rounded down", () => {
    expect(accrueBalance(1_000n * STROOP, 0.05, YEAR_MS)).toBe(1_050n * STROOP);
    expect(accrueBalance(1_000n * STROOP, 0.05, YEAR_MS / 2)).toBe(1_025n * STROOP);
  });

  it("matches the supply index growth the contract credits a sole lender", () => {
    const p = state(5_000n * STROOP);
    const ledgers = 17_280;
    const { supplyIndex } = projectRates(p, 1_000 + ledgers);
    const chain = (10_000n * STROOP * supplyIndex) / INDEX_ONE;
    const rate = supplyRate(borrowRateBp(p.total_borrowed, 10_000n * STROOP), p.total_borrowed, 10_000n * STROOP);
    const local = accrueBalance(10_000n * STROOP, rate, ledgers * 5_000);
    expect(local <= chain).toBe(true);
    expect(chain - local <= 1n).toBe(true);
  });

  it("leaves the balance alone at rate 0, no elapsed time or a zero balance", () => {
    expect(accrueBalance(10n, 0, 60_000)).toBe(10n);
    expect(accrueBalance(10n, 0.05, 0)).toBe(10n);
    expect(accrueBalance(0n, 0.05, 60_000)).toBe(0n);
  });
});

describe("readPosition", () => {
  const TXID = "ab".repeat(31) + "cd";
  const raw = (txid: string, vout: number): RawPosition => ({
    btc_txid: internalTxid(txid),
    btc_satoshis: 5_000_000n,
    usdc_debt: 0n,
    p2wsh_script_pubkey: Buffer.from("0020" + "11".repeat(32), "hex"),
    timelock_height: 300_000,
    last_update_ledger: 1_000,
    debt_index: INDEX_ONE,
    depositor: "GOWNER",
    status: { tag: "Active", values: undefined },
    user_pubkey: Buffer.from("02" + "22".repeat(32), "hex"),
    collateral_vout: vout,
    maturity_height: 295_680,
  });
  /** Chain reads whose `get_position` answers `answer` whatever it is asked. */
  const reads = (answer: RawPosition | undefined) => {
    const asked: unknown[] = [];
    const client = {
      get_position: async (args: unknown) => {
        asked.push(args);
        return { result: answer };
      },
      get_protocol_state: async () => read("get_protocol_state", { ...state(0n) }),
    } as unknown as PositionReads["client"];
    return { asked, reads: { client, latestLedger: async () => 1_000 } };
  };

  it("returns the position stored at the outpoint asked for, and null when there is none", async () => {
    const { asked, reads: r } = reads(raw(TXID, 3));
    expect(await readPosition(TXID, 3, r)).toMatchObject({ txid: TXID, vout: 3, depositor: "GOWNER" });
    expect(asked).toEqual([{ outpoint: positionOutpoint({ txid: TXID, vout: 3 }) }]);
    expect(await readPosition(TXID, 3, reads(undefined).reads)).toBeNull();
  });

  it("refuses an answer that records another output or another transaction", async () => {
    await expect(readPosition(TXID, 3, reads(raw(TXID, 0)).reads)).rejects.toThrow("PositionMismatch");
    await expect(readPosition(TXID, 3, reads(raw("ef".repeat(32), 3)).reads)).rejects.toThrow("PositionMismatch");
  });
});

describe("a position known only by its txid", () => {
  const LEND = "CCMSOCBVX2S645MQFFXJRHVHRWH2NY62KLOJXNDYFOJRYHIC47EO6ZZK";
  const TXID = "ab".repeat(31) + "cd";
  const keyOf = (k: xdr.LedgerKey) => k.toXDR("base64");
  /** An RPC holding a position at each of `vouts`, answering in the reverse of the order asked. */
  const ledger = (vouts: number[]) => {
    const asked: string[] = [];
    const held = new Map(vouts.map((v) => [keyOf(positionLedgerKey(LEND, TXID, v)), v]));
    const read = async (...keys: xdr.LedgerKey[]) => {
      asked.push(...keys.map(keyOf));
      const entries = keys.flatMap((k) => {
        const vout = held.get(keyOf(k));
        if (vout === undefined) return [];
        const data = k.contractData();
        const val = nativeToScVal({ collateral_vout: vout }, { type: { collateral_vout: ["symbol", "u32"] } });
        const entry = new xdr.ContractDataEntry({
          ext: new xdr.ExtensionPoint(0),
          contract: data.contract(),
          key: data.key(),
          durability: data.durability(),
          val,
        });
        return [{ val: xdr.LedgerEntryData.contractData(entry) }];
      });
      return { entries: entries.reverse() };
    };
    return { asked, read };
  };

  it("builds the key the contract stores a position under", () => {
    const [outpoint] = writzLendClient(READ_ONLY_SOURCE, LEND).spec.funcArgsToScVals("get_position", {
      outpoint: positionOutpoint({ txid: TXID, vout: 7 }),
    });
    const data = positionLedgerKey(LEND, TXID, 7).contractData();
    expect(data.key().toXDR("base64")).toBe(xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Position"), outpoint]).toXDR("base64"));
    expect(data.durability().name).toBe("persistent");
  });

  it("asks for every output one request can hold and takes the lowest that has a position", async () => {
    (config.contracts as { writzLend: string }).writzLend = LEND;
    const { asked, read } = ledger([POSITION_PROBE_OUTPUTS - 1, 4]);
    expect(await findPositionVout(TXID, read)).toBe(4);
    expect(asked).toEqual(Array.from({ length: POSITION_PROBE_OUTPUTS }, (_, v) => keyOf(positionLedgerKey(LEND, TXID, v))));
  });

  it("finds nothing past the outputs one request can hold, or for another transaction", async () => {
    (config.contracts as { writzLend: string }).writzLend = LEND;
    expect(await findPositionVout(TXID, ledger([POSITION_PROBE_OUTPUTS]).read)).toBeNull();
    expect(await findPositionVout("ef".repeat(32), ledger([0]).read)).toBeNull();
  });
});
