/**
 * Crash-safe run driver: run the night-incident workflow in a child process, kill that child with
 * SIGKILL while the bridge call is in flight, then resume in this process from the last checkpoint
 * that reached the disk.
 *
 * Run it:  node src/crash-safe/run.mjs [runDir]
 *
 * Follows `examples/cookbook/39-crash-safe-workflow` of github.com/future-agi/omega.
 */
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isMain } from "../lib/jsonl.mjs";
import { modelLabel } from "../model.mjs";
import { readEffects } from "../tools.mjs";
import { createRunner, readCheckpointHistory, readSavedCheckpoint } from "./checkpoints.mjs";
import { incidentInput, nightIncidentWorkflow } from "./workflow.mjs";

const HERE = fileURLToPath(import.meta.url);

/** Run the workflow once in this process. Used by the child, and on its own for a clean run. */
export async function runWorkflow(dir, { model, signals, bridge, input = incidentInput() } = {}) {
  const { runner, model: provider } = createRunner(dir, { model, signals, bridge });
  return runner.run(nightIncidentWorkflow(provider.id), { input });
}

/**
 * Run the workflow in a child process with a bridge that never answers, and kill the child with
 * SIGKILL as soon as the bridge has been called. By then three checkpoints are on disk: after the
 * input, after `collect_signals` and after `claim_incident`. The last one says
 * `next: ["open_bridge"]`, and the parent kills the child before any checkpoint records the bridge.
 */
export async function crashDuringBridge(dir) {
  const child = spawn(process.execPath, [HERE, "--child-hanging-bridge", dir], { stdio: "ignore" });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  for (const started = Date.now(); !readEffects(dir).some((entry) => entry.system === "bridge"); ) {
    if (child.exitCode !== null || Date.now() - started > 30_000) {
      throw new Error("the workflow child never reached the bridge");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  child.kill("SIGKILL");
  return exited;
}

/**
 * Load the last saved checkpoint and continue from it.
 *
 * `resume` first checks that every step and edge the checkpoint names exists in the workflow it is
 * given, then restores the step outputs from `checkpoint.state` and starts at the checkpoint's
 * `nextNodeIds`. Superstep numbers continue from the checkpoint, and the result is a new run with
 * its own id whose checkpoints start with the one it resumed from.
 */
export async function resumeFromDisk(dir, { model, signals = "up", bridge = "accepts", onEvent } = {}) {
  const { checkpoint } = readSavedCheckpoint(dir);
  const { runner, model: provider } = createRunner(dir, {
    model,
    signals,
    bridge,
    ...(onEvent ? { onEvent } : {})
  });
  return runner.resume(
    nightIncidentWorkflow(provider.id),
    { input: checkpoint.state.input },
    { checkpoint }
  );
}

/** Count how often each external system was really called in a run directory. */
export function effectCounts(dir) {
  const effects = readEffects(dir);
  const count = (system) => effects.filter((entry) => entry.system === system).length;
  return {
    watchFeed: count("watch-feed"),
    claims: count("incident-tracker"),
    bridges: count("bridge"),
    publishes: count("handover-channel")
  };
}

/** The crash and the resume, printed. */
export async function main(dir) {
  mkdirSync(dir, { recursive: true });
  const exit = await crashDuringBridge(dir);
  console.log(`crash: workflow child killed by ${exit.signal} during open_bridge`);

  const history = readCheckpointHistory(dir);
  const last = history.at(-1);
  console.log(
    `saved checkpoint: ${last.phase} at superstep ${last.superstep}, `
    + `completed [${last.completed.join(", ")}], next [${last.next.join(", ")}]`
  );

  const resumed = await resumeFromDisk(dir);
  const ranAfterResume = resumed.steps
    .filter((step) => (step.superstep ?? 0) > last.superstep)
    .map((step) => step.nodeId);
  console.log(`resumed: ${resumed.status}; ran after the resume: ${ranAfterResume.join(", ")}`);

  const counts = effectCounts(dir);
  const attempts = resumed.steps.find((step) => step.nodeId === "collect_signals")?.attempts;
  console.log(
    `collect_signals took ${attempts ?? "restored"} attempts before the crash; `
    + `watch-feed calls ${counts.watchFeed}, claims ${counts.claims}, bridges opened ${counts.bridges}`
  );
  console.log(`model: ${modelLabel()}`);
  console.log(`output: ${JSON.stringify(resumed.output)}`);
  return resumed;
}

// The child the parent kills: the same workflow with a bridge that never answers.
if (process.argv[2] === "--child-hanging-bridge") {
  await runWorkflow(process.argv[3], { signals: "flaky", bridge: "hangs" });
} else if (isMain(import.meta.url)) {
  const dir = process.argv[2] ?? ".nightshift/crash-safe-demo";
  rmSync(dir, { recursive: true, force: true });
  await main(dir);
  process.exit(0);
}
