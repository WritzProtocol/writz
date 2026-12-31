#!/usr/bin/env node
/**
 * Decides the `CI summary` check: passes only when every job it needs ended as
 * `success` or `skipped` (a job whose path filter did not match), and names
 * every other job. A job stopped by its timeout, by hand or with the whole run
 * ends as `cancelled`, which is not a pass.
 *
 * Usage:
 *   NEEDS='${{ toJSON(needs) }}' node scripts/check-ci-results.mjs
 *   node scripts/check-ci-results.mjs --self-test
 */

const PASSING = ['success', 'skipped'];

/** One line per job that did not pass, or per reason the input proves nothing. */
function problemsIn(needsJson) {
  let jobs;
  try {
    jobs = Object.entries(JSON.parse(needsJson));
  } catch {
    return ['the job results are not a JSON object'];
  }
  if (jobs.length === 0) return ['there are no job results'];
  return jobs
    .filter(([, job]) => !PASSING.includes(job?.result))
    .map(([id, job]) => `${id}: ${job?.result ?? 'no result'}`);
}

function selfTest() {
  const RESULTS = ['success', 'skipped', 'failure', 'cancelled'];
  let checked = 0;
  let failed = 0;
  const expect = (name, input, expected) => {
    checked++;
    const problems = problemsIn(input);
    if (JSON.stringify(problems) === JSON.stringify(expected)) return;
    failed++;
    console.log(`FAIL ${name}: got ${JSON.stringify(problems)}, expected ${JSON.stringify(expected)}`);
  };
  const needs = (results) =>
    JSON.stringify(Object.fromEntries(results.map((result, i) => [`job-${i}`, { result, outputs: {} }])));

  // Every combination of results over three jobs.
  for (const a of RESULTS) for (const b of RESULTS) for (const c of RESULTS) {
    const bad = [a, b, c].flatMap((r, i) => (r === 'failure' || r === 'cancelled' ? [`job-${i}: ${r}`] : []));
    expect(`${a}, ${b}, ${c}`, needs([a, b, c]), bad);
  }
  // One bad job is found wherever it is in a list as long as the real one.
  for (let at = 0; at < 16; at++) for (const bad of ['failure', 'cancelled']) {
    const results = Array.from({ length: 16 }, (_, i) => (i === at ? bad : RESULTS[i % 2]));
    expect(`${bad} at ${at}`, needs(results), [`job-${at}: ${bad}`]);
  }
  // Anything that is not a known pass fails.
  expect('unknown result', needs(['success', 'timed_out']), ['job-1: timed_out']);
  expect('job without a result', '{"job-0":{}}', ['job-0: no result']);
  expect('null job', '{"job-0":null}', ['job-0: no result']);
  expect('no jobs', '{}', ['there are no job results']);
  for (const input of [undefined, '', 'null', '{']) {
    expect(`input ${input}`, input, ['the job results are not a JSON object']);
  }

  console.log(`self-test: ${checked - failed} of ${checked} cases passed`);
  process.exit(failed ? 1 : 0);
}

if (process.argv.includes('--self-test')) selfTest();

const problems = problemsIn(process.env.NEEDS);
if (problems.length) {
  console.error(`::error::CI did not pass. ${problems.join(', ')}`);
  process.exit(1);
}
console.log('Every needed job succeeded or was skipped by its path filter.');
