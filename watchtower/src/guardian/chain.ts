import { Client as WritzLendClient } from "writz-lend";
import { errorMessage } from "../log.ts";
import type { GuardianSigner } from "./signer.ts";

/** The guardian's one write to writz-lend. */
export interface GuardianChain {
  /** Send `guardian_pause` signed by the guardian and return its transaction hash. Throws when it was not confirmed. */
  pause(): Promise<string>;
}

export interface SorobanGuardianOptions {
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
 * `guardian_pause` through the generated writz-lend bindings: simulated,
 * signed by the guardian as the transaction source (its own authorisation),
 * sent, and waited for. The signer checks the envelope it is given against
 * that one call and the fee ceiling. It is sent whatever the pool's state:
 * on a pool already paused the contract changes nothing, at the cost of one
 * capped fee, so a pause never depends on what an RPC reports.
 */
export function sorobanGuardian(opts: SorobanGuardianOptions, signer: GuardianSigner): GuardianChain {
  const expected = { writzLendId: opts.writzLendId, maxFeeStroops: opts.feeStroops + opts.maxResourceFeeStroops };
  const client = new WritzLendClient({
    contractId: opts.writzLendId,
    rpcUrl: opts.rpcUrl,
    networkPassphrase: opts.networkPassphrase,
    allowHttp: new URL(opts.rpcUrl).protocol === "http:",
    publicKey: signer.publicKey,
    signTransaction: (txXdr: string) => signer.signGuardianPause(txXdr, opts.networkPassphrase, expected),
  });
  // The RPC URL can carry an API key, and SDK errors can quote it.
  const redact = (err: unknown) => new Error([opts.rpcUrl, new URL(opts.rpcUrl).href].reduce((m, u) => m.split(u).join("<stellar rpc>"), errorMessage(err)));
  return {
    async pause() {
      try {
        const tx = await client.guardian_pause({ guardian: signer.publicKey }, { fee: String(opts.feeStroops), timeoutInSeconds: opts.timeoutSeconds });
        const result = tx.result;
        if (result.isErr()) throw new Error(`writz-lend refused guardian_pause: ${result.unwrapErr().message}`);
        // `force`: on a pool already paused the call writes nothing, and it is sent all the same.
        const sent = await tx.signAndSend({ force: true });
        const transaction = sent.sendTransactionResponse?.hash;
        const status = sent.getTransactionResponse?.status;
        if (transaction === undefined || status !== "SUCCESS") throw new Error(`guardian_pause transaction ${transaction ?? "(no hash)"} ended ${status ?? "without a status"}`);
        return transaction;
      } catch (err) {
        throw redact(err);
      }
    },
  };
}
