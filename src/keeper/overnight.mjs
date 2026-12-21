/**
 * The overnight handover: developers push all day, the keepers work once the day is over.
 *
 * Cron ticks every quarter of an hour; nothing happens until the night hour passes, and then one
 * pass picks up everything that landed during the day — the keepers' unit of work is the change
 * set since their last baseline, not a calendar night, so a push at 09:00 and a push at 17:30 are
 * documented and mended together.
 *
 * Three properties make that safe to leave on a timer:
 *
 *   once a night    the epoch id is named for the time the pass was due, not for `now`, so every
 *                   firing inside one night names the same night, and `lastRunAt` moves forward
 *                   only once the pass has finished.
 *   never lost      a pass killed halfway leaves its checkpoint, and `lastRunAt` where it was. The
 *                   next tick finishes that pass before it considers tonight — even a tick that is
 *                   not due, because the night's work is still undone.
 *   never doubled   missed nights collapse into one pass instead of replaying one night per tick:
 *                   the work is whatever changed since the baseline, and running it twice would
 *                   find nothing the second time.
 *
 * The schedule file is the cron job's memory, exactly as the night shift's is. Omega does not call
 * this on a clock: cron, a systemd timer or your platform's scheduler does.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { planOmegaDurableTaskSchedule } from "@future-agi/omega-core";
import { hasCheckpoint, readCheckpoint } from "../lib/checkpoint-store.mjs";
import { isMain } from "../lib/jsonl.mjs";
import { modelLabel } from "../model.mjs";
import { latestHandoverBefore } from "../nightly/schedule.mjs";
import { keeperConfig, loadKeeperEnv } from "./config.mjs";
import { KEEPER_STATUS, keeperRun, keeperStatus } from "./run.mjs";
import { KEEPER_STEPS } from "./workflow.mjs";

/** The keepers' schedule file, relative to the project directory. */
export const KEEPER_SCHEDULE_FILE = "keeper.schedule.json";

/** The schedule's id, which its queued runs and its log folders are named after. */
export const KEEPER_SCHEDULE_ID = "nightshift-keeper";

/** The durable task the schedule runs. */
export const KEEPER_TASK_ID = "keep-docs-and-tests";

/** The UTC hour the day is considered over and the keepers may start. */
export const DEFAULT_NIGHT_HOUR_UTC = 2;

/** The statuses one tick reports. */
export const TICK_OUTCOME = Object.freeze({
  notDue: "not_due",
  ran: "ran",
  finishedPending: "finished_pending",
  failed: "failed"
});

/** The night hour, from `KEEPER_NIGHT_HOUR` when it names a valid one. */
export function nightHour(env = process.env) {
  const parsed = Number.parseInt(env.KEEPER_NIGHT_HOUR ?? "", 10);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 23 ? parsed : DEFAULT_NIGHT_HOUR_UTC;
}

/** The path of the project's keeper schedule file. */
export const scheduleFileIn = (projectDir) => join(projectDir, KEEPER_SCHEDULE_FILE);

/** Read the project's keeper schedule. */
export const readKeeperSchedule = (projectDir) =>
  JSON.parse(readFileSync(scheduleFileIn(projectDir), "utf8"));

/** Write the project's keeper schedule. */
export const writeKeeperSchedule = (projectDir, schedule) =>
  writeFileSync(scheduleFileIn(projectDir), `${JSON.stringify(schedule, null, 2)}\n`);

/**
 * Create the schedule file, anchored at the last night hour that has already passed, so the first
 * tick reports `not_due` and no past night is replayed. Refuses to overwrite an existing file, so
 * it never resets a running job.
 */
export function initKeeperSchedule(projectDir = ".", { now = new Date(), hour = nightHour() } = {}) {
  if (existsSync(scheduleFileIn(projectDir))) {
    throw new Error(`${KEEPER_SCHEDULE_FILE} already exists; it is not overwritten`);
  }
  const schedule = {
    scheduleId: KEEPER_SCHEDULE_ID,
    taskId: KEEPER_TASK_ID,
    cadence: "daily",
    epochPrefix: "night",
    lastRunAt: latestHandoverBefore(now, hour)
  };
  writeKeeperSchedule(projectDir, schedule);
  return schedule;
}

/**
 * Plan tonight.
 *
 * @param schedule the project's schedule.
 * @param options `now` simulates the clock (ISO-8601); leave it out in production. `force` makes
 *   the schedule due whatever its cadence says, which is what a hand-over on demand does.
 * @returns the plan: `due`, `dueReason`, and `nextEpochId`, the night this pass is for.
 */
export function planTonight(schedule, { now, force = false } = {}) {
  return planOmegaDurableTaskSchedule({
    schedule,
    expectedStepIds: [...KEEPER_STEPS],
    ...(now === undefined ? {} : { now }),
    force
  });
}

/**
 * The steps a resume from this checkpoint will run.
 *
 * A checkpoint taken between supersteps names them in `nextNodeIds`. One taken at a failure names
 * none — a resume re-runs whatever started and did not finish — so for that phase they are read as
 * the steps the superstep had scheduled and never completed.
 */
function resumesAt(checkpoint) {
  if (checkpoint.nextNodeIds.length > 0) return [...checkpoint.nextNodeIds];
  return checkpoint.scheduledNodeIds.filter((id) => !checkpoint.completedNodeIds.includes(id));
}

/** The pass a killed or failed process left behind, or undefined when there is none. */
export function pendingPass(projectDir = ".", overrides) {
  const config = keeperConfig(projectDir, overrides);
  if (!hasCheckpoint(config.stateDir)) return undefined;
  const { checkpoint, savedAt, logDir } = readCheckpoint(config.stateDir);
  return { phase: checkpoint.phase, next: resumesAt(checkpoint), savedAt, logDir };
}

/** A pass that is done, whether it had work to do or not, counts as the night being kept. */
const kept = (status) => status === KEEPER_STATUS.succeeded || status === KEEPER_STATUS.noChanges;

/** Move `lastRunAt` to the newest night hour that has passed, collapsing any nights missed. */
function advance(projectDir, schedule, { now, hour }) {
  const at = now === undefined ? new Date() : new Date(now);
  const reached = latestHandoverBefore(at, hour);
  if (reached <= (schedule.lastRunAt ?? "")) return schedule.lastRunAt;
  writeKeeperSchedule(projectDir, { ...schedule, lastRunAt: reached });
  return reached;
}

/**
 * One tick of the overnight job: finish a pass a crash left behind, else start tonight's when the
 * day is over, else do nothing.
 *
 * @param projectDir the checkout the keepers watch.
 * @param options `now` simulates the clock, `force` hands the task over on demand, and `model` and
 *   `overrides` are passed through to the pass itself.
 * @returns `{ outcome, night, dueReason, pending, report, lastRunAt }`.
 */
export async function overnightTick(projectDir = ".", { now, force = false, model, overrides } = {}) {
  loadKeeperEnv(projectDir);
  const hour = nightHour();
  const schedule = readKeeperSchedule(projectDir);
  const plan = planTonight(schedule, { now, force });
  const pending = pendingPass(projectDir, overrides);

  if (!plan.due && pending === undefined) {
    return {
      outcome: TICK_OUTCOME.notDue,
      night: plan.nextEpochId,
      dueReason: plan.dueReason,
      pending: undefined,
      report: undefined,
      lastRunAt: schedule.lastRunAt
    };
  }

  // `keeperRun` continues a pending pass of its own accord, so one call covers both cases.
  const report = await keeperRun(projectDir, {
    ...(model === undefined ? {} : { model }),
    ...(overrides === undefined ? {} : { overrides }),
    runId: plan.nextEpochId
  });

  let outcome = TICK_OUTCOME.failed;
  if (kept(report.status)) outcome = pending === undefined ? TICK_OUTCOME.ran : TICK_OUTCOME.finishedPending;
  const lastRunAt = kept(report.status) ? advance(projectDir, schedule, { now, hour }) : schedule.lastRunAt;
  return { outcome, night: plan.nextEpochId, dueReason: plan.dueReason, pending, report, lastRunAt };
}

/** What tonight looks like right now, without running anything. */
export function overnightStatus(projectDir = ".", { now, overrides } = {}) {
  loadKeeperEnv(projectDir);
  const schedule = readKeeperSchedule(projectDir);
  const plan = planTonight(schedule, { now });
  return {
    night: plan.nextEpochId,
    due: plan.due,
    dueReason: plan.dueReason,
    nightHourUtc: nightHour(),
    lastRunAt: schedule.lastRunAt,
    nextRunAt: plan.dueState.nextRunAt,
    pending: pendingPass(projectDir, overrides),
    keeper: keeperStatus(projectDir, { overrides })
  };
}

/** One tick, printed as a cron log reads it. */
function printTick(result, stamp) {
  if (result.outcome === TICK_OUTCOME.notDue) {
    console.log(`${stamp} not due (${result.dueReason}); last night kept: ${result.lastRunAt}`);
    return;
  }
  const head = `${stamp} night ${result.night} (${result.dueReason})`;
  if (result.pending !== undefined) {
    const left = result.pending.phase === "failed" ? "that failed" : "interrupted";
    console.log(`${head}: finishing the pass ${left} at [${result.pending.next.join(", ")}]`);
  }
  const { report } = result;
  console.log(`${head}: ${result.outcome} as ${report.status} (log: ${report.logDir})`);
  if (report.summary !== undefined) {
    console.log(`  changed: ${report.summary.changedFiles.join(", ") || "none"}`);
    console.log(`  docs written: ${report.summary.pages.length}, tests edited: ${report.summary.testsEdited.length}`);
    if (report.summary.unresolved.length > 0) {
      console.log(`  left for review: ${report.summary.unresolved.length}`);
    }
  }
  console.log(`  lastRunAt ${result.lastRunAt}`);
}

/** The CLI: `init`, `tick`, `handover` and `status`. */
export async function main(argv) {
  const positional = argv.filter((arg) => !arg.startsWith("-"));
  const [command = "tick", projectDir = ".", now] = positional;
  if (command === "init") {
    const schedule = initKeeperSchedule(projectDir, now === undefined ? {} : { now: new Date(now) });
    console.log(`init: ${KEEPER_SCHEDULE_FILE} anchored at ${schedule.lastRunAt} (model ${modelLabel()})`);
    return 0;
  }
  if (command === "status") {
    console.log(JSON.stringify(overnightStatus(projectDir, now === undefined ? {} : { now }), null, 2));
    return 0;
  }
  if (command !== "tick" && command !== "handover") {
    console.error(`unknown command: ${command}. Use "init", "tick", "handover" or "status".`);
    return 64;
  }
  // `handover` is a tick a person asked for: tonight is due whatever the hour says.
  const force = command === "handover" || argv.includes("--force");
  const result = await overnightTick(projectDir, { force, ...(now === undefined ? {} : { now }) });
  printTick(result, now ?? new Date().toISOString());
  return result.outcome === TICK_OUTCOME.failed ? 2 : 0;
}

if (isMain(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
