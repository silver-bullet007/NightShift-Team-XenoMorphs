/**
 * Copy one shift's log out of the gitignored `runs/` folder and into `evidence/`.
 *
 *   node scripts/export-evidence.mjs sample-app
 *
 * This exists as its own entry point rather than a subcommand of `supervisor.mjs` because of a
 * cycle: the supervisor's CLI would have to import `evidence.mjs`, which imports `sessionReport`
 * back out of the supervisor — and the supervisor's own top-level `await main(...)` has not settled
 * at that moment, so the import never resolves and the command hangs without printing anything.
 * Entering through this file loads the supervisor as an ordinary dependency, whose `isMain` guard
 * is false, so nothing is waiting on anything.
 */
import { positionals } from "../src/lib/cli-args.mjs";
import { exportShiftEvidence } from "../src/nightshift/evidence.mjs";

const projectDir = positionals(process.argv.slice(2))[0] ?? ".";
const exported = exportShiftEvidence(projectDir);

if (exported.reason !== undefined) {
  console.error(`${exported.reason}; start a shift with: npm run night`);
  process.exit(1);
}

const { report } = exported;
console.log(`exported ${exported.sessionId} to ${exported.outDir}`);
console.log(`  files: ${exported.files.join(", ")}`);
console.log(`  ${report.elapsedHours}h over ${report.cycles} cycle(s), ${report.resumes} resume(s)`);
console.log(`  ran unattended for six hours or more: ${report.heldForSixHours ? "yes" : "not yet"}`);
console.log("commit that folder to publish the night.");
