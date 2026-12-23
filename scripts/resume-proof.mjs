/**
 * The evidence that a killed run was carried on, rather than started over.
 *
 *   node scripts/resume-proof.mjs            read it out of sample-app's logs
 *   node scripts/resume-proof.mjs <dir>      read it out of another checkout's logs
 *
 * Everything here is read back out of files the shift and the agents wrote while they ran; this
 * script asserts nothing of its own. Run it after a kill and a restart and it reports what the logs
 * actually say, which is the point: a claim about durability is worth what its evidence is worth.
 *
 * There are two levels to it, and they are different claims:
 *
 *   the shift     one process was killed and another carried the same session on. The session id,
 *                 the end time and the cycle count are the evidence: a shift that had started over
 *                 would have a new id, an end time six hours from the restart, and cycle 1.
 *   the agents    a workflow pass was killed between one agent's work and the next's, and the
 *                 restarted process used the answer Omega had checkpointed instead of asking the
 *                 agent again. The pass's own run log is the evidence: it names the steps that ran
 *                 after the resume, and the agent step is not among them.
 *
 * The second only happens when the kill lands inside a pass — a cycle is seconds of work and minutes
 * of sleep, so a kill is far more likely to interrupt the sleep. This says plainly which of the two
 * the logs support rather than reporting the one as the other.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { positionals } from "../src/lib/cli-args.mjs";
import { readJsonLines } from "../src/lib/jsonl.mjs";
import { keeperConfig, loadKeeperEnv } from "../src/keeper/config.mjs";
import { stepsFile } from "../src/keeper/journal.mjs";

/** The checkout whose logs are read, unless one is named. */
const DEFAULT_TARGET = "sample-app";

/** The agent step of each pipeline, and whose work it holds. */
const AGENT_STEPS = Object.freeze({
  doc_brief: "doc-keeper",
  test_brief: "test-mender",
  triage_brief: "incident-analyst",
  fix_brief: "fix-drafter"
});

/** A line of rule, for a report somebody reads on a screen. */
const RULE = "=".repeat(74);

/** Every run folder of a `runs/` directory, oldest first. */
function runFolders(runsDir) {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({ name, dir: join(runsDir, name) }));
}

/** A shift's own log folder. */
const isSession = (folder) => folder.name.endsWith("__session");

/**
 * A workflow pass's log folder: a keeper night or a watcher pass.
 *
 * The batch runs of the watched program (`__orders`) are left out. They write the same kind of step
 * log, but they are not an Omega workflow and have no checkpoint to be resumed from.
 */
const isPass = (folder) => !isSession(folder) && !folder.name.endsWith("__orders");

/** The entries of one run folder's machine-readable log. */
const entriesOf = (dir) => (existsSync(stepsFile(dir)) ? readJsonLines(stepsFile(dir)) : []);

/** What one shift's log says about being killed and carried on. */
function shiftEvidence(dir) {
  const entries = entriesOf(dir);
  const of = (kind) => entries.filter((entry) => entry.kind === kind);
  return {
    started: of("session.started")[0],
    resumes: of("session.resumed"),
    cycles: of("session.cycle").map((entry) => Number(String(entry.step ?? "").replace("cycle-", ""))),
    finished: of("session.finished")[0]
  };
}

/** The cycle numbers either side of a resume, as the proof that counting carried on. */
function cyclesAround(shift) {
  const resume = shift.resumes[0];
  if (resume === undefined) return undefined;
  const before = Number(resume.data?.cyclesSoFar ?? 0);
  const after = shift.cycles.filter((cycle) => cycle > before);
  return { before, next: after[0], last: shift.cycles.at(-1) };
}

/** Report what one shift's log supports. */
function reportShift(shift, name) {
  const lines = [RULE, "  THE SHIFT", `  log  ${name}`, ""];
  if (shift.started === undefined) {
    lines.push("  no shift has been logged here yet.", RULE);
    return { lines, proven: false };
  }
  const start = shift.started.data ?? {};
  lines.push(`  session.started   ${shift.started.at}`);
  lines.push(`    session         ${start.session}`);
  lines.push(`    ends at         ${start.endsAt}`);
  lines.push(`    process         ${start.pid}`);

  if (shift.resumes.length === 0) {
    lines.push("", "  NOT KILLED YET: the log holds no session.resumed line.", RULE);
    return { lines, proven: false };
  }

  const counts = cyclesAround(shift);
  for (const resume of shift.resumes) {
    const data = resume.data ?? {};
    lines.push("", `  session.resumed   ${resume.at}`);
    lines.push(`    session         ${data.session}   ${data.session === start.session ? "<- THE SAME ONE" : "<- A DIFFERENT ONE"}`);
    lines.push(`    ends at         ${data.endsAt}   ${data.endsAt === start.endsAt ? "<- UNMOVED BY THE KILL" : "<- MOVED"}`);
    lines.push(`    process         ${data.pid}   ${String(data.pid) === String(start.pid) ? "<- the same process" : "<- A DIFFERENT PROCESS"}`);
    lines.push(`    cycles so far   ${data.cyclesSoFar}`);
  }
  if (counts?.next !== undefined) {
    lines.push("", `  the cycle after the kill was ${counts.next}, not 1; the last so far is ${counts.last}.`);
  }

  const sameSession = shift.resumes.every((resume) => resume.data?.session === start.session);
  const sameEnd = shift.resumes.every((resume) => resume.data?.endsAt === start.endsAt);
  const carriedOn = (counts?.next ?? 0) > 1;
  const proven = sameSession && sameEnd && carriedOn;
  lines.push("", proven
    ? "  PROVEN: one shift, one end time, and the cycle count carried on across the kill."
    : "  NOT PROVEN: read the lines above; something started over rather than carrying on.");
  lines.push(RULE);
  return { lines, proven };
}

/** What one workflow pass's log says about being resumed, or undefined when it never was. */
function passEvidence({ name, dir }) {
  const entries = entriesOf(dir);
  const at = entries.findIndex((entry) => entry.kind === "run.resumed");
  if (at === -1) return undefined;

  const before = entries.slice(0, at);
  const after = entries.slice(at);
  const finishedBefore = before
    .filter((entry) => entry.kind === "workflow.step.finished")
    .map((entry) => entry.step);
  const startedAfter = after
    .filter((entry) => entry.kind === "workflow.step.started")
    .map((entry) => entry.step);

  const agentsBefore = finishedBefore.filter((step) => AGENT_STEPS[step] !== undefined);
  return {
    name,
    resumedFrom: after[0]?.data ?? {},
    finishedBefore,
    startedAfter,
    agentsBefore,
    agentsAskedAgain: agentsBefore.filter((step) => startedAfter.includes(step)),
    finished: after.some((entry) => entry.kind === "run.finished" && entry.data?.status === "succeeded")
  };
}

/** Report what the passes' logs support. */
function reportPasses(passes) {
  const lines = [RULE, "  THE AGENTS' OWN WORK", ""];
  if (passes.length === 0) {
    lines.push("  No workflow pass in these logs was ever resumed, so the logs cannot speak to this.");
    lines.push("  A kill only interrupts a pass when it lands in the seconds a cycle spends working,");
    lines.push("  rather than the minutes it spends asleep between cycles.");
    lines.push("");
    lines.push("  To show it deliberately, in about two minutes:   npm run demo:plug");
    lines.push(RULE);
    return { lines, proven: false };
  }

  for (const pass of passes) {
    const named = (steps) => steps.map((step) => `${AGENT_STEPS[step]} (${step})`).join(", ");
    lines.push(`  ${pass.name}`);
    lines.push(`    killed inside   ${pass.resumedFrom.next ?? pass.resumedFrom.from}`);
    lines.push(`    had finished    ${pass.finishedBefore.join(", ") || "nothing"}`);
    lines.push(`    agent work kept ${named(pass.agentsBefore) || "none"}`);
    lines.push(`    ran after       ${pass.startedAfter.join(", ") || "nothing"}`);
    lines.push(`    asked again     ${named(pass.agentsAskedAgain) || "NO AGENT WAS ASKED AGAIN"}`);
    lines.push(`    pass finished   ${pass.finished ? "succeeded" : "did not finish"}`);
    lines.push("");
  }

  const kept = passes.filter((pass) => pass.agentsBefore.length > 0);
  const reasked = passes.filter((pass) => pass.agentsAskedAgain.length > 0);
  const proven = kept.length > 0 && reasked.length === 0;
  lines.push(proven
    ? "  PROVEN: an agent's work was checkpointed by Omega, survived the kill, and was used"
    + "\n  by the restarted process instead of being done a second time."
    : "  A pass was resumed, but no agent had finished before the kill, so there is no agent"
    + "\n  work to point at. npm run demo:plug kills it at the instant there is.");
  lines.push(RULE);
  return { lines, proven };
}

loadKeeperEnv(".");
const target = positionals(process.argv.slice(2))[0] ?? DEFAULT_TARGET;
const runsDir = keeperConfig(target).runsDir;
const folders = runFolders(runsDir);
const session = folders.filter(isSession).at(-1);

if (folders.length === 0) {
  console.error(`nothing has been logged in ${runsDir}; start a shift with: npm run night`);
  process.exit(1);
}

// The two levels are reported independently, because either can exist without the other: a shift
// that was never killed, or a pass killed on its own by `demo:plug` with no shift around it.
const shift = session === undefined
  ? { lines: [RULE, "  THE SHIFT", "", "  No shift has been logged here; these are one pass's logs.", RULE], proven: false }
  : reportShift(shiftEvidence(session.dir), session.name);
const passes = folders.filter(isPass).map(passEvidence).filter((pass) => pass !== undefined);
const agents = reportPasses(passes);

for (const line of shift.lines) console.log(line);
console.log("");
for (const line of agents.lines) console.log(line);
console.log("");
console.log(`  the shift carried on:      ${shift.proven ? "PROVEN by the log above" : "not shown yet"}`);
console.log(`  the agents' work survived: ${agents.proven ? "PROVEN by the log above" : "not shown yet"}`);
