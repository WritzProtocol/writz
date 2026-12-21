import type { Logger } from "./log.ts";

export interface HeartbeatStatus {
  configured: boolean;
  lastOkAt: string | null;
  /** Set while the last ping failed and none has succeeded since. */
  lastError: string | null;
}

/**
 * The dead-man switch ping: after every completed poll, one HTTPS request to
 * a monitor hosted on another provider, which pages the team when the pings
 * stop. Provider-agnostic: a GET or POST with no body, success on any 2xx.
 * The URL usually embeds the monitor's token, so it is never logged or
 * shown: a failure is reported as its HTTP status or as a failed request.
 * A failed ping never stops a poll.
 */
export class Heartbeat {
  /** Private at runtime too, so no inspection or log of the object shows the token. */
  readonly #url: string;
  private lastOkAt: number | null = null;
  private lastError: string | null = null;
  private readonly fetchFn: typeof fetch;

  constructor(
    url: string,
    private readonly method: "GET" | "POST",
    private readonly timeoutMs: number,
    private readonly log: Logger,
    fetchFn?: typeof fetch,
    private readonly now: () => number = Date.now,
  ) {
    this.#url = url;
    this.fetchFn = fetchFn ?? fetch;
  }

  toJSON(): HeartbeatStatus {
    return this.status();
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `Heartbeat(${this.method})`;
  }

  async ping(): Promise<void> {
    let error: string | null = null;
    try {
      const res = await this.fetchFn(this.#url, { method: this.method, signal: AbortSignal.timeout(this.timeoutMs) });
      if (!res.ok) error = `heartbeat answered HTTP ${res.status}`;
    } catch (err) {
      error = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError") ? "heartbeat request timed out" : "heartbeat request failed";
    }
    if (error === null) {
      this.lastOkAt = this.now();
      this.lastError = null;
    } else {
      this.lastError = error;
      this.log.error("dead-man switch heartbeat failed", { error });
    }
  }

  status(): HeartbeatStatus {
    return { configured: true, lastOkAt: this.lastOkAt === null ? null : new Date(this.lastOkAt).toISOString(), lastError: this.lastError };
  }
}
