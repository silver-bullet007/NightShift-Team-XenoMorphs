/**
 * What the watcher reads: the failures the night left in its own logs.
 *
 * Every pass of the keepers writes `steps.jsonl` into its folder under `runs/`, one JSON line per
 * workflow event. A failure therefore leaves a machine-readable record — which step, which attempt,
 * which error — and the watcher's evidence is that record rather than a scrape of console output.
 * Plain application logs named in `WATCHER_LOG_FILES` are read as well, line by line, for the
 * services that only have text.
 *
 * Each finding is reduced to a *signal* with a stable id: the same failure read twice has the same
 * id, so `seen.json` keeps the watcher from triaging one incident every night for a week. The id is
 * a digest of what the failure is, never of when it was read.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJsonLines } from "../lib/jsonl.mjs";
import { displayPath } from "../keeper/paths.mjs";

/** The file remembering which signals have already been triaged. */
export const seenFile = (stateDir) => join(stateDir, "seen.json");

/** The workflow events that mean something went wrong. */
const FAILURE_EVENTS = Object.freeze(["workflow.step.failed", "workflow.failed"]);

/** Lines of a plain log that look like a failure. */
const FAILURE_TEXT = /\b(error|fatal|exception|unhandled|failed)\b/i;

/** How much of one error message a signal carries. */
const MESSAGE_BYTES = 400;

/** The stable id of a signal: what went wrong, not when it was noticed. */
export const signalId = (parts) =>
  createHash("sha256").update(parts.filter((part) => part !== undefined).join("\u0000")).digest("hex").slice(0, 12);

/** Read the signals already triaged, or an empty record on the watcher's first ever pass. */
export function readSeen(stateDir) {
  const file = seenFile(stateDir);
  if (!existsSync(file)) return { ids: [], savedAt: undefined, passes: 0 };
  return JSON.parse(readFileSync(file, "utf8"));
}

/** One error value as a single line of text. */
function messageOf(value) {
  if (value === undefined || value === null) return "";
  const text = typeof value === "string" ? value : (value.message ?? JSON.stringify(value));
  return String(text).replaceAll(/\s+/g, " ").trim().slice(0, MESSAGE_BYTES);
}

/** The run folders under `runs/`, newest first, so the freshest night is read before older ones. */
function runFolders(runsDir) {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .reverse()
    .map((name) => join(runsDir, name));
}

/** The run-level records of a failure, which a step failure in the same folder already explains. */
const RUN_LEVEL = Object.freeze(["workflow.failed", "run.finished"]);

/** The signals one run folder's step log holds. */
function signalsFromRun(root, dir) {
  const file = join(dir, "steps.jsonl");
  if (!existsSync(file)) return [];
  const where = displayPath(root, dir);
  const found = [];
  for (const entry of readJsonLines(file)) {
    const failedRun = entry.kind === "run.finished" && entry.data?.status === "failed";
    if (!FAILURE_EVENTS.includes(entry.kind) && !failedRun) continue;
    const message = messageOf(entry.data?.error);
    found.push({
      id: signalId([entry.kind, entry.step, message]),
      at: entry.at,
      source: `${where}/steps.jsonl`,
      kind: entry.kind,
      step: entry.step ?? (RUN_LEVEL.includes(entry.kind) ? "the pass itself" : "unknown"),
      attempt: entry.data?.attempt,
      message: message === "" ? `${entry.kind} with no error message` : message,
      runDir: where
    });
  }
  // One failure is usually recorded twice: once against the step that raised it, once against the
  // pass that stopped. The step record says more, so where there is one, the pass-level record of
  // the same folder is dropped rather than raised as a second incident.
  if (!found.some((signal) => signal.kind === "workflow.step.failed")) return found;
  return found.filter((signal) => !RUN_LEVEL.includes(signal.kind));
}

/** The signals one plain log file holds, reading only its tail. */
function signalsFromLog(root, file, maxBytes) {
  if (!existsSync(file) || !statSync(file).isFile()) return [];
  const text = readFileSync(file, "utf8");
  const where = displayPath(root, file);
  return text
    .slice(-maxBytes)
    .split("\n")
    .filter((line) => FAILURE_TEXT.test(line))
    .map((line) => {
      const message = line.replaceAll(/\s+/g, " ").trim().slice(0, MESSAGE_BYTES);
      return {
        id: signalId(["log", where, message]),
        at: /\d{4}-\d{2}-\d{2}T[\d:.]+Z/.exec(line)?.[0],
        source: where,
        kind: "log.line",
        step: "application",
        message,
        runDir: undefined
      };
    });
}

/**
 * Every failure the watcher can see right now, newest first, with the ones already triaged removed.
 *
 * @param config the resolved watcher configuration.
 * @param options `seen` pins the triaged ids (a test does; a pass reads them from the state dir).
 * @returns `{ signals, total, truncated, sources }`.
 */
export function collectSignals(config, { seen = readSeen(config.stateDir) } = {}) {
  const triaged = new Set(seen.ids ?? []);
  const sources = [];
  const all = [];

  for (const dir of runFolders(config.runsDir)) {
    const found = signalsFromRun(config.root, dir);
    if (found.length > 0) sources.push(displayPath(config.root, dir));
    all.push(...found);
  }
  for (const file of config.logFiles) {
    const found = signalsFromLog(config.root, file, config.maxLogBytes);
    if (found.length > 0) sources.push(displayPath(config.root, file));
    all.push(...found);
  }

  // One failure can be recorded as both a step failure and a failed run; the id folds those together.
  const unique = new Map();
  for (const signal of all) {
    if (triaged.has(signal.id) || unique.has(signal.id)) continue;
    unique.set(signal.id, signal);
  }
  const fresh = [...unique.values()].sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")));
  const taken = fresh.slice(0, config.maxSignals);
  return { signals: taken, total: fresh.length, truncated: fresh.length - taken.length, sources };
}

/** The ids a finished pass has triaged: everything it was told about, plus everything it knew. */
export function nextSeen(seen, ids) {
  return {
    savedAt: new Date().toISOString(),
    passes: (seen.passes ?? 0) + 1,
    ids: [...new Set([...(seen.ids ?? []), ...ids])]
  };
}

/** Save the triaged ids a finished pass leaves behind. */
export function writeSeen(stateDir, seen) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(seenFile(stateDir), `${JSON.stringify(seen, null, 2)}\n`);
  return seen;
}
