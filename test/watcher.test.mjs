/**
 * What the overnight incident watcher must prove: it reads the night's failures out of the logs the
 * agents themselves wrote, raises each one once, drafts a fix without touching the repository, runs
 * Sonar's rules over that draft, and leaves it for a person — who can take it or leave it.
 *
 * Runs with no API key and no network.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { approve, listForReview, reject } from "../src/watcher/approve.mjs";
import { watcherConfig } from "../src/watcher/config.mjs";
import { INCIDENT_STATUS, listIncidents } from "../src/watcher/incidents.mjs";
import { WATCHER_STATUS, resumeWatcher, watcherRun, watcherStatus } from "../src/watcher/run.mjs";
import { CHECK_STATUS, checkDraft } from "../src/watcher/sonar-check.mjs";

/** The step the night failed in, which is also a name the source mentions. */
const FAILED_STEP = "apply_doc_updates";

/** The error the night recorded. */
const FAILURE = "ENOENT: no such file or directory, open docs/modules/widget.md";

/** The run folder of the night that failed. */
const NIGHT = join("runs", "20261221T020000Z__night-2026-12-21");

/** A source file that mentions the failing step, so the analyst has a suspect to name. */
const SUSPECT = join("src", "docs-writer.mjs");

const SUSPECT_SOURCE = `/**
 * Writes the documentation pages a keeper pass decided on.
 */
export function ${FAILED_STEP}(pages) {
  return pages.length;
}
`;

/** One failed step and the failed pass that followed it, as a pass writes them. */
const stepLog = () =>
  [
    JSON.stringify({
      at: "2026-12-21T02:05:00.000Z",
      kind: "workflow.step.failed",
      step: FAILED_STEP,
      data: { status: "failed", attempt: 2, error: { message: FAILURE } }
    }),
    JSON.stringify({
      at: "2026-12-21T02:05:01.000Z",
      kind: "run.finished",
      data: { status: "failed", steps: 4, error: "the pass stopped" }
    })
  ].join("\n");

/** A checkout whose last night failed, with a lint configuration for the check to resolve. */
function createProject() {
  const dir = mkdtempSync(join(tmpdir(), "watcher-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  mkdirSync(join(dir, NIGHT), { recursive: true });
  writeFileSync(join(dir, SUSPECT), SUSPECT_SOURCE);
  writeFileSync(join(dir, NIGHT, "steps.jsonl"), `${stepLog()}\n`);
  writeFileSync(join(dir, "eslint.config.mjs"), 'export default [{ files: ["**/*.mjs"], rules: {} }];\n');
  return dir;
}

/** The one incident a pass raised. */
const onlyIncident = (dir) => {
  const incidents = listIncidents(watcherConfig(dir).incidentsDir);
  assert.equal(incidents.length, 1, "exactly one incident per failure");
  return incidents[0];
};

describe("a night with a failure in its log", () => {
  let dir;
  let first;
  let second;
  let status;

  before(async () => {
    dir = createProject();
    first = await watcherRun(dir);
    second = await watcherRun(dir);
    status = watcherStatus(dir);
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("triages the failure and leaves an incident behind", () => {
    assert.equal(first.status, WATCHER_STATUS.succeeded);
    assert.equal(first.summary.signals, 1, "the step failure and the failed pass are one incident");
    assert.equal(first.summary.severity, "medium");
  });

  it("writes a note a person can read", () => {
    const { dir: folder } = onlyIncident(dir);
    const note = readFileSync(join(folder, "note.md"), "utf8");
    assert.match(note, /# .*apply_doc_updates/);
    assert.match(note, new RegExp(FAILURE.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(note, /## Suspect files/);
    assert.match(note, /docs-writer\.mjs/, "the file that mentions the failing step is named");
  });

  it("stages a fix for approval, checked by Sonar's rules", () => {
    const { review } = onlyIncident(dir);
    assert.equal(review.status, INCIDENT_STATUS.awaitingApproval);
    assert.equal(review.check.status, CHECK_STATUS.passed);
    assert.equal(review.check.errors, 0);
    assert.equal(review.staged.length, 1);
    assert.match(review.staged[0].path, /^test\/incidents\//);
  });

  it("changes nothing in the repository while it waits", () => {
    const { review } = onlyIncident(dir);
    for (const file of review.staged) {
      assert.equal(existsSync(join(dir, file.path)), false, `${file.path} is staged, not applied`);
    }
    assert.equal(readFileSync(join(dir, SUSPECT), "utf8"), SUSPECT_SOURCE, "the suspect file is untouched");
  });

  it("reports the same failure only once", () => {
    assert.equal(second.status, WATCHER_STATUS.quiet);
    assert.equal(second.summary, undefined);
    assert.deepEqual(status.newSignals, []);
    assert.equal(status.knownSignals, 1);
  });

  it("tells the morning what is waiting for it", () => {
    assert.equal(status.awaitingApproval.length, 1);
    assert.equal(status.awaitingApproval[0].check, CHECK_STATUS.passed);
  });
});

describe("the morning review", () => {
  let dir;
  let incidentId;
  let staged;

  before(async () => {
    dir = createProject();
    await watcherRun(dir);
    const { review } = onlyIncident(dir);
    incidentId = review.incidentId;
    staged = review.staged[0].path;
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("lists the incident with its verdict", () => {
    const listed = listForReview(dir);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].status, INCIDENT_STATUS.awaitingApproval);
    assert.deepEqual(listed[0].staged, [staged]);
  });

  it("applies the staged files when the fix is approved", () => {
    const result = approve(dir, incidentId, { by: "a person" });
    assert.deepEqual(result.applied, [staged]);
    assert.equal(existsSync(join(dir, staged)), true, "the approved file is in the tree now");
    assert.equal(onlyIncident(dir).review.status, INCIDENT_STATUS.approved);
  });

  it("refuses to approve the same incident twice", () => {
    assert.throws(() => approve(dir, incidentId), /already approved/);
  });
});

describe("a pass the night left unfinished", () => {
  let dir;
  let failed;
  let resumed;

  before(async () => {
    dir = createProject();
    // The pass dies after the note is written and before the draft is staged, exactly where a killed
    // process would leave it: the note on disk, the proposal not yet made.
    failed = await watcherRun(dir, { overrides: { failAt: "stage_fix" } });
    resumed = await resumeWatcher(dir);
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps the checkpoint the failure left", () => {
    assert.equal(failed.status, WATCHER_STATUS.failed);
    assert.equal(failed.resumable, true);
  });

  it("continues the same pass, in the same log folder", () => {
    assert.equal(resumed.status, WATCHER_STATUS.succeeded);
    assert.equal(resumed.logDir, failed.logDir, "one night, one run folder");
    const log = readFileSync(join(resumed.logDir, "run.log"), "utf8");
    // A checkpoint taken at a failure names no next step: a resume re-runs whatever started and did
    // not finish, which is the step the failure was in.
    assert.match(log, /run\.resumed from=failed/);
    assert.equal(log.split("workflow.step.started stage_fix").length - 1, 2, "stage_fix ran again");
  });

  it("finishes the work the failure interrupted", () => {
    const { review } = onlyIncident(dir);
    assert.equal(review.status, INCIDENT_STATUS.awaitingApproval);
    assert.equal(review.staged.length, 1);
    assert.equal(watcherStatus(dir).pendingRun.length, 0, "nothing is left pending");
  });
});

describe("Sonar's rules, run on a draft before anybody is asked to approve it", () => {
  const root = process.cwd();
  const target = join(root, "src", "drafted-by-an-agent.mjs");

  it("passes a clean draft", async () => {
    const text = "/** A drafted module. */\nexport const twice = (value) => value * 2;\n";
    const result = await checkDraft({ root, files: [{ path: "src/drafted-by-an-agent.mjs", target, text }] });
    assert.equal(result.status, CHECK_STATUS.passed);
    assert.equal(result.errors, 0);
  });

  it("fails a draft the project's own gate would reject", async () => {
    const text = "export function broken( {\n";
    const result = await checkDraft({ root, files: [{ path: "src/drafted-by-an-agent.mjs", target, text }] });
    assert.equal(result.status, CHECK_STATUS.failed);
    assert.ok(result.errors > 0, "the problem is reported, not swallowed");
    assert.equal(result.problems[0].path, "src/drafted-by-an-agent.mjs");
  });

  it("says plainly when there was no code to check", async () => {
    const result = await checkDraft({ root, files: [] });
    assert.equal(result.status, CHECK_STATUS.noCode);
  });
});

describe("a fix nobody wanted", () => {
  let dir;

  before(async () => {
    dir = createProject();
    await watcherRun(dir);
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("stays a record, and changes nothing", () => {
    const { review } = onlyIncident(dir);
    const result = reject(dir, review.incidentId, { reason: "the cause is elsewhere" });
    assert.equal(result.incidentId, review.incidentId);
    const after = onlyIncident(dir).review;
    assert.equal(after.status, INCIDENT_STATUS.rejected);
    assert.equal(after.rejectedReason, "the cause is elsewhere");
    assert.equal(existsSync(join(dir, review.staged[0].path)), false);
  });
});
