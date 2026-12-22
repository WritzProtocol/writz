import type { FindingSource, Severity } from "../checks/types.ts";

/**
 * One notification about a finding: opened, changed, still open, or
 * resolved; or a notice, a one-off event sent once and never resolved.
 */
export interface Alert {
  kind: "open" | "changed" | "reminder" | "resolved" | "notice";
  /** The check id (W1 to W12), `watchtower` for the service itself, or `guardian` for the guardian pause. */
  source: FindingSource;
  key: string;
  severity: Severity;
  summary: string;
  /** The values compared, as read. */
  values: Record<string, unknown>;
  /** Labels of the sources the values came from. */
  sources: string[];
  at: string;
}

export interface AlertSink {
  readonly name: string;
  /** Resolves once delivered; throws when delivery failed, so the alert is retried on the next poll. */
  send(alert: Alert): Promise<void>;
}
