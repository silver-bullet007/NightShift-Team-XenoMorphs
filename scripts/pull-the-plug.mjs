/**
 * The pull-the-plug drill: kill a pass in the middle of a step, start it again, prove it continued.
 *
 *   node scripts/pull-the-plug.mjs            drill the keepers
 *   node scripts/pull-the-plug.mjs watcher    drill the incident watcher
 *
 * It is a real drill, not a simulation of one. A child process runs the actual pipeline against a
 * scratch checkout, the step named by `KEEPER_HANG_AT` (or `WATCHER_HANG_AT`) never returns, and the
 * drill waits until the checkpoint on disk says the pass has reached that step — then sends SIGKILL,
 * which no handler of ours can intercept. The second process is started with the hang removed and
 * resumes from that checkpoint.
 *
 * What it prints is the evidence a reviewer asks for: the step the pass died in, the steps the
 * checkpoint had already completed, and the fact that the resumed process appended to the *same*
 * run folder and finished the remaining steps.
 */
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkpointFileIn, hasCheckpoint, readCheckpoint } from "../src/lib/checkpoint-store.mjs";
import { readRunLogLines } from "../src/keeper/journal.mjs";

/** The scratch checkout the drill runs against, inside the gitignored state directory. */
const DRILL_DIR = join(".nightshift", "drill");

/** How long the drill waits for the pass to reach the hanging step. */
const REACH_TIMEOUT_MS = 60_000;

/** How often it looks at the checkpoint while waiting. */
const POLL_MS = 150;

/**
 * The two pipelines the drill can pull the plug on.
 *
 * `agents` names the agent steps of each pipeline, so the drill can say plainly whose work the
 * checkpoint was holding when the plug came out. That matters: the question a reviewer asks is not
 * whether a program restarts, but whether the *agents'* work survives — and a step id like
 * `doc_brief` does not say "the doc-keeper had already decided the pages" unless something says so.
 */
const TARGETS = Object.freeze({
  keeper: {
    script: join("src", "keeper", "run.mjs"),
    hangVariable: "KEEPER_HANG_AT",
    hangAt: "apply_doc_updates",
    stateDir: join(".nightshift", "keeper"),
    agents: { doc_brief: "doc-keeper", test_brief: "test-mender" }
  },
  watcher: {
    script: join("src", "watcher", "run.mjs"),
    hangVariable: "WATCHER_HANG_AT",
    hangAt: "stage_fix",
    stateDir: join(".nightshift", "watcher"),
    agents: { triage_brief: "incident-analyst", fix_brief: "fix-drafter" }
  }
});

/** A module for the keepers to document, so the scratch checkout has real work in it. */
const SAMPLE_MODULE = `/**
 * A sample module the drill gives the keepers to document.
 */
export function area({ width, height }) {
  return width * height;
}
`;

/** A failing step log, so the watcher has a real incident to triage. */
const SAMPLE_FAILURE = JSON.stringify({
  at: new Date().toISOString(),
  kind: "workflow.step.failed",
  step: "apply_doc_updates",
  data: { status: "failed", attempt: 1, error: { message: "drill: the step the plug was pulled on" } }
});

/** Build the scratch checkout from scratch, so one drill never inherits another's state. */
function prepareDrill(root) {
  rmSync(root, { recursive: true, force: true });
  for (const dir of ["src", "test", join("runs", "20260101T020000Z__drill")]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  writeFileSync(join(root, "src", "area.mjs"), SAMPLE_MODULE);
  writeFileSync(join(root, "runs", "20260101T020000Z__drill", "steps.jsonl"), `${SAMPLE_FAILURE}\n`);
}

/** Start one pass as a child process, with the drill's environment. */
function startPass(target, root, { hang }) {
  return spawn(process.execPath, [target.script, "run", root], {
    env: {
      ...process.env,
      KEEPER_TARGET_DIR: root,
      ...(hang ? { [target.hangVariable]: target.hangAt } : {})
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
}

/** Wait until the checkpoint on disk says the pass has reached the step that never returns. */
async function waitForStep(stateDir, step) {
  const deadline = Date.now() + REACH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (hasCheckpoint(stateDir)) {
      const { checkpoint } = readCheckpoint(stateDir);
      if (checkpoint.nextNodeIds.includes(step) || checkpoint.scheduledNodeIds?.includes(step)) return checkpoint;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`the pass never reached ${step}; checkpoint: ${checkpointFileIn(stateDir)}`);
}

/** Run a pass to completion and collect what it printed. */
function finishPass(child) {
  return new Promise((resolve) => {
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("close", (code) => resolve({ code, output }));
  });
}

/** The drill, start to finish. */
async function drill(name) {
  const target = TARGETS[name];
  if (target === undefined) throw new Error(`unknown target: ${name}. Use "keeper" or "watcher".`);
  const root = join(process.cwd(), DRILL_DIR, name);
  prepareDrill(root);
  const stateDir = join(root, target.stateDir);

  console.log(`drill: ${name} pipeline in ${DRILL_DIR}/${name}, hanging at ${target.hangAt}`);
  const first = startPass(target, root, { hang: true });
  const checkpoint = await waitForStep(stateDir, target.hangAt);
  const { logDir } = readCheckpoint(stateDir);

  console.log(`reached ${target.hangAt}: completed [${checkpoint.completedNodeIds.join(", ")}]`);
  const named = (ids) => ids.map((id) => `${target.agents[id]} (${id})`).join(", ");
  const ran = named(checkpoint.completedNodeIds.filter((id) => target.agents[id] !== undefined));
  const left = named(Object.keys(target.agents).filter((id) => !checkpoint.completedNodeIds.includes(id)));
  console.log(`  agent work the checkpoint holds: ${ran === "" ? "none yet" : ran}`);
  console.log(`  agent work the restart must still do: ${left === "" ? "none; every agent had finished" : left}`);
  console.log(`pulling the plug (SIGKILL ${first.pid}) \u2014 no handler, no cleanup, no flush`);
  first.kill("SIGKILL");
  const killed = await finishPass(first);
  const how = killed.code === null ? "a signal" : `code ${killed.code}`;
  console.log(`first process exited with ${how}`);

  const before = readCheckpoint(stateDir).checkpoint;
  console.log(`checkpoint on disk: phase=${before.phase} superstep=${before.superstep} next=[${before.nextNodeIds.join(", ")}]`);

  console.log("starting it again, with the hang removed");
  const second = await finishPass(startPass(target, root, { hang: false }));
  console.log(second.output.trim());

  const resumedSameLog = !hasCheckpoint(stateDir);
  const lines = readRunLogLines(logDir);
  const resumedLine = lines.find((line) => line.includes("run.resumed"));
  console.log("--- the one run folder, before and after the kill ---");
  for (const line of lines) console.log(line);

  const verdict = second.code === 0 && resumedLine !== undefined && resumedSameLog;
  console.log(
    verdict
      ? `PASS: the restarted process continued ${logDir} from ${before.nextNodeIds.join(", ") || before.phase} and finished.`
      : "FAIL: the restarted process did not continue the killed pass; read the log above."
  );
  return verdict ? 0 : 1;
}

process.exit(await drill(process.argv[2] ?? "keeper"));
