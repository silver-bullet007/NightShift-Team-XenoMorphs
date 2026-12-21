/**
 * What the overnight handover must prove: developers push through the day, nothing runs until the
 * day is over, and then one pass picks up everything that landed — once, and only once.
 *
 * The clock is simulated with `now`, so several nights replay in milliseconds. Runs with no API key
 * and no network.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  initKeeperSchedule,
  overnightStatus,
  overnightTick,
  pendingPass,
  readKeeperSchedule,
  writeKeeperSchedule,
  KEEPER_SCHEDULE_FILE,
  KEEPER_SCHEDULE_ID,
  KEEPER_TASK_ID,
  TICK_OUTCOME
} from "../src/keeper/overnight.mjs";

const WIDGET = "src/widget.mjs";
const GADGET = "src/gadget.mjs";
const WIDGET_PAGE = join("docs", "modules", "widget.md");
const MORNING_PUSH = "2026-09-22T09:30:00Z";
const DOC_STEP = "apply_doc_updates";

/** A module as a developer pushes it. */
const moduleSource = (title, name) => `/**\n * ${title}\n */\nexport function ${name}(size) {\n  return size;\n}\n`;

/** A checkout the keepers watch, with its schedule anchored at the night before the replay. */
function createProject(anchoredAt) {
  const dir = mkdtempSync(join(tmpdir(), "overnight-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, WIDGET), moduleSource("A widget catalogue.", "describeWidget"));
  initKeeperSchedule(dir, { now: new Date(anchoredAt) });
  return dir;
}

/** A developer pushing a change during the day. */
const push = (dir, file, title, name) => writeFileSync(join(dir, file), moduleSource(title, name));

describe("a day of pushes, kept overnight", () => {
  let dir;
  let anchored;
  let daytime;
  let documentedByDay;
  let overnight;
  let again;

  before(async () => {
    dir = createProject(MORNING_PUSH);
    anchored = readKeeperSchedule(dir);
    daytime = await overnightTick(dir, { now: "2026-09-22T18:00:00Z" });
    documentedByDay = existsSync(join(dir, WIDGET_PAGE));

    // Two more pushes land after that tick, as they would through an afternoon.
    push(dir, GADGET, "A gadget catalogue.", "describeGadget");
    push(dir, WIDGET, "A widget catalogue, with sizes.", "describeWidget");

    overnight = await overnightTick(dir, { now: "2026-09-23T02:00:07Z" });
    again = await overnightTick(dir, { now: "2026-09-23T02:15:00Z" });
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("anchors the schedule at the last night that has passed, so no past day is replayed", () => {
    assert.equal(anchored.scheduleId, KEEPER_SCHEDULE_ID);
    assert.equal(anchored.taskId, KEEPER_TASK_ID);
    assert.equal(anchored.cadence, "daily");
    assert.equal(anchored.lastRunAt, "2026-09-22T02:00:00.000Z");
  });

  it("does nothing while the developers are still pushing", () => {
    assert.equal(daytime.outcome, TICK_OUTCOME.notDue);
    assert.equal(daytime.report, undefined);
    assert.equal(documentedByDay, false);
  });

  it("runs once the day is over, on everything the day pushed", () => {
    assert.equal(overnight.outcome, TICK_OUTCOME.ran);
    assert.equal(overnight.dueReason, "interval_elapsed");
    assert.deepEqual(overnight.report.summary.changedFiles.sort(), [GADGET, WIDGET]);
    assert.ok(existsSync(join(dir, WIDGET_PAGE)));
    assert.ok(existsSync(join(dir, "docs", "modules", "gadget.md")));
  });

  it("names the night in its log folder, so one folder is one night's work", () => {
    assert.equal(overnight.night, "night-20260923T020000Z");
    assert.ok(overnight.report.logDir.endsWith(overnight.night));
    assert.match(readFileSync(join(overnight.report.logDir, "run.log"), "utf8"), /run\.finished status=succeeded/);
  });

  it("moves the schedule to the night it kept, and will not keep it twice", () => {
    assert.equal(overnight.lastRunAt, "2026-09-23T02:00:00.000Z");
    assert.equal(again.outcome, TICK_OUTCOME.notDue);
    assert.equal(again.report, undefined);
  });

  it("reports what the next night will be without running it", () => {
    const status = overnightStatus(dir, { now: "2026-09-23T06:00:00Z" });
    assert.equal(status.due, false);
    assert.equal(status.nightHourUtc, 2);
    assert.equal(status.lastRunAt, "2026-09-23T02:00:00.000Z");
    assert.equal(status.nextRunAt, "2026-09-24T02:00:00.000Z");
    assert.equal(status.pending, undefined);
  });
});

describe("nights the host was down for", () => {
  let dir;
  let caughtUp;
  let next;

  before(async () => {
    dir = createProject(MORNING_PUSH);
    writeKeeperSchedule(dir, { ...readKeeperSchedule(dir), lastRunAt: "2026-09-19T02:00:00.000Z" });
    caughtUp = await overnightTick(dir, { now: "2026-09-22T03:00:00Z" });
    next = await overnightTick(dir, { now: "2026-09-22T04:00:00Z" });
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("collapse into one pass instead of replaying one night per tick", () => {
    assert.equal(caughtUp.outcome, TICK_OUTCOME.ran);
    assert.equal(caughtUp.lastRunAt, "2026-09-22T02:00:00.000Z");
    assert.equal(next.outcome, TICK_OUTCOME.notDue);
  });
});

describe("a pass the night left unfinished", () => {
  let dir;
  let handover;
  let afterFailure;
  let documentedByFailure;
  let finished;

  before(async () => {
    dir = createProject(MORNING_PUSH);
    // A hand-over on demand: the task is handed over before the night hour, and fails partway.
    handover = await overnightTick(dir, {
      now: "2026-09-22T18:00:00Z",
      force: true,
      overrides: { failAt: DOC_STEP }
    });
    afterFailure = pendingPass(dir);
    documentedByFailure = existsSync(join(dir, WIDGET_PAGE));
    finished = await overnightTick(dir, { now: "2026-09-22T19:00:00Z" });
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("is handed over on demand, whatever the hour says", () => {
    assert.equal(handover.dueReason, "forced");
    assert.equal(handover.outcome, TICK_OUTCOME.failed);
  });

  it("leaves the night unkept: nothing written, and the schedule where it was", () => {
    assert.equal(documentedByFailure, false);
    assert.equal(handover.lastRunAt, "2026-09-22T02:00:00.000Z");
    assert.equal(afterFailure.phase, "failed");
    assert.deepEqual(afterFailure.next, [DOC_STEP]);
  });

  it("is finished by the next tick, even though that tick is not due", () => {
    assert.equal(finished.outcome, TICK_OUTCOME.finishedPending);
    assert.equal(finished.dueReason, "not_due");
    assert.equal(finished.report.status, "succeeded");
    assert.ok(existsSync(join(dir, WIDGET_PAGE)));
  });

  it("continues the log of the pass it took over, and clears the pending state", () => {
    assert.equal(finished.report.logDir, handover.report.logDir);
    assert.equal(pendingPass(dir), undefined);
    assert.equal(finished.lastRunAt, "2026-09-22T02:00:00.000Z");
  });
});

describe("initKeeperSchedule", () => {
  let dir;

  before(() => {
    dir = createProject(MORNING_PUSH);
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("never overwrites a schedule that is already running a job", () => {
    assert.ok(existsSync(join(dir, KEEPER_SCHEDULE_FILE)));
    assert.throws(() => initKeeperSchedule(dir), /already exists/);
  });
});
