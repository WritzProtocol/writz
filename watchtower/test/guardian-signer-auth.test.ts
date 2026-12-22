import { describe, expect, test } from "bun:test";
import { Account, Address, Keypair, Networks, Operation, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { GuardianSigner } from "../src/guardian/signer.ts";
import { LEND_ID, SPV_ID } from "./helpers.ts";

const PASSPHRASE = Networks.TESTNET;
const expected = { writzLendId: LEND_ID, maxFeeStroops: 1_000_000 };

const envelope = (source: string, op: xdr.Operation, fee = "100") =>
  new TransactionBuilder(new Account(source, "1"), { fee, networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(30).build().toXDR();

const contractFn = (contract: string, fn: string, args: xdr.ScVal[]) =>
  xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args }));

const invocation = (contract: string, fn: string, args: xdr.ScVal[], subInvocations: xdr.SorobanAuthorizedInvocation[] = []) =>
  new xdr.SorobanAuthorizedInvocation({ function: contractFn(contract, fn, args), subInvocations });

const sourceEntry = (root: xdr.SorobanAuthorizedInvocation) => new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: root });

/** `guardian_pause(guardian)` on writz-lend carrying these authorisation entries. */
const pause = (guardian: string, auth: xdr.SorobanAuthorizationEntry[]) =>
  Operation.invokeHostFunction({
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(new xdr.InvokeContractArgs({ contractAddress: new Address(LEND_ID).toScAddress(), functionName: "guardian_pause", args: [new Address(guardian).toScVal()] })),
    auth,
  });

describe("GuardianSigner authorisation entries", () => {
  test("signs with no entry, or with its own source-account entry for guardian_pause", async () => {
    const signer = GuardianSigner.random();
    const me = new Address(signer.publicKey).toScVal();
    for (const auth of [[], [sourceEntry(invocation(LEND_ID, "guardian_pause", [me]))]]) {
      const { signedTxXdr } = await signer.signGuardianPause(envelope(signer.publicKey, pause(signer.publicKey, auth)), PASSPHRASE, expected);
      expect(TransactionBuilder.fromXDR(signedTxXdr, PASSPHRASE).signatures).toHaveLength(1);
    }
  });

  test("refuses any injected entry", async () => {
    const signer = GuardianSigner.random();
    const me = new Address(signer.publicKey).toScVal();
    const own = sourceEntry(invocation(LEND_ID, "guardian_pause", [me]));
    const other = Keypair.random();
    const addressEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({ address: new Address(other.publicKey()).toScAddress(), nonce: xdr.Int64.fromString("1"), signatureExpirationLedger: 100, signature: xdr.ScVal.scvVoid() }),
      ),
      rootInvocation: invocation(LEND_ID, "guardian_pause", [me]),
    });
    const cases: [string, xdr.SorobanAuthorizationEntry[]][] = [
      ["a second entry", [own, own]],
      ["another function", [sourceEntry(invocation(LEND_ID, "set_paused", [me, xdr.ScVal.scvBool(false)]))]],
      ["another contract", [sourceEntry(invocation(SPV_ID, "guardian_pause", [me]))]],
      ["another guardian", [sourceEntry(invocation(LEND_ID, "guardian_pause", [new Address(other.publicKey()).toScVal()]))]],
      ["a sub-invocation", [sourceEntry(invocation(LEND_ID, "guardian_pause", [me], [invocation(SPV_ID, "set_admin", [me])]))]],
      ["address credentials", [addressEntry]],
    ];
    for (const [what, auth] of cases) {
      await expect(signer.signGuardianPause(envelope(signer.publicKey, pause(signer.publicKey, auth)), PASSPHRASE, expected), what).rejects.toThrow(
        /guardian signer refuses authorisation entries other than its own for guardian_pause on writz-lend/,
      );
    }
  });

  test("refuses a fee-bump envelope", async () => {
    const signer = GuardianSigner.random();
    const inner = TransactionBuilder.fromXDR(envelope(signer.publicKey, pause(signer.publicKey, [])), PASSPHRASE);
    if (!("source" in inner)) throw new Error("expected a plain transaction");
    const bump = TransactionBuilder.buildFeeBumpTransaction(signer.publicKey, "200", inner, PASSPHRASE).toXDR();
    await expect(signer.signGuardianPause(bump, PASSPHRASE, expected)).rejects.toThrow(/guardian signer refuses a transaction from another source/);
  });
});
