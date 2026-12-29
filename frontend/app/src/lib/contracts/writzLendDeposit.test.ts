import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import { StrKey, xdr } from "@stellar/stellar-sdk";
import { AssembledTransaction } from "@stellar/stellar-sdk/contract";
import { Client } from "@/lib/contracts/writzLendGenerated";
import { depositWithoutLadder, type DepositArgs } from "./writzLendDeposit";

const DEPOSITOR = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7));
const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 9));

const args: DepositArgs = {
  depositor: DEPOSITOR,
  block_hash: Buffer.alloc(32, 0xbb),
  merkle_proof: [Buffer.alloc(32, 0xcc), Buffer.alloc(32, 0xdd)],
  tx_index: 3,
  raw_tx: Buffer.from("0200000001", "hex"),
  p2wsh_script_pubkey: Buffer.from("0020" + "aa".repeat(32), "hex"),
  timelock_height: 312_000,
  user_pubkey: Buffer.from("02" + "11".repeat(32), "hex"),
  key_sig: Buffer.alloc(65, 0x1f),
};

const build = spyOn(AssembledTransaction, "build").mockImplementation(async () => ({}) as never);
afterEach(() => build.mockClear());
afterAll(() => build.mockRestore());

const client = () =>
  new Client({ contractId: CONTRACT, networkPassphrase: "test", rpcUrl: "https://rpc.example", publicKey: DEPOSITOR });

const bytes = (b: Buffer) => xdr.ScVal.scvBytes(b);
/** What the deployed contract takes, in order: each name with its encoded value. */
const ENCODED: [keyof DepositArgs, xdr.ScVal][] = [
  ["depositor", xdr.ScVal.scvAddress(xdr.ScAddress.scAddressTypeAccount(xdr.PublicKey.publicKeyTypeEd25519(Buffer.alloc(32, 7))))],
  ["block_hash", bytes(args.block_hash)],
  ["merkle_proof", xdr.ScVal.scvVec(args.merkle_proof.map(bytes))],
  ["tx_index", xdr.ScVal.scvU32(3)],
  ["raw_tx", bytes(args.raw_tx)],
  ["p2wsh_script_pubkey", bytes(args.p2wsh_script_pubkey)],
  ["timelock_height", xdr.ScVal.scvU32(312_000)],
  ["user_pubkey", bytes(args.user_pubkey)],
  ["key_sig", bytes(args.key_sig)],
];

describe("depositWithoutLadder", () => {
  it("sends the 9 arguments the deployed contract takes, in its order and types", async () => {
    await depositWithoutLadder(client(), args);
    expect(build).toHaveBeenCalledTimes(1);
    const sent = build.mock.calls[0]![0] as { method: string; contractId: string; publicKey: string; args: xdr.ScVal[] };
    expect(sent.method).toBe("deposit");
    expect(sent.contractId).toBe(CONTRACT);
    expect(sent.publicKey).toBe(DEPOSITOR);
    expect(sent.args.map((v) => v.toXDR("base64"))).toEqual(ENCODED.map(([, v]) => v.toXDR("base64")));
  });

  it("takes them by the names the contract declares, before the two it adds", () => {
    const declared = client().spec.getFunc("deposit").inputs().map((input) => input.name().toString());
    expect(declared).toEqual([...ENCODED.map(([name]) => name), "payout_spk", "ladder"]);
  });

  it("leaves the generated method alone", async () => {
    const c = client();
    await depositWithoutLadder(c, args);
    build.mockClear();
    const sig = Buffer.alloc(65, 1);
    await c.deposit({ ...args, payout_spk: Buffer.alloc(22), ladder: Array(10).fill(sig) });
    expect((build.mock.calls[0]![0] as { args: xdr.ScVal[] }).args).toHaveLength(11);
  });
});
