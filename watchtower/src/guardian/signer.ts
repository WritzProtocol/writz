import { Address, Keypair, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";

/**
 * The guardian key, held in memory only. Its secret is parsed once from the
 * host's secret store (an environment variable that is then removed) and is
 * never returned, logged or serialised: `toJSON` and inspection show the
 * public key alone. It signs one thing, the envelope of a `guardian_pause`
 * transaction of this account (see `signGuardianPause`).
 */
export class GuardianSigner {
  readonly publicKey: string;
  readonly #keypair: Keypair;

  private constructor(keypair: Keypair) {
    this.#keypair = keypair;
    this.publicKey = keypair.publicKey();
  }

  /** `null` when the text is not a Stellar secret key; the text itself never appears in an error. */
  static fromSecret(secret: string): GuardianSigner | null {
    if (!StrKey.isValidEd25519SecretSeed(secret)) return null;
    return new GuardianSigner(Keypair.fromSecret(secret));
  }

  /** A throwaway signer for tests. */
  static random(): GuardianSigner {
    return new GuardianSigner(Keypair.random());
  }

  /**
   * Sign a `guardian_pause` transaction, in the shape the contract client
   * expects, and nothing else: the envelope must come from this account,
   * hold exactly one call, `guardian_pause(<this account>)` on `writzLendId`,
   * and cost at most `maxFeeStroops`. A faulty or hostile RPC can therefore
   * neither have the key sign another operation nor drain it through an
   * inflated resource fee.
   */
  async signGuardianPause(txXdr: string, networkPassphrase: string, expected: { writzLendId: string; maxFeeStroops: number }): Promise<{ signedTxXdr: string; signerAddress: string }> {
    const tx = TransactionBuilder.fromXDR(txXdr, networkPassphrase);
    if (!("source" in tx) || tx.source !== this.publicKey) throw new Error("guardian signer refuses a transaction from another source");
    const op = tx.operations.length === 1 ? tx.operations[0] : undefined;
    if (op?.type !== "invokeHostFunction" || op.source !== undefined) throw new Error("guardian signer refuses anything but one contract call");
    if (op.func.switch() !== xdr.HostFunctionType.hostFunctionTypeInvokeContract()) throw new Error("guardian signer refuses anything but a contract call");
    const call = op.func.invokeContract();
    const args = call.args();
    const pausesItself =
      Address.fromScAddress(call.contractAddress()).toString() === expected.writzLendId &&
      call.functionName().toString() === "guardian_pause" &&
      args.length === 1 &&
      args[0]!.switch() === xdr.ScValType.scvAddress() &&
      Address.fromScAddress(args[0]!.address()).toString() === this.publicKey;
    if (!pausesItself) throw new Error("guardian signer refuses any call but guardian_pause of its own account on writz-lend");
    if (!/^\d+$/.test(tx.fee) || Number(tx.fee) > expected.maxFeeStroops) throw new Error(`guardian signer refuses a fee of ${tx.fee} stroops, above the ${expected.maxFeeStroops} allowed`);
    tx.sign(this.#keypair);
    return { signedTxXdr: tx.toXDR(), signerAddress: this.publicKey };
  }

  toJSON(): { publicKey: string } {
    return { publicKey: this.publicKey };
  }

  toString(): string {
    return `GuardianSigner(${this.publicKey})`;
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return this.toString();
  }
}
