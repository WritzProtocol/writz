import Wallet, { BitcoinNetworkType, signMultipleTransactions, type BitcoinProvider } from "sats-connect";
import { errorMessage } from "@/lib/wallet/rejection";
import type { Rung } from "./ladder";

export type Answer = { psbt: string; error: null } | { psbt: null; error: string };

const refused = (error: string): Answer => ({ psbt: null, error });

/** One RPC `signPsbt`, as the release flow makes it. Keeps the wallet's own error code and text, which the app's `xverseRequest` hides. */
export async function signOne(rung: Rung, address: string): Promise<Answer> {
  try {
    const res = await Wallet.request("signPsbt", { psbt: rung.psbtBase64, signInputs: { [address]: [0] }, broadcast: false });
    return res.status === "success" ? { psbt: res.result.psbt, error: null } : refused(`code ${res.error.code}: ${res.error.message}`);
  } catch (e) {
    return refused(errorMessage(e));
  }
}

/** The legacy batch call, one answer per rung. */
export async function signBatch(rungs: Rung[], address: string): Promise<Answer[]> {
  let answers: Answer[] | null = null;
  let error = "closed or refused, with no reason given";
  // The library turns every failure into onCancel with no argument, so the call is watched here to keep the reason.
  const getProvider = async (): Promise<BitcoinProvider | undefined> => {
    const provider = window.XverseProviders?.BitcoinProvider ?? window.BitcoinProvider;
    if (!provider) return undefined;
    return {
      signMultipleTransactions: async (request: string) => {
        try {
          return await provider.signMultipleTransactions(request);
        } catch (e) {
          error = errorMessage(e);
          throw e;
        }
      },
    } as BitcoinProvider;
  };
  try {
    await signMultipleTransactions({
      getProvider,
      payload: {
        network: { type: BitcoinNetworkType.Signet },
        message: "Sign the Writz liquidation ladder",
        psbts: rungs.map((r) => ({ psbtBase64: r.psbtBase64, inputsToSign: [{ address, signingIndexes: [0], sigHash: 1 }] })),
      },
      onFinish: (res) => {
        answers = rungs.map((_, i) => {
          const psbt = res[i]?.psbtBase64;
          return psbt ? { psbt, error: null } : refused("no PSBT returned for this rung");
        });
      },
      onCancel: () => {},
    });
  } catch (e) {
    error = errorMessage(e);
  }
  return answers ?? rungs.map(() => refused(error));
}
