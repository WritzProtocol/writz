import type { SourceConfig } from "./config.ts";

/**
 * Startup guards that need no network. A watchtower that reads the same
 * Bitcoin source as the relayer would share its failures, and a quorum of
 * copies of one provider is not a quorum.
 */

export const MIN_SOURCES = 3;

export class IsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IsolationError";
  }
}

/** Lowercase hostname without port or trailing dot. */
export function hostOf(url: string): string {
  return new URL(url).hostname.toLowerCase().replace(/\.$/, "");
}

/** The same host, or one is a subdomain of the other (`mempool.space` and `signet.mempool.space`). */
export function hostsOverlap(a: string, b: string): boolean {
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

export function checkIsolation(sources: readonly SourceConfig[], relayerSources: readonly string[]): void {
  if (sources.length < MIN_SOURCES) {
    throw new IsolationError(`WATCHTOWER_SOURCES has ${sources.length} source(s); at least ${MIN_SOURCES} are required for a majority quorum`);
  }
  if (relayerSources.length === 0) {
    throw new IsolationError("WATCHTOWER_RELAYER_SOURCES is empty; list every Bitcoin source the relayers read so the watchtower can refuse them");
  }

  const labels = new Set<string>();
  for (const s of sources) {
    if (labels.has(s.label)) throw new IsolationError(`two sources are labelled "${s.label}"; labels must be unique`);
    labels.add(s.label);
  }

  const relayerHosts = relayerSources.map(hostOf);
  for (const s of sources) {
    const host = hostOf(s.url);
    const clash = relayerHosts.find((r) => hostsOverlap(host, r));
    if (clash !== undefined) {
      throw new IsolationError(`source "${s.label}" shares host ${host} with a relayer source (${clash}); the watchtower must read Bitcoin from sources the relayers do not use`);
    }
  }

  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      const a = sources[i]!;
      const b = sources[j]!;
      if (hostsOverlap(hostOf(a.url), hostOf(b.url))) {
        throw new IsolationError(`sources "${a.label}" and "${b.label}" share host ${hostOf(a.url)}; each source must be a different provider`);
      }
    }
  }
}
