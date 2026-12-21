import { describe, expect, test } from "bun:test";
import { Heartbeat } from "../src/heartbeat.ts";
import { jsonLogger } from "../src/log.ts";
import { fakeFetch } from "./helpers.ts";

const URL_WITH_TOKEN = "https://hc.example/ping/very-secret-token";

function setup(handler: Parameters<typeof fakeFetch>[0], method: "GET" | "POST" = "GET", timeoutMs = 1_000) {
  const lines: string[] = [];
  const log = jsonLogger((line) => void lines.push(line));
  const f = fakeFetch(handler);
  const heartbeat = new Heartbeat(URL_WITH_TOKEN, method, timeoutMs, log, f.fetch, () => Date.parse("2026-12-01T00:00:00Z"));
  return { heartbeat, calls: f.calls, lines };
}

describe("Heartbeat", () => {
  test("pings the URL with the configured method and records the success", async () => {
    for (const method of ["GET", "POST"] as const) {
      const { heartbeat, calls } = setup(() => new Response("OK"), method);
      await heartbeat.ping();
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe(URL_WITH_TOKEN);
      expect(calls[0]!.init?.method).toBe(method);
      expect(heartbeat.status()).toEqual({ configured: true, lastOkAt: "2026-12-01T00:00:00.000Z", lastError: null });
    }
  });

  test("an HTTP error is recorded and logged without the URL, and never throws", async () => {
    const { heartbeat, lines } = setup(() => new Response("nope", { status: 404 }));
    await heartbeat.ping();
    expect(heartbeat.status().lastError).toBe("heartbeat answered HTTP 404");
    expect(lines.join("\n")).toContain("heartbeat answered HTTP 404");
    expect(lines.join("\n")).not.toContain("very-secret-token");
  });

  test("a network failure is recorded without the error text, which can carry the URL", async () => {
    const { heartbeat, lines } = setup(() => {
      throw new Error(`Unable to connect to ${URL_WITH_TOKEN}`);
    });
    await heartbeat.ping();
    expect(heartbeat.status().lastError).toBe("heartbeat request failed");
    expect(lines.join("\n")).not.toContain("very-secret-token");
  });

  test("a request that hangs times out", async () => {
    const { heartbeat } = setup(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
        }),
      "GET",
      20,
    );
    await heartbeat.ping();
    expect(heartbeat.status().lastError).toBe("heartbeat request timed out");
  });

  test("inspecting or serialising it never shows the URL", async () => {
    const { heartbeat } = setup(() => new Response("OK"));
    expect(Bun.inspect(heartbeat)).not.toContain("very-secret-token");
    expect(JSON.stringify(heartbeat)).not.toContain("very-secret-token");
    expect(Bun.inspect({ deps: { heartbeat } })).not.toContain("very-secret-token");
  });

  test("a later success clears the error", async () => {
    let status = 500;
    const { heartbeat } = setup(() => new Response(null, { status }));
    await heartbeat.ping();
    expect(heartbeat.status().lastError).not.toBeNull();
    status = 200;
    await heartbeat.ping();
    expect(heartbeat.status().lastError).toBeNull();
  });
});
