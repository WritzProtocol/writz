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
export type WriteOffOutcome = { kind: "sent"; transaction: string } | { kind: "refused"; error: string };

/** The write-off job's one write to writz-lend. */
export interface WriteOffChain {
  /** The account that signs and pays for every write-off. */
  readonly account: string;
  /**
   * Simulate `write_off(txid)` and, only when writz-lend accepts it, send it
   * and wait for it. `txid` is display-order hex. Throws when a simulated
   * write-off was not confirmed.
   */
  writeOff(txid: string): Promise<WriteOffOutcome>;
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
  const redact = (err: unknown) => new Error([opts.rpcUrl, new URL(opts.rpcUrl).href].reduce((m, u) => m.split(u).join("<stellar rpc>"), errorMessage(err)));
  return {
    account: signer.publicKey,
    async writeOff(txid: string): Promise<WriteOffOutcome> {
      const internal = internalHash(txid);
      try {
        const tx = await client.write_off({ txid: Buffer.from(internal) }, { fee: String(opts.feeStroops), timeoutInSeconds: opts.timeoutSeconds });
        const result = tx.result;
        if (result.isErr()) {
          const message = result.unwrapErr().message;
          return { kind: "refused", error: errorNames.get(message) ?? message };
        }
        const sent = await tx.signAndSend({
          signTransaction: (txXdr: string) => signer.signWriteOff(txXdr, opts.networkPassphrase, { writzLendId: opts.writzLendId, txid: internal, maxFeeStroops }),
        });
        const transaction = sent.sendTransactionResponse?.hash;
        const status = sent.getTransactionResponse?.status;
        if (transaction === undefined || status !== "SUCCESS") throw new Error(`write_off transaction ${transaction ?? "(no hash)"} ended ${status ?? "without a status"}`);
        return { kind: "sent", transaction };
      } catch (err) {
        throw redact(err);
      }
    },
  };
}
