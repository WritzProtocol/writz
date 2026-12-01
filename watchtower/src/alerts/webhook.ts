import type { Alert, AlertSink } from "./types.ts";

/** Discord rejects message content above 2,000 characters; Slack's limit is higher. */
const MAX_CONTENT = 1_900;

function replacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

/** The alert as plain text: a headline and the compared values. */
export function formatAlert(alert: Alert): string {
  const state = alert.kind === "resolved" ? "RESOLVED" : alert.severity.toUpperCase();
  const headline = `[${state}] ${alert.source} ${alert.key}: ${alert.summary}`;
  const details = JSON.stringify({ kind: alert.kind, severity: alert.severity, values: alert.values, sources: alert.sources, at: alert.at }, replacer, 2);
  let text = `${headline}\n\`\`\`\n${details}\n\`\`\``;
  if (text.length > MAX_CONTENT) text = `${text.slice(0, MAX_CONTENT - 5)}\n\`\`\``;
  return text;
}

/**
 * Posts alerts to a Discord or Slack compatible incoming webhook. The URL
 * carries the webhook's token: it is never logged or returned by /health.
 */
export class WebhookSink implements AlertSink {
  readonly name = "webhook";
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly url: string,
    private readonly format: "discord" | "slack",
    private readonly timeoutMs: number,
    fetchFn?: typeof fetch,
  ) {
    this.fetchFn = fetchFn ?? fetch;
  }

  async send(alert: Alert): Promise<void> {
    const text = formatAlert(alert);
    const body = this.format === "discord" ? { content: text, allowed_mentions: { parse: [] } } : { text };
    let res: Response;
    try {
      res = await this.fetchFn(this.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new Error("webhook request failed");
    }
    if (!res.ok) throw new Error(`webhook answered HTTP ${res.status}`);
  }
}
