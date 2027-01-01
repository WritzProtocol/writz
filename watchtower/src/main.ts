import { LogSink } from "./alerts/log-sink.ts";
import type { AlertSink } from "./alerts/types.ts";
import { WebhookSink } from "./alerts/webhook.ts";
import { networkProbe } from "./aliases.ts";
import { buildChecks } from "./checks/index.ts";
import { loadConfig } from "./config.ts";
import { sorobanGuardian } from "./guardian/chain.ts";
import { explorerLink, Guardian } from "./guardian/guardian.ts";
import { handleHealth } from "./health.ts";
import { Heartbeat } from "./heartbeat.ts";
import { errorMessage, jsonLogger } from "./log.ts";
import { Runner } from "./runner.ts";
import { startup } from "./startup.ts";
import { StateStore } from "./state.ts";
import { lendProbe } from "./stellar/contracts.ts";
import { HttpHorizon } from "./stellar/horizon.ts";
import { LendEventFeed } from "./stellar/lend-events.ts";
import { RpcStellarReader } from "./stellar/rpc.ts";
import { sorobanWriteOff } from "./writeoff/chain.ts";

const log = jsonLogger();

/** How long a `guardian_pause` or `write_off` transaction stays valid and is waited for. */
const GUARDIAN_TX_TIMEOUT_SECONDS = 30;

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const stellar = new RpcStellarReader(config.stellarRpcUrl, config.stellarNetworkPassphrase, config.requestTimeoutMs);
  const horizon = new HttpHorizon(config.relayer.horizonUrl, config.requestTimeoutMs);
  const bitcoin = await startup(config, {
    stellar,
    lendProbe: lendProbe(config.writzLendId, config.stellarRpcUrl, config.stellarNetworkPassphrase),
    horizon,
    probe: networkProbe(),
    log,
  });

  const store = new StateStore(config.statePath);
  store.claim(config.writzLendId);
  const writeOff = config.writeOff.enabled
    ? sorobanWriteOff(
        {
          writzLendId: config.writzLendId,
          rpcUrl: config.stellarRpcUrl,
          networkPassphrase: config.stellarNetworkPassphrase,
          feeStroops: config.writeOff.feeStroops,
          maxResourceFeeStroops: config.writeOff.maxResourceFeeStroops,
          timeoutSeconds: GUARDIAN_TX_TIMEOUT_SECONDS,
        },
        config.writeOff.signer,
      )
    : undefined;
  const checks = buildChecks(config, { horizon, store, writeOff, txLink: explorerLink(config.stellarNetworkPassphrase) });
  if (!config.guardian.pauseMode && config.guardian.keyIgnored) log.warn("a guardian key is set but pause mode is off: the key is not used");
  const guardian = config.guardian.pauseMode
    ? new Guardian(
        sorobanGuardian(
          {
            writzLendId: config.writzLendId,
            rpcUrl: config.stellarRpcUrl,
            networkPassphrase: config.stellarNetworkPassphrase,
            feeStroops: config.guardian.feeStroops,
            maxResourceFeeStroops: config.guardian.maxResourceFeeStroops,
            timeoutSeconds: GUARDIAN_TX_TIMEOUT_SECONDS,
          },
          config.guardian.signer,
        ),
        store,
        log,
        config.guardian.signer.publicKey,
        explorerLink(config.stellarNetworkPassphrase),
      )
    : undefined;
  const heartbeat = config.heartbeat === undefined ? undefined : new Heartbeat(config.heartbeat.url, config.heartbeat.method, config.requestTimeoutMs, log);
  const sink: AlertSink =
    config.alertSink.kind === "webhook" ? new WebhookSink(config.alertSink.url, config.alertSink.format, config.requestTimeoutMs) : new LogSink();
  const runner = new Runner(
    {
      network: config.network,
      contracts: { bitcoinSpv: config.bitcoinSpvId, writzLend: config.writzLendId },
      blindAfterRuns: config.blindAfterRuns,
      realertAfterMs: config.realertAfterMs,
    },
    { checks, bitcoin, stellar, feed: new LendEventFeed(stellar, config.writzLendId, config.startLedger, [config.bitcoinSpvId]), store, sink, log, guardian },
  );

  const startedAt = Date.now();
  const server = Bun.serve({
    port: config.port,
    fetch: (req) => handleHealth(req, { network: config.network, pollIntervalMs: config.pollIntervalMs, startedAt, runner, bitcoin, store, heartbeat }),
  });
  log.info("watchtower started", {
    network: config.network,
    sources: bitcoin.sources.map((s) => ({ label: s.label, kind: s.kind })),
    checks: checks.map((c) => c.id),
    alertSink: sink.name,
    pauseMode: guardian !== undefined,
    guardian: guardian?.account ?? null,
    writeOff: writeOff?.account ?? null,
    heartbeat: heartbeat !== undefined,
    port: server.port,
  });

  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> = Promise.resolve();
  const loop = async () => {
    try {
      await runner.tick();
      // Only a completed poll pings: a watchtower that keeps failing goes silent too.
      await heartbeat?.ping();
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
