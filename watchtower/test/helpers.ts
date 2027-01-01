import { Contract, nativeToScVal, type rpc, scValToNative, type xdr } from "@stellar/stellar-sdk";
import type { HostCertificate, HostProbe } from "../src/aliases.ts";
import { QuorumReads } from "../src/bitcoin/reads.ts";
import type { BitcoinSource, BlockHeader, Outspend, Tx } from "../src/bitcoin/source.ts";
import type { CheckContext } from "../src/checks/types.ts";
import { silentLogger } from "../src/log.ts";
import type { HorizonReader } from "../src/stellar/horizon.ts";
import { internalHash } from "../src/stellar/spv.ts";
import { SourceUnavailable } from "../src/bitcoin/source.ts";
import { type Config, loadAnomalyCheck, loadChainChecks, loadCollateralCheck, loadConfigCheck, loadDefaultCheck, loadLiquidationCheck, loadDepositCheck, loadRelayerCheck } from "../src/config.ts";
import type { StellarReader } from "../src/stellar/rpc.ts";

export const SIGNET_GENESIS = "00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6";
export const SIGNET_BLOCK_1 = "00000086d6b2636cb2a392d45edc4ec544a10024d30141c9adf4bfd9de533b53";
export const MAINNET_GENESIS = "000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f";

export const LEND_ID = "CBI4AGULYDCCNYHKAC5HBCIF7X3YEZCYFXLYVLQWUOKPLXWO7LJCKG4Q";
export const SPV_ID = "CCCQXNWQGLAAVGOB7YCZNWNHIC456LZXML55Z65OOXRTAZ5BIPNIZ3HB";
/** The testnet header relayer account, whose recorded Horizon answers are in `fixtures/horizon/`. */
export const RELAYER = "GCNBKRZO5T24SF7EPLVUABSFO76TFWXJBIHKL4TH6ZAX7IJOFRQ5GWN4";

/** A fetch that answers from a handler and records every call. */
export function fakeFetch(handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { fetch: fn, calls };
}

type Answer<T> = T | Error | (() => T | Promise<T>);

/** A programmable source. Unset answers make it unavailable. */
export class FakeSource implements BitcoinSource {
  readonly kind = "esplora" as const;
  readonly host: string;
  hashes = new Map<number, Answer<string | null>>();
  tip: Answer<number> = 0;
  txs = new Map<string, Answer<Tx | null>>();
  outspends = new Map<string, Answer<Outspend>>();
  headers = new Map<string, Answer<BlockHeader | null>>();

  constructor(
    readonly label: string,
    network: "signet" | "mainnet" | "custom-signet" | "down" = "signet",
  ) {
    this.host = `${label}.example`;
    if (network === "signet") {
      this.hashes.set(0, SIGNET_GENESIS);
      this.hashes.set(1, SIGNET_BLOCK_1);
    } else if (network === "custom-signet") {
      this.hashes.set(0, SIGNET_GENESIS);
      this.hashes.set(1, "11".repeat(32));
    } else if (network === "mainnet") {
      this.hashes.set(0, MAINNET_GENESIS);
    }
  }

  private async answer<T>(a: Answer<T> | undefined): Promise<T> {
    if (a === undefined) throw new SourceUnavailable(this.label, "no answer configured");
    if (a instanceof Error) throw a;
    if (typeof a === "function") return (a as () => T | Promise<T>)();
    return a;
  }

  tipHeight() {
    return this.answer(this.tip);
  }
  blockHashAt(height: number) {
    return this.answer(this.hashes.get(height));
  }
  header(hash: string) {
    return this.answer(this.headers.get(hash));
  }
  tx(txid: string) {
    return this.answer(this.txs.get(txid));
  }
  outspend(txid: string, vout: number) {
    return this.answer(this.outspends.get(`${txid}:${vout}`));
  }
}

/** A certificate for the given names, as `getPeerCertificate` reports it. */
export function certFor(...names: string[]): HostCertificate {
  return { subject: { CN: names[0]! }, subjectaltname: names.map((n) => `DNS:${n}`).join(", ") } as HostCertificate;
}

/** What a host resolves to and serves. An Error is thrown, "hang" never answers, and an unset value fails. */
export interface FakeHost {
  addresses?: string[] | Error | "hang";
  certificate?: HostCertificate | Error | "hang";
}

/** A host probe answering from a table and recording every call. A host not listed fails. */
export class FakeProbe implements HostProbe {
  calls: string[] = [];
  constructor(readonly hosts: Record<string, FakeHost>) {}

  private async answer<T>(value: T | Error | "hang" | undefined): Promise<T> {
    if (value === "hang") return new Promise<T>(() => {});
    if (value === undefined) throw new Error("no answer configured");
    if (value instanceof Error) throw value;
    return value as T;
  }
  addresses(host: string) {
    this.calls.push(`addresses ${host}`);
    return this.answer(this.hosts[host]?.addresses);
  }
  certificate(host: string, port: number) {
    this.calls.push(`certificate ${host}:${port}`);
    return this.answer(this.hosts[host]?.certificate);
  }
}

export interface FakeEvent {
  id: string;
  ledger: number;
  /** Defaults to a `deposit` topic and the ledger as the value. */
  topic?: xdr.ScVal[];
  value?: xdr.ScVal;
  /** Defaults to 2026-12-01T00:00:00Z. */
  closedAt?: string;
  /** Defaults to true; `null` leaves the field out, as current RPC does. */
  inSuccessfulContractCall?: boolean | null;
  /** The emitting contract; defaults to writz-lend. */
  contractId?: string;
}

/** An RPC paging cursor (and event id) in the real format: a TOID with the ledger in its upper 32 bits, then an index. */
export function rpcCursor(ledger: number, index = 0): string {
  return `${((BigInt(ledger) << 32n) | BigInt(index)).toString().padStart(19, "0")}-0000000000`;
}

/** The cursor RPC returns once it has scanned every ledger up to and including `ledger`. */
export function endCursor(ledger: number): string {
  return `${((BigInt(ledger + 1) << 32n) - 1n).toString().padStart(19, "0")}-4294967295`;
}

/** A Stellar RPC stand-in holding a list of writz-lend events. */
export class FakeStellar implements StellarReader {
  passphrase = "Test SDF Network ; September 2015";
  oldestLedger = 100;
  latestLedger = 200;
  events: FakeEvent[] = [];
  requests: rpc.Api.GetEventsRequest[] = [];
  failEvents = false;
  /**
   * Simulated reads, keyed `contract.method`, or `contract.method(arg)` for a
   * call with arguments. A function is called on each read; an Error is thrown.
   */
  reads = new Map<string, unknown>();
  /** Ledger that last wrote the contract-data entry asked for; an Error makes the read fail. */
  lastModified: number | null | Error = null;
  /** Close time in milliseconds of each ledger the fake RPC serves. */
  closeTimes = new Map<number, number>();
  /** Persistent contract-data values, keyed `contract.key` with the key as native JSON. */
  data = new Map<string, unknown>();
  /** Ledgers one getEvents request scans at most, like the real RPC; unset scans to the latest. */
  scanWindow: number | undefined;

  async networkPassphrase() {
    return this.passphrase;
  }
  async retention() {
    return { oldestLedger: this.oldestLedger, latestLedger: this.latestLedger };
  }
  async simulateRead(contractId: string, method: string, args: xdr.ScVal[] = []) {
    const arg = (a: xdr.ScVal) => {
      const v: unknown = scValToNative(a);
      if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
      // An `Outpoint` argument reads `<txid hex>:<vout>`.
      if (typeof v === "object" && v !== null && "txid" in v && "vout" in v && v.txid instanceof Uint8Array) return `${Buffer.from(v.txid).toString("hex")}:${String(v.vout)}`;
      return String(v);
    };
    const key = args.length === 0 ? `${contractId}.${method}` : `${contractId}.${method}(${args.map(arg).join(",")})`;
    if (!this.reads.has(key)) throw new Error("contract not found");
    const value = this.reads.get(key);
    if (value instanceof Error) throw value;
    return typeof value === "function" ? (value as () => unknown)() : value;
  }
  async contractData(contractId: string, key: xdr.ScVal) {
    const name = `${contractId}.${JSON.stringify(scValToNative(key))}`;
    const value = this.data.get(name);
    if (value instanceof Error) throw value;
    return value ?? null;
  }
  /** Hash and last writer of persistent entries, keyed `contract.key` like `data`; an Error makes the read fail. */
  entryHashes = new Map<string, { hash: string; lastModified: number } | Error>();
  async contractDataHash(contractId: string, key: xdr.ScVal) {
    const value = this.entryHashes.get(`${contractId}.${JSON.stringify(scValToNative(key))}`);
    if (value instanceof Error) throw value;
    return value ?? null;
  }
  async contractDataLastModified() {
    if (this.lastModified instanceof Error) throw this.lastModified;
    return this.lastModified;
  }
  async ledgerCloseTime(ledger: number) {
    const start = Math.max(ledger, this.oldestLedger);
    const closedAtMs = this.closeTimes.get(start);
    if (closedAtMs === undefined) throw new Error(`no ledger ${start}`);
    return { closedAtMs, retained: start === ledger };
  }
  async getEvents(request: rpc.Api.GetEventsRequest): Promise<rpc.Api.GetEventsResponse> {
    this.requests.push(request);
    if (this.failEvents) throw new Error("rpc down");
    const limit = request.limit ?? 100;
    const indexed = this.events.map((e, i) => ({ e, cursor: rpcCursor(e.ledger, i) }));
    // A cursor at the end of a ledger continues with the next one.
    const fromLedger =
      request.cursor !== undefined
        ? Number(BigInt(request.cursor.split("-")[0]!) >> 32n) + (request.cursor.endsWith("-4294967295") ? 1 : 0)
        : (request.startLedger ?? 0);
    const scanTo = this.scanWindow === undefined ? this.latestLedger : Math.min(this.latestLedger, fromLedger + this.scanWindow - 1);
    const matching = indexed.filter(({ e, cursor }) => (request.cursor !== undefined ? cursor > request.cursor : e.ledger >= fromLedger) && e.ledger <= scanTo);
    const page = matching.slice(0, limit);
    return {
      events: page.map(({ e }) => ({
        id: e.id,
        type: "contract",
        ledger: e.ledger,
        ledgerClosedAt: e.closedAt ?? "2026-12-01T00:00:00Z",
        transactionIndex: 0,
        operationIndex: 0,
        ...(e.inSuccessfulContractCall === null ? {} : { inSuccessfulContractCall: e.inSuccessfulContractCall ?? true }),
        txHash: "ab".repeat(32),
        contractId: new Contract(e.contractId ?? LEND_ID),
        topic: e.topic ?? [nativeToScVal("deposit", { type: "symbol" })],
        value: e.value ?? nativeToScVal(e.ledger, { type: "u32" }),
      })) as rpc.Api.GetEventsResponse["events"],
      cursor: page.length === limit ? page.at(-1)!.cursor : endCursor(scanTo),
      latestLedger: this.latestLedger,
      oldestLedger: this.oldestLedger,
      latestLedgerCloseTime: "",
      oldestLedgerCloseTime: "",
    };
  }
}

export function baseConfig(overrides: Partial<Config> = {}): Config {
  return {
    network: "signet",
    sources: [
      { kind: "esplora", url: "https://a.example/signet/api", label: "a" },
      { kind: "esplora", url: "https://b.example/signet/api", label: "b" },
      { kind: "bitcoin-core", url: "http://user:secret@10.0.0.5:38332", label: "own-node" },
    ],
    relayerSources: ["https://mempool.space/signet/api", "https://blockstream.info/signet/api"],
    stellarRpcUrl: "https://soroban-testnet.stellar.org",
    stellarNetworkPassphrase: "Test SDF Network ; September 2015",
    bitcoinSpvId: SPV_ID,
    writzLendId: LEND_ID,
    pollIntervalMs: 60_000,
    requestTimeoutMs: 1_000,
    blindAfterRuns: 3,
    realertAfterMs: 3_600_000,
    statePath: ":memory:",
    port: 0,
    startLedger: undefined,
    alertSink: { kind: "log" },
    chain: loadChainChecks({}),
    relayer: loadRelayerCheck({ WATCHTOWER_RELAYER_ACCOUNT: RELAYER, WATCHTOWER_HORIZON_URL: "https://horizon.example" }),
    deposits: loadDepositCheck({}),
    anomaly: loadAnomalyCheck({}),
    configChanges: loadConfigCheck({}),
    collateral: loadCollateralCheck({}),
    defaults: loadDefaultCheck({}),
    lightClients: { otherLendIds: [], planned: [] },
    liquidations: loadLiquidationCheck({}),
    guardian: { pauseMode: false, keyIgnored: false },
    writeOff: { enabled: false },
    heartbeat: undefined,
    ...overrides,
  };
}

/** A check context over the given sources and Stellar fake, recording why a run was inconclusive. */
export async function checkContext(stellar: FakeStellar, sources: BitcoinSource[], now: Date) {
  const bitcoin = new QuorumReads(sources, "signet", 100, silentLogger);
  await bitcoin.verifyNetworks();
  const inconclusive: string[] = [];
  const ctx: CheckContext = {
    now,
    network: "signet",
    bitcoin,
    stellar,
    contracts: { bitcoinSpv: SPV_ID, writzLend: LEND_ID },
    log: silentLogger,
    inconclusive: (reason) => void inconclusive.push(reason),
  };
  return { ctx, inconclusive };
}

/** A display-order hash as bitcoin-spv returns it: internal byte order, as a Buffer. */
export function contractHash(display: string): Buffer {
  return Buffer.from(internalHash(display));
}

/** A distinct display-order block hash for a height, and a variant of it on another branch. */
export function hashAt(height: number, branch = "a"): string {
  return (branch.repeat(4) + height.toString(16).padStart(8, "0")).padEnd(64, "0");
}

/** A Horizon stand-in for startup: a network and the accounts that exist. */
export class FakeHorizon implements HorizonReader {
  passphrase: string | Error = "Test SDF Network ; September 2015";
  accounts = new Set<string>([RELAYER]);
  async networkPassphrase() {
    if (this.passphrase instanceof Error) throw this.passphrase;
    return this.passphrase;
  }
  async account(id: string) {
    return this.accounts.has(id) ? { balanceStroops: 0n, sellingLiabilitiesStroops: 0n, subentryCount: 0, numSponsoring: 0, numSponsored: 0 } : null;
  }
  async baseReserveStroops() {
    return 5_000_000n;
  }
  async transactions() {
    return [];
  }
}
