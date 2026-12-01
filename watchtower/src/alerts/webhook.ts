import type { Alert, AlertSink } from "./types.ts";

/** Discord rejects message content above 2,000 characters; Slack's limit is higher. */
const MAX_CONTENT = 1_900;

function replacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

/**
 * Slack reads `<...>` as a mention or a link (`<!channel>`, `<@U123>`,
 * `<https://...|text>`), and asks for `&`, `<` and `>` to be escaped in text.
 */
export function escapeSlack(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The alert as plain text: a headline and the compared values. `escape` is
 * applied to every interpolated string, since keys, summaries and values can
 * carry text from a source or a contract.
 */
export function formatAlert(alert: Alert, escape: (text: string) => string = (t) => t): string {
  const state = alert.kind === "resolved" ? "RESOLVED" : alert.severity.toUpperCase();
  const headline = escape(`[${state}] ${alert.source} ${alert.key}: ${alert.summary}`);
  const details = escape(JSON.stringify({ kind: alert.kind, severity: alert.severity, values: alert.values, sources: alert.sources, at: alert.at }, replacer, 2));
  let text = `${headline}\n\`\`\`\n${details}\n\`\`\``;
  if (text.length > MAX_CONTENT) {
    let cut = text.slice(0, MAX_CONTENT - 4);
    // Never leave an escape such as "&lt;" cut in half.
    if (cut.lastIndexOf("&") > cut.lastIndexOf(";")) cut = cut.slice(0, cut.lastIndexOf("&"));
    text = `${cut}\n\`\`\``;
  }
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
    // Discord: mentions are disabled through allowed_mentions. Slack: escaped.
    const body =
      this.format === "discord" ? { content: formatAlert(alert), allowed_mentions: { parse: [] } } : { text: formatAlert(alert, escapeSlack) };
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
