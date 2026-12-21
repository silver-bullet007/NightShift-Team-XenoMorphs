/**
 * The NightShift XenoMorphs team, as a module and as a CLI.
 *
 * As a module it re-exports the pieces both recipes are built from, so another process can embed the
 * team. As a CLI (`npm start`) it prints the roster, the model the next run would use, and the two
 * commands that exercise it.
 */
export { createModel, modelLabel, OFFLINE_MODEL_ID } from "./model.mjs";
export { createTeamRuntime, ensureStateDir, useTeamStoreKey, STATE_DIR } from "./runtime.mjs";
export { createTeamTools, effectsFile, readEffects } from "./tools.mjs";
export { nightLead, nightScribe, nightWatch, teamRoster, TEAM_TOOL_NAMES } from "./team.mjs";
export {
  checkpointSaver,
  createRunner,
  readCheckpointHistory,
  readSavedCheckpoint
} from "./crash-safe/checkpoints.mjs";
export { incidentInput, nightIncidentWorkflow } from "./crash-safe/workflow.mjs";
export { crashDuringBridge, effectCounts, resumeFromDisk, runWorkflow } from "./crash-safe/run.mjs";
export {
  drainQueue,
  initSchedule,
  latestHandoverBefore,
  readSchedule,
  scheduleDueRuns,
  tick,
  writeSchedule,
  HANDOVER_HOUR_UTC,
  RUN_STORE_FILE,
  SCHEDULE_FILE
} from "./nightly/schedule.mjs";

// The two keepers: the overnight documentation and unit test pass.
export { docKeeper, keeperRoster, testMender, DOC_KEEPER_ID, TEST_MENDER_ID } from "./keeper/agents.mjs";
export { keeperConfig, loadKeeperEnv, KEEPER_DEFAULTS } from "./keeper/config.mjs";
export { detectChanges, gitRevision, readBaseline } from "./keeper/changes.mjs";
export { changedNames, diffModule, summarizeModule } from "./keeper/symbols.mjs";
export { openRunLog, readRunLogLines, runStamp } from "./keeper/journal.mjs";
export { applyTestUpdates, TEST_EDIT_REFUSALS } from "./keeper/mend-tests.mjs";
export { writeDocumentation } from "./keeper/docs.mjs";
export { createKeeperRunner } from "./keeper/runner.mjs";
export { keeperWorkflow, KEEPER_STEPS, KEEPER_WORKFLOW_ID } from "./keeper/workflow.mjs";
export { keeperRun, keeperStatus, resumeKeeper, KEEPER_STATUS } from "./keeper/run.mjs";
export {
  initKeeperSchedule,
  nightHour,
  overnightStatus,
  overnightTick,
  pendingPass,
  planTonight,
  readKeeperSchedule,
  KEEPER_SCHEDULE_FILE,
  KEEPER_SCHEDULE_ID,
  TICK_OUTCOME
} from "./keeper/overnight.mjs";

import { isMain } from "./lib/jsonl.mjs";
import { modelLabel, OFFLINE_MODEL_ID } from "./model.mjs";
import { teamRoster } from "./team.mjs";
import { keeperRoster } from "./keeper/agents.mjs";

if (isMain(import.meta.url)) {
  console.log("NightShift XenoMorphs — an Omega agent team\n");
  console.log(`model: ${modelLabel()}${modelLabel() === OFFLINE_MODEL_ID ? " (keyless; set OMEGA_LIVE_MODEL for a live one)" : ""}\n`);
  const line = (member) => `  ${member.id.padEnd(13)} ${member.name} — tools: [${(member.tools ?? []).join(", ")}]`;
  console.log("the keepers (overnight documentation and unit tests):");
  for (const member of keeperRoster(modelLabel())) console.log(line(member));
  console.log("\nthe night shift (incidents and the handover digest):");
  for (const member of teamRoster(modelLabel())) console.log(line(member));
  console.log("\ncommands:");
  console.log("  npm run keeper:init                    anchor the keepers' nightly schedule");
  console.log("  npm run keeper:tick                    one cron tick: keep the day's pushes if the day is over");
  console.log("  npm run keeper:handover                hand the day over now, whatever the hour");
  console.log("  npm run keeper:status                  what tonight's pass would do");
  console.log("  npm run crash-safe                     crash the night-incident workflow and resume it");
  console.log("  node src/nightly/tick.mjs tick .       one night-shift tick: queue the digest, then drain it");
  console.log("  npm run check                          the SonarJS gate and the whole suite, keyless");
}
