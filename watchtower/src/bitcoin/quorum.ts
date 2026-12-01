import type { BitcoinSource } from "./source.ts";

/**
 * Quorum over the configured Bitcoin sources.
 *
 * A value counts only when a strict majority of the CONFIGURED sources (not
 * of the ones that answered) report it. With three sources two must agree, so
 * one source can never decide alone, even while the other two are down.
 * Without a majority the result is unknown: a check must treat it as neither
 * a pass nor a failure.
 */

export type Vote<T> = { label: string; ok: true; value: T } | { label: string; ok: false; error: string };

export type QuorumResult<T> =
  | {
      ok: true;
      value: T;
      /** Labels of the sources that reported `value`. */
      agreeing: string[];
      /** Sources that answered something else. Reported, never trusted. */
      dissenting: { label: string; value: T }[];
      /** Sources that gave no usable answer. */
      unavailable: { label: string; error: string }[];
    }
  | { ok: false; votes: Vote<T>[] };

/** A canonical, order-stable key for comparing values from different sources. */
export function canonicalKey(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v === "bigint") return `${v.toString()}n`;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    return v;
  }) ?? "undefined";
}

/**
 * Decide from votes. `keyOf` projects what must agree (for example only the
 * spend status of an output, when some sources cannot name the spender).
 */
export function decide<T>(votes: Vote<T>[], configured: number, keyOf: (value: T) => string = canonicalKey): QuorumResult<T> {
  if (votes.length !== configured) throw new Error(`expected ${configured} votes, got ${votes.length}`);
  const groups = new Map<string, { value: T; labels: string[] }>();
  for (const vote of votes) {
    if (!vote.ok) continue;
    const key = keyOf(vote.value);
    const group = groups.get(key);
    if (group) group.labels.push(vote.label);
    else groups.set(key, { value: vote.value, labels: [vote.label] });
  }
  for (const [key, group] of groups) {
    if (group.labels.length * 2 > configured) {
      return {
        ok: true,
        value: group.value,
        agreeing: group.labels,
        dissenting: votes.flatMap((v) => (v.ok && keyOf(v.value) !== key ? [{ label: v.label, value: v.value }] : [])),
        unavailable: votes.flatMap((v) => (v.ok ? [] : [{ label: v.label, error: v.error }])),
      };
    }
  }
  return { ok: false, votes };
}

/** Ask every source in parallel and decide. A source that throws or exceeds `timeoutMs` is unavailable. */
export async function quorumRead<T>(
  sources: readonly BitcoinSource[],
  read: (source: BitcoinSource) => Promise<T>,
  opts: { timeoutMs: number; keyOf?: (value: T) => string },
): Promise<QuorumResult<T>> {
  const votes = await Promise.all(
    sources.map(async (source): Promise<Vote<T>> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), opts.timeoutMs);
      });
      try {
        return { label: source.label, ok: true, value: await Promise.race([read(source), timeout]) };
      } catch (err) {
        return { label: source.label, ok: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return decide(votes, sources.length, opts.keyOf);
}
