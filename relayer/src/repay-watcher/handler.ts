/**
 * Repay-watcher event handler.
 *
 * On a `repay_full` event: loads the position at the event's outpoint,
 * reconstructs the redeem script, checks it against that output of the
 * Bitcoin transaction, builds the Path A
 * release PSBT, co-signs it with the resolved protocol signer (KMS,
 * preferred, or the testnet/signet-only raw-WIF fallback - see
 * `resolveProtocolSigner` in `@writz/bitcoin-script`), and publishes the
 * half-signed PSBT on-chain via `publish_release_psbt` - so the user can
 * retrieve and finish signing it even if the rest of the Writz stack is
 * down.
 *
 * Reuses `bitcoin-script`'s builders rather than reimplementing PSBT
 * construction a third time (the frontend's `address.ts` already carries a
 * documented duplication burden versus the same source - see that file's
 * own comment).
 */
import { Keypair, Transaction as StellarTransaction } from "@stellar/stellar-sdk";
import * as btc from "bitcoinjs-lib";
import {
  type ProtocolSigner,
  deriveDepositAddress,
  buildReleaseTransaction,
  pubkeyToP2WPKHAddress,
} from "@writz/bitcoin-script";
import { Client as WritzLendClient, type Position } from "writz-lend";
import { EsploraClient } from "../bitcoin/esplora.js";
import { parseOutput } from "../bitcoin/tx.js";
import { bidInclusionFeeOnly } from "../soroban-fee.js";
import { withAccountLock } from "../account-lock.js";
import { config } from "../config.js";
import type { ProtocolSpendGuard } from "../protocol-spend-guard.js";
import { assertPositionClosed, assertReleaseOutput } from "./release-guard.js";

// A widely-used, publicly documented placeholder account with no known
// private key - safe for read-only / simulation-only contract calls that
// never submit a transaction. Same value used in relayer/src/routes/merkle.ts
// and frontend/src/app/api/cosign/route.ts's READ_ONLY_SOURCE.
const READ_ONLY_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export function getBitcoinNetwork(): btc.networks.Network {
  return config.bitcoinNetwork === "mainnet" ? btc.networks.bitcoin : btc.networks.testnet;
}

export function readOnlyClient(): WritzLendClient {
  return new WritzLendClient({
    contractId: config.writzLendId,
    networkPassphrase: config.networkPassphrase,
    rpcUrl: config.stellarRpcUrl,
    allowHttp: config.stellarRpcUrl.startsWith("http://"),
    publicKey: READ_ONLY_SOURCE,
  });
}

/** Reverses a 32-byte hex string's byte order (internal <-> display). */
export function reverseHex(hex: string): string {
  const bytes = hex.match(/../g);
  if (!bytes) return hex;
  return bytes.reverse().join("");
}

/**
 * Validity window of the `publish_release_psbt` transaction, and how long
 * `signAndSend` waits for it. The SDK default is 300 s: a publish that is
 * dropped from the queue (see account-lock.ts) held the release back for five
 * minutes before anything noticed. At 60 s the transaction has expired by the
 * time the wait ends, so the retry in the poller can rebuild it from a fresh
 * sequence number without any risk of both copies landing.
 */
export const PUBLISH_TIMEOUT_SECONDS = 60;

export interface HandlerDeps {
  esplora: EsploraClient;
  signer: ProtocolSigner;
  relayerKeypair: Keypair;
  guard: ProtocolSpendGuard;
}

/**
 * Handles a single `repay_full` event for the given collateral outpoint
 * (txid in internal byte order, as stored on-chain). Idempotent: if a PSBT
 * has already been published for this position, does nothing.
 */
export async function handleRepayFull(
  outpoint: { txid: Buffer; vout: number },
  deps: HandlerDeps,
): Promise<void> {
  const readClient = readOnlyClient();
  const network = getBitcoinNetwork();
  const txidInternal = outpoint.txid;

  const { result: position } = await readClient.get_position({ outpoint });
  if (!position) {
    throw new Error(
      `repay_full event for unknown position ${txidInternal.toString("hex")}:${outpoint.vout}`,
    );
  }

  const { result: alreadyPublished } = await readClient.get_release_psbt({ outpoint });
  if (alreadyPublished) {
    return; // Idempotent - already handled (e.g. a re-processed event after a crash).
  }

  const txidDisplay = reverseHex(txidInternal.toString("hex"));

  // Only a position the contract reports as Closed is released.
  assertPositionClosed(position, txidDisplay);

  // Sanity-check: the redeem script we're about to build must match the
  // scriptPubKey recorded on-chain at deposit time. If it doesn't, something
  // is wrong (e.g. a protocol key rotation without a matching migration) -
  // fail loudly rather than co-sign a release for the wrong script.
  const deposit = deriveDepositAddress(
    {
      protocolPubkey: deps.signer.publicKey,
      userPubkey: position.user_pubkey,
      timelockHeight: position.timelock_height,
    },
    network,
  );
  if (!deposit.scriptPubKey.equals(position.p2wsh_script_pubkey)) {
    throw new Error(
      `derived scriptPubKey for txid ${txidDisplay} does not match the on-chain position - ` +
        "refusing to co-sign (possible protocol key mismatch)",
    );
  }

  const rawTxFull = await deps.esplora.getRawTx(txidDisplay);
  const vout = outpoint.vout;
  assertReleaseOutput(position, vout, parseOutput(rawTxFull, vout).scriptPubKey, txidDisplay);

  const recipientAddress = pubkeyToP2WPKHAddress(position.user_pubkey, network);

  const psbt = buildReleaseTransaction({
    txidHex: txidDisplay,
    vout,
    amountSat: Number(position.btc_satoshis),
    scriptPubKey: deposit.scriptPubKey,
    redeemScript: deposit.redeemScript,
    recipientAddress,
    feeSat: config.releaseFeeSat,
    network,
  });

  // Refuses when the signature of a liquidation rung for this output may be public.
  deps.guard.claimSpend({
    contractId: config.writzLendId,
    txid: txidInternal.toString("hex"),
    vout,
    kind: "release",
    spendTxid: btc.Transaction.fromBuffer(psbt.data.getTransaction()).getId(),
  });

  // Protocol partial signature only - the user must add their own before
  // this can be finalized and broadcast. Matches the existing
  // frontend /api/cosign route's behavior (never auto-finalizes).
  await psbt.signInputAsync(0, deps.signer);

  const writeClient = new WritzLendClient({
    contractId: config.writzLendId,
    networkPassphrase: config.networkPassphrase,
    rpcUrl: config.stellarRpcUrl,
    allowHttp: config.stellarRpcUrl.startsWith("http://"),
    publicKey: deps.relayerKeypair.publicKey(),
  });

  const signTransaction = async (xdr: string) => {
    const tx = new StellarTransaction(xdr, config.networkPassphrase);
    tx.sign(deps.relayerKeypair);
    return { signedTxXdr: tx.toXDR(), signerAddress: deps.relayerKeypair.publicKey() };
  };

  // Built, sent and confirmed under the relayer account's lock: the header
  // sync signs with the same account, and a transaction built from the same
  // sequence number can evict this one from the queue (see account-lock.ts).
  await withAccountLock(deps.relayerKeypair.publicKey(), async () => {
    const assembled = await writeClient.publish_release_psbt(
      {
        relayer: deps.relayerKeypair.publicKey(),
        outpoint,
        psbt: psbt.toBuffer(),
      },
      { timeoutInSeconds: PUBLISH_TIMEOUT_SECONDS },
    );
    bidInclusionFeeOnly(assembled);
    await assembled.signAndSend({ signTransaction });
  });
}

/** Whether the contract already holds the release for this position. */
export async function isReleasePublished(outpoint: { txid: Buffer; vout: number }): Promise<boolean> {
  const { result } = await readOnlyClient().get_release_psbt({ outpoint });
  return Boolean(result);
}

export type { Position };
