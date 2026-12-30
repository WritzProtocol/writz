import { scValToNative, xdr } from "@stellar/stellar-sdk";

/**
 * `total_scaled_supply` of the `ProtocolState` a read returned, by name: the
 * generated client decodes a struct by position, which is wrong against a
 * contract deployed with other fields.
 */
export function totalScaledSupplyOf(retval: xdr.ScVal): bigint {
  const total = (scValToNative(retval) as Record<string, unknown> | null)?.["total_scaled_supply"];
  if (typeof total !== "bigint") throw new Error("get_protocol_state returned no total_scaled_supply");
  return total;
}
