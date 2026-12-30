import { describe, expect, test } from "bun:test";
import * as ecc from "@bitcoinerlab/secp256k1";
import * as bitcoin from "bitcoinjs-lib";
import { config } from "@/config";
import { deriveP2WSH, getBitcoinNetwork } from "@/lib/bitcoin/address";
import {
  COSIGN_POLL_MS,
  COSIGN_WAIT_MS,
  checkReleasePsbt,
  isReleaseNotCosigned,
  RELEASE_FEE_CEILING_SAT,
  releaseAddressOf,
  releaseBlocker,
  releaseBtc,
  releaseFeeCap,
} from "./release";

const PUBKEY = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const position = { btcPubkey: PUBKEY, timelockHeight: 300_000, txid: "ab".repeat(32) };
const onNetwork = (a: string) => a.startsWith("tb1");

describe("releaseBlocker", () => {
  test("needs the deposit's Bitcoin details", () => {
    expect(releaseBlocker({ ...position, btcPubkey: undefined }, { address: "tb1q", pubkey: PUBKEY }, onNetwork)).toBe(
      "missing_details",
    );
  });

  test("needs a connected wallet", () => {
    expect(releaseBlocker(position, { address: null, pubkey: null }, onNetwork)).toBe("no_wallet");
  });

  test("the connected key must be the deposit's", () => {
    expect(releaseBlocker(position, { address: "tb1q", pubkey: "02" + "33".repeat(32) }, onNetwork)).toBe("wrong_account");
    expect(releaseBlocker(position, { address: "tb1q", pubkey: PUBKEY.toUpperCase() }, onNetwork)).toBeNull();
  });

  test("the destination must be on the configured network", () => {
    expect(releaseBlocker(position, { address: "bc1q", pubkey: PUBKEY }, onNetwork)).toBe("wrong_network");
  });
});

// ── The relayer's co-signed release, checked and finished here ──────────

function signer(seedByte: number) {
  const privateKey = Buffer.alloc(32, seedByte);
  const publicKey = Buffer.from(ecc.pointFromScalar(privateKey, true)!);
  return { publicKey, sign: (hash: Buffer) => Buffer.from(ecc.sign(hash, privateKey)) };
}

const PROTOCOL = signer(7);
const USER = signer(9);
const DEPOSIT_TXID = "cd".repeat(32);
const TIMELOCK = 300_000;
const NET = getBitcoinNetwork();

/** What the relayer's repay watcher publishes: the Path A release, signed by the protocol key only. */
function relayerPsbt(over: { recipient?: string; protocol?: typeof PROTOCOL; outputSat?: number; index?: number } = {}) {
  const lock = deriveP2WSH(PROTOCOL.publicKey.toString("hex"), USER.publicKey.toString("hex"), TIMELOCK);
  const psbt = new bitcoin.Psbt({ network: NET });
  psbt.addInput({
    hash: DEPOSIT_TXID,
    index: over.index ?? 1,
    witnessUtxo: { script: lock.scriptPubKey, value: 5_000_000 },
    witnessScript: lock.redeemScript,
    sequence: 0xffff_fffe,
  });
  psbt.addOutput({ address: over.recipient ?? releaseAddressOf(USER.publicKey.toString("hex"), NET), value: over.outputSat ?? 4_999_700 });
  psbt.signInput(0, over.protocol ?? PROTOCOL);
  return psbt;
}

const expected = {
  txid: DEPOSIT_TXID,
  vout: 1,
  protocolPubkey: PROTOCOL.publicKey.toString("hex"),
  userPubkey: USER.publicKey.toString("hex"),
  timelockHeight: TIMELOCK,
  network: NET,
  maxFeeSat: releaseFeeCap(300),
};

describe("checkReleasePsbt", () => {
  test("accepts the relayer's release and reads its output, amount and fee", () => {
    expect(checkReleasePsbt(relayerPsbt(), expected)).toEqual({
      vout: 1,
      amountSat: 5_000_000,
      feeSat: 300,
      recipient: releaseAddressOf(expected.userPubkey, NET),
    });
  });

  test("refuses a release paying anyone but the deposit key", () => {
    const other = releaseAddressOf(signer(3).publicKey.toString("hex"), NET);
    expect(() => checkReleasePsbt(relayerPsbt({ recipient: other }), expected)).toThrow("ReleaseMismatch: recipient");
  });

  test("refuses a release without the protocol's signature, or for another deposit", () => {
    expect(() => checkReleasePsbt(relayerPsbt(), { ...expected, protocolPubkey: signer(3).publicKey.toString("hex") })).toThrow(
      "ReleaseMismatch",
    );
    expect(() => checkReleasePsbt(relayerPsbt(), { ...expected, txid: "ef".repeat(32) })).toThrow("ReleaseMismatch: input");
  });

  test("refuses a release spending another output of the deposit transaction", () => {
    expect(() => checkReleasePsbt(relayerPsbt({ index: 0 }), expected)).toThrow("ReleaseMismatch: input");
    expect(() => checkReleasePsbt(relayerPsbt(), { ...expected, vout: 2 })).toThrow("ReleaseMismatch: input");
  });
});

describe("checkReleasePsbt utxo", () => {
  /** The deposit transaction itself, paying `valueSat` to the Writz lock at output 1. */
  function depositTx(valueSat: number) {
    const lock = deriveP2WSH(PROTOCOL.publicKey.toString("hex"), USER.publicKey.toString("hex"), TIMELOCK);
    const tx = new bitcoin.Transaction();
    tx.version = 2;
    tx.addInput(Buffer.alloc(32, 1), 0);
    tx.addOutput(Buffer.from("0014" + "22".repeat(20), "hex"), 1_000);
    tx.addOutput(lock.scriptPubKey, valueSat);
    return tx;
  }

  /** The relayer's release, but spending `tx` and carrying it as a non-witness UTXO. */
  function withNonWitnessUtxo(tx: bitcoin.Transaction) {
    const lock = deriveP2WSH(PROTOCOL.publicKey.toString("hex"), USER.publicKey.toString("hex"), TIMELOCK);
    const out = new bitcoin.Psbt({ network: NET });
    out.addInput({
      hash: tx.getId(),
      index: 1,
      witnessUtxo: { script: lock.scriptPubKey, value: 5_000_000 },
      witnessScript: lock.redeemScript,
      sequence: 0xffff_fffe,
    });
    out.addOutput({ address: releaseAddressOf(USER.publicKey.toString("hex"), NET), value: 4_999_700 });
    out.signInput(0, PROTOCOL);
    out.updateInput(0, { nonWitnessUtxo: tx.toBuffer() });
    return { psbt: out, expected: { ...expected, txid: tx.getId() } };
  }

  test("refuses a release whose witness UTXO understates the deposit, which would hide the real fee", () => {
    // The witness UTXO claims 5,000,000 sats, so the fee looks like 300; the deposit holds
    // 6,000,000, so a signer reading the non-witness UTXO would pay 1,000,300.
    const { psbt, expected: e } = withNonWitnessUtxo(depositTx(6_000_000));
    expect(() => checkReleasePsbt(psbt, e)).toThrow("ReleaseMismatch: utxo");
    // bitcoinjs-lib refuses to sign it too.
    expect(() => psbt.signInput(0, USER)).toThrow("doesn't match the non-witness UTXO");
  });

  test("refuses any non-witness UTXO, even one that agrees with the witness UTXO", () => {
    const { psbt, expected: e } = withNonWitnessUtxo(depositTx(5_000_000));
    expect(() => checkReleasePsbt(psbt, e)).toThrow("ReleaseMismatch: utxo");
  });
});

describe("checkReleasePsbt fee", () => {
  test("refuses a release that leaves most of the deposit as miner fee", () => {
    expect(() => checkReleasePsbt(relayerPsbt({ outputSat: 10_000 }), expected)).toThrow("ReleaseMismatch: fee");
  });

  test("refuses any fee when the bound is not a number", () => {
    for (const maxFeeSat of [NaN, Infinity, -1]) {
      expect(() => checkReleasePsbt(relayerPsbt({ outputSat: 5_000_000 - 300 }), { ...expected, maxFeeSat })).toThrow(
        "ReleaseMismatch: fee",
      );
    }
  });

  test("allows ten times the app's estimate, never more than the ceiling", () => {
    expect(releaseFeeCap(300)).toBe(3_000);
    expect(releaseFeeCap(5_000)).toBe(RELEASE_FEE_CEILING_SAT);
    expect(RELEASE_FEE_CEILING_SAT).toBe(10_000);
    expect(checkReleasePsbt(relayerPsbt({ outputSat: 5_000_000 - 3_000 }), expected).feeSat).toBe(3_000);
    expect(() => checkReleasePsbt(relayerPsbt({ outputSat: 5_000_000 - 3_001 }), expected)).toThrow("ReleaseMismatch: fee");
  });

  // The relayer pays `amount - RELEASE_FEE_SAT` (relayer/src/repay-watcher/handler.ts): 1,500 by
  // default, 300 as deployed, and it refuses to start above MAX_RELEASE_FEE_SAT, 3,000
  // (relayer/src/config.ts). Each must pass the bound at the app's 300 sat estimate.
  test.each([300, 1_500, 3_000])("accepts the relayer's fixed fee of %d sats", (relayerFeeSat) => {
    expect(checkReleasePsbt(relayerPsbt({ outputSat: 5_000_000 - relayerFeeSat }), expected).feeSat).toBe(relayerFeeSat);
  });
});

describe("releaseBtc", () => {
  const chainPosition = (status: "active" | "closed" | "liquidating", debt = 0n) => ({
    txid: DEPOSIT_TXID,
    vout: 1,
    status,
    depositor: "GOWNER",
    collateralSats: 5_000_000n,
    debtStroops: debt,
    storedDebtStroops: debt,
    timelockHeight: TIMELOCK,
    maturityHeight: TIMELOCK - 4_320,
    userPubkey: USER.publicKey.toString("hex"),
    scriptPubKey: "",
    ledger: 1,
  });
  const position = {
    id: DEPOSIT_TXID,
    owner: "GOWNER",
    txid: DEPOSIT_TXID,
    collateralSats: "5000000",
    debtStroops: "0",
    index: 0,
    status: "closed" as const,
    createdAt: 0,
    vout: 1,
  };
  /** Xverse: adds the user's signature to input 0. */
  const signPsbt = async (b64: string) => {
    const p = bitcoin.Psbt.fromBase64(b64, { network: NET });
    p.signInput(0, USER);
    return p.toBase64();
  };

  test("fetches the co-signed release, has the user sign it and broadcasts a valid Path A spend", async () => {
    (config.bitcoin as { protocolPubkey: string }).protocolPubkey = expected.protocolPubkey;
    let polls = 0;
    let broadcast = "";
    const closed: string[] = [];
    const out = await releaseBtc({
      position,
      signPsbt,
      stellarAddress: "GOWNER",
      signTransaction: (async () => ({ signedTxXdr: "", signerAddress: "GOWNER" })) as never,
      emit: () => {},
      deps: {
        read: async () => chainPosition("closed"),
        feeEstimate: async () => 300,
        getReleasePsbt: async () => (++polls < 2 ? null : relayerPsbt().toBuffer()),
        close: async ({ txid }) => void closed.push(txid),
        broadcast: async (hex) => {
          broadcast = hex;
          return "aa".repeat(32);
        },
        sleep: async () => {},
      },
    });
    expect(out).toEqual({ btcTxid: "aa".repeat(32), recipient: releaseAddressOf(expected.userPubkey, NET) });
    expect(closed).toEqual([]);
    const tx = bitcoin.Transaction.fromHex(broadcast);
    // [user_sig, protocol_sig, 0x01, redeem_script]: the cooperative branch.
    expect(tx.ins[0].witness).toHaveLength(4);
    expect(tx.ins[0].witness[2]).toEqual(Buffer.from([1]));
  });

  test("closes a loan that never borrowed before waiting for the co-signature", async () => {
    (config.bitcoin as { protocolPubkey: string }).protocolPubkey = expected.protocolPubkey;
    const closed: unknown[] = [];
    const asked: unknown[] = [];
    await releaseBtc({
      position,
      signPsbt,
      stellarAddress: "GOWNER",
      signTransaction: (async () => ({ signedTxXdr: "", signerAddress: "GOWNER" })) as never,
      emit: () => {},
      deps: {
        read: async (...at) => {
          asked.push(["read", ...at]);
          return chainPosition("active");
        },
        feeEstimate: async () => 300,
        getReleasePsbt: async (...at) => {
          asked.push(["release", ...at]);
          return relayerPsbt().toBuffer();
        },
        close: async ({ txid, vout }) => void closed.push([txid, vout]),
        broadcast: async () => "bb".repeat(32),
        sleep: async () => {},
      },
    });
    expect(closed).toEqual([[DEPOSIT_TXID, 1]]);
    expect(asked).toEqual([["read", DEPOSIT_TXID, 1], ["release", DEPOSIT_TXID, 1]]);
  });

  test("closes, fetches and checks the release at the output this device recorded, whatever the read answers", async () => {
    (config.bitcoin as { protocolPubkey: string }).protocolPubkey = expected.protocolPubkey;
    const asked: unknown[] = [];
    await releaseBtc({
      position,
      signPsbt,
      stellarAddress: "GOWNER",
      signTransaction: (async () => ({ signedTxXdr: "", signerAddress: "GOWNER" })) as never,
      emit: () => {},
      deps: {
        read: async () => ({ ...chainPosition("active"), txid: "cd".repeat(32), vout: 9 }),
        feeEstimate: async () => 300,
        getReleasePsbt: async (...at) => {
          asked.push(["release", ...at]);
          return relayerPsbt().toBuffer();
        },
        close: async ({ txid, vout }) => void asked.push(["close", txid, vout]),
        broadcast: async () => "bb".repeat(32),
        sleep: async () => {},
      },
    });
    expect(asked).toEqual([["close", DEPOSIT_TXID, 1], ["release", DEPOSIT_TXID, 1]]);
  });

  test("refuses a loan with no recorded output instead of searching the transaction for one", async () => {
    let reads = 0;
    const release = releaseBtc({
      position: { ...position, vout: undefined },
      signPsbt,
      stellarAddress: "GOWNER",
      signTransaction: (async () => ({ signedTxXdr: "", signerAddress: "GOWNER" })) as never,
      emit: () => {},
      deps: {
        read: async () => {
          reads++;
          return chainPosition("closed");
        },
        feeEstimate: async () => 300,
        getReleasePsbt: async () => relayerPsbt().toBuffer(),
        close: async () => {},
        broadcast: async () => "bb".repeat(32),
        sleep: async () => {},
      },
    });
    await expect(release).rejects.toThrow("PositionNotFound");
    expect(reads).toBe(0);
  });

  test("refuses a loan that still owes, and gives up when Writz never co-signs", async () => {
    (config.bitcoin as { protocolPubkey: string }).protocolPubkey = expected.protocolPubkey;
    const base = {
      position,
      signPsbt,
      stellarAddress: "GOWNER",
      signTransaction: (async () => ({ signedTxXdr: "", signerAddress: "GOWNER" })) as never,
      emit: () => {},
    };
    const deps = {
      feeEstimate: async () => 300,
      getReleasePsbt: async () => null,
      close: async () => {},
      broadcast: async () => "",
      sleep: async () => {},
    };
    await expect(releaseBtc({ ...base, deps: { ...deps, read: async () => chainPosition("active", 5n) } })).rejects.toThrow(
      "LoanNotRepaid",
    );
    await expect(releaseBtc({ ...base, deps: { ...deps, read: async () => chainPosition("closed") } })).rejects.toThrow(
      "ReleaseNotCosigned",
    );
    await expect(
      releaseBtc({ ...base, deps: { ...deps, read: async () => chainPosition("liquidating", 5n) } }),
    ).rejects.toThrow("PositionNotActive");
  });

  test("waits ten minutes for the co-signature, polling every five seconds, before stopping", async () => {
    (config.bitcoin as { protocolPubkey: string }).protocolPubkey = expected.protocolPubkey;
    expect(COSIGN_POLL_MS).toBe(5_000);
    expect(COSIGN_WAIT_MS).toBe(10 * 60_000);
    let waited = 0;
    let reads = 0;
    const error = await releaseBtc({
      position,
      signPsbt,
      stellarAddress: "GOWNER",
      signTransaction: (async () => ({ signedTxXdr: "", signerAddress: "GOWNER" })) as never,
      emit: () => {},
      deps: {
        read: async () => chainPosition("closed"),
        feeEstimate: async () => 300,
        getReleasePsbt: async () => {
          reads++;
          return null;
        },
        close: async () => {},
        broadcast: async () => "",
        sleep: async (ms) => void (waited += ms),
      },
    }).catch((e: unknown) => e);
    expect(isReleaseNotCosigned(error)).toBe(true);
    expect(waited).toBe(COSIGN_WAIT_MS);
    expect(reads).toBe(COSIGN_WAIT_MS / COSIGN_POLL_MS + 1);
  });

  test("a signature published after three minutes, as on a busy network, is still picked up", async () => {
    (config.bitcoin as { protocolPubkey: string }).protocolPubkey = expected.protocolPubkey;
    let waited = 0;
    const out = await releaseBtc({
      position,
      signPsbt,
      stellarAddress: "GOWNER",
      signTransaction: (async () => ({ signedTxXdr: "", signerAddress: "GOWNER" })) as never,
      emit: () => {},
      deps: {
        read: async () => chainPosition("closed"),
        // The relayer's publish landed 5.5 minutes after the repay.
        feeEstimate: async () => 300,
        getReleasePsbt: async () => (waited >= 330_000 ? relayerPsbt().toBuffer() : null),
        close: async () => {},
        broadcast: async () => "cc".repeat(32),
        sleep: async (ms) => void (waited += ms),
      },
    });
    expect(out.btcTxid).toBe("cc".repeat(32));
    expect(waited).toBe(330_000);
  });

  test("checking again after a timeout resumes the wait without closing the loan again", async () => {
    (config.bitcoin as { protocolPubkey: string }).protocolPubkey = expected.protocolPubkey;
    const closed: string[] = [];
    const steps: string[] = [];
    let published = false;
    let status: "active" | "closed" = "active";
    const run = () =>
      releaseBtc({
        position,
        signPsbt,
        stellarAddress: "GOWNER",
        signTransaction: (async () => ({ signedTxXdr: "", signerAddress: "GOWNER" })) as never,
        emit: (e) => void (e.type === "preparing" && e.step && steps.push(e.step)),
        deps: {
          read: async () => chainPosition(status),
          feeEstimate: async () => 300,
          getReleasePsbt: async () => (published ? relayerPsbt().toBuffer() : null),
          close: async ({ txid }) => {
            closed.push(txid);
            status = "closed";
          },
          broadcast: async () => "dd".repeat(32),
          sleep: async () => {},
        },
      });

    const first = await run().catch((e: unknown) => e);
    expect(isReleaseNotCosigned(first)).toBe(true);
    expect(closed).toEqual([DEPOSIT_TXID]);

    published = true;
    steps.length = 0;
    const out = await run();
    expect(out.btcTxid).toBe("dd".repeat(32));
    expect(closed).toEqual([DEPOSIT_TXID]);
    expect(steps).toEqual(["reading", "cosign", "broadcasting"]);
  });

  test("bounds the fee by the app's estimate, so a release taking more never reaches the wallet", async () => {
    (config.bitcoin as { protocolPubkey: string }).protocolPubkey = expected.protocolPubkey;
    let signed = 0;
    const run = (estimateSat: number) =>
      releaseBtc({
        position,
        signPsbt: async (b64) => {
          signed++;
          return signPsbt(b64);
        },
        stellarAddress: "GOWNER",
        signTransaction: (async () => ({ signedTxXdr: "", signerAddress: "GOWNER" })) as never,
        emit: () => {},
        deps: {
          read: async () => chainPosition("closed"),
          feeEstimate: async () => estimateSat,
          // A 4,000 sat fee: above the cap at a 300 sat estimate, below it at 400.
          getReleasePsbt: async () => relayerPsbt({ outputSat: 4_996_000 }).toBuffer(),
          close: async () => {},
          broadcast: async () => "ee".repeat(32),
          sleep: async () => {},
        },
      });

    await expect(run(300)).rejects.toThrow("ReleaseMismatch: fee");
    expect(signed).toBe(0);
    expect((await run(400)).btcTxid).toBe("ee".repeat(32));
    expect(signed).toBe(1);
  });

  test("only the co-sign timeout is resumable", () => {
    expect(isReleaseNotCosigned(new Error("ReleaseNotCosigned"))).toBe(true);
    expect(isReleaseNotCosigned(new Error("ReleaseMismatch: recipient"))).toBe(false);
    expect(isReleaseNotCosigned("ReleaseNotCosigned")).toBe(false);
  });
});
