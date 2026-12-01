/**
 * The relayer's fixed release fee stays within what the app accepts: the app
 * refuses a release whose fee is above ten times its 300 sat estimate
 * (frontend/app/src/lib/flows/release.ts), so a higher RELEASE_FEE_SAT is
 * refused at boot instead of publishing releases no user can sign.
 */
let saved: string | undefined;

beforeEach(() => {
  saved = process.env.RELEASE_FEE_SAT;
  delete process.env.RELEASE_FEE_SAT;
});
afterEach(() => {
  if (saved === undefined) delete process.env.RELEASE_FEE_SAT;
  else process.env.RELEASE_FEE_SAT = saved;
});

function load(): typeof import('../src/config.js') {
  let mod: typeof import('../src/config.js') | undefined;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require('../src/config.js');
  });
  return mod!;
}

test('the cap is the app bound at its 300 sat estimate', () => {
  expect(load().MAX_RELEASE_FEE_SAT).toBe(10 * 300);
});

test('defaults to 1,500 sats, within the cap', () => {
  const { config, MAX_RELEASE_FEE_SAT } = load();
  expect(config.releaseFeeSat).toBe(1_500);
  expect(config.releaseFeeSat).toBeLessThanOrEqual(MAX_RELEASE_FEE_SAT);
});

test.each(['1', '300', '3000'])('accepts RELEASE_FEE_SAT=%s', (raw) => {
  process.env.RELEASE_FEE_SAT = raw;
  expect(load().config.releaseFeeSat).toBe(Number(raw));
});

test('refuses to boot above the cap', () => {
  process.env.RELEASE_FEE_SAT = '3001';
  expect(() => load()).toThrow('RELEASE_FEE_SAT must be at most 3000 sats, got: 3001');
});

test.each(['0', '-300', '1500.5', '1500sat', ''])('refuses to boot with RELEASE_FEE_SAT=%p', (raw) => {
  process.env.RELEASE_FEE_SAT = raw;
  expect(() => load()).toThrow('RELEASE_FEE_SAT must be a positive integer');
});
