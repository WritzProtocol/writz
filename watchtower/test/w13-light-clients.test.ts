import { describe, expect, test } from "bun:test";
import { Address, nativeToScVal, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";
import { type LightClientCheckConfig, loadLightClientCheck } from "../src/config.ts";
import { lightClientCheck } from "../src/checks/w13-light-clients.ts";
import { checkContext, FakeStellar, LEND_ID, SPV_ID } from "./helpers.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const contract = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
const OLD_POOL = contract(1);
const THIRD_POOL = contract(2);
const NEW_SPV = contract(3);
const KEY = "02" + "11".repeat(32);
const OTHER_KEY = "03" + "22".repeat(32);

interface Pool {
  key?: string;
  paused?: boolean;
  spv?: string;
}

/** writz-lend configuration entries for each pool, as the RPC decodes them. */
function stellarWith(pools: Record<string, Pool | Error>) {
  const stellar = new FakeStellar();
  for (const [id, p] of Object.entries(pools)) {
    stellar.data.set(
      `${id}.["Config"]`,
      p instanceof Error ? p : { admin: contract(9), protocol_pubkey: Buffer.from(p.key ?? KEY, "hex"), paused: p.paused ?? false, spv_contract: p.spv ?? SPV_ID, min_confirmations: 1 },
    );
  }
  return stellar;
}

async function run(stellar: FakeStellar, config: Partial<LightClientCheckConfig> = {}) {
  const { ctx, inconclusive } = await checkContext(stellar, [], NOW);
  const findings = await lightClientCheck({ otherLendIds: [OLD_POOL], planned: [], ...config }).run(ctx);
  return { findings, inconclusive };
}

const plan = (pools: Record<string, string>, expires = "2026-12-05T00:00:00Z") => ({ id: "spv-migration", pools, expiresMs: Date.parse(expires) });

describe("W13 pools sharing a protocol key use one light client", () => {
  test("pools on one protocol key and one light client raise nothing", async () => {
    expect(await run(stellarWith({ [LEND_ID]: {}, [OLD_POOL]: {} }))).toEqual({ findings: [], inconclusive: [] });
  });

  test("two unpaused pools on one protocol key with different light clients are critical, naming each", async () => {
    const { findings, inconclusive } = await run(stellarWith({ [LEND_ID]: { spv: NEW_SPV }, [OLD_POOL]: {} }));
    expect(inconclusive).toEqual([]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      key: `protocol-key:${KEY}`,
      severity: "critical",
      values: { protocolKey: KEY, pools: { [LEND_ID]: NEW_SPV, [OLD_POOL]: SPV_ID }, planned: null },
    });
    expect(findings[0]!.summary).toContain(`${LEND_ID} on ${NEW_SPV}`);
    expect(findings[0]!.summary).toContain(`${OLD_POOL} on ${SPV_ID}`);
  });

  test("a paused pool takes no deposits and is left out", async () => {
    expect((await run(stellarWith({ [LEND_ID]: { spv: NEW_SPV }, [OLD_POOL]: { paused: true } }))).findings).toEqual([]);
    expect((await run(stellarWith({ [LEND_ID]: { paused: true, spv: NEW_SPV }, [OLD_POOL]: {} }))).findings).toEqual([]);
  });

  test("pools on different protocol keys may use different light clients", async () => {
    expect((await run(stellarWith({ [LEND_ID]: { spv: NEW_SPV }, [OLD_POOL]: { key: OTHER_KEY } }))).findings).toEqual([]);
  });

  test("a planned migration naming exactly those pools and light clients is info until it expires", async () => {
    const stellar = stellarWith({ [LEND_ID]: { spv: NEW_SPV }, [OLD_POOL]: {} });
    const planned = [plan({ [OLD_POOL]: SPV_ID, [LEND_ID]: NEW_SPV })];
    const { findings } = await run(stellar, { planned });
    expect(findings).toMatchObject([{ key: `protocol-key:${KEY}`, severity: "info", values: { planned: "spv-migration" } }]);
    expect(findings[0]!.summary).toStartWith("Planned migration spv-migration:");
    const expired = [plan({ [OLD_POOL]: SPV_ID, [LEND_ID]: NEW_SPV }, "2026-12-01T11:00:00Z")];
    expect((await run(stellar, { planned: expired })).findings).toMatchObject([{ severity: "critical", values: { planned: null } }]);
  });

  test("a plan that does not match the state exactly stays critical", async () => {
    const stellar = stellarWith({ [LEND_ID]: { spv: NEW_SPV }, [OLD_POOL]: {}, [THIRD_POOL]: {} });
    const cases = [
      // A third unpaused pool the plan does not name.
      plan({ [OLD_POOL]: SPV_ID, [LEND_ID]: NEW_SPV }),
      // Another light client than the one planned.
      plan({ [OLD_POOL]: SPV_ID, [LEND_ID]: NEW_SPV, [THIRD_POOL]: NEW_SPV }),
    ];
    for (const p of cases) {
      expect((await run(stellar, { otherLendIds: [OLD_POOL, THIRD_POOL], planned: [p] })).findings).toMatchObject([{ severity: "critical" }]);
    }
  });

  test("a pool that cannot be read makes the run inconclusive, and the others are still compared", async () => {
    const stellar = stellarWith({ [LEND_ID]: { spv: NEW_SPV }, [OLD_POOL]: {}, [THIRD_POOL]: new Error("rpc down") });
    const { findings, inconclusive } = await run(stellar, { otherLendIds: [OLD_POOL, THIRD_POOL] });
    expect(inconclusive).toEqual([`writz-lend configuration not read: ${THIRD_POOL}: rpc down`]);
    expect(findings).toMatchObject([{ severity: "critical" }]);
    const missing = await run(stellarWith({ [LEND_ID]: {} }));
    expect(missing.inconclusive).toEqual([`writz-lend configuration not read: ${OLD_POOL}: writz-lend has no configuration entry`]);
  });
});

/**
 * writz-lend's `Config` entry as the contract stores it: a `contracttype`
 * struct is an ScMap keyed by field-name symbols, in order, with the field
 * types of `types.rs`. Decoded with the SDK, as `RpcStellarReader` does.
 */
function configScVal(protocolKey: string, paused: boolean, spv: string): xdr.ScVal {
  const addr = (id: string) => new Address(id).toScVal();
  const fields: [string, xdr.ScVal][] = [
    ["admin", addr(contract(9))],
    ["borrow_timelock_margin_blocks", nativeToScVal(4_320, { type: "u32" })],
    ["entry_ttl_ledgers", nativeToScVal(3_110_400, { type: "u32" })],
    ["keeper", addr(contract(10))],
    ["keeper_script_pubkey", xdr.ScVal.scvBytes(Buffer.from(`0014${"22".repeat(20)}`, "hex"))],
    ["keeper_stale_after_secs", nativeToScVal(86_400, { type: "u64" })],
    ["liquidation_bonus_bp", nativeToScVal(1_000, { type: "u32" })],
    ["liquidation_threshold_bp", nativeToScVal(12_000, { type: "u32" })],
    ["max_tip_age_secs", nativeToScVal(21_600, { type: "u64" })],
    ["max_total_borrowed", nativeToScVal(1_000_000_000n, { type: "i128" })],
    ["min_collateral_ratio_bp", nativeToScVal(15_000, { type: "u32" })],
    ["min_confirmations", nativeToScVal(6, { type: "u32" })],
    ["min_deposit_satoshis", nativeToScVal(100_000n, { type: "u64" })],
    ["oracle", addr(contract(11))],
    ["paused", xdr.ScVal.scvBool(paused)],
    ["protocol_pubkey", xdr.ScVal.scvBytes(Buffer.from(protocolKey, "hex"))],
    ["relayer", addr(contract(12))],
    ["spv_contract", addr(spv)],
    ["usdc_token", addr(contract(13))],
  ];
  return xdr.ScVal.scvMap(fields.map(([k, v]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v })));
}

describe("W13 reads writz-lend's real configuration entry", () => {
  test("decodes protocol_pubkey, paused and spv_contract from the stored struct", async () => {
    const stellar = new FakeStellar();
    stellar.data.set(`${LEND_ID}.["Config"]`, scValToNative(configScVal(KEY, false, NEW_SPV)));
    stellar.data.set(`${OLD_POOL}.["Config"]`, scValToNative(configScVal(KEY, false, SPV_ID)));
    const { findings, inconclusive } = await run(stellar);
    expect(inconclusive).toEqual([]);
    expect(findings).toMatchObject([{ severity: "critical", values: { protocolKey: KEY, pools: { [LEND_ID]: NEW_SPV, [OLD_POOL]: SPV_ID } } }]);
    stellar.data.set(`${OLD_POOL}.["Config"]`, scValToNative(configScVal(KEY, true, SPV_ID)));
    expect(await run(stellar)).toEqual({ findings: [], inconclusive: [] });
  });
});

describe("W13 configuration", () => {
  const nowMs = NOW.getTime();

  test("reads the other deployments, without duplicates or the primary", () => {
    expect(loadLightClientCheck({ WATCHTOWER_W13_WRITZ_LEND_IDS: `${OLD_POOL}, ${LEND_ID},${OLD_POOL}` }, LEND_ID, nowMs)).toEqual({ otherLendIds: [OLD_POOL], planned: [] });
    expect(loadLightClientCheck({}, LEND_ID, nowMs)).toEqual({ otherLendIds: [], planned: [] });
  });

  test("reads a planned entry", () => {
    const env = { WATCHTOWER_W13_WRITZ_LEND_IDS: OLD_POOL, WATCHTOWER_W13_PLANNED: JSON.stringify([{ id: "m1", pools: { [LEND_ID]: NEW_SPV, [OLD_POOL]: SPV_ID }, expires: "2026-12-10T00:00:00Z" }]) };
    expect(loadLightClientCheck(env, LEND_ID, nowMs).planned).toEqual([{ id: "m1", pools: { [LEND_ID]: NEW_SPV, [OLD_POOL]: SPV_ID }, expiresMs: Date.parse("2026-12-10T00:00:00Z") }]);
  });

  test.each([
    [{ WATCHTOWER_W13_WRITZ_LEND_IDS: "not-a-contract" }, /entry 1 must be a Stellar contract ID/],
    [{ WATCHTOWER_W13_PLANNED: "{" }, /must be a JSON array/],
    [{ WATCHTOWER_W13_PLANNED: JSON.stringify([{ id: "m1", pools: { [LEND_ID]: NEW_SPV }, expires: "2026-12-10T00:00:00Z" }]) }, /at least two writz-lend IDs/],
    [{ WATCHTOWER_W13_PLANNED: JSON.stringify([{ id: "m1", pools: { [LEND_ID]: NEW_SPV, [THIRD_POOL]: SPV_ID }, expires: "2026-12-10T00:00:00Z" }]) }, /neither WATCHTOWER_WRITZ_LEND_ID nor in WATCHTOWER_W13_WRITZ_LEND_IDS/],
    [{ WATCHTOWER_W13_PLANNED: JSON.stringify([{ id: "m1", pools: { [LEND_ID]: "x", [OLD_POOL]: SPV_ID }, expires: "2026-12-10T00:00:00Z" }]) }, /must be a Stellar contract ID/],
    [{ WATCHTOWER_W13_PLANNED: JSON.stringify([{ id: "m1", pools: { [LEND_ID]: NEW_SPV, [OLD_POOL]: SPV_ID }, expires: "2027-02-01T00:00:00Z" }]) }, /at most 30 days ahead/],
    [{ WATCHTOWER_W13_PLANNED: JSON.stringify([{ id: "m1", pools: { [LEND_ID]: NEW_SPV, [OLD_POOL]: SPV_ID }, expires: "soon" }]) }, /ISO 8601/],
    [{ WATCHTOWER_W13_PLANNED: JSON.stringify([{ id: "m1", pools: { [LEND_ID]: NEW_SPV, [OLD_POOL]: SPV_ID }, expires: "2026-12-10T00:00:00Z", note: "x" }]) }, /unknown keys: note/],
  ])("refuses %#", (env, error) => {
    expect(() => loadLightClientCheck({ WATCHTOWER_W13_WRITZ_LEND_IDS: OLD_POOL, ...env }, LEND_ID, nowMs)).toThrow(error);
  });
});
