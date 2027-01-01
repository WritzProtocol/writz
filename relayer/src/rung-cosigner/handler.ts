/**
 * Co-signs the transaction a liquidation selected.
 *
 * `writz-lend` selects one of the borrower's pre-signed transactions (a rung)
 * when a liquidation opens. This rebuilds that rung from the position, checks
 * it against everything the contract and Bitcoin say about it, signs it with
 * the protocol key and publishes the signature with
 * `publish_rung_cosignature`. The keeper broadcasts it, not this.
 *
 * A co-signature is public from the moment its transaction is submitted, even
 * if the contract then refuses it. One submitted around the escrow's deadline
 * could therefore spend the collateral of a liquidation that was refunded, so
 * nothing is signed or submitted close to it.
 */
import { type Keypair, Transaction as StellarTransaction } from "@stellar/stellar-sdk";
import { type ProtocolSigner, buildLadder, cosignRung, deriveDepositAddress } from "@writz/bitcoin-script";
import { Client as WritzLendClient, type Escrow, type Position } from "writz-lend";
import { withAccountLock } from "../account-lock.js";
import type { EsploraClient } from "../bitcoin/esplora.js";
import { config } from "../config.js";
import type { ProtocolSpend, ProtocolSpendGuard } from "../protocol-spend-guard.js";
import { PUBLISH_TIMEOUT_SECONDS, getBitcoinNetwork, readOnlyClient, reverseHex } from "../repay-watcher/handler.js";
import { bidInclusionFeeOnly } from "../soroban-fee.js";

/** `LIQUIDATION_CUTOFF_BLOCKS` of writz-lend: from here on the borrower's own exit is near. */
const TIMELOCK_CUTOFF_BLOCKS = 288;

/**
 * Blocks before the escrow's `deadline_height` from which nothing is signed
 * or submitted. A refund needs the light client at the deadline, and it can
 * catch up in the same moment. Six blocks is about an hour, against the
 * minute a submitted transaction stays valid, and leaves 138 of the 144
 * blocks a liquidation has.
 */
export const COSIGN_DEADLINE_MARGIN_BLOCKS = 6;

export interface RungToCosign {
  /** Collateral outpoint, txid in internal byte order. */
  txid: Buffer;
  vout: number;
  rung: number;
}

export interface RungCosignDeps {
  esplora: Pick<EsploraClient, "getOutspends" | "getTipHeight">;
  /** Height of the `bitcoin-spv` tip. */
  spvTipHeight: () => Promise<number>;
  signer: ProtocolSigner;
  relayerKeypair: Keypair;
  guard: ProtocolSpendGuard;
}

async function assertTimeToCosign(
  deps: Pick<RungCosignDeps, "esplora" | "spvTipHeight">,
  position: Position,
  escrow: Escrow,
  label: string,
): Promise<void> {
  // The higher of the two: the light client can lag behind Bitcoin.
  const tip = Math.max(...(await Promise.all([deps.esplora.getTipHeight(), deps.spvTipHeight()])));
  if (!Number.isInteger(tip)) throw new Error(`no readable Bitcoin tip height - refusing to co-sign ${label}`);
  if (tip >= position.timelock_height - TIMELOCK_CUTOFF_BLOCKS) {
    throw new Error(`tip ${tip} is too close to the timelock ${position.timelock_height} - refusing to co-sign ${label}`);
  }
  if (tip >= escrow.deadline_height - COSIGN_DEADLINE_MARGIN_BLOCKS) {
    throw new Error(`tip ${tip} is too close to the refund deadline ${escrow.deadline_height} - refusing to co-sign ${label}`);
  }
}

/** Idempotent: does nothing for a liquidation that already has its co-signature. */
export async function handleRungCosign(target: RungToCosign, deps: RungCosignDeps): Promise<void> {
  const { rung } = target;
  const outpoint = { txid: target.txid, vout: target.vout };
  const txidDisplay = reverseHex(target.txid.toString("hex"));
  const label = `rung ${rung} of ${txidDisplay}:${target.vout}`;
  const client = readOnlyClient();

  if (await isRungCosigned(outpoint)) return;

  const [{ result: position }, { result: escrow }, { result: ladder }, { result: keeper }, { result: rungTx }] =
    await Promise.all([
      client.get_position({ outpoint }),
      client.get_escrow({ outpoint }),
      client.get_ladder({ outpoint }),
      client.get_keeper(),
      client.get_rung_tx({ outpoint, rung }),
    ]);
  if (!position) throw new Error(`unknown position - refusing to co-sign ${label}`);
  if (position.status.tag !== "Liquidating") {
    throw new Error(`position is ${position.status.tag}, not Liquidating - refusing to co-sign ${label}`);
  }
  if (!escrow) throw new Error(`position has no escrow - refusing to co-sign ${label}`);
  if (escrow.status.tag !== "Open") {
    throw new Error(`escrow is ${escrow.status.tag}, not Open - refusing to co-sign ${label}`);
  }
  if (escrow.rung !== rung) throw new Error(`${label} is not the selected rung, ${escrow.rung} - refusing to co-sign`);
  if (!ladder) throw new Error(`position has no ladder - refusing to co-sign ${label}`);

  const network = getBitcoinNetwork();
  const vault = {
    protocolPubkey: deps.signer.publicKey,
    userPubkey: position.user_pubkey,
    timelockHeight: position.timelock_height,
  };
  if (!deriveDepositAddress(vault, network).scriptPubKey.equals(position.p2wsh_script_pubkey)) {
    throw new Error(
      `derived scriptPubKey does not match the on-chain position - refusing to co-sign ${label} (possible protocol key mismatch)`,
    );
  }

  const rebuilt = buildLadder({
    txid: txidDisplay,
    vout: target.vout,
    valueSats: position.btc_satoshis,
    ...vault,
    keeperScript: keeper.unwrap().script_pubkey,
    payoutScript: ladder.payout_spk,
    network,
  })[rung];
  if (!rebuilt) throw new Error(`there is no ${label}`);
  const selectedTxid = reverseHex(escrow.rung_txid.toString("hex"));
  if (rebuilt.txid !== selectedTxid) {
    throw new Error(`rebuilt txid ${rebuilt.txid} does not match the escrow's ${selectedTxid} - refusing to co-sign ${label}`);
  }
  if (!rungTx || !rebuilt.unsignedTx.toBuffer().equals(rungTx)) {
    throw new Error(`rebuilt transaction does not match get_rung_tx - refusing to co-sign ${label}`);
  }

  const outspend = (await deps.esplora.getOutspends(txidDisplay))[target.vout];
  if (!outspend) throw new Error(`no spend status for the collateral output - refusing to co-sign ${label}`);
  if (outspend.spent) throw new Error(`the collateral output is already spent - refusing to co-sign ${label}`);
  await assertTimeToCosign(deps, position, escrow, label);

  const spend: ProtocolSpend = {
    contractId: config.writzLendId,
    txid: target.txid.toString("hex"),
    vout: target.vout,
    kind: "rung",
    spendTxid: rebuilt.txid,
  };
  // KMS signs the same digest differently each time, so a signature is kept
  // before it is published and a retry sends the same one.
  let sig = deps.guard.claimSpend(spend);
  if (!sig) {
    sig = await cosignRung(rebuilt, deps.signer);
    deps.guard.saveSignature(spend, sig);
  }
  const cosignature = sig;

  const submitter = deps.relayerKeypair.publicKey();
  const writeClient = new WritzLendClient({
    contractId: config.writzLendId,
    networkPassphrase: config.networkPassphrase,
    rpcUrl: config.stellarRpcUrl,
    allowHttp: config.stellarRpcUrl.startsWith("http://"),
    publicKey: submitter,
  });
  const signTransaction = async (xdr: string) => {
    const tx = new StellarTransaction(xdr, config.networkPassphrase);
    tx.sign(deps.relayerKeypair);
    return { signedTxXdr: tx.toXDR(), signerAddress: submitter };
  };
  // Under the relayer account's lock, as the release is (see account-lock.ts).
  await withAccountLock(submitter, async () => {
    // Waiting for the lock takes time, and the signature is still private here.
    await assertTimeToCosign(deps, position, escrow, label);
    const assembled = await writeClient.publish_rung_cosignature(
      { submitter, outpoint, rung, sig: cosignature },
      { timeoutInSeconds: PUBLISH_TIMEOUT_SECONDS, simulate: false },
    );
    // The simulation already sends the signature to the RPC server.
    deps.guard.markPublic(spend);
    await assembled.simulate();
    bidInclusionFeeOnly(assembled);
    await assembled.signAndSend({ signTransaction });
  });
}

/** Whether the contract holds the co-signature of the position's liquidation. */
export async function isRungCosigned(outpoint: { txid: Buffer; vout: number }): Promise<boolean> {
  const { result } = await readOnlyClient().is_rung_cosigned({ outpoint });
  return result;
}
