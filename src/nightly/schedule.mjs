/**
 * The nightly scheduled agent: cron queues the night's run, a worker in this process drains it.
 *
 * One tick is `scheduleDueRuns` then `drainQueue`:
 *
 *   scheduleDueRuns  plans the schedule and, when it is due, queues the night's run in the durable
 *                    run store under the key `<scheduleId>::<taskId>::<epochId>`. The epoch id is
 *                    built from the time the run was due, not from now, so every firing inside the
 *                    same night names the same epoch and the run is queued once.
 *   drainQueue       takes each queued run and dispatches it through the team's runtime, then moves
 *                    `lastRunAt` forward to the due time of the newest run of this schedule that
 *                    succeeded. A failed night leaves `lastRunAt` where it was, so the next firing
 *                    retries it.
 *
 * The schedule file is the cron job's memory. Unlike the CLI worker, the worker here is a
 * `DurableRunWorker` in your own process, so the night lead's tools really run.
 *
 * Follows `examples/cookbook/41-nightly-scheduled-agent` of github.com/future-agi/omega.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DurableRunController,
  DurableRunDueTaskScheduler,
  DurableRunWorker,
  FileDurableRunStore,
  runDueOmegaDurableTaskSchedules
} from "@future-agi/omega-core";
import { createModel } from "../model.mjs";
import { createTeamRuntime, ensureStateDir } from "../runtime.mjs";
import { nightLead } from "../team.mjs";

/** The schedule file, relative to the project directory. */
export const SCHEDULE_FILE = "nightshift.schedule.json";

/** The durable run store, relative to the project directory. */
export const RUN_STORE_FILE = join(".nightshift", "runs.jsonl");

/** The hour, in UTC, the night shift hands over. */
export const HANDOVER_HOUR_UTC = 2;

/** Read the project's schedule file. */
export const readSchedule = (projectDir) =>
  JSON.parse(readFileSync(join(projectDir, SCHEDULE_FILE), "utf8"));

/** Write the project's schedule file. */
export const writeSchedule = (projectDir, schedule) =>
  writeFileSync(join(projectDir, SCHEDULE_FILE), `${JSON.stringify(schedule, null, 2)}\n`);

/**
 * The latest handover hour at or before `now`.
 *
 * @param now the instant to look back from.
 * @param hour the UTC hour the night ends at. Defaults to the night shift's own, and the keepers'
 *   overnight schedule passes its own.
 */
export function latestHandoverBefore(now = new Date(), hour = HANDOVER_HOUR_UTC) {
  const at = new Date(now);
  at.setUTCHours(hour, 0, 0, 0);
  if (at.getTime() > new Date(now).getTime()) at.setUTCDate(at.getUTCDate() - 1);
  return at.toISOString();
}

/**
 * Create the project's schedule file, anchored at the last handover that has passed, so the first
 * tick reports `not_due` and no past night is run. Refuses to overwrite an existing file, so it
 * never resets a running job.
 */
export function initSchedule(projectDir, { now = new Date() } = {}) {
  ensureStateDir(projectDir);
  const path = join(projectDir, SCHEDULE_FILE);
  if (existsSync(path)) throw new Error(`${SCHEDULE_FILE} already exists; it is not overwritten`);
  const schedule = {
    scheduleId: "nightshift-handover",
    taskId: "handover",
    cadence: "daily",
    lastRunAt: latestHandoverBefore(now)
  };
  writeSchedule(projectDir, schedule);
  return schedule;
}

/**
 * The controller the night's runs are queued in and dispatched from.
 *
 * `FileDurableRunStore` is what makes a queued night survive a restart: an in-memory store would
 * lose it. Both the queueing side and the draining side build the controller through this function,
 * so they share one store, one tool registry and one provider.
 */
export function createNightController(projectDir, { model = createModel(), signals, bridge } = {}) {
  const stateDir = ensureStateDir(projectDir);
  const { runtime } = createTeamRuntime(stateDir, { model, signals, bridge });
  const store = new FileDurableRunStore(join(projectDir, RUN_STORE_FILE));
  const controller = new DurableRunController({ runtime, store });
  return { controller, store, model, stateDir };
}

/**
 * Plan the schedule and queue tonight's run if it is due.
 *
 * @param projectDir the project holding the schedule file and the run store.
 * @param options `now` simulates the clock (ISO-8601); leave it out in production. `force` makes the
 *   schedule due whatever its cadence says.
 * @returns the drain receipt: `counts` (queued, alreadyQueued, skipped) and one `records` entry.
 */
export async function scheduleDueRuns(projectDir, { now, force, model, signals, bridge } = {}) {
  const schedule = readSchedule(projectDir);
  const { controller, model: provider } = createNightController(projectDir, { model, signals, bridge });
  const queue = new DurableRunDueTaskScheduler({
    controller,
    // Each night's agent is told which night it is writing about: the epoch id is the time the run
    // was due, so both firings of one night name the same epoch.
    resolveRun: (plan) => ({
      agent: nightLead(provider.id),
      input: {
        input:
          "Write the NightShift handover. Facts: "
          + `night=${plan.nextEpochId}; schedule=${plan.scheduleId}; reason=${plan.dueReason}`,
        workspaceId: "nightshift",
        sessionId: plan.nextEpochId
      },
      reason: `NightShift handover for epoch ${plan.nextEpochId} (${plan.dueReason}).`
    })
  });
  return runDueOmegaDurableTaskSchedules({
    schedules: [schedule],
    queue,
    ...(now !== undefined ? { now } : {}),
    ...(force !== undefined ? { force } : {})
  });
}

/**
 * Drain the queue, then move `lastRunAt` forward.
 *
 * `runOnce` dispatches the next queued run, or returns nothing when the queue is empty, so this
 * drains at most `maxRuns` runs and stops at the first empty poll instead of polling on a timer.
 * `lastRunAt` becomes the due time of the newest run of this schedule that succeeded, which keeps
 * the schedule anchored at 02:00 however late a run finished.
 *
 * @returns `{ exitCode, runs, lastRunAt }`; `exitCode` is 2 when a drained run failed, as the
 *   reference recipe's worker exits.
 */
export async function drainQueue(projectDir, { maxRuns = 10, model, signals, bridge } = {}) {
  const { controller, model: provider } = createNightController(projectDir, { model, signals, bridge });
  const worker = new DurableRunWorker({ controller, workerId: "nightshift-worker", maxRuns });

  const runs = [];
  for (let dispatched = 0; dispatched < maxRuns; dispatched += 1) {
    const record = await worker.runOnce();
    if (record === undefined) break;
    runs.push(record);
  }

  const { scheduleId, ...rest } = readSchedule(projectDir);
  const ranUntil = runs
    .filter((record) => record.status === "succeeded" && record.metadata?.durableTaskScheduleId === scheduleId)
    .map((record) => record.metadata?.durableTaskScheduleDueState?.nextRunAt)
    .filter((dueAt) => dueAt !== undefined)
    .sort()
    .at(-1);
  if (ranUntil !== undefined && ranUntil > (rest.lastRunAt ?? "")) {
    writeSchedule(projectDir, { scheduleId, ...rest, lastRunAt: ranUntil });
  }

  return {
    exitCode: runs.some((record) => record.status === "failed") ? 2 : 0,
    runs,
    model: provider.id,
    lastRunAt: readSchedule(projectDir).lastRunAt
  };
}

/** What cron runs: queue the night, then drain it. */
export async function tick(projectDir, options = {}) {
  const due = await scheduleDueRuns(projectDir, options);
  const drained = await drainQueue(projectDir, options);
  return { due, drained };
}
