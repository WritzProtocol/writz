import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { checkServerIdentity, connect, type PeerCertificate } from "node:tls";
import type { SourceConfig } from "./config.ts";
import { hostOf } from "./isolation.ts";
import type { Logger } from "./log.ts";

/**
 * Finds a source that is a relayer source, or another source, under another
 * name. `checkIsolation` compares names only; this compares what they lead to.
 * Two hosts are one service when:
 *
 * - the certificate one of them serves is valid for the other, or
 * - they share an address. Cloudflare's are left out: it serves unrelated
 *   customers from one address, so there only the certificates count.
 *
 * It cannot see one operator behind unrelated names, hosts and certificates.
 */

/** Time a host has to answer, kept short because every poll may wait for it. */
export const PROBE_TIMEOUT_MS = 5_000;

/** Cloudflare's published ranges: https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6, read 2027-01-01. */
const CLOUDFLARE_RANGES = [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",
  "2400:cb00::/32",
  "2606:4700::/32",
  "2803:f800::/32",
  "2405:b500::/32",
  "2405:8100::/32",
  "2a06:98c0::/29",
  "2c0f:f248::/32",
];

const family = (address: string) => (isIP(address) === 6 ? "ipv6" : "ipv4");

const cloudflare = new BlockList();
for (const range of CLOUDFLARE_RANGES) {
  const [network, prefix] = range.split("/") as [string, string];
  cloudflare.addSubnet(network, Number(prefix), family(network));
}

/** The names a certificate is valid for. */
export type HostCertificate = Pick<PeerCertificate, "subject" | "subjectaltname">;

/** What the guard asks the network. Either read may fail. */
export interface HostProbe {
  addresses(host: string): Promise<string[]>;
  /** The certificate served at `host:port`, already verified for that host. */
  certificate(host: string, port: number): Promise<HostCertificate>;
}

/** The real probe: the system resolver and one TLS handshake, with no request sent. */
export function networkProbe(timeoutMs: number = PROBE_TIMEOUT_MS): HostProbe {
  return {
    addresses: async (host) => (await lookup(host, { all: true })).map((a) => a.address),
    certificate: (host, port) =>
      new Promise((resolve, reject) => {
        // TLS server names are host names only: an IP address is not sent as one.
        const socket = connect({ host, port, ...(isIP(host) === 0 ? { servername: host } : {}) });
        const timer = setTimeout(() => socket.destroy(new Error("timed out")), timeoutMs);
        socket.once("secureConnect", () => {
          resolve(socket.getPeerCertificate());
          socket.destroy();
        });
        socket.on("error", reject);
        socket.once("close", () => {
          clearTimeout(timer);
          reject(new Error("connection closed"));
        });
      }),
  };
}

interface Endpoint {
  host: string;
  port: number;
  tls: boolean;
  /** How messages name it: never the URL, which can carry credentials. */
  name: string;
}

interface Source extends Endpoint {
  label: string;
}

/** What is known of a host. A field is undefined while the host has not answered for it. */
interface Evidence {
  addresses?: Set<string>;
  certificate?: HostCertificate;
  missing: ("addresses" | "certificate")[];
  errors: string[];
}

function endpoint(url: string, name: (host: string) => string): Endpoint {
  const { protocol, port } = new URL(url);
  const tls = protocol === "https:";
  const host = hostOf(url).replace(/^\[(.*)\]$/, "$1");
  return { host, port: port === "" ? (tls ? 443 : 80) : Number(port), tls, name: name(host) };
}

const idOf = (e: Endpoint) => `${e.host}|${e.port}`;

export class AliasGuard {
  private readonly sources: Source[];
  private readonly relayers: Endpoint[];
  /** Sources already let through: in a pair, the one that is not is refused. */
  private readonly admitted = new Set<string>();
  private readonly refused = new Map<string, string>();
  /** Pairs compared with all their evidence. Every other pair is retried. */
  private readonly settled = new Set<string>();
  /** What was last logged as missing for each host, so a host that stays down is logged once. */
  private readonly reported = new Map<string, string>();

  constructor(
    sources: readonly SourceConfig[],
    relayerSources: readonly string[],
    private readonly probe: HostProbe,
    private readonly timeoutMs: number,
    private readonly log: Logger,
  ) {
    this.sources = sources.map((s) => ({ label: s.label, ...endpoint(s.url, (host) => `source "${s.label}" (${host})`) }));
    const relayers = relayerSources.map((url) => endpoint(url, (host) => `the relayer source ${host}`));
    this.relayers = [...new Map(relayers.map((r) => [idOf(r), r])).values()];
  }

  /**
   * Compare the sources that answer with the relayer sources and with each
   * other. Returns every refused source with the reason; a refusal is final.
   * Missing evidence never refuses: it is logged, and the pair is compared
   * again on the next call. Takes at most `timeoutMs`, and never throws for a
   * host that does not answer.
   */
  async check(answering: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const active = this.sources.filter((s) => answering.includes(s.label) && !this.refused.has(s.label));
    const pairs: [Source, Endpoint | Source][] = [
      ...active.flatMap((s) => this.relayers.map((r): [Source, Endpoint] => [s, r])),
      ...active.flatMap((a, i) => active.slice(i + 1).map((b): [Source, Source] => (this.admitted.has(b.label) && !this.admitted.has(a.label) ? [a, b] : [b, a]))),
    ].filter(([a, b]) => !this.settled.has(pairKey(a, b)));

    const hosts = new Map(pairs.flat().map((e) => [idOf(e), e]));
    const evidence = new Map(await Promise.all([...hosts].map(async ([id, e]) => [id, await this.gather(e)] as const)));
    for (const [id, e] of hosts) this.report(id, e, evidence.get(id)!);

    for (const [source, other] of pairs) {
      if (this.refused.has(source.label) || ("label" in other && this.refused.has(other.label))) continue;
      const a = evidence.get(idOf(source))!;
      const b = evidence.get(idOf(other))!;
      const why = sameService(source, a, other, b);
      if (why !== null) {
        this.refused.set(source.label, `${source.name} is the same service as ${other.name}: ${why}`);
      } else if (a.missing.length === 0 && b.missing.length === 0) {
        this.settled.add(pairKey(source, other));
        this.reportSharedEdge(source, a, other, b);
      }
    }
    for (const s of active) if (!this.refused.has(s.label)) this.admitted.add(s.label);
    return this.refused;
  }

  private async gather(e: Endpoint): Promise<Evidence> {
    const [addresses, certificate] = await Promise.allSettled([
      this.bounded(this.probe.addresses(e.host)).then((found) => {
        if (found.length === 0) throw new Error("no address");
        return new Set(found.map((a) => a.replace(/^::ffff:(?=[\d.]+$)/i, "")));
      }),
      e.tls ? this.bounded(this.probe.certificate(e.host, e.port)) : undefined,
    ]);
    const evidence: Evidence = { missing: [], errors: [] };
    if (addresses.status === "fulfilled") evidence.addresses = addresses.value;
    else miss(evidence, "addresses", addresses.reason);
    if (certificate.status === "fulfilled") evidence.certificate = certificate.value;
    else miss(evidence, "certificate", certificate.reason);
    return evidence;
  }

  private async bounded<T>(read: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed out")), this.timeoutMs);
    });
    try {
      return await Promise.race([read, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private report(id: string, e: Endpoint, { missing, errors }: Evidence): void {
    const state = missing.join();
    if (state === (this.reported.get(id) ?? "")) return;
    this.reported.set(id, state);
    if (missing.length === 0) this.log.info("host now checked for aliases", { host: e.host });
    else this.log.warn("host not fully checked for aliases, which does not prove it independent; retried on every poll", { host: e.host, missing, errors });
  }

  /** Two hosts on one Cloudflare address are accepted, never silently. */
  private reportSharedEdge(source: Source, a: Evidence, other: Endpoint, b: Evidence): void {
    const address = sharedAddresses(a, b)[0];
    if (address === undefined) return;
    const hosts = [source.host, other.host];
    if (a.certificate !== undefined && b.certificate !== undefined) this.log.info("hosts share a Cloudflare address and serve unrelated certificates: accepted", { hosts, address });
    else this.log.warn("hosts share a Cloudflare address and plain http leaves no certificate to tell them apart: accepted, check them by hand", { hosts, address });
  }
}

const pairKey = (source: Source, other: Endpoint | Source) => ("label" in other ? [source.label, other.label].sort().join(" ") : `${source.label} ${idOf(other)}`);

function miss(evidence: Evidence, what: "addresses" | "certificate", reason: unknown): void {
  evidence.missing.push(what);
  evidence.errors.push(`${what}: ${reason instanceof Error ? reason.message : String(reason)}`);
}

const sharedAddresses = (a: Evidence, b: Evidence) => [...(a.addresses ?? [])].filter((address) => b.addresses?.has(address));

function sameService(a: Endpoint, ea: Evidence, b: Endpoint, eb: Evidence): string | null {
  const covers = (certificate: HostCertificate | undefined, host: string) => certificate !== undefined && checkServerIdentity(host, certificate as PeerCertificate) === undefined;
  if (covers(ea.certificate, b.host)) return `the certificate of ${a.host} is valid for ${b.host}`;
  if (covers(eb.certificate, a.host)) return `the certificate of ${b.host} is valid for ${a.host}`;
  const own = sharedAddresses(ea, eb).find((address) => !cloudflare.check(address, family(address)));
  return own === undefined ? null : `both resolve to ${own}`;
}
