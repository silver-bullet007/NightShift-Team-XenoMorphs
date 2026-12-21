/**
 * Running the keepers, and picking a killed run back up.
 *
 *   node src/keeper/run.mjs            one pass: resumes a pending run, else starts a new one
 *   node src/keeper/run.mjs run . --fresh   ignore any pending run and start from the first step
 *   node src/keeper/run.mjs resume .        continue the pending run and nothing else
 *   node src/keeper/run.mjs status .        what is pending, what the baseline knows, last log
 *
 * A pass that finishes clears its checkpoint, so the next one starts fresh. A pass that is killed or
 * fails leaves it, and the next pass continues from the step it died in — which is why `run` resumes
 * by default rather than starting again.
 */
import { existsSync, mkdirSync } from "node:fs";
import { basename } from "node:path";
import { clearCheckpoints, hasCheckpoint, readCheckpoint } from "../lib/checkpoint-store.mjs";
import { isMain } from "../lib/jsonl.mjs";
import { createModel, modelLabel } from "../model.mjs";
import { detectChanges, gitRevision, readBaseline } from "./changes.mjs";
import { keeperConfig, loadKeeperEnv } from "./config.mjs";
import { openRunLog } from "./journal.mjs";
import { backupDirFor, createKeeperRunner } from "./runner.mjs";
import { keeperWorkflow } from "./workflow.mjs";

/** The statuses a pass reports. */
export const KEEPER_STATUS = Object.freeze({
  noChanges: "no_changes",
  succeeded: "succeeded",
  failed: "failed",
  waiting: "waiting"
});

/** Prepare the directories a pass writes to, and read the configuration. */
function prepare(projectDir, overrides) {
  loadKeeperEnv(projectDir);
  const config = keeperConfig(projectDir, overrides);
  for (const dir of [config.stateDir, config.runsDir, config.docsDir]) mkdirSync(dir, { recursive: true });
  return config;
}

/** What one pass changed, read back from the run's steps. */
function summarize(config, run) {
  const output = (id) => run.steps.find((step) => step.nodeId === id)?.output?.content;
  const docs = output("apply_doc_updates") ?? {};
  const tests = output("apply_test_updates") ?? {};
  const scan = output("scan_changes") ?? {};
  return {
    changedFiles: [...(scan.added ?? []), ...(scan.modified ?? [])],
    removedFiles: scan.removed ?? [],
    apiChanges: (docs.apiChanges ?? []).length,
    pages: (docs.written ?? []).map((page) => page.page),
    testsEdited: (tests.applied ?? []).map((edit) => edit.path),
    testsCreated: (tests.created ?? []).map((edit) => edit.path),
    testsRejected: tests.rejected ?? [],
    unresolved: tests.unresolved ?? [],
    applied: config.apply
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
    status: run.status === "succeeded" ? KEEPER_STATUS.succeeded : run.status,
    logDir: log.dir,
    resumable,
    run,
    summary: summarize(config, run)
  };
}

/** Continue the pass whose checkpoint is on disk, in the log folder it was already writing to. */
export async function resumeKeeper(projectDir = ".", { model = createModel(), overrides } = {}) {
  const config = prepare(projectDir, overrides);
  const saved = readCheckpoint(config.stateDir);
  const log = openRunLog(config.runsDir, { dir: saved.logDir });
  log.record("run.resumed", undefined, {
    from: saved.checkpoint.phase,
    superstep: saved.checkpoint.superstep,
    next: saved.checkpoint.nextNodeIds
  });
  const { runner } = createKeeperRunner(config, {
    log,
    context: { at: saved.startedAt, commit: gitRevision(config.root)?.commit, backupDir: saved.backupDir },
    model
  });
  const run = await runner.resume(
    keeperWorkflow(model.id),
    { input: saved.checkpoint.state.input },
    { checkpoint: saved.checkpoint }
  );
  return finish(config, { log, run });
}

/**
 * One keeper pass.
 *
 * @param projectDir the checkout to keep up to date.
 * @param options `model` to reuse a provider, `overrides` to pin configuration, `runId` to name the
 *   run folder after the night it is for, and `fresh` to ignore a pending run instead of
 *   continuing it.
 * @returns the pass report: its status, its log folder, and what it changed.
 */
export async function keeperRun(projectDir = ".", { model = createModel(), overrides, fresh = false, runId = "keeper" } = {}) {
  const config = prepare(projectDir, overrides);
  if (!fresh && hasCheckpoint(config.stateDir)) return resumeKeeper(projectDir, { model, overrides });
  if (fresh) clearCheckpoints(config.stateDir);

  const baseline = readBaseline(config.stateDir);
  const revision = gitRevision(config.root);
  const changes = detectChanges({
    root: config.root,
    sourceDir: config.sourceDir,
    extensions: config.sourceExtensions,
    baseline,
    maxFiles: config.maxFiles
  });
  const log = openRunLog(config.runsDir, { runId });
  const pending = changes.added.length + changes.modified.length + changes.removed.length;
  log.record("run.started", undefined, {
    root: config.root,
    pending,
    model: modelLabel(),
    apply: config.apply,
    ...(revision === undefined ? {} : { commit: revision.commit, branch: revision.branch })
  });
  if (pending === 0) {
    log.record("run.finished", undefined, { status: KEEPER_STATUS.noChanges, steps: 0 });
    return { status: KEEPER_STATUS.noChanges, logDir: log.dir, resumable: false, summary: undefined };
  }

  const { runner } = createKeeperRunner(config, {
    log,
    context: {
      at: new Date().toISOString(),
      commit: revision?.commit,
      backupDir: backupDirFor(config.stateDir, basename(log.dir))
    },
    model
  });
  const run = await runner.run(keeperWorkflow(model.id), {
    input: { startedAt: new Date().toISOString(), root: config.root, commit: revision?.commit ?? null }
  });
  return finish(config, { log, run });
}

/** What a pass would find right now, without running one. */
export function keeperStatus(projectDir = ".", { overrides } = {}) {
  const config = prepare(projectDir, overrides);
  const baseline = readBaseline(config.stateDir);
  const changes = detectChanges({
    root: config.root,
    sourceDir: config.sourceDir,
    extensions: config.sourceExtensions,
    baseline,
    maxFiles: config.maxFiles
  });
  return {
    root: config.root,
    model: modelLabel(),
    apply: config.apply,
    baselineRuns: baseline.runs ?? 0,
    baselineSavedAt: baseline.savedAt,
    pending: { added: changes.added, modified: changes.modified, removed: changes.removed },
    pendingRun: hasCheckpoint(config.stateDir) ? readCheckpoint(config.stateDir).checkpoint.nextNodeIds : [],
    docs: existsSync(config.docsDir)
  };
}

/** Print one pass report. */
function printReport(report) {
  console.log(`status: ${report.status} (log: ${report.logDir})`);
  if (report.summary === undefined) {
    console.log("nothing changed since the last pass; the keepers had nothing to do.");
    return;
  }
  const { summary } = report;
  console.log(`changed: ${summary.changedFiles.join(", ") || "none"}`);
  console.log(`api changes: ${summary.apiChanges}`);
  console.log(`docs written: ${summary.pages.join(", ") || "none"}`);
  console.log(`tests edited: ${summary.testsEdited.join(", ") || "none"}`);
  if (summary.testsRejected.length > 0) {
    const refused = summary.testsRejected.map((item) => `${item.path} (${item.reason})`);
    console.log(`edits refused: ${refused.join("; ")}`);
  }
  if (summary.unresolved.length > 0) {
    const review = summary.unresolved.map((item) => `${item.path} — ${item.reason}`);
    console.log(`left for review: ${review.join("; ")}`);
  }
  if (!summary.applied) console.log("KEEPER_APPLY is off: nothing above was written.");
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const command = args.find((arg) => !arg.startsWith("-")) ?? "run";
  const projectDir = args.filter((arg) => !arg.startsWith("-"))[1] ?? ".";
  const fresh = args.includes("--fresh");
  if (command === "status") {
    console.log(JSON.stringify(keeperStatus(projectDir), null, 2));
  } else {
    const report = command === "resume" ? await resumeKeeper(projectDir) : await keeperRun(projectDir, { fresh });
    printReport(report);
    process.exit(report.status === KEEPER_STATUS.failed ? 2 : 0);
  }
}
