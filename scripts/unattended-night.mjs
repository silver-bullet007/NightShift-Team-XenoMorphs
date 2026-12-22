/**
 * The unattended night: hold the shift, pull its plug once, and write the whole thing down.
 *
 *   node scripts/unattended-night.mjs                       six hours, killed about halfway
 *   node scripts/unattended-night.mjs --kill-after 150      kill 150 minutes in
 *   node scripts/unattended-night.mjs --no-kill             just hold the shift
 *   node scripts/unattended-night.mjs --no-commit           a rehearsal: push nothing to history
 *
 * Nobody should have to set an alarm to prove that a process survives being killed. This runs the
 * shift as a child, waits, kills it with no warning, waits again, and starts it back up — so the
 * `resumes: 1` in the morning's report is produced while you are asleep rather than by you getting
 * up to close a terminal.
 *
 * Two things make the kill honest:
 *
 *   it is a real kill       `SIGKILL` on a POSIX host and `TerminateProcess` on Windows, which is
 *                           what Node's `kill("SIGKILL")` does there. No handler runs, nothing is
 *                           flushed, and the shift has no chance to save anything on the way out.
 *   it lands in the work    the shift sleeps between duty cycles, so a kill at a fixed minute would
 *                           usually land in a sleep and prove little. Past the deadline this waits
 *                           for the shift's own step log to show a cycle in progress, and kills
 *                           then — mid-push, mid-keeper-pass or mid-watcher-pass.
 *
 * Everything both processes print is copied to a transcript file, timestamped, so there is a
 * written record of the kill and the restart even if nothing was recorded on screen.
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** The checkout the shift watches, and the pipeline it drives. */
const DEFAULT_TARGET = "sample-app";

/** The supervisor this script runs as its child. */
const SUPERVISOR = join("src", "nightshift", "supervisor.mjs");

/** How long the shift holds the watch, in hours. */
const DEFAULT_HOURS = 6;

/** The gap between duty cycles, in seconds. */
const DEFAULT_INTERVAL_SECONDS = 300;

/** How long after the restart the second process is given before this script gives up on it. */
const DEFAULT_RESTART_SECONDS = 15;

/**
 * How long past the kill deadline this waits for a duty cycle to be in progress before killing
 * anyway. A shift sleeping between cycles is still a shift worth interrupting; this only prefers a
 * more interesting moment, and never lets the preference postpone the kill indefinitely.
 */
const CATCH_WINDOW_MS = 10 * 60_000;

/** How often the step log is read while waiting for a cycle to be in progress. */
const POLL_MS = 2_000;

/** Log entries that mean a duty cycle is in progress rather than sleeping between cycles. */
const MID_CYCLE = /^(traffic|duty)\./;

/** A log entry counts as "now" only if it was written this recently. */
const FRESH_MS = 20_000;

/** One flag's value from the command line. */
function flagValue(argv, name) {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
}

/** One flag's value as a number, or `fallback` when it is absent or not a number. */
function numberFlag(argv, name, fallback) {
  const parsed = Number.parseFloat(flagValue(argv, name) ?? "");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** The shift's own step log for this session, or undefined before the first line is written. */
function sessionSteps(target) {
  const runsDir = join(target, "runs");
  if (!existsSync(runsDir)) return undefined;
  const session = readdirSync(runsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.endsWith("__session"))
    .map((entry) => entry.name)
    .sort()
    .at(-1);
  if (session === undefined) return undefined;
  const file = join(runsDir, session, "steps.jsonl");
  return existsSync(file) ? file : undefined;
}

/** The newest entry of the shift's step log, or undefined when there is nothing to read yet. */
function newestEntry(file) {
  const lines = readFileSync(file, "utf8").split("\n").filter((line) => line.trim() !== "");
  const last = lines.at(-1);
  if (last === undefined) return undefined;
  try {
    return JSON.parse(last);
  } catch {
    // A line caught halfway through being appended is not an error; the next poll reads it whole.
    return undefined;
  }
}

/** Whether the shift is inside a duty cycle right now, as its own log reports it. */
function cycleInProgress(target) {
  const file = sessionSteps(target);
  if (file === undefined) return false;
  const entry = newestEntry(file);
  if (entry === undefined) return false;
  return MID_CYCLE.test(entry.kind) && Date.now() - Date.parse(entry.at) < FRESH_MS;
}

/** Sleep, by the clock. */
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** Open the transcript, and return the function that writes one line to it and to the screen. */
function openTranscript(file) {
  writeFileSync(file, `# the unattended night, started ${new Date().toISOString()}\n`);
  return (text) => {
    const line = `[${new Date().toISOString()}] ${text}`;
    console.log(line);
    appendFileSync(file, `${line}\n`);
  };
}

/**
 * Start one shift process.
 *
 * Its output is copied to the transcript as it arrives rather than collected and written at the
 * end, because the first process is going to be killed and anything it had only in a buffer would
 * die with it.
 */
function startShift(target, { hours, intervalSeconds, commit, transcript }) {
  const child = spawn(
    process.execPath,
    [
      SUPERVISOR,
      "run",
      target,
      "--traffic",
      "--hours",
      String(hours),
      "--interval",
      String(intervalSeconds),
      ...(commit ? [] : ["--no-commit"])
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );
  const copy = (chunk) => {
    for (const line of String(chunk).split("\n")) {
      if (line.trim() !== "") appendFileSync(transcript, `    ${line}\n`);
    }
    process.stdout.write(chunk);
  };
  child.stdout.on("data", copy);
  child.stderr.on("data", copy);
  return child;
}

/** Wait for a child to exit, and report how it went. */
function exited(child) {
  return new Promise((done) => {
    child.on("close", (code, signal) => done({ code, signal }));
  });
}

/** How a child ended, in words: the signal that took it down, or the code it chose. */
const endedAs = ({ code, signal }) => signal ?? `code ${code}`;

/**
 * Wait until the kill is due, then until a duty cycle is in progress, then kill.
 *
 * @returns what the log said the shift was doing when the plug came out.
 */
async function pullThePlug(child, target, { killAfterMs, say }) {
  await wait(killAfterMs);
  say(`the kill is due; waiting for a duty cycle to be in progress (up to ${CATCH_WINDOW_MS / 60_000} min)`);

  const deadline = Date.now() + CATCH_WINDOW_MS;
  let caught = false;
  while (Date.now() < deadline && child.exitCode === null && !child.killed) {
    if (cycleInProgress(target)) {
      caught = true;
      break;
    }
    await wait(POLL_MS);
  }
  if (child.exitCode !== null) return { killed: false, reason: "the shift had already ended" };

  const file = sessionSteps(target);
  const doing = file === undefined ? undefined : newestEntry(file);
  const step = doing?.step === undefined ? "" : ` ${doing.step}`;
  const where = `caught it at: ${doing?.kind ?? "an unreadable entry"}${step}`;
  say(caught ? where : "no cycle caught in the window; killing it where it stands");
  say(`PULLING THE PLUG: SIGKILL ${child.pid} \u2014 no handler, no cleanup, no flush`);
  child.kill("SIGKILL");
  return { killed: true, caught, doing: doing?.kind };
}

/** The whole night. */
async function night(target, options) {
  const say = openTranscript(options.transcript);
  say(`watching ${target} for ${options.hours}h, one duty cycle every ${options.intervalSeconds}s`);
  if (!options.commit) say("a rehearsal: the night's pushes are written but not committed");
  say(
    options.kill
      ? `the plug comes out about ${options.killAfterMinutes} minutes in, and the shift is restarted ` +
        `${options.restartSeconds}s later`
      : "no kill this run: the shift is held to its end and nothing interrupts it"
  );
  say("starting the shift (first process)");

  const first = startShift(target, options);
  const plug = options.kill
    ? pullThePlug(first, target, { killAfterMs: options.killAfterMinutes * 60_000, say })
    : Promise.resolve({ killed: false, reason: "no kill was asked for" });

  const firstExit = await exited(first);
  const outcome = await plug;
  say(`first process ended: ${endedAs(firstExit)}`);

  if (!outcome.killed) {
    say(`no restart: ${outcome.reason}`);
    say("the night is over; read it with: npm run night:report");
    return firstExit.code === 0 ? 0 : 1;
  }

  say(`waiting ${options.restartSeconds}s, as a person fumbling for a terminal would`);
  await wait(options.restartSeconds * 1_000);
  say("starting the shift again (second process); it should rejoin the same session");

  const second = startShift(target, options);
  const secondExit = await exited(second);
  say(`second process ended: ${endedAs(secondExit)}`);
  say("the night is over. In the morning:");
  say("  npm run night:report     the hours, the cycles, the resume, the commits it made");
  say("  npm run night:evidence   copy that log where it can be committed");
  say("  npm run demo:review      the incidents waiting for you");
  return secondExit.code === 0 ? 0 : 1;
}

const argv = process.argv.slice(2);
const target = resolve(argv.find((arg) => !arg.startsWith("--")) ?? DEFAULT_TARGET);
const hours = numberFlag(argv, "hours", DEFAULT_HOURS);
const options = {
  hours,
  intervalSeconds: numberFlag(argv, "interval", DEFAULT_INTERVAL_SECONDS),
  // Halfway in by default: late enough that there is a shift to resume, early enough that the
  // restarted process still has hours of work left to do.
  killAfterMinutes: numberFlag(argv, "kill-after", (hours * 60) / 2),
  restartSeconds: numberFlag(argv, "restart-after", DEFAULT_RESTART_SECONDS),
  transcript: flagValue(argv, "transcript") ?? "unattended-night.txt",
  kill: !argv.includes("--no-kill"),
  commit: !argv.includes("--no-commit")
};

if (!existsSync(target)) {
  console.error(`${target} is not here; run this from the repository root.`);
  process.exit(1);
}

process.exit(await night(target, options));
