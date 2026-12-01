import { LogSink } from "./alerts/log-sink.ts";
import type { AlertSink } from "./alerts/types.ts";
import { WebhookSink } from "./alerts/webhook.ts";
import { buildChecks } from "./checks/index.ts";
import { loadConfig } from "./config.ts";
import { handleHealth } from "./health.ts";
import { errorMessage, jsonLogger } from "./log.ts";
import { Runner } from "./runner.ts";
import { startup } from "./startup.ts";
import { StateStore } from "./state.ts";
import { lendProbe } from "./stellar/contracts.ts";
import { HttpHorizon } from "./stellar/horizon.ts";
import { archiveLoader } from "./stellar/lend-archive.ts";
import { LendEventFeed } from "./stellar/lend-events.ts";
import { RpcStellarReader } from "./stellar/rpc.ts";

const log = jsonLogger();

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const stellar = new RpcStellarReader(config.stellarRpcUrl, config.stellarNetworkPassphrase, config.requestTimeoutMs);
  const horizon = new HttpHorizon(config.relayer.horizonUrl, config.requestTimeoutMs);
  const bitcoin = await startup(config, {
    stellar,
    lendProbe: lendProbe(config.writzLendId, config.stellarRpcUrl, config.stellarNetworkPassphrase),
    horizon,
    log,
  });

  const store = new StateStore(config.statePath);
  const checks = buildChecks(config, { horizon, store });
  const sink: AlertSink =
    config.alertSink.kind === "webhook" ? new WebhookSink(config.alertSink.url, config.alertSink.format, config.requestTimeoutMs) : new LogSink();
  const runner = new Runner(
    {
      network: config.network,
      contracts: { bitcoinSpv: config.bitcoinSpvId, writzLend: config.writzLendId },
      blindAfterRuns: config.blindAfterRuns,
      realertAfterMs: config.realertAfterMs,
    },
    { checks, bitcoin, stellar, feed: new LendEventFeed(
      stellar,
      config.writzLendId,
      config.startLedger,
      config.deposits.archive === undefined
        ? undefined
        : archiveLoader(config.deposits.archive, { networkPassphrase: config.stellarNetworkPassphrase, contractId: config.writzLendId }, config.requestTimeoutMs),
    ),
    store, sink, log },
  );

  const startedAt = Date.now();
  const server = Bun.serve({
    port: config.port,
    fetch: (req) => handleHealth(req, { network: config.network, pollIntervalMs: config.pollIntervalMs, startedAt, runner, bitcoin, store }),
  });
  log.info("watchtower started", {
    network: config.network,
    sources: bitcoin.sources.map((s) => ({ label: s.label, kind: s.kind })),
    checks: checks.map((c) => c.id),
    alertSink: sink.name,
    port: server.port,
  });

  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> = Promise.resolve();
  const loop = async () => {
    try {
      await runner.tick();
    } catch (err) {
      log.error("poll failed", { error: errorMessage(err) });
    }
    if (!stopping) timer = setTimeout(() => void (inFlight = loop()), config.pollIntervalMs);
  };
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
    log.info("watchtower stopping", { signal });
    // Let a poll in progress finish, so its alerts and cursor are recorded.
    await inFlight;
    await server.stop();
    store.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  inFlight = loop();
}

main().catch((err) => {
  log.error("watchtower refused to start", { error: errorMessage(err) });
  process.exit(1);
});
