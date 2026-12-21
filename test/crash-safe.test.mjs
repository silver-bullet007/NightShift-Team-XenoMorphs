/**
 * What the crash-safe workflow must prove: a night that is killed mid-bridge resumes without
 * claiming the incident twice.
 *
 * Runs with no API key and no network: the model is a `functionModel` from the package's own testing
 * module, and every external call is counted from the effects journal the tools write.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { functionModel } from "@future-agi/omega-core/testing";
import {
  crashDuringBridge,
  effectCounts,
  resumeFromDisk,
  runWorkflow
} from "../src/crash-safe/run.mjs";
import { createRunner, readCheckpointHistory } from "../src/crash-safe/checkpoints.mjs";
import { nightIncidentWorkflow } from "../src/crash-safe/workflow.mjs";
import { readEffects } from "../src/tools.mjs";

/** A model that answers every call and records what it was shown. */
const recordingModel = () =>
  functionModel({ id: "nightshift-offline", respond: () => ({ content: "Handover written." }) });

describe("the night-incident workflow survives a crash", () => {
  let dir;
  let crash;
  let beforeResume;
  let history;
  let resumed;
  let scribeModel;

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "nightshift-crash-"));
    crash = await crashDuringBridge(dir);
    history = readCheckpointHistory(dir);
    beforeResume = effectCounts(dir);
    scribeModel = recordingModel();
    resumed = await resumeFromDisk(dir, { model: scribeModel });
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("kills the child with SIGKILL while the bridge call is in flight", () => {
    assert.equal(crash.signal, "SIGKILL");
  });

  it("gets exactly three superstep checkpoints onto the disk", () => {
    const supersteps = history.filter((entry) => entry.phase === "after_superstep");
    assert.equal(supersteps.length, 3);
  });

  it("records the claim, and the bridge as the next step, in the last checkpoint", () => {
    const last = history.at(-1);
    assert.deepEqual(last.completed, ["input", "collect_signals", "claim_incident"]);
    assert.deepEqual(last.next, ["open_bridge"]);
    assert.equal(last.superstep, 2);
  });

  it("called the feed twice, the tracker once and the bridge once before the resume", () => {
    assert.deepEqual(beforeResume, { watchFeed: 2, claims: 1, bridges: 1, publishes: 0 });
  });

  it("resumes as a new run that only runs what the crash left over", () => {
    assert.equal(resumed.status, "succeeded");
    const ranAfterResume = resumed.steps
      .filter((step) => (step.superstep ?? 0) > 2)
      .map((step) => step.nodeId);
    assert.deepEqual(ranAfterResume, ["open_bridge", "handover", "final"]);
  });

  it("never claims the incident twice, and opens the bridge again under one idempotency key", () => {
    const after = effectCounts(dir);
    assert.equal(after.claims, 1);
    assert.equal(after.watchFeed, 2);
    // The step that was in flight when the process died runs again: a checkpoint is only taken
    // between supersteps, which is why the bridge call carries an idempotency key.
    assert.equal(after.bridges, 2);
    const keys = new Set(
      readEffects(dir).filter((entry) => entry.system === "bridge").map((entry) => entry.idempotencyKey)
    );
    assert.deepEqual([...keys], ["bridge-inc-7001"]);
  });

  it("shows the scribe the claim restored from the checkpoint, and offers it no tools", () => {
    assert.equal(scribeModel.calls, 1);
    const request = scribeModel.requests[0];
    const prompt = request.messages.map((message) => message.content).join("\n");
    assert.match(prompt, /claim=clm_inc-7001/);
    assert.match(prompt, /bridge=brg_inc-7001/);
    assert.deepEqual(request.tools ?? [], []);
  });
});

describe("the flaky watch feed", () => {
  let dir;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), "nightshift-retry-"));
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("causes exactly one retry in a run that is never crashed", async () => {
    const retries = [];
    const { runner, model } = createRunner(dir, {
      model: recordingModel(),
      onEvent: (event) => {
        if (event.kind === "workflow.step.retrying") retries.push(event);
      }
    });
    const run = await runner.run(nightIncidentWorkflow(model.id), {
      input: { incidentId: "inc-7002", service: "checkout-api", sinceMinutes: 30, oncall: "ripley" }
    });

    assert.equal(run.status, "succeeded");
    assert.equal(retries.length, 1);
    assert.match(retries[0].error, /503/);
    assert.deepEqual(effectCounts(dir), { watchFeed: 2, claims: 1, bridges: 1, publishes: 0 });
  });
});

describe("a run with the feed down", () => {
  let dir;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), "nightshift-down-"));
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("fails after three attempts and claims nothing", async () => {
    const run = await runWorkflow(dir, {
      model: recordingModel(),
      signals: "down",
      input: { incidentId: "inc-7003", service: "checkout-api", sinceMinutes: 30, oncall: "ripley" }
    });

    assert.equal(run.status, "failed");
    const counts = effectCounts(dir);
    assert.equal(counts.watchFeed, 3);
    assert.equal(counts.claims, 0);
  });
});
