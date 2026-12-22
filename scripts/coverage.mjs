/**
 * Measure coverage, in the form the SonarQube quality gate reads.
 *
 *   node scripts/coverage.mjs
 *
 * The gate's headline condition is coverage of *new code*, so an analysis that carries no coverage
 * report leaves the gate judging a project it has no measurement of. This writes one lcov file per
 * suite and `sonar-project.properties` lists both, because the two trees are tested separately: the
 * night shift's own suite under `test/`, and the sample app's under `sample-app/test/`.
 *
 * Both runs are the real suites — the same commands `npm test` and `npm run demo:test` run, with
 * coverage switched on. A suite that fails fails this script, so a coverage number is never produced
 * for a tree whose tests did not pass.
 *
 * Node writes lcov paths relative to the working directory, so this is run from the repository root
 * and the `SF:` entries are the paths Sonar resolves against the sources it analysed.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** Where the reports are written. Gitignored: measured, not committed. */
const COVERAGE_DIR = "coverage";

/** The suites, and the file each one's coverage is written to. */
const SUITES = Object.freeze([
  { name: "the night shift", glob: "test/*.test.mjs", report: "lcov.info" },
  { name: "the sample app", glob: "sample-app/test/*.test.mjs", report: "sample-app.info" }
]);

/**
 * Run one suite with coverage on.
 *
 * `--test-concurrency=1` for the same reason `npm test` uses it: several files spawn child processes
 * and kill them mid-step, and run in parallel they contend for memory badly enough to stall.
 */
function measure({ glob, report }) {
  const result = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-concurrency=1",
      "--experimental-test-coverage",
      "--test-reporter=lcov",
      `--test-reporter-destination=${join(COVERAGE_DIR, report)}`,
      "--test-reporter=spec",
      "--test-reporter-destination=stdout",
      glob
    ],
    { stdio: "inherit", shell: false }
  );
  return result.status;
}

mkdirSync(COVERAGE_DIR, { recursive: true });

let failed = 0;
for (const suite of SUITES) {
  console.log(`\ncoverage: ${suite.name} (${suite.glob}) -> ${COVERAGE_DIR}/${suite.report}`);
  const status = measure(suite);
  if (status !== 0) {
    console.error(`coverage: ${suite.name} failed with ${status}; no gate should be told it passed`);
    failed += 1;
  }
}

process.exit(failed === 0 ? 0 : 1);
