#!/usr/bin/env node
/**
 * Fails when a test named in contracts/rule-tests.json did not run and pass,
 * so a rule cannot lose its proof through a rename, a delete or an #[ignore].
 *
 * Usage:
 *   cargo test --workspace --locked 2>&1 | tee cargo-test.log   (in contracts/)
 *   node scripts/check-rule-tests.mjs cargo-test.log [--map <file>]
 *   node scripts/check-rule-tests.mjs --self-test
 *
 * The log needs stderr too: the "Running ..." lines there name the crate.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MAP = join(root, 'contracts', 'rule-tests.json');
const FIXTURES = join(root, 'scripts', 'fixtures', 'rule-tests');

// CI sets CARGO_TERM_COLOR=always, so the log carries color codes.
const stripColor = (text) => text.replace(/\x1b\[[0-9;]*m/g, '');

const crateKey = (name) => name.replaceAll('-', '_');

/** Map of "crate test" to the result cargo printed for it. */
function parseResults(log) {
  const results = new Map();
  let crate = null;
  for (const line of stripColor(log).split(/\r?\n/)) {
    // Only the file name: the directory changes between cargo versions.
    const running = line.match(/^\s*Running .*[/\\]([^/\\]+)-[0-9a-f]+(?:\.exe)?\)$/);
    if (running) {
      crate = crateKey(running[1]);
      continue;
    }
    if (/^\s*Doc-tests /.test(line)) {
      crate = null;
      continue;
    }
    const test = line.match(/^test (\S+)(?: - should panic)? \.\.\. (ok|FAILED|ignored)\b/);
    if (test && crate) results.set(`${crate} ${test[1]}`, test[2]);
  }
  return results;
}

function check(entries, log) {
  const results = parseResults(log);
  const problems = [];
  const crateOfTest = new Map();
  const rules = new Map();

  if (!Array.isArray(entries) || entries.length === 0) {
    return { problems: ['the rule map is empty'], rules };
  }
  for (const entry of entries) {
    const { rule, crate, test } = entry ?? {};
    if (!rule || !crate || !test) {
      problems.push(`entry without rule, crate and test: ${JSON.stringify(entry)}`);
      continue;
    }
    const other = crateOfTest.get(test);
    if (other && other !== crate) {
      problems.push(`"${rule}": ${test} is named for both ${other} and ${crate}`);
    }
    crateOfTest.set(test, crate);
    rules.set(rule, [...(rules.get(rule) ?? []), `${crate}::${test}`]);

    const result = results.get(`${crateKey(crate)} ${test}`);
    if (result === undefined) problems.push(`"${rule}": ${crate}::${test} did not run`);
    else if (result !== 'ok') problems.push(`"${rule}": ${crate}::${test} is ${result}`);
  }
  return { problems, rules };
}

const readMap = (file) => JSON.parse(readFileSync(file, 'utf8'));

function selfTest() {
  const map = readMap(join(FIXTURES, 'map.json'));
  const cases = [
    ['all-ok.txt', null],
    ['all-ok-color.txt', null],
    ['all-ok-build-dir.txt', null],
    ['missing.txt', /did not run/],
    ['ignored.txt', /is ignored/],
    ['failed.txt', /is FAILED/],
  ];
  let failed = 0;
  for (const [file, expected] of cases) {
    const { problems } = check(map, readFileSync(join(FIXTURES, file), 'utf8'));
    const pass = expected
      ? problems.length === 1 && expected.test(problems[0])
      : problems.length === 0;
    console.log(`${pass ? 'ok  ' : 'FAIL'} ${file}`);
    if (!pass) {
      failed++;
      console.log(problems);
    }
  }
  const clash = check(
    [map[0], { ...map[0], crate: 'another-crate' }],
    readFileSync(join(FIXTURES, 'all-ok.txt'), 'utf8'),
  );
  const caught = clash.problems.some((p) => p.includes('is named for both'));
  console.log(`${caught ? 'ok  ' : 'FAIL'} same test under two crates`);
  if (!caught) failed++;
  process.exit(failed ? 1 : 0);
}

const args = process.argv.slice(2);
if (args.includes('--self-test')) selfTest();

const mapAt = args.indexOf('--map');
const mapFile = mapAt >= 0 ? args.splice(mapAt, 2)[1] : DEFAULT_MAP;
const [logFile] = args;
if (!logFile) {
  console.error('usage: check-rule-tests.mjs <cargo-test-log> [--map <file>] | --self-test');
  process.exit(2);
}

const { problems, rules } = check(readMap(mapFile), readFileSync(logFile, 'utf8'));
for (const [rule, tests] of rules) console.log(`${rule}: ${tests.join(', ')}`);
if (problems.length) {
  console.error(`\n${problems.length} problem(s) in the rule map:`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`\n${rules.size} rules, every named test ran and passed.`);
