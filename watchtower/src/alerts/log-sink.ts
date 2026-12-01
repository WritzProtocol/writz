import type { AlertSink } from "./types.ts";

/**
 * For local runs: every alert already goes to the structured log, so this
 * sink only accepts it. Refused on mainnet by the configuration.
 */
export class LogSink implements AlertSink {
  readonly name = "log";

  async send(): Promise<void> {}
}
