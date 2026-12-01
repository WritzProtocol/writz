import type { BitcoinNetwork } from "./bitcoin/network.ts";
import type { QuorumReads } from "./bitcoin/reads.ts";
import type { Runner } from "./runner.ts";
import type { StateStore } from "./state.ts";

/** Polls without a completed tick before /health answers 503. */
export const STALE_AFTER_POLLS = 3;

export interface HealthDeps {
  network: BitcoinNetwork;
  pollIntervalMs: number;
  startedAt: number;
  runner: Runner;
  bitcoin: QuorumReads;
  store: StateStore;
  now?: () => number;
}

/**
 * The service's state for an uptime monitor and for people: last run and
 * result of every check, each source's status, alert delivery and the event
 * cursor. Labels only: never a source URL, a webhook URL or a credential.
 */
export function healthReport(deps: HealthDeps): { status: number; body: Record<string, unknown> } {
  const now = (deps.now ?? Date.now)();
  const runner = deps.runner.health();
  const lastTickMs = runner.lastTick ? Date.parse(runner.lastTick.at) : null;
  const state =
    lastTickMs === null ? "starting" : now - lastTickMs > STALE_AFTER_POLLS * deps.pollIntervalMs ? "stale" : "ok";
  const cursor = deps.store.lendCursor();
  return {
    status: state === "ok" ? 200 : 503,
    body: {
      status: state,
      network: deps.network,
      startedAt: new Date(deps.startedAt).toISOString(),
      lastTick: runner.lastTick,
      checks: runner.checks,
      sources: deps.bitcoin.statuses(),
      alerts: runner.alerts,
      lendEvents: { cursorLedger: cursor?.ledger ?? null, gaps: deps.store.eventGaps() },
      openFindings: deps.store.openFindings().map((f) => ({ source: f.source, key: f.key, severity: f.severity, firstSeen: new Date(f.firstSeen).toISOString() })),
    },
  };
}

export function handleHealth(req: Request, deps: HealthDeps): Response {
  const url = new URL(req.url);
  if (url.pathname !== "/health") return new Response("not found\n", { status: 404 });
  if (req.method !== "GET" && req.method !== "HEAD") return new Response("method not allowed\n", { status: 405, headers: { allow: "GET, HEAD" } });
  const { status, body } = healthReport(deps);
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}
