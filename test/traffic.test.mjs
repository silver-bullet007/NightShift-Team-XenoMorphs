/**
 * What the night's own traffic must prove: the day arrives one commit at a time, spread across the
 * shift; each push really changes the watched checkout; the program really breaks when a push breaks
 * it and really recovers when a push repairs it; and a restarted process picks the day up where it
 * stopped instead of pushing the same change twice.
 *
 * The fixture is a copy of the real `sample-app/`, and the batch is really run, so a push whose
 * snippet has drifted out of the app fails here rather than at three in the morning.
 *
 * Runs with no API key and no network.
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { openRunLog } from "../src/keeper/journal.mjs";
import { PUSHES } from "../src/nightshift/pushes.mjs";
import { nextPushIndex, pushSpacing, readTraffic, trafficCycle, trafficPlan } from "../src/nightshift/traffic.mjs";

/**
 * The app the pushes are written against: the frozen snapshot, not the live `sample-app/`.
 *
 * `sample-app/` is what the shift works on overnight — it commits these same pushes to it, writes
 * pages into it and edits its tests — so a test that copied it would pass or fail depending on what
 * the agents had been up to. The snapshot is the one thing here nothing is allowed to change.
 */
const APP = fileURLToPath(new URL("./fixtures/ordering-app", import.meta.url));

/** A checkout of the app with none of the day's pushes applied, for a test to push to. */
function createApp() {
  const dir = mkdtempSync(join(tmpdir(), "traffic-"));
  cpSync(join(APP, "src"), join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  return dir;
}

/** The state and log one shift's traffic uses. */
const harness = (dir) => ({
  stateDir: join(dir, ".nightshift", "supervisor"),
  log: openRunLog(join(dir, "runs"), { runId: "session" })
});

describe("spreading a day of pushes over a night", () => {
  it("puts one push every few cycles when there is room", () => {
    assert.equal(pushSpacing(72, 8), 9, "72 cycles, 8 pushes: one every nine");
    assert.equal(pushSpacing(24, 8), 3);
  });

  it("pushes every cycle when the shift is shorter than the day", () => {
    assert.equal(pushSpacing(4, 8), 1);
    assert.equal(pushSpacing(8, 8), 1);
  });

  it("counts what is left rather than the whole day", () => {
    const dir = createApp();
    const { stateDir } = harness(dir);
    const plan = trafficPlan(stateDir, 72);
    assert.equal(plan.total, PUSHES.length);
    assert.equal(plan.applied, 0);
    assert.equal(plan.remaining, PUSHES.length);
    assert.equal(trafficPlan(stateDir, 72, 5).spacing, 5, "a pinned spacing wins");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("a night of traffic against the app itself", () => {
  let dir;
  let stateDir;
  let log;
  const cycles = [];

  before(() => {
    dir = createApp();
    ({ stateDir, log } = harness(dir));
    // One cycle per push, plus one after the day is spent.
    for (let cycle = 1; cycle <= PUSHES.length + 1; cycle += 1) {
      cycles.push(trafficCycle(dir, { stateDir, log, cycle, spacing: 1, commit: false }));
    }
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("lands the day in order, one push per cycle", () => {
    assert.deepEqual(
      cycles.slice(0, PUSHES.length).map((outcome) => outcome.pushed.message),
      PUSHES.map((push) => push.message)
    );
  });

  it("really writes the new module the first push adds", () => {
    assert.equal(existsSync(join(dir, "src", "shipping.mjs")), true);
    assert.deepEqual(cycles[0].pushed.changes, ["new_module(3 exports)"]);
  });

  it("reports each push as the change the keepers will see in it", () => {
    const changes = cycles.flatMap((outcome) => outcome.pushed?.changes ?? []);
    assert.ok(changes.includes("fields_renamed(taxRate -> taxPercent)"), changes.join(" | "));
    assert.ok(changes.includes("params((order, rules) -> (order, rules, shippingPence))"));
    assert.ok(changes.includes("exports_removed(priceOf)"));
    assert.ok(changes.some((change) => change.startsWith("fields_added(giftWrapPence")));
  });

  it("breaks the program with the push that renames the rule", () => {
    assert.equal(cycles[0].batch.healthy, true, "the program is fine before anything is renamed");
    assert.equal(cycles[1].batch.healthy, false);
    assert.equal(cycles[1].batch.failures, 3, "every order fails");
    assert.match(cycles[1].batch.firstFailure, /taxRate is missing/);
  });

  it("names both missing rules once the invoice insists on a symbol", () => {
    const withSymbol = cycles.find((outcome) => /symbol/.test(outcome.batch.firstFailure ?? ""));
    assert.match(withSymbol.batch.firstFailure, /taxRate, symbol is missing/);
  });

  it("lets the program recover on the push that repairs it", () => {
    assert.equal(cycles.at(-2).batch.healthy, true, "the repair push fixes the invoice");
    assert.equal(cycles.at(-1).batch.healthy, true);
  });

  it("stops pushing once the day is spent, and keeps running the program", () => {
    assert.equal(cycles.at(-1).pushed, undefined);
    assert.equal(cycles.at(-1).remaining, 0);
    assert.equal(cycles.at(-1).batch.ran, true);
  });

  it("writes every push and every run into the shift log", () => {
    const text = readFileSync(join(log.dir, "run.log"), "utf8");
    assert.equal(text.split("traffic.push").length - 1, PUSHES.length);
    assert.equal(text.split("traffic.batch").length - 1, PUSHES.length + 1);
    assert.match(text, /traffic\.push cycle-2 .*message=Express the tax rate as a percentage/);
  });

  it("remembers the day on disk, so a restart does not push it twice", () => {
    const saved = readTraffic(stateDir);
    assert.equal(saved.applied, PUSHES.length);
    assert.equal(saved.batches, PUSHES.length + 1);
    assert.equal(saved.commits.length, PUSHES.length);
    assert.equal(nextPushIndex(dir, 0), undefined, "no push is pending any more");
  });
});

describe("a day somebody else already started", () => {
  let dir;

  before(() => {
    dir = createApp();
    const { stateDir, log } = harness(dir);
    trafficCycle(dir, { stateDir, log, cycle: 1, spacing: 1, commit: false });
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("skips a push whose change is already in the tree", () => {
    // The state says nothing has been pushed, but the first push plainly has been.
    assert.equal(nextPushIndex(dir, 0), 1, "the applied push is skipped, not retried forever");
  });
});
