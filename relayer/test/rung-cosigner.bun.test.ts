/**
 * The rung co-signer: the path that signs a liquidation transaction with the
 * protocol key and publishes the signature on writz-lend. As in
 * repay-full-handler.bun.test.ts, the handler and the generated client are
 * the real ones and talk to a fake RPC in this process, with throwaway keys.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { buildLadder, deriveDepositAddress, finalizeRung, keyPairFromPrivkey, ladderSubmission } from "@writz/bitcoin-script";
import * as btc from "bitcoinjs-lib";
import { Keypair, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { Escrow, LadderView, Position } from "writz-lend";
import { withAccountLock } from "../src/account-lock";
import { config } from "../src/config";
import { ConflictingProtocolSpend, openSpendGuard, type ProtocolSpendGuard } from "../src/protocol-spend-guard";
import { PUBLISH_TIMEOUT_SECONDS, handleRepayFull } from "../src/repay-watcher/handler";
import { MAX_RELEASE_ATTEMPTS, releaseRetryDelayMs } from "../src/repay-watcher/release-store";
import { COSIGN_DEADLINE_MARGIN_BLOCKS, handleRungCosign, isRungCosigned } from "../src/rung-cosigner/handler";
import { decodeRungEvent, runRungCycle, runRungPollCycle, runRungSweep } from "../src/rung-cosigner/poller";
import { openRungStore } from "../src/rung-cosigner/rung-store";
import { FakeSoroban, INCLUSION_FEE, RESOURCE_FEE, invocation } from "./helpers/fake-soroban";

const LEND = StrKey.encodeContract(Buffer.alloc(32, 7));
const NETWORK = btc.networks.testnet;
const RELAYER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9));
const PROTOCOL = keyPairFromPrivkey(Buffer.alloc(32, 1), NETWORK);
const USER = keyPairFromPrivkey(Buffer.alloc(32, 2), NETWORK);
const p2wpkh = (byte: number) => Buffer.concat([Buffer.from("0014", "hex"), Buffer.alloc(20, byte)]);
const KEEPER_SPK = p2wpkh(0x22);
const PAYOUT_SPK = p2wpkh(0x33);
const TIMELOCK = 400_000;
const AMOUNT = 250_000;
const RUNG = 4;
const OPENED_TIP = 395_700;
const DEADLINE = OPENED_TIP + 144;
const CURVE_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const vault = deriveDepositAddress(
  { protocolPubkey: PROTOCOL.publicKey, userPubkey: USER.publicKey, timelockHeight: TIMELOCK },
  NETWORK,
);
const VOUT = 1;
const depositTx = new btc.Transaction();
depositTx.addInput(Buffer.alloc(32, 5), 0);
depositTx.addOutput(p2wpkh(0x44), 90_000);
depositTx.addOutput(vault.scriptPubKey, AMOUNT);
const OUTPOINT = { txid: depositTx.getHash(), vout: VOUT };
const TXID = OUTPOINT.txid.toString("hex");

const ladder = buildLadder({
  txid: depositTx.getId(),
  vout: VOUT,
  valueSats: BigInt(AMOUNT),
  userPubkey: USER.publicKey,
  protocolPubkey: PROTOCOL.publicKey,
  timelockHeight: TIMELOCK,
  keeperScript: KEEPER_SPK,
  payoutScript: PAYOUT_SPK,
  network: NETWORK,
});
for (const rung of ladder) rung.psbt.signInput(0, USER.signer);
const userSigs = ladderSubmission(ladder, USER.publicKey);
const internal = (txid: string) => Buffer.from(txid, "hex").reverse();

const freshPosition = (): Position => ({
  btc_satoshis: BigInt(AMOUNT),
  btc_txid: OUTPOINT.txid,
  collateral_vout: VOUT,
  debt_index: 1n,
  depositor: Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8)).publicKey(),
  last_update_ledger: 1,
  maturity_height: TIMELOCK - 4_320,
  p2wsh_script_pubkey: vault.scriptPubKey,
  status: { tag: "Liquidating", values: undefined },
  timelock_height: TIMELOCK,
  usdc_debt: 1_000n,
  user_pubkey: USER.publicKey,
});
const freshEscrow = (): Escrow => ({
  deadline_height: DEADLINE,
  debt: 1_000n,
  keeper: RELAYER.publicKey(),
  keeper_pays: 1_000n,
  keeper_sats: ladder[RUNG]!.keeperSats,
  opened_tip: OPENED_TIP,
  overshoot: 0n,
  overshoot_due: 0n,
  price: 1n,
  rung: RUNG,
  rung_txid: internal(ladder[RUNG]!.txid),
  shortfall: 0n,
  status: { tag: "Open", values: undefined },
  trigger: { tag: "Maturity", values: undefined },
});
const freshLadder = (): LadderView => ({
  collateral_sats: BigInt(AMOUNT),
  collateral_vout: VOUT,
  keeper_spk: KEEPER_SPK,
  payout_spk: PAYOUT_SPK,
  rung_txids: ladder.map(({ txid }) => internal(txid)),
  sigs: userSigs,
});

// What the fake chains hold.
let position: Position | undefined;
let escrow: Escrow | undefined;
let ladderView: LadderView | undefined;
let rungTx: Buffer;
let cosignature: Buffer | undefined;
let release: Buffer | undefined;
let bitcoinTip: number;
let spvTip: number;
let spent: boolean;
const known = (outpoint: { txid: Uint8Array; vout: number }) =>
  OUTPOINT.txid.equals(Buffer.from(outpoint.txid)) && outpoint.vout === VOUT;

let chain: FakeSoroban;
let guard: ProtocolSpendGuard;
let signatures: number;
const original = { ...config };
beforeAll(() => {
  chain = new FakeSoroban({
    contractId: LEND,
    views: {
      get_position: ([o]) => (known(o) ? position : undefined),
      get_escrow: ([o]) => (known(o) ? escrow : undefined),
      get_ladder: ([o]) => (known(o) ? ladderView : undefined),
      get_rung_tx: ([o, rung]) => (known(o) && rung === RUNG ? rungTx : undefined),
      get_keeper: () => ({ address: RELAYER.publicKey(), script_pubkey: KEEPER_SPK }),
      is_rung_cosigned: ([o]) => known(o) && cosignature !== undefined,
      get_release_psbt: () => release,
    },
    writes: {
      publish_rung_cosignature: ([, , , sig]) => (cosignature = Buffer.from(sig)),
      publish_release_psbt: ([, , psbt]) => (release = Buffer.from(psbt)),
    },
  });
  Object.assign(config, { bitcoinNetwork: "signet", writzLendId: LEND, stellarRpcUrl: chain.url, releaseFeeSat: 1_500 });
});
afterAll(() => {
  Object.assign(config, original);
  chain.stop();
});
beforeEach(() => {
  chain.reset();
  guard = openSpendGuard(":memory:");
  position = freshPosition();
  escrow = freshEscrow();
  ladderView = freshLadder();
  rungTx = ladder[RUNG]!.unsignedTx.toBuffer();
  cosignature = undefined;
  release = undefined;
  bitcoinTip = OPENED_TIP + 1;
  spvTip = OPENED_TIP;
  spent = false;
  signatures = 0;
});

const signerWith = (sign: (hash: Buffer) => Buffer, publicKey = PROTOCOL.publicKey) => ({
  publicKey,
  async sign(hash: Buffer) {
    signatures++;
    return sign(hash);
  },
});
const protocolSigner = () => signerWith((hash) => Buffer.from(PROTOCOL.signer.sign(hash)));
const esplora = {
  getOutspends: async () => [{ spent: false }, { spent }],
  getTipHeight: async () => bitcoinTip,
  getRawTx: async () => depositTx.toHex(),
};
const cosign = ({ rung = RUNG, signer = protocolSigner(), outpoint = OUTPOINT } = {}) =>
  handleRungCosign(
    { ...outpoint, rung },
    { esplora, spvTipHeight: async () => spvTip, signer, relayerKeypair: RELAYER, guard },
  );
const repay = () =>
  handleRepayFull(OUTPOINT, { esplora: esplora as never, signer: protocolSigner(), relayerKeypair: RELAYER, guard });

async function expectRefused(pattern: RegExp | typeof ConflictingProtocolSpend, attempt = cosign()) {
  await expect(attempt).rejects.toThrow(pattern as RegExp);
  expect(signatures).toBe(0);
  expect(chain.sent).toHaveLength(0);
}

describe("handleRungCosign publishes the co-signature of the selected rung", () => {
  test("the relayer account submits one signature, which completes the borrower's transaction", async () => {
    await cosign();
    expect(signatures).toBe(1);
    expect(chain.sent).toHaveLength(1);
    const tx = chain.sent[0]!;
    const { method, args } = invocation(tx);
    expect([method, args[0], args[2]]).toEqual(["publish_rung_cosignature", RELAYER.publicKey(), RUNG]);
    expect(known(args[1])).toBe(true);
    const sig = Buffer.from(args[3]);
    expect(sig).toHaveLength(65);
    // Checks that both signatures recover to their keys over this rung, and low S.
    const complete = finalizeRung(ladder[RUNG]!, userSigs[RUNG]!, sig);
    expect(complete.getId()).toBe(ladder[RUNG]!.txid);
    expect(await isRungCosigned(OUTPOINT)).toBe(true);
  });

  test("the transaction bids the resource fee once and expires within the timeout", async () => {
    const before = Math.floor(Date.now() / 1_000);
    await cosign();
    const tx = chain.sent[0]!;
    expect(tx.source).toBe(RELAYER.publicKey());
    expect(RELAYER.verify(tx.hash(), tx.signatures[0]!.signature())).toBe(true);
    expect(tx.fee).toBe(String(INCLUSION_FEE + RESOURCE_FEE));
    const expiry = Number(tx.timeBounds!.maxTime);
    expect(expiry).toBeGreaterThanOrEqual(before + PUBLISH_TIMEOUT_SECONDS);
    expect(expiry).toBeLessThanOrEqual(Math.floor(Date.now() / 1_000) + PUBLISH_TIMEOUT_SECONDS);
  });

  test("a rung that is already co-signed is left alone", async () => {
    await cosign();
    await cosign();
    expect(signatures).toBe(1);
    expect(chain.sent).toHaveLength(1);
  });

  test("a restart between signing and publishing publishes the same signature, never a second one", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "guard-")), "watcher.db");
    guard = openSpendGuard(file);
    chain.sendStatus = "ERROR";
    await expect(cosign()).rejects.toThrow("failed");
    const first = Buffer.from(invocation(chain.sent[0]!).args[3]);

    // KMS returns a different valid signature on every call, so the stored one is reused.
    guard = openSpendGuard(file);
    chain.sendStatus = "PENDING";
    await cosign();
    expect(signatures).toBe(1);
    expect(Buffer.from(invocation(chain.sent[1]!).args[3])).toEqual(first);
  });
});

describe("handleRungCosign refuses without signing or publishing", () => {
  test("signs only the selected rung", async () => {
    for (const rung of ladder.map(({ index }) => index).filter((i) => i !== RUNG)) {
      await expectRefused(/not the selected rung/, cosign({ rung }));
    }
  });

  test("an outpoint writz-lend has no position for", () =>
    expectRefused(/unknown position/, cosign({ outpoint: { ...OUTPOINT, vout: 0 } })));

  test.each(["Active", "Closed", "Liquidated", "Defaulted"] as const)("a position that is %s", async (tag) => {
    position = { ...freshPosition(), status: { tag, values: undefined } };
    await expectRefused(new RegExp(`is ${tag}, not Liquidating`));
  });

  test.each(["Settled", "Refunded"] as const)("an escrow that is %s", async (tag) => {
    escrow = { ...freshEscrow(), status: { tag, values: undefined } };
    await expectRefused(new RegExp(`escrow is ${tag}, not Open`));
  });

  test("a position with no escrow or no ladder", async () => {
    escrow = undefined;
    await expectRefused(/no escrow/);
    escrow = freshEscrow();
    ladderView = undefined;
    await expectRefused(/no ladder/);
  });

  test("a protocol key other than the one the vault was built with", () => {
    const other = keyPairFromPrivkey(Buffer.alloc(32, 3), NETWORK);
    return expectRefused(
      /possible protocol key mismatch/,
      cosign({ signer: signerWith((hash) => Buffer.from(other.signer.sign(hash)), other.publicKey) }),
    );
  });

  test("a rebuilt rung whose txid is not the escrow's", async () => {
    escrow = { ...freshEscrow(), rung_txid: internal(ladder[RUNG + 1]!.txid) };
    await expectRefused(/txid .* does not match the escrow/);
  });

  test("a payout script other than the one the rung was selected with", async () => {
    ladderView = { ...freshLadder(), payout_spk: p2wpkh(0x55) };
    await expectRefused(/does not match the escrow/);
  });

  test("a rebuilt rung whose bytes are not the contract's", async () => {
    rungTx = ladder[RUNG + 1]!.unsignedTx.toBuffer();
    await expectRefused(/does not match get_rung_tx/);
  });

  test("a collateral output that is already spent", async () => {
    spent = true;
    await expectRefused(/already spent/);
  });

  test("a tip that has reached 288 blocks before the timelock, on either chain view", async () => {
    escrow = { ...freshEscrow(), deadline_height: TIMELOCK };
    bitcoinTip = TIMELOCK - 288;
    await expectRefused(/timelock/);
    bitcoinTip = OPENED_TIP;
    spvTip = TIMELOCK - 288;
    await expectRefused(/timelock/);
  });

  test("a tip within the safety margin of the refund deadline, on either chain view", async () => {
    bitcoinTip = DEADLINE - COSIGN_DEADLINE_MARGIN_BLOCKS;
    await expectRefused(/deadline/);
    bitcoinTip = OPENED_TIP;
    spvTip = DEADLINE - COSIGN_DEADLINE_MARGIN_BLOCKS;
    await expectRefused(/deadline/);
    spvTip--;
    await cosign();
    expect(chain.sent).toHaveLength(1);
  });

  test("a tip it cannot read", async () => {
    bitcoinTip = Number.NaN;
    await expectRefused(/tip height/);
  });
});

describe("a signature is not public until it is submitted", () => {
  test("a deadline reached while waiting for the account lock stops the publish", async () => {
    let unlock!: () => void;
    const held = withAccountLock(RELAYER.publicKey(), () => new Promise<void>((resolve) => (unlock = resolve)));
    const attempt = cosign().then(() => "published", (e: Error) => e.message);
    try {
      const deadline = Date.now() + 2_000;
      while (signatures === 0 && Date.now() < deadline) await Bun.sleep(1);
      bitcoinTip = DEADLINE;
    } finally {
      unlock();
      await held;
    }
    expect(await attempt).toMatch(/deadline/);
    expect(signatures).toBe(1);
    expect(chain.sent).toHaveLength(0);
  });

  test("a high-S signature is refused and never stored or sent", async () => {
    const highS = signerWith((hash) => {
      const sig = Buffer.from(PROTOCOL.signer.sign(hash));
      const s = CURVE_N - BigInt(`0x${sig.toString("hex", 32, 64)}`);
      return Buffer.concat([sig.subarray(0, 32), Buffer.from(s.toString(16).padStart(64, "0"), "hex")]);
    });
    await expect(cosign({ signer: highS })).rejects.toThrow(/high s/);
    expect(chain.sent).toHaveLength(0);
    await cosign();
    expect(signatures).toBe(2);
    expect(chain.sent).toHaveLength(1);
  });
});

describe("never signs both a release and a rung for one position", () => {
  test("release, then rung", async () => {
    position = { ...freshPosition(), status: { tag: "Closed", values: undefined } };
    await repay();
    expect(signatures).toBe(1);
    position = freshPosition();
    await expect(cosign()).rejects.toThrow(ConflictingProtocolSpend);
    expect(signatures).toBe(1);
    expect(chain.sent).toHaveLength(1);
  });

  test("rung, then release", async () => {
    await cosign();
    position = { ...freshPosition(), status: { tag: "Closed", values: undefined } };
    await expect(repay()).rejects.toThrow(ConflictingProtocolSpend);
    expect(signatures).toBe(1);
    expect(chain.sent).toHaveLength(1);
  });

  test("a rung whose submission failed still blocks the release: its signature left the relayer", async () => {
    chain.sendStatus = "ERROR";
    await expect(cosign()).rejects.toThrow("failed");
    chain.sendStatus = "PENDING";
    position = { ...freshPosition(), status: { tag: "Closed", values: undefined } };
    await expect(repay()).rejects.toThrow(ConflictingProtocolSpend);
    expect(signatures).toBe(1);
  });

  test("a rung that was never signed does not block the release", async () => {
    const down = signerWith(() => {
      throw new Error("KMS is down");
    });
    await expect(cosign({ signer: down })).rejects.toThrow("KMS is down");
    position = { ...freshPosition(), status: { tag: "Closed", values: undefined } };
    await repay();
    expect(release).toBeDefined();
  });

  test("a rung whose simulation failed still blocks the release: the RPC server saw its signature", async () => {
    chain.failingCall = "publish_rung_cosignature";
    await expect(cosign()).rejects.toThrow("publish_rung_cosignature failed");
    expect(chain.sent).toHaveLength(0);
    chain.failingCall = undefined;
    position = { ...freshPosition(), status: { tag: "Closed", values: undefined } };
    await expect(repay()).rejects.toThrow(ConflictingProtocolSpend);
    expect(signatures).toBe(1);
  });

  test("a rung signature that never reached the RPC server does not block the release", async () => {
    chain.unreadableAccount = RELAYER.publicKey();
    await expect(cosign()).rejects.toThrow(`Account not found: ${RELAYER.publicKey()}`);
    expect(signatures).toBe(1);
    expect(chain.calls).not.toContain("publish_rung_cosignature");
    chain.unreadableAccount = undefined;
    position = { ...freshPosition(), status: { tag: "Closed", values: undefined } };
    await repay();
    expect(release).toBeDefined();
  });

  test("a release claimed while a rung waits to be submitted stops the rung", async () => {
    let unlock!: () => void;
    const held = withAccountLock(RELAYER.publicKey(), () => new Promise<void>((resolve) => (unlock = resolve)));
    const attempt = cosign().then(() => "published", (e: Error) => e.name);
    try {
      const deadline = Date.now() + 2_000;
      while (signatures === 0 && Date.now() < deadline) await Bun.sleep(1);
      guard.claimSpend({ contractId: LEND, txid: TXID, vout: VOUT, kind: "release", spendTxid: "cc".repeat(32) });
    } finally {
      unlock();
      await held;
    }
    expect(await attempt).toBe("ConflictingProtocolSpend");
    expect(chain.sent).toHaveLength(0);
  });
});

describe("the spend guard", () => {
  const spend = { contractId: LEND, txid: TXID, vout: 0, kind: "rung" as const, spendTxid: "aa".repeat(32) };

  test("accepts the same spend again and refuses any other once its signature is public", () => {
    guard.claimSpend(spend);
    guard.markPublic(spend);
    expect(() => guard.claimSpend(spend)).not.toThrow();
    expect(() => guard.claimSpend({ ...spend, spendTxid: "bb".repeat(32) })).toThrow(ConflictingProtocolSpend);
    expect(() => guard.claimSpend({ ...spend, kind: "release" })).toThrow(ConflictingProtocolSpend);
  });

  test("another output of the same transaction is another coin", () => {
    guard.claimSpend(spend);
    expect(() => guard.claimSpend({ ...spend, vout: 1, kind: "release" })).not.toThrow();
  });

  test("a rung that never became public gives way, with its signature, to another spend", () => {
    guard.claimSpend(spend);
    guard.saveSignature(spend, Buffer.alloc(65, 1));
    const other = { ...spend, spendTxid: "bb".repeat(32) };
    expect(guard.claimSpend(other)).toBeNull();
    // The replaced claim can no longer store or publish anything.
    expect(() => guard.saveSignature(spend, Buffer.alloc(65, 1))).toThrow(ConflictingProtocolSpend);
    expect(() => guard.markPublic(spend)).toThrow(ConflictingProtocolSpend);
    guard.markPublic(other);
    expect(() => guard.claimSpend(spend)).toThrow(ConflictingProtocolSpend);
  });

  test("a release can be rebuilt with another fee, and still blocks a rung", () => {
    const release = { ...spend, kind: "release" as const };
    guard.claimSpend(release);
    expect(() => guard.claimSpend({ ...release, spendTxid: "bb".repeat(32) })).not.toThrow();
    expect(() => guard.claimSpend(spend)).toThrow(ConflictingProtocolSpend);
  });

  test("the same output is one coin whichever contract names it", () => {
    guard.claimSpend(spend);
    guard.markPublic(spend);
    expect(() => guard.claimSpend({ ...spend, contractId: "OTHER", kind: "release" })).toThrow(ConflictingProtocolSpend);
  });

  test("returns the stored signature of the claimed spend", () => {
    expect(guard.claimSpend(spend)).toBeNull();
    guard.saveSignature(spend, Buffer.alloc(65, 1));
    expect(guard.claimSpend(spend)).toEqual(Buffer.alloc(65, 1));
    expect(() => guard.saveSignature({ ...spend, spendTxid: "bb".repeat(32) }, Buffer.alloc(65, 2))).toThrow(ConflictingProtocolSpend);
  });
});

describe("the co-signer's queue", () => {
  const CONTRACT = "CCONTRACT";
  const NOW = 1_800_000_000_000;
  const cursorN = (n: number) => `00193273${String(n).padStart(11, "0")}-0000000000`;
  const store = () => openRungStore(":memory:");
  const opened = (rung: number, vout = VOUT) => ({ name: "liquidation_opened" as const, txid: TXID, vout, rung });
  const refunded = { name: "liquidation_refunded" as const, txid: TXID, vout: VOUT };
  const server = (cursor: string) => ({ getEvents: mock(async (_request: unknown) => ({ events: [] as never[], cursor })) });
  const quiet = async (run: () => Promise<void>) => {
    const error = console.error;
    console.error = () => {};
    try {
      await run();
    } finally {
      console.error = error;
    }
  };

  test("a fresh database starts from the deployment ledger, then follows its cursor", async () => {
    const s = store();
    const rpc = server(cursorN(1));
    const cycle = (deployLedger: number | undefined) => runRungPollCycle({ server: rpc, contractId: CONTRACT, store: s, deployLedger });
    await expect(cycle(undefined)).rejects.toThrow("WRITZ_LEND_DEPLOY_LEDGER");
    await cycle(5_000);
    await cycle(5_000);
    expect(rpc.getEvents.mock.calls.map(([request]) => request)).toEqual([
      expect.objectContaining({ startLedger: 5_000 }),
      expect.objectContaining({ cursor: cursorN(1) }),
    ]);
  });

  test("an opened liquidation is queued, and a refund takes it off", () => {
    const s = store();
    s.recordBatch(CONTRACT, [opened(3), opened(5, 0)], cursorN(1), NOW);
    expect(s.due(CONTRACT, NOW).map((r) => [r.vout, r.rung])).toEqual([[0, 5], [VOUT, 3]]);
    s.recordBatch(CONTRACT, [refunded], cursorN(2), NOW);
    expect(s.due(CONTRACT, NOW).map((r) => r.vout)).toEqual([0]);
    expect(s.readCursor(CONTRACT)).toBe(cursorN(2));
  });

  test("a second liquidation of the same position replaces the first and starts fresh", () => {
    const s = store();
    s.recordBatch(CONTRACT, [opened(3)], cursorN(1), NOW);
    s.markFailed(CONTRACT, { txid: TXID, vout: VOUT }, "deadline", NOW);
    s.recordBatch(CONTRACT, [refunded, opened(6)], cursorN(2), NOW + 5);
    expect(s.due(CONTRACT, NOW + 5)).toEqual([
      { txid: TXID, vout: VOUT, rung: 6, attempts: 0, lastError: null },
    ]);
  });

  test("a batch that cannot be written leaves neither rows nor a new cursor", () => {
    const s = store();
    expect(() => s.recordBatch(CONTRACT, [opened(3)], "not-a-cursor", NOW)).toThrow("Invalid");
    expect(s.readCursor(CONTRACT)).toBeNull();
    expect(s.summary(CONTRACT)).toEqual({ pending: 0, failed: 0 });
  });

  test("a row leaves only once the chain shows the co-signature, and backs off until then", async () => {
    const s = store();
    s.recordBatch(CONTRACT, [opened(3)], cursorN(1), NOW);
    let visible = false;
    const cosignRow = mock(async () => {});
    const sweep = (now: number) =>
      quiet(() => runRungSweep({ store: s, contractId: CONTRACT, cosign: cosignRow, isCosigned: async () => visible, now: () => now }));
    await sweep(NOW);
    expect(cosignRow.mock.calls).toEqual([[{ txid: OUTPOINT.txid, vout: VOUT, rung: 3 }]] as never);
    expect(s.summary(CONTRACT)).toEqual({ pending: 1, failed: 0 });
    await sweep(NOW + releaseRetryDelayMs(1) - 1);
    expect(cosignRow).toHaveBeenCalledTimes(1);
    visible = true;
    await sweep(NOW + releaseRetryDelayMs(1));
    expect(s.summary(CONTRACT)).toEqual({ pending: 0, failed: 0 });
  });

  test("a row that keeps failing does not hold up another, and ends as failed", async () => {
    const s = store();
    s.recordBatch(CONTRACT, [opened(3), opened(5, 0)], cursorN(1), NOW);
    let now = NOW;
    const done: number[] = [];
    await quiet(async () => {
      for (let i = 1; i <= MAX_RELEASE_ATTEMPTS + 1; i++) {
        await runRungSweep({
          store: s, contractId: CONTRACT, isCosigned: async () => true, now: () => now,
          cosign: async ({ vout }) => {
            if (vout === VOUT) throw new Error("already spent");
            done.push(vout);
          },
        });
        now += releaseRetryDelayMs(i);
      }
    });
    expect(done).toEqual([0]);
    expect(s.summary(CONTRACT)).toEqual({ pending: 1, failed: 1 });
  });

  test("a failing event poll does not hold up a queued liquidation, and is still reported", async () => {
    const s = store();
    s.recordBatch(CONTRACT, [opened(3)], cursorN(1), NOW);
    const down = { getEvents: async () => { throw new Error("RPC is down"); } };
    const cosignRow = mock(async () => {});
    await expect(
      runRungCycle({
        server: down, contractId: CONTRACT, store: s, deployLedger: undefined,
        cosign: cosignRow, isCosigned: async () => true, now: () => NOW,
      }),
    ).rejects.toThrow("RPC is down");
    expect(cosignRow).toHaveBeenCalledTimes(1);
    expect(s.summary(CONTRACT)).toEqual({ pending: 0, failed: 0 });
  });

  const event = (name: string, extra: xdr.ScVal[], data: Record<string, xdr.ScVal>) => ({
    topic: [xdr.ScVal.scvSymbol(name), xdr.ScVal.scvBytes(OUTPOINT.txid), ...extra],
    value: xdr.ScVal.scvMap(
      Object.entries(data).map(([k, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val })),
    ),
  });
  const keeper = nativeToScVal(RELAYER.publicKey(), { type: "address" });

  test("decodes the two events it follows and ignores the rest", () => {
    const u32 = (n: number) => xdr.ScVal.scvU32(n);
    expect(decodeRungEvent(event("liquidation_opened", [keeper], { rung: u32(3), vout: u32(VOUT) }))).toEqual(opened(3));
    expect(decodeRungEvent(event("liquidation_refunded", [keeper], { vout: u32(VOUT) }))).toEqual(refunded);
    expect(decodeRungEvent(event("deposit", [], { vout: u32(VOUT) }))).toBeNull();
    // Skipping one of these would leave a liquidation without its signature and say nothing.
    expect(() => decodeRungEvent(event("liquidation_opened", [keeper], { vout: u32(VOUT) }))).toThrow("rung");
    expect(() => decodeRungEvent(event("liquidation_opened", [keeper], { rung: u32(3) }))).toThrow("vout");
  });
});
