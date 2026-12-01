/**
 * SPV proof assembly.
 *
 * Coordinates the Esplora API calls needed to produce a complete proof
 * bundle that can be submitted directly to the Writz `bitcoin-spv`
 * Soroban contract via `verify_transaction`.
 */

import { createHash } from "crypto";
import { EsploraClient } from "./esplora.js";
import { stripWitness } from "./tx.js";

const HASH_HEX_RE = /^[0-9a-f]{64}$/i;
const HEADER_HEX_RE = /^[0-9a-f]{160}$/i;

function sha256d(data: Buffer): Buffer {
  return createHash("sha256").update(createHash("sha256").update(data).digest()).digest();
}

/** Display-order hash of an 80-byte header given as hex. */
function headerHashDisplay(headerHex: string): string {
  return Buffer.from(sha256d(Buffer.from(headerHex, "hex"))).reverse().toString("hex");
}

/** The prev_block_hash field of an 80-byte header, in display order. */
function headerPrevHashDisplay(headerHex: string): string {
  return Buffer.from(headerHex, "hex").subarray(4, 36).reverse().toString("hex");
}

/**
 * Reverses the byte order of a 32-byte hash hex string.
 *
 * Esplora returns Merkle-proof sibling hashes in display (reversed) byte order,
 * matching how txids are shown. The `bitcoin-spv` contract folds the proof in
 * internal byte order - its leaf is `SHA256d(raw_tx)` (internal) and it compares
 * against the header's `merkle_root` field (internal). So each sibling must be
 * reversed to internal order before it is sent on-chain, or the fold yields a
 * root that doesn't match and `verify_transaction` fails with MerkleProofInvalid.
 */
function toInternalByteOrder(hex: string): string {
  if (hex.length % 2 !== 0) {
    // `hex.match(/../g)` silently drops a trailing odd character instead of
    // erroring - for a 32-byte hash that should never legitimately be
    // odd-length, so treat it as a sign the upstream (Esplora) response was
    // truncated or malformed rather than quietly reversing a corrupted value.
    throw new Error(`toInternalByteOrder: odd-length hex input (${hex.length} chars): ${hex}`);
  }
  const bytes = hex.match(/../g);
  if (!bytes) return hex;
  return bytes.reverse().join("");
}

export interface SPVProofBundle {
  /** Transaction ID in display byte order (for human reference). */
  txid: string;

  /**
   * Raw transaction bytes WITHOUT witness data, as a hex string.
   *
   * This is the input to SHA256d that produces the txid in internal
   * byte order. Pass this directly to the Soroban contract's `raw_tx`
   * parameter.
   */
  rawTxNoWitness: string;

  /**
   * Hash of the block that confirmed the transaction, internal byte order.
   * Maps to the `block_hash` parameter of `writz-lend::deposit`; the
   * header must already be in bitcoin-spv (see header-sync.ts).
   */
  blockHash: string;

  /**
   * 0-based index of the transaction within its block.
   * Maps to the `tx_index` parameter of `verify_transaction`.
   */
  txIndex: number;

  /**
   * Sibling hashes for the Merkle inclusion proof, ordered leaf → root.
   * Each entry is a 32-byte hash as a 64-character hex string.
   *
   * Maps to the `merkle_proof` parameter of `verify_transaction`.
   */
  merkleProof: string[];

  /**
   * A contiguous chain of 80-byte block headers, each as a 160-character
   * hex string. `headers[0]` is the block containing the transaction;
   * subsequent headers provide confirmation depth.
   *
   * Not sent to the deposit call any more - bitcoin-spv holds headers via
   * header-sync.ts. Kept for confirmation-depth checks and the route response.
   */
  headers: string[];

  /** Block height of the block containing the transaction. */
  blockHeight: number;

  /** Number of confirmation headers included (equals `headers.length`). */
  confirmations: number;

  /**
   * Bitcoin tip height (per Esplora) when the proof was built. The route uses
   * it to decide how long the proof can be cached and does not return it.
   */
  bitcoinTipHeight?: number;
}

/**
 * Assembles a complete SPV proof bundle for the given txid.
 *
 * @param txid            - Transaction ID in display (reversed) byte order.
 * @param confirmations   - Number of block headers to include (≥ 1).
 * @param esplora         - Configured Esplora API client.
 * @throws If the transaction is unconfirmed, or if there are fewer
 *         confirmed blocks available than `confirmations` requests.
 * @throws ProofSourceMismatchError if the indexer's answers do not all
 *         describe the confirming block and a chain built on it.
 */
export async function buildSPVProof(
  txid: string,
  confirmations: number,
  esplora: EsploraClient
): Promise<SPVProofBundle> {
  if (confirmations < 1) throw new Error("confirmations must be ≥ 1");

  // ── 1. Verify the transaction is confirmed ──────────────────────────────
  const txInfo = await esplora.getTxInfo(txid);
  if (!txInfo.status.confirmed || txInfo.status.block_height === null) {
    throw new UnconfirmedTxError(txid);
  }
  const blockHeight = txInfo.status.block_height;
  // Every later call must describe this block. A reorg between calls, or a
  // primary and a fallback Esplora host that disagree, would otherwise mix
  // the Merkle path and headers of different blocks into one bundle.
  const confirmingHash = txInfo.status.block_hash;
  if (confirmingHash === null || !HASH_HEX_RE.test(confirmingHash)) {
    throw new ProofSourceMismatchError(txid, `the indexer gave no valid block hash for the confirming block`);
  }
  const blockHash = confirmingHash.toLowerCase();

  // ── 2. Check we have enough confirmations available ─────────────────────
  const tipHeight = await esplora.getTipHeight();
  const available = tipHeight - blockHeight + 1; // blocks from tx's block to tip
  if (available < confirmations) {
    throw new InsufficientConfirmationsError(txid, confirmations, available);
  }

  // ── 3. Fetch raw transaction and strip witness ───────────────────────────
  const rawTxFull = await esplora.getRawTx(txid);
  const rawTxNoWitness = stripWitness(rawTxFull);

  // ── 4. Fetch the Merkle inclusion proof ─────────────────────────────────
  const merkleProofData = await esplora.getMerkleProof(txid);
  if (merkleProofData.block_height !== blockHeight) {
    throw new ProofSourceMismatchError(
      txid,
      `the Merkle proof is for height ${merkleProofData.block_height}, the transaction confirmed at ${blockHeight}`,
    );
  }

  // ── 5. Fetch the block header chain ─────────────────────────────────────
  //
  // headers[0] is the confirming block, fetched by its hash. The headers
  // above it give confirmation depth and are fetched by height, in parallel,
  // then checked to form one chain on top of it.
  const aboveHashes = await Promise.all(
    Array.from({ length: confirmations - 1 }, (_, i) => esplora.getBlockHashAtHeight(blockHeight + 1 + i)),
  );
  const headerHexes = (
    await Promise.all([blockHash, ...aboveHashes.map((h) => h.trim())].map((hash) => esplora.getBlockHeader(hash)))
  ).map((h) => h.trim());

  const malformed = headerHexes.findIndex((h) => !HEADER_HEX_RE.test(h));
  if (malformed !== -1) {
    throw new ProofSourceMismatchError(txid, `the header at height ${blockHeight + malformed} is not 80 bytes of hex`);
  }
  if (headerHashDisplay(headerHexes[0]) !== blockHash) {
    throw new ProofSourceMismatchError(txid, `the header returned for block ${blockHash} does not hash to it`);
  }
  for (let i = 1; i < headerHexes.length; i++) {
    if (headerPrevHashDisplay(headerHexes[i]) !== headerHashDisplay(headerHexes[i - 1])) {
      throw new ProofSourceMismatchError(
        txid,
        `the header at height ${blockHeight + i} does not build on the one at height ${blockHeight + i - 1}`,
      );
    }
  }

  return {
    txid,
    rawTxNoWitness,
    // bitcoin-spv keys headers by their internal-order sha256d; this is the
    // `block_hash` the deposit call needs (the confirming block).
    blockHash: toInternalByteOrder(blockHash),
    txIndex: merkleProofData.pos,
    // Esplora returns siblings in display order; the contract folds in internal
    // order, so reverse each before sending on-chain (see toInternalByteOrder).
    merkleProof: merkleProofData.merkle.map(toInternalByteOrder),
    headers: headerHexes,
    blockHeight,
    confirmations,
    bitcoinTipHeight: tipHeight,
  };
}

// ── Custom errors ────────────────────────────────────────────────────────────

export class UnconfirmedTxError extends Error {
  constructor(public readonly txid: string) {
    super(`Transaction ${txid} is not yet confirmed`);
    this.name = "UnconfirmedTxError";
  }
}

export class InsufficientConfirmationsError extends Error {
  constructor(
    public readonly txid: string,
    public readonly requested: number,
    public readonly available: number
  ) {
    super(
      `Requested ${requested} confirmations for ${txid}, but only ${available} available`
    );
    this.name = "InsufficientConfirmationsError";
  }
}

/**
 * The indexer's answers for one proof describe different blocks: a reorg
 * landed between the calls, or two Esplora hosts disagree. Transient; the
 * route answers 503 so the client asks again.
 */
export class ProofSourceMismatchError extends Error {
  constructor(public readonly txid: string, detail: string) {
    super(`Could not assemble a consistent proof for ${txid}: ${detail}`);
    this.name = "ProofSourceMismatchError";
  }
}
