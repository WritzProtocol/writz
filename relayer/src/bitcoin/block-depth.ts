/**
 * Records a block's transaction tree depth in bitcoin-spv before a proof for
 * that block is served.
 *
 * `verify_transaction` accepts a Merkle branch only when its length equals
 * the block's tree depth, which bitcoin-spv learns once per block from the
 * block's coinbase (`register_block_depth`, permissionless and idempotent).
 * The proof routes call `ensureBlockDepth` for the block a proof names: a
 * recorded depth is read and reused, a missing one is registered from the
 * relayer account with the coinbase and its branch fetched from Esplora.
 *
 * @stellar/stellar-sdk is required lazily (see repay-watcher/poller.ts for
 * why: its CJS build breaks ts-jest's loader).
 */
import { config } from "../config.js";
import { EsploraClient } from "./esplora.js";
import { isMissingContractFunction } from "./header-sync.js";
import { sendSpvCall, simulateRead } from "./spv-submit.js";
import { stripWitness } from "./tx.js";

/** A block's coinbase without witness data and its Merkle branch, internal byte order. */
export interface CoinbaseProof {
  rawTx: string;
  merkleProof: string[];
}

export interface BlockDepthDeps {
  /** bitcoin-spv `get_block_depth`; null when not recorded. Throws when the read fails. */
  readDepth: (blockHashInternal: string) => Promise<number | null>;
  /** The block's coinbase and its branch; `blockHashDisplay` as Esplora serves it. */
  fetchCoinbase: (blockHashDisplay: string) => Promise<CoinbaseProof>;
  /** Sends bitcoin-spv `register_block_depth`; resolves to the recorded depth. */
  register: (blockHashInternal: string, coinbase: CoinbaseProof) => Promise<number>;
}

/** Internal byte order to display byte order, or back: the same reversal. */
const reverseHex = (hex: string) => Buffer.from(hex, "hex").reverse().toString("hex");

/** The block's coinbase from Esplora, witness stripped, branch in internal byte order. */
export async function fetchCoinbaseProof(esplora: EsploraClient, blockHashDisplay: string): Promise<CoinbaseProof> {
  const txid = await esplora.getBlockTxid(blockHashDisplay, 0);
  const [raw, proof] = await Promise.all([esplora.getRawTx(txid), esplora.getMerkleProof(txid)]);
  if (proof.pos !== 0) throw new Error(`coinbase ${txid} of block ${blockHashDisplay} is at index ${proof.pos}`);
  return { rawTx: stripWitness(raw), merkleProof: proof.merkle.map(reverseHex) };
}

/**
 * Returns `ensureBlockDepth(blockHashInternal)`, which resolves to the
 * block's recorded depth once bitcoin-spv holds it, registering it first when
 * needed. Concurrent calls for one block share a single attempt, and a
 * recorded depth is remembered: it never changes for a block hash. A failed
 * attempt is not remembered, so the next call tries again.
 *
 * Registration is race-tolerant: the contract returns an existing depth
 * unchanged, and if the send fails the depth is read once more, in case
 * another caller recorded it meanwhile.
 */
export function createBlockDepthEnsurer(deps: BlockDepthDeps, maxRemembered = 10_000): (blockHashInternal: string) => Promise<number> {
  const known = new Map<string, number>();
  const inflight = new Map<string, Promise<number>>();

  const attempt = async (hash: string): Promise<number> => {
    const recorded = await deps.readDepth(hash);
    if (recorded !== null) return recorded;
    try {
      return await deps.register(hash, await deps.fetchCoinbase(reverseHex(hash)));
    } catch (err) {
      const after = await deps.readDepth(hash).catch(() => null);
      if (after !== null) return after;
      throw err;
    }
  };

  return (blockHashInternal) => {
    const hash = blockHashInternal.toLowerCase();
    const cached = known.get(hash);
    if (cached !== undefined) return Promise.resolve(cached);
    let pending = inflight.get(hash);
    if (!pending) {
      pending = attempt(hash)
        .then((depth) => {
          if (known.size >= maxRemembered) known.delete(known.keys().next().value as string);
          known.set(hash, depth);
          return depth;
        })
        .finally(() => inflight.delete(hash));
      inflight.set(hash, pending);
    }
    return pending;
  };
}

/** Retry hint, in seconds, for a 503 when a block's depth could not be recorded. */
export const BLOCK_DEPTH_RETRY_AFTER_SECONDS = 10;

/** Raised when a block's depth could not be read or recorded; the caller retries. */
export class BlockDepthUnavailableError extends Error {
  constructor(blockHashInternal: string, cause: unknown) {
    super(
      `could not record the tree depth of block ${reverseHex(blockHashInternal)} in bitcoin-spv: ` +
        (cause instanceof Error ? cause.message : String(cause)),
    );
    this.name = "BlockDepthUnavailableError";
  }
}

let shared: ((blockHashInternal: string) => Promise<number | undefined>) | undefined;

/**
 * The process-wide ensurer the proof routes use. Resolves to undefined, and
 * checks nothing, when bitcoin-spv or the relayer key is not configured, or
 * when the deployed bitcoin-spv has no `get_block_depth` (an instance built
 * before tree depths were recorded). Rejects with BlockDepthUnavailableError
 * when the depth could not be read or recorded.
 */
export function defaultEnsureBlockDepth(): (blockHashInternal: string) => Promise<number | undefined> {
  if (shared) return shared;
  if (!config.bitcoinSpvId || !config.relayerSecret) {
    shared = async () => undefined;
    return shared;
  }
  const esplora = new EsploraClient(config.esploraBaseUrl, config.requestTimeoutMs, {
    retries: config.esploraRetries,
    fallbackBaseUrl: config.esploraFallbackUrl,
  });
  const ensure = createBlockDepthEnsurer({
    readDepth: async (hash) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- see top-of-file comment.
      const { nativeToScVal } = require("@stellar/stellar-sdk") as typeof import("@stellar/stellar-sdk");
      const depth = await simulateRead("get_block_depth", [nativeToScVal(Buffer.from(hash, "hex"))]);
      return depth === null || depth === undefined ? null : Number(depth);
    },
    fetchCoinbase: (display) => fetchCoinbaseProof(esplora, display),
    register: async (hash, coinbase) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- see top-of-file comment.
      const { nativeToScVal } = require("@stellar/stellar-sdk") as typeof import("@stellar/stellar-sdk");
      const depth = await sendSpvCall("register_block_depth", [
        nativeToScVal(Buffer.from(hash, "hex")),
        nativeToScVal(Buffer.from(coinbase.rawTx, "hex")),
        nativeToScVal(coinbase.merkleProof.map((h) => Buffer.from(h, "hex"))),
      ]);
      return Number(depth);
    },
  });
  let unsupported = false;
  shared = async (hash) => {
    if (unsupported) return undefined;
    try {
      return await ensure(hash);
    } catch (err) {
      if (isMissingContractFunction(err, "get_block_depth")) {
        unsupported = true;
        console.info("[block-depth] bitcoin-spv has no get_block_depth (deployed before tree depths were recorded); nothing to register");
        return undefined;
      }
      throw new BlockDepthUnavailableError(hash, err);
    }
  };
  return shared;
}
