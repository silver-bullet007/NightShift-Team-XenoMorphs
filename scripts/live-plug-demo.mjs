/**
 * The pull-the-plug demonstration you kill yourself, on camera.
 *
 *   node scripts/live-plug-demo.mjs            start the shift; it prints its own PID
 *   node scripts/live-plug-demo.mjs report     what the session on disk says afterwards
 *   node scripts/live-plug-demo.mjs --fresh    throw the previous demo away and set up again
 *
 * `npm run drill` proves the same property in forty seconds, but it prints its own commentary, so a
 * viewer has only the script's word for what happened. This one says nothing about itself. It starts
 * the real shift against a copy of the sample app, prints the process id, and waits — and *you* kill
 * it, from another terminal or from Task Manager, with the camera watching.
 *
 * Nothing here can pretend. The process you kill is the one whose id was on screen; the kill comes
 * from outside this program; and what proves the restart continued the same shift is the run folder
 * on disk, written by the supervisor, which you can open and read line by line afterwards.
 *
 * It runs against `.nightshift/live-demo/` — a copy of `sample-app/`, inside the gitignored state
 * directory — so a rehearsal never touches the checkout tonight's real shift works on, and the
 * night's pushes are applied without being committed.
 */
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { numberFlag, positionals } from "../src/lib/cli-args.mjs";
import { initKeeperSchedule, overnightTick, scheduleFileIn } from "../src/keeper/overnight.mjs";
import { main as supervisor } from "../src/nightshift/supervisor.mjs";

/** The throwaway checkout the demo shift watches. */
const DEMO_DIR = join(".nightshift", "live-demo");

/** The app it is a copy of. */
const APP_DIR = "sample-app";

/** How long the demo shift would hold the watch if nobody killed it, in hours. */
const DEFAULT_HOURS = 0.5;

/** The gap between duty cycles, in seconds: short enough to watch, long enough to read. */
const DEFAULT_INTERVAL_SECONDS = 20;

/** The flags that take a value, so their values are not mistaken for the command. */
const VALUE_FLAGS = Object.freeze(["hours", "interval"]);

/**
 * Build the demo checkout, unless one is already there.
 *
 * A checkout that already exists is left exactly as it is: that is what a restart after the kill
 * depends on, since the session, the checkpoints and the day's progress all live inside it.
 *
 * @returns true when this call created it, so the caller knows to run the catch-up pass.
 */
function prepare(root, { fresh }) {
  if (fresh) rmSync(root, { recursive: true, force: true });
  if (existsSync(root)) return false;
  mkdirSync(root, { recursive: true });
  for (const part of ["src", "test"]) cpSync(join(APP_DIR, part), join(root, part), { recursive: true });
  return true;
}

/**
 * The catch-up pass the keepers need before the demo starts.
 *
 * Without a baseline they read every module as new, and a new module forces no unit test to be
 * mended — so the shift would push changes nobody had anything to say about.
 */
async function catchUp(root) {
  if (!existsSync(scheduleFileIn(root))) initKeeperSchedule(root);
  const tick = await overnightTick(root, { force: true });
  console.log(`caught up with the copy: ${tick.report?.summary?.pages.length ?? 0} page(s) written\n`);
}

/** The banner naming the process a viewer is about to watch somebody kill. */
function banner(root, { hours, intervalSeconds }) {
  const rule = "=".repeat(72);
  console.log(rule);
  console.log(`  THE SHIFT IS RUNNING.   process id ${process.pid}`);
  console.log(`  watching ${root}`);
  console.log(`  one duty cycle every ${intervalSeconds}s, for up to ${hours}h`);
  console.log("");
  console.log("  Let a few cycles go by, then pull the plug from ANOTHER terminal:");
  console.log(`      taskkill /F /PID ${process.pid}          (Windows)`);
  console.log(`      kill -9 ${process.pid}                   (macOS, Linux)`);
  console.log("");
  console.log("  Then start it again here:   npm run demo:plug");
  console.log("  And read what the log says: npm run demo:plug -- report");
  console.log(rule);
  console.log("");
}

const argv = process.argv.slice(2);
const command = positionals(argv, VALUE_FLAGS)[0] ?? "run";
const root = resolve(DEMO_DIR);
const options = {
  hours: numberFlag(argv, "hours", DEFAULT_HOURS),
  intervalSeconds: numberFlag(argv, "interval", DEFAULT_INTERVAL_SECONDS)
};

if (command === "report") {
  if (!existsSync(root)) {
    console.error(`no demo has been run here yet; start one with: npm run demo:plug`);
    process.exit(1);
  }
  process.exit(await supervisor(["report", root]));
}

if (command !== "run") {
  console.error(`unknown command: ${command}. Use "run" or "report".`);
  process.exit(64);
}

if (prepare(root, { fresh: argv.includes("--fresh") })) {
  console.log(`setting up a copy of ${APP_DIR}/ in ${DEMO_DIR}/ for the demo`);
  await catchUp(root);
} else {
  console.log(`continuing the demo already set up in ${DEMO_DIR}/\n`);
}

banner(root, options);

// The supervisor runs in this process, not as a child, so the id on screen is the one that dies.
process.exit(
  await supervisor([
    "run",
    root,
    "--traffic",
    "--no-commit",
    "--hours",
    String(options.hours),
    "--interval",
    String(options.intervalSeconds)
  ])
);
