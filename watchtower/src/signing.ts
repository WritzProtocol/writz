import { type FeeBumpTransaction, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";

/**
 * The envelope rules every key the watchtower holds signs under: a
 * transaction from that key's own account holding exactly one contract call,
 * and a fee within a ceiling. Each signer adds the rule for the one call it
 * signs. `label` names the signer in every refusal; no refusal shows a key.
 */

/**
 * The one contract call of an envelope from `source`, with the authorisation
 * entries attached to it, or a refusal. A fee-bump envelope has no `source`
 * of its own and is refused.
 */
export function oneContractCall(
  txXdr: string,
  networkPassphrase: string,
  source: string,
  label: string,
): { tx: Transaction; call: xdr.InvokeContractArgs; auth: xdr.SorobanAuthorizationEntry[] } {
  const tx: Transaction | FeeBumpTransaction = TransactionBuilder.fromXDR(txXdr, networkPassphrase);
  if (!("source" in tx) || tx.source !== source) throw new Error(`${label} signer refuses a transaction from another source`);
  const op = tx.operations.length === 1 ? tx.operations[0] : undefined;
  if (op?.type !== "invokeHostFunction" || op.source !== undefined) throw new Error(`${label} signer refuses anything but one contract call`);
  if (op.func.switch() !== xdr.HostFunctionType.hostFunctionTypeInvokeContract()) throw new Error(`${label} signer refuses anything but a contract call`);
  return { tx, call: op.func.invokeContract(), auth: op.auth ?? [] };
}

/** Refuse a transaction whose total fee, bid and resource fee, is above `maxFeeStroops`. */
export function refuseFeeAbove(tx: Transaction, maxFeeStroops: number, label: string): void {
  if (!/^\d+$/.test(tx.fee) || Number(tx.fee) > maxFeeStroops) throw new Error(`${label} signer refuses a fee of ${tx.fee} stroops, above the ${maxFeeStroops} allowed`);
}
