/**
 * Running the incident watcher, and picking a killed pass back up.
 *
 *   node src/watcher/run.mjs             one pass: resumes a pending pass, else starts a new one
 *   node src/watcher/run.mjs run . --fresh   ignore any pending pass and start from the first step
 *   node src/watcher/run.mjs resume .        continue the pending pass and nothing else
 *   node src/watcher/run.mjs status .        what is pending, what has been triaged, what awaits you
 *
 * A pass that finishes clears its checkpoint, so the next one starts fresh. A pass that is killed or
 * fails leaves it, and the next pass continues from the step it died in — which is why `run` resumes
 * by default rather than starting again.
 *
 * The runtime is built in one place for both the first run and a resume: a resume needs a runtime
 * holding the same tools and the same models, because a checkpoint stores data, not code.
 */
import { mkdirSync } from "node:fs";
import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry } from "@future-agi/omega-core";
import { clearCheckpoints, createCheckpointSaver, hasCheckpoint, readCheckpoint } from "../lib/checkpoint-store.mjs";
import { isMain } from "../lib/jsonl.mjs";
import { createModel, modelLabel } from "../model.mjs";
import { gitRevision } from "../keeper/changes.mjs";
import { loadKeeperEnv } from "../keeper/config.mjs";
import { openRunLog } from "../keeper/journal.mjs";
import { displayPath } from "../keeper/paths.mjs";
import { watcherRoster } from "./agents.mjs";
import { watcherConfig } from "./config.mjs";
import { INCIDENT_STATUS, listIncidents } from "./incidents.mjs";
import { collectSignals, readSeen } from "./signals.mjs";
import { createWatcherTools } from "./tools.mjs";
import { watcherWorkflow } from "./workflow.mjs";

/** The statuses one pass reports. */
export const WATCHER_STATUS = Object.freeze({
  quiet: "no_signals",
  succeeded: "succeeded",
  failed: "failed",
  waiting: "waiting"
});

/** Prepare the directories a pass writes to, and read the configuration. */
function prepare(projectDir, overrides) {
  loadKeeperEnv(projectDir);
  const config = watcherConfig(projectDir, overrides);
  for (const dir of [config.stateDir, config.runsDir, config.incidentsDir]) mkdirSync(dir, { recursive: true });
  return config;
}

/**
 * Build the watcher runner.
 *
 * The runner's `onEvent` writes the checkpoint before the next step starts and appends the step to
 * this pass's log; the saver awaits nothing else, so by the time a step begins, both its
 * predecessor's checkpoint and its predecessor's log line are on disk.
 */
export function createWatcherRunner(config, { log, context, model = createModel() } = {}) {
  mkdirSync(config.stateDir, { recursive: true });
  const tools = new ToolRegistry({ validateInput: true });
  for (const definition of createWatcherTools(config, { log, context })) tools.register(definition);

  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model) });
  const runner = new AgentWorkflowRunner({
    runtime,
    agents: watcherRoster(model.id),
    onEvent: createCheckpointSaver(config.stateDir, {
      extra: { logDir: log.dir, startedAt: context.at },
      onSaved: log.recordEvent
    })
  });
  return { runner, model, runtime };
}

/** What one pass produced, read back from its steps. */
function summarize(run) {
  const output = (id) => run.steps.find((step) => step.nodeId === id)?.output?.content;
  const scan = output("scan_logs") ?? {};
  const verdict = output("await_approval") ?? {};
  const check = output("check_fix") ?? {};
  return {
    signals: scan.count ?? 0,
    incidentId: verdict.incidentId,
    incidentDir: verdict.dir,
    severity: verdict.severity,
    status: verdict.status,
    check: check.status,
    checkErrors: check.errors ?? 0,
    staged: verdict.staged ?? [],
    written: verdict.written ?? false
  };
}

/** Close out a pass: log it, and keep the checkpoint only while there is something to resume. */
function finish(config, { log, run }) {
  const resumable = run.status !== "succeeded";
  log.record("run.finished", undefined, {
    status: run.status,
    steps: run.steps.length,
    ...(run.error === undefined ? {} : { error: run.error })
  });
  if (!resumable) clearCheckpoints(config.stateDir);
  return {
    status: run.status === "succeeded" ? WATCHER_STATUS.succeeded : run.status,
    logDir: log.dir,
    resumable,
    run,
    summary: summarize(run)
  };
}

/** Continue the pass whose checkpoint is on disk, in the log folder it was already writing to. */
export async function resumeWatcher(projectDir = ".", { model = createModel(), overrides } = {}) {
  const config = prepare(projectDir, overrides);
  const saved = readCheckpoint(config.stateDir);
  const log = openRunLog(config.runsDir, { dir: saved.logDir });
  log.record("run.resumed", undefined, {
    from: saved.checkpoint.phase,
    superstep: saved.checkpoint.superstep,
    next: saved.checkpoint.nextNodeIds
  });
  const { runner } = createWatcherRunner(config, {
    log,
    context: { at: saved.startedAt, commit: gitRevision(config.root)?.commit },
    model
  });
  const run = await runner.resume(
    watcherWorkflow(model.id),
    { input: saved.checkpoint.state.input },
    { checkpoint: saved.checkpoint }
  );
  return finish(config, { log, run });
}

/**
 * One watcher pass.
 *
 * @param projectDir the checkout whose logs are watched.
 * @param options `model` to reuse a provider, `overrides` to pin configuration, `runId` to name the
 *   log folder after the night it is for, and `fresh` to ignore a pending pass.
 * @returns the pass report: its status, its log folder, and the incident it raised.
 */
export async function watcherRun(
  projectDir = ".",
  { model = createModel(), overrides, fresh = false, runId = "watcher" } = {}
) {
  const config = prepare(projectDir, overrides);
  if (!fresh && hasCheckpoint(config.stateDir)) return resumeWatcher(projectDir, { model, overrides });
  if (fresh) clearCheckpoints(config.stateDir);

  const revision = gitRevision(config.root);
  const found = collectSignals(config);
  const log = openRunLog(config.runsDir, { runId });
  log.record("run.started", undefined, {
    root: config.root,
    signals: found.signals.length,
    model: modelLabel(),
    apply: config.apply,
    ...(revision === undefined ? {} : { commit: revision.commit, branch: revision.branch })
  });
  if (found.signals.length === 0) {
    log.record("run.finished", undefined, { status: WATCHER_STATUS.quiet, steps: 0 });
    return { status: WATCHER_STATUS.quiet, logDir: log.dir, resumable: false, summary: undefined };
  }

  const { runner } = createWatcherRunner(config, {
    log,
    context: { at: new Date().toISOString(), commit: revision?.commit },
    model
  });
  const run = await runner.run(watcherWorkflow(model.id), {
    input: { startedAt: new Date().toISOString(), root: config.root, commit: revision?.commit ?? null }
  });
  return finish(config, { log, run });
}

/** What a pass would find right now, and what is already waiting for a person. */
export function watcherStatus(projectDir = ".", { overrides } = {}) {
  const config = prepare(projectDir, overrides);
  const seen = readSeen(config.stateDir);
  const found = collectSignals(config, { seen });
  const incidents = listIncidents(config.incidentsDir);
  return {
    root: config.root,
    model: modelLabel(),
    apply: config.apply,
    triagedPasses: seen.passes ?? 0,
    knownSignals: (seen.ids ?? []).length,
    newSignals: found.signals.map((signal) => ({ id: signal.id, step: signal.step, at: signal.at })),
    pendingRun: hasCheckpoint(config.stateDir) ? readCheckpoint(config.stateDir).checkpoint.nextNodeIds : [],
    awaitingApproval: incidents
      .filter((item) => item.review.status === INCIDENT_STATUS.awaitingApproval)
      .map((item) => ({
        incidentId: item.review.incidentId,
        severity: item.review.severity,
        check: item.review.check?.status,
        dir: displayPath(config.root, item.dir)
      }))
  };
}

/** Print one pass report. */
function printReport(report) {
  console.log(`status: ${report.status} (log: ${report.logDir})`);
  if (report.summary === undefined) {
    console.log("no new failure in the night's logs; the watcher had nothing to report.");
    return;
  }
  const { summary } = report;
  console.log(`signals triaged: ${summary.signals}`);
  console.log(`incident: ${summary.incidentId} (${summary.severity}) in ${summary.incidentDir}`);
  const errors = summary.checkErrors > 0 ? ` (${summary.checkErrors} error(s))` : "";
  console.log(`sonar check of the draft: ${summary.check}${errors}`);
  console.log(`staged for approval: ${summary.staged.join(", ") || "nothing"}`);
  if (!summary.written) console.log("WATCHER_APPLY is off: nothing above was written.");
  else console.log(`approve it with: npm run watcher:approve -- ${summary.incidentId}`);
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const positional = args.filter((arg) => !arg.startsWith("-"));
  const command = positional[0] ?? "run";
  const projectDir = positional[1] ?? ".";
  if (command === "status") {
    console.log(JSON.stringify(watcherStatus(projectDir), null, 2));
  } else {
    const report =
      command === "resume"
        ? await resumeWatcher(projectDir)
        : await watcherRun(projectDir, { fresh: args.includes("--fresh") });
    printReport(report);
    process.exit(report.status === WATCHER_STATUS.failed ? 2 : 0);
  }
}
