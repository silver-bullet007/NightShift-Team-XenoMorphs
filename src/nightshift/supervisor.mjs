/**
 * The night shift's supervisor: one process that holds the watch for a whole shift.
 *
 *   node src/nightshift/supervisor.mjs run .        hold the watch for NIGHTSHIFT_SESSION_HOURS
 *   node src/nightshift/supervisor.mjs report .     what the session did, and for how long
 *   node src/nightshift/supervisor.mjs evidence .   copy that log into the tracked evidence/ folder
 *   node src/nightshift/supervisor.mjs status .     the session on disk right now
 *
 * A shift is a sequence of *duty cycles*. Each cycle ticks the keepers' overnight schedule — which
 * documents and mends whatever the day pushed, once the night hour has passed — and then runs the
 * incident watcher over the logs those passes just wrote. Between cycles the process sleeps.
 *
 * Three properties make it a shift rather than a loop:
 *
 *   durable     the session is written to disk after every cycle, so a process that is killed four
 *               hours in restarts into the same session, with the same end time and the same log
 *               folder, and the shift still ends when it was always going to end.
 *   unattended  a cycle that throws is recorded and the shift continues. The failing pass keeps its
 *               own checkpoint, so the next cycle picks it up where it died — and the watcher reads
 *               the failure out of the log and raises it for the morning.
 *   accountable every cycle appends to one timestamped log under `runs/`, so the shift can be shown
 *               to have run for six hours rather than asserted to have.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMain, readJsonLines } from "../lib/jsonl.mjs";
import { keeperConfig, loadKeeperEnv } from "../keeper/config.mjs";
import { openRunLog, readRunLogLines, stepsFile } from "../keeper/journal.mjs";
import { KEEPER_SCHEDULE_FILE, initKeeperSchedule, overnightTick, scheduleFileIn } from "../keeper/overnight.mjs";
import { modelLabel } from "../model.mjs";
import { watcherRun } from "../watcher/run.mjs";

/** The supervisor's state directory, relative to the keeper state directory's parent. */
export const SUPERVISOR_STATE_DIR = join(".nightshift", "supervisor");

/** The file holding the session a restart rejoins. */
export const sessionFileIn = (stateDir) => join(stateDir, "session.json");

/** The default shift: the six hours a judge, or a night, asks for. */
export const DEFAULT_SESSION_HOURS = 6;

/** The default gap between duty cycles. */
export const DEFAULT_TICK_SECONDS = 300;

/** An hour, in milliseconds. */
const HOUR_MS = 3_600_000;

/** How a cycle ended. */
export const DUTY_STATUS = Object.freeze({ ran: "ran", failed: "failed" });

/** Read a positive number from the environment, falling back to `fallback`. */
function positiveNumber(value, fallback) {
  const parsed = Number.parseFloat(value ?? "");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Resolve the supervisor's configuration.
 *
 * @param projectDir the checkout the night shift watches.
 * @param overrides values a caller (or a test) pins: `hours`, `intervalMs`, `stateDir`.
 * @returns the resolved configuration.
 */
export function supervisorConfig(projectDir = ".", overrides = {}) {
  const env = process.env;
  const keeper = keeperConfig(projectDir, overrides);
  const hours = positiveNumber(overrides.hours ?? env.NIGHTSHIFT_SESSION_HOURS, DEFAULT_SESSION_HOURS);
  const seconds = positiveNumber(overrides.intervalSeconds ?? env.NIGHTSHIFT_TICK_SECONDS, DEFAULT_TICK_SECONDS);
  return Object.freeze({
    root: keeper.root,
    runsDir: keeper.runsDir,
    stateDir: overrides.stateDir ?? join(keeper.root, SUPERVISOR_STATE_DIR),
    hours,
    durationMs: overrides.durationMs ?? Math.round(hours * HOUR_MS),
    intervalMs: overrides.intervalMs ?? Math.round(seconds * 1_000)
  });
}

/** The session on disk, or undefined when no shift has been started. */
export function readSession(stateDir) {
  const file = sessionFileIn(stateDir);
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Write the session, so a restart four hours in rejoins this shift rather than starting another. */
export function writeSession(stateDir, session) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(sessionFileIn(stateDir), `${JSON.stringify(session, null, 2)}\n`);
  return session;
}

/** True while the shift this session describes has not reached its end time. */
export const sessionOpen = (session, at) => session !== undefined && at < Date.parse(session.endsAt);

/** The keepers' schedule has to exist before a shift can tick it; create it anchored, once. */
function ensureSchedule(projectDir, log) {
  if (existsSync(scheduleFileIn(projectDir))) return false;
  const schedule = initKeeperSchedule(projectDir);
  log.record("schedule.created", undefined, { file: KEEPER_SCHEDULE_FILE, lastRunAt: schedule.lastRunAt });
  return true;
}

/** Wait, by the clock, unless a caller is driving the shift with its own. */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One half of a duty cycle, recorded whether it worked or threw. */
async function duty(log, cycle, name, work) {
  try {
    const result = await work();
    log.record(`duty.${name}`, `cycle-${cycle}`, result.data);
    return { ...result.summary, status: DUTY_STATUS.ran };
  } catch (error) {
    // An unattended shift does not stop because one pass threw: the pass keeps its own checkpoint,
    // the next cycle continues it, and the watcher reads the failure out of this very log.
    log.record("duty.failed", `cycle-${cycle}`, { part: name, error: error.message });
    return { status: DUTY_STATUS.failed, error: error.message };
  }
}

/**
 * One duty cycle: tick the keepers' overnight schedule, then watch the logs it wrote.
 *
 * The watcher runs second on purpose. It reads the step log of the pass that just finished, so a
 * keeper pass that failed at 02:15 is triaged in the same cycle rather than a night later.
 */
async function dutyCycle(projectDir, { log, cycle, force, overrides }) {
  const keeper = await duty(log, cycle, "keeper", async () => {
    const tick = await overnightTick(projectDir, {
      force,
      ...(overrides.keeper === undefined ? {} : { overrides: overrides.keeper })
    });
    return {
      data: {
        outcome: tick.outcome,
        night: tick.night,
        reason: tick.dueReason,
        pass: tick.report?.status ?? "none",
        pending: tick.pending === undefined ? "no" : tick.pending.next.join("|")
      },
      summary: { outcome: tick.outcome, night: tick.night, pass: tick.report?.status ?? "none" }
    };
  });

  const watcher = await duty(log, cycle, "watcher", async () => {
    const pass = await watcherRun(projectDir, {
      ...(overrides.watcher === undefined ? {} : { overrides: overrides.watcher })
    });
    return {
      data: {
        status: pass.status,
        signals: pass.summary?.signals ?? 0,
        incident: pass.summary?.incidentId ?? "none",
        check: pass.summary?.check ?? "none"
      },
      summary: {
        status: pass.status,
        incident: pass.summary?.incidentId,
        check: pass.summary?.check,
        signals: pass.summary?.signals ?? 0
      }
    };
  });

  return {
    cycle,
    keeper,
    watcher,
    status: keeper.status === DUTY_STATUS.failed || watcher.status === DUTY_STATUS.failed
      ? DUTY_STATUS.failed
      : DUTY_STATUS.ran
  };
}

/** The session a shift starts, or the one a restart rejoins. */
function openSession(config, { log, at, resumed, existing }) {
  if (resumed) return { ...existing, resumes: (existing.resumes ?? 0) + 1 };
  return {
    sessionId: log.dir.split(/[/\\]/).at(-1),
    startedAt: new Date(at).toISOString(),
    endsAt: new Date(at + config.durationMs).toISOString(),
    logDir: log.dir,
    hours: config.hours,
    intervalMs: config.intervalMs,
    cycles: 0,
    resumes: 0
  };
}

/**
 * Hold the watch until the shift's end time.
 *
 * @param projectDir the checkout the night shift watches.
 * @param options `overrides` pins configuration (`hours`, `intervalMs`, and `keeper`/`watcher`
 *   overrides passed down to the passes), `clock` and `sleep` let a test drive the shift without
 *   waiting for it, `maxCycles` stops after a number of cycles, and `forceFirstTick` hands the
 *   keepers their work immediately instead of waiting for the night hour.
 * @returns the shift report: how long it ran, how many cycles it took, and what it left behind.
 */
export async function runSession(
  projectDir = ".",
  { overrides = {}, clock = () => Date.now(), sleep = wait, maxCycles = Number.POSITIVE_INFINITY, forceFirstTick = false } = {}
) {
  loadKeeperEnv(projectDir);
  const config = supervisorConfig(projectDir, overrides);
  mkdirSync(config.runsDir, { recursive: true });
  mkdirSync(config.stateDir, { recursive: true });

  const existing = readSession(config.stateDir);
  const resumed = sessionOpen(existing, clock());
  const log = openRunLog(config.runsDir, resumed ? { dir: existing.logDir } : { runId: "session" });
  let session = writeSession(config.stateDir, openSession(config, { log, at: clock(), resumed, existing }));

  log.record(resumed ? "session.resumed" : "session.started", undefined, {
    session: session.sessionId,
    endsAt: session.endsAt,
    hours: session.hours,
    intervalSeconds: Math.round(session.intervalMs / 1_000),
    cyclesSoFar: session.cycles,
    model: modelLabel()
  });
  ensureSchedule(projectDir, log);

  const endsAt = Date.parse(session.endsAt);
  const cycles = [];
  while (clock() < endsAt && cycles.length < maxCycles) {
    const outcome = await dutyCycle(projectDir, {
      log,
      cycle: session.cycles + 1,
      force: forceFirstTick && cycles.length === 0,
      overrides
    });
    cycles.push(outcome);
    session = writeSession(config.stateDir, {
      ...session,
      cycles: session.cycles + 1,
      lastCycleAt: new Date(clock()).toISOString()
    });
    log.record("session.cycle", `cycle-${outcome.cycle}`, {
      status: outcome.status,
      keeper: outcome.keeper.outcome ?? outcome.keeper.status,
      watcher: outcome.watcher.status,
      elapsedMinutes: Math.round((clock() - Date.parse(session.startedAt)) / 60_000)
    });
    const remaining = endsAt - clock();
    if (remaining <= 0 || cycles.length >= maxCycles) break;
    await sleep(Math.min(config.intervalMs, remaining));
  }

  const completed = clock() >= endsAt;
  const elapsedMs = clock() - Date.parse(session.startedAt);
  if (completed) session = writeSession(config.stateDir, { ...session, finishedAt: new Date(clock()).toISOString() });
  log.record(completed ? "session.finished" : "session.paused", undefined, {
    session: session.sessionId,
    cycles: session.cycles,
    resumes: session.resumes,
    elapsedHours: (elapsedMs / HOUR_MS).toFixed(2)
  });

  return {
    sessionId: session.sessionId,
    logDir: log.dir,
    startedAt: session.startedAt,
    endsAt: session.endsAt,
    completed,
    elapsedMs,
    cycles,
    totalCycles: session.cycles,
    resumes: session.resumes
  };
}

/** The hours a shift has on record, counted from its own log rather than from anybody's word. */
export function sessionReport(projectDir = ".", { overrides = {}, dir } = {}) {
  loadKeeperEnv(projectDir);
  const config = supervisorConfig(projectDir, overrides);
  const session = readSession(config.stateDir);
  const logDir = dir ?? session?.logDir;
  if (logDir === undefined) return { sessionId: undefined, entries: 0, reason: "no shift has been started here" };

  const entries = readJsonLines(stepsFile(logDir));
  const of = (kind) => entries.filter((entry) => entry.kind === kind);
  const first = entries[0]?.at;
  const last = entries.at(-1)?.at;
  const elapsedMs = first === undefined ? 0 : Date.parse(last) - Date.parse(first);
  const incidents = of("duty.watcher")
    .map((entry) => entry.data?.incident)
    .filter((incident) => incident !== undefined && incident !== "none");

  return {
    sessionId: session?.sessionId,
    logDir,
    startedAt: first,
    lastEntryAt: last,
    endsAt: session?.endsAt,
    finishedAt: session?.finishedAt,
    elapsedMs,
    elapsedHours: Number((elapsedMs / HOUR_MS).toFixed(2)),
    cycles: of("session.cycle").length,
    resumes: of("session.resumed").length,
    failures: of("duty.failed").length,
    incidents: [...new Set(incidents)],
    entries: entries.length,
    /** The claim a shift log can actually support: it ran unattended for this long. */
    heldForSixHours: elapsedMs >= 6 * HOUR_MS
  };
}

/** The shift on disk right now, without running anything. */
export function sessionStatus(projectDir = ".", { overrides = {}, clock = () => Date.now() } = {}) {
  loadKeeperEnv(projectDir);
  const config = supervisorConfig(projectDir, overrides);
  const session = readSession(config.stateDir);
  return {
    configured: { hours: config.hours, intervalSeconds: Math.round(config.intervalMs / 1_000) },
    session,
    open: sessionOpen(session, clock()),
    remainingMinutes:
      session === undefined ? 0 : Math.max(0, Math.round((Date.parse(session.endsAt) - clock()) / 60_000))
  };
}

/** One flag's value from the command line: `--hours 6`. */
function flagValue(argv, name) {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
}

/** The overrides the command line pins. */
function cliOverrides(argv) {
  const hours = flagValue(argv, "hours");
  const interval = flagValue(argv, "interval");
  return {
    ...(hours === undefined ? {} : { hours: Number(hours) }),
    ...(interval === undefined ? {} : { intervalSeconds: Number(interval) })
  };
}

/** The CLI: `run`, `report` and `status`. */
export async function main(argv) {
  const positional = argv.filter((arg) => !arg.startsWith("--"));
  const [command = "run", projectDir = "."] = positional;
  const overrides = cliOverrides(argv);

  if (command === "status") {
    console.log(JSON.stringify(sessionStatus(projectDir, { overrides }), null, 2));
    return 0;
  }
  if (command === "report") {
    const report = sessionReport(projectDir, { overrides });
    console.log(JSON.stringify(report, null, 2));
    if (report.logDir !== undefined) {
      console.log("--- the shift, as it was logged ---");
      for (const line of readRunLogLines(report.logDir)) console.log(line);
    }
    return 0;
  }
  if (command === "evidence") {
    // `runs/` is gitignored, so the night's log stays on the host that ran it. This copies one shift
    // into the tracked evidence/ folder, where it can be committed and read by somebody else.
    const { exportShiftEvidence } = await import("./evidence.mjs");
    const exported = exportShiftEvidence(projectDir, { overrides });
    if (exported.reason !== undefined) {
      console.error(exported.reason);
      return 1;
    }
    console.log(`exported ${exported.sessionId} to ${exported.outDir}: ${exported.files.join(", ")}`);
    console.log(`${exported.report.elapsedHours}h over ${exported.report.cycles} cycle(s), `
      + `${exported.report.resumes} resume(s); commit that folder to publish the night.`);
    return 0;
  }
  if (command !== "run") {
    console.error(`unknown command: ${command}. Use "run", "report", "evidence" or "status".`);
    return 64;
  }

  const cycles = flagValue(argv, "cycles");
  const result = await runSession(projectDir, {
    overrides,
    forceFirstTick: argv.includes("--handover"),
    ...(cycles === undefined ? {} : { maxCycles: Number(cycles) })
  });
  const hours = (result.elapsedMs / HOUR_MS).toFixed(2);
  console.log(
    `${result.completed ? "shift finished" : "shift paused"}: ${result.sessionId}, `
    + `${result.totalCycles} cycle(s) over ${hours}h (log: ${result.logDir})`
  );
  return 0;
}

if (isMain(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
