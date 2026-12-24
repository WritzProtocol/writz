#!/usr/bin/env node
/**
 * Fails when a contract Wasm is above the network's size limit, so an
 * oversized build shows on the pull request that caused it and not at deploy.
 *
 * Usage (after `stellar contract build`, which optimizes by default):
 *   node scripts/check-wasm-size.mjs [wasm-dir]
 */
import { appendFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NETWORK_MAX_BYTES = 131_072;
const WRITZ_LEND_WARN_BYTES = 120_000;

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.argv[2] ?? join(root, 'contracts', 'target', 'wasm32v1-none', 'release');

const contracts = [
  { file: 'writz_lend.wasm', warnAt: WRITZ_LEND_WARN_BYTES },
  { file: 'bitcoin_spv.wasm', warnAt: null },
];

const rows = [];
let failed = false;
for (const { file, warnAt } of contracts) {
  const path = join(dir, file);
  if (!existsSync(path)) {
    console.error(`missing ${path}`);
    failed = true;
    continue;
  }
  const size = statSync(path).size;
  const toMax = NETWORK_MAX_BYTES - size;
  const toWarn = warnAt === null ? null : warnAt - size;
  rows.push(`| ${file} | ${size} | ${toWarn ?? '-'} | ${toMax} |`);
  console.log(
    `${file}: ${size} bytes, headroom ${toWarn === null ? '' : `${toWarn} to the warning, `}${toMax} to the limit`,
  );
  if (size > NETWORK_MAX_BYTES) {
    console.error(`::error::${file} is ${size} bytes, above the ${NETWORK_MAX_BYTES}-byte network limit`);
    failed = true;
  } else if (warnAt !== null && size > warnAt) {
    console.log(`::warning::${file} is ${size} bytes, above ${warnAt}`);
  }
}

if (process.env.GITHUB_STEP_SUMMARY && rows.length) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    ['### Contract Wasm size', '', '| Wasm | Bytes | To warning | To limit |', '|---|---|---|---|', ...rows, ''].join('\n'),
  );
}
process.exit(failed ? 1 : 0);
