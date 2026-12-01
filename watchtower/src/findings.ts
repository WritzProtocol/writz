import { createHash } from "node:crypto";
import { canonicalKey } from "./bitcoin/quorum.ts";
import type { Severity } from "./checks/types.ts";
import type { OpenFinding } from "./state.ts";

/**
 * Deduplication. An ongoing condition alerts once, again when its severity or
 * values change, and again as a reminder after the re-alert interval. Source
 * labels are left out of the fingerprint: one source dropping out of the
 * agreeing set is not a new condition.
 */

export function fingerprint(severity: Severity, values: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalKey({ severity, values })).digest("hex");
}

export type AlertKind = "open" | "changed" | "reminder";

/** What to send for a finding seen in this run, given what is stored for it. */
export function alertFor(stored: OpenFinding | undefined, fp: string, now: number, realertAfterMs: number): AlertKind | null {
  if (stored === undefined) return "open";
  if (stored.fingerprint !== fp) return "changed";
  // The last attempt was never delivered: deliver it now.
  if (stored.lastAlerted === null) return "open";
  if (now - stored.lastAlerted >= realertAfterMs) return "reminder";
  return null;
}
