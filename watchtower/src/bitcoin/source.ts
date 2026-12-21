/**
 * One Bitcoin data source, as the source itself decodes the data.
 *
 * Every value comes from the source's own decoding (Esplora JSON, Bitcoin Core
 * verbose RPC). The watchtower never parses raw Bitcoin bytes, so a parser bug
 * elsewhere in the repository cannot hide itself here.
 *
 * Conventions:
 * - Hashes and txids are lowercase hex in display order (explorer order).
 * - Amounts are whole satoshis as `bigint`.
 * - `null` means the source affirms the object does not exist (a block height
 *   above its tip, an unknown hash or txid). It is a vote like any other value.
 * - Anything else that goes wrong (timeout, HTTP error, malformed answer, an
 *   answer that cannot tell "absent" from "not indexed") throws
 *   `SourceUnavailable` and never counts as a value.
 */

export type SourceKind = "esplora" | "bitcoin-core";

export interface BlockHeader {
  hash: string;
  height: number;
  version: number;
  /** Block timestamp, seconds since the epoch. */
  time: number;
  /** Compact target as an unsigned 32-bit integer. */
  bits: number;
  nonce: number;
  merkleRoot: string;
  /** `null` only for the genesis block. */
  prevHash: string | null;
}

export interface TxOutput {
  index: number;
  /** Lowercase hex. */
  scriptPubKey: string;
  valueSats: bigint;
}

export interface Tx {
  txid: string;
  outputs: TxOutput[];
  /** The confirming block on the source's best chain, or `null` while unconfirmed. */
  confirmation: { blockHash: string; height: number } | null;
}

export type OutspendStatus = "unspent" | "spent-confirmed" | "spent-mempool";

export interface Outspend {
  status: OutspendStatus;
  /** The spending transaction, when the source can name it (Esplora can, Bitcoin Core cannot). */
  spendingTxid: string | null;
  /** Height of the block that confirmed the spend, when the source can name it. */
  spendingHeight: number | null;
}

export interface TxHint {
  /** The block the caller expects the transaction in. Lets a node without a transaction index look it up. */
  blockHash?: string;
}

export interface BitcoinSource {
  readonly label: string;
  readonly kind: SourceKind;
  /** Hostname of the source, for the isolation checks. Never log the full URL. */
  readonly host: string;
  /** Height of the source's best chain tip. */
  tipHeight(): Promise<number>;
  /** Block hash at a height of the source's best chain, or `null` above its tip. */
  blockHashAt(height: number): Promise<string | null>;
  header(hash: string): Promise<BlockHeader | null>;
  tx(txid: string, hint?: TxHint): Promise<Tx | null>;
  /**
   * Whether an output is spent. Only ask about an output of a transaction a
   * quorum says exists: some sources cannot tell "spent" from "never existed".
   * `hint` names the block of that transaction, for a node without a
   * transaction index or that has pruned the block.
   */
  outspend(txid: string, vout: number, hint?: TxHint): Promise<Outspend>;
}

/** The source could not give a usable answer. Never a vote. */
export class SourceUnavailable extends Error {
  constructor(
    readonly label: string,
    reason: string,
  ) {
    super(`${label}: ${reason}`);
    this.name = "SourceUnavailable";
  }
}

const HASH_RE = /^[0-9a-f]{64}$/;
const HEX_RE = /^(?:[0-9a-f]{2})*$/;

/** A 32-byte hash in lowercase hex, or throws. */
export function normalizeHash(value: unknown, what: string): string {
  if (typeof value !== "string") throw new TypeError(`${what} is not a string`);
  const v = value.toLowerCase();
  if (!HASH_RE.test(v)) throw new TypeError(`${what} is not a 32-byte hex hash`);
  return v;
}

export function normalizeHex(value: unknown, what: string): string {
  if (typeof value !== "string") throw new TypeError(`${what} is not a string`);
  const v = value.toLowerCase();
  if (!HEX_RE.test(v)) throw new TypeError(`${what} is not hex`);
  return v;
}

export function nonNegativeInt(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${what} is not a non-negative integer`);
  }
  return value;
}

export function uint32(value: unknown, what: string): number {
  const n = nonNegativeInt(value, what);
  if (n > 0xffffffff) throw new TypeError(`${what} does not fit in 32 bits`);
  return n;
}

export function assertHash(value: string, what: string): void {
  if (!HASH_RE.test(value)) throw new TypeError(`${what} must be 64 lowercase hex characters`);
}

export function assertHeight(value: number, what: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`${what} must be a non-negative integer`);
}
