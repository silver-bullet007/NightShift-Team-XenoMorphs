/**
 * The cron entry point.
 *
 *   node src/nightly/tick.mjs init [projectDir]        create the schedule file, anchored at the
 *                                                      last 02:00 UTC that has passed
 *   node src/nightly/tick.mjs tick [projectDir] [now]  queue tonight's run if due, then drain it
 *
 * Omega does not call this on a clock: cron, a systemd timer or your platform's scheduler does.
 * Tick every 15 minutes, so a missed 02:00 firing is picked up by the next one:
 *
 *   *\/15 * * * * cd /path/to/nightshift && node src/nightly/tick.mjs tick . >> .nightshift/tick.log 2>&1
 *
 * `now` is an ISO-8601 instant that simulates the clock; leave it out in production.
 */
import { isMain } from "../lib/jsonl.mjs";
import { modelLabel } from "../model.mjs";
import { initSchedule, readSchedule, tick } from "./schedule.mjs";

/** One tick, printed as the reference recipe prints it. */
export async function runTick(projectDir, now) {
  const { due, drained } = await tick(projectDir, { ...(now !== undefined ? { now } : {}) });
  const record = due.records[0];
  const stamp = now ?? new Date().toISOString();
  console.log(
    `${stamp} schedule: ${record.dueReason}${record.due ? "" : " (not due)"} ${record.nextEpochId} `
    + `queued=${due.counts.queued} alreadyQueued=${due.counts.alreadyQueued} skipped=${due.counts.skipped}`
  );
  const ran = drained.runs.map((run) => `${run.metadata?.durableTaskEpochId ?? run.id}:${run.status}`);
  console.log(
    drained.runs.length === 0
      ? `${stamp} drain: exit ${drained.exitCode}, nothing queued; lastRunAt ${drained.lastRunAt}`
      : `${stamp} drain: exit ${drained.exitCode}, ran ${ran.join(", ")}; lastRunAt -> ${drained.lastRunAt}`
  );
  for (const run of drained.runs) {
    if (run.output?.content !== undefined) console.log(`${stamp} handover:\n${run.output.content}`);
  }
  return { due, drained };
}

if (isMain(import.meta.url)) {
  const [command = "tick", projectDir = ".", now] = process.argv.slice(2);
  if (command === "init") {
    const schedule = initSchedule(projectDir);
    console.log(`init: ${projectDir} anchored at lastRunAt ${schedule.lastRunAt} (model ${modelLabel()})`);
    process.exit(0);
  } else if (command === "tick") {
    readSchedule(projectDir); // fail early and clearly when the project was never initialised
    const { drained } = await runTick(projectDir, now);
    process.exit(drained.exitCode);
  } else {
    console.error(`unknown command: ${command}. Use "init" or "tick".`);
    process.exit(64);
  }
}
