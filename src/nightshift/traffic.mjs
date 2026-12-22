/**
 * The night's own workload: commits arriving while the shift is on, and a program that runs and fails.
 *
 * A shift with nothing happening in it is a shift of empty cycles — the keepers find no change, the
 * watcher finds no failure, and the log proves only that the process was alive. That is enough for
 * the clock and useless for everything else.
 *
 * So a shift can generate its own traffic. Each duty cycle it:
 *
 *   pushes      one of the day's changes, applied to the watched checkout and committed, on every
 *               `pushEvery`-th cycle so the set is spread across the whole shift rather than spent
 *               in its first half hour;
 *   runs        the checkout's batch program, as a child process, every cycle. The run writes its own
 *               step log, so a push that broke the program leaves a real failure behind within
 *               minutes of landing — which is the incident the watcher half of the same cycle reads.
 *
 * Nothing here is simulated. The commits are commits, the failures are a program throwing, and the
 * state is on disk, so a process killed four hours in picks the day up where it left off rather than
 * pushing the same change twice.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { PUSHES, changeRecords, commitPush, planPush, pushPending, writePush } from "./pushes.mjs";

/** The file remembering how much of the day has been pushed. */
export const trafficFileIn = (stateDir) => join(stateDir, "traffic.json");

/** The batch program a cycle runs, relative to the watched checkout. */
export const BATCH_SCRIPT = join("src", "run.mjs");

/** How long one batch run is given before it is treated as hung. */
const BATCH_TIMEOUT_MS = 60_000;

/** What the day has pushed so far, or a day nobody has started. */
export function readTraffic(stateDir) {
  const file = trafficFileIn(stateDir);
  if (!existsSync(file)) return { applied: 0, batches: 0, commits: [] };
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Save what the day has pushed, so a restart does not push it again. */
export function writeTraffic(stateDir, traffic) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(trafficFileIn(stateDir), `${JSON.stringify(traffic, null, 2)}\n`);
  return traffic;
}

/**
 * The index of the next push that can still be applied, or `undefined` when the day is spent.
 *
 * A push whose snippet is already gone was applied by somebody else — by hand, or by an earlier
 * process this one is resuming — so it is skipped rather than retried forever.
 */
export function nextPushIndex(root, applied) {
  for (let index = applied; index < PUSHES.length; index += 1) {
    if (pushPending(root, PUSHES[index])) return index;
  }
  return undefined;
}

/**
 * How many cycles apart the pushes should be, so the day spans the shift.
 *
 * @param cycles how many duty cycles the shift has room for.
 * @param pushes how many pushes are left to make.
 */
export function pushSpacing(cycles, pushes = PUSHES.length) {
  if (pushes <= 0 || cycles <= pushes) return 1;
  return Math.max(1, Math.floor(cycles / pushes));
}

/**
 * How the day will be spread over a shift with room for `cycles` duty cycles.
 *
 * @param stateDir where the day's progress is kept.
 * @param cycles how many cycles the shift has room for.
 * @param pushEvery a spacing the caller pins, overriding the spread.
 * @returns `{ spacing, remaining, applied, total }`.
 */
export function trafficPlan(stateDir, cycles, pushEvery) {
  const applied = readTraffic(stateDir).applied ?? 0;
  const remaining = PUSHES.length - applied;
  return {
    spacing: Number.isInteger(pushEvery) && pushEvery > 0 ? pushEvery : pushSpacing(cycles, remaining),
    remaining,
    applied,
    total: PUSHES.length
  };
}

/** Apply and commit one push, and say what the agents will be given in it. */
function makePush(root, index, { commit }) {
  const push = PUSHES[index];
  const touched = planPush(root, push);
  const appName = basename(root);
  const effects = [...touched].flatMap(([path, change]) => changeRecords(appName, path, change));
  const files = [...touched.keys()];
  writePush(root, touched);
  return {
    index,
    message: push.message,
    files,
    changes: effects.map((record) => `${record.change}(${record.detail})`),
    ...(push.breaks === undefined ? {} : { breaks: push.breaks }),
    ...(push.repairs === undefined ? {} : { repairs: push.repairs }),
    commit: commit ? commitPush(root, push, files) : undefined
  };
}

/**
 * Run the checkout's batch program, once.
 *
 * It is spawned rather than imported on purpose: the night shift must not depend on the code it
 * watches, and a program that crashes outright should fail this one cycle rather than the shift.
 */
function runBatch(root) {
  const script = join(root, BATCH_SCRIPT);
  if (!existsSync(script)) return { ran: false, reason: `${BATCH_SCRIPT} is not in this checkout` };
  const result = spawnSync(process.execPath, [script], {
    cwd: root,
    stdio: "pipe",
    encoding: "utf8",
    timeout: BATCH_TIMEOUT_MS
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  const failures = output.split("\n").filter((line) => line.startsWith("FAILED"));
  return {
    ran: true,
    exitCode: result.status,
    healthy: result.status === 0,
    failures: failures.length,
    ...(failures.length === 0 ? {} : { firstFailure: failures[0].slice(0, 200) })
  };
}

/**
 * One cycle of traffic.
 *
 * @param root the watched checkout: the pushes land in it, and its batch program is the one run.
 * @param options `stateDir` holds the day's progress, `log` is the shift log every action is recorded
 *   to, `cycle` is which duty cycle this is, `spacing` how many cycles apart the pushes are, and
 *   `commit` false applies a push without committing it.
 * @returns what this cycle did: the push it made, if any, and how the batch run went.
 */
export function trafficCycle(root, { stateDir, log, cycle, spacing = 1, commit = true }) {
  const traffic = readTraffic(stateDir);
  const index = nextPushIndex(root, traffic.applied);
  const due = index !== undefined && (cycle === 1 || cycle % spacing === 0);

  let pushed;
  if (due) {
    pushed = makePush(root, index, { commit });
    log.record("traffic.push", `cycle-${cycle}`, {
      push: `${index + 1}/${PUSHES.length}`,
      message: pushed.message,
      files: pushed.files,
      changes: pushed.changes.length === 0 ? "none the keepers track" : pushed.changes,
      ...(pushed.commit === undefined ? {} : { commit: pushed.commit }),
      ...(pushed.breaks === undefined ? {} : { breaks: pushed.breaks }),
      ...(pushed.repairs === undefined ? {} : { repairs: pushed.repairs })
    });
    writeTraffic(stateDir, {
      ...traffic,
      applied: index + 1,
      commits: [...(traffic.commits ?? []), { at: new Date().toISOString(), message: pushed.message, commit: pushed.commit }]
    });
  }

  const batch = runBatch(root);
  log.record("traffic.batch", `cycle-${cycle}`, {
    ran: batch.ran,
    ...(batch.ran
      ? { healthy: batch.healthy, failures: batch.failures, ...(batch.firstFailure === undefined ? {} : { error: batch.firstFailure }) }
      : { reason: batch.reason })
  });
  writeTraffic(stateDir, { ...readTraffic(stateDir), batches: (traffic.batches ?? 0) + 1 });

  return { pushed, batch, remaining: PUSHES.length - (readTraffic(stateDir).applied ?? 0) };
}
