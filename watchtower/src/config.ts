import { StrKey } from "@stellar/stellar-sdk";
import type { BitcoinNetwork } from "./bitcoin/network.ts";
import type { SourceKind } from "./bitcoin/source.ts";
import { GuardianSigner } from "./guardian/signer.ts";
import { CONFIG_EVENTS, WATCHED_CONTRACTS, type WatchedContract } from "./stellar/config-events.ts";
import { WriteOffSigner } from "./writeoff/signer.ts";

export interface SourceConfig {
  kind: SourceKind;
  url: string;
  label: string;
}

/** A W2 tier: reached at `blocks` of lag, or at `minutes` of stall (see `src/checks/w2-tip-lag.ts`). */
export interface LagTier {
  blocks: number;
  minutes: number;
}

export interface ChainCheckConfig {
  /** W2 tip lag tiers. The warning tier needs both its lag and its stall; page and critical need either. */
  tipLag: { warning: LagTier; page: LagTier; critical: LagTier };
  /** W3: how many heights, the contract tip and those below it, are compared. */
  canonicalHeights: number;
  /** W3: a mismatch at this depth or deeper (the tip is depth 1) is critical; shallower ones are a warning. */
  canonicalCriticalDepth: number;
  /** W4: a source disagreeing with the others this many blocks below their tip, or deeper, is an outlier. */
  sourceToleranceBlocks: number;
  /** W5: contract headers walked and checked per poll at most; a longer backlog continues on the next polls. */
  workHeadersPerPoll: number;
  /** W6: how many heights, the contract tip and those below it, are kept and compared between polls. */
  reorgHeights: number;
  /** W6: a reorg this deep or deeper is a page; shallower ones are info. */
  reorgPageDepth: number;
  /** W6: a reorg this deep or deeper is critical. */
  reorgCriticalDepth: number;
}

export interface RelayerCheckConfig {
  /** The header relayer's Stellar account (G...), watched through public Horizon reads. */
  account: string;
  horizonUrl: string;
  /** The relayer's GET /health URL, polled when set. */
  healthUrl: string | undefined;
  /** Page when the spendable balance lasts fewer days than this at the measured spend. */
  runwayDays: number;
  /** Days of history the daily spend and the fee median are measured over. */
  spendWindowDays: number;
  /** Page at this many consecutive failed `submit_headers` transactions. */
  failedSubmits: number;
  /** Page when a `submit_headers` call costs more than this many times the median. */
  feeMultiple: number;
  /** Page after this many failed /health polls in a row. */
  healthFailures: number;
}

export interface DepositCheckConfig {
  /** W9: deposits verified per poll at most; the rest wait, recorded, for the next poll. */
  verifyPerPoll: number;
}

/**
 * W10 thresholds. The defaults are conservative public placeholders; a
 * deployment sets its own values in its configuration.
 */
export interface AnomalyCheckConfig {
  /** Page when the last hour's borrows reach this many times the median hourly amount... */
  volumeMultiple: number;
  /** ...and at least this much, in USDC stroops. */
  volumeFloor: bigint;
  /** Page, then critical, when the last hour's borrows reach this percentage of `max_total_borrowed`. */
  capSharePagePercent: number;
  capShareCriticalPercent: number;
  /** Page when the last hour's new positions reach this many times the median hourly count... */
  positionsMultiple: number;
  /** ...and at least this many. */
  positionsFloor: number;
  /** Page when one depositor opens this many positions within 24 hours. */
  depositorPositions: number;
}

/**
 * A configuration change the team plans, set in the deployment's
 * configuration before the change. A matching event alerts as `info` rather
 * than `page`. Each entry matches one event at most.
 */
export type PlannedChange =
  | { id: string; txHash: string }
  | {
      id: string;
      contract: WatchedContract;
      event: string;
      /** Expected data fields, and optionally `caller`, as text (see `ConfigEvent.fields`). */
      fields: Record<string, string | null>;
      /** The entry no longer matches an event whose ledger closed at or after this time. */
      expiresMs: number;
    };

export interface CollateralCheckConfig {
  /** W11 runs at most this often. */
  everyMs: number;
  /** Positions checked per run at most, least recently checked first. */
  checkPerRun: number;
}

/**
 * W12 thresholds, in Bitcoin blocks before a position's write-off height
 * (its timelock height minus 287, where liquidation closes), and its
 * per-run budgets.
 */
export interface DefaultCheckConfig {
  /** Page while an open loan is unpaid this many blocks before its write-off height, or fewer. */
  unpaidBlocks: number;
  /** Critical while it is still not liquidated this many blocks before it, or fewer. */
  noLiquidationBlocks: number;
  /** Positions read per run at most; a run that cannot read every one it needs is inconclusive. */
  readsPerRun: number;
  /** Write-offs sent per run at most; the others wait for the next run. */
  writeOffsPerRun: number;
  /** Failed sends in a row after which the job stops sending until the service restarts. */
  maxConsecutiveFailures: number;
  /** Most the write-off key may sign for in fees over any 24 hours, in stroops. */
  dailyFeeCapStroops: number;
}

/** W14 thresholds, in Bitcoin blocks, and its per-run budget. */
export interface LiquidationCheckConfig {
  /** Page once a liquidation has been open for more than this. */
  windowBlocks: number;
  /** Page once its transaction could have been settled for this long. */
  settleBlocks: number;
  /** Critical with this many blocks, or fewer, left to the position's time lock. */
  timelockBlocks: number;
  /** Liquidations checked per run at most, oldest first. */
  checkPerRun: number;
}

/**
 * The write-off job: off until its key is configured, when the watchtower
 * holds no write-off key. On, it signs `write_off` for positions in default.
 */
export type WriteOffConfig =
  | { enabled: false }
  | {
      enabled: true;
      signer: WriteOffSigner;
      /** Inclusion fee bid of `write_off`, in stroops. */
      feeStroops: number;
      /** The most the simulated resource fee may add, in stroops: the signer refuses a costlier transaction. */
      maxResourceFeeStroops: number;
    };

/**
 * A deliberate migration window: while it lasts, the pools named here on
 * one protocol key may point at these light clients, and W13 reports the
 * state as `info`. It matches only that exact set of unpaused pools.
 */
export interface LightClientPlan {
  id: string;
  /** writz-lend contract ID to the bitcoin-spv contract ID it points at. */
  pools: Record<string, string>;
  /** The entry no longer matches once this time has passed. */
  expiresMs: number;
}

export interface LightClientCheckConfig {
  /** The other writz-lend deployments to compare with `WATCHTOWER_WRITZ_LEND_ID`. */
  otherLendIds: string[];
  planned: LightClientPlan[];
}

export interface ConfigCheckConfig {
  planned: PlannedChange[];
}

/**
 * Pause mode: off by default, when the watchtower holds no key. On, it holds
 * the guardian key and pauses writz-lend on critical findings.
 */
export type GuardianConfig =
  | { pauseMode: false; /** A guardian key was set but is not used. */ keyIgnored: boolean }
  | {
      pauseMode: true;
      signer: GuardianSigner;
      /** Inclusion fee bid of `guardian_pause`, in stroops. */
      feeStroops: number;
      /** The most the simulated resource fee may add, in stroops: the signer refuses a costlier transaction. */
      maxResourceFeeStroops: number;
    };

/** The dead-man switch ping. Its URL usually embeds a token: it is never logged or shown. */
export interface HeartbeatConfig {
  url: string;
  method: "GET" | "POST";
}

export type AlertSinkConfig = { kind: "log" } | { kind: "webhook"; url: string; format: "discord" | "slack" };

export interface Config {
  network: BitcoinNetwork;
  sources: SourceConfig[];
  /** The relayers' Bitcoin source URLs; no watchtower source may share a host with them. */
  relayerSources: string[];
  stellarRpcUrl: string;
  stellarNetworkPassphrase: string;
  bitcoinSpvId: string;
  writzLendId: string;
  pollIntervalMs: number;
  /** Per-request timeout for every Bitcoin source and Stellar RPC read. */
  requestTimeoutMs: number;
  /** Consecutive error or inconclusive runs of a check before the watchtower pages that it is blind. */
  blindAfterRuns: number;
  /** An unchanged open finding is alerted again after this long. */
  realertAfterMs: number;
  statePath: string;
  port: number;
  /** Ledger to read writz-lend events from when there is no stored cursor. */
  startLedger: number | undefined;
  alertSink: AlertSinkConfig;
  chain: ChainCheckConfig;
  relayer: RelayerCheckConfig;
  deposits: DepositCheckConfig;
  anomaly: AnomalyCheckConfig;
  configChanges: ConfigCheckConfig;
  collateral: CollateralCheckConfig;
  defaults: DefaultCheckConfig;
  liquidations: LiquidationCheckConfig;
  lightClients: LightClientCheckConfig;
  guardian: GuardianConfig;
  writeOff: WriteOffConfig;
  heartbeat: HeartbeatConfig | undefined;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const CONTRACT_ID_RE = /^C[A-Z2-7]{55}$/;

type Env = Record<string, string | undefined>;

function required(env: Env, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new ConfigError(`${key} is not set`);
  return value;
}

function optional(env: Env, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

function positiveInt(env: Env, key: string, fallback: number, min = 1): number {
  const raw = optional(env, key);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min) {
    throw new ConfigError(`${key} must be a whole number of at least ${min}, got: ${raw}`);
  }
  return n;
}

function httpUrl(raw: string, what: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`${what} is not a valid URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ConfigError(`${what} must be an http or https URL`);
  return url;
}

function contractId(env: Env, key: string): string {
  const id = required(env, key);
  if (!CONTRACT_ID_RE.test(id)) throw new ConfigError(`${key} must be a Stellar contract ID (C...)`);
  return id;
}

/**
 * `WATCHTOWER_SOURCES`: a JSON array of `{ kind, url, label }`. Error messages
 * name the entry by index or label, never by URL: a URL can carry credentials.
 */
export function parseSources(raw: string): SourceConfig[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError("WATCHTOWER_SOURCES must be a JSON array of { kind, url, label }");
  }
  if (!Array.isArray(parsed)) throw new ConfigError("WATCHTOWER_SOURCES must be a JSON array of { kind, url, label }");
  return parsed.map((entry: unknown, i) => {
    const e = entry as Record<string, unknown> | null;
    if (typeof e !== "object" || e === null) throw new ConfigError(`WATCHTOWER_SOURCES[${i}] must be an object`);
    if (e.kind !== "esplora" && e.kind !== "bitcoin-core") {
      throw new ConfigError(`WATCHTOWER_SOURCES[${i}].kind must be "esplora" or "bitcoin-core"`);
    }
    if (typeof e.label !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(e.label)) {
      throw new ConfigError(`WATCHTOWER_SOURCES[${i}].label must be 1 to 64 letters, digits, dots, dashes or underscores`);
    }
    if (typeof e.url !== "string") throw new ConfigError(`WATCHTOWER_SOURCES[${i}] (${e.label}) has no url`);
    httpUrl(e.url, `WATCHTOWER_SOURCES[${i}] (${e.label}) url`);
    return { kind: e.kind, url: e.url, label: e.label };
  });
}

/** W2 to W6 thresholds, with the values of the specification as defaults. */
export function loadChainChecks(env: Env): ChainCheckConfig {
  const tier = (name: string, blocks: number, minutes: number): LagTier => ({
    blocks: positiveInt(env, `WATCHTOWER_W2_${name}_BLOCKS`, blocks),
    minutes: positiveInt(env, `WATCHTOWER_W2_${name}_MINUTES`, minutes),
  });
  const tipLag = { warning: tier("WARNING", 2, 30), page: tier("PAGE", 3, 60), critical: tier("CRITICAL", 6, 120) };
  for (const field of ["blocks", "minutes"] as const) {
    if (!(tipLag.warning[field] <= tipLag.page[field] && tipLag.page[field] <= tipLag.critical[field])) {
      throw new ConfigError(`WATCHTOWER_W2_*_${field.toUpperCase()} must be ordered WARNING <= PAGE <= CRITICAL`);
    }
  }
  const canonicalHeights = positiveInt(env, "WATCHTOWER_W3_HEIGHTS", 12);
  if (canonicalHeights > 100) throw new ConfigError(`WATCHTOWER_W3_HEIGHTS must be at most 100, got: ${canonicalHeights}`);
  const canonicalCriticalDepth = positiveInt(env, "WATCHTOWER_W3_CRITICAL_DEPTH", 3);
  if (canonicalCriticalDepth > canonicalHeights) throw new ConfigError("WATCHTOWER_W3_CRITICAL_DEPTH must not exceed WATCHTOWER_W3_HEIGHTS");
  const sourceToleranceBlocks = positiveInt(env, "WATCHTOWER_W4_TOLERANCE_BLOCKS", 2);
  if (sourceToleranceBlocks > 100) throw new ConfigError(`WATCHTOWER_W4_TOLERANCE_BLOCKS must be at most 100, got: ${sourceToleranceBlocks}`);
  const workHeadersPerPoll = positiveInt(env, "WATCHTOWER_W5_HEADERS_PER_POLL", 50);
  if (workHeadersPerPoll > 1_000) throw new ConfigError(`WATCHTOWER_W5_HEADERS_PER_POLL must be at most 1000, got: ${workHeadersPerPoll}`);
  const reorgHeights = positiveInt(env, "WATCHTOWER_W6_HEIGHTS", 12);
  if (reorgHeights > 100) throw new ConfigError(`WATCHTOWER_W6_HEIGHTS must be at most 100, got: ${reorgHeights}`);
  const reorgPageDepth = positiveInt(env, "WATCHTOWER_W6_PAGE_DEPTH", 3);
  const reorgCriticalDepth = positiveInt(env, "WATCHTOWER_W6_CRITICAL_DEPTH", 6);
  if (reorgPageDepth > reorgCriticalDepth) throw new ConfigError("WATCHTOWER_W6_PAGE_DEPTH must not exceed WATCHTOWER_W6_CRITICAL_DEPTH");
  // A reorg reaching every height kept is reported as "at least" that deep, so the window must reach critical depth.
  if (reorgCriticalDepth > reorgHeights) throw new ConfigError("WATCHTOWER_W6_CRITICAL_DEPTH must not exceed WATCHTOWER_W6_HEIGHTS");
  return { tipLag, canonicalHeights, canonicalCriticalDepth, sourceToleranceBlocks, workHeadersPerPoll, reorgHeights, reorgPageDepth, reorgCriticalDepth };
}

/** W7: the relayer account, where to read it, and thresholds with the values of the specification as defaults. */
export function loadRelayerCheck(env: Env): RelayerCheckConfig {
  const account = required(env, "WATCHTOWER_RELAYER_ACCOUNT");
  if (!StrKey.isValidEd25519PublicKey(account)) throw new ConfigError("WATCHTOWER_RELAYER_ACCOUNT must be a Stellar account ID (G...)");
  const horizonUrl = required(env, "WATCHTOWER_HORIZON_URL");
  httpUrl(horizonUrl, "WATCHTOWER_HORIZON_URL");
  const healthUrl = optional(env, "WATCHTOWER_RELAYER_HEALTH_URL");
  if (healthUrl !== undefined) httpUrl(healthUrl, "WATCHTOWER_RELAYER_HEALTH_URL");
  const spendWindowDays = positiveInt(env, "WATCHTOWER_W7_SPEND_WINDOW_DAYS", 7);
  if (spendWindowDays > 30) throw new ConfigError(`WATCHTOWER_W7_SPEND_WINDOW_DAYS must be at most 30, got: ${spendWindowDays}`);
  return {
    account,
    horizonUrl,
    healthUrl,
    runwayDays: positiveInt(env, "WATCHTOWER_W7_RUNWAY_DAYS", 30),
    spendWindowDays,
    failedSubmits: positiveInt(env, "WATCHTOWER_W7_FAILED_SUBMITS", 3),
    feeMultiple: positiveInt(env, "WATCHTOWER_W7_FEE_MULTIPLE", 10),
    healthFailures: positiveInt(env, "WATCHTOWER_W7_HEALTH_FAILURES", 3),
  };
}

/** W9: the per-poll verification budget. */
export function loadDepositCheck(env: Env): DepositCheckConfig {
  return { verifyPerPoll: positiveInt(env, "WATCHTOWER_W9_VERIFY_PER_POLL", 50) };
}

/** W10 thresholds, with conservative placeholders as defaults. */
export function loadAnomalyCheck(env: Env): AnomalyCheckConfig {
  const capSharePagePercent = positiveInt(env, "WATCHTOWER_W10_CAP_SHARE_PAGE_PERCENT", 10);
  const capShareCriticalPercent = positiveInt(env, "WATCHTOWER_W10_CAP_SHARE_CRITICAL_PERCENT", 25);
  if (capShareCriticalPercent > 100) throw new ConfigError(`WATCHTOWER_W10_CAP_SHARE_CRITICAL_PERCENT must be at most 100, got: ${capShareCriticalPercent}`);
  if (capSharePagePercent > capShareCriticalPercent) {
    throw new ConfigError("WATCHTOWER_W10_CAP_SHARE_PAGE_PERCENT must not exceed WATCHTOWER_W10_CAP_SHARE_CRITICAL_PERCENT");
  }
  return {
    volumeMultiple: positiveInt(env, "WATCHTOWER_W10_VOLUME_MULTIPLE", 10),
    volumeFloor: BigInt(positiveInt(env, "WATCHTOWER_W10_VOLUME_FLOOR_USDC", 1_000)) * 10_000_000n,
    capSharePagePercent,
    capShareCriticalPercent,
    positionsMultiple: positiveInt(env, "WATCHTOWER_W10_POSITIONS_MULTIPLE", 10),
    positionsFloor: positiveInt(env, "WATCHTOWER_W10_POSITIONS_FLOOR", 5),
    depositorPositions: positiveInt(env, "WATCHTOWER_W10_DEPOSITOR_POSITIONS", 3, 2),
  };
}

/** A planned entry may not expire later than this after the service starts. */
const MAX_PLANNED_DAYS = 30;

/**
 * W8: `WATCHTOWER_W8_PLANNED`, a JSON array of planned changes. Each entry
 * names one transaction (`{ id, txHash }`), or an event with its expected
 * fields and an expiry (`{ id, contract, event, fields, expires }`). An entry
 * that has already expired is kept and never matches, so a restart never
 * stops the service over a stale entry.
 */
export function loadConfigCheck(env: Env, nowMs: number = Date.now()): ConfigCheckConfig {
  const raw = optional(env, "WATCHTOWER_W8_PLANNED");
  if (raw === undefined) return { planned: [] };
  const fail = (what: string): never => {
    throw new ConfigError(`WATCHTOWER_W8_PLANNED${what}`);
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail(" must be a JSON array of planned changes");
  }
  if (!Array.isArray(parsed)) return fail(" must be a JSON array of planned changes");
  const ids = new Set<string>();
  const planned = parsed.map((entry: unknown, i): PlannedChange => {
    const e = entry as Record<string, unknown> | null;
    if (typeof e !== "object" || e === null || Array.isArray(e)) return fail(`[${i}] must be an object`);
    if (typeof e.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(e.id)) return fail(`[${i}].id must be 1 to 64 letters, digits, dots, dashes or underscores`);
    if (ids.has(e.id)) return fail(`[${i}].id ${e.id} is used twice`);
    ids.add(e.id);
    const at = `[${i}] (${e.id})`;
    if ("txHash" in e) {
      if (Object.keys(e).length !== 2) return fail(`${at} names a transaction, so it takes only id and txHash`);
      if (typeof e.txHash !== "string" || !/^[0-9a-f]{64}$/.test(e.txHash)) return fail(`${at}.txHash must be 64 lowercase hex characters`);
      return { id: e.id, txHash: e.txHash };
    }
    if (typeof e.contract !== "string" || !WATCHED_CONTRACTS.includes(e.contract as WatchedContract)) return fail(`${at}.contract must be "writz-lend" or "bitcoin-spv"`);
    const contract = e.contract as WatchedContract;
    const shape = typeof e.event === "string" ? CONFIG_EVENTS[contract][e.event] : undefined;
    if (shape === undefined) return fail(`${at}.event must be one of ${Object.keys(CONFIG_EVENTS[contract]).join(", ")}`);
    const event = e.event as string;
    if (typeof e.fields !== "object" || e.fields === null || Array.isArray(e.fields) || Object.keys(e.fields).length === 0) return fail(`${at}.fields must be an object with at least one field`);
    const fields: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(e.fields as Record<string, unknown>)) {
      if (k !== "caller" && !(k in shape.fields)) return fail(`${at}.fields.${k} is not a field of ${event}: use caller or ${Object.keys(shape.fields).join(", ") || "caller only"}`);
      if (v !== null && typeof v !== "string" && typeof v !== "boolean" && !(typeof v === "number" && Number.isSafeInteger(v))) return fail(`${at}.fields.${k} must be text, a boolean, a whole number or null`);
      fields[k] = v === null ? null : String(v);
    }
    const expiresMs = typeof e.expires === "string" ? Date.parse(e.expires) : NaN;
    if (Number.isNaN(expiresMs)) return fail(`${at}.expires must be an ISO 8601 time`);
    if (expiresMs - nowMs > MAX_PLANNED_DAYS * 86_400_000) return fail(`${at}.expires must be at most ${MAX_PLANNED_DAYS} days ahead`);
    const unknown = Object.keys(e).filter((k) => !["id", "contract", "event", "fields", "expires"].includes(k));
    if (unknown.length > 0) return fail(`${at} has unknown keys: ${unknown.join(", ")}`);
    return { id: e.id, contract, event, fields, expiresMs };
  });
  return { planned };
}

/** W11: its interval and per-run budget. */
export function loadCollateralCheck(env: Env): CollateralCheckConfig {
  const minutes = positiveInt(env, "WATCHTOWER_W11_EVERY_MINUTES", 10);
  if (minutes > 1_440) throw new ConfigError(`WATCHTOWER_W11_EVERY_MINUTES must be at most 1440, got: ${minutes}`);
  const checkPerRun = positiveInt(env, "WATCHTOWER_W11_CHECK_PER_RUN", 100);
  if (checkPerRun > 1_000) throw new ConfigError(`WATCHTOWER_W11_CHECK_PER_RUN must be at most 1000, got: ${checkPerRun}`);
  return { everyMs: minutes * 60_000, checkPerRun };
}

/** W12: its thresholds and per-run budgets. */
export function loadDefaultCheck(env: Env): DefaultCheckConfig {
  const unpaidBlocks = positiveInt(env, "WATCHTOWER_W12_UNPAID_BLOCKS", 1_008);
  const noLiquidationBlocks = positiveInt(env, "WATCHTOWER_W12_NO_LIQUIDATION_BLOCKS", 144);
  if (unpaidBlocks > 52_560) throw new ConfigError(`WATCHTOWER_W12_UNPAID_BLOCKS must be at most 52560, got: ${unpaidBlocks}`);
  if (noLiquidationBlocks >= unpaidBlocks) throw new ConfigError("WATCHTOWER_W12_NO_LIQUIDATION_BLOCKS must be below WATCHTOWER_W12_UNPAID_BLOCKS");
  const readsPerRun = positiveInt(env, "WATCHTOWER_W12_READS_PER_RUN", 200);
  if (readsPerRun > 1_000) throw new ConfigError(`WATCHTOWER_W12_READS_PER_RUN must be at most 1000, got: ${readsPerRun}`);
  const writeOffsPerRun = positiveInt(env, "WATCHTOWER_W12_WRITE_OFFS_PER_RUN", 10);
  if (writeOffsPerRun > 100) throw new ConfigError(`WATCHTOWER_W12_WRITE_OFFS_PER_RUN must be at most 100, got: ${writeOffsPerRun}`);
  const maxConsecutiveFailures = positiveInt(env, "WATCHTOWER_W12_MAX_CONSECUTIVE_FAILURES", 3);
  if (maxConsecutiveFailures > 100) throw new ConfigError(`WATCHTOWER_W12_MAX_CONSECUTIVE_FAILURES must be at most 100, got: ${maxConsecutiveFailures}`);
  const dailyFeeCapStroops = positiveInt(env, "WATCHTOWER_W12_DAILY_FEE_CAP_STROOPS", 200_000_000);
  if (dailyFeeCapStroops > 10_000_000_000) throw new ConfigError(`WATCHTOWER_W12_DAILY_FEE_CAP_STROOPS must be at most 10000000000, got: ${dailyFeeCapStroops}`);
  return { unpaidBlocks, noLiquidationBlocks, readsPerRun, writeOffsPerRun, maxConsecutiveFailures, dailyFeeCapStroops };
}

/** W14: its thresholds and per-run budget. */
export function loadLiquidationCheck(env: Env): LiquidationCheckConfig {
  const windowBlocks = positiveInt(env, "WATCHTOWER_W14_WINDOW_BLOCKS", 144);
  if (windowBlocks > 4_320) throw new ConfigError(`WATCHTOWER_W14_WINDOW_BLOCKS must be at most 4320, got: ${windowBlocks}`);
  const settleBlocks = positiveInt(env, "WATCHTOWER_W14_SETTLE_BLOCKS", 6);
  if (settleBlocks > 1_008) throw new ConfigError(`WATCHTOWER_W14_SETTLE_BLOCKS must be at most 1008, got: ${settleBlocks}`);
  // writz-lend opens no liquidation closer than 288 blocks to the time lock.
  const timelockBlocks = positiveInt(env, "WATCHTOWER_W14_TIMELOCK_BLOCKS", 144);
  if (timelockBlocks > 287) throw new ConfigError(`WATCHTOWER_W14_TIMELOCK_BLOCKS must be at most 287, got: ${timelockBlocks}`);
  const checkPerRun = positiveInt(env, "WATCHTOWER_W14_CHECK_PER_RUN", 100);
  if (checkPerRun > 1_000) throw new ConfigError(`WATCHTOWER_W14_CHECK_PER_RUN must be at most 1000, got: ${checkPerRun}`);
  return { windowBlocks, settleBlocks, timelockBlocks, checkPerRun };
}

/**
 * W13: `WATCHTOWER_W13_WRITZ_LEND_IDS`, the other writz-lend deployments, and
 * `WATCHTOWER_W13_PLANNED`, a JSON array of `{ id, pools, expires }`. An
 * entry that has already expired is kept and never matches, so a restart
 * never stops the service over a stale entry.
 */
export function loadLightClientCheck(env: Env, primaryLendId: string, nowMs: number = Date.now()): LightClientCheckConfig {
  const ids = (optional(env, "WATCHTOWER_W13_WRITZ_LEND_IDS") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  ids.forEach((id, i) => {
    if (!CONTRACT_ID_RE.test(id)) throw new ConfigError(`WATCHTOWER_W13_WRITZ_LEND_IDS entry ${i + 1} must be a Stellar contract ID (C...)`);
  });
  const otherLendIds = [...new Set(ids)].filter((id) => id !== primaryLendId);
  const raw = optional(env, "WATCHTOWER_W13_PLANNED");
  if (raw === undefined) return { otherLendIds, planned: [] };
  const fail = (what: string): never => {
    throw new ConfigError(`WATCHTOWER_W13_PLANNED${what}`);
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail(" must be a JSON array of planned light-client states");
  }
  if (!Array.isArray(parsed)) return fail(" must be a JSON array of planned light-client states");
  const watched = new Set([primaryLendId, ...otherLendIds]);
  const seen = new Set<string>();
  const planned = parsed.map((entry: unknown, i): LightClientPlan => {
    const e = entry as Record<string, unknown> | null;
    if (typeof e !== "object" || e === null || Array.isArray(e)) return fail(`[${i}] must be an object`);
    if (typeof e.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(e.id)) return fail(`[${i}].id must be 1 to 64 letters, digits, dots, dashes or underscores`);
    if (seen.has(e.id)) return fail(`[${i}].id ${e.id} is used twice`);
    seen.add(e.id);
    const at = `[${i}] (${e.id})`;
    const unknown = Object.keys(e).filter((k) => !["id", "pools", "expires"].includes(k));
    if (unknown.length > 0) return fail(`${at} has unknown keys: ${unknown.join(", ")}`);
    if (typeof e.pools !== "object" || e.pools === null || Array.isArray(e.pools) || Object.keys(e.pools).length < 2) return fail(`${at}.pools must map at least two writz-lend IDs to bitcoin-spv IDs`);
    const pools: Record<string, string> = {};
    for (const [lend, spv] of Object.entries(e.pools as Record<string, unknown>)) {
      if (!CONTRACT_ID_RE.test(lend)) return fail(`${at}.pools has a key that is not a Stellar contract ID (C...)`);
      if (!watched.has(lend)) return fail(`${at}.pools names ${lend}, which is neither WATCHTOWER_WRITZ_LEND_ID nor in WATCHTOWER_W13_WRITZ_LEND_IDS`);
      if (typeof spv !== "string" || !CONTRACT_ID_RE.test(spv)) return fail(`${at}.pools.${lend} must be a Stellar contract ID (C...)`);
      pools[lend] = spv;
    }
    const expiresMs = typeof e.expires === "string" ? Date.parse(e.expires) : NaN;
    if (Number.isNaN(expiresMs)) return fail(`${at}.expires must be an ISO 8601 time`);
    if (expiresMs - nowMs > MAX_PLANNED_DAYS * 86_400_000) return fail(`${at}.expires must be at most ${MAX_PLANNED_DAYS} days ahead`);
    return { id: e.id, pools, expiresMs };
  });
  return { otherLendIds, planned };
}

export const GUARDIAN_KEY_VAR = "WATCHTOWER_GUARDIAN_SECRET_KEY";
const DEFAULT_GUARDIAN_FEE_STROOPS = 100_000;
const MAX_GUARDIAN_FEE_STROOPS = 10_000_000;
const DEFAULT_GUARDIAN_MAX_RESOURCE_FEE_STROOPS = 10_000_000;
const MAX_GUARDIAN_MAX_RESOURCE_FEE_STROOPS = 100_000_000;

/**
 * Pause mode and the guardian key. The key is removed from `env` as soon as
 * it is read, in either mode, and parsed only in pause mode. No error names
 * or echoes its value.
 */
export function loadGuardian(env: Env): GuardianConfig {
  const secret = env[GUARDIAN_KEY_VAR]?.trim();
  delete env[GUARDIAN_KEY_VAR];
  const mode = optional(env, "WATCHTOWER_PAUSE_MODE") ?? "off";
  if (mode !== "on" && mode !== "off") throw new ConfigError(`WATCHTOWER_PAUSE_MODE must be "on" or "off", got: ${mode}`);
  if (mode === "off") return { pauseMode: false, keyIgnored: Boolean(secret) };
  if (!secret) throw new ConfigError(`${GUARDIAN_KEY_VAR} is not set: pause mode needs the guardian key`);
  const signer = GuardianSigner.fromSecret(secret);
  if (signer === null) throw new ConfigError(`${GUARDIAN_KEY_VAR} is not a Stellar secret key (S...)`);
  const feeStroops = positiveInt(env, "WATCHTOWER_GUARDIAN_FEE_STROOPS", DEFAULT_GUARDIAN_FEE_STROOPS, 100);
  if (feeStroops > MAX_GUARDIAN_FEE_STROOPS) throw new ConfigError(`WATCHTOWER_GUARDIAN_FEE_STROOPS must be at most ${MAX_GUARDIAN_FEE_STROOPS}, got: ${feeStroops}`);
  const maxResourceFeeStroops = positiveInt(env, "WATCHTOWER_GUARDIAN_MAX_RESOURCE_FEE_STROOPS", DEFAULT_GUARDIAN_MAX_RESOURCE_FEE_STROOPS, 10_000);
  if (maxResourceFeeStroops > MAX_GUARDIAN_MAX_RESOURCE_FEE_STROOPS) {
    throw new ConfigError(`WATCHTOWER_GUARDIAN_MAX_RESOURCE_FEE_STROOPS must be at most ${MAX_GUARDIAN_MAX_RESOURCE_FEE_STROOPS}, got: ${maxResourceFeeStroops}`);
  }
  return { pauseMode: true, signer, feeStroops, maxResourceFeeStroops };
}

export const WRITE_OFF_KEY_VAR = "WATCHTOWER_WRITE_OFF_SECRET_KEY";

/** Read a secret variable and remove it from `env` at once. */
function takeSecret(env: Env, key: string): string | undefined {
  const value = env[key]?.trim();
  delete env[key];
  return value ? value : undefined;
}

/**
 * The write-off job and its key. The key is removed from `env` as soon as it
 * is read; the job is off when it is unset. No error names or echoes its
 * value.
 */
export function loadWriteOff(env: Env, secret: string | undefined = takeSecret(env, WRITE_OFF_KEY_VAR)): WriteOffConfig {
  if (secret === undefined) return { enabled: false };
  const signer = WriteOffSigner.fromSecret(secret);
  if (signer === null) throw new ConfigError(`${WRITE_OFF_KEY_VAR} is not a Stellar secret key (S...)`);
  const feeStroops = positiveInt(env, "WATCHTOWER_WRITE_OFF_FEE_STROOPS", DEFAULT_GUARDIAN_FEE_STROOPS, 100);
  if (feeStroops > MAX_GUARDIAN_FEE_STROOPS) throw new ConfigError(`WATCHTOWER_WRITE_OFF_FEE_STROOPS must be at most ${MAX_GUARDIAN_FEE_STROOPS}, got: ${feeStroops}`);
  const maxResourceFeeStroops = positiveInt(env, "WATCHTOWER_WRITE_OFF_MAX_RESOURCE_FEE_STROOPS", DEFAULT_GUARDIAN_MAX_RESOURCE_FEE_STROOPS, 10_000);
  if (maxResourceFeeStroops > MAX_GUARDIAN_MAX_RESOURCE_FEE_STROOPS) {
    throw new ConfigError(`WATCHTOWER_WRITE_OFF_MAX_RESOURCE_FEE_STROOPS must be at most ${MAX_GUARDIAN_MAX_RESOURCE_FEE_STROOPS}, got: ${maxResourceFeeStroops}`);
  }
  return { enabled: true, signer, feeStroops, maxResourceFeeStroops };
}

/**
 * The dead-man switch heartbeat, off when no URL is set. The URL is removed
 * from `env` once read, as it carries the monitor's token; errors never
 * show it.
 */
export function loadHeartbeat(env: Env, url: string | undefined = takeSecret(env, "WATCHTOWER_HEARTBEAT_URL")): HeartbeatConfig | undefined {
  const method = (optional(env, "WATCHTOWER_HEARTBEAT_METHOD") ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "POST") throw new ConfigError(`WATCHTOWER_HEARTBEAT_METHOD must be "GET" or "POST", got: ${method}`);
  if (url === undefined) return undefined;
  if (httpUrl(url, "WATCHTOWER_HEARTBEAT_URL").protocol !== "https:") throw new ConfigError("WATCHTOWER_HEARTBEAT_URL must be https");
  return { url, method };
}

export function loadConfig(env: Env): Config {
  // First, so the keys and the token leave the environment even when another value is invalid.
  const writeOffSecret = takeSecret(env, WRITE_OFF_KEY_VAR);
  const heartbeatUrl = takeSecret(env, "WATCHTOWER_HEARTBEAT_URL");
  const guardian = loadGuardian(env);
  const writeOff = loadWriteOff(env, writeOffSecret);
  const heartbeat = loadHeartbeat(env, heartbeatUrl);
  if (writeOff.enabled && guardian.pauseMode && writeOff.signer.publicKey === guardian.signer.publicKey) {
    throw new ConfigError(`${WRITE_OFF_KEY_VAR} is the guardian key; the write-off job needs its own account`);
  }
  const network = required(env, "WATCHTOWER_NETWORK");
  if (network !== "signet" && network !== "mainnet") throw new ConfigError(`WATCHTOWER_NETWORK must be "signet" or "mainnet", got: ${network}`);

  const sources = parseSources(required(env, "WATCHTOWER_SOURCES"));
  const relayerSources = required(env, "WATCHTOWER_RELAYER_SOURCES")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  relayerSources.forEach((u, i) => httpUrl(u, `WATCHTOWER_RELAYER_SOURCES entry ${i + 1}`));

  const stellarRpcUrl = required(env, "STELLAR_RPC_URL");
  httpUrl(stellarRpcUrl, "STELLAR_RPC_URL");

  const sinkKind = optional(env, "WATCHTOWER_ALERT_SINK") ?? "webhook";
  let alertSink: AlertSinkConfig;
  if (sinkKind === "log") {
    if (network === "mainnet") throw new ConfigError("WATCHTOWER_ALERT_SINK=log is for local runs only and is refused on mainnet");
    alertSink = { kind: "log" };
  } else if (sinkKind === "webhook") {
    const url = required(env, "WATCHTOWER_ALERT_WEBHOOK_URL");
    if (httpUrl(url, "WATCHTOWER_ALERT_WEBHOOK_URL").protocol !== "https:") throw new ConfigError("WATCHTOWER_ALERT_WEBHOOK_URL must be https");
    const format = optional(env, "WATCHTOWER_ALERT_FORMAT") ?? "discord";
    if (format !== "discord" && format !== "slack") throw new ConfigError(`WATCHTOWER_ALERT_FORMAT must be "discord" or "slack", got: ${format}`);
    alertSink = { kind: "webhook", url, format };
  } else {
    throw new ConfigError(`WATCHTOWER_ALERT_SINK must be "webhook" or "log", got: ${sinkKind}`);
  }

  const startLedgerRaw = optional(env, "WATCHTOWER_START_LEDGER");
  const writzLendId = contractId(env, "WATCHTOWER_WRITZ_LEND_ID");
  const defaults = loadDefaultCheck(env);
  if (writeOff.enabled && defaults.dailyFeeCapStroops < writeOff.feeStroops + writeOff.maxResourceFeeStroops) {
    throw new ConfigError("WATCHTOWER_W12_DAILY_FEE_CAP_STROOPS must allow at least one write-off at its highest fee: the fee bid plus the resource-fee cap");
  }
  return {
    network,
    sources,
    relayerSources,
    stellarRpcUrl,
    stellarNetworkPassphrase: optional(env, "STELLAR_NETWORK_PASSPHRASE") ?? TESTNET_PASSPHRASE,
    bitcoinSpvId: contractId(env, "WATCHTOWER_BITCOIN_SPV_ID"),
    writzLendId,
    pollIntervalMs: positiveInt(env, "WATCHTOWER_POLL_INTERVAL_MS", 60_000, 5_000),
    requestTimeoutMs: positiveInt(env, "WATCHTOWER_REQUEST_TIMEOUT_MS", 10_000, 100),
    blindAfterRuns: positiveInt(env, "WATCHTOWER_BLIND_AFTER_RUNS", 3),
    realertAfterMs: positiveInt(env, "WATCHTOWER_REALERT_AFTER_MS", 3_600_000, 60_000),
    statePath: optional(env, "WATCHTOWER_STATE_PATH") ?? "./data/watchtower.sqlite",
    port: positiveInt(env, "WATCHTOWER_PORT", 8080),
    startLedger: startLedgerRaw === undefined ? undefined : positiveInt(env, "WATCHTOWER_START_LEDGER", 1),
    alertSink,
    chain: loadChainChecks(env),
    relayer: loadRelayerCheck(env),
    deposits: loadDepositCheck(env),
    anomaly: loadAnomalyCheck(env),
    configChanges: loadConfigCheck(env),
    collateral: loadCollateralCheck(env),
    defaults,
    liquidations: loadLiquidationCheck(env),
    lightClients: loadLightClientCheck(env, writzLendId),
    guardian,
    writeOff,
    heartbeat,
  };
}
