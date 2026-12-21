/**
 * What the nightly schedule must prove: a night runs once, even when cron fires twice or the worker
 * host was down for the first firing.
 *
 * The clock is simulated with `now`, so the two nights replay in a few milliseconds. Runs with no
 * API key and no network.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { functionModel } from "@future-agi/omega-core/testing";
import {
  drainQueue,
  initSchedule,
  latestHandoverBefore,
  readSchedule,
  scheduleDueRuns,
  writeSchedule,
  SCHEDULE_FILE
} from "../src/nightly/schedule.mjs";

const model = () =>
  functionModel({ id: "nightshift-offline", respond: () => ({ content: "Handover written." }) });

/** A project anchored at the night before the replay starts. */
function createProject() {
  const dir = mkdtempSync(join(tmpdir(), "nightshift-nightly-"));
  writeSchedule(dir, {
    scheduleId: "nightshift-handover",
    taskId: "handover",
    cadence: "daily",
    lastRunAt: "2026-09-22T02:00:00.000Z"
  });
  return dir;
}

describe("two nights of the nightly handover", () => {
  let dir;
  const firings = [];
  let drainedNightOne;
  let drainedNightTwo;

  before(async () => {
    dir = createProject();
    const fire = async (now) => {
      const receipt = await scheduleDueRuns(dir, { now, model: model() });
      firings.push({ now, record: receipt.records[0], counts: receipt.counts });
      return receipt;
    };

    await fire("2026-09-23T01:45:00Z"); // before the handover hour: not due
    await fire("2026-09-23T02:00:07Z"); // tonight is due
    drainedNightOne = await drainQueue(dir, { model: model() });

    await fire("2026-09-24T02:00:04Z"); // night two is due
    // The worker host is down, so nothing drains; cron fires again 15 minutes later.
    await fire("2026-09-24T02:15:00Z");
    drainedNightTwo = await drainQueue(dir, { model: model() });
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("reports not_due, queued, queued, alreadyQueued over the two nights", () => {
    assert.deepEqual(
      firings.map((firing) => ({
        due: firing.record.due,
        queued: firing.counts.queued,
        alreadyQueued: firing.counts.alreadyQueued
      })),
      [
        { due: false, queued: 0, alreadyQueued: 0 },
        { due: true, queued: 1, alreadyQueued: 0 },
        { due: true, queued: 1, alreadyQueued: 0 },
        { due: true, queued: 0, alreadyQueued: 1 }
      ]
    );
  });

  it("names the same epoch for both firings of night two", () => {
    assert.equal(firings[2].record.nextEpochId, firings[3].record.nextEpochId);
    assert.equal(firings[1].record.nextEpochId, "handover-20260923T020000Z");
    assert.equal(firings[2].record.nextEpochId, "handover-20260924T020000Z");
  });

  it("runs each night exactly once, and tells each agent which night it is writing about", () => {
    assert.equal(drainedNightOne.runs.length, 1);
    assert.equal(drainedNightTwo.runs.length, 1);
    for (const drained of [drainedNightOne, drainedNightTwo]) {
      const [run] = drained.runs;
      assert.equal(run.status, "succeeded");
      assert.match(run.input.input, new RegExp(`night=${run.metadata.durableTaskEpochId}`));
    }
    assert.equal(drainedNightOne.exitCode, 0);
    assert.equal(drainedNightTwo.exitCode, 0);
  });

  it("moves lastRunAt to the handover hour of each night it finished", () => {
    assert.equal(drainedNightOne.lastRunAt, "2026-09-23T02:00:00.000Z");
    assert.equal(drainedNightTwo.lastRunAt, "2026-09-24T02:00:00.000Z");
    assert.equal(readSchedule(dir).lastRunAt, "2026-09-24T02:00:00.000Z");
  });
});

describe("a schedule with no cadence", () => {
  let dir;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), "nightshift-manual-"));
    writeSchedule(dir, { scheduleId: "nightshift-handover", taskId: "handover", cadence: "manual" });
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("is never due on its own, so nothing is queued", async () => {
    const receipt = await scheduleDueRuns(dir, { now: "2026-09-24T02:00:00Z", model: model() });
    assert.equal(receipt.records[0].due, false);
    assert.equal(receipt.records[0].dueReason, "manual");
    assert.equal(receipt.counts.queued, 0);

    const drained = await drainQueue(dir, { model: model() });
    assert.equal(drained.runs.length, 0);
    assert.equal(drained.exitCode, 0);
  });
});

describe("initSchedule", () => {
  let dir;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), "nightshift-init-"));
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("anchors at the last handover hour that has passed, so no past night is run", async () => {
    const schedule = initSchedule(dir, { now: new Date("2026-09-24T09:30:00Z") });
    assert.equal(schedule.lastRunAt, "2026-09-24T02:00:00.000Z");
    assert.ok(existsSync(join(dir, SCHEDULE_FILE)));

    const receipt = await scheduleDueRuns(dir, { now: "2026-09-24T23:00:00Z", model: model() });
    assert.equal(receipt.records[0].due, false);
    assert.equal(receipt.counts.queued, 0);
  });

  it("never overwrites a schedule file that is already there", () => {
    assert.throws(() => initSchedule(dir), /already exists/);
  });

  it("steps back a day when the handover hour has not passed yet today", () => {
    assert.equal(latestHandoverBefore(new Date("2026-09-24T01:59:00Z")), "2026-09-23T02:00:00.000Z");
  });
});
