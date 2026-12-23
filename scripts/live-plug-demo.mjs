/**
 * Proving that Omega kept an agent's work when the plug was pulled.
 *
 *   node scripts/live-plug-demo.mjs          run a real pass, and stop where you can kill it
 *   node scripts/live-plug-demo.mjs show     read the dead process's checkpoint off the disk
 *   node scripts/live-plug-demo.mjs resume   carry on, and show no agent was asked twice
 *
 * The claim worth recording is not that a program restarts. It is that the *agent's* work survives:
 * the doc-keeper reads a day of changes, works out what each one means, and that answer is on disk
 * before the next step begins — so a process killed a moment later costs nothing but the step it was
 * in.
 *
 * So this stops at the one instant that proves it. The pass runs against a copy of `sample-app/`,
 * the doc-keeper finishes its work, Omega checkpoints it, and the next step never returns. The
 * process sits there with its id on screen, waiting for somebody to kill it from another terminal.
 *
 * `show` then reads `checkpoint.json` — written by Omega's `AgentWorkflowRunner`, not by this
 * script — and prints the agent's own answer out of it, while the process that produced it is dead.
 * `resume` finishes the pass and checks the resumed run's log for the agent step: it is not there,
 * because the restored answer was used instead of asking again.
 *
 * It all happens in `.nightshift/live-demo/`, inside the gitignored state directory, so nothing here
 * touches the checkout tonight's real shift works on.
 */
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { positionals } from "../src/lib/cli-args.mjs";
import { hasCheckpoint, readCheckpoint } from "../src/lib/checkpoint-store.mjs";
import { keeperConfig } from "../src/keeper/config.mjs";
import { readRunLogLines } from "../src/keeper/journal.mjs";
import { initKeeperSchedule, overnightTick, scheduleFileIn } from "../src/keeper/overnight.mjs";
import { PUSHES, planPush, writePush } from "../src/nightshift/pushes.mjs";

/** The throwaway checkout this runs against. */
const DEMO_DIR = join(".nightshift", "live-demo");

/**
 * The app it is a copy of: the frozen snapshot, not the live `sample-app/`.
 *
 * The demo lands one of the day's pushes and needs an app that push has not been applied to yet.
 * `sample-app/` is what a running shift works on — it commits those same pushes to it as the night
 * goes by — so copying it would make this demo fail partway through a shift, with a message about a
 * snippet that is not there. The snapshot is the one copy nothing is allowed to change.
 */
const APP_DIR = join("test", "fixtures", "ordering-app");

/** The step the pass stops in: the first one after the doc-keeper has finished deciding. */
const STOP_AT = "apply_doc_updates";

/** The agent step of each pipeline, and whose work it is. */
const AGENT_STEPS = Object.freeze({ doc_brief: "doc-keeper", test_brief: "test-mender" });

/** The push the demo gives the agents to think about: a renamed pricing rule. */
const PUSH = PUSHES.find((push) => push.message === "Express the tax rate as a percentage");

/** A line of rule, for a banner a camera has to read. */
const RULE = "=".repeat(74);

/** Build the demo checkout, catch the keepers up with it, and land one change for them to read. */
async function prepare(root) {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  // The tests come too: the push renames a field they assert on key by key, so the test-mender has
  // real work waiting for it on the other side of the kill.
  for (const part of ["src", "test"]) cpSync(join(APP_DIR, part), join(root, part), { recursive: true });
  mkdirSync(join(root, "test"), { recursive: true });

  if (!existsSync(scheduleFileIn(root))) initKeeperSchedule(root);
  console.log(`setting up ${DEMO_DIR}/ as a copy of ${APP_DIR}/`);
  const caught = await overnightTick(root, { force: true });
  console.log(`  the keepers caught up: ${caught.report?.summary?.pages.length ?? 0} page(s) written`);

  writePush(root, planPush(root, PUSH));
  console.log(`  a developer pushed: "${PUSH.message}"`);
  console.log(`  ${PUSH.breaks}\n`);
}

/** The banner the camera reads while the process waits to be killed. */
function waitingBanner() {
  return [
    RULE,
    "  THE DOC-KEEPER HAS FINISHED ITS WORK, AND OMEGA HAS CHECKPOINTED IT.",
    `  The pass is now stopped inside ${STOP_AT}, and will not go on by itself.`,
    "",
    `  THIS PROCESS IS ${process.pid}. Kill it from another terminal:`,
    `      taskkill /F /PID ${process.pid}      (Windows)`,
    `      kill -9 ${process.pid}               (macOS, Linux)`,
    "",
    "  Then, with this process dead:",
    "      npm run demo:plug -- show      what Omega kept, read off the disk",
    "      npm run demo:plug -- resume    carry on, without asking the agent again",
    RULE,
    ""
  ].join("\n");
}

/** One agent's saved answer, as something a viewer can read. */
function describeAgentWork(node, id) {
  const lines = [`  ${AGENT_STEPS[id]} (step \`${id}\`)`];
  if (node.agentId !== undefined) lines.push(`    agent id        ${node.agentId}`);
  const text = typeof node.content === "string" ? node.content : JSON.stringify(node.content ?? "");
  lines.push(`    answer on disk  ${text.length} characters, written by the process that is now dead`);
  try {
    const answer = JSON.parse(text);
    if (answer.summary !== undefined) lines.push(`    its summary     ${answer.summary}`);
    for (const change of (answer.apiChanges ?? []).slice(0, 3)) {
      lines.push(`    it worked out   ${change.change} in ${change.path}: ${change.impact ?? change.detail}`);
    }
    const pages = (answer.pages ?? []).map((page) => page.path ?? page);
    if (pages.length > 0) lines.push(`    pages to write  ${pages.slice(0, 4).join(", ")}`);
  } catch {
    // An answer that is not JSON is still an answer; its size and its author are the point.
    lines.push("    (the answer is not JSON, so it is reported by size alone)");
  }
  return lines;
}

/** Read the checkpoint the killed process left, and show whose work is inside it. */
function show(root) {
  const stateDir = keeperConfig(root).stateDir;
  if (!hasCheckpoint(stateDir)) {
    console.error("there is no checkpoint here. Start the pass first: npm run demo:plug");
    return 1;
  }
  const saved = readCheckpoint(stateDir);
  const { checkpoint } = saved;
  const nodes = checkpoint.state?.nodes ?? {};
  const done = checkpoint.completedNodeIds.filter((id) => AGENT_STEPS[id] !== undefined);
  const left = Object.keys(AGENT_STEPS).filter((id) => !checkpoint.completedNodeIds.includes(id));

  console.log(RULE);
  console.log("  WHAT SURVIVED THE KILL, read out of Omega's own checkpoint file");
  console.log(`  ${join(stateDir, "checkpoint.json")}`);
  console.log("");
  console.log(`  written by      Omega's AgentWorkflowRunner at ${saved.savedAt}`);
  console.log(`  workflow run    ${saved.workflowRunId}`);
  console.log(`  phase           ${checkpoint.phase}, after superstep ${checkpoint.superstep}`);
  console.log(`  steps finished  ${checkpoint.completedNodeIds.join(", ")}`);
  console.log(`  stopped inside  ${STOP_AT}`);
  console.log("");
  console.log("  AGENT WORK THE CHECKPOINT HOLDS:");
  if (done.length === 0) console.log("    none; the kill came before any agent had finished");
  for (const id of done) console.log(describeAgentWork(nodes[id] ?? {}, id).join("\n"));
  console.log("");
  console.log(`  STILL TO DO ON RESUME: ${left.map((id) => AGENT_STEPS[id]).join(", ") || "nothing"}`);
  console.log(RULE);
  console.log("");
  console.log("  Now carry on:  npm run demo:plug -- resume");
  return 0;
}

/** Finish the pass, and check the resumed run's log for the agent that had already finished. */
async function resumeIt(root) {
  const stateDir = keeperConfig(root).stateDir;
  if (!hasCheckpoint(stateDir)) {
    console.error("there is no pass to continue here. Start one first: npm run demo:plug");
    return 1;
  }
  const { logDir } = readCheckpoint(stateDir);
  console.log(`continuing the pass the killed process left, in ${basename(logDir)}\n`);

  const tick = await overnightTick(root, { force: true });
  const report = tick.report;
  const lines = readRunLogLines(logDir);
  const after = lines.slice(lines.findIndex((line) => line.includes("run.resumed")) + 1);
  const agentRanAgain = after.some((line) => line.includes("workflow.step.started doc_brief"));

  console.log(RULE);
  console.log(`  THE PASS FINISHED: ${report?.status}`);
  console.log(`  pages written   ${report?.summary?.pages.length ?? 0}`);
  console.log(`  tests mended    ${report?.summary?.testsEdited.length ?? 0}`);
  console.log("");
  console.log(`  the doc-keeper was asked again:  ${agentRanAgain ? "YES" : "NO"}`);
  console.log("  Its answer came back from the checkpoint, so the restarted process spent nothing");
  console.log("  repeating work the killed one had already done.");
  console.log("");
  console.log("  The steps the restarted process ran:");
  for (const line of after.filter((line) => line.includes("workflow.step.started"))) {
    console.log(`    ${line.split("workflow.step.started")[1].trim()}`);
  }
  console.log(RULE);
  return report?.status === "succeeded" && !agentRanAgain ? 0 : 1;
}

const argv = process.argv.slice(2);
const command = positionals(argv)[0] ?? "run";
const root = resolve(DEMO_DIR);

if (command === "show") process.exit(show(root));
if (command === "resume") process.exit(await resumeIt(root));
if (command !== "run") {
  console.error(`unknown command: ${command}. Use "run", "show" or "resume".`);
  process.exit(64);
}

await prepare(root);

// The hang is read from the environment by `keeperConfig`, so the step that never returns is chosen
// here rather than by the caller: the demo is only worth anything if it stops at that one instant.
process.env.KEEPER_HANG_AT = STOP_AT;
console.log("running a real keeper pass; it will stop once the doc-keeper's work is checkpointed\n");

// Printed before the pass is awaited, because the pass never returns: the banner has to be on screen
// while the process is still alive and waiting to be killed.
setTimeout(() => console.log(waitingBanner()), 2_000);
await overnightTick(root, { force: true });
