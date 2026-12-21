import { StrKey } from "@stellar/stellar-sdk";
import type { BitcoinNetwork } from "./bitcoin/network.ts";
import type { SourceKind } from "./bitcoin/source.ts";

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

export function loadConfig(env: Env): Config {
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
  return {
    network,
    sources,
    relayerSources,
    stellarRpcUrl,
    stellarNetworkPassphrase: optional(env, "STELLAR_NETWORK_PASSPHRASE") ?? TESTNET_PASSPHRASE,
    bitcoinSpvId: contractId(env, "WATCHTOWER_BITCOIN_SPV_ID"),
    writzLendId: contractId(env, "WATCHTOWER_WRITZ_LEND_ID"),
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
  };
}
