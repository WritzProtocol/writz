/**
 * Rung co-signer poller: reads liquidations from `writz-lend` events and
 * co-signs the transaction each one selected (see handler.ts). It mirrors
 * ../repay-watcher/poller.ts, including why the Stellar SDK, the Bitcoin
 * package and the handler are required lazily: Jest cannot load them.
 */
import { MAX_RELEASE_ATTEMPTS } from "../repay-watcher/release-store.js";
import type { EventsServer } from "../repay-watcher/poller.js";
import type { RungToCosign } from "./handler.js";
import { rungStore, type RungEvent, type RungStore, type RungSummary } from "./rung-store.js";

const isU32 = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

/**
 * Decodes the opening or refund of a liquidation, and null for any other
 * event. One of those two in another shape throws: skipping it would leave a
 * liquidation without its co-signature and say nothing.
 */
export function decodeRungEvent(event: { topic: unknown[]; value?: unknown }): RungEvent | null {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { scValToNative } = require("@stellar/stellar-sdk") as typeof import("@stellar/stellar-sdk");
  const name = event.topic[0] ? (scValToNative(event.topic[0] as never) as unknown) : undefined;
  if (name !== "liquidation_opened" && name !== "liquidation_refunded") return null;
  const txid = event.topic[1] ? (scValToNative(event.topic[1] as never) as unknown) : undefined;
  if (!(txid instanceof Uint8Array) || txid.length !== 32) throw new Error(`${name} event has no txid`);
  const data = (event.value === undefined ? {} : scValToNative(event.value as never)) as Record<string, unknown>;
  if (!isU32(data.vout)) throw new Error(`${name} event has no vout`);
  const position = { txid: Buffer.from(txid).toString("hex"), vout: data.vout };
  if (name === "liquidation_refunded") return { name, ...position };
  if (!isU32(data.rung)) throw new Error(`${name} event has no rung`);
  return { name, ...position, rung: data.rung };
}

export interface RungPollDeps {
  server: EventsServer;
  contractId: string;
  store: RungStore;
  /** Where a store with no cursor starts. Required only in that case. */
  deployLedger: number | undefined;
  now?: () => number;
}

/** Records the events since the cursor. A failed read or write leaves the cursor in place. */
export async function runRungPollCycle({ server, contractId, store, deployLedger, now = Date.now }: RungPollDeps): Promise<void> {
  const filters = [{ type: "contract" as const, contractIds: [contractId] }];
  const cursor = store.readCursor(contractId);
  if (!cursor && deployLedger === undefined) {
    throw new Error("no cursor and WRITZ_LEND_DEPLOY_LEDGER is not set, so the co-signer cannot start");
  }
  const response = cursor
    ? await server.getEvents({ filters, cursor })
    : await server.getEvents({ filters, startLedger: deployLedger! });
  const events = response.events.map(decodeRungEvent).filter((event) => event !== null);
  store.recordBatch(contractId, events, response.cursor, now());
}

export interface RungSweepDeps {
  store: RungStore;
  contractId: string;
  cosign: (target: RungToCosign) => Promise<void>;
  /** Whether the contract shows the co-signature. A row is removed only on true. */
  isCosigned: (outpoint: { txid: Buffer; vout: number }) => Promise<boolean>;
  now?: () => number;
}

/** Co-signs what is due. A failure backs off on its own row and never holds up another. */
export async function runRungSweep({ store, contractId, cosign, isCosigned, now = Date.now }: RungSweepDeps): Promise<void> {
  for (const row of store.due(contractId, now())) {
    const label = `rung ${row.rung} of ${row.txid}:${row.vout}`;
    try {
      const outpoint = { txid: Buffer.from(row.txid, "hex"), vout: row.vout };
      await cosign({ ...outpoint, rung: row.rung });
      if (!(await isCosigned(outpoint))) throw new Error("submitted, but the co-signature is not visible on chain yet");
      store.remove(contractId, row);
      console.log(`[rung-cosigner] co-signed ${label}`);
    } catch (e) {
      const message = e instanceof Error ? e.message.split("\n")[0]! : String(e);
      store.markFailed(contractId, row, message, now());
      const stuck = row.attempts + 1 >= MAX_RELEASE_ATTEMPTS;
      console.error(`[rung-cosigner] ${stuck ? "giving up on" : "failed to co-sign"} ${label}: ${message}`);
    }
  }
}

/**
 * One poll and one sweep. The sweep runs even when the poll fails: what is
 * already queued has a deadline. The poll's error is still thrown.
 */
export async function runRungCycle(deps: RungPollDeps & RungSweepDeps): Promise<void> {
  try {
    await runRungPollCycle(deps);
  } finally {
    await runRungSweep(deps);
  }
}

/** The co-signer's last poll failure, for /health. */
let lastError: string | null = null;

/** What /health reports. */
export function rungCosignStatus(contractId: string): RungSummary & { lastError: string | null } {
  return { ...rungStore().summary(contractId), lastError };
}

/**
 * Starts the co-signer. No-op, with a warning, when its configuration is
 * incomplete, so the rest of the relayer still starts.
 */
export function startRungCosigner(): { stop: () => void } {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- see top-of-file comment.
  const { config } = require("../config.js") as typeof import("../config.js");
  const hasSigner = Boolean(config.kmsKeyId || config.protocolSigningKeyWif);
  if (!config.writzLendId || !config.bitcoinSpvId || !config.relayerSecret || !hasSigner) {
    console.warn(
      "[rung-cosigner] WRITZ_LEND_ID / BITCOIN_SPV_ID / RELAYER_SECRET / (KMS_KEY_ID or " +
        "PROTOCOL_SIGNING_KEY) not fully configured - liquidation co-signer disabled",
    );
    return { stop: () => {} };
  }

  /* eslint-disable @typescript-eslint/no-require-imports -- see top-of-file comment. */
  const { Keypair, rpc } = require("@stellar/stellar-sdk") as typeof import("@stellar/stellar-sdk");
  const { resolveProtocolSigner } = require("@writz/bitcoin-script") as typeof import("@writz/bitcoin-script");
  const { EsploraClient } = require("../bitcoin/esplora.js") as typeof import("../bitcoin/esplora.js");
  const { simulateRead } = require("../bitcoin/spv-submit.js") as typeof import("../bitcoin/spv-submit.js");
  const { getBitcoinNetwork } = require("../repay-watcher/handler.js") as typeof import("../repay-watcher/handler.js");
  const { spendGuard } = require("../protocol-spend-guard.js") as typeof import("../protocol-spend-guard.js");
  const { handleRungCosign, isRungCosigned } = require("./handler.js") as typeof import("./handler.js");
  /* eslint-enable @typescript-eslint/no-require-imports */

  const contractId = config.writzLendId;
  const server = new rpc.Server(config.stellarRpcUrl, { allowHttp: config.stellarRpcUrl.startsWith("http://") });
  const esplora = new EsploraClient(config.esploraBaseUrl, config.requestTimeoutMs, {
    retries: config.esploraRetries,
    fallbackBaseUrl: config.esploraFallbackUrl,
  });
  const relayerKeypair = Keypair.fromSecret(config.relayerSecret);
  const spvTipHeight = async () => Number(((await simulateRead("get_best_tip")) as { height?: number } | null)?.height);
  let signer: Awaited<ReturnType<typeof resolveProtocolSigner>> | undefined;
  let stopped = false;

  async function loop(): Promise<void> {
    while (!stopped) {
      try {
        signer ??= await resolveProtocolSigner({
          kmsKeyId: config.kmsKeyId,
          envPrivateKeyWif: config.protocolSigningKeyWif,
          network: getBitcoinNetwork(),
        });
        const deps = { esplora, spvTipHeight, signer, relayerKeypair, guard: spendGuard() };
        await runRungCycle({
          server,
          store: rungStore(),
          contractId,
          deployLedger: config.writzLendDeployLedger,
          cosign: (target) => handleRungCosign(target, deps),
          isCosigned: isRungCosigned,
        });
        lastError = null;
      } catch (e) {
        lastError = e instanceof Error ? e.message.split("\n")[0]! : String(e);
        console.error("[rung-cosigner] poll failed:", lastError);
      }
      if (stopped) break;
      await new Promise((resolve) => setTimeout(resolve, config.repayWatcherPollIntervalMs));
    }
  }
  void loop();

  return {
    stop: () => {
      stopped = true;
    },
  };
}
