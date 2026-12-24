import { beforeEach, describe, expect, it } from "bun:test";
import { pendingDeposits, PositionAlreadyExistsError, type PendingDeposit } from "@/lib/flow/pendingDeposit";
import { memoryStorage } from "@/lib/flow/testStorage";
import { depositArgs, registerDeposit, trackDeposit, type DepositDeps, type SpvBundle } from "./deposit";

describe("depositArgs", () => {
  it("maps the relayer's SPV bundle and the lock onto writz-lend.deposit", () => {
    const scriptPubKey = Buffer.from("0020" + "aa".repeat(32), "hex");
    const keySig = Buffer.alloc(65, 0x1f);
    const args = depositArgs({
      pd: { stellarAddress: "GDEPOSITOR", btcPubkey: "02" + "11".repeat(32) },
      bundle: {
        sorobanArgs: {
          block_hash: "bb".repeat(32),
          merkle_proof: ["cc".repeat(32), "dd".repeat(32)],
          tx_index: 3,
          raw_tx: "0200000001",
          min_confirmations: 1,
        },
      },
      scriptPubKey,
      timelockHeight: 312_000,
      keySig,
    });
    expect(args).toEqual({
      depositor: "GDEPOSITOR",
      block_hash: Buffer.from("bb".repeat(32), "hex"),
      merkle_proof: [Buffer.from("cc".repeat(32), "hex"), Buffer.from("dd".repeat(32), "hex")],
      tx_index: 3,
      raw_tx: Buffer.from("0200000001", "hex"),
      p2wsh_script_pubkey: scriptPubKey,
      timelock_height: 312_000,
      user_pubkey: Buffer.from("02" + "11".repeat(32), "hex"),
      key_sig: keySig,
    });
  });
});

const OWNER = "GOWNER";
const TXID = "ab".repeat(32);
const TAKEN = 'Transaction simulation failed: "HostError: Error(Contract, #7)"';

const BUNDLE: SpvBundle = {
  txid: TXID,
  rawTxNoWitness: "02000000",
  confirmations: 6,
  sorobanArgs: { block_hash: "bb".repeat(32), merkle_proof: [], tx_index: 0, raw_tx: "02000000", min_confirmations: 6 },
};

function savePending(): void {
  const pd: PendingDeposit = {
    btcTxid: TXID,
    sats: "50000",
    vout: 0,
    p2wsh: "tb1qlock",
    btcPubkey: "02" + "11".repeat(32),
    timelockHeight: 312_000,
    stellarAddress: OWNER,
    positionIndex: 0,
    step: "confirming",
    createdAt: 1,
    updatedAt: 1,
  };
  pendingDeposits.save(pd);
}

/** Deps whose `getDepositor` answers from `depositors` in order, repeating the last. */
function deps(depositors: (string | null | Error)[], register: DepositDeps["register"]): DepositDeps {
  let reads = 0;
  return {
    pollSpv: async () => ({ ready: true, bundle: BUNDLE }),
    findOutput: async () => "unseen",
    locateDeposit: async () => "unseen",
    getDepositor: async () => {
      const next = depositors[Math.min(reads++, depositors.length - 1)];
      if (next instanceof Error) throw next;
      return next;
    },
    getTxStatus: async () => "NOT_FOUND",
    register,
    finalize: async () => {
      throw new Error("finalize not expected");
    },
    sleep: async () => {},
  };
}

const taken = async (): Promise<never> => {
  throw new Error(TAKEN);
};

async function caught(run: Promise<unknown>): Promise<unknown> {
  try {
    await run;
  } catch (e) {
    return e;
  }
  throw new Error("expected a rejection");
}

describe("a txid that already backs a position", () => {
  beforeEach(() => {
    Object.assign(globalThis, { window: globalThis, localStorage: memoryStorage() });
    savePending();
  });

  const register = (d: DepositDeps) =>
    registerDeposit({ owner: OWNER, signTransaction: async () => ({ signedTxXdr: "", signerAddress: OWNER }), signKeyProof: async () => "", emit: () => {}, deps: d });

  it("names another wallet's position when resuming", async () => {
    const e = await caught(trackDeposit(OWNER, { emit: () => {}, deps: deps(["GOTHER"], taken) }));
    expect(e).toBeInstanceOf(PositionAlreadyExistsError);
    expect(e).toMatchObject({ depositor: "GOTHER", wallet: OWNER, message: "PositionAlreadyExists" });
  });

  it("asks who holds the deposit output itself, and only once that output is known", async () => {
    pendingDeposits.update(OWNER, { vout: undefined });
    const asked: [string, number][] = [];
    const d: DepositDeps = {
      ...deps(["GOTHER"], taken),
      getDepositor: async (txid, vout) => {
        asked.push([txid, vout]);
        return "GOTHER";
      },
      findOutput: async () => {
        expect(asked).toEqual([]);
        return { vout: 4, sats: 50_000n };
      },
    };
    const e = await caught(trackDeposit(OWNER, { emit: () => {}, deps: d }));
    expect(e).toBeInstanceOf(PositionAlreadyExistsError);
    expect(asked).toEqual([[TXID, 4]]);
  });

  it("reads who holds the position when the contract rejects the deposit", async () => {
    const e = await caught(register(deps([null, "GOTHER"], taken)));
    expect(e).toBeInstanceOf(PositionAlreadyExistsError);
    expect(e).toMatchObject({ depositor: "GOTHER", wallet: OWNER, message: TAKEN });
  });

  it("names this wallet when it holds the position", async () => {
    const e = await caught(register(deps([null, OWNER], taken)));
    expect(e).toMatchObject({ depositor: OWNER, wallet: OWNER });
  });

  it("keeps the contract error when the position can't be read", async () => {
    const e = await caught(register(deps([null, new Error("socket hang up")], taken)));
    expect(e).not.toBeInstanceOf(PositionAlreadyExistsError);
    expect((e as Error).message).toBe(TAKEN);
  });

  it("leaves other deposit failures unchanged", async () => {
    const other = new Error('Transaction simulation failed: "HostError: Error(Contract, #10)"');
    const e = await caught(register(deps([null], async () => Promise.reject(other))));
    expect(e).toBe(other);
  });
});
