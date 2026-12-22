/**
 * A day of pushes to the sample app, applied in one go.
 *
 *   node scripts/day-of-pushes.mjs              apply the day and commit each push
 *   node scripts/day-of-pushes.mjs --dry-run    print the plan and change nothing
 *   node scripts/day-of-pushes.mjs --no-commit  write the changes, leave committing to you
 *
 * The pushes themselves live in `src/nightshift/pushes.mjs`, because the shift applies the same set
 * one at a time across a night (`--traffic`). This is the daylight version: the whole day at once,
 * as the keepers would find it in the morning.
 *
 * Nothing about the work is asserted: after each push the script reads the module back and prints
 * the change records the keepers' own symbol reader produces for it, so the day's effect on the
 * agents is shown rather than claimed.
 */
import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { baselineFile } from "../src/keeper/changes.mjs";
import { KEEPER_DEFAULTS } from "../src/keeper/config.mjs";
import { PUSHES, changeRecords, commitPush, planPush, writePush } from "../src/nightshift/pushes.mjs";

/** The checkout the day is pushed to, relative to this repository. */
const APP_DIR = "sample-app";

/** Push one change set, printing what the keepers will see in it. */
function pushOne(root, push, index, { write, commit, staged }) {
  console.log(`\npush ${index + 1}/${PUSHES.length}: ${push.message}`);
  const touched = planPush(root, push, staged);
  for (const [path, change] of touched) {
    staged.set(path, change.after);
  }
  for (const [path, change] of touched) {
    const records = changeRecords(basename(root), path, change);
    const detail = records.map((record) => `${record.change} (${record.detail})`).join(", ");
    console.log(`  ${APP_DIR}/${path}: ${detail === "" ? "no change the keepers track" : detail}`);
  }
  console.log(`  the agents get: ${push.expect}`);
  if (push.breaks !== undefined) console.log(`  and the program breaks: ${push.breaks}`);
  if (push.repairs !== undefined) console.log(`  and the program recovers: ${push.repairs}`);
  if (!write) return;
  writePush(root, touched);
  if (commit) console.log(`  committed as ${commitPush(root, push, [...touched.keys()])}`);
}

/** The CLI. */
export function main(argv) {
  const write = !argv.includes("--dry-run");
  const commit = write && !argv.includes("--no-commit");
  const root = resolve(process.cwd(), APP_DIR);
  if (!existsSync(root)) {
    console.error(`${APP_DIR}/ is not here; run this from the repository root.`);
    return 1;
  }
  // Without a baseline the keepers have never caught up with the app, so tonight's pass would read
  // every module as new — and a new module forces no test to be mended, which is half the demo.
  if (!existsSync(baselineFile(join(root, KEEPER_DEFAULTS.stateDir))) && !argv.includes("--force")) {
    console.error(`the keepers have never caught up with ${APP_DIR}/, so they would see the whole app as new`);
    console.error("and have no test to mend. Run last night's catch-up pass first:");
    console.error("  node src/keeper/overnight.mjs init sample-app");
    console.error("  npm run demo:keeper");
    console.error("Then run this again, or pass --force to push the day anyway.");
    return 1;
  }

  console.log(write ? `pushing a day of changes to ${APP_DIR}/` : `a day of changes to ${APP_DIR}/, unapplied`);
  const staged = new Map();
  try {
    PUSHES.forEach((push, index) => pushOne(root, push, index, { write, commit, staged }));
  } catch (error) {
    console.error(`\nstopped: ${error.message}`);
    return 1;
  }

  if (!write) return 0;
  console.log("\nthe day is in. Tonight's work, in order:");
  console.log("  npm run demo:keeper     # document it, mend the tests");
  console.log("  npm run demo:orders     # the program now fails on every order");
  console.log("  npm run demo:watcher    # triage that failure, draft the fix");
  console.log("  npm run demo:review     # what is waiting for you");
  return 0;
}

process.exit(main(process.argv.slice(2)));
