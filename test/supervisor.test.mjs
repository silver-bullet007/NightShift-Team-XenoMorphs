/**
 * What the supervisor must prove: it holds the watch for the whole shift, it survives a duty cycle
 * that throws, and a process killed halfway through rejoins the *same* shift instead of starting a
 * fresh one — same session, same end time, same log folder.
 *
 * The clock is simulated, so a six-hour shift replays in milliseconds: `sleep` advances the fake
 * clock instead of waiting. Runs with no API key and no network.
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { KEEPER_SCHEDULE_FILE } from "../src/keeper/overnight.mjs";
import { exportShiftEvidence } from "../src/nightshift/evidence.mjs";
import { gatherMorning, renderMorning } from "../src/nightshift/morning-report.mjs";
import { readSession, runSession, sessionReport, sessionStatus } from "../src/nightshift/supervisor.mjs";

/** One simulated hour of shift, in the fake clock's milliseconds. */
const CYCLE_MS = 1_000;

/** A clock a test drives: sleeping moves it, so the shift runs at full speed. */
function fakeClock(startedAt) {
  let at = Date.parse(startedAt);
  return {
    now: () => at,
    sleep: async (ms) => {
      at += ms;
    }
  };
}

/** A checkout for the night shift to watch. */
function createProject() {
  const dir = mkdtempSync(join(tmpdir(), "shift-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "src", "widget.mjs"), "/** A widget. */\nexport const widget = (size) => size;\n");
  return dir;
}

/** A shift of four cycles, with the clock under the test's control. */
const shift = (dir, clock, extra = {}) =>
  runSession(dir, {
    overrides: { durationMs: 4 * CYCLE_MS, intervalMs: CYCLE_MS },
    clock: clock.now,
    sleep: clock.sleep,
    ...extra
  });

describe("a shift held to its end", () => {
  let dir;
  let result;
  let report;

  before(async () => {
    dir = createProject();
    result = await shift(dir, fakeClock("2026-12-21T20:00:00Z"));
    report = sessionReport(dir);
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("runs one duty cycle per interval until the shift is over", () => {
    assert.equal(result.completed, true);
    assert.equal(result.totalCycles, 4, "four intervals, four cycles");
    assert.equal(result.elapsedMs, 4 * CYCLE_MS);
  });

  it("creates the keepers' schedule it needs, once", () => {
    const log = readFileSync(join(result.logDir, "run.log"), "utf8");
    assert.match(log, /schedule\.created/);
    assert.equal(log.split("schedule.created").length - 1, 1);
  });

  it("writes one timestamped log that accounts for the whole shift", () => {
    assert.equal(report.cycles, 4);
    assert.equal(report.failures, 0);
    assert.equal(report.logDir, result.logDir);
    assert.ok(report.entries > result.totalCycles, "every cycle logs more than its own summary line");
  });

  it("records the shift as finished", () => {
    const session = readSession(join(dir, ".nightshift", "supervisor"));
    assert.equal(session.cycles, 4);
    assert.ok(session.finishedAt !== undefined);
    assert.equal(sessionStatus(dir, { clock: () => Date.parse(session.endsAt) + 1 }).open, false);
  });
});

describe("a shift whose process was killed halfway", () => {
  let dir;
  let clock;
  let killed;
  let restarted;

  before(async () => {
    dir = createProject();
    clock = fakeClock("2026-12-21T20:00:00Z");
    // One cycle, and then the process is gone: no shutdown, no final write of its own.
    killed = await shift(dir, clock, { maxCycles: 1 });
    restarted = await shift(dir, clock);
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("left a shift that was still open", () => {
    assert.equal(killed.completed, false);
    assert.equal(killed.totalCycles, 1);
    assert.equal(sessionStatus(dir, { clock: clock.now }).session.sessionId, killed.sessionId);
  });

  it("rejoins the same shift rather than starting another", () => {
    assert.equal(restarted.sessionId, killed.sessionId);
    assert.equal(restarted.logDir, killed.logDir, "one shift, one log folder");
    assert.equal(restarted.endsAt, killed.endsAt, "the shift still ends when it was always going to");
    assert.equal(restarted.resumes, 1);
  });

  it("counts the cycles of both processes as one shift", () => {
    const report = sessionReport(dir);
    assert.equal(report.resumes, 1);
    assert.equal(report.cycles, restarted.totalCycles);
    assert.ok(restarted.totalCycles > killed.totalCycles, "the restarted process did the rest of the work");
    assert.match(readFileSync(join(restarted.logDir, "run.log"), "utf8"), /session\.resumed/);
  });
});

describe("handing the night's log to somebody else", () => {
  let dir;
  let clock;
  let killed;
  let restarted;
  let exported;

  before(async () => {
    dir = createProject();
    clock = fakeClock("2026-12-21T20:00:00Z");
    killed = await shift(dir, clock, { maxCycles: 1 });
    restarted = await shift(dir, clock);
    exported = exportShiftEvidence(dir);
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("copies the shift out of the gitignored runs/ folder", () => {
    assert.equal(exported.sessionId, restarted.sessionId);
    assert.deepEqual(exported.files, ["report.md", "steps.jsonl"]);
    assert.equal(existsSync(join(exported.outDir, "report.md")), true);
  });

  it("copies the machine-readable timeline verbatim", () => {
    const original = readFileSync(join(restarted.logDir, "steps.jsonl"), "utf8");
    assert.equal(readFileSync(join(exported.outDir, "steps.jsonl"), "utf8"), original);
  });

  it("states the hours, the cycles and the resume, with the log under them", () => {
    const page = readFileSync(join(exported.outDir, "report.md"), "utf8");
    assert.match(page, new RegExp(`# Shift ${killed.sessionId}`));
    assert.match(page, /\| resumes after a kill \| 1 \|/);
    assert.match(page, /session\.resumed/, "the log itself is in the page, not just the count");
    assert.match(page, /ran for six hours or more \| \*\*no\*\*/, "a short test shift does not claim six hours");
  });

  it("says so when no shift has run here", () => {
    const empty = createProject();
    assert.match(exportShiftEvidence(empty).reason, /no shift/);
    rmSync(empty, { recursive: true, force: true });
  });
});

describe("a shift that makes its own work", () => {
  let dir;
  let result;
  let report;

  before(async () => {
    // The watched checkout is the frozen snapshot of the app, because the pushes are written
    // against it and its program is the one a cycle runs. Not `sample-app/` itself: the shift works
    // on that overnight, and a fixture cannot be a directory something else is allowed to change.
    dir = mkdtempSync(join(tmpdir(), "busy-shift-"));
    const app = fileURLToPath(new URL("./fixtures/ordering-app", import.meta.url));
    cpSync(join(app, "src"), join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "test"), { recursive: true });

    const clock = fakeClock("2026-12-22T22:00:00Z");
    result = await runSession(dir, {
      overrides: { durationMs: 3 * CYCLE_MS, intervalMs: CYCLE_MS, traffic: true, commit: false, pushEvery: 1 },
      clock: clock.now,
      sleep: clock.sleep
    });
    report = sessionReport(dir);
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("pushes a change of its own on every cycle it is due", () => {
    assert.equal(result.totalCycles, 3);
    assert.equal(report.pushes.length, 3, "three cycles, three commits-worth of change");
    assert.equal(report.pushes[0].message, "Add express shipping");
  });

  it("runs the watched program every cycle, and records when it comes back failing", () => {
    assert.equal(report.programRuns, 3);
    assert.ok(report.programFailures >= 1, "the rename push breaks the program while the shift watches");
  });

  it("hands the keepers their work every cycle rather than once a night", () => {
    const log = readFileSync(join(result.logDir, "run.log"), "utf8");
    assert.equal(log.split("outcome=ran").length - 1, 3, "no cycle reports not_due");
    assert.doesNotMatch(log, /outcome=not_due/);
  });

  it("documents what it pushed, in the same cycle it pushed it", () => {
    assert.equal(existsSync(join(dir, "docs", "modules", "shipping.md")), true);
  });

  it("says in the log how the day was spread before the first push lands", () => {
    assert.match(readFileSync(join(result.logDir, "run.log"), "utf8"), /traffic\.planned .*everyCycles=1/);
  });

  it("leaves a morning report of what it did, counted out of that same log", () => {
    const morning = gatherMorning(dir);
    assert.equal(morning.shift.sessionId, result.sessionId);
    assert.equal(morning.shift.pushes.length, 3);
    assert.ok(morning.keepers.pages > 0, "the doc-keeper wrote pages, and the report counts them");
    assert.ok(morning.moments.length > 0);
  });

  it("writes a report that names the change it pushed and the failure that followed", () => {
    const page = renderMorning(gatherMorning(dir));
    assert.match(page, /# Good morning/);
    assert.match(page, /Add express shipping/);
    assert.match(page, /## What went wrong/);
    assert.match(page, /the program I watch failed/, "a handover that hides the failures is not one");
  });

  it("counts only the passes of this shift, not a catch-up somebody ran before it", () => {
    const before = gatherMorning(dir).keepers;

    // A keeper pass logged the day before the shift began: the catch-up somebody runs by hand. Its
    // folder is named for the instant it started, which is how the report knows it is not the
    // shift's work to report.
    const older = join(dir, "runs", "20200101T000000Z__night-20200101T000000Z");
    mkdirSync(older, { recursive: true });
    writeFileSync(
      join(older, "steps.jsonl"),
      `${JSON.stringify({ at: "2020-01-01T00:00:00.000Z", kind: "apply_doc_updates", data: { pages: 99 } })}\n`
    );

    assert.deepEqual(gatherMorning(dir).keepers, before, "a pass from before the shift is not the shift's");
  });
});

describe("a duty cycle that throws", () => {
  let dir;
  let result;

  before(async () => {
    dir = createProject();
    // The keepers' schedule file is unreadable, so ticking them fails on every cycle.
    writeFileSync(join(dir, KEEPER_SCHEDULE_FILE), "not json at all\n");
    result = await shift(dir, fakeClock("2026-12-21T20:00:00Z"));
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("does not end the shift", () => {
    assert.equal(result.completed, true);
    assert.equal(result.totalCycles, 4);
  });

  it("records the failure and keeps going", () => {
    const report = sessionReport(dir);
    assert.equal(report.failures, 4, "one failed half-cycle per cycle");
    assert.equal(report.cycles, 4);
    assert.match(readFileSync(join(result.logDir, "run.log"), "utf8"), /duty\.failed .*part=keeper/);
  });

  it("still runs the half of the cycle that works", () => {
    assert.match(readFileSync(join(result.logDir, "run.log"), "utf8"), /duty\.watcher/);
  });
});
