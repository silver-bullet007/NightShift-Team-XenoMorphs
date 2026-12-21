/**
 * The timestamped log of a keeper run.
 *
 * Every run gets its own folder under `runs/`, named for the instant it started, and every step the
 * pipeline takes is appended to it twice: once as JSON in `steps.jsonl`, for a tool or a test to
 * read, and once as a line in `run.log`, for a person. A resume reopens the folder of the run it
 * continues and appends to the same timeline, so one folder is the whole story of one set of
 * changes — including the kill in the middle of it.
 *
 * `runs/last-run.json` always points at the newest run folder, so a restart can find its own log
 * without being told where it is.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { appendJsonLine, appendLine, readJsonLines, readLines } from "../lib/jsonl.mjs";

/** Workflow events worth a line of their own. */
const LOGGED_EVENTS = Object.freeze([
  "workflow.started",
  "workflow.step.started",
  "workflow.step.retrying",
  "workflow.step.finished",
  "workflow.step.failed",
  "workflow.checkpointed",
  "workflow.waiting",
  "workflow.finished",
  "workflow.failed"
]);

/** The machine-readable step log of a run folder. */
export const stepsFile = (dir) => join(dir, "steps.jsonl");

/** The human-readable step log of a run folder. */
export const logFile = (dir) => join(dir, "run.log");

/** The pointer at the newest run folder. */
export const lastRunFile = (runsDir) => join(runsDir, "last-run.json");

/** A compact UTC stamp (`20261221T143005Z`) that sorts the run folders by start time. */
export const runStamp = (at = new Date()) => at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

/** One entry's data, as the `key=value` pairs a person reads at the end of its line. */
function logDetail(data) {
  return Object.entries(data ?? {})
    .map(([key, value]) => `${key}=${Array.isArray(value) ? value.join("|") : value}`)
    .join(" ");
}

/** One line of `run.log`: the instant, the kind, and whatever the step wants to say about itself. */
function logLine(entry) {
  const parts = [`[${entry.at}]`, entry.kind, entry.step, logDetail(entry.data)];
  return parts.filter((part) => part !== undefined && part !== "").join(" ");
}

/**
 * Open a run log.
 *
 * @param runsDir the `runs/` folder.
 * @param options `dir` reopens an existing run folder (a resume), `runId` names a new one.
 * @returns the log handle: `dir`, `record`, `recordEvent` and `entries`.
 */
export function openRunLog(runsDir, { dir, runId = "keeper", at = new Date() } = {}) {
  const target = dir ?? join(runsDir, `${runStamp(at)}__${runId}`);
  mkdirSync(target, { recursive: true });
  writeFileSync(lastRunFile(runsDir), `${JSON.stringify({ dir: basename(target), runId }, null, 2)}\n`);

  /** Append one entry to both logs. */
  const record = (kind, step, data) => {
    const entry = { at: new Date().toISOString(), kind, ...(step === undefined ? {} : { step }), ...(data === undefined ? {} : { data }) };
    appendJsonLine(stepsFile(target), entry);
    appendLine(logFile(target), logLine(entry));
    return entry;
  };

  return {
    dir: target,
    record,
    /** Append a workflow event, if it is one of the kinds worth a line. */
    recordEvent: (event) => {
      if (!LOGGED_EVENTS.includes(event.kind)) return undefined;
      return record(event.kind, event.nodeId, {
        ...(event.superstep === undefined ? {} : { superstep: event.superstep }),
        ...(event.step?.status === undefined ? {} : { status: event.step.status }),
        ...(event.attempt === undefined ? {} : { attempt: event.attempt }),
        ...(event.error === undefined ? {} : { error: event.error })
      });
    },
    /** Every entry written to this run folder so far. */
    entries: () => readJsonLines(stepsFile(target))
  };
}

/** The human-readable log of a run folder, line by line. */
export const readRunLogLines = (dir) => readLines(logFile(dir));
