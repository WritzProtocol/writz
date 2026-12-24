import { TransactionBuilder } from "@stellar/stellar-sdk";
import { Client as WritzLendClient } from "writz-lend";
import { errorMessage } from "../log.ts";
import { internalHash } from "../stellar/spv.ts";
import type { WriteOffSigner } from "./signer.ts";

/**
 * What writz-lend answered when the write-off was simulated: sent and
 * confirmed, or refused with the contract error's name (`NotDefaulted`,
 * `PositionNotActive`, `StaleBitcoinTip`, ...), in which case nothing was
 * sent.
 */
export type WriteOffOutcome = { kind: "sent"; transaction: string; /** The signed envelope's fee: the most it was charged. */ feeStroops: number } | { kind: "refused"; error: string };

/**
 * A write-off that was not confirmed. `feeStroops` is the fee of the
 * envelope the key signed, or `null` when it failed before signing: a signed
 * envelope may have reached the network and been charged.
 */
export class WriteOffSendError extends Error {
  constructor(
    message: string,
    readonly feeStroops: number | null,
  ) {
    super(message);
    this.name = "WriteOffSendError";
  }
}

/** The write-off job's one write to writz-lend. */
export interface WriteOffChain {
  /** The account that signs and pays for every write-off. */
  readonly account: string;
  /** The most one write-off transaction may cost: the bid plus the resource-fee cap. */
  readonly maxFeeStroops: number;
  /**
   * Simulate `write_off(outpoint)` and, only when writz-lend accepts it,
   * send it and wait for it. `txid` is display-order hex and `vout` the
   * position's output index. Throws a `WriteOffSendError` when a simulated
   * write-off was not confirmed.
   */
  writeOff(txid: string, vout: number): Promise<WriteOffOutcome>;
}

export interface SorobanWriteOffOptions {
  writzLendId: string;
  rpcUrl: string;
  networkPassphrase: string;
  /** Inclusion fee bid of the transaction, in stroops. */
  feeStroops: number;
  /** The most the simulated resource fee may add to the bid, in stroops. */
  maxResourceFeeStroops: number;
  /** How long the transaction stays valid and is waited for. */
  timeoutSeconds: number;
}

/**
 * `write_off` through the generated writz-lend bindings. It is simulated
 * first, so a refusal (the position is not in default yet, is already
 * closed or written off, or the light client is mid-reorg) costs nothing and
 * sends nothing; that also makes a repeated call harmless. An accepted one
 * is signed by the write-off account as the transaction source (the entry
 * point needs no authorisation), sent and waited for. The signer checks the
 * envelope it is given against that one call for that one position and
 * against the fee ceiling.
 */
export function sorobanWriteOff(opts: SorobanWriteOffOptions, signer: WriteOffSigner): WriteOffChain {
  const maxFeeStroops = opts.feeStroops + opts.maxResourceFeeStroops;
  const client = new WritzLendClient({
    contractId: opts.writzLendId,
    rpcUrl: opts.rpcUrl,
    networkPassphrase: opts.networkPassphrase,
    allowHttp: new URL(opts.rpcUrl).protocol === "http:",
    publicKey: signer.publicKey,
  });
  // The bindings report a contract error by its documentation; name it instead.
  const errorNames = new Map(client.spec.errorCases().map((c) => [c.doc().toString(), c.name().toString()]));
  // The RPC URL can carry an API key, and SDK errors can quote it.
  const redact = (err: unknown) => ([opts.rpcUrl, new URL(opts.rpcUrl).href].reduce((m, u) => m.split(u).join("<stellar rpc>"), errorMessage(err)));
  return {
    account: signer.publicKey,
    maxFeeStroops,
    async writeOff(txid: string, vout: number): Promise<WriteOffOutcome> {
      const outpoint = { txid: Buffer.from(internalHash(txid)), vout };
      let signedFee: number | null = null;
      try {
        const tx = await client.write_off({ outpoint }, { fee: String(opts.feeStroops), timeoutInSeconds: opts.timeoutSeconds });
        const result = tx.result;
        if (result.isErr()) {
          const message = result.unwrapErr().message;
          return { kind: "refused", error: errorNames.get(message) ?? message };
        }
        const sent = await tx.signAndSend({
          signTransaction: async (txXdr: string) => {
            const signed = await signer.signWriteOff(txXdr, opts.networkPassphrase, { writzLendId: opts.writzLendId, outpoint, maxFeeStroops });
            signedFee = Number(TransactionBuilder.fromXDR(signed.signedTxXdr, opts.networkPassphrase).fee);
            return signed;
          },
        });
        const transaction = sent.sendTransactionResponse?.hash;
        const status = sent.getTransactionResponse?.status;
        if (transaction === undefined || status !== "SUCCESS") throw new Error(`write_off transaction ${transaction ?? "(no hash)"} ended ${status ?? "without a status"}`);
        return { kind: "sent", transaction, feeStroops: signedFee ?? maxFeeStroops };
      } catch (err) {
        throw new WriteOffSendError(redact(err), signedFee);
      }
    },
  };
}
