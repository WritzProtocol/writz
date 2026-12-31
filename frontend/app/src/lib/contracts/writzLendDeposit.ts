import { xdr } from "@stellar/stellar-sdk";
import { Client as ContractClient, Spec, type AssembledTransaction, type Result } from "@stellar/stellar-sdk/contract";
import type { Client, Outpoint } from "@/lib/contracts/writzLendGenerated";

type GeneratedArgs = Parameters<Client["deposit"]>[0];
export type DepositArgs = Omit<GeneratedArgs, "payout_spk" | "ladder">;

const ARG_COUNT = 9;

/**
 * `deposit` as the `writz-lend` deployed today takes it (`writzLend` in
 * `contracts/deployments/testnet.json`): without `payout_spk` and `ladder`,
 * the two arguments the contract in this repository adds at the end. That
 * contract refuses a call with any other number of arguments, so the generated
 * `client.deposit` cannot be used against it.
 *
 * #512 replaces this with the generated method when the app signs the ladder.
 */
export function depositWithoutLadder(
  client: Client,
  args: DepositArgs,
): Promise<AssembledTransaction<Result<Outpoint>>> {
  const entries = client.spec.entries.map((entry) => {
    if (entry.switch().name !== "scSpecEntryFunctionV0" || entry.functionV0().name().toString() !== "deposit") return entry;
    const copy = xdr.ScSpecEntry.fromXDR(entry.toXDR());
    copy.functionV0().inputs(copy.functionV0().inputs().slice(0, ARG_COUNT));
    return copy;
  });
  const deployed = new ContractClient(new Spec(entries), client.options) as unknown as {
    deposit(args: DepositArgs): Promise<AssembledTransaction<Result<Outpoint>>>;
  };
  return deployed.deposit(args);
}
