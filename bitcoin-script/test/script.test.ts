import * as bitcoin from 'bitcoinjs-lib';
import {
  buildRedeemScript,
  buildDepositRedeemScript,
  decompileRedeemScript,
  computeTimelock,
  timelockInBounds,
  LOCKTIME_THRESHOLD,
  MIN_TIMELOCK_HEIGHT,
  MIN_TIMELOCK_MARGIN,
  MAX_TIMELOCK_OFFSET,
} from '../src/script.js';
import { deriveDepositAddress } from '../src/address.js';
import { generateKeyPair } from '../src/keys.js';

const network = bitcoin.networks.testnet;
const TIMELOCK = 2_900_000;

function makeKeys() {
  const protocol = generateKeyPair(network);
  const user = generateKeyPair(network);
  return { protocol, user };
}

// ── buildRedeemScript ────────────────────────────────────────────────────────

describe('buildRedeemScript', () => {
  test('returns a Buffer', () => {
    const { protocol, user } = makeKeys();
    const script = buildRedeemScript(protocol.publicKey, user.publicKey, TIMELOCK);
    expect(Buffer.isBuffer(script)).toBe(true);
    expect(script.length).toBeGreaterThan(0);
  });

  test('decompiles to the expected opcode sequence', () => {
    const { protocol, user } = makeKeys();
    const script = buildRedeemScript(protocol.publicKey, user.publicKey, TIMELOCK);
    const ops = decompileRedeemScript(script);

    // OP_IF
    expect(ops[0]).toBe(bitcoin.opcodes.OP_IF);
    // <protocol_pubkey> - 33-byte buffer
    expect(Buffer.isBuffer(ops[1])).toBe(true);
    expect((ops[1] as Buffer).length).toBe(33);
    expect((ops[1] as Buffer).equals(protocol.publicKey)).toBe(true);
    // OP_CHECKSIGVERIFY
    expect(ops[2]).toBe(bitcoin.opcodes.OP_CHECKSIGVERIFY);
    // <user_pubkey> - 33-byte buffer
    expect(Buffer.isBuffer(ops[3])).toBe(true);
    expect((ops[3] as Buffer).equals(user.publicKey)).toBe(true);
    // OP_CHECKSIG
    expect(ops[4]).toBe(bitcoin.opcodes.OP_CHECKSIG);
    // OP_ELSE
    expect(ops[5]).toBe(bitcoin.opcodes.OP_ELSE);
    // <timelock> - encoded integer
    expect(Buffer.isBuffer(ops[6])).toBe(true);
    // OP_CHECKLOCKTIMEVERIFY
    expect(ops[7]).toBe(bitcoin.opcodes.OP_CHECKLOCKTIMEVERIFY);
    // OP_DROP
    expect(ops[8]).toBe(bitcoin.opcodes.OP_DROP);
    // <user_pubkey> again
    expect(Buffer.isBuffer(ops[9])).toBe(true);
    expect((ops[9] as Buffer).equals(user.publicKey)).toBe(true);
    // OP_CHECKSIG
    expect(ops[10]).toBe(bitcoin.opcodes.OP_CHECKSIG);
    // OP_ENDIF
    expect(ops[11]).toBe(bitcoin.opcodes.OP_ENDIF);
  });

  test('timelock is encoded in the script as a Bitcoin script integer', () => {
    const { protocol, user } = makeKeys();
    const script = buildRedeemScript(protocol.publicKey, user.publicKey, TIMELOCK);
    const ops = decompileRedeemScript(script);
    const timelockBuf = ops[6] as Buffer;
    expect(bitcoin.script.number.decode(timelockBuf)).toBe(TIMELOCK);
  });

  test('different timelocks produce different scripts', () => {
    const { protocol, user } = makeKeys();
    const s1 = buildRedeemScript(protocol.publicKey, user.publicKey, TIMELOCK);
    const s2 = buildRedeemScript(protocol.publicKey, user.publicKey, TIMELOCK + 1000);
    expect(s1.equals(s2)).toBe(false);
  });

  test('different user pubkeys produce different scripts', () => {
    const { protocol, user } = makeKeys();
    const user2 = generateKeyPair(network);
    const s1 = buildRedeemScript(protocol.publicKey, user.publicKey, TIMELOCK);
    const s2 = buildRedeemScript(protocol.publicKey, user2.publicKey, TIMELOCK);
    expect(s1.equals(s2)).toBe(false);
  });

  test('same inputs always produce the same script (deterministic)', () => {
    const { protocol, user } = makeKeys();
    const s1 = buildRedeemScript(protocol.publicKey, user.publicKey, TIMELOCK);
    const s2 = buildRedeemScript(protocol.publicKey, user.publicKey, TIMELOCK);
    expect(s1.equals(s2)).toBe(true);
  });

  test('throws for 65-byte (uncompressed) protocol pubkey', () => {
    const { user } = makeKeys();
    const uncompressed = Buffer.alloc(65, 0x04);
    expect(() => buildRedeemScript(uncompressed, user.publicKey, TIMELOCK))
      .toThrow('33-byte compressed');
  });

  test('throws for 65-byte (uncompressed) user pubkey', () => {
    const { protocol } = makeKeys();
    const uncompressed = Buffer.alloc(65, 0x04);
    expect(() => buildRedeemScript(protocol.publicKey, uncompressed, TIMELOCK))
      .toThrow('33-byte compressed');
  });

  test('throws for a user pubkey whose prefix is not 0x02 or 0x03', () => {
    const { protocol, user } = makeKeys();
    const bad = Buffer.from(user.publicKey);
    bad[0] = 0x04;
    expect(() => buildRedeemScript(protocol.publicKey, bad, TIMELOCK))
      .toThrow('userPubkey must start with 0x02 or 0x03');
  });

  test('throws for a protocol pubkey whose prefix is not 0x02 or 0x03', () => {
    const { protocol, user } = makeKeys();
    const bad = Buffer.from(protocol.publicKey);
    bad[0] = 0x04;
    expect(() => buildRedeemScript(bad, user.publicKey, TIMELOCK))
      .toThrow('protocolPubkey must start with 0x02 or 0x03');
  });

  test('throws when the user pubkey equals the protocol pubkey', () => {
    const { protocol } = makeKeys();
    expect(() => buildRedeemScript(protocol.publicKey, Buffer.from(protocol.publicKey), TIMELOCK))
      .toThrow('userPubkey must differ from protocolPubkey');
  });

  test(`throws for timelockHeight below ${MIN_TIMELOCK_HEIGHT}`, () => {
    const { protocol, user } = makeKeys();
    expect(() => buildRedeemScript(protocol.publicKey, user.publicKey, 1000))
      .toThrow(`≥ ${MIN_TIMELOCK_HEIGHT}`);
  });

  // The same two lists are in frontend/app/src/lib/bitcoin/address.test.ts.
  test.each([NaN, Infinity, -Infinity, -1, 0, 99_999, 100_000.5, 899_999.99, 499_999_999.5, 500_000_000, 600_053_000, 2 ** 31, 2 ** 32])(
    'throws for timelockHeight %p, which is not a block height',
    (timelock) => {
      const { protocol, user } = makeKeys();
      const range = `timelockHeight must be a block height ≥ 100000 and < 500000000 (got ${timelock})`;
      expect(() => buildRedeemScript(protocol.publicKey, user.publicKey, timelock)).toThrow(range);
      expect(() => deriveDepositAddress(
        { protocolPubkey: protocol.publicKey, userPubkey: user.publicKey, timelockHeight: timelock }, network,
      )).toThrow(range);
    },
  );

  test.each([100_000, 100_001, 499_999_999])('accepts timelockHeight %p and encodes it exactly', (timelock) => {
    const { protocol, user } = makeKeys();
    const script = buildRedeemScript(protocol.publicKey, user.publicKey, timelock);
    const { redeemScript } = deriveDepositAddress(
      { protocolPubkey: protocol.publicKey, userPubkey: user.publicKey, timelockHeight: timelock }, network,
    );
    expect(redeemScript).toEqual(script);
    expect(bitcoin.script.number.decode(decompileRedeemScript(script)[6] as Buffer, 5)).toBe(timelock);
  });

  test('the first Unix time is one above the last block height', () => {
    expect(LOCKTIME_THRESHOLD).toBe(500_000_000);
  });
});

// ── contract reference vectors ───────────────────────────────────────────────

// The vectors `writz-lend`'s `script_derivation_matches_the_typescript_builder`
// pins: protocol key G, user key 2G (secp256k1 generator multiples).
const G = Buffer.from('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', 'hex');
const G2 = Buffer.from('02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5', 'hex');
const VECTORS: Array<[number, string]> = [
  [900_000, '63210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798ad2102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac6703a0bb0db1752102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac68'],
  [8_388_608, '63210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798ad2102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac670400008000b1752102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac68'],
  [100_000, '63210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798ad2102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac6703a08601b1752102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5ac68'],
];

describe('contract reference vectors', () => {
  test.each(VECTORS)('timelock %d matches the on-chain derivation byte for byte', (timelock, hex) => {
    expect(buildRedeemScript(G, G2, timelock).toString('hex')).toBe(hex);
  });
});

// ── deposit timelock window ──────────────────────────────────────────────────

describe('timelockInBounds', () => {
  test('mirrors the contract window, bounds inclusive', () => {
    expect(MIN_TIMELOCK_MARGIN).toBe(1_008);
    expect(MAX_TIMELOCK_OFFSET).toBe(105_000);
    const confirmed = 900_000;
    expect(timelockInBounds(confirmed + 1_007, confirmed)).toBe(false);
    expect(timelockInBounds(confirmed + 1_008, confirmed)).toBe(true);
    expect(timelockInBounds(confirmed + 105_000, confirmed)).toBe(true);
    expect(timelockInBounds(confirmed + 105_001, confirmed)).toBe(false);
  });

  test('rejects non-integer heights', () => {
    expect(timelockInBounds(950_000.5, 900_000)).toBe(false);
    expect(timelockInBounds(950_000, Number.NaN)).toBe(false);
  });
});

describe('buildDepositRedeemScript', () => {
  const tip = 900_000;

  test('measures the window from tip + 1, the earliest confirming block', () => {
    const { protocol, user } = makeKeys();
    expect(() => buildDepositRedeemScript(protocol.publicKey, user.publicKey, tip + 1_008, tip))
      .toThrow('outside the deposit window');
    expect(() => buildDepositRedeemScript(protocol.publicKey, user.publicKey, tip + 105_002, tip))
      .toThrow('outside the deposit window');
    for (const timelock of [tip + 1_009, tip + 105_001]) {
      expect(buildDepositRedeemScript(protocol.publicKey, user.publicKey, timelock, tip))
        .toEqual(buildRedeemScript(protocol.publicKey, user.publicKey, timelock));
    }
  });

  test('refuses a Unix time that is inside the window of a wrong tip', () => {
    const { protocol, user } = makeKeys();
    expect(() => buildDepositRedeemScript(protocol.publicKey, user.publicKey, 600_053_000, 600_000_000))
      .toThrow('timelockHeight must be a block height');
  });

  test('applies the key checks', () => {
    const { protocol } = makeKeys();
    expect(() => buildDepositRedeemScript(protocol.publicKey, protocol.publicKey, tip + 50_000, tip))
      .toThrow('userPubkey must differ from protocolPubkey');
  });
});

// ── computeTimelock ──────────────────────────────────────────────────────────

describe('computeTimelock', () => {
  test('adds loan duration and default safety buffer to deposit height', () => {
    const result = computeTimelock(800_000, 4_320); // 30-day loan
    expect(result).toBe(800_000 + 4_320 + 1_008);
  });

  test('uses provided safety buffer override', () => {
    const result = computeTimelock(800_000, 4_320, 2_016); // 14-day buffer
    expect(result).toBe(800_000 + 4_320 + 2_016);
  });

  test('throws when the result is less than 1,008 blocks above the deposit block', () => {
    expect(() => computeTimelock(800_000, 0, 1_007)).toThrow('outside the deposit window');
    expect(() => computeTimelock(800_000, -10)).toThrow('outside the deposit window');
  });

  test('throws when the result is more than 105,000 blocks above the deposit block', () => {
    expect(() => computeTimelock(800_000, 103_993)).toThrow('outside the deposit window');
  });

  test('accepts both edges of the window', () => {
    expect(computeTimelock(800_000, 0)).toBe(801_008);
    expect(computeTimelock(800_000, 103_992)).toBe(905_000);
  });

  test('for a 30-day loan, timelock is approximately 37 days out', () => {
    const depositBlock = 800_000;
    const loanDuration = 4_320; // 30 days × 6 blocks/hour × 24 hours
    const timelock = computeTimelock(depositBlock, loanDuration);
    // 37 days ≈ 5,328 blocks
    expect(timelock - depositBlock).toBe(5_328);
  });
});
