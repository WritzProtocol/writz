import {
  buildSPVProof,
  UnconfirmedTxError,
  InsufficientConfirmationsError,
} from '../src/bitcoin/spv.js';
import { createHash } from 'crypto';
import { EsploraClient, TxInfo, MerkleProofResponse } from '../src/bitcoin/esplora.js';

function sha256d(data: Buffer): Buffer {
  return createHash('sha256').update(createHash('sha256').update(data).digest()).digest();
}

function reverseHex(hex: string): string {
  return Buffer.from(hex, 'hex').reverse().toString('hex');
}

/**
 * `length` 80-byte headers, each committing to the hash of the one before it,
 * with their hashes in display order as Esplora returns them. Proof of work
 * is not checked by the relayer, so the headers need not meet a target.
 * `seed` gives a second branch with different hashes.
 */
function makeChain(length: number, seed = 0, prev: Buffer = Buffer.alloc(32, 0x42)): { headers: string[]; hashes: string[] } {
  const headers: string[] = [];
  const hashes: string[] = [];
  for (let k = 0; k < length; k++) {
    const header = Buffer.alloc(80);
    header.writeUInt32LE(0x20000000, 0);
    prev.copy(header, 4);
    for (let b = 0; b < 32; b++) header[36 + b] = (b * 7 + k + seed) & 0xff; // merkle root
    header.writeUInt32LE(1_700_000_000 + k * 600, 68);
    header.writeUInt32LE(0x1d00ffff, 72);
    header.writeUInt32LE(k + seed * 1_000, 76);
    prev = sha256d(header);
    headers.push(header.toString('hex'));
    hashes.push(Buffer.from(prev).reverse().toString('hex'));
  }
  return { headers, hashes };
}

// Non-palindromic 32-byte values, so a missing or doubled byte reversal shows.
const SIBLING_DISPLAY = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('hex');
const SIBLING_INTERNAL = reverseHex(SIBLING_DISPLAY);

// A minimal non-witness legacy tx (same shape as makeLegacyTx in tx.test.ts).
const LEGACY_TX_HEX = Buffer.concat([
  Buffer.from('01000000', 'hex'),
  Buffer.from([0x01]),
  Buffer.alloc(32, 0x00),
  Buffer.from([0xff, 0xff, 0xff, 0xff]),
  Buffer.from([0x02, 0x01, 0x01]),
  Buffer.from([0xff, 0xff, 0xff, 0xff]),
  Buffer.from([0x01]),
  Buffer.from('e803000000000000', 'hex'),
  Buffer.from([0x19]),
  Buffer.from('76a914' + 'aa'.repeat(20) + '88ac', 'hex'),
  Buffer.from([0x00, 0x00, 0x00, 0x00]),
]).toString('hex');

// A minimal SegWit tx with a single-item empty witness.
const SEGWIT_TX_FULL = Buffer.concat([
  Buffer.from('01000000', 'hex'),
  Buffer.from([0x00, 0x01]),          // marker + flag
  Buffer.from([0x01]),
  Buffer.alloc(32, 0x00),
  Buffer.from([0x00, 0x00, 0x00, 0x00]),
  Buffer.from([0x00]),                // empty scriptSig
  Buffer.from([0xff, 0xff, 0xff, 0xff]),
  Buffer.from([0x01]),
  Buffer.from('e803000000000000', 'hex'),
  Buffer.from([0x16]),
  Buffer.from('0014' + 'bb'.repeat(20), 'hex'),
  Buffer.from([0x01, 0x00]),          // 1 witness item, length 0
  Buffer.from([0x00, 0x00, 0x00, 0x00]),
]).toString('hex');

const SEGWIT_TX_NO_WITNESS = Buffer.concat([
  Buffer.from('01000000', 'hex'),
  Buffer.from([0x01]),
  Buffer.alloc(32, 0x00),
  Buffer.from([0x00, 0x00, 0x00, 0x00]),
  Buffer.from([0x00]),
  Buffer.from([0xff, 0xff, 0xff, 0xff]),
  Buffer.from([0x01]),
  Buffer.from('e803000000000000', 'hex'),
  Buffer.from([0x16]),
  Buffer.from('0014' + 'bb'.repeat(20), 'hex'),
  Buffer.from([0x00, 0x00, 0x00, 0x00]),
]).toString('hex');

// ── Mock helpers ─────────────────────────────────────────────────────────────

const TXID = 'de'.repeat(32);
const BLOCK_HEIGHT = 800_000;

// The chain from the confirming block upward, and a competing branch that
// forks off the block below it.
const CHAIN = makeChain(25);
const FORK = makeChain(25, 1);
const BLOCK_HASH = CHAIN.hashes[0];

/** Esplora as it answers for CHAIN; `hashAtHeight` and `headerByHash` override single answers. */
function makeMockEsplora(overrides: Partial<{
  txInfo: TxInfo;
  tipHeight: number;
  rawTx: string;
  merkleProof: MerkleProofResponse;
  hashAtHeight: Record<number, string>;
  headerByHash: Record<string, string>;
}> = {}): jest.Mocked<EsploraClient> {
  const defaults = {
    txInfo: {
      txid: TXID,
      status: { confirmed: true, block_height: BLOCK_HEIGHT, block_hash: BLOCK_HASH, block_time: 1_700_000_000 },
    },
    tipHeight: BLOCK_HEIGHT + 10,
    rawTx: LEGACY_TX_HEX,
    merkleProof: { block_height: BLOCK_HEIGHT, merkle: [SIBLING_DISPLAY], pos: 5 } as MerkleProofResponse,
    ...overrides,
  };
  const headerByHash: Record<string, string> = {};
  for (const branch of [CHAIN, FORK]) {
    branch.hashes.forEach((hash, k) => { headerByHash[hash] = branch.headers[k]; });
  }
  Object.assign(headerByHash, overrides.headerByHash);

  return {
    getTxInfo:           jest.fn().mockResolvedValue(defaults.txInfo),
    getTipHeight:        jest.fn().mockResolvedValue(defaults.tipHeight),
    getRawTx:            jest.fn().mockResolvedValue(defaults.rawTx),
    getMerkleProof:      jest.fn().mockResolvedValue(defaults.merkleProof),
    // Esplora answers both with a trailing newline at times; the builder trims.
    getBlockHashAtHeight: jest.fn(async (h: number) =>
      `${overrides.hashAtHeight?.[h] ?? CHAIN.hashes[h - BLOCK_HEIGHT]}\n`),
    getBlockHeader:      jest.fn(async (hash: string) => {
      const header = headerByHash[hash];
      if (header === undefined) throw new Error(`no header for ${hash}`);
      return `${header}\n`;
    }),
  } as unknown as jest.Mocked<EsploraClient>;
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe('buildSPVProof', () => {
  test('returns a complete bundle for a confirmed legacy tx', async () => {
    const esplora = makeMockEsplora();
    const bundle = await buildSPVProof(TXID, 6, esplora);

    expect(bundle.txid).toBe(TXID);
    expect(bundle.blockHeight).toBe(BLOCK_HEIGHT);
    expect(bundle.confirmations).toBe(6);
    expect(bundle.headers).toEqual(CHAIN.headers.slice(0, 6));
    expect(bundle.blockHash).toBe(reverseHex(BLOCK_HASH));
    expect(bundle.txIndex).toBe(5);
    // Esplora's siblings are in display order; the bundle carries them internal.
    expect(bundle.merkleProof).toEqual([SIBLING_INTERNAL]);
    // Legacy tx has no witness data - rawTxNoWitness == rawTx.
    expect(bundle.rawTxNoWitness).toBe(LEGACY_TX_HEX);
  });

  test('fetches the confirming header by its hash and the N-1 above it by height', async () => {
    const esplora = makeMockEsplora();
    await buildSPVProof(TXID, 3, esplora);

    expect(esplora.getBlockHeader).toHaveBeenCalledWith(BLOCK_HASH);
    expect(esplora.getBlockHashAtHeight).toHaveBeenCalledTimes(2);
    expect(esplora.getBlockHashAtHeight).toHaveBeenCalledWith(BLOCK_HEIGHT + 1);
    expect(esplora.getBlockHashAtHeight).toHaveBeenCalledWith(BLOCK_HEIGHT + 2);
    expect(esplora.getBlockHeader).toHaveBeenCalledTimes(3);
  });

  test('one confirmation needs no lookup by height', async () => {
    const esplora = makeMockEsplora();
    const bundle = await buildSPVProof(TXID, 1, esplora);
    expect(bundle.headers).toEqual([CHAIN.headers[0]]);
    expect(esplora.getBlockHashAtHeight).not.toHaveBeenCalled();
  });

  test('strips witness data from a SegWit transaction', async () => {
    const esplora = makeMockEsplora({ rawTx: SEGWIT_TX_FULL });
    const bundle = await buildSPVProof(TXID, 6, esplora);
    expect(bundle.rawTxNoWitness).toBe(SEGWIT_TX_NO_WITNESS);
  });

  test('throws UnconfirmedTxError when the tx has not been mined', async () => {
    const esplora = makeMockEsplora({
      txInfo: {
        txid: TXID,
        status: { confirmed: false, block_height: null, block_hash: null, block_time: null },
      },
    });
    await expect(buildSPVProof(TXID, 6, esplora)).rejects.toThrow(UnconfirmedTxError);
    await expect(buildSPVProof(TXID, 6, esplora)).rejects.toMatchObject({ txid: TXID });
  });

  test('throws InsufficientConfirmationsError when chain is too short', async () => {
    const esplora = makeMockEsplora({ tipHeight: BLOCK_HEIGHT + 2 }); // only 3 available
    await expect(buildSPVProof(TXID, 6, esplora)).rejects.toThrow(InsufficientConfirmationsError);
    await expect(buildSPVProof(TXID, 6, esplora)).rejects.toMatchObject({
      requested: 6,
      available: 3,
    });
  });

  test('throws for confirmations < 1', async () => {
    const esplora = makeMockEsplora();
    await expect(buildSPVProof(TXID, 0, esplora)).rejects.toThrow('confirmations must be ≥ 1');
  });

  test('exactAvailable == requested does not throw', async () => {
    // tip = block_height + 6 - 1 → 6 blocks available
    const esplora = makeMockEsplora({ tipHeight: BLOCK_HEIGHT + 5 });
    const bundle = await buildSPVProof(TXID, 6, esplora);
    expect(bundle.confirmations).toBe(6);
  });

  test('calls getTipHeight and getTxInfo exactly once per invocation', async () => {
    const esplora = makeMockEsplora();
    await buildSPVProof(TXID, 6, esplora);
    expect(esplora.getTxInfo).toHaveBeenCalledTimes(1);
    expect(esplora.getTipHeight).toHaveBeenCalledTimes(1);
  });

  test('calls getMerkleProof and getRawTx exactly once per invocation', async () => {
    const esplora = makeMockEsplora();
    await buildSPVProof(TXID, 6, esplora);
    expect(esplora.getMerkleProof).toHaveBeenCalledTimes(1);
    expect(esplora.getRawTx).toHaveBeenCalledTimes(1);
  });

  test('throws on an odd-length merkle sibling hash instead of silently reversing a truncated value', async () => {
    // A 32-byte hash must be 64 hex chars; 63 is malformed and should never
    // be silently accepted by the internal-byte-order reversal.
    const esplora = makeMockEsplora({
      merkleProof: { block_height: BLOCK_HEIGHT, merkle: [SIBLING_DISPLAY.slice(0, 63)], pos: 0 },
    });
    await expect(buildSPVProof(TXID, 6, esplora)).rejects.toThrow(/odd-length hex/);
  });
});

describe('buildSPVProof - every part describes the same block', () => {
  const mismatch = { name: 'ProofSourceMismatchError' };

  test('the confirming block comes from the tx status, not from a lookup by height', async () => {
    // The hash Esplora gives for the height is another block than the one the
    // tx status names (a reorg between calls, or two hosts that disagree).
    const esplora = makeMockEsplora({ hashAtHeight: { [BLOCK_HEIGHT]: FORK.hashes[0] } });
    const bundle = await buildSPVProof(TXID, 6, esplora);

    expect(bundle.blockHash).toBe(reverseHex(BLOCK_HASH));
    expect(bundle.headers[0]).toBe(CHAIN.headers[0]);
    expect(esplora.getBlockHashAtHeight).not.toHaveBeenCalledWith(BLOCK_HEIGHT);
  });

  test('a Merkle proof for another height fails the request', async () => {
    const esplora = makeMockEsplora({
      merkleProof: { block_height: BLOCK_HEIGHT + 1, merkle: [SIBLING_DISPLAY], pos: 5 },
    });
    await expect(buildSPVProof(TXID, 6, esplora)).rejects.toMatchObject(mismatch);
  });

  test('a header that does not hash to the confirming block fails the request', async () => {
    const esplora = makeMockEsplora({ headerByHash: { [BLOCK_HASH]: FORK.headers[0] } });
    await expect(buildSPVProof(TXID, 6, esplora)).rejects.toMatchObject(mismatch);
  });

  test('a confirmation header that does not link to the one below fails the request', async () => {
    // Height +2 answers with a block of the other branch.
    const esplora = makeMockEsplora({ hashAtHeight: { [BLOCK_HEIGHT + 2]: FORK.hashes[2] } });
    await expect(buildSPVProof(TXID, 6, esplora)).rejects.toMatchObject(mismatch);
  });

  test('a header that is not 80 bytes fails the request', async () => {
    const top = CHAIN.hashes[5];
    const esplora = makeMockEsplora({ headerByHash: { [top]: CHAIN.headers[5].slice(0, 158) } });
    await expect(buildSPVProof(TXID, 6, esplora)).rejects.toMatchObject(mismatch);
  });

  test('a confirmed tx without a well-formed block hash fails the request', async () => {
    for (const blockHash of [null, 'zz'.repeat(32), BLOCK_HASH.slice(2)]) {
      const esplora = makeMockEsplora({
        txInfo: {
          txid: TXID,
          status: { confirmed: true, block_height: BLOCK_HEIGHT, block_hash: blockHash, block_time: 1_700_000_000 },
        },
      });
      await expect(buildSPVProof(TXID, 6, esplora)).rejects.toMatchObject(mismatch);
    }
  });
});
