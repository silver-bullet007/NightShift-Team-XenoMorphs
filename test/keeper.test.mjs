/**
 * What the two keepers must prove: that a change to a field reaches both the documentation and the
 * unit test that asserts it, that every step is logged with the time it happened, and that a process
 * killed in the middle of a pass carries on from its last saved step instead of starting again.
 *
 * Runs with no API key and no network: with no `OMEGA_LIVE_MODEL` the keepers answer through
 * `src/keeper/offline-replies.mjs`, so the whole pipeline is deterministic.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { hasCheckpoint, readCheckpoint } from "../src/lib/checkpoint-store.mjs";
import { readJsonLines } from "../src/lib/jsonl.mjs";
import { readRunLogLines, stepsFile } from "../src/keeper/journal.mjs";
import { readBaseline } from "../src/keeper/changes.mjs";
import { keeperRun, keeperStatus, resumeKeeper, KEEPER_STATUS } from "../src/keeper/run.mjs";
import { KEEPER_STEPS } from "../src/keeper/workflow.mjs";
import { moduleTitle, topLevelKeys } from "../src/keeper/symbols.mjs";

const CLI = fileURLToPath(new URL("../src/keeper/run.mjs", import.meta.url));
const WIDGET_SOURCE = "src/widget.mjs";
const WIDGET_TEST = "test/widget.test.mjs";
const KEEPER_STATE = join(".nightshift", "keeper");

/** The watched module, with the field name the test asserts on. */
const widgetModule = (colourField) => `/**
 * A widget catalogue.
 */
export const widgetTool = {
  name: "pick_widget",
  description: "Pick a widget from the catalogue.",
  inputSchema: { size: "string", ${colourField}: "string" }
};

/** One widget, as a sentence. */
export function describeWidget(size, ${colourField}) {
  return \`\${size} \${${colourField}} widget\`;
}
`;

/** The unit test that asserts the field by name, which a rename has to reach. */
const widgetTest = `import assert from "node:assert/strict";
import { test } from "node:test";
import { describeWidget, widgetTool } from "../src/widget.mjs";

test("the widget tool declares its fields", () => {
  assert.deepEqual(Object.keys(widgetTool.inputSchema), ["size", "colour"]);
});

test("a widget describes itself", () => {
  assert.equal(describeWidget("small", "red"), "small red widget");
});
`;

/** A project the keepers watch: one module and the unit test that covers it. */
function createProject() {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, WIDGET_SOURCE), widgetModule("colour"));
  writeFileSync(join(dir, WIDGET_TEST), widgetTest);
  return dir;
}

/** The step ids a run folder recorded as finished, in order. */
const finishedSteps = (entries) =>
  entries.filter((entry) => entry.kind === "workflow.step.finished").map((entry) => entry.step);

/** The machine-readable entries a run folder recorded. */
const readStepEntries = (dir) => readJsonLines(stepsFile(dir));

/**
 * Run a pass in a child process with one tool step hanging forever, and kill that process with
 * SIGKILL once the checkpoint that schedules the step is on disk. That is the state a crashed host
 * leaves behind: the steps before it are saved, the step itself never ran.
 */
async function killDuringStep(dir, step) {
  const stateDir = join(dir, KEEPER_STATE);
  const child = spawn(process.execPath, [CLI, "run", dir], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, KEEPER_HANG_AT: step, KEEPER_ENV_LOADED: "1" }
  });
  let said = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (said += chunk));
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  // The child pays a cold import of @future-agi/omega-core, which is a large package: give it time.
  for (const startedAt = Date.now(); !scheduled(stateDir, step); ) {
    if (child.exitCode !== null) throw new Error(`the keeper child exited ${child.exitCode} before ${step}: ${said}`);
    if (Date.now() - startedAt > 120_000) throw new Error(`the keeper child never reached ${step}: ${said}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const { logDir } = readCheckpoint(stateDir);
  const docsBefore = existsSync(join(dir, "docs", "modules", "widget.md"));
  child.kill("SIGKILL");
  const { signal } = await exited;
  return { signal, logDir, docsBefore };
}

/** True once the saved checkpoint says `step` is what runs next. */
function scheduled(stateDir, step) {
  return hasCheckpoint(stateDir) && readCheckpoint(stateDir).checkpoint.nextNodeIds.includes(step);
}

/** The only backup folder of a project, which a pass names after its run. */
function backupPath(dir, file) {
  const backups = join(dir, KEEPER_STATE, "backups");
  const [stamp] = readdirSync(backups).sort();
  return join(backups, stamp, file);
}

describe("a field rename reaches the docs and the unit test", () => {
  let dir;
  let first;
  let second;

  before(async () => {
    dir = createProject();
    first = await keeperRun(dir);
    writeFileSync(join(dir, WIDGET_SOURCE), widgetModule("color"));
    second = await keeperRun(dir);
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("documents both modules on the first pass", () => {
    assert.equal(first.status, KEEPER_STATUS.succeeded);
    assert.ok(existsSync(join(dir, "docs", "modules", "widget.md")));
    assert.ok(existsSync(join(dir, "docs", "README.md")));
    assert.ok(existsSync(join(dir, "docs", "onboarding.md")));
    const page = readFileSync(join(dir, "docs", "modules", "widget.md"), "utf8");
    assert.match(page, /A widget catalogue/);
    assert.match(page, /describeWidget/);
    assert.match(page, /pick_widget\.inputSchema.*colour/);
  });

  it("sees only the renamed module on the second pass", () => {
    assert.equal(second.status, KEEPER_STATUS.succeeded);
    assert.deepEqual(second.summary.changedFiles, [WIDGET_SOURCE]);
  });

  it("mends the unit test that named the old field", () => {
    const text = readFileSync(join(dir, WIDGET_TEST), "utf8");
    assert.match(text, /\["size", "color"\]/);
    assert.doesNotMatch(text, /colour/);
    assert.deepEqual(second.summary.testsEdited, [WIDGET_TEST]);
  });

  it("keeps the test it replaced, so the edit can be undone", () => {
    const saved = readFileSync(backupPath(dir, "widget.test.mjs"), "utf8");
    assert.match(saved, /colour/);
  });

  it("leaves the changed parameter list for review instead of guessing", () => {
    const reasons = second.summary.unresolved.map((item) => item.reason).join(" ");
    assert.match(reasons, /params/);
    assert.equal(second.summary.testsRejected.length, 0);
  });

  it("records the renamed field in the module's page", () => {
    const page = readFileSync(join(dir, "docs", "modules", "widget.md"), "utf8");
    assert.match(page, /fields_renamed/);
    assert.match(page, /colour -> color/);
  });

  it("counts the pass in the baseline, so the next pass starts from it", () => {
    const baseline = readBaseline(join(dir, KEEPER_STATE));
    assert.equal(baseline.runs, 2);
    assert.ok(Object.keys(baseline.files).includes(WIDGET_SOURCE));
    assert.equal(keeperStatus(dir).pending.modified.length, 0);
  });

  it("has nothing left to do on a third pass", async () => {
    const third = await keeperRun(dir);
    assert.equal(third.status, KEEPER_STATUS.noChanges);
    assert.equal(third.summary, undefined);
  });
});

describe("the symbol reader", () => {
  it("reads the keys of a field map, and is not fooled by a brace inside a string", () => {
    const block = '{ size: "string", colour: "a } brace", nested: { deep: "string" } }';
    assert.deepEqual(topLevelKeys(block), ["size", "colour", "nested"]);
  });

  it("takes a module's one-liner from its leading block comment, and nothing else", () => {
    assert.equal(moduleTitle("/**\n * A widget catalogue.\n */\nexport const a = 1;\n"), "A widget catalogue.");
    assert.equal(moduleTitle("export const a = 1;\n"), undefined);
  });
});

describe("the run log under runs/", () => {
  let dir;
  let report;

  before(async () => {
    dir = createProject();
    report = await keeperRun(dir);
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("is a folder named for the instant the pass started", () => {
    assert.match(report.logDir, /[/\\]\d{8}T\d{6}Z__keeper$/);
    assert.ok(existsSync(join(dir, "runs", "last-run.json")));
  });

  it("holds one finished entry for every step of the pipeline", () => {
    const steps = finishedSteps(readStepEntries(report.logDir));
    assert.deepEqual(steps, [...KEEPER_STEPS]);
  });

  it("timestamps every line it writes for a person to read", () => {
    const lines = readRunLogLines(report.logDir);
    assert.ok(lines.length >= KEEPER_STEPS.length);
    for (const line of lines) assert.match(line, /^\[\d{4}-\d{2}-\d{2}T[\d:.]+Z] \S+/);
    assert.match(lines[0], /run\.started/);
    assert.match(lines.at(-1), /run\.finished status=succeeded/);
  });

  it("records what each tool step did, not only that it ran", () => {
    const entries = readStepEntries(report.logDir);
    const scan = entries.find((entry) => entry.kind === "scan_changes");
    assert.equal(scan.data.added, 1);
    const docs = entries.find((entry) => entry.kind === "apply_doc_updates");
    assert.equal(docs.data.applied, true);
    assert.ok(docs.data.pages >= 3);
  });
});

describe("a pass whose process is killed", () => {
  let dir;
  let killed;
  let pending;
  let baselineBefore;
  let resumed;
  let entries;

  before(async () => {
    dir = createProject();
    killed = await killDuringStep(dir, "apply_doc_updates");
    pending = readCheckpoint(join(dir, KEEPER_STATE));
    baselineBefore = readBaseline(join(dir, KEEPER_STATE)).runs;
    resumed = await resumeKeeper(dir);
    entries = readStepEntries(resumed.logDir);
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("dies by SIGKILL with its last checkpoint on disk", () => {
    assert.equal(killed.signal, "SIGKILL");
    assert.equal(pending.checkpoint.phase, "after_superstep");
    assert.deepEqual(pending.checkpoint.nextNodeIds, ["apply_doc_updates"]);
    assert.deepEqual(pending.checkpoint.completedNodeIds, ["input", "scan_changes", "doc_brief"]);
  });

  it("leaves nothing written: the docs and the baseline wait for the pass to finish", () => {
    assert.equal(killed.docsBefore, false);
    assert.equal(baselineBefore, 0);
  });

  it("picks up at the step it died in, and finishes the pass", () => {
    assert.equal(resumed.status, KEEPER_STATUS.succeeded);
    assert.ok(existsSync(join(dir, "docs", "modules", "widget.md")));
    assert.equal(readBaseline(join(dir, KEEPER_STATE)).runs, 1);
    assert.equal(hasCheckpoint(join(dir, KEEPER_STATE)), false);
  });

  it("appends to the log of the pass it continued, instead of starting a new one", () => {
    assert.equal(resumed.logDir, killed.logDir);
    assert.equal(entries.filter((entry) => entry.kind === "run.resumed").length, 1);
  });

  it("never runs a step the killed process already finished", () => {
    const ran = finishedSteps(entries);
    assert.deepEqual(ran, [...KEEPER_STEPS]);
    for (const step of ["scan_changes", "doc_brief"]) {
      assert.equal(ran.filter((id) => id === step).length, 1, `${step} ran more than once`);
    }
  });
});
