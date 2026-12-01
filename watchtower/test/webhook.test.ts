import { describe, expect, test } from "bun:test";
import type { Alert } from "../src/alerts/types.ts";
import { escapeSlack, formatAlert, WebhookSink } from "../src/alerts/webhook.ts";
import { fakeFetch } from "./helpers.ts";

const ALERT: Alert = {
  kind: "open",
  source: "W9",
  key: "deposit:abc",
  severity: "critical",
  summary: "Deposit amount differs from Bitcoin",
  values: { expected: 1000n, onBitcoin: 999n },
  sources: ["a", "b"],
  at: "2026-12-01T00:00:00.000Z",
};

describe("WebhookSink", () => {
  test("posts Discord JSON with the check id, severity, values and source labels, and no mentions", async () => {
    const f = fakeFetch(() => new Response(null, { status: 204 }));
    await new WebhookSink("https://hooks.example/discord", "discord", 1_000, f.fetch).send(ALERT);
    const body = JSON.parse(String(f.calls[0]!.init?.body)) as { content: string; allowed_mentions: unknown };
    expect(body.allowed_mentions).toEqual({ parse: [] });
    for (const part of ["[CRITICAL] W9 deposit:abc", '"expected": "1000"', '"onBitcoin": "999"', '"a"', '"b"']) expect(body.content).toContain(part);
  });

  test("posts Slack JSON as text", async () => {
    const f = fakeFetch(() => new Response("ok"));
    await new WebhookSink("https://hooks.example/slack", "slack", 1_000, f.fetch).send(ALERT);
    expect(Object.keys(JSON.parse(String(f.calls[0]!.init?.body)))).toEqual(["text"]);
  });

  test("escapes Slack control characters so alert text cannot mention or link", async () => {
    const f = fakeFetch(() => new Response("ok"));
    const hostile: Alert = { ...ALERT, key: "<@U123>", summary: "Wake <!channel> & <https://evil.example|click>", values: { note: "<!here>" }, sources: ["<!everyone>"] };
    await new WebhookSink("https://hooks.example/slack", "slack", 1_000, f.fetch).send(hostile);
    const { text } = JSON.parse(String(f.calls[0]!.init?.body)) as { text: string };
    expect(text).not.toMatch(/[<>]/);
    for (const part of ["&lt;!channel&gt;", "&lt;@U123&gt;", "&lt;!here&gt;", "&lt;!everyone&gt;", "&amp; &lt;https://evil.example|click&gt;"]) expect(text).toContain(part);
  });

  test("throws on an HTTP error or a network error, without the URL", async () => {
    const url = "https://hooks.example/api/webhooks/1/secret-token";
    await expect(new WebhookSink(url, "discord", 1_000, fakeFetch(() => new Response("", { status: 429 })).fetch).send(ALERT)).rejects.toThrow("webhook answered HTTP 429");
    const err = await new WebhookSink(url, "discord", 1_000, (async () => {
      throw new TypeError(`fetch failed ${url}`);
    }) as unknown as typeof fetch)
      .send(ALERT)
      .catch((e: Error) => e);
    expect((err as Error).message).toBe("webhook request failed");
  });

  test("keeps the message within Discord's limit", () => {
    const text = formatAlert({ ...ALERT, values: { big: "x".repeat(5_000) } });
    expect(text.length).toBeLessThanOrEqual(2_000);
    expect(text.endsWith("```")).toBe(true);
  });

  test("a long Slack message is cut without splitting an escape", () => {
    const text = formatAlert({ ...ALERT, summary: "<".repeat(3_000) }, escapeSlack);
    expect(text.length).toBeLessThanOrEqual(2_000);
    expect(text.replace(/\n```$/, "")).toMatch(/&lt;$/);
  });

  test("marks a resolved notice", () => {
    expect(formatAlert({ ...ALERT, kind: "resolved" }).startsWith("[RESOLVED] W9 deposit:abc")).toBe(true);
  });
});
