import { Address, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { oneContractCall, refuseFeeAbove } from "../signing.ts";

/**
 * The write-off key, held in memory only. Its secret is parsed once from the
 * host's secret store (an environment variable that is then removed) and is
 * never returned, logged or serialised: `toJSON` and inspection show the
 * public key alone. It signs one thing, the envelope of a `write_off`
 * transaction of one position (see `signWriteOff`).
 */
export class WriteOffSigner {
  readonly publicKey: string;
  readonly #keypair: Keypair;

  private constructor(keypair: Keypair) {
    this.#keypair = keypair;
    this.publicKey = keypair.publicKey();
  }

  /** `null` when the text is not a Stellar secret key; the text itself never appears in an error. */
  static fromSecret(secret: string): WriteOffSigner | null {
    if (!StrKey.isValidEd25519SecretSeed(secret)) return null;
    return new WriteOffSigner(Keypair.fromSecret(secret));
  }

  /** A throwaway signer for tests. */
  static random(): WriteOffSigner {
    return new WriteOffSigner(Keypair.random());
  }

  /**
   * Sign a `write_off` transaction, in the shape the contract client
   * expects, and nothing else: the envelope must come from this account,
   * hold exactly one call, `write_off(<outpoint>)` on `writzLendId` for the
   * position asked for (`outpoint`: its txid, 32 bytes in the contract's
   * internal byte order, and its output index), carry no authorisation
   * entry, and cost at most `maxFeeStroops`.
   * A faulty or hostile RPC can
   * therefore neither have the key sign another call, nor a write-off of
   * another position, nor drain it through an inflated resource fee.
   */
  async signWriteOff(
    txXdr: string,
    networkPassphrase: string,
    expected: { writzLendId: string; outpoint: { txid: Uint8Array; vout: number }; maxFeeStroops: number },
  ): Promise<{ signedTxXdr: string; signerAddress: string }> {
    const { tx, call, auth } = oneContractCall(txXdr, networkPassphrase, this.publicKey, "write-off");
    // write_off needs no authorisation: an entry would let this signature authorise something else.
    if (auth.length !== 0) throw new Error("write-off signer refuses a call carrying authorisation entries");
    const args = call.args();
    if (expected.outpoint.txid.length !== 32) throw new Error("write-off signer needs a 32-byte txid");
    const outpoint = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("txid"), val: xdr.ScVal.scvBytes(Buffer.from(expected.outpoint.txid)) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("vout"), val: xdr.ScVal.scvU32(expected.outpoint.vout) }),
    ]);
    const writesOff =
      Address.fromScAddress(call.contractAddress()).toString() === expected.writzLendId &&
      call.functionName().toString() === "write_off" &&
      args.length === 1 &&
      args[0]!.toXDR().equals(outpoint.toXDR());
    if (!writesOff) throw new Error("write-off signer refuses any call but write_off of the position asked for on writz-lend");
    refuseFeeAbove(tx, expected.maxFeeStroops, "write-off");
    tx.sign(this.#keypair);
    return { signedTxXdr: tx.toXDR(), signerAddress: this.publicKey };
  }

  toJSON(): { publicKey: string } {
    return { publicKey: this.publicKey };
  }

  toString(): string {
    return `WriteOffSigner(${this.publicKey})`;
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return this.toString();
  }
}
