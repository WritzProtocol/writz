/**
 * Recording a block's tree depth in bitcoin-spv before a proof is served:
 * the ensurer's read, register and retry behaviour, and the coinbase fetch.
 * Every chain read is a mock; no Esplora or Stellar RPC call is made.
 */
import {
  createBlockDepthEnsurer,
  fetchCoinbaseProof,
  type BlockDepthDeps,
  type CoinbaseProof,
} from '../src/bitcoin/block-depth.js';
import type { EsploraClient } from '../src/bitcoin/esplora.js';

const BLOCK_INTERNAL = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20';
const BLOCK_DISPLAY = '201f1e1d1c1b1a191817161514131211100f0e0d0c0b0a090807060504030201';
const COINBASE: CoinbaseProof = { rawTx: '01000000', merkleProof: ['aa'.repeat(32)] };

function deps(overrides: Partial<BlockDepthDeps> = {}): BlockDepthDeps & {
  readDepth: jest.Mock;
  fetchCoinbase: jest.Mock;
  register: jest.Mock;
} {
  return {
    readDepth: jest.fn().mockResolvedValue(null),
    fetchCoinbase: jest.fn().mockResolvedValue(COINBASE),
    register: jest.fn().mockResolvedValue(5),
    ...overrides,
  } as never;
}

describe('createBlockDepthEnsurer', () => {
  test('a recorded depth is returned without fetching or registering anything', async () => {
    const d = deps({ readDepth: jest.fn().mockResolvedValue(7) });
    expect(await createBlockDepthEnsurer(d)(BLOCK_INTERNAL)).toBe(7);
    expect(d.fetchCoinbase).not.toHaveBeenCalled();
    expect(d.register).not.toHaveBeenCalled();
  });

  test('a missing depth is registered once, from the coinbase of the block in display order', async () => {
    const d = deps();
    expect(await createBlockDepthEnsurer(d)(BLOCK_INTERNAL)).toBe(5);
    expect(d.fetchCoinbase).toHaveBeenCalledWith(BLOCK_DISPLAY);
    expect(d.register).toHaveBeenCalledTimes(1);
    expect(d.register).toHaveBeenCalledWith(BLOCK_INTERNAL, COINBASE);
  });

  test('concurrent calls for one block share a single registration', async () => {
    let release!: (n: number) => void;
    const d = deps({ register: jest.fn(() => new Promise<number>((r) => (release = r))) });
    const ensure = createBlockDepthEnsurer(d);
    const calls = [ensure(BLOCK_INTERNAL), ensure(BLOCK_INTERNAL), ensure(BLOCK_INTERNAL.toUpperCase())];
    await new Promise((r) => setImmediate(r));
    release(5);
    expect(await Promise.all(calls)).toEqual([5, 5, 5]);
    expect(d.readDepth).toHaveBeenCalledTimes(1);
    expect(d.register).toHaveBeenCalledTimes(1);
  });

  test('a recorded depth is remembered: later calls read nothing', async () => {
    const d = deps({ readDepth: jest.fn().mockResolvedValue(4) });
    const ensure = createBlockDepthEnsurer(d);
    await ensure(BLOCK_INTERNAL);
    expect(await ensure(BLOCK_INTERNAL)).toBe(4);
    expect(d.readDepth).toHaveBeenCalledTimes(1);
  });

  test('a registration that fails because another caller recorded the depth meanwhile resolves to that depth', async () => {
    const d = deps({
      readDepth: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(5),
      register: jest.fn().mockRejectedValue(new Error('register_block_depth timed out')),
    });
    expect(await createBlockDepthEnsurer(d)(BLOCK_INTERNAL)).toBe(5);
  });

  test('a failure is reported and not remembered: the next call tries again', async () => {
    const d = deps({
      fetchCoinbase: jest.fn().mockRejectedValueOnce(new Error('esplora 503')).mockResolvedValue(COINBASE),
    });
    const ensure = createBlockDepthEnsurer(d);
    await expect(ensure(BLOCK_INTERNAL)).rejects.toThrow('esplora 503');
    expect(await ensure(BLOCK_INTERNAL)).toBe(5);
    expect(d.register).toHaveBeenCalledTimes(1);
  });

  test('a failed read is reported', async () => {
    const d = deps({ readDepth: jest.fn().mockRejectedValue(new Error('rpc down')) });
    await expect(createBlockDepthEnsurer(d)(BLOCK_INTERNAL)).rejects.toThrow('rpc down');
    expect(d.register).not.toHaveBeenCalled();
  });
});

describe('fetchCoinbaseProof', () => {
  // A coinbase with a witness (the BIP-141 reserved value) and the same
  // transaction without it.
  const head = '01000000';
  const input = '01' + '00'.repeat(32) + 'ffffffff' + '0403a08601' + 'ffffffff';
  const output = '01' + '00f2052a01000000' + '160014' + '11'.repeat(20);
  const witness = '01' + '20' + '00'.repeat(32);
  const locktime = '00000000';
  const withWitness = head + '0001' + input + output + witness + locktime;
  const withoutWitness = head + input + output + locktime;
  const siblings = ['0a'.repeat(31) + 'ff', '0b'.repeat(32)];

  function esplora(pos = 0) {
    return {
      getBlockTxid: jest.fn().mockResolvedValue('cc'.repeat(32)),
      getRawTx: jest.fn().mockResolvedValue(withWitness),
      getMerkleProof: jest.fn().mockResolvedValue({ block_height: 1, merkle: siblings, pos }),
    } as unknown as EsploraClient & { getBlockTxid: jest.Mock; getRawTx: jest.Mock; getMerkleProof: jest.Mock };
  }

  test('reads the transaction at index 0, strips its witness and reverses the branch to internal order', async () => {
    const e = esplora();
    const proof = await fetchCoinbaseProof(e, BLOCK_DISPLAY);
    expect(e.getBlockTxid).toHaveBeenCalledWith(BLOCK_DISPLAY, 0);
    expect(e.getRawTx).toHaveBeenCalledWith('cc'.repeat(32));
    expect(proof.rawTx).toBe(withoutWitness);
    expect(proof.merkleProof).toEqual(['ff' + '0a'.repeat(31), '0b'.repeat(32)]);
  });

  test('refuses a branch that is not at index 0', async () => {
    await expect(fetchCoinbaseProof(esplora(1), BLOCK_DISPLAY)).rejects.toThrow('index 1');
  });
});
